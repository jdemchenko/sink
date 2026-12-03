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
  const BACKGROUND_GUARD_WINDOW_MS = 2800;
  const FOREGROUND_GUARD_WINDOW_MS = 1800;
  const TRACK_SWITCH_GUARD_WINDOW_MS = 4500;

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

  const userHitPause = new WeakMap();
  const wasPlaying = new WeakMap();
  const resumeAttempts = new WeakMap();
  const attachedElements = new WeakSet();
  const handledEvents = new WeakSet();
  let lastReportedPlaying = null;

  function isInTrackSwitchWindow() {
    return Date.now() - lastTrackSwitchTs <= TRACK_SWITCH_GUARD_WINDOW_MS;
  }

  function isInTransitionGuardWindow() {
    const now = Date.now();
    if (now - lastBecameHiddenTs <= BACKGROUND_GUARD_WINDOW_MS) return true;
    if (now - lastBecameVisibleTs <= FOREGROUND_GUARD_WINDOW_MS) return true;
    if (now - lastNativeGuardTs <= BACKGROUND_GUARD_WINDOW_MS) return true;
    if (now - lastTrackSwitchTs <= TRACK_SWITCH_GUARD_WINDOW_MS) return true;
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

  const siteActionHandlers = {
    previoustrack: null,
    nexttrack: null,
    seekto: null,
  };
  let preferredMediaMetadata = null;
  let lastPositionStateSyncTs = 0;

  function safeSetNativeActionHandler(action, handler) {
    if (!origSetActionHandler || !navigator.mediaSession) return;
    try {
      origSetActionHandler.call(navigator.mediaSession, action, handler);
    } catch (_) {}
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
    armTrackSwitchPlayback();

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

    tryTriggerTrackSwitchInCurrentDocument(direction);
    broadcastToChildFrames('armTrackSwitchPlayback');
  }

  function syncMediaSessionPositionState(el, explicitPosition) {
    if (!navigator.mediaSession || typeof navigator.mediaSession.setPositionState !== 'function') return;
    if (!el || !isMediaElement(el)) return;
    const duration = Number(el.duration);
    if (!Number.isFinite(duration) || duration <= 0) return;
    const rawPos =
      typeof explicitPosition === 'number' && Number.isFinite(explicitPosition)
        ? explicitPosition
        : Number(el.currentTime) || 0;
    const position = Math.max(0, Math.min(duration, rawPos));
    const isPlaying = !el.paused && !el.ended;
    const playbackRate = isPlaying ? (Number.isFinite(el.playbackRate) && el.playbackRate > 0 ? el.playbackRate : 1.0) : 0.0;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate,
        position,
      });
      lastPositionStateSyncTs = Date.now();
    } catch (_) {}
  }

  function handleMediaSessionSeekTo(details) {
    const rawSeek = details && typeof details.seekTime === 'number' ? details.seekTime : NaN;
    if (!Number.isFinite(rawSeek) || rawSeek < 0) return;

    const media = findPrimaryMediaElement();
    const mediaDuration = media && Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0;
    const metaDuration =
      preferredMediaMetadata &&
      typeof preferredMediaMetadata.duration === 'number' &&
      Number.isFinite(preferredMediaMetadata.duration) &&
      preferredMediaMetadata.duration > 0
        ? preferredMediaMetadata.duration
        : 0;
    const knownDuration = mediaDuration || metaDuration;
    const targetSec = knownDuration > 0 ? Math.max(0, Math.min(knownDuration, rawSeek)) : Math.max(0, rawSeek);

    // 1. Inside an embedded iframe (e.g. YouTube IFrame inside Sink): seek local <video>
    // immediately AND notify window.top so Sink React state & SwiftUI slider stay in sync.
    if (window !== window.top) {
      if (media) {
        try {
          if (details && details.fastSeek && typeof media.fastSeek === 'function') {
            media.fastSeek(targetSec);
          } else {
            media.currentTime = targetSec;
          }
          syncMediaSessionPositionState(media, targetSec);
          reportMediaState(media, true);
        } catch (_) {}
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
      if (preferredMediaMetadata) {
        applyMediaMetadata(Object.assign({}, preferredMediaMetadata, { position: targetSec }));
      }
      return;
    }

    // 3. Regular web tab: invoke site's own seekto handler if registered, and ensure <video>/<audio> seeks.
    const beforeTime = media && Number.isFinite(media.currentTime) ? media.currentTime : NaN;
    if (typeof siteActionHandlers.seekto === 'function') {
      try {
        siteActionHandlers.seekto(Object.assign({}, details, { seekTime: targetSec }));
      } catch (_) {}
    }
    if (media) {
      const afterTime = Number.isFinite(media.currentTime) ? media.currentTime : NaN;
      if (Number.isNaN(afterTime) || Math.abs(afterTime - targetSec) > 0.5 || afterTime === beforeTime) {
        try {
          if (details && details.fastSeek && typeof media.fastSeek === 'function') {
            media.fastSeek(targetSec);
          } else {
            media.currentTime = targetSec;
          }
        } catch (_) {}
      }
      syncMediaSessionPositionState(media, targetSec);
      reportMediaState(media, true);
    }
  }

  function handleMediaSessionPrev() {
    handleRemoteTrackSwitch('prev');
  }

  function handleMediaSessionNext() {
    handleRemoteTrackSwitch('next');
  }

  function enforceTrackSwitchMediaSession() {
    if (!origSetActionHandler || !navigator.mediaSession) return;
    // Critical iOS WebKit rule:
    // - Clear seekbackward/seekforward to null AND register previoustrack/nexttrack so Lock Screen
    //   side buttons ALWAYS switch tracks (never ±10s skip).
    // - Register seekto so the Lock Screen / Control Center timeline scrubber stays interactive.
    safeSetNativeActionHandler('seekbackward', null);
    safeSetNativeActionHandler('seekforward', null);
    safeSetNativeActionHandler('previoustrack', handleMediaSessionPrev);
    safeSetNativeActionHandler('nexttrack', handleMediaSessionNext);
    safeSetNativeActionHandler('seekto', handleMediaSessionSeekTo);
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
        return origSetActionHandler.call(this, action, handler);
      };
    } catch (_) {}

    enforceTrackSwitchMediaSession();
  }

  function applyMediaMetadata(meta) {
    if (!meta || !navigator.mediaSession || typeof MediaMetadata === 'undefined') return;
    preferredMediaMetadata = meta;
    try {
      const artwork = meta.artworkUrl
        ? [{ src: meta.artworkUrl, sizes: '512x512', type: 'image/jpeg' }]
        : [];
      navigator.mediaSession.metadata = new MediaMetadata({
        title: meta.title || 'Синк',
        artist: meta.artist || '',
        album: meta.album || 'Синк',
        artwork,
      });
      if (typeof meta.isPlaying === 'boolean') {
        navigator.mediaSession.playbackState = meta.isPlaying ? 'playing' : 'paused';
      }
      if (
        typeof navigator.mediaSession.setPositionState === 'function' &&
        typeof meta.duration === 'number' &&
        Number.isFinite(meta.duration) &&
        meta.duration > 0
      ) {
        const pos = Math.max(0, Math.min(meta.duration, Number(meta.position) || 0));
        navigator.mediaSession.setPositionState({
          duration: meta.duration,
          playbackRate: meta.isPlaying === false ? 0.0 : 1.0,
          position: pos,
        });
        lastPositionStateSyncTs = Date.now();
      }
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // 3. HTMLMediaElement play/pause prototype guard (Layer 2 — WebKit C++ pause)
  // ---------------------------------------------------------------------------
  const originalPlay = HTMLMediaElement.prototype.play;
  const originalPause = HTMLMediaElement.prototype.pause;

  HTMLMediaElement.prototype.play = function sinkWrappedPlay() {
    userHitPause.set(this, false);
    wasPlaying.set(this, true);
    resumeAttempts.set(this, 0);
    attachMediaListeners(this);
    enforceTrackSwitchMediaSession();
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
    enforceTrackSwitchMediaSession();
    if (preferredMediaMetadata) {
      applyMediaMetadata(Object.assign({}, preferredMediaMetadata, { isPlaying: true }));
    }
    syncMediaSessionPositionState(el);
    try {
      if (navigator.mediaSession) navigator.mediaSession.playbackState = 'playing';
    } catch (_) {}
    reportMediaState(el, true);
  }

  function handleElementLoadedMedia(el, event) {
    if (!isMediaElement(el) || markEventHandled(event)) return;
    attachMediaListeners(el);
    enforceTrackSwitchMediaSession();
    if (preferredMediaMetadata) {
      applyMediaMetadata(preferredMediaMetadata);
    }
    syncMediaSessionPositionState(el);
    // If a track switch was just requested (from UI or Lock Screen), YouTube's loadVideoById
    // calls .pause() while tearing down the previous video before firing loadedmetadata/canplay
    // for the new track. Clear that stale pause flag and kick playback immediately (an explicit
    // userPause command clears lastTrackSwitchTs = 0 so it is never overridden).
    if (
      config.enabled &&
      config.preventWebKitPause &&
      isInTrackSwitchWindow() &&
      el.paused &&
      !el.ended
    ) {
      userHitPause.set(el, false);
      wasPlaying.set(el, true);
      resumeAttempts.set(el, 0);
      safeCallOriginalPlay(el);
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
        // WebKit C++ PlatformMediaSession paused <video> during lock/unlock/track-switch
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
    syncMediaSessionPositionState(el);
    try {
      if (navigator.mediaSession) navigator.mediaSession.playbackState = 'paused';
    } catch (_) {}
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
    el.addEventListener('loadedmetadata', (e) => handleElementLoadedMedia(el, e), true);
    el.addEventListener('canplay', (e) => handleElementLoadedMedia(el, e), true);
    el.addEventListener('pause', (e) => handleElementPause(el, e), true);
    el.addEventListener('ended', (e) => handleElementEnded(el, e), true);
    el.addEventListener('seeked', (e) => handleElementPositionEvent(el, e, false), true);
    el.addEventListener('durationchange', (e) => handleElementPositionEvent(el, e, false), true);
    el.addEventListener('ratechange', (e) => handleElementPositionEvent(el, e, false), true);
    el.addEventListener('timeupdate', (e) => handleElementPositionEvent(el, e, true), true);
    el.addEventListener('webkitpresentationmodechanged', handlePiPPresentationMode, true);
  }

  function installDocumentCaptureListeners() {
    // O(1) document capture listeners catch all dynamically created <video>/<audio>
    // with zero MutationObserver CPU overhead on heavy SPAs like YouTube.
    document.addEventListener('play', (e) => handleElementPlay(e.target, e), true);
    document.addEventListener('playing', (e) => handleElementPlay(e.target, e), true);
    document.addEventListener('loadedmetadata', (e) => handleElementLoadedMedia(e.target, e), true);
    document.addEventListener('canplay', (e) => handleElementLoadedMedia(e.target, e), true);
    document.addEventListener('pause', (e) => handleElementPause(e.target, e), true);
    document.addEventListener('ended', (e) => handleElementEnded(e.target, e), true);
    document.addEventListener('seeked', (e) => handleElementPositionEvent(e.target, e, false), true);
    document.addEventListener('durationchange', (e) => handleElementPositionEvent(e.target, e, false), true);
    document.addEventListener('ratechange', (e) => handleElementPositionEvent(e.target, e, false), true);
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
      enforceTrackSwitchMediaSession();
      broadcastToChildFrames('prepareForBackground');
      return;
    }

    if (cmd === 'resumeAfterBackground') {
      resumeInterruptedMedia(mediaElements);
      enforceTrackSwitchMediaSession();
      broadcastToChildFrames('resumeAfterBackground');
      return;
    }

    if (cmd === 'resumeAfterForeground') {
      lastBecameVisibleTs = Date.now();
      resumeInterruptedMedia(mediaElements);
      enforceTrackSwitchMediaSession();
      broadcastToChildFrames('resumeAfterForeground');
      return;
    }

    if (cmd === 'armTrackSwitchPlayback') {
      armTrackSwitchPlayback();
      enforceTrackSwitchMediaSession();
      broadcastToChildFrames('armTrackSwitchPlayback');
      return;
    }

    if (cmd === 'kickIframePlay') {
      armTrackSwitchPlayback();
      enforceTrackSwitchMediaSession();
      if (window !== window.top && isYouTubeHost()) {
        const target = findPrimaryMediaElement();
        if (target && target.paused && !target.ended && target.readyState >= 1) {
          userHitPause.set(target, false);
          wasPlaying.set(target, true);
          resumeAttempts.set(target, 0);
          safeCallOriginalPlay(target);
        } else if (!target || target.paused) {
          // On iOS Mobile Safari UA, YouTube embed can sit in CUED/UNSTARTED waiting for
          // a click on the large play overlay before assigning <video>.src.
          clickFirstVisibleButton([
            '.ytp-large-play-button',
            'button.ytp-large-play-button',
            '.ytp-cued-thumbnail-overlay-image',
            '.ytp-play-button[data-title-no-tooltip*="Play" i]',
            '.ytp-play-button[aria-label*="Play" i]',
            '.ytp-play-button[aria-label*="Воспроизвести" i]',
          ]);
        }
      }
      broadcastToChildFrames('kickIframePlay');
      return;
    }

    if (cmd === 'remoteTrackSwitch' && payload && (payload.direction === 'next' || payload.direction === 'prev')) {
      armTrackSwitchPlayback();
      tryTriggerTrackSwitchInCurrentDocument(payload.direction);
      broadcastToChildFrames('armTrackSwitchPlayback');
      return;
    }

    if (cmd === 'remoteSeekTo' && payload && typeof payload.seconds === 'number' && Number.isFinite(payload.seconds)) {
      const targetSec = Math.max(0, payload.seconds);
      if (window.__sinkExtension && typeof window.__sinkExtension.seekTo === 'function') {
        window.__sinkExtension.seekTo(targetSec);
      }
      if (preferredMediaMetadata) {
        applyMediaMetadata(Object.assign({}, preferredMediaMetadata, { position: targetSec }));
      }
      return;
    }

    if (cmd === 'updateMediaMetadata' && payload && typeof payload === 'object') {
      applyMediaMetadata(payload);
      enforceTrackSwitchMediaSession();
      broadcastToChildFrames('updateMediaMetadata', payload);
      return;
    }

    if (cmd === 'userPause') {
      lastTrackSwitchTs = 0;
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
    armTrackSwitchPlayback: () => handleCommand('armTrackSwitchPlayback'),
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

  installVisibilitySpoof();
  installMediaSessionTrackControls();
  installDocumentCaptureListeners();
})();
