// MediaBackgroundingScript.js
// Injected via WKUserScript(injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page)
// Mirrors Brave iOS MediaBackgroundingScript + PR #40830 background resume guard,
// plus Lock Screen (Now Playing / Remote Commands) metadata & control bridge.
(() => {
  'use strict';

  if (window.__sinkBrowserMediaGuardInstalled) {
    return;
  }
  window.__sinkBrowserMediaGuardInstalled = true;

  const MESSAGE_PREFIX = '__SINK_BROWSER_MEDIA_CMD_V1__';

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

  const userHitPause = new WeakMap();
  const wasPlaying = new WeakMap();
  const resumeAttempts = new WeakMap();
  const attachedElements = new WeakSet();
  let lastReportedKey = '';
  let lastReportTs = 0;

  // ---------------------------------------------------------------------------
  // 1. Visibility API spoofing (Layer 1 — prevents YouTube JS from pausing)
  // ---------------------------------------------------------------------------
  function installVisibilitySpoof() {
    const defineProp = (proto, prop, getVisibleValue) => {
      try {
        const desc = Object.getOwnPropertyDescriptor(proto, prop);
        const origGet = desc && desc.get;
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

    defineProp(Document.prototype, 'visibilityState', () => 'visible');
    defineProp(Document.prototype, 'hidden', () => false);
    defineProp(Document.prototype, 'webkitVisibilityState', () => 'visible');
    defineProp(Document.prototype, 'webkitHidden', () => false);

    const blockEvents = ['visibilitychange', 'webkitvisibilitychange', 'pagehide', 'freeze'];
    for (const evtName of blockEvents) {
      document.addEventListener(
        evtName,
        (event) => {
          if (config.enabled && config.spoofVisibility) {
            event.stopImmediatePropagation();
          }
        },
        true
      );
      window.addEventListener(
        evtName,
        (event) => {
          if (config.enabled && config.spoofVisibility) {
            event.stopImmediatePropagation();
          }
        },
        true
      );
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
    // Explicit JS call to .pause() (e.g. user clicked site pause button or remote command)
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

  function attachMediaListeners(el) {
    if (!el || attachedElements.has(el)) return;
    attachedElements.add(el);

    el.addEventListener(
      'play',
      () => {
        userHitPause.set(el, false);
        wasPlaying.set(el, true);
        resumeAttempts.set(el, 0);
        reportMediaState(el, true);
      },
      true
    );

    el.addEventListener(
      'playing',
      () => {
        userHitPause.set(el, false);
        wasPlaying.set(el, true);
        resumeAttempts.set(el, 0);
        reportMediaState(el, true);
      },
      true
    );

    el.addEventListener(
      'pause',
      () => {
        const intentional = userHitPause.get(el) === true;
        const ended = el.ended === true;
        const shouldGuard =
          config.enabled &&
          config.preventWebKitPause &&
          !intentional &&
          !ended &&
          wasPlaying.get(el) === true;

        if (shouldGuard) {
          const attempts = resumeAttempts.get(el) || 0;
          if (attempts < 4) {
            resumeAttempts.set(el, attempts + 1);
            // WebKit C++ PlatformMediaSession::EnteringBackground paused <video>
            // without calling JS HTMLMediaElement.prototype.pause. Resume immediately.
            safeCallOriginalPlay(el);
            return;
          }
        }
        reportMediaState(el, true);
      },
      true
    );

    el.addEventListener(
      'ended',
      () => {
        wasPlaying.set(el, false);
        reportMediaState(el, true);
      },
      true
    );

    el.addEventListener(
      'timeupdate',
      () => {
        reportMediaState(el, false);
      },
      true
    );

    el.addEventListener(
      'loadedmetadata',
      () => {
        reportMediaState(el, true);
      },
      true
    );

    // Layer 3 — PiP protection (prevents YouTube from dismissing Picture-in-Picture)
    el.addEventListener(
      'webkitpresentationmodechanged',
      (event) => {
        if (config.enabled && config.protectPiP) {
          event.stopImmediatePropagation();
        }
      },
      true
    );
  }

  function scanMediaElements(root) {
    if (!root || !root.querySelectorAll) return;
    const nodes = root.querySelectorAll('video, audio');
    for (let i = 0; i < nodes.length; i++) {
      attachMediaListeners(nodes[i]);
    }
  }

  function installDOMObserver() {
    const startObserver = () => {
      scanMediaElements(document);
      if (!document.documentElement) return;
      const observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
          for (const node of m.addedNodes) {
            if (!node || node.nodeType !== 1) continue;
            if (node.tagName === 'VIDEO' || node.tagName === 'AUDIO') {
              attachMediaListeners(node);
            } else if (node.querySelectorAll) {
              scanMediaElements(node);
            }
          }
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    };

    if (document.documentElement) {
      startObserver();
    } else {
      document.addEventListener('DOMContentLoaded', startObserver, { once: true });
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Metadata capture & Swift NowPlayingBridge reporting
  // ---------------------------------------------------------------------------
  let capturedMediaSessionMeta = null;

  function hookMediaSessionMetadata() {
    try {
      if (!navigator.mediaSession) return;
      const proto = Object.getPrototypeOf(navigator.mediaSession);
      const desc = Object.getOwnPropertyDescriptor(proto, 'metadata');
      if (!desc || !desc.set) return;
      Object.defineProperty(navigator.mediaSession, 'metadata', {
        configurable: true,
        get() {
          return desc.get ? desc.get.call(navigator.mediaSession) : capturedMediaSessionMeta;
        },
        set(val) {
          capturedMediaSessionMeta = val
            ? {
                title: val.title || '',
                artist: val.artist || '',
                album: val.album || '',
                artworkUrl:
                  Array.isArray(val.artwork) && val.artwork.length > 0
                    ? val.artwork[val.artwork.length - 1].src || ''
                    : '',
              }
            : null;
          desc.set.call(navigator.mediaSession, val);
          const active = findPrimaryMediaElement();
          if (active) reportMediaState(active, true);
        },
      });
    } catch (_) {}
  }

  function extractPageArtwork() {
    const og = document.querySelector('meta[property="og:image"], meta[name="twitter:image"]');
    return og ? og.getAttribute('content') || '' : '';
  }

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

    const now = Date.now();
    if (!force && now - lastReportTs < 850) return;

    const isPlaying = !el.paused && !el.ended;
    const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
    const currentTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    const title =
      (capturedMediaSessionMeta && capturedMediaSessionMeta.title) ||
      document.title ||
      window.location.hostname ||
      'Синк Браузер';
    const artist =
      (capturedMediaSessionMeta && capturedMediaSessionMeta.artist) ||
      window.location.hostname ||
      '';
    const artworkUrl =
      (capturedMediaSessionMeta && capturedMediaSessionMeta.artworkUrl) ||
      extractPageArtwork();

    const key = `${isPlaying}|${Math.floor(currentTime)}|${Math.floor(duration)}|${title}|${artist}`;
    if (!force && key === lastReportedKey) return;
    lastReportedKey = key;
    lastReportTs = now;

    try {
      handler.postMessage({
        type: 'mediaState',
        isMainFrame: window === window.top,
        url: window.location.href,
        title,
        artist,
        artworkUrl,
        isPlaying,
        currentTime,
        duration,
        playbackRate: el.playbackRate || 1.0,
        mediaType: el.tagName.toLowerCase(),
      });
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // 4. Native-to-JS & Cross-frame control commands (Remote Commands + PR #40830)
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

  function handleCommand(cmd, payload) {
    const mediaElements = Array.from(document.querySelectorAll('video, audio'));

    if (cmd === 'configure' && payload && typeof payload === 'object') {
      Object.assign(config, payload);
      broadcastToChildFrames('configure', payload);
      return;
    }

    if (cmd === 'resumeAfterBackground') {
      if (config.enabled && config.preventWebKitPause) {
        for (const el of mediaElements) {
          if (wasPlaying.get(el) === true && userHitPause.get(el) !== true && el.paused && !el.ended) {
            resumeAttempts.set(el, 0);
            safeCallOriginalPlay(el);
          }
        }
      }
      broadcastToChildFrames('resumeAfterBackground');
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
    resumeAfterBackground: () => handleCommand('resumeAfterBackground'),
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
  hookMediaSessionMetadata();
  installDOMObserver();
})();
