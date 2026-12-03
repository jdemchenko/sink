// AdBlockerScript.js
// Injected into all frames at document start (skips Sink's own 127.0.0.1 / localhost SPA main frame,
// while protecting regular tabs AND embedded YouTube iframes).
// Complements native WKContentRuleList with:
//   1. YouTube pre-roll / mid-roll / feed ad stripping (ytInitialPlayerResponse, ytInitialData,
//      JSON.parse, fetch, XMLHttpRequest — desktop + mobile m.youtube.com structures)
//   2. YouTube in-player ad mute + 16x fast-forward + instant seek + MutationObserver auto-skip
//   3. Pop-under / ad-network window.open blocking
//   4. Live toggleable cosmetic style sheet + cross-frame Settings sync + blocked-item telemetry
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
    return (
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'youtube-nocookie.com' ||
      host.endsWith('.youtube-nocookie.com')
    );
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
  // 2. YouTube JSON ad-payload stripping (desktop + mobile m.youtube.com + embeds)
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
    'compactPromotedVideoRenderer',
    'compactPromotedItemRenderer',
    'brandVideoSingletonRenderer',
    'brandVideoShelfRenderer',
    'adVideoRenderer',
    'bkaEnforcementMessageViewModel',
  ]);

  const TRAVERSE_KEYS = new Set([
    'contents',
    'content',
    'items',
    'tabs',
    'tabRenderer',
    'results',
    'header',
    'footer',
    'sectionListRenderer',
    'itemSectionRenderer',
    'richGridRenderer',
    'richSectionRenderer',
    'richItemRenderer',
    'twoColumnBrowseResultsRenderer',
    'twoColumnWatchNextResults',
    'singleColumnBrowseResultsRenderer',
    'singleColumnWatchNextResults',
    'secondaryResults',
    'continuationItems',
    'onResponseReceivedEndpoints',
    'onResponseReceivedActions',
    'appendContinuationItemsAction',
    'reloadContinuationItemsCommand',
    'playerOverlays',
    'engagementPanels',
    'auxiliaryUi',
    'messageRenderers',
  ]);

  function pruneFeedAds(node, depth) {
    if (!node || typeof node !== 'object' || depth > 14) return 0;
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
      } else if (TRAVERSE_KEYS.has(k)) {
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
    if (payload.adBreakParams) {
      delete payload.adBreakParams;
      stripped += 1;
    }
    stripped += pruneFeedAds(payload, 0);
    return stripped;
  }

  function looksLikeYouTubeAdPayload(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    return Boolean(
      obj.adPlacements ||
        obj.playerAds ||
        obj.adSlots ||
        obj.adBreakHeartbeatParams ||
        obj.adBreakParams ||
        obj.contents?.singleColumnBrowseResultsRenderer ||
        obj.contents?.singleColumnWatchNextResults ||
        obj.contents?.twoColumnBrowseResultsRenderer ||
        obj.contents?.twoColumnWatchNextResults ||
        obj.onResponseReceivedEndpoints ||
        obj.onResponseReceivedActions ||
        obj.auxiliaryUi?.messageRenderers?.bkaEnforcementMessageViewModel
    );
  }

  function isYouTubeApiUrl(url) {
    if (!url || typeof url !== 'string') return false;
    return (
      url.includes('/youtubei/v1/player') ||
      url.includes('/youtubei/v1/next') ||
      url.includes('/youtubei/v1/browse') ||
      url.includes('/youtubei/v1/search') ||
      url.includes('/youtubei/v1/reel/reel_item_watch') ||
      url.includes('/get_video_info')
    );
  }

  let inAdState = false;
  let savedMuted = false;
  let savedPlaybackRate = 1;
  let lastSkippedSrc = '';

  function restoreVideoAfterAd(video) {
    if (!inAdState) return;
    inAdState = false;
    lastSkippedSrc = '';
    if (!video) return;
    try {
      if (video.playbackRate !== savedPlaybackRate) {
        video.playbackRate = savedPlaybackRate || 1;
      }
    } catch {
      /* ignore */
    }
    try {
      if (video.muted !== savedMuted) {
        video.muted = savedMuted;
      }
    } catch {
      /* ignore */
    }
  }

  function installYouTubeGuards() {
    if (!isYouTubeHost()) return;

    // 2a. Trap ytInitialPlayerResponse & ytInitialData assignments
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

    // 2b. Hook JSON.parse — mobile YouTube (m.youtube.com) parses inline player/feed payloads
    // and res.text()/XHR responses through JSON.parse directly.
    const origJSONParse = JSON.parse;
    if (typeof origJSONParse === 'function') {
      JSON.parse = function sinkAdBlockJSONParse() {
        const parsed = origJSONParse.apply(this, arguments);
        if (state.enabled && looksLikeYouTubeAdPayload(parsed)) {
          try {
            const n = stripYouTubeAds(parsed);
            if (n > 0) reportBlocked(n, 'yt-json');
          } catch {
            /* never break JSON.parse */
          }
        }
        return parsed;
      };
    }

    // 2c. Intercept YouTube Innertube fetch JSON responses
    const origFetch = window.fetch;
    if (typeof origFetch === 'function') {
      window.fetch = async function sinkAdBlockFetch(input) {
        const res = await origFetch.apply(this, arguments);
        if (!state.enabled) return res;
        try {
          const url = typeof input === 'string' ? input : (input && input.url) || '';
          if (isYouTubeApiUrl(url)) {
            const ct = (res.headers && res.headers.get('content-type')) || '';
            if (
              ct.includes('application/json') ||
              ct.includes('text/plain') ||
              ct.includes('text/javascript')
            ) {
              const cloned = res.clone();
              let text = await cloned.text();
              let prefix = '';
              if (text.startsWith(")]}'")) {
                const nl = text.indexOf('\n');
                if (nl !== -1) {
                  prefix = text.slice(0, nl + 1);
                  text = text.slice(nl + 1);
                }
              }
              const data = origJSONParse(text);
              const n = stripYouTubeAds(data);
              if (n > 0) {
                reportBlocked(n, 'yt-fetch');
                const headers = new Headers(res.headers);
                headers.delete('content-length');
                return new Response(prefix + JSON.stringify(data), {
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

    // 2d. Intercept XMLHttpRequest for legacy / embedded YouTube player calls
    const XHRProto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    if (XHRProto && typeof XHRProto.open === 'function') {
      const origOpen = XHRProto.open;
      const respTextDesc = Object.getOwnPropertyDescriptor(XHRProto, 'responseText');
      const respDesc = Object.getOwnPropertyDescriptor(XHRProto, 'response');

      XHRProto.open = function sinkAdBlockXhrOpen(method, url) {
        this.__sinkAdUrl = typeof url === 'string' ? url : String(url || '');
        this.__sinkAdCleaned = null;
        return origOpen.apply(this, arguments);
      };

      const cleanXhrResponse = (xhr, raw) => {
        if (!state.enabled || !isYouTubeApiUrl(xhr.__sinkAdUrl)) return raw;
        if (xhr.__sinkAdCleaned !== null && xhr.__sinkAdCleaned !== undefined) {
          return xhr.__sinkAdCleaned;
        }
        if (typeof raw !== 'string' || raw.length < 2) return raw;
        try {
          let text = raw;
          let prefix = '';
          if (text.startsWith(")]}'")) {
            const nl = text.indexOf('\n');
            if (nl !== -1) {
              prefix = text.slice(0, nl + 1);
              text = text.slice(nl + 1);
            }
          }
          const data = origJSONParse(text);
          const n = stripYouTubeAds(data);
          if (n > 0) {
            reportBlocked(n, 'yt-xhr');
            xhr.__sinkAdCleaned = prefix + JSON.stringify(data);
            return xhr.__sinkAdCleaned;
          }
        } catch {
          /* ignore */
        }
        xhr.__sinkAdCleaned = raw;
        return raw;
      };

      if (respTextDesc && typeof respTextDesc.get === 'function') {
        try {
          Object.defineProperty(XHRProto, 'responseText', {
            configurable: true,
            get() {
              const raw = respTextDesc.get.call(this);
              return cleanXhrResponse(this, raw);
            },
          });
        } catch {
          /* ignore */
        }
      }
      if (respDesc && typeof respDesc.get === 'function') {
        try {
          Object.defineProperty(XHRProto, 'response', {
            configurable: true,
            get() {
              const raw = respDesc.get.call(this);
              if (typeof raw === 'string') return cleanXhrResponse(this, raw);
              if (state.enabled && isYouTubeApiUrl(this.__sinkAdUrl) && raw && typeof raw === 'object') {
                const n = stripYouTubeAds(raw);
                if (n > 0) reportBlocked(n, 'yt-xhr');
              }
              return raw;
            },
          });
        } catch {
          /* ignore */
        }
      }
    }

    // 2e. Fast in-player ad skipper (MutationObserver + 120ms poll fallback)
    const SKIP_SELECTORS = [
      '.ytp-skip-ad-button',
      '.ytp-ad-skip-button',
      '.ytp-ad-skip-button-modern',
      '.ytp-ad-skip-button-slot button',
      '.ytp-ad-skip-button-container button',
      '[id^="skip-button"] button',
      '.ytp-ad-overlay-close-button',
      '.ytp-ad-survey-answer-button',
    ];

    function sweepInPlayerAds() {
      const playerEl =
        document.querySelector('#movie_player') ||
        document.querySelector('.html5-video-player');
      if (!playerEl) return;

      const video = playerEl.querySelector('video');
      if (!state.enabled) {
        restoreVideoAfterAd(video);
        return;
      }

      const isShowingAd =
        playerEl.classList.contains('ad-showing') ||
        playerEl.classList.contains('ad-interrupting') ||
        Boolean(playerEl.querySelector('.ytp-ad-player-overlay, .ytp-ad-preview-container'));

      if (isShowingAd) {
        if (!inAdState) {
          inAdState = true;
          savedMuted = video ? Boolean(video.muted) : false;
          savedPlaybackRate = video && Number.isFinite(video.playbackRate) && video.playbackRate > 0 && video.playbackRate <= 4 ? video.playbackRate : 1;
        }
        if (video) {
          if (!video.muted) video.muted = true;
          try {
            if (video.playbackRate < 16) video.playbackRate = 16;
          } catch {
            /* ignore */
          }
          if (
            Number.isFinite(video.duration) &&
            video.duration > 0.25 &&
            video.currentTime < video.duration - 0.1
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
        for (let i = 0; i < SKIP_SELECTORS.length; i++) {
          const btn = document.querySelector(SKIP_SELECTORS[i]);
          if (btn && typeof btn.click === 'function') {
            try {
              btn.click();
            } catch {
              /* ignore */
            }
          }
        }
      } else if (inAdState) {
        restoreVideoAfterAd(video);
      }
    }

    let observedPlayer = null;
    let playerObserver = null;
    function ensurePlayerObserver() {
      const playerEl =
        document.querySelector('#movie_player') ||
        document.querySelector('.html5-video-player');
      if (!playerEl || playerEl === observedPlayer) return;
      observedPlayer = playerEl;
      if (playerObserver) playerObserver.disconnect();
      if (typeof MutationObserver === 'function') {
        playerObserver = new MutationObserver(sweepInPlayerAds);
        playerObserver.observe(playerEl, {
          attributes: true,
          attributeFilter: ['class'],
          childList: true,
          subtree: false,
        });
      }
      sweepInPlayerAds();
    }

    window.setInterval(() => {
      ensurePlayerObserver();
      sweepInPlayerAds();
    }, 120);

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', ensurePlayerObserver, { once: true });
    } else {
      ensurePlayerObserver();
    }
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
    'ytm-companion-ad-renderer',
    'ytm-statement-banner-renderer',
    'ytm-mealbar-promo-renderer',
    'ytm-ad-slot-renderer',
    'ytm-in-feed-ad-layout-renderer',
    'ytm-promoted-sparkles-text-search-renderer',
    'ytm-brand-video-shelf-renderer',
    'ytd-ad-slot-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-display-ad-renderer',
    'ytd-companion-slot-renderer',
    'ytd-action-companion-ad-renderer',
    'ytd-banner-promo-renderer',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-promoted-video-renderer',
    'ad-slot-renderer',
    'ad-badge-view-model',
    '.ytp-ad-overlay-container',
    '.ytp-ad-text-overlay',
    '.ytp-ad-message-container',
    '.ytp-ad-player-overlay',
    '.ytp-ad-action-interstitial',
    '.ytp-ad-module',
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

  function setEnabled(enabled, blockPopups) {
    state.enabled = Boolean(enabled);
    if (typeof blockPopups === 'boolean') {
      state.blockPopups = blockPopups;
    }
    if (!state.enabled) {
      const playerEl =
        document.querySelector('#movie_player') ||
        document.querySelector('.html5-video-player');
      restoreVideoAfterAd(playerEl ? playerEl.querySelector('video') : null);
    }
    syncCosmeticStyle();
    // Forward live toggle state to child iframes (e.g. YouTube embed inside regular page)
    try {
      const iframes = document.querySelectorAll('iframe');
      for (let i = 0; i < iframes.length; i++) {
        try {
          iframes[i].contentWindow?.postMessage(
            { __sinkAdBlockerCmd: 'setEnabled', enabled: state.enabled, blockPopups: state.blockPopups },
            '*'
          );
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }

  window.addEventListener('message', (ev) => {
    const data = ev && ev.data;
    if (!data || data.__sinkAdBlockerCmd !== 'setEnabled') return;
    setEnabled(data.enabled, data.blockPopups);
  });

  installYouTubeGuards();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', syncCosmeticStyle, { once: true });
  } else {
    syncCosmeticStyle();
  }

  window.__sinkAdBlocker = {
    setEnabled,
    isEnabled: () => state.enabled,
    stripYouTubeAds,
  };
})();
