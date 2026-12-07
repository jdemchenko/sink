// MediaBackgroundingScript.js
// Injected via WKUserScript(injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page)
// Brave-class all-frames media backgrounding + transition-window anti-pause guard
// + Lock Screen / Control Center Previous/Next Track enforcement (replaces ±10s skip controls).
(() => {
  'use strict';

  if (window.__sinkBrowserMediaGuardInstalled) {
    return;
  }
  window.__sinkBrowserMediaGuardInstalled = true;

  const MESSAGE_PREFIX = '__SINK_BROWSER_MEDIA_CMD_V1__';
  const BACKGROUND_GUARD_WINDOW_MS = 10000;
  const FOREGROUND_GUARD_WINDOW_MS = 2200;
  const TRACK_SWITCH_GUARD_WINDOW_MS = 7000;
  const REMOTE_CMD_DEDUP_MS = 700;
  const SEEK_GUARD_WINDOW_MS = 1800;
  const EARLY_PAUSE_RECOVERY_WINDOW_MS = 2500;
  const WATCHDOG_INTERVAL_MS = 1400;
  const MAX_CONSECUTIVE_WATCHDOG_FAILS = 8;

  // Default runtime config; updated dynamically from Swift via __sinkBrowserMediaGuard.configure(...)
  const config = Object.assign(
    {
      enabled: true,
      spoofVisibility: true,
      preventWebKitPause: true,
      protectPiP: true,
      bridgeNowPlaying: true,
    },
    window.__sinkBrowserInitialMediaConfig || {}
  );

  // Capture real visibility getters BEFORE spoofing so our own transition guard
  // knows when the app genuinely locks (visible -> hidden) or unlocks (hidden -> visible).
  const origVisibilityDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
  const origHiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
  const origWebkitVisibilityDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'webkitVisibilityState');
  const origWebkitHiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'webkitHidden');

  function readRealHidden() {
    try {
      if (origHiddenDesc && origHiddenDesc.get) {
        return Boolean(origHiddenDesc.get.call(document));
      }
      if (origVisibilityDesc && origVisibilityDesc.get) {
        return origVisibilityDesc.get.call(document) === 'hidden';
      }
    } catch (_) {}
    return false;
  }

  let lastRealHidden = readRealHidden();
  let lastBecameHiddenTs = 0;
  let lastBecameVisibleTs = 0;
  let lastNativeGuardTs = 0;
  let lastTrackSwitchTs = 0;
  let lastSeekTs = 0;
  let isLockBackgroundActive = lastRealHidden;
  let audioInterruptionActive = false;
  let lastUserGestureTs = 0;
  let explicitUserPauseUntil = 0;
  // Sticky Lock Screen / Control Center / Sink UI pause. The short
  // `explicitUserPauseUntil` window alone is not enough: native resume nudges
  // keep firing for several seconds after lock, and a YouTube C++ pause (from
  // IFrame pauseVideo) never hits HTMLMediaElement.prototype.pause — so without
  // a sticky flag the background guard treats the pause as WebKit auto-pause and
  // resumes ~1s later (issue #38).
  let userRequestedPause = false;
  let backgroundWatchdogId = null;
  let consecutiveWatchdogFails = 0;
  const trackedAudioContexts = new Set();
  const lastRemoteCmdTs = { next: 0, prev: 0, play: 0, pause: 0 };

  function markRemoteCommandHandledLocal(action, notifyNative) {
    if (!action || typeof action !== 'string') return;
    lastRemoteCmdTs[action] = Date.now();
    if (notifyNative) {
      const handler =
        window.webkit &&
        window.webkit.messageHandlers &&
        window.webkit.messageHandlers.sinkMediaBridge;
      if (handler) {
        try {
          handler.postMessage({ type: 'remoteCommandHandled', command: action });
        } catch (_) {}
      }
    }
  }

  function isDuplicateRemoteCommand(action) {
    if (!action || typeof action !== 'string') return false;
    const prev = lastRemoteCmdTs[action] || 0;
    return prev > 0 && Date.now() - prev < REMOTE_CMD_DEDUP_MS;
  }

  function postRemoteCommandToNative(command) {
    const handler =
      window.webkit &&
      window.webkit.messageHandlers &&
      window.webkit.messageHandlers.sinkMediaBridge;
    if (!handler) return false;
    try {
      handler.postMessage({ type: 'remoteCommand', command });
      return true;
    } catch (_) {
      return false;
    }
  }

  function requestParentMediaMetadataIfNeeded() {
    if (window === window.top || preferredMediaMetadata) return;
    try {
      window.top.postMessage({ [MESSAGE_PREFIX]: true, cmd: 'requestMediaMetadata', payload: null }, '*');
    } catch (_) {}
  }

  const userHitPause = new WeakMap();
  const wasPlaying = new WeakMap();
  const resumeAttempts = new WeakMap();
  const lastUnexpectedPauseTs = new WeakMap();
  const retryTimerMap = new WeakMap();
  const attachedElements = new WeakSet();
  const handledEvents = new WeakSet();
  const reengagingAudioRenderer = new WeakSet();
  const lastReengageTs = new WeakMap();
  let lastReportedPlaying = null;
  let isSinkHostedYouTubeEmbed = false;

  function detectInitialSinkYouTubeEmbed() {
    if (window === window.top) return false;
    try {
      const host = (window.location.hostname || '').toLowerCase();
      if (!(host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be')) {
        return false;
      }
      const ref = (document.referrer || '').toLowerCase();
      const search = (window.location.search || '').toLowerCase();
      return (
        ref.includes('127.0.0.1') ||
        ref.includes('localhost') ||
        search.includes('127.0.0.1') ||
        search.includes('localhost')
      );
    } catch (_) {
      return false;
    }
  }
  isSinkHostedYouTubeEmbed = detectInitialSinkYouTubeEmbed();

  function isSinkManagedAudioFrame() {
    return isSinkHostedYouTubeEmbed || window.__sinkIsAccountPlaybackWebView === true;
  }

  function isShowingYouTubeAd() {
    if (!isYouTubeHost()) return false;
    try {
      const playerEl =
        document.getElementById('movie_player') ||
        document.querySelector('.html5-video-player');
      if (!playerEl) return false;
      return (
        playerEl.classList.contains('ad-showing') ||
        playerEl.classList.contains('ad-interrupting') ||
        Boolean(playerEl.querySelector('.ytp-ad-player-overlay, .ytp-ad-preview-container'))
      );
    } catch (_) {
      return false;
    }
  }

  function reengageSilentAudioRenderer(el) {
    if (!el || el.paused || el.ended || isExplicitUserPauseActive() || audioInterruptionActive) return;
    if (reengagingAudioRenderer.has(el)) return;
    const now = Date.now();
    const prev = lastReengageTs.get(el) || 0;
    if (now - prev < 1500) return;

    lastReengageTs.set(el, now);
    reengagingAudioRenderer.add(el);
    try {
      originalPause.call(el);
    } catch (_) {
      reengagingAudioRenderer.delete(el);
      return;
    }
    window.setTimeout(() => {
      reengagingAudioRenderer.delete(el);
      if (isExplicitUserPauseActive() || audioInterruptionActive || el.ended) return;
      try {
        if (el.muted) el.muted = false;
        if (el.volume === 0) el.volume = 1;
      } catch (_) {}
      safeCallOriginalPlay(el);
      kickYouTubeInternalPlayer();
      resumeSuspendedAudioContexts();
    }, 60);
  }

  function ensureElementAudible(el, allowReengage) {
    if (!el || !isMediaElement(el)) return false;
    if (!isSinkManagedAudioFrame() || isShowingYouTubeAd()) return false;

    let wasSilent = false;
    try {
      const mp = isYouTubeHost() ? document.getElementById('movie_player') : null;
      if (mp) {
        if (typeof mp.isMuted === 'function' && mp.isMuted()) {
          wasSilent = true;
          if (typeof mp.unMute === 'function') mp.unMute();
        }
        if (typeof mp.getVolume === 'function') {
          const mpVol = Number(mp.getVolume());
          if (!Number.isFinite(mpVol) || mpVol <= 0) {
            wasSilent = true;
            if (typeof mp.setVolume === 'function') mp.setVolume(100);
          }
        }
      }
      if (el.muted) {
        wasSilent = true;
        el.muted = false;
      }
      if (typeof el.volume === 'number' && el.volume <= 0) {
        wasSilent = true;
        el.volume = 1;
      }
      if (typeof el.playbackRate === 'number' && el.playbackRate > 4) {
        el.playbackRate = 1;
      }
      if (el.audioTracks && el.audioTracks.length > 0) {
        let anyEnabled = false;
        for (let i = 0; i < el.audioTracks.length; i++) {
          if (el.audioTracks[i] && el.audioTracks[i].enabled) {
            anyEnabled = true;
            break;
          }
        }
        if (!anyEnabled && el.audioTracks[0]) {
          wasSilent = true;
          el.audioTracks[0].enabled = true;
        }
      }
    } catch (_) {}

    resumeSuspendedAudioContexts();
    // On iOS WKWebView MSE, starting playback while muted can leave AVSampleBufferAudioRenderer
    // unattached even after flipping `muted = false`. A single guarded 60ms pause->play re-engages
    // the hardware audio renderer without letting YouTube/React flip UI state to paused.
    if (wasSilent && allowReengage && !el.paused && !el.ended) {
      reengageSilentAudioRenderer(el);
    }
    return wasSilent;
  }

  function isExplicitUserPauseActive() {
    return userRequestedPause || Date.now() < explicitUserPauseUntil;
  }

  function applyExplicitUserPause() {
    userRequestedPause = true;
    // Keep the timed window long enough to cover MediaBackgroundingEngine's
    // post-lock resume nudge chain ([60..4500]ms + protected-data wave).
    explicitUserPauseUntil = Date.now() + 30000;
    isLockBackgroundActive = false;
    lastTrackSwitchTs = 0;
    stopBackgroundWatchdog();
  }

  function clearExplicitUserPause() {
    userRequestedPause = false;
    explicitUserPauseUntil = 0;
  }

  function isInTrackSwitchWindow() {
    return Date.now() - lastTrackSwitchTs <= TRACK_SWITCH_GUARD_WINDOW_MS;
  }

  function isInBackgroundLock() {
    if (audioInterruptionActive) return false;
    return isLockBackgroundActive || readRealHidden();
  }

  function isInLockBackgroundWindow() {
    if (audioInterruptionActive) return false;
    if (isLockBackgroundActive || readRealHidden()) return true;
    const latestLockTs = Math.max(lastBecameHiddenTs, lastNativeGuardTs);
    return latestLockTs > 0 && Date.now() - latestLockTs <= BACKGROUND_GUARD_WINDOW_MS;
  }

  function isInTransitionGuardWindow() {
    if (isExplicitUserPauseActive() || audioInterruptionActive) return false;
    const now = Date.now();
    if (isLockBackgroundActive || readRealHidden()) return true;
    if (now - lastBecameHiddenTs <= BACKGROUND_GUARD_WINDOW_MS) return true;
    if (now - lastBecameVisibleTs <= FOREGROUND_GUARD_WINDOW_MS) return true;
    if (now - lastNativeGuardTs <= BACKGROUND_GUARD_WINDOW_MS) return true;
    if (now - lastTrackSwitchTs <= TRACK_SWITCH_GUARD_WINDOW_MS) return true;
    if (now - lastSeekTs <= SEEK_GUARD_WINDOW_MS) return true;
    return false;
  }

  function installAudioContextTracker() {
    const NativeAC = window.AudioContext || window.webkitAudioContext;
    if (!NativeAC || NativeAC.__sinkWrapped) return;
    try {
      const WrappedAC = function sinkAudioContext() {
        const ctx = new NativeAC(...arguments);
        trackedAudioContexts.add(ctx);
        return ctx;
      };
      WrappedAC.prototype = NativeAC.prototype;
      WrappedAC.__sinkWrapped = true;
      Object.setPrototypeOf(WrappedAC, NativeAC);
      if (window.AudioContext) window.AudioContext = WrappedAC;
      if (window.webkitAudioContext) window.webkitAudioContext = WrappedAC;
    } catch (_) {}
  }

  function resumeSuspendedAudioContexts() {
    trackedAudioContexts.forEach((ctx) => {
      try {
        if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          const p = ctx.resume();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
      } catch (_) {}
    });
  }

  function kickYouTubeInternalPlayer() {
    if (!isYouTubeHost()) return;
    try {
      // Dismiss YouTube's "Video paused. Continue watching?" idle modal in background if present
      const idleBtns = document.querySelectorAll(
        'ytmusic-you-there-renderer button, ytm-confirm-dialog-renderer button, yt-confirm-dialog-renderer #confirm-button button'
      );
      if (idleBtns.length === 1 && !idleBtns[0].disabled) {
        idleBtns[0].click();
      }
      const mp = document.getElementById('movie_player');
      if (mp && typeof mp.playVideo === 'function') {
        if (isSinkManagedAudioFrame() && !isShowingYouTubeAd()) {
          if (typeof mp.isMuted === 'function' && mp.isMuted() && typeof mp.unMute === 'function') {
            mp.unMute();
          }
          if (typeof mp.getVolume === 'function' && Number(mp.getVolume()) <= 0 && typeof mp.setVolume === 'function') {
            mp.setVolume(100);
          }
        }
        const st = typeof mp.getPlayerState === 'function' ? mp.getPlayerState() : 2;
        if (st === 2 || st === -1 || st === 5) {
          mp.playVideo();
        }
      }
    } catch (_) {}
  }

  function stopBackgroundWatchdog() {
    if (backgroundWatchdogId !== null) {
      window.clearInterval(backgroundWatchdogId);
      backgroundWatchdogId = null;
    }
    consecutiveWatchdogFails = 0;
  }

  function startBackgroundWatchdog() {
    if (backgroundWatchdogId !== null) return;
    if (!config.enabled || !config.preventWebKitPause || isExplicitUserPauseActive() || audioInterruptionActive) {
      return;
    }
    consecutiveWatchdogFails = 0;
    backgroundWatchdogId = window.setInterval(() => {
      if (
        !config.enabled ||
        !config.preventWebKitPause ||
        isExplicitUserPauseActive() ||
        audioInterruptionActive ||
        !isInBackgroundLock()
      ) {
        stopBackgroundWatchdog();
        return;
      }
      const mediaElements = Array.from(document.querySelectorAll('video, audio'));
      let hasAnyTracked = false;
      let anyPausedNeedingResume = false;
      for (const el of mediaElements) {
        if (el.ended || userHitPause.get(el) === true) continue;
        if (!el.paused) {
          hasAnyTracked = true;
          wasPlaying.set(el, true);
          resumeAttempts.set(el, 0);
          consecutiveWatchdogFails = 0;
          continue;
        }
        if (wasPlaying.get(el) === true) {
          hasAnyTracked = true;
          anyPausedNeedingResume = true;
          safeCallOriginalPlay(el);
        }
      }
      if (!hasAnyTracked) {
        stopBackgroundWatchdog();
        return;
      }
      if (anyPausedNeedingResume) {
        consecutiveWatchdogFails += 1;
        kickYouTubeInternalPlayer();
        resumeSuspendedAudioContexts();
        if (consecutiveWatchdogFails >= MAX_CONSECUTIVE_WATCHDOG_FAILS) {
          stopBackgroundWatchdog();
        }
      }
    }, WATCHDOG_INTERVAL_MS);
  }

  function installUserGestureTracker() {
    const markGesture = () => {
      lastUserGestureTs = Date.now();
    };
    const opts = { capture: true, passive: true };
    document.addEventListener('pointerdown', markGesture, opts);
    document.addEventListener('touchstart', markGesture, opts);
    document.addEventListener('keydown', markGesture, opts);
  }

  function cancelElementResumeRetries(el) {
    const timers = retryTimerMap.get(el);
    if (!timers) return;
    for (let i = 0; i < timers.length; i++) {
      window.clearTimeout(timers[i]);
    }
    retryTimerMap.delete(el);
  }

  function scheduleElementResumeRetries(el) {
    if (!el || !config.enabled || !config.preventWebKitPause || audioInterruptionActive) return;
    cancelElementResumeRetries(el);
    const delays = [60, 180, 420, 880, 1550];
    const timers = [];
    for (let i = 0; i < delays.length; i++) {
      const tid = window.setTimeout(() => {
        if (
          !config.enabled ||
          !config.preventWebKitPause ||
          audioInterruptionActive ||
          isExplicitUserPauseActive() ||
          userHitPause.get(el) === true ||
          wasPlaying.get(el) !== true ||
          el.ended ||
          !el.paused
        ) {
          return;
        }
        safeCallOriginalPlay(el);
        kickYouTubeInternalPlayer();
        resumeSuspendedAudioContexts();
      }, delays[i]);
      timers.push(tid);
    }
    retryTimerMap.set(el, timers);
  }

  function recoverRecentlyInterruptedElements(mediaElements) {
    if (!config.enabled || !config.preventWebKitPause || isExplicitUserPauseActive() || audioInterruptionActive) return;
    const now = Date.now();
    let hasActiveOrRecovering = false;
    for (const el of mediaElements) {
      if (el.ended || userHitPause.get(el) === true) continue;
      if (!el.paused) {
        hasActiveOrRecovering = true;
        wasPlaying.set(el, true);
        resumeAttempts.set(el, 0);
        attachMediaListeners(el);
        continue;
      }
      const unexpectedAt = lastUnexpectedPauseTs.get(el) || 0;
      const hadRecentUnexpectedPause = unexpectedAt > 0 && now - unexpectedAt <= EARLY_PAUSE_RECOVERY_WINDOW_MS;
      if (wasPlaying.get(el) === true || hadRecentUnexpectedPause) {
        hasActiveOrRecovering = true;
        wasPlaying.set(el, true);
        userHitPause.set(el, false);
        resumeAttempts.set(el, 0);
        attachMediaListeners(el);
        safeCallOriginalPlay(el);
        kickYouTubeInternalPlayer();
        resumeSuspendedAudioContexts();
        scheduleElementResumeRetries(el);
      }
    }
    if (hasActiveOrRecovering && isInBackgroundLock()) {
      startBackgroundWatchdog();
    }
  }

  // ---------------------------------------------------------------------------
  // 1. Visibility API spoofing (Layer 1 — prevents YouTube JS from pausing)
  // ---------------------------------------------------------------------------
  function installVisibilitySpoof() {
    const defineProp = (proto, prop, origDesc, getVisibleValue) => {
      try {
        const origGet = origDesc && origDesc.get;
        Object.defineProperty(proto, prop, {
          configurable: true,
          enumerable: true,
          get() {
            if (config.enabled && config.spoofVisibility) {
              return getVisibleValue();
            }
            return origGet ? origGet.call(this) : getVisibleValue();
          },
        });
      } catch (_) {
        // Non-configurable in some environments; ignore gracefully.
      }
    };

    defineProp(Document.prototype, 'visibilityState', origVisibilityDesc, () => 'visible');
    defineProp(Document.prototype, 'hidden', origHiddenDesc, () => false);
    defineProp(Document.prototype, 'webkitVisibilityState', origWebkitVisibilityDesc, () => 'visible');
    defineProp(Document.prototype, 'webkitHidden', origWebkitHiddenDesc, () => false);

    // Prevent YouTube mobile from using `document.hasFocus()` as a secondary screen-lock detector.
    try {
      const origHasFocus = Document.prototype.hasFocus;
      if (typeof origHasFocus === 'function') {
        Document.prototype.hasFocus = function sinkWrappedHasFocus() {
          if (config.enabled && config.spoofVisibility) {
            return true;
          }
          return origHasFocus.call(this);
        };
      }
    } catch (_) {}

    // Only intercept visibilitychange (NOT pagehide/freeze, which breaks BFCache & SPA cleanup).
    const blockEvents = ['visibilitychange', 'webkitvisibilitychange'];
    const handleVisibilityEvent = (event) => {
      const nowHidden = readRealHidden();
      if (nowHidden && !lastRealHidden) {
        lastBecameHiddenTs = Date.now();
        isLockBackgroundActive = true;
        // Catch the race where WebKit C++ paused <video> right before visibilitychange fired.
        recoverRecentlyInterruptedElements(Array.from(document.querySelectorAll('video, audio')));
      } else if (!nowHidden && lastRealHidden) {
        lastBecameVisibleTs = Date.now();
        isLockBackgroundActive = false;
        stopBackgroundWatchdog();
      }
      lastRealHidden = nowHidden;

      if (config.enabled && config.spoofVisibility) {
        event.stopImmediatePropagation();
      }
    };

    for (const evtName of blockEvents) {
      document.addEventListener(evtName, handleVisibilityEvent, true);
      window.addEventListener(evtName, handleVisibilityEvent, true);
    }

    // Block window-level blur fired right as iOS locks the screen so YouTube's blur listener
    // does not pause playback (never interferes with input/textarea focus changes).
    window.addEventListener(
      'blur',
      (event) => {
        if (event.target !== window) return;
        if (config.enabled && config.spoofVisibility && isInLockBackgroundWindow()) {
          event.stopImmediatePropagation();
        }
      },
      true
    );
  }

  // ---------------------------------------------------------------------------
  // 2. Lock Screen / Control Center Previous & Next Track enforcement (no ±10s)
  // ---------------------------------------------------------------------------
  const mediaSessionProto =
    typeof MediaSession !== 'undefined'
      ? MediaSession.prototype
      : navigator.mediaSession
      ? Object.getPrototypeOf(navigator.mediaSession)
      : null;

  const origSetActionHandler =
    mediaSessionProto && typeof mediaSessionProto.setActionHandler === 'function'
      ? mediaSessionProto.setActionHandler
      : null;

  const origSetPositionState =
    navigator.mediaSession && typeof navigator.mediaSession.setPositionState === 'function'
      ? navigator.mediaSession.setPositionState
      : mediaSessionProto && typeof mediaSessionProto.setPositionState === 'function'
      ? mediaSessionProto.setPositionState
      : null;

  const siteActionHandlers = {
    play: null,
    pause: null,
    previoustrack: null,
    nexttrack: null,
    seekto: null,
  };
  let preferredMediaMetadata = null;
  let lastAppliedMetaSignature = '';
  let lastPositionStateSyncTs = 0;
  let lastValidPositionState = null;

  function safeSetNativeActionHandler(action, handler) {
    if (!origSetActionHandler || !navigator.mediaSession) return;
    try {
      origSetActionHandler.call(navigator.mediaSession, action, handler);
    } catch (_) {}
  }

  function safeSetNativePositionState(duration, position, playbackRate) {
    if (!origSetPositionState || !navigator.mediaSession) return false;
    const dur = Number(duration);
    if (!Number.isFinite(dur) || dur <= 0) return false;
    // W3C Media Session & WebKit C++ (`MediaSession.cpp`) throw TypeError if playbackRate === 0.
    // Always pass a strictly positive finite rate and reflect paused vs playing via playbackState.
    const rate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1.0;
    const pos = Math.max(0, Math.min(dur, Number.isFinite(position) ? position : 0));
    try {
      origSetPositionState.call(navigator.mediaSession, {
        duration: dur,
        playbackRate: rate,
        position: pos,
      });
      lastPositionStateSyncTs = Date.now();
      lastValidPositionState = { duration: dur, playbackRate: rate, position: pos };
      return true;
    } catch (_) {
      return false;
    }
  }

  function isYouTubeHost() {
    const host = (window.location.hostname || '').toLowerCase();
    return host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be';
  }

  function extractYouTubeVideoId(urlStr) {
    try {
      const u = new URL(urlStr, window.location.href);
      const v = u.searchParams.get('v');
      if (v) return v;
      if (u.pathname.startsWith('/shorts/')) return u.pathname.split('/')[2] || '';
      if (u.pathname.startsWith('/embed/')) return u.pathname.split('/')[2] || '';
    } catch (_) {}
    return '';
  }

  function isElementVisible(el) {
    if (!el || el.hidden) return false;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
    try {
      const style = window.getComputedStyle ? window.getComputedStyle(el) : el.style;
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
        return false;
      }
    } catch (_) {}
    return true;
  }

  function clickFirstVisibleButton(selectors) {
    for (let i = 0; i < selectors.length; i++) {
      let nodes;
      try {
        nodes = document.querySelectorAll(selectors[i]);
      } catch (_) {
        continue;
      }
      for (let j = 0; j < nodes.length; j++) {
        const el = nodes[j];
        if (!el || el.disabled) continue;
        if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') continue;
        if (!isElementVisible(el)) continue;
        try {
          el.click();
          return true;
        } catch (_) {}
      }
    }
    return false;
  }

  function triggerYouTubeFallback(direction) {
    if (!isYouTubeHost()) return false;

    if (direction === 'next') {
      const nextSelectors = [
        '.ytp-next-button',
        'a.ytp-next-button',
        '.player-controls-middle button[aria-label*="Next" i]',
        '.player-controls-middle button[aria-label*="Следующ" i]',
        'button[aria-label="Next video"]',
        'button[aria-label="Следующее видео"]',
        'button[aria-label*="Next video" i]',
        'button[aria-label*="Следующее видео" i]',
        'button[aria-label*="Next track" i]',
        'button[aria-label*="Следующий трек" i]',
      ];
      if (clickFirstVisibleButton(nextSelectors)) return true;

      // Mobile YouTube watch page fallback: navigate to the first "Up Next" video link
      const currentId = extractYouTubeVideoId(window.location.href);
      const watchLinks = document.querySelectorAll(
        'ytm-compact-video-renderer a[href*="/watch?v="], ytm-video-with-context-renderer a[href*="/watch?v="], ytd-compact-video-renderer a[href*="/watch?v="], a[href*="/watch?v="]'
      );
      for (let i = 0; i < watchLinks.length; i++) {
        const link = watchLinks[i];
        const href = link.getAttribute('href');
        if (!href) continue;
        const candidateId = extractYouTubeVideoId(href);
        if (candidateId && candidateId !== currentId) {
          try {
            link.click();
            return true;
          } catch (_) {
            window.location.href = new URL(href, window.location.origin).href;
            return true;
          }
        }
      }
      return false;
    }

    // Previous video on YouTube
    const prevSelectors = [
      '.ytp-prev-button',
      'a.ytp-prev-button',
      '.player-controls-middle button[aria-label*="Previous" i]',
      '.player-controls-middle button[aria-label*="Предыдущ" i]',
      'button[aria-label="Previous video"]',
      'button[aria-label="Предыдущее видео"]',
      'button[aria-label*="Previous video" i]',
      'button[aria-label*="Предыдущее видео" i]',
      'button[aria-label*="Previous track" i]',
      'button[aria-label*="Предыдущий трек" i]',
    ];
    if (clickFirstVisibleButton(prevSelectors)) return true;

    if (window.history && window.history.length > 1) {
      window.history.back();
      return true;
    }

    const media = findPrimaryMediaElement();
    if (media) {
      try {
        media.currentTime = 0;
        safeCallOriginalPlay(media);
        return true;
      } catch (_) {}
    }
    return false;
  }

  function tryTriggerTrackSwitchInCurrentDocument(direction) {
    // 1. Built-in Sink SPA controls (works in Sink Extension AND in a normal browser tab)
    if (window.__sinkExtension) {
      const ok =
        direction === 'next'
          ? window.__sinkExtension.nextTrack()
          : window.__sinkExtension.prevTrack();
      if (ok) return true;
    }

    const sinkSelectors =
      direction === 'next'
        ? ['button[aria-label="Следующий"]', 'button[aria-label*="Next track" i]']
        : ['button[aria-label="Предыдущий"]', 'button[aria-label*="Previous track" i]'];
    if (clickFirstVisibleButton(sinkSelectors)) return true;

    // 2. Site's own MediaSession track handler (e.g. YouTube playlist, Spotify, Yandex Music)
    const actionKey = direction === 'next' ? 'nexttrack' : 'previoustrack';
    const siteHandler = siteActionHandlers[actionKey];
    if (typeof siteHandler === 'function') {
      const beforeHref = window.location.href;
      const activeEl = findPrimaryMediaElement();
      const beforeSrc = activeEl ? activeEl.currentSrc || activeEl.src : '';
      try {
        siteHandler({ action: actionKey });
      } catch (_) {}

      // On m.youtube.com single watch pages, YouTube's handler can be a no-op; verify and fall back cleanly.
      if (isYouTubeHost()) {
        window.setTimeout(() => {
          const curEl = findPrimaryMediaElement();
          const afterSrc = curEl ? curEl.currentSrc || curEl.src : '';
          if (window.location.href === beforeHref && afterSrc === beforeSrc) {
            triggerYouTubeFallback(direction);
          }
        }, 350);
      }
      return true;
    }

    // 3. YouTube DOM / Up-Next fallback
    if (triggerYouTubeFallback(direction)) return true;

    return false;
  }

  function armTrackSwitchPlayback() {
    clearExplicitUserPause();
    lastTrackSwitchTs = Date.now();
    lastNativeGuardTs = Date.now();
    const mediaElements = Array.from(document.querySelectorAll('video, audio'));
    for (const el of mediaElements) {
      userHitPause.set(el, false);
      wasPlaying.set(el, true);
      resumeAttempts.set(el, 0);
    }
  }

  function handleRemoteTrackSwitch(direction) {
    if (isDuplicateRemoteCommand(direction)) return;
    const isAccountPlaybackHost = window === window.top && window.__sinkIsAccountPlaybackWebView === true;
    markRemoteCommandHandledLocal(direction, !isAccountPlaybackHost);
    armTrackSwitchPlayback();
    try {
      if (navigator.mediaSession) navigator.mediaSession.playbackState = 'playing';
    } catch (_) {}

    // If we are inside an embedded iframe (such as YouTube IFrame inside Sink),
    // forward the track switch up to window.top so the parent playlist queue advances.
    if (window !== window.top) {
      try {
        window.top.postMessage(
          { [MESSAGE_PREFIX]: true, cmd: 'remoteTrackSwitch', payload: { direction } },
          '*'
        );
        return;
      } catch (_) {}
    }

    // If this WebView is Sink's signed-in 18+ YouTube playback host (no window.__sinkExtension),
    // route Next/Prev directly to native SinkExtensionController instead of YouTube Up-Next.
    if (isAccountPlaybackHost) {
      if (postRemoteCommandToNative(direction)) {
        return;
      }
    }

    tryTriggerTrackSwitchInCurrentDocument(direction);
    broadcastToChildFrames('armTrackSwitchPlayback');
  }

  function syncMediaSessionPositionState(el, explicitPosition) {
    if (!origSetPositionState || !navigator.mediaSession) return;
    const hasEl = el && isMediaElement(el);
    const elDuration = hasEl ? Number(el.duration) : NaN;
    const metaDuration =
      preferredMediaMetadata && typeof preferredMediaMetadata.duration === 'number'
        ? preferredMediaMetadata.duration
        : NaN;
    const duration =
      Number.isFinite(elDuration) && elDuration > 0
        ? elDuration
        : Number.isFinite(metaDuration) && metaDuration > 0
        ? metaDuration
        : NaN;
    if (!Number.isFinite(duration) || duration <= 0) return;

    const rawPos =
      typeof explicitPosition === 'number' && Number.isFinite(explicitPosition)
        ? explicitPosition
        : hasEl
        ? Number(el.currentTime) || 0
        : 0;
    const rawRate = hasEl ? Number(el.playbackRate) : 1.0;
    const playbackRate = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1.0;
    safeSetNativePositionState(duration, rawPos, playbackRate);
  }

  function applyDirectMediaSeek(media, targetSec) {
    if (!media) return;
    // Avoid media.fastSeek() on iOS WKWebView MSE streams (YouTube uses MediaSource),
    // where fastSeek can be a no-op or snap back; direct currentTime assignment is reliable.
    try {
      media.currentTime = targetSec;
    } catch (_) {}
  }

  function handleMediaSessionSeekTo(details) {
    const rawSeek = details && typeof details.seekTime === 'number' ? details.seekTime : NaN;
    if (!Number.isFinite(rawSeek) || rawSeek < 0) return;

    lastSeekTs = Date.now();
    const media = findPrimaryMediaElement();
    const mediaDuration = media && Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0;
    const metaDuration =
      preferredMediaMetadata &&
      typeof preferredMediaMetadata.duration === 'number' &&
      Number.isFinite(preferredMediaMetadata.duration) &&
      preferredMediaMetadata.duration > 0
        ? preferredMediaMetadata.duration
        : 0;
    const knownDuration = mediaDuration || metaDuration || (lastValidPositionState ? lastValidPositionState.duration : 0);
    const targetSec = knownDuration > 0 ? Math.max(0, Math.min(knownDuration, rawSeek)) : Math.max(0, rawSeek);
    const wasActiveBeforeSeek = Boolean(media && !media.paused && !media.ended);

    // 1. Inside an embedded iframe (e.g. YouTube IFrame inside Sink):
    // invoke YouTube's own seekto handler (if registered) AND seek local <video> directly,
    // immediately push updated positionState so the iOS Lock Screen scrubber doesn't snap back,
    // and forward remoteSeekTo to window.top so YT.Player + React + SwiftUI stay synced.
    if (window !== window.top) {
      if (typeof siteActionHandlers.seekto === 'function') {
        try {
          siteActionHandlers.seekto(Object.assign({}, details, { action: 'seekto', seekTime: targetSec, fastSeek: false }));
        } catch (_) {}
      }
      if (media) {
        const currentAfterSite = Number.isFinite(media.currentTime) ? media.currentTime : NaN;
        if (Number.isNaN(currentAfterSite) || Math.abs(currentAfterSite - targetSec) > 0.75) {
          applyDirectMediaSeek(media, targetSec);
        }
        syncMediaSessionPositionState(media, targetSec);
        reportMediaState(media, true);
        if (wasActiveBeforeSeek && media.paused && !media.ended) {
          safeCallOriginalPlay(media);
        }
        // Guard against YouTube MSE snapping currentTime back right after a locked-screen scrub.
        window.setTimeout(() => {
          if (isExplicitUserPauseActive()) return;
          const m = findPrimaryMediaElement();
          if (!m || m.ended) return;
          const cur = Number.isFinite(m.currentTime) ? m.currentTime : NaN;
          if (!Number.isNaN(cur) && Math.abs(cur - targetSec) > 2.5 && Date.now() - lastSeekTs <= SEEK_GUARD_WINDOW_MS) {
            applyDirectMediaSeek(m, targetSec);
            syncMediaSessionPositionState(m, targetSec);
          }
          if (wasActiveBeforeSeek && m.paused && !m.ended) {
            safeCallOriginalPlay(m);
          }
        }, 180);
      } else if (knownDuration > 0) {
        safeSetNativePositionState(knownDuration, targetSec, 1.0);
      }
      try {
        window.top.postMessage(
          { [MESSAGE_PREFIX]: true, cmd: 'remoteSeekTo', payload: { seconds: targetSec } },
          '*'
        );
      } catch (_) {}
      return;
    }

    // 2. Top frame running Sink SPA: delegate to Sink extension (updates React + YT.Player + SwiftUI).
    if (window.__sinkExtension && typeof window.__sinkExtension.seekTo === 'function') {
      window.__sinkExtension.seekTo(targetSec);
      if (knownDuration > 0) {
        safeSetNativePositionState(knownDuration, targetSec, 1.0);
      }
      if (preferredMediaMetadata) {
        applyMediaMetadata(Object.assign({}, preferredMediaMetadata, { position: targetSec, forcePosition: true }));
      }
      broadcastToChildFrames('userSeek', { seconds: targetSec });
      return;
    }

    // 3. Regular web tab: invoke site's own seekto handler if registered, and ensure <video>/<audio> seeks.
    const beforeTime = media && Number.isFinite(media.currentTime) ? media.currentTime : NaN;
    if (typeof siteActionHandlers.seekto === 'function') {
      try {
        siteActionHandlers.seekto(Object.assign({}, details, { action: 'seekto', seekTime: targetSec, fastSeek: false }));
      } catch (_) {}
    }
    if (media) {
      const afterTime = Number.isFinite(media.currentTime) ? media.currentTime : NaN;
      if (Number.isNaN(afterTime) || Math.abs(afterTime - targetSec) > 0.5 || afterTime === beforeTime) {
        applyDirectMediaSeek(media, targetSec);
      }
      syncMediaSessionPositionState(media, targetSec);
      reportMediaState(media, true);
      if (wasActiveBeforeSeek && media.paused && !media.ended) {
        safeCallOriginalPlay(media);
      }
    }
  }

  function handleMediaSessionPrev() {
    handleRemoteTrackSwitch('prev');
  }

  function handleMediaSessionNext() {
    handleRemoteTrackSwitch('next');
  }

  function handleMediaSessionPlay(details) {
    if (isDuplicateRemoteCommand('play')) return;
    markRemoteCommandHandledLocal('play', true);
    clearExplicitUserPause();
    const media = findPrimaryMediaElement();
    if (media) {
      cancelElementResumeRetries(media);
      userHitPause.set(media, false);
      wasPlaying.set(media, true);
      resumeAttempts.set(media, 0);
      safeCallOriginalPlay(media);
      syncMediaSessionPositionState(media);
      reportMediaState(media, true);
    }
    if (typeof siteActionHandlers.play === 'function') {
      try {
        siteActionHandlers.play(details || { action: 'play' });
      } catch (_) {}
    }
    if (window !== window.top) {
      try {
        window.top.postMessage({ [MESSAGE_PREFIX]: true, cmd: 'remotePlay', payload: null }, '*');
      } catch (_) {}
    } else if (window.__sinkExtension && typeof window.__sinkExtension.play === 'function') {
      window.__sinkExtension.play();
    }
    try {
      if (navigator.mediaSession) navigator.mediaSession.playbackState = 'playing';
    } catch (_) {}
  }

  function handleMediaSessionPause(details) {
    // Even if native MPRemoteCommandCenter already claimed this pause (dedup),
    // still sticky-mark user pause so later resumeAfterBackground nudges obey it.
    if (isDuplicateRemoteCommand('pause')) {
      applyExplicitUserPause();
      const allDup = Array.from(document.querySelectorAll('video, audio'));
      for (const el of allDup) {
        cancelElementResumeRetries(el);
        userHitPause.set(el, true);
        wasPlaying.set(el, false);
      }
      return;
    }
    markRemoteCommandHandledLocal('pause', true);
    applyExplicitUserPause();
    const all = Array.from(document.querySelectorAll('video, audio'));
    for (const el of all) {
      cancelElementResumeRetries(el);
      userHitPause.set(el, true);
      wasPlaying.set(el, false);
      if (!el.paused) {
        try {
          originalPause.call(el);
        } catch (_) {}
      }
      syncMediaSessionPositionState(el);
      reportMediaState(el, true);
    }
    if (typeof siteActionHandlers.pause === 'function') {
      try {
        siteActionHandlers.pause(details || { action: 'pause' });
      } catch (_) {}
    }
    if (window !== window.top) {
      try {
        window.top.postMessage({ [MESSAGE_PREFIX]: true, cmd: 'remotePause', payload: null }, '*');
      } catch (_) {}
    } else if (window.__sinkExtension && typeof window.__sinkExtension.pause === 'function') {
      window.__sinkExtension.pause();
    }
    try {
      if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused';
    } catch (_) {}
  }

  function enforceTrackSwitchMediaSession() {
    if (!origSetActionHandler || !navigator.mediaSession) return;
    // Critical iOS WebKit rule:
    // - Clear seekbackward/seekforward to null AND register previoustrack/nexttrack so Lock Screen
    //   side buttons ALWAYS switch tracks (never ±10s skip).
    // - Register seekto so the Lock Screen / Control Center timeline scrubber stays interactive.
    // - Register play/pause so Lock Screen / AirPods Pause is distinguished cleanly from spurious
    //   lock-transition WebKit auto-pauses.
    safeSetNativeActionHandler('seekbackward', null);
    safeSetNativeActionHandler('seekforward', null);
    safeSetNativeActionHandler('previoustrack', handleMediaSessionPrev);
    safeSetNativeActionHandler('nexttrack', handleMediaSessionNext);
    safeSetNativeActionHandler('seekto', handleMediaSessionSeekTo);
    safeSetNativeActionHandler('play', handleMediaSessionPlay);
    safeSetNativeActionHandler('pause', handleMediaSessionPause);
  }

  function installMediaSessionTrackControls() {
    if (!origSetActionHandler || !mediaSessionProto) return;
    try {
      mediaSessionProto.setActionHandler = function sinkWrappedSetActionHandler(action, handler) {
        if (action === 'seekbackward' || action === 'seekforward') {
          // Never allow sites to turn Lock Screen side buttons into ±10s skip controls.
          return origSetActionHandler.call(this, action, null);
        }
        if (action === 'previoustrack') {
          siteActionHandlers.previoustrack = typeof handler === 'function' ? handler : null;
          return origSetActionHandler.call(this, 'previoustrack', handleMediaSessionPrev);
        }
        if (action === 'nexttrack') {
          siteActionHandlers.nexttrack = typeof handler === 'function' ? handler : null;
          return origSetActionHandler.call(this, 'nexttrack', handleMediaSessionNext);
        }
        if (action === 'seekto') {
          siteActionHandlers.seekto = typeof handler === 'function' ? handler : null;
          return origSetActionHandler.call(this, 'seekto', handleMediaSessionSeekTo);
        }
        if (action === 'play') {
          siteActionHandlers.play = typeof handler === 'function' ? handler : null;
          return origSetActionHandler.call(this, 'play', handleMediaSessionPlay);
        }
        if (action === 'pause') {
          siteActionHandlers.pause = typeof handler === 'function' ? handler : null;
          return origSetActionHandler.call(this, 'pause', handleMediaSessionPause);
        }
        return origSetActionHandler.call(this, action, handler);
      };
    } catch (_) {}

    if (origSetPositionState && (mediaSessionProto || navigator.mediaSession)) {
      const wrappedSetPositionState = function sinkWrappedSetPositionState(state) {
        // Guard against YouTube clearing positionState with null/empty/Infinity duration
        // during buffering or ad probes, which disables iOS Lock Screen timeline scrubbing.
        if (!state || typeof state !== 'object') {
          const activeMedia = findPrimaryMediaElement();
          if (
            (activeMedia && Number.isFinite(activeMedia.duration) && activeMedia.duration > 0) ||
            (preferredMediaMetadata && preferredMediaMetadata.duration > 0)
          ) {
            return;
          }
          return origSetPositionState.call(this, state);
        }
        const dur = Number(state.duration);
        if (!Number.isFinite(dur) || dur <= 0) {
          return;
        }
        const rate = Number(state.playbackRate);
        const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1.0;
        const pos = Number.isFinite(Number(state.position)) ? Number(state.position) : 0;
        const clampedPos = Math.max(0, Math.min(dur, pos));
        lastPositionStateSyncTs = Date.now();
        lastValidPositionState = { duration: dur, playbackRate: safeRate, position: clampedPos };
        return origSetPositionState.call(this, {
          duration: dur,
          playbackRate: safeRate,
          position: clampedPos,
        });
      };
      try {
        if (mediaSessionProto) {
          mediaSessionProto.setPositionState = wrappedSetPositionState;
        }
      } catch (_) {}
      try {
        if (navigator.mediaSession && Object.prototype.hasOwnProperty.call(navigator.mediaSession, 'setPositionState')) {
          navigator.mediaSession.setPositionState = wrappedSetPositionState;
        }
      } catch (_) {}
    }

    enforceTrackSwitchMediaSession();
  }

  function applyMediaMetadata(meta) {
    if (!meta || !navigator.mediaSession || typeof MediaMetadata === 'undefined') return;
    preferredMediaMetadata = meta;
    try {
      const title = meta.title || 'Синк';
      const artist = meta.artist || '';
      const album = meta.album || 'Синк';
      const artworkUrl = meta.artworkUrl || '';
      const metaSig = `${title}|${artist}|${album}|${artworkUrl}`;
      // Only construct & reassign MediaMetadata when track metadata actually changes
      // (avoids unnecessary iOS Now Playing / artwork churn during background playback).
      if (metaSig !== lastAppliedMetaSignature || !navigator.mediaSession.metadata) {
        lastAppliedMetaSignature = metaSig;
        const artwork = artworkUrl
          ? [{ src: artworkUrl, sizes: '512x512', type: 'image/jpeg' }]
          : [];
        navigator.mediaSession.metadata = new MediaMetadata({
          title,
          artist,
          album,
          artwork,
        });
      }

      const localMedia = findPrimaryMediaElement();
      const guardingLockedPlayback =
        isInLockBackgroundWindow() &&
        !isExplicitUserPauseActive() &&
        localMedia &&
        wasPlaying.get(localMedia) === true;

      if (typeof meta.isPlaying === 'boolean') {
        if (meta.isPlaying || !guardingLockedPlayback) {
          navigator.mediaSession.playbackState = meta.isPlaying ? 'playing' : 'paused';
        }
      }

      // Let the actual <video> element drive accurate position updates in its own frame;
      // apply metadata position here on explicit seeks/track switches or when no local media duration exists.
      if (
        origSetPositionState &&
        typeof meta.duration === 'number' &&
        Number.isFinite(meta.duration) &&
        meta.duration > 0 &&
        (meta.forcePosition === true || !localMedia || !Number.isFinite(localMedia.duration) || localMedia.duration <= 0)
      ) {
        const pos = Math.max(0, Math.min(meta.duration, Number(meta.position) || 0));
        safeSetNativePositionState(meta.duration, pos, 1.0);
      }
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // 3. HTMLMediaElement play/pause prototype guard (Layer 2 — WebKit C++ pause)
  // ---------------------------------------------------------------------------
  const originalPlay = HTMLMediaElement.prototype.play;
  const originalPause = HTMLMediaElement.prototype.pause;

  HTMLMediaElement.prototype.play = function sinkWrappedPlay() {
    clearExplicitUserPause();
    cancelElementResumeRetries(this);
    userHitPause.set(this, false);
    wasPlaying.set(this, true);
    resumeAttempts.set(this, 0);
    attachMediaListeners(this);
    enforceTrackSwitchMediaSession();
    return originalPlay.apply(this, arguments);
  };

  HTMLMediaElement.prototype.pause = function sinkWrappedPause() {
    const recentUserGesture = Date.now() - lastUserGestureTs <= 900;
    // Block spurious site JS .pause() calls fired during screen-lock transition (e.g. blur/visibility
    // fallback inside YouTube) while preserving Lock Screen Pause, Sink UI Pause, foreground user taps,
    // and track-switch teardown.
    if (
      config.enabled &&
      config.preventWebKitPause &&
      isInLockBackgroundWindow() &&
      !isInTrackSwitchWindow() &&
      !isExplicitUserPauseActive() &&
      !recentUserGesture &&
      wasPlaying.get(this) === true &&
      !this.paused &&
      !this.ended
    ) {
      return;
    }
    // Explicit JS call to .pause() (e.g. user tapped site pause button or remote command)
    cancelElementResumeRetries(this);
    userHitPause.set(this, true);
    wasPlaying.set(this, false);
    attachMediaListeners(this);
    return originalPause.apply(this, arguments);
  };

  function safeCallOriginalPlay(el) {
    try {
      const p = originalPlay.call(el);
      if (p && typeof p.catch === 'function') {
        p.catch(() => {});
      }
    } catch (_) {}
  }

  function isMediaElement(node) {
    return (
      node &&
      node.nodeType === 1 &&
      (node.tagName === 'VIDEO' || node.tagName === 'AUDIO')
    );
  }

  function markEventHandled(event) {
    if (!event) return false;
    if (handledEvents.has(event)) return true;
    handledEvents.add(event);
    return false;
  }

  function handleElementPlay(el, event) {
    if (!isMediaElement(el) || markEventHandled(event)) return;
    attachMediaListeners(el);
    cancelElementResumeRetries(el);
    userHitPause.set(el, false);
    wasPlaying.set(el, true);
    resumeAttempts.set(el, 0);
    lastUnexpectedPauseTs.delete(el);
    enforceTrackSwitchMediaSession();
    ensureElementAudible(el, true);
    if (isSinkManagedAudioFrame()) {
      window.setTimeout(() => {
        if (!el.paused && !el.ended) {
          ensureElementAudible(el, true);
        }
      }, 350);
    }
    if (preferredMediaMetadata) {
      applyMediaMetadata(Object.assign({}, preferredMediaMetadata, { isPlaying: true }));
    } else {
      requestParentMediaMetadataIfNeeded();
    }
    syncMediaSessionPositionState(el);
    try {
      if (navigator.mediaSession) navigator.mediaSession.playbackState = 'playing';
    } catch (_) {}
    reportMediaState(el, true);
  }

  function handleElementVolumeChange(el, event) {
    if (!isMediaElement(el) || markEventHandled(event)) return;
    if (!el.paused && !el.ended && isSinkManagedAudioFrame() && !isShowingYouTubeAd()) {
      if (el.muted || el.volume === 0) {
        ensureElementAudible(el, true);
      }
    }
  }

  function handleElementLoadStart(el, event) {
    if (!isMediaElement(el) || markEventHandled(event)) return;
    attachMediaListeners(el);
    // When YouTube loadVideoById attaches a new source during a track switch, clear the stale
    // userHitPause flag left by tearing down the outgoing video so the new track is guarded.
    if (
      config.enabled &&
      config.preventWebKitPause &&
      isInTrackSwitchWindow() &&
      !isExplicitUserPauseActive()
    ) {
      userHitPause.set(el, false);
      wasPlaying.set(el, true);
      resumeAttempts.set(el, 0);
    }
  }

  function handleElementLoadedMedia(el, event) {
    if (!isMediaElement(el) || markEventHandled(event)) return;
    attachMediaListeners(el);
    enforceTrackSwitchMediaSession();
    if (preferredMediaMetadata) {
      applyMediaMetadata(preferredMediaMetadata);
    } else {
      requestParentMediaMetadataIfNeeded();
    }
    syncMediaSessionPositionState(el);
    // On YouTube MSE streams, `loadedmetadata` fires when only video init metadata is parsed
    // (before audio SourceBuffer frames and YouTube's internal unmute/audio-track setup complete).
    // Starting raw <video>.play() during capture-phase `loadedmetadata` can start WebKit's video
    // clock with a silent audio renderer; wait for `canplay` / `canplaythrough` instead.
    if (event && event.type === 'loadedmetadata' && isYouTubeHost()) {
      return;
    }

    // If a track switch was just requested (from UI or Lock Screen), YouTube's loadVideoById
    // calls .pause() while tearing down the previous video before firing canplay/canplaythrough
    // for the new track. Clear that stale pause flag and kick playback via movie_player first
    // (an explicit userPause command clears lastTrackSwitchTs = 0 so it is never overridden).
    if (
      config.enabled &&
      config.preventWebKitPause &&
      isInTrackSwitchWindow() &&
      !isExplicitUserPauseActive() &&
      el.paused &&
      !el.ended
    ) {
      userHitPause.set(el, false);
      wasPlaying.set(el, true);
      resumeAttempts.set(el, 0);
      ensureElementAudible(el, false);
      kickYouTubeInternalPlayer();
      if (el.paused) {
        safeCallOriginalPlay(el);
      }
      resumeSuspendedAudioContexts();
      scheduleElementResumeRetries(el);
    }
  }

  function handleElementPositionEvent(el, event, throttled) {
    if (!isMediaElement(el) || markEventHandled(event)) return;
    if (throttled && Date.now() - lastPositionStateSyncTs < 1500) return;
    syncMediaSessionPositionState(el);
  }

  function handleElementPause(el, event) {
    if (!isMediaElement(el) || markEventHandled(event)) return;
    attachMediaListeners(el);

    if (reengagingAudioRenderer.has(el)) {
      if (event) {
        try {
          event.stopImmediatePropagation();
        } catch (_) {}
        try {
          event.stopPropagation();
        } catch (_) {}
      }
      return;
    }

    const realHiddenNow = readRealHidden();
    if (realHiddenNow && !lastRealHidden) {
      lastRealHidden = true;
      lastBecameHiddenTs = Date.now();
      isLockBackgroundActive = true;
    }

    const intentional = userHitPause.get(el) === true || isExplicitUserPauseActive();
    const ended = el.ended === true;
    const wasActive = wasPlaying.get(el) === true;

    if (!intentional && !ended && wasActive) {
      lastUnexpectedPauseTs.set(el, Date.now());
    }

    const inTransition =
      isInTransitionGuardWindow() ||
      (realHiddenNow && isInLockBackgroundWindow()) ||
      isInBackgroundLock();
    const shouldGuard =
      config.enabled &&
      config.preventWebKitPause &&
      !audioInterruptionActive &&
      !intentional &&
      !ended &&
      wasActive &&
      inTransition;

    if (shouldGuard) {
      const attempts = resumeAttempts.get(el) || 0;
      if (attempts < 10) {
        resumeAttempts.set(el, attempts + 1);
        // Stop propagation so YouTube IFrame JS does NOT emit YT.PlayerState.PAUSED (2),
        // which would otherwise cause Sink's YoutubePlayer to call setPlaying(false) -> pauseVideo().
        if (event) {
          try {
            event.stopImmediatePropagation();
          } catch (_) {}
          try {
            event.stopPropagation();
          } catch (_) {}
        }
        // WebKit C++ PlatformMediaSession paused <video> during lock/unlock/track-switch
        // without calling JS HTMLMediaElement.prototype.pause. Resume immediately + sync
        // YouTube's internal player state + schedule retries in case WebKit coalesces play().
        safeCallOriginalPlay(el);
        kickYouTubeInternalPlayer();
        resumeSuspendedAudioContexts();
        scheduleElementResumeRetries(el);
        if (isInBackgroundLock()) {
          startBackgroundWatchdog();
        }
        return;
      }
    }

    // Outside guard / explicit user pause (Lock Screen Pause, Sink UI Pause, AirPods removed,
    // or system audio interruption): respect the pause immediately and update state.
    cancelElementResumeRetries(el);
    if (!shouldGuard) {
      wasPlaying.set(el, false);
    }
    syncMediaSessionPositionState(el);
    // Keep MediaSession playbackState as 'playing' during an active track-switch transition
    // so iOS mediaremoted never drops Sink's Now Playing ownership to another app (e.g. Yandex Music).
    if (!(isInTrackSwitchWindow() && !isExplicitUserPauseActive())) {
      try {
        if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused';
      } catch (_) {}
    }
    reportMediaState(el, true);
  }

  function handleElementStalled(el, event) {
    if (!isMediaElement(el) || markEventHandled(event)) return;
    if (
      config.enabled &&
      config.preventWebKitPause &&
      isInLockBackgroundWindow() &&
      !isExplicitUserPauseActive() &&
      wasPlaying.get(el) === true &&
      userHitPause.get(el) !== true &&
      !el.ended &&
      el.paused
    ) {
      safeCallOriginalPlay(el);
      scheduleElementResumeRetries(el);
    }
  }

  function handleElementEnded(el, event) {
    if (!isMediaElement(el) || markEventHandled(event)) return;
    cancelElementResumeRetries(el);
    wasPlaying.set(el, false);
    lastUnexpectedPauseTs.delete(el);
    // Notify native host immediately so iOS keeps a transient UIBackgroundTask alive during
    // natural end-of-track auto-advance while locked (prevents suspension + Yandex Music handoff).
    const handler =
      window.webkit &&
      window.webkit.messageHandlers &&
      window.webkit.messageHandlers.sinkMediaBridge;
    if (handler) {
      try {
        handler.postMessage({
          type: 'trackEnded',
          isMainFrame: window === window.top,
          url: window.location.href,
        });
      } catch (_) {}
    }
    reportMediaState(el, true);
  }

  function handlePiPPresentationMode(event) {
    if (config.enabled && config.protectPiP) {
      event.stopImmediatePropagation();
    }
  }

  function attachMediaListeners(el) {
    if (!el || attachedElements.has(el)) return;
    attachedElements.add(el);

    // Direct listeners catch Shadow DOM media elements too (no MutationObserver needed).
    el.addEventListener('play', (e) => handleElementPlay(el, e), true);
    el.addEventListener('playing', (e) => handleElementPlay(el, e), true);
    el.addEventListener('loadstart', (e) => handleElementLoadStart(el, e), true);
    el.addEventListener('loadedmetadata', (e) => handleElementLoadedMedia(el, e), true);
    el.addEventListener('canplay', (e) => handleElementLoadedMedia(el, e), true);
    el.addEventListener('canplaythrough', (e) => handleElementLoadedMedia(el, e), true);
    el.addEventListener('pause', (e) => handleElementPause(el, e), true);
    el.addEventListener('stalled', (e) => handleElementStalled(el, e), true);
    el.addEventListener('ended', (e) => handleElementEnded(el, e), true);
    el.addEventListener('seeked', (e) => handleElementPositionEvent(el, e, false), true);
    el.addEventListener('durationchange', (e) => handleElementPositionEvent(el, e, false), true);
    el.addEventListener('ratechange', (e) => handleElementPositionEvent(el, e, false), true);
    el.addEventListener('volumechange', (e) => handleElementVolumeChange(el, e), true);
    el.addEventListener('timeupdate', (e) => handleElementPositionEvent(el, e, true), true);
    el.addEventListener('webkitpresentationmodechanged', handlePiPPresentationMode, true);
  }

  function installDocumentCaptureListeners() {
    // O(1) document capture listeners catch all dynamically created <video>/<audio>
    // with zero MutationObserver CPU overhead on heavy SPAs like YouTube.
    document.addEventListener('play', (e) => handleElementPlay(e.target, e), true);
    document.addEventListener('playing', (e) => handleElementPlay(e.target, e), true);
    document.addEventListener('loadstart', (e) => handleElementLoadStart(e.target, e), true);
    document.addEventListener('loadedmetadata', (e) => handleElementLoadedMedia(e.target, e), true);
    document.addEventListener('canplay', (e) => handleElementLoadedMedia(e.target, e), true);
    document.addEventListener('canplaythrough', (e) => handleElementLoadedMedia(e.target, e), true);
    document.addEventListener('pause', (e) => handleElementPause(e.target, e), true);
    document.addEventListener('stalled', (e) => handleElementStalled(e.target, e), true);
    document.addEventListener('ended', (e) => handleElementEnded(e.target, e), true);
    document.addEventListener('seeked', (e) => handleElementPositionEvent(e.target, e, false), true);
    document.addEventListener('durationchange', (e) => handleElementPositionEvent(e.target, e, false), true);
    document.addEventListener('ratechange', (e) => handleElementPositionEvent(e.target, e, false), true);
    document.addEventListener('volumechange', (e) => handleElementVolumeChange(e.target, e), true);
    document.addEventListener('timeupdate', (e) => handleElementPositionEvent(e.target, e, true), true);
    document.addEventListener('webkitpresentationmodechanged', handlePiPPresentationMode, true);
  }

  // ---------------------------------------------------------------------------
  // 4. Lightweight playback telemetry to Swift (tab speaker badge only)
  // ---------------------------------------------------------------------------
  function findPrimaryMediaElement() {
    const all = Array.from(document.querySelectorAll('video, audio'));
    if (!all.length) return null;
    const playing = all.find((el) => !el.paused && !el.ended && el.readyState >= 2);
    if (playing) return playing;
    const wasActive = all.find((el) => wasPlaying.get(el) === true);
    if (wasActive) return wasActive;
    return all[0];
  }

  function reportMediaState(el, force) {
    if (!config.bridgeNowPlaying) return;
    const handler =
      window.webkit &&
      window.webkit.messageHandlers &&
      window.webkit.messageHandlers.sinkMediaBridge;
    if (!handler) return;

    const isPlaying = !el.paused && !el.ended;
    if (!force && isPlaying === lastReportedPlaying) return;
    lastReportedPlaying = isPlaying;

    const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
    const currentTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    const title = document.title || window.location.hostname || 'Синк Браузер';

    try {
      handler.postMessage({
        type: 'mediaState',
        isMainFrame: window === window.top,
        url: window.location.href,
        title,
        artist: window.location.hostname || '',
        artworkUrl: '',
        isPlaying,
        currentTime,
        duration,
        playbackRate: el.playbackRate || 1.0,
        mediaType: el.tagName.toLowerCase(),
      });
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // 5. Native-to-JS & Cross-frame control commands (PR #40830 + Track Switching)
  // ---------------------------------------------------------------------------
  function broadcastToChildFrames(cmd, payload) {
    const frames = document.querySelectorAll('iframe');
    for (let i = 0; i < frames.length; i++) {
      try {
        frames[i].contentWindow.postMessage(
          { [MESSAGE_PREFIX]: true, cmd, payload: payload || null },
          '*'
        );
      } catch (_) {}
    }
  }

  function resumeInterruptedMedia(mediaElements) {
    if (!config.enabled || !config.preventWebKitPause || isExplicitUserPauseActive()) return;
    lastNativeGuardTs = Date.now();
    recoverRecentlyInterruptedElements(mediaElements);
  }

  function handleCommand(cmd, payload) {
    const mediaElements = Array.from(document.querySelectorAll('video, audio'));

    if (cmd === 'configure' && payload && typeof payload === 'object') {
      Object.assign(config, payload);
      broadcastToChildFrames('configure', payload);
      return;
    }

    if (cmd === 'prepareForBackground') {
      lastBecameHiddenTs = Date.now();
      lastNativeGuardTs = Date.now();
      isLockBackgroundActive = true;
      recoverRecentlyInterruptedElements(mediaElements);
      enforceTrackSwitchMediaSession();
      const primary = findPrimaryMediaElement();
      if (primary) {
        syncMediaSessionPositionState(primary);
      } else if (preferredMediaMetadata && preferredMediaMetadata.duration > 0) {
        safeSetNativePositionState(preferredMediaMetadata.duration, preferredMediaMetadata.position || 0, 1.0);
      }
      broadcastToChildFrames('prepareForBackground');
      return;
    }

    if (cmd === 'resumeAfterBackground') {
      isLockBackgroundActive = true;
      resumeInterruptedMedia(mediaElements);
      enforceTrackSwitchMediaSession();
      const primary = findPrimaryMediaElement();
      if (primary) {
        syncMediaSessionPositionState(primary);
      }
      broadcastToChildFrames('resumeAfterBackground');
      return;
    }

    if (cmd === 'resumeAfterForeground') {
      isLockBackgroundActive = false;
      audioInterruptionActive = false;
      stopBackgroundWatchdog();
      lastBecameVisibleTs = Date.now();
      resumeInterruptedMedia(mediaElements);
      enforceTrackSwitchMediaSession();
      broadcastToChildFrames('resumeAfterForeground');
      return;
    }

    if (cmd === 'onAudioInterruptionBegan') {
      audioInterruptionActive = true;
      stopBackgroundWatchdog();
      for (const el of mediaElements) {
        cancelElementResumeRetries(el);
      }
      broadcastToChildFrames('onAudioInterruptionBegan');
      return;
    }

    if (cmd === 'onAudioInterruptionEnded') {
      audioInterruptionActive = false;
      const shouldResume = Boolean(payload && payload.shouldResume);
      if (shouldResume) {
        resumeInterruptedMedia(mediaElements);
      }
      broadcastToChildFrames('onAudioInterruptionEnded', { shouldResume });
      return;
    }

    if (cmd === 'markUserPause') {
      applyExplicitUserPause();
      for (const el of mediaElements) {
        cancelElementResumeRetries(el);
        userHitPause.set(el, true);
        wasPlaying.set(el, false);
      }
      broadcastToChildFrames('markUserPause');
      return;
    }

    if (cmd === 'armTrackSwitchPlayback') {
      if (window !== window.top && isYouTubeHost()) {
        isSinkHostedYouTubeEmbed = true;
      }
      clearExplicitUserPause();
      armTrackSwitchPlayback();
      enforceTrackSwitchMediaSession();
      broadcastToChildFrames('armTrackSwitchPlayback');
      return;
    }

    if (cmd === 'ensureAudiblePlayback') {
      if (window !== window.top && isYouTubeHost()) {
        isSinkHostedYouTubeEmbed = true;
      }
      const target = findPrimaryMediaElement();
      if (target) {
        ensureElementAudible(target, true);
      } else {
        kickYouTubeInternalPlayer();
        resumeSuspendedAudioContexts();
      }
      broadcastToChildFrames('ensureAudiblePlayback');
      return;
    }

    if (cmd === 'kickIframePlay') {
      clearExplicitUserPause();
      armTrackSwitchPlayback();
      enforceTrackSwitchMediaSession();
      if (window !== window.top && isYouTubeHost()) {
        isSinkHostedYouTubeEmbed = true;
        // First use YouTube's idempotent internal player API (unmutes & never toggles playing -> paused).
        kickYouTubeInternalPlayer();
        const target = findPrimaryMediaElement();
        if (target && !target.paused && !target.ended) {
          ensureElementAudible(target, true);
        } else if (target && target.paused && !target.ended && target.readyState >= 2) {
          userHitPause.set(target, false);
          wasPlaying.set(target, true);
          resumeAttempts.set(target, 0);
          ensureElementAudible(target, false);
          safeCallOriginalPlay(target);
          resumeSuspendedAudioContexts();
        } else if (!target || (target.paused && target.readyState === 0)) {
          // Only click the initial large play overlay when genuinely visible & unstarted/cued;
          // never click `.ytp-play-button`, which toggles pause if playback just started.
          clickFirstVisibleButton([
            '.ytp-large-play-button',
            'button.ytp-large-play-button',
          ]);
        }
      }
      broadcastToChildFrames('kickIframePlay');
      return;
    }

    if (cmd === 'remoteTrackSwitch' && payload && (payload.direction === 'next' || payload.direction === 'prev')) {
      if (isDuplicateRemoteCommand(payload.direction)) return;
      markRemoteCommandHandledLocal(payload.direction);
      clearExplicitUserPause();
      armTrackSwitchPlayback();
      tryTriggerTrackSwitchInCurrentDocument(payload.direction);
      broadcastToChildFrames('armTrackSwitchPlayback');
      return;
    }

    if (cmd === 'markRemoteCommandHandled' && payload && typeof payload.action === 'string') {
      markRemoteCommandHandledLocal(payload.action);
      if (payload.action === 'next' || payload.action === 'prev') {
        armTrackSwitchPlayback();
      }
      broadcastToChildFrames('markRemoteCommandHandled', payload);
      return;
    }

    if (cmd === 'requestMediaMetadata') {
      if (window === window.top && preferredMediaMetadata) {
        broadcastToChildFrames('updateMediaMetadata', preferredMediaMetadata);
      }
      return;
    }

    if (cmd === 'remotePlay') {
      clearExplicitUserPause();
      if (window.__sinkExtension && typeof window.__sinkExtension.play === 'function') {
        window.__sinkExtension.play();
      }
      return;
    }

    if (cmd === 'remotePause') {
      applyExplicitUserPause();
      for (const el of mediaElements) {
        cancelElementResumeRetries(el);
        userHitPause.set(el, true);
        wasPlaying.set(el, false);
      }
      if (window.__sinkExtension && typeof window.__sinkExtension.pause === 'function') {
        window.__sinkExtension.pause();
      }
      return;
    }

    if (cmd === 'remoteSeekTo' && payload && typeof payload.seconds === 'number' && Number.isFinite(payload.seconds)) {
      const targetSec = Math.max(0, payload.seconds);
      if (window.__sinkExtension && typeof window.__sinkExtension.seekTo === 'function') {
        window.__sinkExtension.seekTo(targetSec);
      }
      if (preferredMediaMetadata) {
        applyMediaMetadata(Object.assign({}, preferredMediaMetadata, { position: targetSec, forcePosition: true }));
      }
      return;
    }

    if (cmd === 'updateMediaMetadata' && payload && typeof payload === 'object') {
      if (window !== window.top && isYouTubeHost()) {
        isSinkHostedYouTubeEmbed = true;
      }
      applyMediaMetadata(payload);
      broadcastToChildFrames('updateMediaMetadata', payload);
      return;
    }

    if (cmd === 'userPause') {
      applyExplicitUserPause();
      for (const el of mediaElements) {
        cancelElementResumeRetries(el);
        userHitPause.set(el, true);
        wasPlaying.set(el, false);
        if (!el.paused) {
          originalPause.call(el);
          reportMediaState(el, true);
        }
      }
      broadcastToChildFrames('userPause');
      return;
    }

    if (cmd === 'userPlay') {
      clearExplicitUserPause();
      const target = findPrimaryMediaElement();
      if (target) {
        cancelElementResumeRetries(target);
        userHitPause.set(target, false);
        wasPlaying.set(target, true);
        resumeAttempts.set(target, 0);
        safeCallOriginalPlay(target);
        reportMediaState(target, true);
      }
      broadcastToChildFrames('userPlay');
      return;
    }

    if (cmd === 'userTogglePlay') {
      const target = findPrimaryMediaElement();
      if (target) {
        if (target.paused) {
          handleCommand('userPlay');
        } else {
          handleCommand('userPause');
        }
        return;
      }
      broadcastToChildFrames('userTogglePlay');
      return;
    }

    if (cmd === 'userSeek' && payload && typeof payload.seconds === 'number') {
      const target = findPrimaryMediaElement();
      if (target && Number.isFinite(payload.seconds)) {
        try {
          const clamped = Math.max(0, payload.seconds);
          target.currentTime = clamped;
          syncMediaSessionPositionState(target, clamped);
          reportMediaState(target, true);
        } catch (_) {}
      }
      broadcastToChildFrames('userSeek', payload);
    }
  }

  window.addEventListener('message', (event) => {
    const data = event && event.data;
    if (data && data[MESSAGE_PREFIX] === true && typeof data.cmd === 'string') {
      handleCommand(data.cmd, data.payload);
    }
  });

  window.__sinkBrowserMediaGuard = {
    configure: (next) => handleCommand('configure', next),
    prepareForBackground: () => handleCommand('prepareForBackground'),
    resumeAfterBackground: () => handleCommand('resumeAfterBackground'),
    resumeAfterForeground: () => handleCommand('resumeAfterForeground'),
    onAudioInterruptionBegan: () => handleCommand('onAudioInterruptionBegan'),
    onAudioInterruptionEnded: (shouldResume) =>
      handleCommand('onAudioInterruptionEnded', { shouldResume: Boolean(shouldResume) }),
    markUserPause: () => handleCommand('markUserPause'),
    isInBackgroundTransition: () => isInTransitionGuardWindow(),
    isInBackgroundLock: () => isInBackgroundLock(),
    isExplicitUserPause: () => isExplicitUserPauseActive(),
    armTrackSwitchPlayback: () => handleCommand('armTrackSwitchPlayback'),
    ensureAudiblePlayback: () => handleCommand('ensureAudiblePlayback'),
    markRemoteCommandHandled: (action) => handleCommand('markRemoteCommandHandled', { action }),
    kickIframePlay: () => handleCommand('kickIframePlay'),
    nextTrack: () => handleRemoteTrackSwitch('next'),
    prevTrack: () => handleRemoteTrackSwitch('prev'),
    updateMediaMetadata: (meta) => handleCommand('updateMediaMetadata', meta),
    userPause: () => handleCommand('userPause'),
    userPlay: () => handleCommand('userPlay'),
    userTogglePlay: () => handleCommand('userTogglePlay'),
    userSeek: (seconds) => handleCommand('userSeek', { seconds }),
    getConfig: () => Object.assign({}, config),
    hasActiveMedia: () => {
      const all = Array.from(document.querySelectorAll('video, audio'));
      return all.some((el) => !el.paused && !el.ended);
    },
  };

  installAudioContextTracker();
  installUserGestureTracker();
  installVisibilitySpoof();
  installMediaSessionTrackControls();
  installDocumentCaptureListeners();
  if (window !== window.top) {
    window.setTimeout(requestParentMediaMetadataIfNeeded, 350);
  }
})();
