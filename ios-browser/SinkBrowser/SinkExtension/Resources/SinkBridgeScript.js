// SinkBridgeScript.js
// Injected into the embedded Sink web app (sink.apps.grok.bot) so native browser chrome,
// mini-player, extension panels, and WebKit Lock Screen metadata stay in two-way sync.
(() => {
  'use strict';

  if (window.__sinkExtensionBridgeInstalled) return;
  window.__sinkExtensionBridgeInstalled = true;

  const LIBRARY_KEY = 'sink.library.v1';
  const PLAYER_KEY = 'sink.player.v1';
  let lastSnapshotJson = '';
  let lastMetadataKey = '';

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

  function readSnapshot() {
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
      shuffle: shuffleBtn ? shuffleBtn.getAttribute('aria-pressed') === 'true' : false,
      repeat: repeatBtn ? repeatBtn.getAttribute('aria-pressed') === 'true' : Boolean(storedPlayer.repeat),
      videoOpen: videoBtn ? videoBtn.classList.contains('is-active') : false,
    };

    return {
      type: 'sinkState',
      url: window.location.href,
      library,
      player,
    };
  }

  function pushLockScreenMetadata(snap) {
    if (!window.__sinkBrowserMediaGuard || !window.__sinkBrowserMediaGuard.updateMediaMetadata) return;
    const trackId = snap.player && snap.player.currentTrackId;
    const track = trackId && snap.library && snap.library.tracks ? snap.library.tracks[trackId] : null;
    if (!track) return;

    const meta = {
      title: track.title || 'Синк',
      artist: track.artist || '',
      album: 'Синк',
      artworkUrl: track.artworkUrl || '',
    };
    const key = `${trackId}|${meta.title}|${meta.artist}|${meta.artworkUrl}`;
    if (key === lastMetadataKey) return;
    lastMetadataKey = key;
    window.__sinkBrowserMediaGuard.updateMediaMetadata(meta);
  }

  function emitSnapshot(force) {
    const snap = readSnapshot();
    pushLockScreenMetadata(snap);
    const json = JSON.stringify(snap);
    if (!force && json === lastSnapshotJson) return;
    lastSnapshotJson = json;
    postToNative(snap);
  }

  // Intercept localStorage.setItem to push library/player updates instantly
  const origSetItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function sinkWrappedSetItem(key, value) {
    const res = origSetItem.apply(this, arguments);
    if (key === LIBRARY_KEY || key === PLAYER_KEY) {
      window.setTimeout(() => emitSnapshot(false), 30);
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
    syncNow: () => emitSnapshot(true),

    togglePlay: () => {
      const ok = clickSelector('.btn--play');
      if (!ok && window.__sinkBrowserMediaGuard) {
        window.__sinkBrowserMediaGuard.userTogglePlay();
      }
      return ok;
    },

    play: () => {
      const playing = inferDomPlayingState();
      if (playing === false) {
        const clicked = clickSelector('.btn--play');
        if (clicked) return true;
      }
      if (window.__sinkBrowserMediaGuard) {
        window.__sinkBrowserMediaGuard.userPlay();
      }
      return true;
    },

    pause: () => {
      const playing = inferDomPlayingState();
      if (playing === true) {
        const clicked = clickSelector('.btn--play');
        if (clicked) return true;
      }
      if (window.__sinkBrowserMediaGuard) {
        window.__sinkBrowserMediaGuard.userPause();
      }
      return true;
    },

    nextTrack: () => {
      if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.armTrackSwitchPlayback) {
        window.__sinkBrowserMediaGuard.armTrackSwitchPlayback();
      }
      return clickSelector('[aria-label="Следующий"]');
    },

    prevTrack: () => {
      if (window.__sinkBrowserMediaGuard && window.__sinkBrowserMediaGuard.armTrackSwitchPlayback) {
        window.__sinkBrowserMediaGuard.armTrackSwitchPlayback();
      }
      return clickSelector('[aria-label="Предыдущий"]');
    },

    toggleShuffle: () => clickSelector('[aria-label*="перемешивание"]'),
    toggleRepeat: () => clickSelector('[aria-label="Повтор"]'),
    toggleVideoDock: () => clickSelector('[aria-label*="видео"]'),

    seekTo: (seconds) => {
      const input = document.querySelector('.player-chrome__scrub-input');
      if (!input || input.disabled) return false;
      const val = Math.max(0, Number(seconds) || 0);
      input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      setInputValue(input, String(val));
      input.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      window.setTimeout(() => emitSnapshot(true), 80);
      return true;
    },

    loadDemoLibrary: () => {
      const buttons = Array.from(document.querySelectorAll('button'));
      const demoBtn = buttons.find((b) =>
        (b.textContent || '').toLowerCase().includes('демо')
      );
      if (demoBtn) {
        demoBtn.click();
        window.setTimeout(() => emitSnapshot(true), 200);
        return true;
      }
      return false;
    },

    openRoute: (routePath) => {
      if (window.location.pathname !== routePath) {
        window.history.pushState({}, '', routePath);
        window.dispatchEvent(new PopStateEvent('popstate'));
        window.setTimeout(() => emitSnapshot(true), 120);
      }
    },

    triggerImportUrl: (url) => {
      if (!url) return false;
      if (window.location.pathname !== '/import') {
        window.history.pushState({}, '', '/import');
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
  };

  // Periodic lightweight sync for playback timer updates
  window.setInterval(() => emitSnapshot(false), 1000);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => emitSnapshot(true), { once: true });
  } else {
    emitSnapshot(true);
  }
})();
