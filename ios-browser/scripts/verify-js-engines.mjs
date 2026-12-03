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

  // 4. Device transition scenarios:
  //    a) Foreground playback + native pause outside transition window -> stays paused (no fight!)
  //    b) Lock / background transition (`prepareForBackground` + WebKit C++ pause) -> auto-resumes!
  //    c) Unlock / foreground transition (`resumeAfterForeground` + WebKit C++ pause) -> auto-resumes!
  //    d) Explicit JS `.pause()` / `userPause()` -> NEVER overridden!
  const page2 = await context.newPage()
  await page2.addInitScript(() => {
    window.__playCalls = 0
    window.__pauseCalls = 0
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
  await page2.goto('data:text/html;charset=utf-8,' + encodeURIComponent('<html><body><video id="v"></video></body></html>'))

  const transitionCheck = await page2.evaluate(() => {
    const v = document.getElementById('v')

    // Start playing
    v.play() // playCalls = 1
    const afterStart = window.__playCalls

    // Outside any lock/unlock transition window: native pause (e.g. Lock Screen tap 5s later or AirPods out)
    Object.defineProperty(v, 'paused', { configurable: true, get: () => true })
    v.dispatchEvent(new Event('pause'))
    const afterNativePauseOutsideTransition = window.__playCalls // must stay 1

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
    const afterExplicitJsPause = window.__playCalls // must stay 4

    // Even if resumeAfterBackground runs after explicit user pause, must stay paused!
    window.__sinkBrowserMediaGuard.resumeAfterBackground()
    const afterBgFollowingUserPause = window.__playCalls // must stay 4

    return {
      afterStart,
      afterNativePauseOutsideTransition,
      afterBackgroundWebKitPause,
      afterUnlockResume,
      afterExplicitJsPause,
      afterBgFollowingUserPause,
    }
  })

  assert.equal(transitionCheck.afterStart, 1)
  assert.equal(
    transitionCheck.afterNativePauseOutsideTransition,
    1,
    'Native pause outside lock/unlock transition window must be respected on first tap',
  )
  assert.equal(
    transitionCheck.afterBackgroundWebKitPause,
    3,
    'WebKit C++ background pause during lock transition MUST trigger immediate resume',
  )
  assert.equal(
    transitionCheck.afterUnlockResume,
    4,
    'Unlock transition MUST resume media if WebKit paused it during foregrounding',
  )
  assert.equal(
    transitionCheck.afterExplicitJsPause,
    4,
    'Explicit JS pause MUST NOT be overridden',
  )
  assert.equal(
    transitionCheck.afterBgFollowingUserPause,
    4,
    'Background resume guard MUST NOT unpause media that the user explicitly paused',
  )

  // 5. Find-in-Page test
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

  // 6. SinkBridgeScript test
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
  await page3.addInitScript({ content: sinkBridgeScript })
  const sinkHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <button class="btn--play" aria-label="Играть"></button>
    <button aria-label="Следующий"></button>
    <input class="player-chrome__scrub-input" type="range" min="0" max="214" value="42" />
  </body></html>`
  await page3.goto(`data:text/html;charset=utf-8,${encodeURIComponent(sinkHtml)}`)

  const sinkBridgeRes = await page3.evaluate(() => {
    let playClicked = false
    let nextClicked = false
    document.querySelector('.btn--play').addEventListener('click', (e) => {
      playClicked = true
      e.currentTarget.setAttribute('aria-label', 'Пауза')
    })
    document.querySelector('[aria-label="Следующий"]').addEventListener('click', () => {
      nextClicked = true
    })
    window.__sinkExtension.togglePlay()
    window.__sinkExtension.nextTrack()
    window.__sinkExtension.syncNow()
    const last = window.__sinkMsgs[window.__sinkMsgs.length - 1]
    return { playClicked, nextClicked, isPlaying: last?.player?.isPlaying, pos: last?.player?.positionSec }
  })
  assert.equal(sinkBridgeRes.playClicked, true)
  assert.equal(sinkBridgeRes.nextClicked, true)
  assert.equal(sinkBridgeRes.isPlaying, true)
  assert.equal(sinkBridgeRes.pos, 42)

  console.log('OK: All Chromium engine tests passed (MediaBackgroundingScript, FindInPageScript, SinkBridgeScript).')
} finally {
  await browser.close()
}
