// SinkBridgeScript.js
// Injected into the embedded Sink web app (local loopback server or custom host) so native
// browser chrome, mini-player, extension panels, and WebKit Lock Screen metadata stay in two-way sync.
(() => {
  'use strict';

  if (window.__sinkExtensionBridgeInstalled) return;
  window.__sinkExtensionBridgeInstalled = true;

  const LIBRARY_KEY = 'sink.library.v1';
  const PLAYER_KEY = 'sink.player.v1';
  let lastPlayerJson = '';
  let lastLibraryRef = null;
  let lastLibraryJson = '';
  let lastAppReady = null;
  let lastMetadataKey = '';
  let latestAppState = null;
  let pendingActions = [];
  let emitTimer = null;

  function postToNative(payload) {
    const handler =
      window.webkit &&
      window.webkit.messageHandlers &&
      window.webkit.messageHandlers.sinkExtensionBridge;
    if (!handler) return;
    try {
      handler.postMessage(payload);
    } catch (_) {}
  }

  function safeParseStorage(key) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function effectiveArtworkUrl(track) {
    if (!track) return '';
    if (track.artworkUrl && typeof track.artworkUrl === 'string' && track.artworkUrl.trim()) {
      return track.artworkUrl.trim();
    }
    if (track.youtubeId && typeof track.youtubeId === 'string' && track.youtubeId.trim()) {
      return `https://i.ytimg.com/vi/${track.youtubeId.trim()}/hqdefault.jpg`;
    }
    return '';
  }

  function inferDomPlayingState() {
    const playBtn = document.querySelector('.btn--play');
    if (!playBtn) return null;
    const label = (playBtn.getAttribute('aria-label') || '').toLowerCase();
    if (label.includes('пауза') || label.includes('pause')) return true;
    if (label.includes('играть') || label.includes('play')) return false;
    return null;
  }

  function readDomScrubberState() {
    const input = document.querySelector('.player-chrome__scrub-input');
    if (!input) return null;
    const val = Number(input.value);
    const max = Number(input.max);
    return {
      positionSec: Number.isFinite(val) ? val : 0,
      durationSec: Number.isFinite(max) && max > 1 ? max : 0,
    };
  }

  function readLiveAppState() {
    if (window.__sinkApp && typeof window.__sinkApp.getState === 'function') {
      try {
        const s = window.__sinkApp.getState();
        if (s && s.library && s.player) {
          latestAppState = s;
          return s;
        }
      } catch (_) {}
    }
    return latestAppState;
  }

  function readSnapshot() {
    const appState = readLiveAppState();
    if (appState && appState.library && appState.player) {
      const p = appState.player;
      return {
        type: 'sinkState',
        appReady: Boolean(window.__sinkApp),
        url: window.location.href,
        library: appState.library,
        player: {
          currentTrackId: p.currentTrackId || null,
          queue: Array.isArray(p.queue) ? p.queue : [],
          orderedQueue: Array.isArray(p.orderedQueue) ? p.orderedQueue : [],
          isPlaying: Boolean(p.isPlaying),
          positionSec: Number.isFinite(Number(p.positionSec)) ? Number(p.positionSec) : 0,
          shuffle: Boolean(p.shuffle),
          repeat: Boolean(p.repeat),
          videoOpen: Boolean(p.videoOpen),
          embedError: p.embedError || null,
        },
      };
    }

    // Fallback when talking to an external server without window.__sinkApp
    const library = safeParseStorage(LIBRARY_KEY) || { playlists: [], tracks: {} };
    const storedPlayer = safeParseStorage(PLAYER_KEY) || {};
    const domPlaying = inferDomPlayingState();
    const domScrub = readDomScrubberState();

    const shuffleBtn = document.querySelector('[aria-label*="перемешивание"]');
    const repeatBtn = document.querySelector('[aria-label="Повтор"]');
    const videoBtn = document.querySelector('[aria-label*="видео"]');

    const player = {
      currentTrackId: storedPlayer.currentTrackId || null,
      queue: Array.isArray(storedPlayer.queue) ? storedPlayer.queue : [],
      orderedQueue: Array.isArray(storedPlayer.orderedQueue) ? storedPlayer.orderedQueue : [],
      isPlaying: domPlaying !== null ? domPlaying : Boolean(storedPlayer.isPlaying),
      positionSec: domScrub ? domScrub.positionSec : Number(storedPlayer.positionSec || 0),
      shuffle: shuffleBtn ? shuffleBtn.getAttribute('aria-pressed') === 'true' : Boolean(storedPlayer.shuffle),
      repeat: repeatBtn ? repeatBtn.getAttribute('aria-pressed') === 'true' : Boolean(storedPlayer.repeat),
      videoOpen: videoBtn ? videoBtn.classList.contains('is-active') : false,
      embedError: null,
    };

    return {
      type: 'sinkState',
      appReady: false,
      url: window.location.href,
      library,
      player,
    };
  }

  function pushLockScreenMetadata(snap, forcePosition = false) {
    if (!window.__sinkBrowserMediaGuard || !window.__sinkBrowserMediaGuard.updateMediaMetadata) return;
    const trackId = snap.player && snap.player.currentTrackId;
    const track = trackId && snap.library && snap.library.tracks ? snap.library.tracks[trackId] : null;
    if (!track) return;

    const duration = Number(track.durationSec) || 0;
    const position = Number(snap.player.positionSec) || 0;
    const isPlaying = Boolean(snap.player.isPlaying);
    const meta = {
      title: track.title || 'Синк',
      artist: track.artist || '',
      album: 'Синк',
      artworkUrl: effectiveArtworkUrl(track),
      duration,
      position,
      isPlaying,
      forcePosition: Boolean(forcePosition),
    };

    // Push only when track metadata, duration, or play state changes (or on explicit seek),
    // letting the actual <video> element update MediaSession position state smoothly without churn.
    const key = `${trackId}|${meta.title}|${meta.artist}|${meta.artworkUrl}|${duration}|${isPlaying}`;
    if (!forcePosition && key === lastMetadataKey) return;
    lastMetadataKey = key;
    window.__sinkBrowserMediaGuard.updateMediaMetadata(meta);
  }

  function emitSnapshot(force) {
    const snap = readSnapshot();
    pushLockScreenMetadata(snap);

    const playerJson = JSON.stringify(snap.player);
    let libraryChanged = Boolean(force) || lastAppReady !== snap.appReady;
    if (!libraryChanged) {
      if (snap.appReady) {
        // React replaces `appState.library` immutably on any library edit — O(1) reference check
        // avoids serializing 1000+ tracks across WKWebView IPC on every 500ms position tick.
        libraryChanged = snap.library !== lastLibraryRef;
      } else {
        const libJson = JSON.stringify(snap.library);
        libraryChanged = libJson !== lastLibraryJson;
        if (libraryChanged) lastLibraryJson = libJson;
      }
    }

    const playerChanged = playerJson !== lastPlayerJson;
    if (!force && !libraryChanged && !playerChanged) return;

    lastPlayerJson = playerJson;
    lastAppReady = snap.appReady;
    if (libraryChanged) {
      lastLibraryRef = snap.library;
      if (!snap.appReady) {
        lastLibraryJson = JSON.stringify(snap.library);
      }
      postToNative(snap);
    } else {
      postToNative({
        type: snap.type,
        appReady: snap.appReady,
        url: snap.url,
        player: snap.player,
      });
    }
  }

  function scheduleEmit(delayMs) {
    if (emitTimer) window.clearTimeout(emitTimer);
    emitTimer = window.setTimeout(() => {
      emitTimer = null;
      emitSnapshot(false);
    }, delayMs);
  }

  // Ensure the Sink SPA is always on an /app/* route so AppShell + YoutubePlayer are mounted,
  // and mark the document so `.yt-dock` stays compositor-active (opacity: 1) inside iOS WKWebView.
  function markEmbeddedDocument() {
    try {
      if (document.documentElement) {
        document.documentElement.classList.add('sink-ios-embedded');
      }
    } catch (_) {}
  }

  function ensureAppShellRoute() {
    markEmbeddedDocument();
    const path = window.location.pathname || '/';
    if (path === '/' || path === '/index.html') {
      try {
        window.history.replaceState({}, '', '/app/library');
        window.dispatchEvent(new PopStateEvent('popstate'));
      } catch (_) {}
    }
  }

  function armMediaGuardForTrackSwitch() {
    if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.armTrackSwitchPlayback) {
      window.__sinkBrowserMediaGuard.armTrackSwitchPlayback();
    }
  }

  function kickEmbeddedIframePlay() {
    if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.kickIframePlay) {
      window.__sinkBrowserMediaGuard.kickIframePlay();
    }
  }

  function runOrQueue(fn) {
    if (window.__sinkApp) {
      try {
        const res = fn(window.__sinkApp);
        scheduleEmit(40);
        return res !== false;
      } catch (_) {
        return false;
      }
    }
    pendingActions.push(fn);
    if (pendingActions.length > 24) {
      pendingActions = pendingActions.slice(-24);
    }
    ensureAppShellRoute();
    return true;
  }

  function flushPendingActions() {
    if (!window.__sinkApp || !pendingActions.length) return false;
    const queued = pendingActions.slice();
    pendingActions = [];
    for (let i = 0; i < queued.length; i++) {
      try {
        queued[i](window.__sinkApp);
      } catch (_) {}
    }
    window.setTimeout(() => emitSnapshot(true), 60);
    return true;
  }

  // Intercept localStorage.setItem to push library/player updates instantly
  const origSetItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function sinkWrappedSetItem(key, value) {
    const res = origSetItem.apply(this, arguments);
    if (key === LIBRARY_KEY || key === PLAYER_KEY) {
      scheduleEmit(30);
    }
    return res;
  };

  function clickSelector(selector) {
    const el = document.querySelector(selector);
    if (!el || el.disabled) return false;
    el.click();
    window.setTimeout(() => emitSnapshot(true), 80);
    return true;
  }

  function setInputValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    if (setter) setter.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  window.__sinkExtension = {
    onAppReady: () => {
      ensureAppShellRoute();
      postToNative({ type: 'sinkAppReady', url: window.location.href });
      const hadQueued = flushPendingActions();
      if (!hadQueued) {
        emitSnapshot(true);
      }
    },

    onAppStateChanged: (state) => {
      if (state && state.library && state.player) {
        latestAppState = state;
      }
      scheduleEmit(30);
    },

    syncNow: () => emitSnapshot(true),

    setYouTubeAccountSignedIn: (signedIn) => {
      window.__sinkYouTubeAccountSignedIn = Boolean(signedIn);
      return true;
    },

    requestYouTubeAccountPlayback: (trackId, videoId, ageRestricted) => {
      if (!trackId || !videoId) return false;
      const isSignedIn = Boolean(window.__sinkYouTubeAccountSignedIn);
      postToNative({
        type: 'requestYouTubeAccountPlayback',
        trackId: String(trackId),
        videoId: String(videoId),
        ageRestricted: Boolean(ageRestricted),
      });
      return isSignedIn;
    },

    playTrackById: (trackId, queueIds, trackFallback) => {
      if (!trackId) return false;
      ensureAppShellRoute();
      armMediaGuardForTrackSwitch();
      return runOrQueue((app) => {
        const ok = app.playTrackById(
          trackId,
          Array.isArray(queueIds) ? queueIds : undefined,
          trackFallback && typeof trackFallback === 'object' ? trackFallback : undefined
        );
        if (ok) {
          window.setTimeout(kickEmbeddedIframePlay, 220);
        }
        return ok;
      });
    },

    playShuffledQueue: (trackId, shuffledIds, orderedIds, trackFallback) => {
      if (!trackId) return false;
      ensureAppShellRoute();
      armMediaGuardForTrackSwitch();
      return runOrQueue((app) => {
        const ok = app.playShuffledQueue
          ? app.playShuffledQueue(
              trackId,
              Array.isArray(shuffledIds) ? shuffledIds : undefined,
              Array.isArray(orderedIds) ? orderedIds : undefined,
              trackFallback && typeof trackFallback === 'object' ? trackFallback : undefined
            )
          : app.playTrackById(
              trackId,
              Array.isArray(shuffledIds) ? shuffledIds : undefined,
              trackFallback && typeof trackFallback === 'object' ? trackFallback : undefined
            );
        if (ok) {
          window.setTimeout(kickEmbeddedIframePlay, 220);
        }
        return ok;
      });
    },

    shufflePlaylist: (playlistId, play = true) => {
      if (!playlistId) return false;
      ensureAppShellRoute();
      if (play) armMediaGuardForTrackSwitch();
      return runOrQueue((app) => {
        const ok = app.shufflePlaylist(playlistId, play);
        if (ok && play) {
          window.setTimeout(kickEmbeddedIframePlay, 220);
        }
        return ok;
      });
    },

    togglePlay: () => {
      ensureAppShellRoute();
      if (window.__sinkApp) {
        const live = readLiveAppState();
        const wasPlaying = Boolean(live && live.player && live.player.isPlaying);
        if (wasPlaying) {
          if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.markUserPause) {
            window.__sinkBrowserMediaGuard.markUserPause();
          }
        } else {
          armMediaGuardForTrackSwitch();
        }
        const ok = window.__sinkApp.togglePlay();
        if (ok && !wasPlaying) {
          window.setTimeout(kickEmbeddedIframePlay, 220);
        }
        scheduleEmit(40);
        return ok;
      }
      if (document.querySelector('.btn--play')) {
        if (inferDomPlayingState() === true && window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.markUserPause) {
          window.__sinkBrowserMediaGuard.markUserPause();
        }
        const ok = clickSelector('.btn--play');
        if (!ok && window.__sinkBrowserMediaGuard) {
          window.__sinkBrowserMediaGuard.userTogglePlay();
        }
        return ok;
      }
      // Cold-start: SPA hasn't mounted window.__sinkApp yet — queue instead of dropping tap.
      return runOrQueue((app) => app.togglePlay());
    },

    play: () => {
      ensureAppShellRoute();
      armMediaGuardForTrackSwitch();
      if (window.__sinkApp) {
        const ok = window.__sinkApp.play();
        if (ok) {
          window.setTimeout(kickEmbeddedIframePlay, 220);
        }
        scheduleEmit(40);
        return ok;
      }
      if (document.querySelector('.btn--play')) {
        const playing = inferDomPlayingState();
        if (playing === false) {
          const clicked = clickSelector('.btn--play');
          if (clicked) {
            window.setTimeout(kickEmbeddedIframePlay, 220);
            return true;
          }
        }
        if (window.__sinkBrowserMediaGuard) {
          window.__sinkBrowserMediaGuard.userPlay();
        }
        return true;
      }
      return runOrQueue((app) => {
        const ok = app.play();
        if (ok) window.setTimeout(kickEmbeddedIframePlay, 220);
        return ok;
      });
    },

    pause: () => {
      if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.markUserPause) {
        window.__sinkBrowserMediaGuard.markUserPause();
      }
      if (window.__sinkApp) {
        const ok = window.__sinkApp.pause();
        scheduleEmit(40);
        return ok;
      }
      if (document.querySelector('.btn--play')) {
        const playing = inferDomPlayingState();
        if (playing === true) {
          const clicked = clickSelector('.btn--play');
          if (clicked) return true;
        }
        if (window.__sinkBrowserMediaGuard) {
          window.__sinkBrowserMediaGuard.userPause();
        }
        return true;
      }
      return runOrQueue((app) => app.pause());
    },

    nextTrack: (expectedTrackId) => {
      ensureAppShellRoute();
      armMediaGuardForTrackSwitch();
      const scheduleKicks = () => {
        window.setTimeout(kickEmbeddedIframePlay, 240);
        window.setTimeout(kickEmbeddedIframePlay, 800);
        window.setTimeout(kickEmbeddedIframePlay, 1600);
      };
      const runWithApp = (app) => {
        const ok = app.nextTrack();
        // If native Swift resolved a specific target track (e.g. right after cold start or 18+
        // account playback where SPA state lagged behind), snap SPA to the exact expected track.
        if (expectedTrackId && typeof app.getState === 'function') {
          window.setTimeout(() => {
            try {
              const st = app.getState();
              if (st && st.player && st.player.currentTrackId !== expectedTrackId) {
                app.playTrackById(expectedTrackId);
              }
            } catch (_) {}
          }, 30);
        }
        if (ok) scheduleKicks();
        return ok;
      };
      if (window.__sinkApp) {
        const ok = runWithApp(window.__sinkApp);
        scheduleEmit(40);
        return ok;
      }
      if (document.querySelector('[aria-label="Следующий"]')) {
        const ok = clickSelector('[aria-label="Следующий"]');
        if (ok) scheduleKicks();
        return ok;
      }
      return runOrQueue(runWithApp);
    },

    prevTrack: (expectedTrackId) => {
      ensureAppShellRoute();
      armMediaGuardForTrackSwitch();
      const scheduleKicks = () => {
        window.setTimeout(kickEmbeddedIframePlay, 240);
        window.setTimeout(kickEmbeddedIframePlay, 800);
        window.setTimeout(kickEmbeddedIframePlay, 1600);
      };
      const runWithApp = (app) => {
        const ok = app.prevTrack();
        if (expectedTrackId && typeof app.getState === 'function') {
          window.setTimeout(() => {
            try {
              const st = app.getState();
              if (st && st.player && st.player.currentTrackId !== expectedTrackId) {
                app.playTrackById(expectedTrackId);
              }
            } catch (_) {}
          }, 30);
        }
        if (ok) scheduleKicks();
        return ok;
      };
      if (window.__sinkApp) {
        const ok = runWithApp(window.__sinkApp);
        scheduleEmit(40);
        return ok;
      }
      if (document.querySelector('[aria-label="Предыдущий"]')) {
        const ok = clickSelector('[aria-label="Предыдущий"]');
        if (ok) scheduleKicks();
        return ok;
      }
      return runOrQueue(runWithApp);
    },

    toggleShuffle: () => {
      if (window.__sinkApp) {
        const ok = window.__sinkApp.toggleShuffle();
        scheduleEmit(40);
        return ok;
      }
      return clickSelector('[aria-label*="перемешивание"]');
    },

    toggleRepeat: () => {
      if (window.__sinkApp) {
        const ok = window.__sinkApp.toggleRepeat();
        scheduleEmit(40);
        return ok;
      }
      return clickSelector('[aria-label="Повтор"]');
    },

    toggleVideoDock: () => {
      if (window.__sinkApp) {
        const ok = window.__sinkApp.toggleVideo();
        scheduleEmit(40);
        return ok;
      }
      return clickSelector('[aria-label*="видео"]');
    },

    clearEmbedError: () => {
      if (window.__sinkApp) {
        const ok = window.__sinkApp.clearEmbedError();
        scheduleEmit(40);
        return ok;
      }
      return false;
    },

    seekTo: (seconds) => {
      const val = Math.max(0, Number(seconds) || 0);
      lastMetadataKey = '';
      if (window.__sinkApp) {
        const ok = window.__sinkApp.seekTo(val);
        pushLockScreenMetadata(readSnapshot(), true);
        scheduleEmit(25);
        return ok;
      }
      const input = document.querySelector('.player-chrome__scrub-input');
      if (!input || input.disabled) return false;
      input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      setInputValue(input, String(val));
      input.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      window.setTimeout(() => emitSnapshot(true), 80);
      return true;
    },

    loadDemoLibrary: () => {
      ensureAppShellRoute();
      return runOrQueue((app) => app.loadDemo());
    },

    openRoute: (routePath) => {
      if (!routePath) return;
      if (window.location.pathname !== routePath) {
        window.history.pushState({}, '', routePath);
        window.dispatchEvent(new PopStateEvent('popstate'));
        window.setTimeout(() => emitSnapshot(true), 120);
      }
    },

    triggerImportUrl: (url) => {
      if (!url) return false;
      if (window.location.pathname !== '/app/import') {
        window.history.pushState({}, '', '/app/import');
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
      window.setTimeout(() => {
        const input =
          document.querySelector('input[type="url"]') ||
          document.querySelector('input[placeholder*="spotify" i]') ||
          document.querySelector('form input');
        if (!input) return;
        setInputValue(input, url);
        const submit =
          document.querySelector('form button[type="submit"]') ||
          document.querySelector('button.btn--primary');
        if (submit && !submit.disabled) submit.click();
      }, 220);
      return true;
    },

    syncLibraryJSON: (jsonString) => {
      if (!jsonString) return false;
      try {
        const parsed = JSON.parse(jsonString);
        window.localStorage.setItem(LIBRARY_KEY, jsonString);
        if (window.__sinkApp && typeof window.__sinkApp.replaceLibrary === 'function') {
          window.__sinkApp.replaceLibrary(parsed);
        } else {
          pendingActions.push((app) => app.replaceLibrary(parsed));
          window.dispatchEvent(new StorageEvent('storage', { key: LIBRARY_KEY, newValue: jsonString }));
        }
        emitSnapshot(true);
        return true;
      } catch (_) {
        return false;
      }
    },
  };

  // Periodic lightweight sync for playback timer updates
  window.setInterval(() => emitSnapshot(false), 1000);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      ensureAppShellRoute();
      emitSnapshot(true);
    }, { once: true });
  } else {
    ensureAppShellRoute();
    emitSnapshot(true);
  }
})();
