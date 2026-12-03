// MediaBackgroundingScript.js
// Injected via WKUserScript(injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page)
// Brave-class all-frames media backgrounding + transition-window anti-pause guard.
// Lets WebKit's native GPU audio session & Lock Screen Now Playing work cleanly without conflict.
(() => {
  'use strict';

  if (window.__sinkBrowserMediaGuardInstalled) {
    return;
  }
  window.__sinkBrowserMediaGuardInstalled = true;

  const MESSAGE_PREFIX = '__SINK_BROWSER_MEDIA_CMD_V1__';
  const BACKGROUND_GUARD_WINDOW_MS = 2800;
  const FOREGROUND_GUARD_WINDOW_MS = 1800;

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

  const userHitPause = new WeakMap();
  const wasPlaying = new WeakMap();
  const resumeAttempts = new WeakMap();
  const attachedElements = new WeakSet();
  const handledEvents = new WeakSet();
  let lastReportedPlaying = null;

  function isInTransitionGuardWindow() {
    const now = Date.now();
    if (now - lastBecameHiddenTs <= BACKGROUND_GUARD_WINDOW_MS) return true;
    if (now - lastBecameVisibleTs <= FOREGROUND_GUARD_WINDOW_MS) return true;
    if (now - lastNativeGuardTs <= BACKGROUND_GUARD_WINDOW_MS) return true;
    return false;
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

    // Only intercept visibilitychange (NOT pagehide/freeze, which breaks BFCache & SPA cleanup).
    const blockEvents = ['visibilitychange', 'webkitvisibilitychange'];
    const handleVisibilityEvent = (event) => {
      const nowHidden = readRealHidden();
      if (nowHidden && !lastRealHidden) {
        lastBecameHiddenTs = Date.now();
      } else if (!nowHidden && lastRealHidden) {
        lastBecameVisibleTs = Date.now();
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
  }

  // ---------------------------------------------------------------------------
  // 2. HTMLMediaElement play/pause prototype guard (Layer 2 — WebKit C++ pause)
  // ---------------------------------------------------------------------------
  const originalPlay = HTMLMediaElement.prototype.play;
  const originalPause = HTMLMediaElement.prototype.pause;

  HTMLMediaElement.prototype.play = function sinkWrappedPlay() {
    userHitPause.set(this, false);
    wasPlaying.set(this, true);
    resumeAttempts.set(this, 0);
    attachMediaListeners(this);
    return originalPlay.apply(this, arguments);
  };

  HTMLMediaElement.prototype.pause = function sinkWrappedPause() {
    // Explicit JS call to .pause() (e.g. user tapped site pause button or remote command)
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
    userHitPause.set(el, false);
    wasPlaying.set(el, true);
    resumeAttempts.set(el, 0);
    reportMediaState(el, true);
  }

  function handleElementPause(el, event) {
    if (!isMediaElement(el) || markEventHandled(event)) return;
    attachMediaListeners(el);

    const intentional = userHitPause.get(el) === true;
    const ended = el.ended === true;
    const inTransition = isInTransitionGuardWindow();
    const shouldGuard =
      config.enabled &&
      config.preventWebKitPause &&
      !intentional &&
      !ended &&
      wasPlaying.get(el) === true &&
      inTransition;

    if (shouldGuard) {
      const attempts = resumeAttempts.get(el) || 0;
      if (attempts < 4) {
        resumeAttempts.set(el, attempts + 1);
        // WebKit C++ PlatformMediaSession paused <video> during background/foreground transition
        // without calling JS HTMLMediaElement.prototype.pause. Resume immediately.
        safeCallOriginalPlay(el);
        return;
      }
    }

    // Outside transition window (e.g. Lock Screen Pause tap, native controls Pause, AirPods removed):
    // respect the pause immediately and update state.
    if (!shouldGuard) {
      wasPlaying.set(el, false);
    }
    reportMediaState(el, true);
  }

  function handleElementEnded(el, event) {
    if (!isMediaElement(el) || markEventHandled(event)) return;
    wasPlaying.set(el, false);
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
    el.addEventListener('pause', (e) => handleElementPause(el, e), true);
    el.addEventListener('ended', (e) => handleElementEnded(el, e), true);
    el.addEventListener('webkitpresentationmodechanged', handlePiPPresentationMode, true);
  }

  function installDocumentCaptureListeners() {
    // O(1) document capture listeners catch all dynamically created <video>/<audio>
    // with zero MutationObserver CPU overhead on heavy SPAs like YouTube.
    document.addEventListener('play', (e) => handleElementPlay(e.target, e), true);
    document.addEventListener('playing', (e) => handleElementPlay(e.target, e), true);
    document.addEventListener('pause', (e) => handleElementPause(e.target, e), true);
    document.addEventListener('ended', (e) => handleElementEnded(e.target, e), true);
    document.addEventListener('webkitpresentationmodechanged', handlePiPPresentationMode, true);
  }

  // ---------------------------------------------------------------------------
  // 3. Lightweight playback telemetry to Swift (tab speaker badge only)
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
  // 4. Native-to-JS & Cross-frame control commands (PR #40830 + Foreground Guard)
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
    if (!config.enabled || !config.preventWebKitPause) return;
    lastNativeGuardTs = Date.now();
    for (const el of mediaElements) {
      if (wasPlaying.get(el) === true && userHitPause.get(el) !== true && el.paused && !el.ended) {
        resumeAttempts.set(el, 0);
        safeCallOriginalPlay(el);
      }
    }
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
      for (const el of mediaElements) {
        if (!el.paused && !el.ended) {
          wasPlaying.set(el, true);
          userHitPause.set(el, false);
          resumeAttempts.set(el, 0);
          attachMediaListeners(el);
        }
      }
      broadcastToChildFrames('prepareForBackground');
      return;
    }

    if (cmd === 'resumeAfterBackground') {
      resumeInterruptedMedia(mediaElements);
      broadcastToChildFrames('resumeAfterBackground');
      return;
    }

    if (cmd === 'resumeAfterForeground') {
      lastBecameVisibleTs = Date.now();
      resumeInterruptedMedia(mediaElements);
      broadcastToChildFrames('resumeAfterForeground');
      return;
    }

    if (cmd === 'userPause') {
      for (const el of mediaElements) {
        if (!el.paused) {
          userHitPause.set(el, true);
          wasPlaying.set(el, false);
          originalPause.call(el);
          reportMediaState(el, true);
        }
      }
      broadcastToChildFrames('userPause');
      return;
    }

    if (cmd === 'userPlay') {
      const target = findPrimaryMediaElement();
      if (target) {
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
          target.currentTime = Math.max(0, payload.seconds);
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

  installVisibilitySpoof();
  installDocumentCaptureListeners();
})();
