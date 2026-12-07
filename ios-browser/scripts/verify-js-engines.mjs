#!/usr/bin/env node
/**
 * Real browser engine verification for MediaBackgroundingScript.js,
 * FindInPageScript.js, and SinkBridgeScript.js using Chromium.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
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
const adBlockerScript = fs.readFileSync(
  path.join(root, 'SinkBrowser/Browser/AdBlockerScript.js'),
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

  // 5b. Lock-screen stall prevention:
  // (a) WebKit C++ pause during lock MUST stop propagation so YouTube IFrame JS never sees PAUSED
  // (b) Spurious site JS .pause() during lock transition (no user gesture) is blocked
  // (c) Early WebKit C++ pause occurring right BEFORE prepareForBackground() is recovered cleanly
  // (d) Lock Screen MediaSession 'pause' ALWAYS pauses immediately even during lock window
  const pageLock = await context.newPage()
  await pageLock.addInitScript(() => {
    window.__playCalls = 0
    window.__nativePauseCalls = 0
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
      window.__nativePauseCalls += 1
      Object.defineProperty(this, 'paused', { configurable: true, get: () => true })
      this.dispatchEvent(new Event('pause'))
    }
  })
  await pageLock.addInitScript({ content: mediaScript })
  await pageLock.goto('data:text/html;charset=utf-8,' + encodeURIComponent('<html><body><video id="v"></video></body></html>'))
  const lockCheck = await pageLock.evaluate(() => {
    const v = document.getElementById('v')
    let siteSawPauseDuringLock = 0
    v.addEventListener('pause', () => {
      siteSawPauseDuringLock += 1
    })

    // Start playing
    v.play() // playCalls = 1

    // (c) Early-pause race: WebKit C++ pauses <video> 50ms BEFORE prepareForBackground arrives
    Object.defineProperty(v, 'paused', { configurable: true, get: () => true })
    v.dispatchEvent(new Event('pause'))
    const playBeforePrepare = window.__playCalls // 1
    window.__sinkBrowserMediaGuard.prepareForBackground()
    const playAfterEarlyRaceRecovery = window.__playCalls // must recover -> 2

    // (a) WebKit C++ pause DURING lock transition: must resume AND suppress propagation to site listener
    const sitePauseBeforeLockWave = siteSawPauseDuringLock
    Object.defineProperty(v, 'paused', { configurable: true, get: () => true })
    v.dispatchEvent(new Event('pause'))
    const playAfterLockWave = window.__playCalls // must resume -> 3
    const sitePauseAfterLockWave = siteSawPauseDuringLock // must NOT increment

    // (b) Spurious site JS .pause() during lock transition (no user gesture, not Lock Screen pause)
    const nativePausesBefore = window.__nativePauseCalls
    v.pause()
    const nativePausesAfterSpurious = window.__nativePauseCalls // must stay blocked

    // (d) Lock Screen MediaSession 'pause' MUST pause immediately even during lock window
    window.__nativeActionHandlers.pause({ action: 'pause' })
    const nativePausesAfterLockScreenPause = window.__nativePauseCalls
    const pausedAfterLockScreenPause = v.paused
    window.__sinkBrowserMediaGuard.resumeAfterBackground()
    const playAfterBgFollowingLockScreenPause = window.__playCalls // must stay 3

    // (e) Issue #38: sticky user pause must survive the full post-lock resume nudge chain
    // (native schedules resumeAfterBackground for several seconds after lock).
    for (let i = 0; i < 6; i++) {
      window.__sinkBrowserMediaGuard.resumeAfterBackground()
    }
    // Simulate a YouTube C++ pause event (no HTMLMediaElement.prototype.pause call) while sticky-paused.
    Object.defineProperty(v, 'paused', { configurable: true, get: () => true })
    v.dispatchEvent(new Event('pause'))
    const playAfterStickyCppPause = window.__playCalls
    const stickyPauseStillActive = window.__sinkBrowserMediaGuard.isExplicitUserPause()

    return {
      playBeforePrepare,
      playAfterEarlyRaceRecovery,
      playAfterLockWave,
      sitePauseDelta: sitePauseAfterLockWave - sitePauseBeforeLockWave,
      spuriousJsPauseBlocked: nativePausesAfterSpurious === nativePausesBefore,
      lockScreenPauseWorked:
        nativePausesAfterLockScreenPause > nativePausesBefore && pausedAfterLockScreenPause === true,
      playAfterBgFollowingLockScreenPause,
      playAfterStickyCppPause,
      stickyPauseStillActive,
    }
  })
  assert.equal(lockCheck.playBeforePrepare, 1)
  assert.equal(lockCheck.playAfterEarlyRaceRecovery, 2, 'Early WebKit pause before prepareForBackground must recover')
  assert.equal(lockCheck.playAfterLockWave, 3, 'WebKit pause during lock must auto-resume')
  assert.equal(lockCheck.sitePauseDelta, 0, 'Guarded lock pause must stop propagation so YouTube IFrame never emits PAUSED')
  assert.equal(lockCheck.spuriousJsPauseBlocked, true, 'Spurious JS .pause() during lock must be blocked')
  assert.equal(lockCheck.lockScreenPauseWorked, true, 'Lock Screen MediaSession pause must pause immediately')
  assert.equal(lockCheck.playAfterBgFollowingLockScreenPause, 3, 'Background guard must respect Lock Screen pause')
  assert.equal(lockCheck.stickyPauseStillActive, true, 'Sticky Lock Screen pause must remain active across resume nudges (#38)')
  assert.equal(lockCheck.playAfterStickyCppPause, 3, 'YouTube C++ pause while sticky-paused must NOT auto-resume (#38)')

  // 5c. iOS WebKit Lock Screen timeline scrubbing (setPositionState strictness + seekto)
  const pageScrub = await context.newPage()
  await pageScrub.addInitScript(() => {
    window.__positionStates = []
    window.__positionStateErrors = 0
    window.__nativeActionHandlers = {}
    if (navigator.mediaSession) {
      const proto = Object.getPrototypeOf(navigator.mediaSession)
      proto.setActionHandler = function (action, handler) {
        window.__nativeActionHandlers[action] = handler
      }
      // Enforce real WebKit C++ MediaSession::setPositionState constraint: playbackRate === 0 throws TypeError
      proto.setPositionState = function (state) {
        if (state && typeof state === 'object' && (!Number.isFinite(state.playbackRate) || state.playbackRate <= 0)) {
          window.__positionStateErrors += 1
          throw new TypeError('Playback rate cannot be 0')
        }
        window.__positionStates.push(state)
      }
    }
    HTMLMediaElement.prototype.play = function () {
      Object.defineProperty(this, 'paused', { configurable: true, get: () => false })
      this.dispatchEvent(new Event('playing'))
      return Promise.resolve()
    }
    HTMLMediaElement.prototype.pause = function () {
      Object.defineProperty(this, 'paused', { configurable: true, get: () => true })
      this.dispatchEvent(new Event('pause'))
    }
  })
  await pageScrub.addInitScript({ content: mediaScript })
  await pageScrub.goto(
    'data:text/html;charset=utf-8,' +
      encodeURIComponent('<html><body><video id="v"></video></body></html>'),
  )
  const scrubCheck = await pageScrub.evaluate(() => {
    const v = document.getElementById('v')
    let curTime = 12
    Object.defineProperty(v, 'duration', { configurable: true, get: () => 240 })
    Object.defineProperty(v, 'currentTime', {
      configurable: true,
      get: () => curTime,
      set: (val) => {
        curTime = val
      },
    })
    let siteSeekCalledWith = null
    navigator.mediaSession.setActionHandler('seekto', (details) => {
      siteSeekCalledWith = details.seekTime
    })
    v.play()
    // Pause while checking that setPositionState NEVER sends playbackRate: 0
    v.pause()
    // Site attempts to clear positionState or send Infinity duration (YouTube ad/buffering probe)
    const countBeforeJunk = window.__positionStates.length
    navigator.mediaSession.setPositionState(null)
    navigator.mediaSession.setPositionState({ duration: Infinity, playbackRate: 1, position: 0 })
    const countAfterJunk = window.__positionStates.length
    // Lock Screen scrub via seekto (with fastSeek: true as iOS sends during drag)
    window.__nativeActionHandlers.seekto({ action: 'seekto', seekTime: 95.5, fastSeek: true })
    const lastPos = window.__positionStates[window.__positionStates.length - 1]
    return {
      positionStateErrors: window.__positionStateErrors,
      junkIgnored: countAfterJunk === countBeforeJunk,
      siteSeekCalledWith,
      curTimeAfterSeek: curTime,
      lastPositionState: lastPos,
      seekBack: window.__nativeActionHandlers.seekbackward,
      seekFwd: window.__nativeActionHandlers.seekforward,
      hasPrev: typeof window.__nativeActionHandlers.previoustrack === 'function',
      hasNext: typeof window.__nativeActionHandlers.nexttrack === 'function',
    }
  })
  assert.equal(scrubCheck.positionStateErrors, 0, 'setPositionState must NEVER send playbackRate <= 0 (WebKit throws TypeError)')
  assert.equal(scrubCheck.junkIgnored, true, 'Site attempts to clear positionState or set Infinity duration must be blocked')
  assert.equal(scrubCheck.siteSeekCalledWith, 95.5, 'Lock Screen seekto must invoke site seekto handler')
  assert.equal(scrubCheck.curTimeAfterSeek, 95.5, 'Lock Screen seekto must move media currentTime to target')
  assert.equal(scrubCheck.lastPositionState.duration, 240)
  assert.equal(scrubCheck.lastPositionState.position, 95.5)
  assert.equal(scrubCheck.lastPositionState.playbackRate > 0, true)
  assert.equal(scrubCheck.seekBack, null, 'seekbackward must remain null')
  assert.equal(scrubCheck.seekFwd, null, 'seekforward must remain null')
  assert.equal(scrubCheck.hasPrev, true, 'previoustrack must remain active')
  assert.equal(scrubCheck.hasNext, true, 'nexttrack must remain active')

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

  // 9. End-to-end test against the REAL bundled Sink SPA (`SinkWebApp/`) + SinkBridgeScript + MediaBackgroundingScript
  const webAppRoot = path.join(root, 'SinkBrowser/EmbeddedServer/SinkWebApp')
  assert.ok(fs.existsSync(path.join(webAppRoot, 'index.html')), 'Bundled SinkWebApp/index.html must exist')

  const mimeMap = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.json': 'application/json; charset=utf-8',
  }
  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0]
    if (reqPath === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, mode: 'embedded-ios' }))
      return
    }
    if (reqPath === '/api/auth/config') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, configured: false, botUsername: null, message: null }))
      return
    }
    if (reqPath === '/api/auth/me') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, user: null }))
      return
    }
    if (reqPath === '/api/library/local') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, library: { playlists: [], tracks: {} } }))
      return
    }
    if (reqPath.startsWith('/api/lyrics')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, lyrics: null, source: 'none' }))
      return
    }

    const rel = reqPath.replace(/^\/+/, '')
    let filePath = rel ? path.join(webAppRoot, rel) : path.join(webAppRoot, 'index.html')
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(webAppRoot, 'index.html')
    }
    const ext = path.extname(filePath)
    res.writeHead(200, { 'Content-Type': mimeMap[ext] || 'application/octet-stream' })
    fs.createReadStream(filePath).pipe(res)
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  try {
    const spaPage = await context.newPage()
    await spaPage.addInitScript(() => {
      window.__nativeSpaMsgs = []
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
      window.webkit = {
        messageHandlers: {
          sinkExtensionBridge: {
            postMessage(m) {
              window.__nativeSpaMsgs.push(m)
            },
          },
          sinkMediaBridge: {
            postMessage() {},
          },
        },
      }
    })
    await spaPage.addInitScript({ content: mediaScript })
    await spaPage.addInitScript({ content: sinkBridgeScript })

    // Block external YouTube script network fetch so the test runs 100% offline/hermetically
    await spaPage.route('https://www.youtube.com/**', (route) => route.abort())
    await spaPage.route('https://i.ytimg.com/**', (route) => route.abort())

    // Load "/" — SinkBridgeScript must auto-redirect to /app/library so AppShell mounts
    await spaPage.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' })
    await spaPage.waitForFunction(() => Boolean(window.__sinkApp), { timeout: 5000 })

    const spaAudit = await spaPage.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))

      const initialPath = window.location.pathname
      const sawAppReady = window.__nativeSpaMsgs.some((m) => m.type === 'sinkAppReady')

      // Sync a 3-track playlist into the SPA (t1 has Spotify cover, t2 has NO artworkUrl -> must fall back to YT thumb)
      const testLib = {
        playlists: [
          {
            id: 'pl-test',
            name: 'Тест Плейлист',
            trackIds: ['t1', 't2', 't3'],
            createdAt: new Date().toISOString(),
            platform: 'spotify',
          },
        ],
        tracks: {
          t1: {
            id: 't1',
            title: 'Track One',
            artist: 'Artist A',
            durationSec: 200,
            youtubeId: 'yt111111111',
            matchStatus: 'matched',
            artworkUrl: 'https://i.scdn.co/image/cover1',
          },
          t2: {
            id: 't2',
            title: 'Track Two',
            artist: 'Artist B',
            durationSec: 180,
            youtubeId: 'yt222222222',
            matchStatus: 'matched',
          },
          t3: {
            id: 't3',
            title: 'Track Three',
            artist: 'Artist C',
            durationSec: 240,
            youtubeId: 'yt333333333',
            matchStatus: 'matched',
            artworkUrl: 'https://i.scdn.co/image/cover3',
          },
        },
      }

      window.__sinkExtension.syncLibraryJSON(JSON.stringify(testLib))
      window.__sinkExtension.playTrackById('t1', ['t1', 't2', 't3'])
      await wait(120)
      const afterPlay1 = window.__sinkApp.getState().player
      const meta1 = navigator.mediaSession?.metadata
        ? { title: navigator.mediaSession.metadata.title, art: navigator.mediaSession.metadata.artwork?.[0]?.src || '' }
        : null

      // Seek to 75s
      window.__sinkExtension.seekTo(75)
      await wait(80)
      const afterSeek = window.__sinkApp.getState().player.positionSec

      // Pause & resume
      window.__sinkExtension.pause()
      await wait(80)
      const afterPause = window.__sinkApp.getState().player.isPlaying
      window.__sinkExtension.play()
      await wait(80)
      const afterResume = window.__sinkApp.getState().player.isPlaying

      // Next track -> t2 (must fall back to YouTube thumbnail for Lock Screen artwork!)
      window.__sinkExtension.nextTrack()
      await wait(120)
      const afterNext = window.__sinkApp.getState().player.currentTrackId
      const meta2 = navigator.mediaSession?.metadata
        ? { title: navigator.mediaSession.metadata.title, art: navigator.mediaSession.metadata.artwork?.[0]?.src || '' }
        : null

      // Lock Screen nexttrack action -> t3
      window.__nativeActionHandlers.nexttrack({ action: 'nexttrack' })
      await wait(120)
      const afterLockScreenNext = window.__sinkApp.getState().player.currentTrackId

      // Previous track -> t2 -> t1
      window.__sinkExtension.prevTrack()
      await wait(80)
      window.__sinkExtension.prevTrack()
      await wait(80)
      const afterPrevToStart = window.__sinkApp.getState().player.currentTrackId

      // Enable repeat + prev at index 0 -> wraps to t3
      window.__sinkExtension.toggleRepeat()
      await wait(80)
      const repeatOn = window.__sinkApp.getState().player.repeat
      window.__sinkExtension.prevTrack()
      await wait(80)
      const afterRepeatWrap = window.__sinkApp.getState().player.currentTrackId

      // Shuffle playlist -> sticky shuffle enabled + orderedQueue preserved
      window.__sinkExtension.shufflePlaylist('pl-test', true)
      await wait(120)
      const afterShufflePl = window.__sinkApp.getState().player

      // Native bridge received latest state snapshot
      const lastNativeState = [...window.__nativeSpaMsgs].reverse().find((m) => m.type === 'sinkState')

      return {
        initialPath,
        sawAppReady,
        afterPlay1Id: afterPlay1.currentTrackId,
        afterPlay1Playing: afterPlay1.isPlaying,
        afterPlay1QueueLen: afterPlay1.queue.length,
        meta1,
        afterSeek,
        afterPause,
        afterResume,
        afterNext,
        meta2,
        afterLockScreenNext,
        afterPrevToStart,
        repeatOn,
        afterRepeatWrap,
        shuffleOn: afterShufflePl.shuffle,
        shuffleQueueLen: afterShufflePl.queue.length,
        orderedQueueLen: afterShufflePl.orderedQueue.length,
        lastNativeTrackId: lastNativeState?.player?.currentTrackId,
        lastNativeShuffle: lastNativeState?.player?.shuffle,
      }
    })

    assert.equal(spaAudit.initialPath, '/app/library', 'Root "/" MUST auto-redirect to /app/library')
    assert.equal(spaAudit.sawAppReady, true, 'SPA MUST emit sinkAppReady to native bridge')
    assert.equal(spaAudit.afterPlay1Id, 't1')
    assert.equal(spaAudit.afterPlay1Playing, true)
    assert.equal(spaAudit.afterPlay1QueueLen, 3)
    assert.equal(spaAudit.meta1?.title, 'Track One')
    assert.equal(spaAudit.meta1?.art, 'https://i.scdn.co/image/cover1')
    assert.equal(spaAudit.afterSeek, 75, 'seekTo MUST update SPA playback position directly')
    assert.equal(spaAudit.afterPause, false)
    assert.equal(spaAudit.afterResume, true)
    assert.equal(spaAudit.afterNext, 't2')
    assert.equal(spaAudit.meta2?.title, 'Track Two')
    assert.equal(
      spaAudit.meta2?.art,
      'https://i.ytimg.com/vi/yt222222222/hqdefault.jpg',
      'Track without artworkUrl MUST fall back to YouTube hqdefault thumbnail on Lock Screen',
    )
    assert.equal(spaAudit.afterLockScreenNext, 't3', 'Lock Screen Next MUST advance real Sink SPA queue')
    assert.equal(spaAudit.afterPrevToStart, 't1')
    assert.equal(spaAudit.repeatOn, true)
    assert.equal(spaAudit.afterRepeatWrap, 't3')
    assert.equal(spaAudit.shuffleOn, true, 'shufflePlaylist MUST turn on sticky shuffle in SPA')
    assert.equal(spaAudit.shuffleQueueLen, 3)
    assert.equal(spaAudit.orderedQueueLen, 3)
    assert.ok(spaAudit.lastNativeTrackId, 'Native bridge must receive synced trackId')
    assert.equal(spaAudit.lastNativeShuffle, true, 'Native bridge must receive synced shuffle flag')

    // 6b. Hide/Restore Player Chrome E2E (persists across reload, keeps YoutubePlayer & bridge working)
    const hideCheck = await spaPage.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const hideBtn = document.querySelector('button[aria-label="Скрыть плеер"]')
      if (!hideBtn) return { missingHideBtn: true }
      const beforeTrackId = window.__sinkApp.getState().player.currentTrackId
      hideBtn.click()
      await wait(80)

      const shellHidden = document.querySelector('.app-shell')?.classList.contains('is-player-hidden') === true
      const footerHidden = document.querySelector('.player-chrome')?.classList.contains('is-hidden') === true
      const restoreVisible = Boolean(document.querySelector('button[aria-label="Показать плеер"]'))
      const ytDockMounted = Boolean(document.querySelector('.yt-dock .yt-player-host'))
      const storedAfterHide = window.localStorage.getItem('sink.playerHidden')

      // Next track via native bridge must STILL work while player chrome is hidden
      window.__sinkExtension.nextTrack()
      await wait(100)
      const trackAfterHiddenNext = window.__sinkApp.getState().player.currentTrackId

      return {
        missingHideBtn: false,
        shellHidden,
        footerHidden,
        restoreVisible,
        ytDockMounted,
        storedAfterHide,
        nextStillWorked: trackAfterHiddenNext !== beforeTrackId,
      }
    })
    assert.equal(hideCheck.missingHideBtn, false, 'PlayerChrome MUST expose Скрыть плеер button')
    assert.equal(hideCheck.shellHidden, true, 'Hiding player MUST apply .app-shell.is-player-hidden')
    assert.equal(hideCheck.footerHidden, true, 'Hiding player MUST apply .player-chrome.is-hidden')
    assert.equal(hideCheck.restoreVisible, true, 'Hiding player MUST show Показать плеер restore pill')
    assert.equal(hideCheck.ytDockMounted, true, 'Hiding player MUST keep YoutubePlayer mounted in DOM')
    assert.equal(hideCheck.storedAfterHide, '1', 'Hiding player MUST persist sink.playerHidden=1')
    assert.equal(hideCheck.nextStillWorked, true, 'Native bridge nextTrack MUST still work when player UI is hidden')

    // Reload SPA and confirm hidden preference persisted, then restore
    await spaPage.reload({ waitUntil: 'networkidle' })
    await spaPage.waitForFunction(() => Boolean(window.__sinkApp), { timeout: 5000 })
    const restoreCheck = await spaPage.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const persistedHidden =
        document.querySelector('.app-shell')?.classList.contains('is-player-hidden') === true &&
        document.querySelector('.player-chrome')?.classList.contains('is-hidden') === true
      const restoreBtn = document.querySelector('button[aria-label="Показать плеер"]')
      if (restoreBtn) restoreBtn.click()
      await wait(80)
      const visibleAgain =
        document.querySelector('.app-shell')?.classList.contains('is-player-hidden') === false &&
        document.querySelector('.player-chrome')?.classList.contains('is-hidden') === false &&
        !document.querySelector('button[aria-label="Показать плеер"]')
      const storedAfterRestore = window.localStorage.getItem('sink.playerHidden')
      return { persistedHidden, visibleAgain, storedAfterRestore }
    })
    assert.equal(restoreCheck.persistedHidden, true, 'Hidden player state MUST persist across reload')
    assert.equal(restoreCheck.visibleAgain, true, 'Clicking Показать плеер MUST restore PlayerChrome')
    assert.equal(restoreCheck.storedAfterRestore, '0', 'Restoring player MUST persist sink.playerHidden=0')

    // 7. Cold-start Play E2E: tap Play BEFORE window.__sinkApp mounts AND BEFORE YT.Player.onReady fires
    const coldPage = await browser.newPage()
    await coldPage.addInitScript(
      ({ mediaSrc, bridgeSrc }) => {
        window.__coldYtCalls = []
        // Simulate YouTube IFrame API where onReady fires asynchronously 180ms after construction
        window.YT = {
          PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
          Player: function MockYTPlayer(_el, opts) {
            let ready = false
            let state = -1
            window.__coldYtCalls.push({ op: 'ctor', videoId: opts.videoId || null, autoplay: opts.playerVars?.autoplay })
            const inst = {
              loadVideoById: (id) => {
                if (!ready) throw new Error('YT player not ready yet')
                state = 1
                window.__coldYtCalls.push({ op: 'loadVideoById', id })
                setTimeout(() => opts.events?.onStateChange?.({ data: 1 }), 20)
              },
              cueVideoById: (id) => {
                if (!ready) throw new Error('YT player not ready yet')
                state = 5
                window.__coldYtCalls.push({ op: 'cueVideoById', id })
              },
              playVideo: () => {
                if (!ready) throw new Error('YT player not ready yet')
                state = 1
                window.__coldYtCalls.push({ op: 'playVideo' })
                setTimeout(() => opts.events?.onStateChange?.({ data: 1 }), 20)
              },
              pauseVideo: () => {
                if (!ready) throw new Error('YT player not ready yet')
                state = 2
                window.__coldYtCalls.push({ op: 'pauseVideo' })
              },
              getPlayerState: () => state,
              getDuration: () => 200,
              getCurrentTime: () => 1,
              seekTo: () => {},
            }
            setTimeout(() => {
              ready = true
              opts.events?.onReady?.({ target: inst })
            }, 180)
            return inst
          },
        }

        window.localStorage.setItem(
          'sink.library.v1',
          JSON.stringify({
            playlists: [
              { id: 'pl-cold', name: 'Cold Start', trackIds: ['cold-t1', 'cold-t2'], platform: 'spotify' },
            ],
            tracks: {
              'cold-t1': {
                id: 'cold-t1',
                title: 'Cold Track 1',
                artist: 'Cold Artist',
                durationSec: 200,
                youtubeId: 'ytCOLD11111',
                matchStatus: 'matched',
              },
              'cold-t2': {
                id: 'cold-t2',
                title: 'Cold Track 2',
                artist: 'Cold Artist',
                durationSec: 210,
                youtubeId: 'ytCOLD22222',
                matchStatus: 'matched',
              },
            },
          }),
        )
        window.localStorage.setItem(
          'sink.player.v1',
          JSON.stringify({
            currentTrackId: 'cold-t1',
            queue: ['cold-t1', 'cold-t2'],
            orderedQueue: ['cold-t1', 'cold-t2'],
            isPlaying: false,
            positionSec: 0,
            repeat: false,
          }),
        )

        window.__coldNativeMsgs = []
        window.webkit = {
          messageHandlers: {
            sinkMediaBridge: { postMessage: () => {} },
            sinkExtensionBridge: { postMessage: (m) => window.__coldNativeMsgs.push(m) },
          },
        }
        eval(mediaSrc)
        eval(bridgeSrc)
        // Fire play() immediately BEFORE React mounts window.__sinkApp!
        window.__sinkExtension.play()
      },
      { mediaSrc: mediaScript, bridgeSrc: sinkBridgeScript },
    )

    await coldPage.goto(`http://127.0.0.1:${port}/app/library`, { waitUntil: 'networkidle' })
    const coldResult = await coldPage.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      await wait(450)
      return {
        appMounted: Boolean(window.__sinkApp),
        player: window.__sinkApp?.getState()?.player || null,
        ytCalls: window.__coldYtCalls,
        lastNativeState: [...window.__coldNativeMsgs].reverse().find((m) => m.type === 'sinkState'),
      }
    })
    await coldPage.close()

    assert.equal(coldResult.appMounted, true, 'Cold-start SPA must mount window.__sinkApp')
    assert.equal(coldResult.player?.currentTrackId, 'cold-t1', 'Cold-start must keep restored track')
    assert.equal(coldResult.player?.isPlaying, true, 'Cold-start queued play() must start playing once SPA mounts')
    assert.ok(
      coldResult.ytCalls.some((c) => c.op === 'ctor' && c.videoId === 'ytCOLD11111') &&
        coldResult.ytCalls.some((c) => c.op === 'playVideo' || (c.op === 'loadVideoById' && c.id === 'ytCOLD11111')),
      `Cold-start must construct ytCOLD11111 and start playback after delayed YT onReady (got: ${JSON.stringify(coldResult.ytCalls)})`,
    )
    assert.equal(
      coldResult.ytCalls.some((c) => c.op === 'pauseVideo'),
      false,
      `Cold-start must NOT stale-closure pauseVideo on YT onReady (got: ${JSON.stringify(coldResult.ytCalls)})`,
    )
    assert.equal(coldResult.lastNativeState?.player?.isPlaying, true, 'Native bridge must reflect playing state')

    // -----------------------------------------------------------------------
    // Test 8: Next / Prev Track Switching E2E (unmatched skip, stale 1-item queue
    // recovery, manual wrap at end of queue, cold-start queued nextTrack, and
    // MediaBackgroundingScript pause guard during track-switch window)
    // -----------------------------------------------------------------------
    const nextPage = await browser.newPage()
    await nextPage.addInitScript(
      ({ mediaSrc, bridgeSrc }) => {
        window.__nextYtCalls = []
        window.__trackSwitchPlayCalls = 0
        HTMLMediaElement.prototype.play = function () {
          window.__trackSwitchPlayCalls += 1
          return Promise.resolve()
        }
        window.YT = {
          PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
          Player: function MockNextYTPlayer(_el, opts) {
            let ready = false
            let state = -1
            const inst = {
              loadVideoById: (id) => {
                if (!ready) throw new Error('YT player not ready yet')
                state = 3
                window.__nextYtCalls.push({ op: 'loadVideoById', id })
                // Simulate YouTube emitting transient PAUSED before PLAYING on track switch
                setTimeout(() => {
                  state = 2
                  opts.events?.onStateChange?.({ data: 2 })
                }, 15)
                setTimeout(() => {
                  state = 1
                  opts.events?.onStateChange?.({ data: 1 })
                }, 40)
              },
              cueVideoById: (id) => {
                state = 5
                window.__nextYtCalls.push({ op: 'cueVideoById', id })
              },
              playVideo: () => {
                state = 1
                window.__nextYtCalls.push({ op: 'playVideo' })
                setTimeout(() => opts.events?.onStateChange?.({ data: 1 }), 15)
              },
              pauseVideo: () => {
                state = 2
                window.__nextYtCalls.push({ op: 'pauseVideo' })
              },
              getPlayerState: () => state,
              getDuration: () => 200,
              getCurrentTime: () => 5,
              seekTo: () => {},
            }
            setTimeout(() => {
              ready = true
              opts.events?.onReady?.({ target: inst })
            }, 60)
            return inst
          },
        }

        window.localStorage.setItem(
          'sink.library.v1',
          JSON.stringify({
            playlists: [
              { id: 'pl-next', name: 'Next Test', trackIds: ['n1', 'n-unmatched', 'n2'], platform: 'spotify' },
            ],
            tracks: {
              n1: {
                id: 'n1',
                title: 'Track 1',
                artist: 'Artist',
                durationSec: 200,
                youtubeId: 'ytNEXT11111',
                matchStatus: 'matched',
              },
              'n-unmatched': {
                id: 'n-unmatched',
                title: 'No Video',
                artist: 'Artist',
                durationSec: 180,
                matchStatus: 'unmatched',
              },
              n2: {
                id: 'n2',
                title: 'Track 2',
                artist: 'Artist',
                durationSec: 220,
                youtubeId: 'ytNEXT22222',
                matchStatus: 'matched',
              },
            },
          }),
        )
        // Simulate stale 1-item queue (e.g. played before remaining playlist tracks finished importing)
        window.localStorage.setItem(
          'sink.player.v1',
          JSON.stringify({
            currentTrackId: 'n1',
            queue: ['n1'],
            orderedQueue: ['n1'],
            isPlaying: false,
            positionSec: 0,
            repeat: false,
          }),
        )

        window.webkit = {
          messageHandlers: {
            sinkMediaBridge: { postMessage: () => {} },
            sinkExtensionBridge: { postMessage: () => {} },
          },
        }
        eval(mediaSrc)
        eval(bridgeSrc)
        // Fire nextTrack() BEFORE React mounts window.__sinkApp!
        window.__sinkExtension.nextTrack()
      },
      { mediaSrc: mediaScript, bridgeSrc: sinkBridgeScript },
    )

    await nextPage.goto(`http://127.0.0.1:${port}/app/library`, { waitUntil: 'networkidle' })
    const nextResult = await nextPage.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      await wait(300)
      const afterColdNext = {
        currentTrackId: window.__sinkApp.getState().player.currentTrackId,
        isPlaying: window.__sinkApp.getState().player.isPlaying,
        queue: window.__sinkApp.getState().player.queue,
      }

      // Now on last track (n2) with repeat=false: manual Next MUST wrap to n1 and load ytNEXT11111
      window.__sinkExtension.nextTrack()
      await wait(160)
      const afterManualWrap = {
        currentTrackId: window.__sinkApp.getState().player.currentTrackId,
        isPlaying: window.__sinkApp.getState().player.isPlaying,
      }

      // Verify MediaBackgroundingScript auto-resumes newly loaded track on canplay even after
      // YouTube's internal video.pause() during loadVideoById in a track-switch window.
      const beforeSwitchPlayCalls = window.__trackSwitchPlayCalls
      const vid = document.createElement('video')
      document.body.appendChild(vid)
      window.__sinkBrowserMediaGuard.armTrackSwitchPlayback()
      // Simulate YouTube internal video.pause() while swapping video source
      vid.pause()
      Object.defineProperty(vid, 'paused', { configurable: true, get: () => true })
      Object.defineProperty(vid, 'ended', { configurable: true, get: () => false })
      vid.dispatchEvent(new Event('canplay'))
      const resumedCount = window.__trackSwitchPlayCalls - beforeSwitchPlayCalls

      return {
        afterColdNext,
        afterManualWrap,
        ytCalls: window.__nextYtCalls,
        resumedDuringTrackSwitch: resumedCount,
      }
    })
    await nextPage.close()

    assert.equal(
      nextResult.afterColdNext.currentTrackId,
      'n2',
      'Queued cold-start nextTrack MUST recover stale 1-item queue and skip unmatched track to n2',
    )
    assert.equal(nextResult.afterColdNext.isPlaying, true)
    assert.deepEqual(nextResult.afterColdNext.queue, ['n1', 'n2'])
    assert.ok(
      nextResult.ytCalls.some((c) => c.op === 'loadVideoById' && c.id === 'ytNEXT22222'),
      `Next MUST call loadVideoById for n2 (got: ${JSON.stringify(nextResult.ytCalls)})`,
    )
    assert.equal(
      nextResult.afterManualWrap.currentTrackId,
      'n1',
      'Manual Next on last track with repeat=false MUST wrap to first playable track',
    )
    assert.equal(nextResult.afterManualWrap.isPlaying, true)
    assert.ok(
      nextResult.ytCalls.some((c) => c.op === 'loadVideoById' && c.id === 'ytNEXT11111'),
      `Wrapped Next MUST call loadVideoById for n1 (got: ${JSON.stringify(nextResult.ytCalls)})`,
    )
    assert.ok(
      nextResult.resumedDuringTrackSwitch >= 1,
      'YouTube internal pause() during track-switch window must NOT block auto-resume on canplay',
    )

    // -----------------------------------------------------------------------
    // Test 9: AdBlockerScript.js (YouTube payload strip, ad-skipper, popup guard,
    // toggleable cosmetic CSS, and localhost exemption)
    // -----------------------------------------------------------------------
    const adPage = await browser.newPage()
    await adPage.route('https://m.youtube.com/**', async (route) => {
      const u = route.request().url()
      if (u.includes('/youtubei/v1/player')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            videoDetails: { videoId: 'abc123', title: 'Real Video' },
            adPlacements: [{ adPlacementRenderer: { id: 'pre-roll-1' } }],
            playerAds: [{ playerLegacyDesktopWatchAdsRenderer: {} }],
            adSlots: [{ adSlotRenderer: { id: 'slot-1' } }],
            adBreakHeartbeatParams: 'heartbeat',
          }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><head><title>YouTube</title></head><body>
          <ytm-promoted-sparkles-web-renderer id="promo">Ad</ytm-promoted-sparkles-web-renderer>
          <div id="movie_player" class="html5-video-player ad-showing">
            <video id="ytv"></video>
            <button class="ytp-ad-skip-button" onclick="window.__skipClicked = true">Skip</button>
          </div>
          <script>
            window.ytInitialPlayerResponse = {
              videoDetails: { videoId: 'init123' },
              adPlacements: [{ id: 'init-ad' }],
              playerAds: [{ id: 'init-pad' }]
            };
          </script>
        </body></html>`,
      })
    })
    await adPage.addInitScript(
      ({ adSrc }) => {
        window.__adMsgs = []
        window.__openedUrls = []
        window.open = (u) => {
          window.__openedUrls.push(u)
          return { closed: false }
        }
        window.webkit = {
          messageHandlers: {
            sinkAdBlockerBridge: { postMessage: (m) => window.__adMsgs.push(m) },
          },
        }
        eval(adSrc)
      },
      { adSrc: adBlockerScript },
    )
    await adPage.goto('https://m.youtube.com/watch?v=abc123', { waitUntil: 'load' })
    const adAudit = await adPage.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const vid = document.getElementById('ytv')
      let seekedTo = 0
      Object.defineProperty(vid, 'duration', { configurable: true, get: () => 15 })
      Object.defineProperty(vid, 'currentTime', {
        configurable: true,
        get: () => seekedTo,
        set: (v) => { seekedTo = v },
      })

      const fetchRes = await fetch('https://m.youtube.com/youtubei/v1/player', { method: 'POST' })
      const fetchJson = await fetchRes.json()

      // Verify mobile YouTube deep singleColumnWatchNextResults JSON.parse stripping (depth 10)
      const mobileParsed = JSON.parse(JSON.stringify({
        contents: {
          singleColumnWatchNextResults: {
            results: {
              results: {
                contents: [
                  {
                    itemSectionRenderer: {
                      contents: [
                        { adSlotRenderer: { id: 'mobile-feed-ad' } },
                        { compactVideoRenderer: { videoId: 'keep1' } },
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
        adBreakParams: 'midroll-params',
      }))
      const mobileFeedItems = mobileParsed.contents.singleColumnWatchNextResults.results.results.contents[0].itemSectionRenderer.contents

      // Verify XMLHttpRequest stripping for YouTube Innertube responses
      const xhrParsed = await new Promise((resolve) => {
        const xhr = new XMLHttpRequest()
        xhr.open('POST', 'https://m.youtube.com/youtubei/v1/player')
        xhr.onload = () => resolve(JSON.parse(xhr.responseText))
        xhr.send()
      })

      const blockedPopup = window.open('https://popads.net/pop')
      const allowedPopup = window.open('https://example.com/ok')

      await wait(220)
      const promoDisplayWhenOn = window.getComputedStyle(document.getElementById('promo')).display
      const videoMutedDuringAd = vid.muted
      const playbackRateDuringAd = vid.playbackRate
      const skipClicked = Boolean(window.__skipClicked)

      // Clear ad-showing and verify mute + playbackRate are restored
      document.getElementById('movie_player').classList.remove('ad-showing')
      await wait(220)
      const videoMutedAfterAd = vid.muted
      const playbackRateAfterAd = vid.playbackRate

      // Toggle ad blocker OFF via postMessage (same path Settings toggle uses for child frames)
      window.postMessage({ __sinkAdBlockerCmd: 'setEnabled', enabled: false, blockPopups: false }, '*')
      await wait(60)
      const promoDisplayWhenOff = window.getComputedStyle(document.getElementById('promo')).display
      const enabledAfterToggleOff = window.__sinkAdBlocker.isEnabled()

      // Toggle back ON and verify cosmetic CSS re-attaches
      window.__sinkAdBlocker.setEnabled(true, true)
      const promoDisplayWhenBackOn = window.getComputedStyle(document.getElementById('promo')).display

      return {
        initAdsLeft: window.ytInitialPlayerResponse?.adPlacements?.length ?? -1,
        fetchAdsLeft: (fetchJson.adPlacements?.length ?? 0) + (fetchJson.playerAds?.length ?? 0) + (fetchJson.adSlots?.length ?? 0),
        fetchTitle: fetchJson.videoDetails?.title,
        mobileFeedItemsCount: mobileFeedItems.length,
        mobileFeedKeptId: mobileFeedItems[0]?.compactVideoRenderer?.videoId,
        mobileAdBreakParamsLeft: Boolean(mobileParsed.adBreakParams),
        xhrAdsLeft: (xhrParsed.adPlacements?.length ?? 0) + (xhrParsed.playerAds?.length ?? 0),
        blockedPopupWasNull: blockedPopup === null,
        allowedPopupOpened: allowedPopup !== null && window.__openedUrls.includes('https://example.com/ok'),
        seekedTo,
        skipClicked,
        videoMutedDuringAd,
        playbackRateDuringAd,
        videoMutedAfterAd,
        playbackRateAfterAd,
        promoDisplayWhenOn,
        promoDisplayWhenOff,
        promoDisplayWhenBackOn,
        enabledAfterToggleOff,
        totalReportedBlocked: window.__adMsgs.reduce((acc, m) => acc + (m.count || 0), 0),
      }
    })
    await adPage.close()

    assert.equal(adAudit.initAdsLeft, 0, 'ytInitialPlayerResponse adPlacements MUST be stripped')
    assert.equal(adAudit.fetchAdsLeft, 0, 'YouTube /youtubei/v1/player ads MUST be stripped')
    assert.equal(adAudit.fetchTitle, 'Real Video', 'YouTube videoDetails MUST stay intact')
    assert.equal(adAudit.mobileFeedItemsCount, 1, 'Mobile singleColumnWatchNextResults adSlotRenderer MUST be pruned')
    assert.equal(adAudit.mobileFeedKeptId, 'keep1', 'Real mobile video renderer MUST stay intact')
    assert.equal(adAudit.mobileAdBreakParamsLeft, false, 'adBreakParams MUST be stripped')
    assert.equal(adAudit.xhrAdsLeft, 0, 'XHR YouTube /youtubei/v1/player ads MUST be stripped')
    assert.equal(adAudit.blockedPopupWasNull, true, 'Ad pop-under window.open MUST be blocked')
    assert.equal(adAudit.allowedPopupOpened, true, 'Normal window.open MUST still work')
    assert.ok(adAudit.seekedTo > 14, 'In-player YouTube ad MUST fast-forward to end')
    assert.equal(adAudit.skipClicked, true, 'Skip Ad button MUST be clicked automatically')
    assert.equal(adAudit.videoMutedDuringAd, true, 'In-player ad MUST be muted')
    assert.equal(adAudit.playbackRateDuringAd, 16, 'In-player ad MUST accelerate to 16x')
    assert.equal(adAudit.videoMutedAfterAd, false, 'Original mute state MUST restore after ad ends')
    assert.equal(adAudit.playbackRateAfterAd, 1, 'Original playbackRate MUST restore after ad ends')
    assert.equal(adAudit.promoDisplayWhenOn, 'none', 'YouTube promoted banner MUST be hidden when enabled')
    assert.equal(adAudit.enabledAfterToggleOff, false, 'postMessage setEnabled(false) MUST disable ad blocker live')
    assert.notEqual(adAudit.promoDisplayWhenOff, 'none', 'Cosmetic CSS MUST detach immediately when disabled')
    assert.equal(adAudit.promoDisplayWhenBackOn, 'none', 'Cosmetic CSS MUST re-attach when re-enabled')
    assert.ok(adAudit.totalReportedBlocked >= 4, `Blocked ad count must report to Swift (got ${adAudit.totalReportedBlocked})`)

    // Localhost exemption: AdBlockerScript must NOT activate on 127.0.0.1 Sink SPA
    const localAdPage = await browser.newPage()
    await localAdPage.addInitScript(({ adSrc }) => { eval(adSrc) }, { adSrc: adBlockerScript })
    await localAdPage.goto(`http://127.0.0.1:${port}/app/library`, { waitUntil: 'domcontentloaded' })
    const localInstalled = await localAdPage.evaluate(() => Boolean(window.__sinkAdBlockerInstalled))
    await localAdPage.close()
    assert.equal(localInstalled, false, 'AdBlockerScript MUST NOT activate on 127.0.0.1 local Sink server')

    // -----------------------------------------------------------------------
    // Test 9b: HDRezka (hdrezka.film) pre-roll & VAST ad blocking + toggle
    // -----------------------------------------------------------------------
    const rezkaPage = await browser.newPage()
    await rezkaPage.route('https://hdrezka.film/**', async (route) => {
      const url = route.request().url()
      if (url.includes('/ajax/get_cdn_series')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            url: '[720p]https://stream.cdn/movie.mp4',
            preroll: 'https://ads.videoroll.net/vast.xml',
            midroll: 'https://advmaker.net/midroll.xml',
            vast: 'https://hdrezka.film/preroll.xml',
          }),
        })
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html><head><meta charset="utf-8"><title>HDRezka</title></head><body>
          <div id="branding">Branding Banner</div>
          <div class="b-player__ad">Player Ad Banner</div>
          <div class="preroll-overlay">Preroll Overlay</div>
          <div id="player"></div>
          <div class="player-controls"><button id="skip-ru" class="skip-ad-btn">Пропустить рекламу</button></div>
        </body></html>`,
      })
    })
    await rezkaPage.route('https://ads.videoroll.net/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/xml', body: '<VAST><Ad id="real-ad"/></VAST>' })
    })
    await rezkaPage.addInitScript(({ adSrc }) => {
      window.__SINK_ADBLOCK_CONFIG__ = { enabled: true, blockPopups: true }
      eval(adSrc)
    }, { adSrc: adBlockerScript })
    await rezkaPage.goto('https://hdrezka.film/films/drama/12345-test.html', { waitUntil: 'domcontentloaded' })
    const rezkaAudit = await rezkaPage.evaluate(async () => {
      // 1. Playerjs constructor should strip preroll / midroll / vast keys while enabled
      let capturedCfgOn = null
      window.Playerjs = function FakePlayerjs(cfg) {
        capturedCfgOn = cfg
        this.cfg = cfg
      }
      new window.Playerjs({
        id: 'player',
        file: 'https://stream.cdn/movie.mp4',
        preroll: 'https://ads.videoroll.net/vast.xml',
        midroll: 'https://advmaker.net/mid.xml',
        vast: 'https://hdrezka.film/vast.xml',
      })

      // 2. fetch() to VAST / preroll XML must immediately resolve to empty <VAST version="3.0"></VAST>
      const vastRes = await fetch('https://ads.videoroll.net/vast.xml')
      const vastTextOn = await vastRes.text()

      // 3. XHR to VAST URL must also resolve to empty VAST XML
      const xhrVastText = await new Promise((resolve) => {
        const xhr = new XMLHttpRequest()
        xhr.open('GET', 'https://hdrezka.film/ad/preroll.xml')
        xhr.onload = () => resolve(xhr.responseText)
        xhr.send()
      })

      // 4. /ajax/get_cdn_series must strip preroll/midroll/vast while preserving movie url
      const ajaxRes = await fetch('https://hdrezka.film/ajax/get_cdn_series', { method: 'POST' })
      const ajaxJson = await ajaxRes.json()

      // 5. Cosmetic CSS hides #branding and .b-player__ad when ON
      const brandingDisplayOn = getComputedStyle(document.getElementById('branding')).display

      // 6. Skip button ("Пропустить рекламу") gets auto-clicked
      let skipRuClicked = false
      const skipBtn = document.getElementById('skip-ru')
      skipBtn.addEventListener('click', () => { skipRuClicked = true })
      await new Promise((r) => setTimeout(r, 400))

      // 7. Live Settings toggle OFF restores Playerjs preroll config, real VAST fetch, and cosmetic CSS
      window.__sinkAdBlocker.setEnabled(false, true)
      let capturedCfgOff = null
      window.Playerjs = function FakePlayerjsOff(cfg) {
        capturedCfgOff = cfg
      }
      new window.Playerjs({
        id: 'player',
        file: 'https://stream.cdn/movie.mp4',
        preroll: 'https://ads.videoroll.net/vast.xml',
      })
      const vastResOff = await fetch('https://ads.videoroll.net/vast.xml')
      const vastTextOff = await vastResOff.text()
      const brandingDisplayOff = getComputedStyle(document.getElementById('branding')).display

      return {
        onHasPreroll: 'preroll' in (capturedCfgOn || {}),
        onHasMidroll: 'midroll' in (capturedCfgOn || {}),
        onHasVast: 'vast' in (capturedCfgOn || {}),
        onKeptFile: capturedCfgOn && capturedCfgOn.file,
        vastTextOn,
        xhrVastText,
        ajaxUrl: ajaxJson.url,
        ajaxHasPreroll: 'preroll' in ajaxJson,
        ajaxHasVast: 'vast' in ajaxJson,
        brandingDisplayOn,
        skipRuClicked,
        offHasPreroll: 'preroll' in (capturedCfgOff || {}),
        vastTextOff,
        brandingDisplayOff,
      }
    })
    await rezkaPage.close()

    assert.equal(rezkaAudit.onHasPreroll, false, 'Playerjs preroll MUST be stripped on hdrezka.film when enabled')
    assert.equal(rezkaAudit.onHasMidroll, false, 'Playerjs midroll MUST be stripped on hdrezka.film when enabled')
    assert.equal(rezkaAudit.onHasVast, false, 'Playerjs vast MUST be stripped on hdrezka.film when enabled')
    assert.equal(rezkaAudit.onKeptFile, 'https://stream.cdn/movie.mp4', 'Playerjs movie stream URL MUST stay intact')
    assert.ok(rezkaAudit.vastTextOn.includes('<VAST version="3.0"></VAST>'), 'fetch VAST request MUST return instant empty VAST XML')
    assert.ok(rezkaAudit.xhrVastText.includes('<VAST version="3.0"></VAST>'), 'XHR VAST request MUST return instant empty VAST XML')
    assert.equal(rezkaAudit.ajaxUrl, '[720p]https://stream.cdn/movie.mp4', '/ajax/get_cdn_series movie stream MUST stay intact')
    assert.equal(rezkaAudit.ajaxHasPreroll, false, '/ajax/get_cdn_series preroll MUST be stripped')
    assert.equal(rezkaAudit.ajaxHasVast, false, '/ajax/get_cdn_series vast MUST be stripped')
    assert.equal(rezkaAudit.brandingDisplayOn, 'none', 'HDRezka branding banner MUST be hidden when enabled')
    assert.equal(rezkaAudit.skipRuClicked, true, 'Russian Skip Ad button MUST be clicked automatically')
    assert.equal(rezkaAudit.offHasPreroll, true, 'Toggling ad blocker OFF MUST preserve Playerjs preroll')
    assert.ok(rezkaAudit.vastTextOff.includes('real-ad'), 'Toggling ad blocker OFF MUST allow real VAST response')
    assert.notEqual(rezkaAudit.brandingDisplayOff, 'none', 'Toggling ad blocker OFF MUST restore HDRezka cosmetic elements')

    // -----------------------------------------------------------------------
    // Test 10: Cold-start Sink playback with empty localStorage (trackFallback),
    // .sink-ios-embedded class, YT host fallback (youtube.com -> youtube-nocookie.com),
    // and kickIframePlay clicking .ytp-large-play-button inside child YouTube iframe
    // -----------------------------------------------------------------------
    const fallbackColdPage = await browser.newPage()
    await fallbackColdPage.route('https://www.youtube.com/iframe_api', (route) => route.abort())
    await fallbackColdPage.route('https://www.youtube.com/embed/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><body>
          <video id="yt-cued" playsinline></video>
          <button class="ytp-large-play-button" onclick="window.__bigPlayClicked = true">Play</button>
          <script>
            const v = document.getElementById('yt-cued');
            Object.defineProperty(v, 'paused', { configurable: true, get: () => true });
            Object.defineProperty(v, 'readyState', { configurable: true, get: () => 0 });
            window.__bigPlayClicked = false;
            window.addEventListener('message', (e) => {
              if (e.data && e.data.__testQuery === 'bigPlay') {
                window.parent.postMessage({ __testReply: 'bigPlay', clicked: window.__bigPlayClicked }, '*');
              }
            });
          </script>
        </body></html>`,
      })
    })
    await fallbackColdPage.addInitScript(
      ({ mediaSrc, bridgeSrc }) => {
        window.__ytHosts = []
        window.__ytInstances = []
        window.webkit = {
          messageHandlers: {
            sinkExtensionBridge: { postMessage: () => {} },
            sinkMediaBridge: { postMessage: () => {} },
          },
        }
        if (window === window.top) {
          window.YT = {
            PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
            Player: class MockYT {
              constructor(el, opts) {
                window.__ytHosts.push(opts.host || '')
                this.opts = opts
                this.vid = opts.videoId
                window.__ytInstances.push(this)
                const iframe = document.createElement('iframe')
                iframe.src = 'https://www.youtube.com/embed/' + opts.videoId
                el.appendChild(iframe)
                this._iframe = iframe
                setTimeout(() => opts.events?.onReady?.({ target: this }), 20)
              }
              getIframe() { return this._iframe }
              playVideo() { this.opts.events?.onStateChange?.({ data: 1 }) }
              pauseVideo() { this.opts.events?.onStateChange?.({ data: 2 }) }
              loadVideoById(id) { this.vid = id }
              getCurrentTime() { return 0 }
              getDuration() { return 180 }
              seekTo() {}
              destroy() { this._iframe?.remove() }
            },
          }
        }
        eval(mediaSrc)
        if (window === window.top) {
          eval(bridgeSrc)
        }
      },
      { mediaSrc: mediaScript, bridgeSrc: sinkBridgeScript },
    )
    await fallbackColdPage.goto(`http://127.0.0.1:${port}/app/library`, { waitUntil: 'networkidle' })
    const coldAudit = await fallbackColdPage.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const hasEmbeddedClass = document.documentElement.classList.contains('sink-ios-embedded')
      const fallbackTrack = {
        id: 'cold-t1',
        title: 'Cold Start Song',
        artist: 'Embedded Artist',
        durationSec: 215,
        youtubeId: 'dQw4w9WgXcQ',
        matchStatus: 'matched',
      }
      // Call playTrackById BEFORE any library sync — must inject fallbackTrack and play!
      const ok = window.__sinkExtension.playTrackById('cold-t1', ['cold-t1'], fallbackTrack)
      await wait(120)
      const firstHost = window.__ytHosts[0] || ''

      // Trigger kickIframePlay and query child YouTube iframe if .ytp-large-play-button was clicked
      window.__sinkBrowserMediaGuard.kickIframePlay()
      await wait(120)
      const bigPlayClicked = await new Promise((resolve) => {
        const handler = (ev) => {
          if (ev.data && ev.data.__testReply === 'bigPlay') {
            window.removeEventListener('message', handler)
            resolve(Boolean(ev.data.clicked))
          }
        }
        window.addEventListener('message', handler)
        const iframe = document.querySelector('iframe')
        iframe?.contentWindow?.postMessage({ __testQuery: 'bigPlay' }, '*')
        setTimeout(() => resolve(false), 600)
      })

      // Trigger YouTube error 153 and verify automatic in-app fallback to youtube-nocookie.com
      const firstInstance = window.__ytInstances[0]
      firstInstance?.opts?.events?.onError?.({ data: 153 })
      await wait(120)
      const secondHost = window.__ytHosts[1] || ''
      const snap = window.__sinkApp?.getState?.()

      return {
        hasEmbeddedClass,
        ok,
        firstHost,
        secondHost,
        bigPlayClicked,
        currentTrackId: snap?.player?.currentTrackId,
        hasTrackInLibrary: Boolean(snap?.library?.tracks?.['cold-t1']),
      }
    })
    await fallbackColdPage.close()
    assert.equal(coldAudit.hasEmbeddedClass, true, 'SinkBridgeScript MUST set sink-ios-embedded root class')
    assert.equal(coldAudit.ok, true, 'Cold-start playTrackById with trackFallback MUST succeed even on empty localStorage')
    assert.equal(coldAudit.hasTrackInLibrary, true, 'trackFallback MUST inject into React library state')
    assert.equal(coldAudit.currentTrackId, 'cold-t1', 'Cold-start track MUST become currentTrackId')
    assert.equal(coldAudit.firstHost, 'https://www.youtube.com', 'Primary YouTube embed host MUST be www.youtube.com')
    assert.equal(coldAudit.secondHost, 'https://www.youtube-nocookie.com', 'Error 153 MUST trigger in-app fallback to youtube-nocookie.com')
    assert.equal(coldAudit.bigPlayClicked, true, 'kickIframePlay MUST click .ytp-large-play-button inside child YouTube iframe')

    // -----------------------------------------------------------------------
    // Test 11: Lock Screen timeline scrubbing (seekto + setPositionState) while
    // strictly keeping previoustrack/nexttrack as track switch (NEVER ±10s)
    // across both regular web pages and cross-frame Sink + YouTube iframe
    // -----------------------------------------------------------------------
    const scrubPage = await browser.newPage()
    await scrubPage.route('https://scrub-child.test/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><body>
          <video id="childVid"></video>
          <script>
            const cv = document.getElementById('childVid');
            let ct = 10;
            Object.defineProperty(cv, 'duration', { configurable: true, get: () => 240 });
            Object.defineProperty(cv, 'currentTime', {
              configurable: true,
              get: () => ct,
              set: (val) => { ct = val; },
            });
            Object.defineProperty(cv, 'paused', { configurable: true, get: () => false });
            Object.defineProperty(cv, 'ended', { configurable: true, get: () => false });
            Object.defineProperty(cv, 'readyState', { configurable: true, get: () => 4 });
            window.addEventListener('message', (ev) => {
              if (ev.data && ev.data.__runChildSeekTo) {
                window.__capturedHandlers.seekto({ action: 'seekto', seekTime: ev.data.__runChildSeekTo });
                window.parent.postMessage({
                  __childScrubReply: true,
                  childTime: ct,
                  seekBackNull: window.__capturedHandlers.seekbackward === null,
                  seekFwdNull: window.__capturedHandlers.seekforward === null,
                  hasPrev: typeof window.__capturedHandlers.previoustrack === 'function',
                  hasNext: typeof window.__capturedHandlers.nexttrack === 'function',
                  hasSeekTo: typeof window.__capturedHandlers.seekto === 'function',
                  lastPosState: window.__lastPosState,
                }, '*');
              }
            });
          </script>
        </body></html>`,
      })
    })
    await scrubPage.route('https://scrub-parent.test/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><body>
          <video id="topVid"></video>
          <iframe id="ytChild" src="https://scrub-child.test/embed"></iframe>
        </body></html>`,
      })
    })
    await scrubPage.addInitScript(
      ({ mediaSrc }) => {
        window.__capturedHandlers = {}
        window.__lastPosState = null
        if (navigator.mediaSession) {
          const proto = Object.getPrototypeOf(navigator.mediaSession)
          proto.setActionHandler = function (action, handler) {
            window.__capturedHandlers[action] = handler
          }
          navigator.mediaSession.setPositionState = function (st) {
            window.__lastPosState = st
          }
        }
        eval(mediaSrc)
      },
      { mediaSrc: mediaScript },
    )
    await scrubPage.goto('https://scrub-parent.test/', { waitUntil: 'load' })
    const scrubAudit = await scrubPage.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const topVid = document.getElementById('topVid')
      let topTime = 5
      let topPaused = false
      Object.defineProperty(topVid, 'duration', { configurable: true, get: () => 200 })
      Object.defineProperty(topVid, 'currentTime', {
        configurable: true,
        get: () => topTime,
        set: (v) => { topTime = v },
      })
      Object.defineProperty(topVid, 'paused', { configurable: true, get: () => topPaused })
      Object.defineProperty(topVid, 'ended', { configurable: true, get: () => false })
      Object.defineProperty(topVid, 'readyState', { configurable: true, get: () => 4 })

      // Site attempts to install ±10s seekbackward/seekforward AND clear seekto
      navigator.mediaSession.setActionHandler('seekbackward', () => {})
      navigator.mediaSession.setActionHandler('seekforward', () => {})
      navigator.mediaSession.setActionHandler('seekto', null)

      // 1. Regular page Lock Screen scrub via seekto handler
      window.__capturedHandlers.seekto({ action: 'seekto', seekTime: 73.5 })
      const regularSeekTime = topTime
      const regularPosAfterSeek = window.__lastPosState

      // Pause event must keep playbackRate > 0 (WebKit throws TypeError on 0) and set playbackState='paused'
      topPaused = true
      topVid.dispatchEvent(new Event('pause'))
      const posAfterPause = window.__lastPosState
      const playbackStateAfterPause = navigator.mediaSession.playbackState

      // 2. Cross-frame Sink seek forwarding from child YouTube iframe -> parent __sinkExtension.seekTo
      let parentSeekReceived = null
      window.__sinkExtension = {
        seekTo: (sec) => { parentSeekReceived = sec; return true },
        nextTrack: () => true,
        prevTrack: () => true,
      }
      const childReply = await new Promise((resolve) => {
        const onMsg = (ev) => {
          if (ev.data && ev.data.__childScrubReply) {
            window.removeEventListener('message', onMsg)
            resolve(ev.data)
          }
        }
        window.addEventListener('message', onMsg)
        document.getElementById('ytChild').contentWindow.postMessage({ __runChildSeekTo: 92 }, '*')
        setTimeout(() => resolve(null), 600)
      })
      await wait(60)

      return {
        topSeekBackNull: window.__capturedHandlers.seekbackward === null,
        topSeekFwdNull: window.__capturedHandlers.seekforward === null,
        topHasPrev: typeof window.__capturedHandlers.previoustrack === 'function',
        topHasNext: typeof window.__capturedHandlers.nexttrack === 'function',
        topHasSeekTo: typeof window.__capturedHandlers.seekto === 'function',
        regularSeekTime,
        regularPosAfterSeek,
        posAfterPause,
        playbackStateAfterPause,
        childReply,
        parentSeekReceived,
      }
    })
    await scrubPage.close()

    assert.equal(scrubAudit.topSeekBackNull, true, 'seekbackward MUST stay null (never ±10s)')
    assert.equal(scrubAudit.topSeekFwdNull, true, 'seekforward MUST stay null (never ±10s)')
    assert.equal(scrubAudit.topHasPrev, true, 'previoustrack MUST stay registered for track switching')
    assert.equal(scrubAudit.topHasNext, true, 'nexttrack MUST stay registered for track switching')
    assert.equal(scrubAudit.topHasSeekTo, true, 'seekto MUST stay registered for Lock Screen scrubbing')
    assert.equal(scrubAudit.regularSeekTime, 73.5, 'Lock Screen seekto MUST scrub <video>.currentTime')
    assert.equal(scrubAudit.regularPosAfterSeek?.position, 73.5, 'setPositionState MUST report scrubbed position')
    assert.equal(
      scrubAudit.posAfterPause?.playbackRate > 0,
      true,
      'Paused state MUST keep positive playbackRate (WebKit throws TypeError on 0)',
    )
    assert.equal(
      scrubAudit.playbackStateAfterPause,
      'paused',
      'Paused state MUST report playbackState=paused on Lock Screen',
    )
    assert.ok(scrubAudit.childReply, 'Child YouTube iframe MUST respond to seekto')
    assert.equal(scrubAudit.childReply.childTime, 92, 'Child iframe <video> MUST seek immediately to 92s')
    assert.equal(scrubAudit.childReply.seekBackNull, true, 'Child iframe seekbackward MUST stay null')
    assert.equal(scrubAudit.childReply.seekFwdNull, true, 'Child iframe seekforward MUST stay null')
    assert.equal(scrubAudit.childReply.hasPrev, true, 'Child iframe previoustrack MUST stay registered')
    assert.equal(scrubAudit.childReply.hasNext, true, 'Child iframe nexttrack MUST stay registered')
    assert.equal(scrubAudit.parentSeekReceived, 92, 'Child iframe seekto MUST forward remoteSeekTo to parent Sink')

    // -----------------------------------------------------------------------
    // Test 11: Playlist top "Перемешать" (playShuffledQueue + shufflePlaylist)
    // switches away from the OLD currently playing track to the NEW playlist
    // shuffled, clears embedError, and starts playback immediately.
    // -----------------------------------------------------------------------
    const shufflePage = await browser.newPage()
    await shufflePage.route('https://www.youtube.com/iframe_api', (route) => route.abort())
    await shufflePage.addInitScript(({ mediaSrc, bridgeSrc }) => {
      window.__nativeBridgeMsgs = []
      window.webkit = {
        messageHandlers: {
          sinkExtensionBridge: {
            postMessage: (m) => window.__nativeBridgeMsgs.push(m),
          },
          mediaBridge: { postMessage: () => {} },
        },
      }
      // Fake YT.Player so we verify playback actually loads the NEW playlist's videoId
      window.__ytCreatedVideoIds = []
      window.__ytLoadedVideoIds = []
      window.YT = {
        PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
        Player: function FakeYTPlayer(el, opts) {
          this._vid = opts.videoId
          this._state = 1
          window.__ytCreatedVideoIds.push(opts.videoId)
          setTimeout(() => {
            opts.events?.onReady?.({ target: this })
            opts.events?.onStateChange?.({ data: 1, target: this })
          }, 20)
          this.loadVideoById = (vid) => {
            this._vid = vid
            window.__ytLoadedVideoIds.push(vid)
            setTimeout(() => opts.events?.onStateChange?.({ data: 1, target: this }), 10)
          }
          this.cueVideoById = (vid) => { this._vid = vid }
          this.playVideo = () => { opts.events?.onStateChange?.({ data: 1, target: this }) }
          this.pauseVideo = () => { this._state = 2 }
          this.getPlayerState = () => this._state
          this.getCurrentTime = () => 12
          this.getDuration = () => 210
          this.destroy = () => {}
        },
      }
      eval(mediaSrc)
      eval(bridgeSrc)
    }, { mediaSrc: mediaScript, bridgeSrc: sinkBridgeScript })

    await shufflePage.goto(`http://127.0.0.1:${port}/app/library`, { waitUntil: 'networkidle' })
    const shuffleAudit = await shufflePage.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const lib = {
        playlists: [
          { id: 'pl-old', name: 'Old Playlist', trackIds: ['t-old-1'] },
          { id: 'pl-new', name: 'New Playlist', trackIds: ['t-new-1', 't-new-2', 't-new-3'] },
        ],
        tracks: {
          't-old-1': { id: 't-old-1', title: 'What Went Down', artist: 'Foals', durationSec: 301, youtubeId: 'OLDVID00001', matchStatus: 'matched' },
          't-new-1': { id: 't-new-1', title: 'New One', artist: 'Artist A', durationSec: 200, youtubeId: 'NEWVID00001', matchStatus: 'matched' },
          't-new-2': { id: 't-new-2', title: 'New Two', artist: 'Artist B', durationSec: 210, youtubeId: 'NEWVID00002', matchStatus: 'matched' },
          't-new-3': { id: 't-new-3', title: 'New Three', artist: 'Artist C', durationSec: 220, youtubeId: 'NEWVID00003', matchStatus: 'matched' },
        },
      }
      window.__sinkExtension.syncLibraryJSON(JSON.stringify(lib))
      await wait(60)
      // Start playing old track first
      window.__sinkExtension.playTrackById('t-old-1', ['t-old-1'])
      await wait(80)
      const beforeState = window.__sinkApp.getState().player

      // 1. Native shuffle path: playShuffledQueue with new playlist
      window.__sinkExtension.playShuffledQueue(
        't-new-2',
        ['t-new-2', 't-new-3', 't-new-1'],
        ['t-new-1', 't-new-2', 't-new-3'],
        lib.tracks['t-new-2'],
      )
      await wait(100)
      const afterNativeShuffle = window.__sinkApp.getState().player

      // 2. Direct SPA shufflePlaylist path back to pl-new while playing t-old-1
      window.__sinkExtension.playTrackById('t-old-1', ['t-old-1'])
      await wait(60)
      window.__sinkExtension.shufflePlaylist('pl-new', true)
      await wait(100)
      const afterSpaShuffle = window.__sinkApp.getState().player

      return {
        beforeTrack: beforeState.currentTrackId,
        afterNativeTrack: afterNativeShuffle.currentTrackId,
        afterNativeShuffleOn: afterNativeShuffle.shuffle,
        afterNativePlaying: afterNativeShuffle.isPlaying,
        afterNativeQueue: afterNativeShuffle.queue,
        afterNativeError: afterNativeShuffle.embedError,
        afterSpaTrack: afterSpaShuffle.currentTrackId,
        afterSpaShuffleOn: afterSpaShuffle.shuffle,
        afterSpaPlaying: afterSpaShuffle.isPlaying,
        loadedVids: window.__ytLoadedVideoIds,
      }
    })
    await shufflePage.close()

    assert.equal(shuffleAudit.beforeTrack, 't-old-1', 'Should start on old track')
    assert.equal(shuffleAudit.afterNativeTrack, 't-new-2', 'Native playShuffledQueue MUST switch immediately to new playlist track')
    assert.equal(shuffleAudit.afterNativeShuffleOn, true, 'Native playShuffledQueue MUST enable shuffle')
    assert.equal(shuffleAudit.afterNativePlaying, true, 'Native playShuffledQueue MUST start playing')
    assert.deepEqual(shuffleAudit.afterNativeQueue, ['t-new-2', 't-new-3', 't-new-1'], 'Shuffled queue MUST preserve exact native shuffled order')
    assert.equal(shuffleAudit.afterNativeError, null, 'embedError MUST be cleared on shuffle')
    assert.ok(['t-new-1', 't-new-2', 't-new-3'].includes(shuffleAudit.afterSpaTrack), `SPA shufflePlaylist MUST switch to new playlist track (got ${shuffleAudit.afterSpaTrack})`)
    assert.equal(shuffleAudit.afterSpaShuffleOn, true, 'SPA shufflePlaylist MUST enable shuffle')
    assert.equal(shuffleAudit.afterSpaPlaying, true, 'SPA shufflePlaylist MUST start playing')
    assert.ok(shuffleAudit.loadedVids.includes('NEWVID00002'), 'YT.Player MUST load the new shuffled playlist videoId')

    // -------------------------------------------------------------------------
    // 12. Lock-screen audio resilience (no isLockBackgroundWindow crash,
    //     document.hasFocus spoof, sustained lock pause recovery, interruption
    //     handling, and explicit Lock Screen pause still stopping cleanly)
    // -------------------------------------------------------------------------
    const lockPage = await context.newPage()
    await lockPage.addInitScript(() => {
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
      window.__pageErrors = []
      window.addEventListener('error', (e) => {
        window.__pageErrors.push(String(e.message || e.error || 'error'))
      })
    })
    await lockPage.addInitScript({ content: mediaScript })
    await lockPage.goto(`data:text/html;charset=utf-8,${encodeURIComponent('<!doctype html><html><body><video id="v" muted playsinline></video></body></html>')}`)

    const lockAudit = await lockPage.evaluate(async () => {
      const v = document.getElementById('v')
      let playCount = 0
      let pausedState = false
      Object.defineProperty(v, 'paused', {
        configurable: true,
        get() { return pausedState },
      })
      Object.defineProperty(v, 'ended', {
        configurable: true,
        get() { return false },
      })
      HTMLMediaElement.prototype.play.call(v) // registers wasPlaying=true
      // Patch underlying play call by listening for play attempts via a proxy wrapper on v
      const origCallPlay = v.play
      let siteSawPause = 0
      v.addEventListener('pause', () => { siteSawPause += 1 }, false)

      // 1. document.hasFocus must be spoofed to true
      const hasFocusSpoofed = document.hasFocus()

      // 2. Lock screen -> prepareForBackground -> simulate WebKit C++ native pause event
      window.__sinkBrowserMediaGuard.prepareForBackground()
      const lockedFlag = window.__sinkBrowserMediaGuard.isInBackgroundLock()

      pausedState = true
      v.dispatchEvent(new Event('pause', { bubbles: false }))
      await new Promise((r) => setTimeout(r, 80))

      // 3. Audio interruption began -> pauses must NOT be suppressed while interrupted
      window.__sinkBrowserMediaGuard.onAudioInterruptionBegan()
      const lockedDuringInterrupt = window.__sinkBrowserMediaGuard.isInBackgroundLock()
      v.dispatchEvent(new Event('pause', { bubbles: false }))
      const siteSawPauseAfterInterrupt = siteSawPause

      // 4. Interruption ended with shouldResume=true -> guard re-enabled
      window.__sinkBrowserMediaGuard.onAudioInterruptionEnded(true)

      // 5. Explicit Lock Screen Pause action -> must set isExplicitUserPause() and allow pause
      if (window.__nativeActionHandlers.pause) {
        window.__nativeActionHandlers.pause({ action: 'pause' })
      }
      const explicitPauseActive = window.__sinkBrowserMediaGuard.isExplicitUserPause()

      return {
        pageErrors: window.__pageErrors,
        hasFocusSpoofed,
        lockedFlag,
        siteSawPauseBeforeInterrupt: siteSawPauseAfterInterrupt - 1,
        lockedDuringInterrupt,
        siteSawPauseAfterInterrupt,
        explicitPauseActive,
      }
    })
    await lockPage.close()

    assert.deepEqual(lockAudit.pageErrors, [], `Lock-screen media guard must throw zero errors (got ${JSON.stringify(lockAudit.pageErrors)})`)
    assert.equal(lockAudit.hasFocusSpoofed, true, 'document.hasFocus() must be spoofed to true')
    assert.equal(lockAudit.lockedFlag, true, 'isInBackgroundLock() must report true after prepareForBackground')
    assert.equal(lockAudit.siteSawPauseBeforeInterrupt, 0, 'Spurious WebKit C++ pause while locked must be suppressed from reaching site JS')
    assert.equal(lockAudit.lockedDuringInterrupt, false, 'During real AVAudioSession interruption, background lock guard must step aside')
    assert.equal(lockAudit.siteSawPauseAfterInterrupt, 1, 'Pause during real audio interruption must propagate normally')
    assert.equal(lockAudit.explicitPauseActive, true, 'Lock Screen Pause handler must set isExplicitUserPause()')

    // -------------------------------------------------------------------------
    // 13. Lock-screen Next/Prev dedup, track-switch playbackState preservation,
    //     and signed-in 18+ YouTube account WebView remote routing
    // -------------------------------------------------------------------------
    const remotePage = await context.newPage()
    await remotePage.addInitScript(() => {
      window.__nativeActionHandlers = {}
      window.__bridgeMsgs = []
      window.__nextCalls = 0
      window.__sinkExtension = {
        nextTrack() {
          window.__nextCalls += 1
          return true
        },
        prevTrack() {
          return true
        },
      }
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
      window.webkit = {
        messageHandlers: {
          sinkMediaBridge: {
            postMessage(m) {
              window.__bridgeMsgs.push(m)
            },
          },
        },
      }
    })
    await remotePage.addInitScript({ content: mediaScript })
    await remotePage.goto(`data:text/html;charset=utf-8,${encodeURIComponent('<!doctype html><html><body><video id="v" muted playsinline></video></body></html>')}`)

    const remoteAudit = await remotePage.evaluate(async () => {
      const v = document.getElementById('v')
      // 1. Native MPRemoteCommandCenter marks 'next' handled -> duplicate MediaSession nexttrack must NOT double-skip
      window.__sinkBrowserMediaGuard.markRemoteCommandHandled('next')
      if (window.__nativeActionHandlers.nexttrack) {
        window.__nativeActionHandlers.nexttrack({ action: 'nexttrack' })
      }
      const nextCallsAfterNativeDedup = window.__nextCalls

      // 2. Wait >750ms -> MediaSession nexttrack alone must run ONCE and notify native remoteCommandHandled
      await new Promise((r) => setTimeout(r, 760))
      if (window.__nativeActionHandlers.nexttrack) {
        window.__nativeActionHandlers.nexttrack({ action: 'nexttrack' })
      }
      const nextCallsAfterSingleFire = window.__nextCalls
      const sawHandledMsg = window.__bridgeMsgs.some((m) => m.type === 'remoteCommandHandled' && m.command === 'next')

      // 3. During active track-switch window, transient <video> pause must NOT flip mediaSession.playbackState to 'paused'
      navigator.mediaSession.playbackState = 'playing'
      v.dispatchEvent(new Event('pause', { bubbles: false }))
      const playbackStateDuringSwitch = navigator.mediaSession.playbackState

      // 4. Signed-in 18+ YouTube account WebView routes prevtrack via remoteCommand to native without remoteCommandHandled
      window.__bridgeMsgs.length = 0
      window.__sinkIsAccountPlaybackWebView = true
      delete window.__sinkExtension
      if (window.__nativeActionHandlers.previoustrack) {
        window.__nativeActionHandlers.previoustrack({ action: 'previoustrack' })
      }
      const accountMsgs = window.__bridgeMsgs.slice()

      return {
        nextCallsAfterNativeDedup,
        nextCallsAfterSingleFire,
        sawHandledMsg,
        playbackStateDuringSwitch,
        accountMsgs,
      }
    })
    await remotePage.close()

    assert.equal(remoteAudit.nextCallsAfterNativeDedup, 0, 'Duplicate MediaSession nexttrack within 700ms of native MPRemoteCommandCenter must NOT double-skip')
    assert.equal(remoteAudit.nextCallsAfterSingleFire, 1, 'Standalone MediaSession nexttrack must trigger Sink nextTrack once')
    assert.equal(remoteAudit.sawHandledMsg, true, 'MediaSession nexttrack must notify native remoteCommandHandled for bidirectional dedup')
    assert.equal(remoteAudit.playbackStateDuringSwitch, 'playing', 'Transient pause during track switch must keep mediaSession.playbackState playing')
    assert.equal(
      remoteAudit.accountMsgs.some((m) => m.type === 'remoteCommand' && m.command === 'prev'),
      true,
      'Signed-in 18+ account WebView must forward Lock Screen prevtrack to native SinkExtensionController'
    )
    assert.equal(
      remoteAudit.accountMsgs.some((m) => m.type === 'remoteCommandHandled' && m.command === 'prev'),
      false,
      'Signed-in 18+ account WebView must not pre-suppress its own remoteCommand'
    )

    // -------------------------------------------------------------------------
    // 14. HDRezka / streaming pre-roll VAST neutralization (domain-agnostic
    //     XHR/fetch/DOMParser, jQuery XHR /ajax/get_cdn_series, CDNPlayer/sof.tv,
    //     PlayerJS <pjsdiv> Skip button, and Settings toggle OFF pass-through)
    // -------------------------------------------------------------------------
    const rezkaV2Page = await context.newPage()
    const fakeVastXml =
      '<?xml version="1.0"?><VAST version="3.0"><Ad id="1"><InLine><Creatives><Creative><Linear><MediaFiles><MediaFile>https://random-ad-cdn-999.xyz/ad.mp4</MediaFile></MediaFiles></Linear></Creative></Creatives></InLine></Ad></VAST>'
    const fakeCdnAjaxJson = JSON.stringify({
      success: true,
      url: '[720p]https://stream.voidboost.cc/movie.m3u8',
      preroll: 'https://random-ad-cdn-999.xyz/p/123',
      vast_url: 'https://random-ad-cdn-999.xyz/xml',
      vast_replace: 'https://random-ad-cdn-999.xyz/rep',
      is_ads: true,
    })

    await rezkaV2Page.route('https://hdrezka.film/**', (route) => {
      const url = route.request().url()
      if (url.includes('/ajax/get_cdn_series/')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: fakeCdnAjaxJson })
      }
      return route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: '<!doctype html><html><body><div id="cdnplayer"><pjsdiv id="skipPjs">Пропустить рекламу</pjsdiv></div></body></html>',
      })
    })
    await rezkaV2Page.route('https://random-rotating-domain-xyz91.top/**', (route) => {
      return route.fulfill({ status: 200, contentType: 'application/xml', body: fakeVastXml })
    })
    await rezkaV2Page.addInitScript(() => {
      window.__sinkAdBlockerInitialEnabled = true
      window.__sinkAdBlockerBlockPopups = true
    })
    await rezkaV2Page.addInitScript({ content: adBlockerScript })
    await rezkaV2Page.goto('https://hdrezka.film/films/test-movie.html', { waitUntil: 'domcontentloaded' })

    const rezkaV2Audit = await rezkaV2Page.evaluate(async (rawVast) => {
      // 1. Rotating unknown domain returning VAST XML over fetch must be neutralized
      const fetchResp = await fetch('https://random-rotating-domain-xyz91.top/p/8812')
      const fetchText = await fetchResp.text()

      // 2. Rotating unknown domain returning VAST XML over XHR must be neutralized
      const xhrVastText = await new Promise((resolve) => {
        const x = new XMLHttpRequest()
        x.open('GET', 'https://random-rotating-domain-xyz91.top/p/8813')
        x.onload = () => resolve(x.responseText)
        x.send()
      })

      // 3. HDRezka jQuery XHR /ajax/get_cdn_series/ must strip preroll/vast_url/vast_replace & keep movie url
      const ajaxJson = await new Promise((resolve) => {
        const x = new XMLHttpRequest()
        x.open('POST', 'https://hdrezka.film/ajax/get_cdn_series/')
        x.onload = () => resolve(JSON.parse(x.responseText))
        x.send()
      })

      // 4. DOMParser.parseFromString on VAST XML must return empty <VAST>
      const parsedOn = new DOMParser().parseFromString(rawVast, 'application/xml')
      const domAdCountOn = parsedOn.querySelectorAll('Ad').length

      // 5. CDNPlayer + sof.tv.initCDNMoviesEvents strip all vast*/preroll* keys while preserving file
      let capturedCdnCfg = null
      window.CDNPlayer = function (cfg) {
        capturedCdnCfg = cfg
      }
      new window.CDNPlayer({
        id: 'cdnplayer',
        file: 'https://stream.voidboost.cc/movie.m3u8',
        preroll: 'https://x.test/p',
        vast_replace: 'https://x.test/r',
        vast_skip: 5,
      })
      const cdnCfgOn = capturedCdnCfg

      // 6. PlayerJS <pjsdiv> "Пропустить рекламу" button is auto-clicked
      let skipClicked = false
      const skipEl = document.getElementById('skipPjs')
      skipEl.addEventListener('click', () => {
        skipClicked = true
      })
      await new Promise((r) => setTimeout(r, 320))

      // 7. Turning Settings toggle OFF restores pass-through
      window.__sinkAdBlocker.setEnabled(false, false)
      const parsedOff = new DOMParser().parseFromString(rawVast, 'application/xml')
      const domAdCountOff = parsedOff.querySelectorAll('Ad').length
      new window.CDNPlayer({
        id: 'cdnplayer',
        file: 'https://stream.voidboost.cc/movie.m3u8',
        preroll: 'https://x.test/p',
      })
      const capturedCdnCfgOff = capturedCdnCfg

      return {
        fetchHasAd: /<Ad[\s>]/i.test(fetchText),
        xhrHasAd: /<Ad[\s>]/i.test(xhrVastText),
        ajaxUrl: ajaxJson.url,
        ajaxHasPreroll: 'preroll' in ajaxJson || 'vast_url' in ajaxJson || 'vast_replace' in ajaxJson,
        ajaxIsAds: ajaxJson.is_ads,
        domAdCountOn,
        cdnHasPrerollOn: Boolean(cdnCfgOn && (cdnCfgOn.preroll || cdnCfgOn.vast_replace || cdnCfgOn.vast_skip)),
        cdnFileOn: cdnCfgOn && cdnCfgOn.file,
        skipClicked,
        domAdCountOff,
        cdnHasPrerollOff: Boolean(capturedCdnCfgOff && capturedCdnCfgOff.preroll),
      }
    }, fakeVastXml)
    await rezkaV2Page.close()

    assert.equal(rezkaV2Audit.fetchHasAd, false, 'Rotating domain VAST XML over fetch must be neutralized')
    assert.equal(rezkaV2Audit.xhrHasAd, false, 'Rotating domain VAST XML over XHR must be neutralized')
    assert.equal(rezkaV2Audit.ajaxUrl, '[720p]https://stream.voidboost.cc/movie.m3u8', 'HDRezka movie stream URL must stay intact')
    assert.equal(rezkaV2Audit.ajaxHasPreroll, false, 'HDRezka XHR /ajax/get_cdn_series must strip preroll/vast keys')
    assert.equal(rezkaV2Audit.ajaxIsAds, false, 'HDRezka XHR is_ads must be forced false')
    assert.equal(rezkaV2Audit.domAdCountOn, 0, 'DOMParser VAST XML must have 0 <Ad> nodes when blocker is ON')
    assert.equal(rezkaV2Audit.cdnHasPrerollOn, false, 'CDNPlayer must strip preroll/vast_replace/vast_skip when blocker is ON')
    assert.equal(rezkaV2Audit.cdnFileOn, 'https://stream.voidboost.cc/movie.m3u8', 'CDNPlayer must preserve movie stream file')
    assert.equal(rezkaV2Audit.skipClicked, true, 'PlayerJS <pjsdiv> "Пропустить рекламу" button must be clicked automatically')
    assert.equal(rezkaV2Audit.domAdCountOff, 1, 'Turning blocker OFF in Settings must restore VAST DOMParser pass-through')
    assert.equal(rezkaV2Audit.cdnHasPrerollOff, true, 'Turning blocker OFF in Settings must restore CDNPlayer pass-through')

    // -------------------------------------------------------------------------
    // 15. Track-switch autoplay resilience (loadVideoById internal video.pause
    //     must NOT poison userHitPause, canplay auto-resumes, ended notifies
    //     native trackEnded for UIBackgroundTask, kickIframePlay never toggles
    //     .ytp-play-button).
    // -------------------------------------------------------------------------
    const switchPage = await context.newPage()
    await switchPage.addInitScript(() => {
      window.__bridgeMsgs = []
      window.webkit = {
        messageHandlers: {
          sinkMediaBridge: {
            postMessage(m) {
              window.__bridgeMsgs.push(m)
            },
          },
        },
      }
    })
    await switchPage.addInitScript({ content: mediaScript })
    await switchPage.goto(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        '<!doctype html><html><body><video id="v" muted playsinline></video></body></html>',
      )}`,
    )

    const switchAudit = await switchPage.evaluate(async () => {
      const v = document.getElementById('v')
      let playCalls = 0
      let pauseState = false
      Object.defineProperty(v, 'paused', {
        configurable: true,
        get: () => pauseState,
      })
      Object.defineProperty(v, 'ended', {
        configurable: true,
        get: () => false,
      })
      Object.defineProperty(v, 'readyState', {
        configurable: true,
        get: () => 3,
      })
      const protoPlay = HTMLMediaElement.prototype.play
      const origRawPlay = function () {
        playCalls += 1
        pauseState = false
        return Promise.resolve()
      }
      // Patch instance play & observe pause event
      v.play = origRawPlay

      // Simulate active track playing -> user taps Next -> YouTube loadVideoById calls v.pause() internally
      v.dispatchEvent(new Event('play', { bubbles: false }))
      window.__sinkBrowserMediaGuard.armTrackSwitchPlayback()
      pauseState = true
      v.pause()
      const playCallsBeforeCanplay = playCalls
      // Incoming track attaches new source (loadstart + canplay) while paused:
      v.dispatchEvent(new Event('loadstart', { bubbles: false }))
      v.dispatchEvent(new Event('canplay', { bubbles: false }))
      v.dispatchEvent(new Event('ended', { bubbles: false }))
      const sawTrackEnded = window.__bridgeMsgs.some((m) => m.type === 'trackEnded')

      // Check that a transient pause on the NEW track (after v.pause() -> loadstart) is STILL guarded (stopped)
      let siteSawPauseDuringSwitch = 0
      v.addEventListener('pause', () => {
        siteSawPauseDuringSwitch += 1
      })
      window.__sinkBrowserMediaGuard.armTrackSwitchPlayback()
      pauseState = true
      v.pause()
      v.dispatchEvent(new Event('loadstart', { bubbles: false }))
      v.dispatchEvent(new Event('pause', { bubbles: false }))

      return {
        playCallsBeforeCanplay,
        sawTrackEnded,
        siteSawPauseDuringSwitch,
        hasProtoPlay: typeof protoPlay === 'function',
      }
    })
    await switchPage.close()

    assert.equal(switchAudit.sawTrackEnded, true, 'Natural <video> ended event must post trackEnded to native Swift for UIBackgroundTask')
    assert.equal(switchAudit.siteSawPauseDuringSwitch, 0, 'Internal loadVideoById video.pause() during track switch must NOT poison userHitPause or let transient pause stall the next track')

    // -----------------------------------------------------------------------
    // 16. Silent-start regression test:
    //     (a) YoutubePlayer passes mute:0 and calls unMute() + setVolume(100) on start/PLAYING
    //     (b) Sink-managed audio playback unmutes a silently-playing video and runs guarded
    //         pause->play audio-renderer re-engage without leaking `pause` to site JS
    //     (c) Non-Sink browser tabs still preserve intentional user mute
    // -----------------------------------------------------------------------
    const audiblePage = await context.newPage()
    await audiblePage.addInitScript(() => {
      window.__audibleYtCalls = []
      let fakeMuted = true
      let fakeVolume = 0
      window.YT = {
        PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
        Player: function MockAudibleYT(el, opts) {
          window.__audibleYtCalls.push({ op: 'ctor', videoId: opts.videoId, mute: opts.playerVars?.mute })
          const inst = {
            getIframe: () => el,
            getDuration: () => 200,
            getCurrentTime: () => 3,
            getPlayerState: () => 1,
            getVideoData: () => ({ video_id: opts.videoId }),
            isMuted: () => fakeMuted,
            unMute: () => {
              fakeMuted = false
              window.__audibleYtCalls.push({ op: 'unMute' })
            },
            getVolume: () => fakeVolume,
            setVolume: (v) => {
              fakeVolume = v
              window.__audibleYtCalls.push({ op: 'setVolume', v })
            },
            loadVideoById: (id) => {
              window.__audibleYtCalls.push({ op: 'loadVideoById', id })
            },
            playVideo: () => {
              window.__audibleYtCalls.push({ op: 'playVideo' })
              setTimeout(() => opts.events?.onStateChange?.({ data: 1 }), 25)
            },
            pauseVideo: () => {
              window.__audibleYtCalls.push({ op: 'pauseVideo' })
            },
            destroy: () => {},
          }
          setTimeout(() => opts.events?.onReady?.({ target: inst }), 25)
          return inst
        },
      }
      window.localStorage.setItem(
        'sink.library.v1',
        JSON.stringify({
          playlists: [{ id: 'pl-aud', name: 'Aud', description: '', trackIds: ['aud-1'], createdAt: '2026-01-01T00:00:00Z' }],
          tracks: {
            'aud-1': { id: 'aud-1', title: 'Audible Track', artist: 'Artist', durationSec: 200, youtubeId: 'ytAUD111111', matchStatus: 'matched' },
          },
        }),
      )
    })
    await audiblePage.addInitScript(mediaScript)
    await audiblePage.addInitScript(sinkBridgeScript)
    await audiblePage.goto(`http://127.0.0.1:${port}/app/library`, { waitUntil: 'networkidle' })
    const audibleSpaAudit = await audiblePage.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      window.__sinkExtension.playTrackById('aud-1', ['aud-1'])
      await wait(220)
      return {
        ytCalls: window.__audibleYtCalls,
        isPlaying: window.__sinkApp?.getState()?.player?.isPlaying,
      }
    })
    await audiblePage.close()

    assert.equal(
      audibleSpaAudit.ytCalls.some((c) => c.op === 'ctor' && c.mute === 0),
      true,
      `YoutubePlayer MUST pass playerVars.mute = 0 (got: ${JSON.stringify(audibleSpaAudit.ytCalls)})`,
    )
    assert.equal(
      audibleSpaAudit.ytCalls.some((c) => c.op === 'unMute'),
      true,
      `YoutubePlayer MUST unMute() when player starts muted (got: ${JSON.stringify(audibleSpaAudit.ytCalls)})`,
    )
    assert.equal(
      audibleSpaAudit.ytCalls.some((c) => c.op === 'setVolume' && c.v === 100),
      true,
      `YoutubePlayer MUST restore volume to 100 when volume === 0 (got: ${JSON.stringify(audibleSpaAudit.ytCalls)})`,
    )
    assert.equal(audibleSpaAudit.isPlaying, true)

    // Verify Sink-managed media frame unmutes & re-engages WebKit audio renderer without leaking pause,
    // while regular browser tabs preserve intentional mute.
    const reengagePage = await context.newPage()
    await reengagePage.addInitScript(() => {
      let rawPauses = 0
      let rawPlays = 0
      const origPause = HTMLMediaElement.prototype.pause
      const origPlay = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.pause = function () {
        rawPauses += 1
        window.__rawPauseCount = rawPauses
        return origPause.apply(this, arguments)
      }
      HTMLMediaElement.prototype.play = function () {
        rawPlays += 1
        window.__rawPlayCount = rawPlays
        return Promise.resolve()
      }
      window.__rawPauseCount = 0
      window.__rawPlayCount = 0
      window.__origPlayRef = origPlay
    })
    await reengagePage.addInitScript(mediaScript)
    await reengagePage.goto(
      `data:text/html;charset=utf-8,${encodeURIComponent('<!doctype html><html><body><video id="v" muted playsinline></video></body></html>')}`,
    )
    const reengageAudit = await reengagePage.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const v = document.getElementById('v')
      let pausedState = false
      Object.defineProperty(v, 'paused', {
        configurable: true,
        get: () => pausedState,
      })
      Object.defineProperty(v, 'ended', {
        configurable: true,
        get: () => false,
      })
      let sitePauseEvents = 0
      v.addEventListener('pause', () => {
        sitePauseEvents += 1
      })

      // 1. Regular browser tab (NOT Sink-managed): muted stays true!
      v.muted = true
      v.dispatchEvent(new Event('play', { bubbles: false }))
      const mutedInRegularTab = v.muted

      // 2. Sink-managed playback (e.g. 18+ account WebView or Sink YouTube embed):
      //    starts playing while muted -> MUST unmute and run 60ms guarded pause->play re-engage
      window.__sinkIsAccountPlaybackWebView = true
      v.muted = true
      v.volume = 0
      const pausesBefore = window.__rawPauseCount
      const playsBefore = window.__rawPlayCount
      v.dispatchEvent(new Event('play', { bubbles: false }))
      // Simulate synthetic pause event emitted by originalPause.call(el) during re-engage
      v.dispatchEvent(new Event('pause', { bubbles: false }))
      await wait(120)
      return {
        mutedInRegularTab,
        mutedAfterSinkUnmute: v.muted,
        volumeAfterSinkUnmute: v.volume,
        reengagePaused: window.__rawPauseCount > pausesBefore,
        reengageResumed: window.__rawPlayCount > playsBefore,
        sitePauseEvents,
      }
    })
    await reengagePage.close()

    assert.equal(reengageAudit.mutedInRegularTab, true, 'Regular browser tab must respect intentional video.muted')
    assert.equal(reengageAudit.mutedAfterSinkUnmute, false, 'Sink-managed playback must unmute a muted playing video')
    assert.equal(reengageAudit.volumeAfterSinkUnmute, 1, 'Sink-managed playback must restore zero volume to 1')
    assert.equal(reengageAudit.reengagePaused, true, 'Muted playing video must trigger guarded pause->play audio renderer re-engage')
    assert.equal(reengageAudit.reengageResumed, true, 'Guarded audio renderer re-engage must resume playback after 60ms')
    assert.equal(reengageAudit.sitePauseEvents, 0, 'Guarded audio renderer re-engage must NOT leak pause event to site/React')
  } finally {
    server.close()
  }

  console.log('OK: All Chromium engine tests passed (MediaBackgroundingScript, MediaSession Prev/Next, Cross-frame forwarding, FindInPageScript, SinkBridgeScript, Real Bundled Sink SPA E2E).')
} finally {
  await browser.close()
}
