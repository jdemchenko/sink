#!/usr/bin/env node
/**
 * Real browser engine verification for MediaBackgroundingScript.js,
 * FindInPageScript.js, and SinkBridgeScript.js using Chromium.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')

const mediaScript = fs.readFileSync(
  path.join(root, 'SinkBrowser/MediaBackgrounding/Resources/MediaBackgroundingScript.js'),
  'utf8',
)
const findScript = fs.readFileSync(
  path.join(root, 'SinkBrowser/MediaBackgrounding/Resources/FindInPageScript.js'),
  'utf8',
)
const sinkBridgeScript = fs.readFileSync(
  path.join(root, 'SinkBrowser/SinkExtension/Resources/SinkBridgeScript.js'),
  'utf8',
)

// Resolve playwright from global/npx cache or local install
let chromium
try {
  const pw = await import('playwright')
  chromium = pw.chromium
} catch {
  const require = createRequire(import.meta.url)
  const npxDirs = fs
    .readdirSync('/home/ubuntu/.npm/_npx')
    .map((d) => `/home/ubuntu/.npm/_npx/${d}/node_modules/playwright`)
    .filter((p) => fs.existsSync(p))
  if (!npxDirs.length) throw new Error('Playwright not found')
  chromium = require(npxDirs[0]).chromium
}

const browser = await chromium.launch({
  executablePath: '/usr/local/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

try {
  const context = await browser.newContext()
  const page = await context.newPage()

  // Stub WKWebView messageHandlers before injecting scripts
  await page.addInitScript(() => {
    window.__nativeMediaMessages = []
    window.__nativeSinkMessages = []
    window.webkit = {
      messageHandlers: {
        sinkMediaBridge: {
          postMessage(msg) {
            window.__nativeMediaMessages.push(msg)
          },
        },
        sinkExtensionBridge: {
          postMessage(msg) {
            window.__nativeSinkMessages.push(msg)
          },
        },
      },
    }
  })

  await page.addInitScript({ content: mediaScript })
  await page.addInitScript({ content: findScript })

  const html = `<!doctype html>
  <html>
    <head><meta charset="utf-8"><title>YouTube — Test Track</title></head>
    <body>
      <h1>Синк Браузер Тест</h1>
      <p>Музыка играет в фоне. Фоновый звук работает стабильно. Музыка в Синке.</p>
      <video id="vid" muted playsinline></video>
      <iframe id="child" srcdoc="<!doctype html><html><body><video id='innerVid' muted></video></body></html>"></iframe>
    </body>
  </html>`
  await page.goto(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)

  // Inject MediaBackgroundingScript into child iframe too (simulating WKUserScript forMainFrameOnly: false)
  const childFrame = page.frames().find((f) => f !== page.mainFrame())
  assert.ok(childFrame, 'Child iframe should exist')
  await childFrame.addScriptTag({ content: mediaScript })

  // 1. Visibility API spoofing (main frame + child iframe)
  const visMain = await page.evaluate(() => ({
    state: document.visibilityState,
    hidden: document.hidden,
  }))
  assert.equal(visMain.state, 'visible')
  assert.equal(visMain.hidden, false)

  const visChild = await childFrame.evaluate(() => ({
    state: document.visibilityState,
    hidden: document.hidden,
  }))
  assert.equal(visChild.state, 'visible')
  assert.equal(visChild.hidden, false)

  // 2. visibilitychange capture suppression, while pagehide is NOT blocked (BFCache/SPA safe)
  const eventChecks = await page.evaluate(() => {
    let visSeen = false
    let pagehideSeen = false
    document.addEventListener('visibilitychange', () => {
      visSeen = true
    })
    window.addEventListener('pagehide', () => {
      pagehideSeen = true
    })
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('pagehide'))
    return { visSeen, pagehideSeen }
  })
  assert.equal(eventChecks.visSeen, false, 'visibilitychange must be blocked from site listeners')
  assert.equal(eventChecks.pagehideSeen, true, 'pagehide must NOT be blocked')

  // 3. PiP webkitpresentationmodechanged blocking
  const pipBlocked = await page.evaluate(() => {
    const v = document.getElementById('vid')
    let seen = false
    v.addEventListener('webkitpresentationmodechanged', () => {
      seen = true
    })
    v.dispatchEvent(new Event('webkitpresentationmodechanged'))
    return !seen
  })
  assert.equal(pipBlocked, true, 'webkitpresentationmodechanged must be blocked')

  // 4. Device transition scenarios + MediaSession Lock Screen Previous/Next Track enforcement
  const page2 = await context.newPage()
  await page2.addInitScript(() => {
    window.__playCalls = 0
    window.__pauseCalls = 0
    window.__nativeActionHandlers = {}

    if (navigator.mediaSession) {
      const proto = Object.getPrototypeOf(navigator.mediaSession)
      const orig = proto.setActionHandler
      proto.setActionHandler = function (action, handler) {
        window.__nativeActionHandlers[action] = handler
        try {
          return orig.call(this, action, handler)
        } catch (_) {}
      }
    }

    HTMLMediaElement.prototype.play = function () {
      window.__playCalls += 1
      Object.defineProperty(this, 'paused', { configurable: true, get: () => false })
      this.dispatchEvent(new Event('playing'))
      return Promise.resolve()
    }
    HTMLMediaElement.prototype.pause = function () {
      window.__pauseCalls += 1
      Object.defineProperty(this, 'paused', { configurable: true, get: () => true })
      this.dispatchEvent(new Event('pause'))
    }
  })
  await page2.addInitScript({ content: mediaScript })
  await page2.goto(
    'data:text/html;charset=utf-8,' +
      encodeURIComponent(
        '<html><body><video id="v"></video><button aria-label="Предыдущий"></button><button aria-label="Следующий"></button></body></html>',
      ),
  )

  const transitionAndMediaSessionCheck = await page2.evaluate(() => {
    const v = document.getElementById('v')
    let prevClicks = 0
    let nextClicks = 0
    document.querySelector('[aria-label="Предыдущий"]').addEventListener('click', () => {
      prevClicks += 1
    })
    document.querySelector('[aria-label="Следующий"]').addEventListener('click', () => {
      nextClicks += 1
    })

    // Site attempts to register ±10s seekbackward/seekforward (like YouTube does)
    navigator.mediaSession.setActionHandler('seekbackward', () => {})
    navigator.mediaSession.setActionHandler('seekforward', () => {})

    // Start playing
    v.play() // playCalls = 1
    const afterStart = window.__playCalls

    const seekBackHandler = window.__nativeActionHandlers.seekbackward
    const seekFwdHandler = window.__nativeActionHandlers.seekforward
    const hasPrevHandler = typeof window.__nativeActionHandlers.previoustrack === 'function'
    const hasNextHandler = typeof window.__nativeActionHandlers.nexttrack === 'function'

    // Simulate Lock Screen tapping Next Track and Previous Track
    window.__nativeActionHandlers.nexttrack({ action: 'nexttrack' })
    window.__nativeActionHandlers.previoustrack({ action: 'previoustrack' })

    // Simulate explicit pause + reset track switch guard via fresh element outside transition
    v.pause()
    const afterExplicitJsPause = window.__playCalls

    // Resume playing
    v.play() // playCalls = 2

    // Lock screen / background transition (`sceneWillResignActive` -> `prepareForBackground`)
    window.__sinkBrowserMediaGuard.prepareForBackground()
    Object.defineProperty(v, 'paused', { configurable: true, get: () => true })
    v.dispatchEvent(new Event('pause')) // WebKit C++ PlatformMediaSession::EnteringBackground
    const afterBackgroundWebKitPause = window.__playCalls // must auto-resume -> 3

    // Unlock / foreground transition (`sceneDidBecomeActive` -> `resumeAfterForeground`)
    Object.defineProperty(v, 'paused', { configurable: true, get: () => true })
    window.__sinkBrowserMediaGuard.resumeAfterForeground()
    const afterUnlockResume = window.__playCalls // must resume -> 4

    // Explicit user pause via JS
    v.pause()
    window.__sinkBrowserMediaGuard.resumeAfterBackground()
    const afterBgFollowingUserPause = window.__playCalls // must stay 4

    return {
      afterStart,
      seekBackHandler,
      seekFwdHandler,
      hasPrevHandler,
      hasNextHandler,
      prevClicks,
      nextClicks,
      afterExplicitJsPause,
      afterBackgroundWebKitPause,
      afterUnlockResume,
      afterBgFollowingUserPause,
    }
  })

  assert.equal(transitionAndMediaSessionCheck.afterStart, 1)
  assert.equal(
    transitionAndMediaSessionCheck.seekBackHandler,
    null,
    'seekbackward MUST be forced to null so iOS never shows -10s',
  )
  assert.equal(
    transitionAndMediaSessionCheck.seekFwdHandler,
    null,
    'seekforward MUST be forced to null so iOS never shows +10s',
  )
  assert.equal(transitionAndMediaSessionCheck.hasPrevHandler, true, 'previoustrack MUST be registered')
  assert.equal(transitionAndMediaSessionCheck.hasNextHandler, true, 'nexttrack MUST be registered')
  assert.equal(transitionAndMediaSessionCheck.nextClicks, 1, 'Lock Screen Next MUST advance Sink/site track')
  assert.equal(transitionAndMediaSessionCheck.prevClicks, 1, 'Lock Screen Previous MUST switch to previous track')
  assert.equal(transitionAndMediaSessionCheck.afterExplicitJsPause, 1)
  assert.equal(transitionAndMediaSessionCheck.afterBackgroundWebKitPause, 3)
  assert.equal(transitionAndMediaSessionCheck.afterUnlockResume, 4)
  assert.equal(transitionAndMediaSessionCheck.afterBgFollowingUserPause, 4)

  // 5. Native pause outside any transition window stays paused (tested on a clean page)
  const pageClean = await context.newPage()
  await pageClean.addInitScript(() => {
    window.__playCalls = 0
    HTMLMediaElement.prototype.play = function () {
      window.__playCalls += 1
      Object.defineProperty(this, 'paused', { configurable: true, get: () => false })
      this.dispatchEvent(new Event('playing'))
      return Promise.resolve()
    }
  })
  await pageClean.addInitScript({ content: mediaScript })
  await pageClean.goto('data:text/html;charset=utf-8,' + encodeURIComponent('<html><body><video id="v"></video></body></html>'))
  const cleanNativePauseCalls = await pageClean.evaluate(() => {
    const v = document.getElementById('v')
    v.play()
    Object.defineProperty(v, 'paused', { configurable: true, get: () => true })
    v.dispatchEvent(new Event('pause'))
    return window.__playCalls
  })
  assert.equal(cleanNativePauseCalls, 1, 'Native pause outside lock/unlock transition window must be respected on first tap')

  // 6. Cross-frame Lock Screen Next/Prev forwarding (YouTube iframe inside Sink parent frame)
  const pageSinkFrames = await context.newPage()
  await pageSinkFrames.addInitScript({ content: mediaScript })
  const sinkParentHtml = `<!doctype html><html><body>
    <button aria-label="Предыдущий" id="p"></button>
    <button aria-label="Следующий" id="n"></button>
    <iframe id="yt" srcdoc="<!doctype html><html><body><video id='ytv' muted></video></body></html>"></iframe>
  </body></html>`
  await pageSinkFrames.goto(`data:text/html;charset=utf-8,${encodeURIComponent(sinkParentHtml)}`)
  await pageSinkFrames.evaluate(() => {
    window.__parentPrev = 0
    window.__parentNext = 0
    document.getElementById('p').addEventListener('click', () => {
      window.__parentPrev += 1
    })
    document.getElementById('n').addEventListener('click', () => {
      window.__parentNext += 1
    })
  })
  const ytFrame = pageSinkFrames.frames().find((f) => f !== pageSinkFrames.mainFrame())
  assert.ok(ytFrame)
  await ytFrame.addScriptTag({ content: mediaScript })
  await ytFrame.evaluate(() => {
    window.__sinkBrowserMediaGuard.nextTrack()
    window.__sinkBrowserMediaGuard.prevTrack()
  })
  await pageSinkFrames.waitForTimeout(100)
  const crossFrameCounts = await pageSinkFrames.evaluate(() => ({
    prev: window.__parentPrev,
    next: window.__parentNext,
  }))
  assert.deepEqual(
    crossFrameCounts,
    { prev: 1, next: 1 },
    'Child YouTube iframe next/prev track actions MUST forward up to parent Sink player controls',
  )

  // 7. Find-in-Page test
  const findRes = await page.evaluate(() => {
    const first = window.__sinkFindInPage.find('музыка')
    const second = window.__sinkFindInPage.next()
    const wrapped = window.__sinkFindInPage.next()
    const cleared = window.__sinkFindInPage.clear()
    return { first, second, wrapped, cleared }
  })
  assert.deepEqual(findRes.first, { total: 2, current: 1 })
  assert.deepEqual(findRes.second, { total: 2, current: 2 })
  assert.deepEqual(findRes.wrapped, { total: 2, current: 1 })
  assert.deepEqual(findRes.cleared, { total: 0, current: 0 })

  // 8. SinkBridgeScript test
  const page3 = await context.newPage()
  await page3.addInitScript(() => {
    window.__sinkMsgs = []
    window.webkit = {
      messageHandlers: {
        sinkExtensionBridge: {
          postMessage(m) {
            window.__sinkMsgs.push(m)
          },
        },
      },
    }
  })
  await page3.addInitScript({ content: mediaScript })
  await page3.addInitScript({ content: sinkBridgeScript })
  const sinkHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <button class="btn--play" aria-label="Играть"></button>
    <button aria-label="Предыдущий"></button>
    <button aria-label="Следующий"></button>
    <input class="player-chrome__scrub-input" type="range" min="0" max="214" value="42" />
  </body></html>`
  await page3.goto(`data:text/html;charset=utf-8,${encodeURIComponent(sinkHtml)}`)

  const sinkBridgeRes = await page3.evaluate(() => {
    let playClicked = false
    let nextClicked = false
    let prevClicked = false
    document.querySelector('.btn--play').addEventListener('click', (e) => {
      playClicked = true
      e.currentTarget.setAttribute('aria-label', 'Пауза')
    })
    document.querySelector('[aria-label="Следующий"]').addEventListener('click', () => {
      nextClicked = true
    })
    document.querySelector('[aria-label="Предыдущий"]').addEventListener('click', () => {
      prevClicked = true
    })
    window.__sinkExtension.togglePlay()
    window.__sinkExtension.nextTrack()
    window.__sinkExtension.prevTrack()
    window.__sinkExtension.syncNow()
    const last = window.__sinkMsgs[window.__sinkMsgs.length - 1]
    return {
      playClicked,
      nextClicked,
      prevClicked,
      isPlaying: last?.player?.isPlaying,
      pos: last?.player?.positionSec,
    }
  })
  assert.equal(sinkBridgeRes.playClicked, true)
  assert.equal(sinkBridgeRes.nextClicked, true)
  assert.equal(sinkBridgeRes.prevClicked, true)
  assert.equal(sinkBridgeRes.isPlaying, true)
  assert.equal(sinkBridgeRes.pos, 42)

  console.log('OK: All Chromium engine tests passed (MediaBackgroundingScript, MediaSession Prev/Next, Cross-frame forwarding, FindInPageScript, SinkBridgeScript).')
} finally {
  await browser.close()
}
