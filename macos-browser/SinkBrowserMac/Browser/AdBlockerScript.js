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
    'advmaker.net',
    'advmaker.ru',
    'videoroll.net',
    'videonow.ru',
    'adwise.agency',
    'adforce.ru',
    'beseed.ru',
    'pladform.ru',
    'trafmag.com',
    'kadam.net',
    'octoclick.com',
    'adskeeper.com',
    'adskeeper.co.uk',
    'clickstar.me',
    'dao.ad',
    'vidoomy.com',
    'aniview.com',
    'springserve.com',
    'vidazoo.com',
  ];

  function isYouTubeHost() {
    return (
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'youtube-nocookie.com' ||
      host.endsWith('.youtube-nocookie.com')
    );
  }

  function isHDRezkaOrStreamingHost() {
    return (
      /(^|\.)(hdrezka|rezka|rezka-ua)\.[a-z0-9-]+$/i.test(host) ||
      /(^|\.)(voidboost|hdvb|collaps|kodik|alloha|cdnmovies|bazon|ashdi|videocdn)\.[a-z0-9-]+$/i.test(host)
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
  // 2.5. Streaming Video / HDRezka Pre-Roll & VAST Blocker
  // ---------------------------------------------------------------------------
  const EMPTY_VAST_XML = '<?xml version="1.0" encoding="UTF-8"?><VAST version="3.0"></VAST>';
  const PLAYERJS_AD_KEYS = [
    'preroll',
    'midroll',
    'postroll',
    'pauseroll',
    'vast',
    'vast_url',
    'vast_timeout',
    'vast_skip',
    'ad',
    'ads',
    'advertising',
    'preroll_url',
    'midroll_url',
    'postroll_url',
    'pauseroll_url',
    'ima',
    'vpaid',
  ];

  function isVastOrPrerollUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
      const parsed = new URL(rawUrl, location.href);
      const h = parsed.hostname.toLowerCase();
      if (matchesAdHost(parsed.href)) return true;
      const pathAndQuery = (parsed.pathname + parsed.search).toLowerCase();
      if (
        /(\/|_|-|\?|&)(vast|vpaid|preroll|midroll|postroll|pauseroll|adtag|ad_tag|adroll|video_ad|videoads?)(\.|\/|_|-|\?|&|=|$)/i.test(
          pathAndQuery
        )
      ) {
        return true;
      }
      if (/\.xml($|\?)/i.test(pathAndQuery) && /(ad|vast|roll|ima|vpaid|banner)/i.test(h + pathAndQuery)) {
        return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  function stripPlayerJSAdConfig(config) {
    if (!state.enabled || !config || typeof config !== 'object') return config;
    const cleaned = Array.isArray(config) ? config.slice() : Object.assign({}, config);
    for (let i = 0; i < PLAYERJS_AD_KEYS.length; i++) {
      const k = PLAYERJS_AD_KEYS[i];
      if (k in cleaned) {
        delete cleaned[k];
      }
    }
    if (cleaned.settings && typeof cleaned.settings === 'object') {
      cleaned.settings = stripPlayerJSAdConfig(cleaned.settings);
    }
    if (cleaned.player && typeof cleaned.player === 'object') {
      cleaned.player = stripPlayerJSAdConfig(cleaned.player);
    }
    return cleaned;
  }

  function wrapPlayerConstructor(globalName) {
    let rawCtor = window[globalName];
    const makeWrapper = (ctor) => {
      if (typeof ctor !== 'function' || ctor.__sinkAdWrapped) return ctor;
      const Wrapped = function SinkPlayerWrapper(config) {
        const args = Array.prototype.slice.call(arguments);
        if (state.enabled && args.length > 0 && args[0] && typeof args[0] === 'object') {
          args[0] = stripPlayerJSAdConfig(args[0]);
        }
        if (new.target) {
          return Reflect.construct(ctor, args, new.target === Wrapped ? ctor : new.target);
        }
        return ctor.apply(this, args);
      };
      Wrapped.prototype = ctor.prototype;
      Object.setPrototypeOf(Wrapped, ctor);
      Wrapped.__sinkAdWrapped = true;
      return Wrapped;
    };

    try {
      if (typeof rawCtor === 'function') {
        rawCtor = makeWrapper(rawCtor);
      }
      Object.defineProperty(window, globalName, {
        configurable: true,
        enumerable: true,
        get() {
          return rawCtor;
        },
        set(next) {
          rawCtor = typeof next === 'function' ? makeWrapper(next) : next;
        },
      });
    } catch {
      /* ignore if non-configurable */
    }
  }

  function stripHDRezkaAjaxPayload(payload) {
    if (!state.enabled || !payload || typeof payload !== 'object') return payload;
    const result = Array.isArray(payload) ? payload.slice() : Object.assign({}, payload);
    for (let i = 0; i < PLAYERJS_AD_KEYS.length; i++) {
      const k = PLAYERJS_AD_KEYS[i];
      if (k in result) {
        delete result[k];
      }
    }
    return result;
  }

  function trySkipStreamingPrerollDOM() {
    if (!state.enabled) return;
    // Click any visible Russian/English "Skip Ad" / "Пропустить рекламу" button inside streaming players.
    const skipCandidates = document.querySelectorAll(
      '[class*="skip" i], [id*="skip" i], [class*="preroll" i] button, [class*="vast" i] button, .vjs-ad-playing button'
    );
    for (let i = 0; i < skipCandidates.length; i++) {
      const el = skipCandidates[i];
      if (!el || el.offsetParent === null) continue;
      const text = (el.textContent || el.getAttribute('aria-label') || '').trim();
      if (
        /^(пропустить(\s+рекламу)?|skip(\s+ad)?|закрыть\s+рекламу|close\s+ad)$/i.test(text) ||
        (/пропустить|skip\s*ad/i.test(text) && text.length <= 32)
      ) {
        try {
          el.click();
        } catch {
          /* ignore */
        }
      }
    }

    // Fast-end only explicitly-marked ad/preroll <video> elements (never the main movie).
    const adVideos = document.querySelectorAll(
      '.vjs-ad-playing video, [class*="preroll" i] video, [id*="preroll" i] video, [class*="vast" i] video, [data-ad="true"] video, video[src*="preroll" i], video[src*="vast" i]'
    );
    for (let i = 0; i < adVideos.length; i++) {
      const v = adVideos[i];
      if (!v) continue;
      if (Number.isFinite(v.duration) && v.duration > 0.25 && v.duration < 95) {
        v.muted = true;
        if (v.currentTime < v.duration - 0.15) {
          try {
            v.currentTime = v.duration - 0.05;
          } catch {
            /* ignore */
          }
        }
      }
    }
  }

  function installStreamingVideoGuards() {
    if (isYouTubeHost()) return;

    // Wrap Playerjs / CDNPlayer on any non-YouTube page (HDRezka & embedded streaming iframes).
    wrapPlayerConstructor('Playerjs');
    wrapPlayerConstructor('CDNPlayer');

    if (!isHDRezkaOrStreamingHost()) return;

    // Intercept VAST / VPAID / preroll XML fetches and HDRezka AJAX stream responses.
    const nativeFetch = window.fetch;
    if (typeof nativeFetch === 'function') {
      window.fetch = function sinkStreamingFetch(input, init) {
        if (!state.enabled) {
          return nativeFetch.apply(this, arguments);
        }
        const url =
          typeof input === 'string'
            ? input
            : input && typeof input.url === 'string'
            ? input.url
            : '';

        if (isVastOrPrerollUrl(url)) {
          return Promise.resolve(
            new Response(EMPTY_VAST_XML, {
              status: 200,
              headers: { 'content-type': 'application/xml; charset=utf-8' },
            })
          );
        }

        const responsePromise = nativeFetch.apply(this, arguments);
        if (/\/ajax\/get_cdn_series/i.test(url)) {
          return responsePromise.then(async (response) => {
            try {
              const cloned = response.clone();
              const json = await cloned.json();
              const cleaned = stripHDRezkaAjaxPayload(json);
              return new Response(JSON.stringify(cleaned), {
                status: response.status,
                statusText: response.statusText,
                headers: response.headers,
              });
            } catch {
              return response;
            }
          });
        }
        return responsePromise;
      };
    }

    const NativeXHR = window.XMLHttpRequest;
    if (typeof NativeXHR === 'function') {
      const origOpen = NativeXHR.prototype.open;
      const origSend = NativeXHR.prototype.send;

      NativeXHR.prototype.open = function sinkStreamingXHROpen(method, url) {
        this.__sinkStreamUrl = typeof url === 'string' ? url : String(url || '');
        return origOpen.apply(this, arguments);
      };

      NativeXHR.prototype.send = function sinkStreamingXHRSend() {
        const url = this.__sinkStreamUrl || '';
        if (state.enabled && isVastOrPrerollUrl(url)) {
          try {
            Object.defineProperty(this, 'readyState', { configurable: true, get: () => 4 });
            Object.defineProperty(this, 'status', { configurable: true, get: () => 200 });
            Object.defineProperty(this, 'statusText', { configurable: true, get: () => 'OK' });
            Object.defineProperty(this, 'responseText', { configurable: true, get: () => EMPTY_VAST_XML });
            Object.defineProperty(this, 'response', { configurable: true, get: () => EMPTY_VAST_XML });
            Object.defineProperty(this, 'responseXML', {
              configurable: true,
              get: () => {
                try {
                  return new DOMParser().parseFromString(EMPTY_VAST_XML, 'application/xml');
                } catch {
                  return null;
                }
              },
            });
          } catch {
            /* ignore */
          }
          const self = this;
          setTimeout(() => {
            try {
              if (typeof self.onreadystatechange === 'function') self.onreadystatechange();
              self.dispatchEvent(new Event('readystatechange'));
              if (typeof self.onload === 'function') self.onload();
              self.dispatchEvent(new Event('load'));
              if (typeof self.onloadend === 'function') self.onloadend();
              self.dispatchEvent(new Event('loadend'));
            } catch {
              /* ignore */
            }
          }, 0);
          return;
        }
        return origSend.apply(this, arguments);
      };
    }

    // Observe DOM for any fallback pre-roll overlay or Skip Ad button.
    let observer = null;
    const ensureStreamingObserver = () => {
      if (!observer && document.documentElement) {
        observer = new MutationObserver(() => {
          if (state.enabled) trySkipStreamingPrerollDOM();
        });
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'style'],
        });
      }
      if (state.enabled) trySkipStreamingPrerollDOM();
    };

    setInterval(() => {
      if (state.enabled) trySkipStreamingPrerollDOM();
    }, 300);

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', ensureStreamingObserver, { once: true });
    } else {
      ensureStreamingObserver();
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

  const HDREZKA_COSMETIC_CSS = [
    '#branding',
    'a.b-branding',
    '.b-branding',
    '.b-dzen',
    '.b-post__support',
    '.b-wrapper__banner',
    '.b-player__ad',
    '[id^="preroll"]',
    '[class*="preroll"]',
    '.vast-blocker',
    '.vjs-ad-playing .vjs-ad-overlay',
    'iframe[src*="videoroll"]',
    'iframe[src*="advmaker"]',
    'iframe[src*="videonow"]',
    'iframe[src*="trafmag"]',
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
    let css = GENERIC_COSMETIC_CSS;
    if (isYouTubeHost()) {
      css += '\n' + YT_COSMETIC_CSS;
    } else if (isHDRezkaOrStreamingHost()) {
      css += '\n' + HDREZKA_COSMETIC_CSS;
    }
    style.textContent = css;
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
  installStreamingVideoGuards();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', syncCosmeticStyle, { once: true });
  } else {
    syncCosmeticStyle();
  }

  window.__sinkAdBlocker = {
    setEnabled,
    isEnabled: () => state.enabled,
    stripYouTubeAds,
    stripPlayerJSAdConfig,
    isVastOrPrerollUrl,
  };
})();
