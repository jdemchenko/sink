// AdBlockerScript.js
// Injected into regular/private browsing WKWebViews at document start (never into Sink's loopback SPA).
// Complements native WKContentRuleList with:
//   1. YouTube pre-roll / mid-roll / feed ad stripping (ytInitialPlayerResponse + fetch JSON)
//   2. YouTube in-player ad mute + fast-forward + auto-skip fallback
//   3. Pop-under / ad-network window.open blocking
//   4. Live toggleable cosmetic style sheet + blocked-item telemetry to Swift
(() => {
  'use strict';

  const host = (window.location.hostname || '').toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return;

  if (window.__sinkAdBlockerInstalled) return;
  window.__sinkAdBlockerInstalled = true;

  const state = {
    enabled: window.__sinkAdBlockerInitialEnabled !== false,
    blockPopups: window.__sinkAdBlockerBlockPopups !== false,
  };

  const KNOWN_AD_POPUP_HOSTS = [
    'doubleclick.net',
    'googlesyndication.com',
    'googleadservices.com',
    'popads.net',
    'popcash.net',
    'propellerads.com',
    'adsterra.com',
    'highperformanceformat.com',
    'exoclick.com',
    'exosrv.com',
    'juicyads.com',
    'trafficjunky.com',
    'admaven.com',
    'hilltopads.net',
    'clickadu.com',
    'onclickalgo.com',
    'monetag.com',
    'galaksion.com',
    'richads.com',
    'evadav.com',
    'adcash.com',
    'taboola.com',
    'outbrain.com',
    'mgid.com',
    'yabs.yandex.ru',
    'an.yandex.ru',
    'ad.adriver.ru',
    'ad.mail.ru',
    'r.mradx.net',
    'ads.adfox.ru',
  ];

  function isYouTubeHost() {
    return host === 'youtube.com' || host.endsWith('.youtube.com');
  }

  function matchesAdHost(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return false;
    try {
      const h = new URL(urlStr, window.location.href).hostname.toLowerCase();
      for (let i = 0; i < KNOWN_AD_POPUP_HOSTS.length; i++) {
        const d = KNOWN_AD_POPUP_HOSTS[i];
        if (h === d || h.endsWith('.' + d)) return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  let pendingCount = 0;
  let flushTimer = null;
  function reportBlocked(count, reason) {
    if (!count || count <= 0) return;
    pendingCount += count;
    if (flushTimer) return;
    flushTimer = window.setTimeout(() => {
      const batch = pendingCount;
      pendingCount = 0;
      flushTimer = null;
      const handler =
        window.webkit &&
        window.webkit.messageHandlers &&
        window.webkit.messageHandlers.sinkAdBlockerBridge;
      if (!handler || batch <= 0) return;
      try {
        handler.postMessage({ type: 'adBlocked', count: batch, reason: reason || 'ad' });
      } catch {
        /* ignore */
      }
    }, 250);
  }

  // ---------------------------------------------------------------------------
  // 1. Pop-under / Ad window.open guard
  // ---------------------------------------------------------------------------
  const origWindowOpen = window.open;
  if (typeof origWindowOpen === 'function') {
    window.open = function sinkAdBlockOpen(url) {
      if (state.enabled && state.blockPopups && typeof url === 'string' && matchesAdHost(url)) {
        reportBlocked(1, 'popup');
        return null;
      }
      return origWindowOpen.apply(this, arguments);
    };
  }

  // ---------------------------------------------------------------------------
  // 2. YouTube JSON ad-payload stripping (ytInitialPlayerResponse + fetch)
  // ---------------------------------------------------------------------------
  const AD_RENDERER_KEYS = new Set([
    'adSlotRenderer',
    'promotedSparklesWebRenderer',
    'promotedSparklesTextSearchRenderer',
    'promotedVideoRenderer',
    'displayAdRenderer',
    'actionCompanionAdRenderer',
    'companionAdRenderer',
    'statementBannerRenderer',
    'mealbarPromoRenderer',
    'inFeedAdLayoutRenderer',
    'bannerPromoRenderer',
    'primetimePromoRenderer',
  ]);

  function pruneFeedAds(node, depth) {
    if (!node || typeof node !== 'object' || depth > 7) return 0;
    let removed = 0;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        const item = node[i];
        if (item && typeof item === 'object') {
          let isAd = false;
          const keys = Object.keys(item);
          for (let k = 0; k < keys.length; k++) {
            if (AD_RENDERER_KEYS.has(keys[k])) {
              isAd = true;
              break;
            }
          }
          if (isAd) {
            node.splice(i, 1);
            removed += 1;
            continue;
          }
          removed += pruneFeedAds(item, depth + 1);
        }
      }
      return removed;
    }
    const keys = Object.keys(node);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (AD_RENDERER_KEYS.has(k)) {
        delete node[k];
        removed += 1;
      } else if (k === 'contents' || k === 'items' || k === 'tabs' || k === 'sectionListRenderer' || k === 'itemSectionRenderer' || k === 'richGridRenderer' || k === 'richItemRenderer' || k === 'twoColumnBrowseResultsRenderer' || k === 'twoColumnWatchNextResults' || k === 'secondaryResults') {
        removed += pruneFeedAds(node[k], depth + 1);
      }
    }
    return removed;
  }

  function stripYouTubeAds(payload) {
    if (!payload || typeof payload !== 'object') return 0;
    let stripped = 0;
    if (Array.isArray(payload.adPlacements) && payload.adPlacements.length > 0) {
      stripped += payload.adPlacements.length;
      payload.adPlacements = [];
    }
    if (Array.isArray(payload.playerAds) && payload.playerAds.length > 0) {
      stripped += payload.playerAds.length;
      payload.playerAds = [];
    }
    if (Array.isArray(payload.adSlots) && payload.adSlots.length > 0) {
      stripped += payload.adSlots.length;
      payload.adSlots = [];
    }
    if (payload.adBreakHeartbeatParams) {
      delete payload.adBreakHeartbeatParams;
      stripped += 1;
    }
    stripped += pruneFeedAds(payload, 0);
    return stripped;
  }

  function installYouTubeGuards() {
    if (!isYouTubeHost()) return;

    // Trap ytInitialPlayerResponse & ytInitialData assignments
    const trapGlobal = (propName) => {
      let currentVal = window[propName];
      if (currentVal && state.enabled) {
        const n = stripYouTubeAds(currentVal);
        if (n > 0) reportBlocked(n, 'yt-initial');
      }
      try {
        Object.defineProperty(window, propName, {
          configurable: true,
          enumerable: true,
          get() {
            return currentVal;
          },
          set(nextVal) {
            if (state.enabled && nextVal && typeof nextVal === 'object') {
              const n = stripYouTubeAds(nextVal);
              if (n > 0) reportBlocked(n, 'yt-initial');
            }
            currentVal = nextVal;
          },
        });
      } catch {
        /* non-configurable in some environments */
      }
    };

    trapGlobal('ytInitialPlayerResponse');
    trapGlobal('ytInitialData');

    // Intercept YouTube Innertube player/next/browse JSON responses
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = async function sinkAdBlockFetch(input) {
        const res = await origFetch.apply(this, arguments);
        if (!state.enabled) return res;
        try {
          const url = typeof input === 'string' ? input : (input && input.url) || '';
          if (
            url.includes('/youtubei/v1/player') ||
            url.includes('/youtubei/v1/next') ||
            url.includes('/youtubei/v1/browse')
          ) {
            const ct = (res.headers && res.headers.get('content-type')) || '';
            if (ct.includes('application/json')) {
              const cloned = res.clone();
              const data = await cloned.json();
              const n = stripYouTubeAds(data);
              if (n > 0) {
                reportBlocked(n, 'yt-fetch');
                const headers = new Headers(res.headers);
                headers.delete('content-length');
                return new Response(JSON.stringify(data), {
                  status: res.status,
                  statusText: res.statusText,
                  headers,
                });
              }
            }
          }
        } catch {
          /* never break fetch */
        }
        return res;
      };
    }

    // In-player fallback skipper if a pre-roll/mid-roll slips past payload stripping
    let inAdState = false;
    let savedMuted = false;
    let lastSkippedSrc = '';

    window.setInterval(() => {
      if (!state.enabled) return;
      const playerEl =
        document.querySelector('#movie_player') ||
        document.querySelector('.html5-video-player');
      if (!playerEl) return;

      const isShowingAd =
        playerEl.classList.contains('ad-showing') ||
        playerEl.classList.contains('ad-interrupting');
      const video = playerEl.querySelector('video');

      if (isShowingAd) {
        if (!inAdState) {
          inAdState = true;
          savedMuted = video ? Boolean(video.muted) : false;
        }
        if (video) {
          if (!video.muted) video.muted = true;
          if (
            Number.isFinite(video.duration) &&
            video.duration > 0.25 &&
            video.currentTime < video.duration - 0.15
          ) {
            try {
              video.currentTime = video.duration - 0.05;
            } catch {
              /* ignore */
            }
          }
          const srcKey = video.currentSrc || String(video.duration || '');
          if (srcKey !== lastSkippedSrc) {
            lastSkippedSrc = srcKey;
            reportBlocked(1, 'yt-video-ad');
          }
        }
        const skipSelectors = [
          '.ytp-ad-skip-button',
          '.ytp-ad-skip-button-modern',
          '.ytp-skip-ad-button',
          '.ytp-ad-skip-button-slot button',
          '.ytp-ad-overlay-close-button',
        ];
        for (let i = 0; i < skipSelectors.length; i++) {
          const btn = document.querySelector(skipSelectors[i]);
          if (btn && typeof btn.click === 'function') {
            try {
              btn.click();
            } catch {
              /* ignore */
            }
          }
        }
      } else if (inAdState) {
        inAdState = false;
        lastSkippedSrc = '';
        if (video && video.muted !== savedMuted) {
          video.muted = savedMuted;
        }
      }
    }, 350);
  }

  // ---------------------------------------------------------------------------
  // 3. Toggleable Cosmetic Style Sheet (cleans leftover blank ad frames)
  // ---------------------------------------------------------------------------
  const STYLE_ID = '__sink-adblock-cosmetic-style';
  const GENERIC_COSMETIC_CSS = [
    'ins.adsbygoogle',
    '.adsbygoogle',
    '[id^="div-gpt-ad-"]',
    '[id^="google_ads_iframe"]',
    '[id^="yandex_rtb_"]',
    '[class^="yandex_rtb_"]',
    '[id^="adfox_"]',
    '.ya-partner',
    '.taboola-widget',
    '.OUTBRAIN',
    '.mgbox',
    '.mgid-widget',
    'iframe[src*="doubleclick.net"]',
    'iframe[src*="googlesyndication.com"]',
    'iframe[src*="yabs.yandex.ru"]',
  ].join(', ') + ' { display: none !important; }';

  const YT_COSMETIC_CSS = [
    'ytm-promoted-sparkles-web-renderer',
    'ytm-promoted-video-renderer',
    'ytm-companion-slot',
    'ytm-statement-banner-renderer',
    'ytm-mealbar-promo-renderer',
    'ytd-ad-slot-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-display-ad-renderer',
    'ytd-companion-slot-renderer',
    'ytd-action-companion-ad-renderer',
    'ytd-banner-promo-renderer',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-promoted-video-renderer',
    'ad-slot-renderer',
    '.ytp-ad-overlay-container',
    '.ytp-ad-text-overlay',
    '.ytp-ad-message-container',
    '#player-ads',
    '#masthead-ad',
  ].join(', ') + ' { display: none !important; }';

  function syncCosmeticStyle() {
    const existing = document.getElementById(STYLE_ID);
    if (!state.enabled) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;
    const target = document.head || document.documentElement;
    if (!target) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = isYouTubeHost()
      ? GENERIC_COSMETIC_CSS + '\n' + YT_COSMETIC_CSS
      : GENERIC_COSMETIC_CSS;
    target.appendChild(style);
  }

  installYouTubeGuards();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', syncCosmeticStyle, { once: true });
  } else {
    syncCosmeticStyle();
  }

  window.__sinkAdBlocker = {
    setEnabled: (enabled, blockPopups) => {
      state.enabled = Boolean(enabled);
      if (typeof blockPopups === 'boolean') {
        state.blockPopups = blockPopups;
      }
      syncCosmeticStyle();
    },
    isEnabled: () => state.enabled,
    stripYouTubeAds,
  };
})();
