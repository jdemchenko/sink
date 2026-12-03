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
    'admixer.net',
    'admixer.co.kr',
    'franecki.net',
    'al-ad.com',
    'al-ad.net',
    'bidgear.com',
    'rtbsystem.com',
    'ssp.rambler.ru',
    'moatads.com',
    'doubleverify.com',
    'adlooxtracking.com',
    'moevideo.biz',
    'moevideo.net',
    'viqeo.tv',
    'nativeroll.tv',
    'adspyglass.com',
    'trafficstars.com',
    'exdynsrv.com',
    'realsrv.com',
    'tsyndicate.com',
    'onclickmax.com',
    'onclickperformance.com',
    'onclkds.com',
    'propush.me',
    'pushub.net',
    'acint.net',
    'alcmpn.com',
    'imasdk.googleapis.com',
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
      /(^|\.)(hdrezka[a-z0-9-]*|rezka[a-z0-9-]*)\.[a-z0-9-]+$/i.test(host) ||
      /(^|\.)(voidboost|hdvb|collaps|kodik|alloha|cdnmovies|bazon|ashdi|videocdn|kinogo|lordfilm|filmix|tortuga)[a-z0-9-]*\.[a-z0-9-]+$/i.test(host)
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

  function restoreVideoAfterAd(video, playerEl) {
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
      if (!savedMuted && playerEl && typeof playerEl.unMute === 'function') {
        if (typeof playerEl.isMuted !== 'function' || playerEl.isMuted()) {
          playerEl.unMute();
        }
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
        restoreVideoAfterAd(video, playerEl);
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
        restoreVideoAfterAd(video, playerEl);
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
  // 2.5. Streaming Video / HDRezka Pre-Roll & VAST Blocker (domain-agnostic)
  // ---------------------------------------------------------------------------
  const EMPTY_VAST_XML = '<?xml version="1.0" encoding="UTF-8"?><VAST version="3.0"></VAST>';
  const PLAYERJS_AD_KEY_RE =
    /^(preroll|midroll|postroll|pauseroll|vast|vpaid|ima|adblock|advertising|videoroll|ad_?url|ads?_?url|ad_?tag|ad_?config|ad_?list|ad_?skip|ad_?timeout|ads_?list|ad|ads|banner|banners)([_-].*)?$/i;

  function looksLikeVastXml(str) {
    if (typeof str !== 'string' || str.length < 14 || str.length > 512000) return false;
    return /<VAST[\s>]/i.test(str) && /<(Ad|InLine|Wrapper|VASTAdTagURI|MediaFile|Linear|Creatives)[\s>]/i.test(str);
  }

  function isMediaStreamUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    return /\.(m3u8|mp4|m4s|ts|webm|mp3|aac|m4a|ogg|jpg|jpeg|png|webp|gif|woff2?|css)(\?|$|#)/i.test(rawUrl);
  }

  function isHDRezkaAjaxUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    return /\/ajax\/get_cdn_(series|movie)/i.test(rawUrl);
  }

  function isVastOrPrerollUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
      const parsed = new URL(rawUrl, location.href);
      const h = parsed.hostname.toLowerCase();
      if (matchesAdHost(parsed.href)) return true;
      const pathAndQuery = (parsed.pathname + parsed.search).toLowerCase();
      if (
        /(\/|_|-|\?|&)(vast|vpaid|preroll|midroll|postroll|pauseroll|adtag|ad_tag|adroll|video_ad|videoads?|adfox)([./_?&#=-]|$)/i.test(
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

  function stripPlayerJSAdConfig(config, depth) {
    const level = depth || 0;
    if (!state.enabled || !config || typeof config !== 'object' || level > 5) return config;
    if (Array.isArray(config)) {
      return config.map((item) => (item && typeof item === 'object' ? stripPlayerJSAdConfig(item, level + 1) : item));
    }
    const cleaned = Object.assign({}, config);
    const keys = Object.keys(cleaned);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (PLAYERJS_AD_KEY_RE.test(k)) {
        delete cleaned[k];
      } else if (cleaned[k] && typeof cleaned[k] === 'object') {
        if (k === 'settings' || k === 'player' || k === 'plugins' || k === 'config' || k === 'options') {
          cleaned[k] = stripPlayerJSAdConfig(cleaned[k], level + 1);
        }
      }
    }
    if ('is_ads' in cleaned) cleaned.is_ads = false;
    return cleaned;
  }

  function wrapPlayerConstructor(globalName) {
    let rawCtor = window[globalName];
    const makeWrapper = (ctor) => {
      if (typeof ctor !== 'function' || ctor.__sinkAdWrapped) return ctor;
      const Wrapped = function SinkPlayerWrapper() {
        const args = Array.prototype.slice.call(arguments);
        if (state.enabled) {
          for (let i = 0; i < args.length; i++) {
            if (args[i] && typeof args[i] === 'object' && !(args[i] instanceof Node)) {
              args[i] = stripPlayerJSAdConfig(args[i], 0);
            }
          }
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
    return stripPlayerJSAdConfig(payload, 0);
  }

  function wrapHDRezkaSofObject() {
    if (!isHDRezkaOrStreamingHost()) return;
    const patchTvObj = (tv) => {
      if (!tv || typeof tv !== 'object' || tv.__sinkPatched) return;
      tv.__sinkPatched = true;
      ['initCDNMoviesEvents', 'initCDNSeriesEvents'].forEach((fnName) => {
        const orig = tv[fnName];
        if (typeof orig !== 'function') return;
        tv[fnName] = function sinkWrappedInitCDN() {
          const args = Array.prototype.slice.call(arguments);
          if (state.enabled) {
            for (let i = 0; i < args.length; i++) {
              if (args[i] && typeof args[i] === 'object' && !(args[i] instanceof Node)) {
                args[i] = stripPlayerJSAdConfig(args[i], 0);
              }
            }
          }
          return orig.apply(this, args);
        };
      });
    };

    let sofVal = window.sof;
    if (sofVal && sofVal.tv) patchTvObj(sofVal.tv);
    try {
      Object.defineProperty(window, 'sof', {
        configurable: true,
        enumerable: true,
        get() {
          if (sofVal && sofVal.tv) patchTvObj(sofVal.tv);
          return sofVal;
        },
        set(next) {
          sofVal = next;
          if (sofVal && sofVal.tv) patchTvObj(sofVal.tv);
        },
      });
    } catch {
      /* ignore */
    }
  }

  let streamingAdActive = false;
  let streamingSavedMuted = false;
  let streamingSavedRate = 1;
  let streamingLastSkippedKey = '';

  function restoreStreamingVideo(video) {
    if (!streamingAdActive) return;
    streamingAdActive = false;
    streamingLastSkippedKey = '';
    if (!video) return;
    try {
      if (video.playbackRate !== streamingSavedRate) {
        video.playbackRate = streamingSavedRate || 1;
      }
    } catch {
      /* ignore */
    }
    try {
      if (video.muted !== streamingSavedMuted) {
        video.muted = streamingSavedMuted;
      }
    } catch {
      /* ignore */
    }
  }

  function trySkipStreamingPrerollDOM() {
    if (!state.enabled) return;
    // 1. Click any visible Skip Ad button (both standard buttons AND PlayerJS custom <pjsdiv> nodes).
    const skipCandidates = document.querySelectorAll(
      'pjsdiv, [class*="skip" i], [id*="skip" i], [class*="preroll" i] button, [class*="vast" i] button, .vjs-ad-playing button'
    );
    let sawAdLabelInPlayer = false;
    for (let i = 0; i < skipCandidates.length; i++) {
      const el = skipCandidates[i];
      if (!el || el.offsetParent === null) continue;
      // Only inspect leaf-ish nodes so we never match the whole page text
      if (el.childElementCount > 2) continue;
      const text = (el.textContent || el.getAttribute('aria-label') || '').trim();
      if (!text || text.length > 48) continue;

      if (
        /^(пропустить(\s+рекламу)?|skip(\s+ad)?|закрыть\s+рекламу|close\s+ad)$/i.test(text) ||
        (/пропустить|skip\s*ad/i.test(text) && !/через\s+\d|in\s+\d/i.test(text) && text.length <= 28)
      ) {
        try {
          el.click();
          reportBlocked(1, 'stream-skip-btn');
        } catch {
          /* ignore */
        }
        continue;
      }

      if (
        el.tagName === 'PJSDIV' &&
        (/^(реклама(\s*[:·•-]|\s+\d|\s*$)|пропустить\s+через\s+\d|skip\s+in\s+\d)/i.test(text) ||
          /перейти\s+на\s+сайт\s+рекламодателя/i.test(text))
      ) {
        sawAdLabelInPlayer = true;
      }
    }

    // 2. Fast-end explicitly-marked ad/preroll <video> elements OR a short ad video playing under
    //    a PlayerJS "Реклама" / "Пропустить через N" overlay (never touches the actual movie).
    const explicitAdVideos = Array.from(
      document.querySelectorAll(
        '.vjs-ad-playing video, [class*="preroll" i] video, [id*="preroll" i] video, [class*="vast" i] video, [data-ad="true"] video, video[src*="preroll" i], video[src*="vast" i]'
      )
    );
    const allPlayerVideos = Array.from(
      document.querySelectorAll('#cdnplayer video, #player video, [id*="player" i] video, .b-player video')
    );

    const targetAdVideos = new Set(explicitAdVideos);
    for (let i = 0; i < allPlayerVideos.length; i++) {
      const v = allPlayerVideos[i];
      if (!v) continue;
      const src = v.currentSrc || v.src || '';
      const isShortAdDuration = Number.isFinite(v.duration) && v.duration > 0.5 && v.duration < 95;
      if (matchesAdHost(src) || isVastOrPrerollUrl(src) || (sawAdLabelInPlayer && isShortAdDuration)) {
        targetAdVideos.add(v);
      }
    }

    if (targetAdVideos.size > 0) {
      targetAdVideos.forEach((v) => {
        if (!streamingAdActive) {
          streamingAdActive = true;
          streamingSavedMuted = Boolean(v.muted);
          streamingSavedRate =
            Number.isFinite(v.playbackRate) && v.playbackRate > 0 && v.playbackRate <= 4
              ? v.playbackRate
              : 1;
        }
        if (Number.isFinite(v.duration) && v.duration > 0.25 && v.duration < 120) {
          v.muted = true;
          try {
            if (v.playbackRate < 16) v.playbackRate = 16;
          } catch {
            /* ignore */
          }
          if (v.currentTime < v.duration - 0.12) {
            try {
              v.currentTime = v.duration - 0.04;
            } catch {
              /* ignore */
            }
          }
          const key = (v.currentSrc || v.src || '') + '|' + Math.round(v.duration);
          if (key !== streamingLastSkippedKey) {
            streamingLastSkippedKey = key;
            reportBlocked(1, 'stream-video-ad');
          }
        }
      });
    } else if (streamingAdActive) {
      restoreStreamingVideo(allPlayerVideos[0] || document.querySelector('video'));
    }
  }

  function installStreamingVideoGuards() {
    if (isYouTubeHost()) return;

    // 1. Wrap Playerjs / CDNPlayer / videojs on any non-YouTube page or iframe.
    wrapPlayerConstructor('Playerjs');
    wrapPlayerConstructor('CDNPlayer');
    wrapPlayerConstructor('videojs');
    wrapHDRezkaSofObject();

    // 2. Neutralize VAST XML passed into DOMParser.prototype.parseFromString (works on ANY rotating ad domain!).
    const NativeDOMParser = window.DOMParser;
    if (NativeDOMParser && NativeDOMParser.prototype && typeof NativeDOMParser.prototype.parseFromString === 'function') {
      const origParseFromString = NativeDOMParser.prototype.parseFromString;
      NativeDOMParser.prototype.parseFromString = function sinkVastDOMParse(str, type) {
        if (state.enabled && typeof str === 'string' && looksLikeVastXml(str)) {
          reportBlocked(1, 'vast-dom');
          return origParseFromString.call(this, EMPTY_VAST_XML, type);
        }
        return origParseFromString.apply(this, arguments);
      };
    }

    // 3. Intercept VAST / VPAID / preroll fetch responses (both by URL AND by VAST XML body)
    //    plus HDRezka AJAX stream payloads.
    const nativeFetch = window.fetch;
    if (typeof nativeFetch === 'function') {
      window.fetch = function sinkStreamingFetch(input) {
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
          reportBlocked(1, 'vast-fetch');
          return Promise.resolve(
            new Response(EMPTY_VAST_XML, {
              status: 200,
              headers: { 'content-type': 'application/xml; charset=utf-8' },
            })
          );
        }

        const responsePromise = nativeFetch.apply(this, arguments);
        if (isHDRezkaAjaxUrl(url)) {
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

        // Domain-agnostic VAST XML body inspection (skip media/image/asset URLs for zero overhead)
        if (!isMediaStreamUrl(url)) {
          return responsePromise.then(async (response) => {
            try {
              const ct = ((response.headers && response.headers.get('content-type')) || '').toLowerCase();
              if (
                ct.includes('video/') ||
                ct.includes('audio/') ||
                ct.includes('image/') ||
                ct.includes('mpegurl') ||
                ct.includes('octet-stream')
              ) {
                return response;
              }
              if (ct.includes('xml') || ct.includes('text/plain') || isHDRezkaOrStreamingHost()) {
                const lenHeader = Number(response.headers && response.headers.get('content-length'));
                if (!Number.isFinite(lenHeader) || lenHeader <= 262144) {
                  const cloned = response.clone();
                  const text = await cloned.text();
                  if (looksLikeVastXml(text)) {
                    reportBlocked(1, 'vast-fetch-body');
                    return new Response(EMPTY_VAST_XML, {
                      status: 200,
                      headers: { 'content-type': 'application/xml; charset=utf-8' },
                    });
                  }
                }
              }
            } catch {
              /* ignore */
            }
            return response;
          });
        }

        return responsePromise;
      };
    }

    // 4. Intercept XMLHttpRequest (used by HDRezka jQuery $.post AND PlayerJS VAST loader):
    //    - Immediate EMPTY_VAST_XML for known VAST/preroll/ad URLs
    //    - Body-level VAST XML neutralization for ANY rotating third-party ad domain
    //    - Ad-config stripping for /ajax/get_cdn_series/ and /ajax/get_cdn_movie/
    const NativeXHR = window.XMLHttpRequest;
    if (typeof NativeXHR === 'function' && NativeXHR.prototype) {
      const XHRProto = NativeXHR.prototype;
      const origOpen = XHRProto.open;
      const origSend = XHRProto.send;
      const respTextDesc = Object.getOwnPropertyDescriptor(XHRProto, 'responseText');
      const respDesc = Object.getOwnPropertyDescriptor(XHRProto, 'response');
      const respXmlDesc = Object.getOwnPropertyDescriptor(XHRProto, 'responseXML');

      XHRProto.open = function sinkStreamingXHROpen(method, url) {
        this.__sinkStreamUrl = typeof url === 'string' ? url : String(url || '');
        this.__sinkStreamCleaned = undefined;
        return origOpen.apply(this, arguments);
      };

      const sanitizeXhrText = (xhr, raw) => {
        if (!state.enabled || typeof raw !== 'string') return raw;
        if (xhr.__sinkStreamCleaned !== undefined) return xhr.__sinkStreamCleaned;
        const url = xhr.__sinkStreamUrl || '';
        if (looksLikeVastXml(raw)) {
          reportBlocked(1, 'vast-xhr-body');
          xhr.__sinkStreamCleaned = EMPTY_VAST_XML;
          return EMPTY_VAST_XML;
        }
        if (isHDRezkaAjaxUrl(url) && raw.length > 2 && raw.trim().startsWith('{')) {
          try {
            const parsed = JSON.parse(raw);
            const cleaned = stripHDRezkaAjaxPayload(parsed);
            xhr.__sinkStreamCleaned = JSON.stringify(cleaned);
            return xhr.__sinkStreamCleaned;
          } catch {
            /* ignore */
          }
        }
        xhr.__sinkStreamCleaned = raw;
        return raw;
      };

      if (respTextDesc && typeof respTextDesc.get === 'function') {
        try {
          Object.defineProperty(XHRProto, 'responseText', {
            configurable: true,
            get() {
              const raw = respTextDesc.get.call(this);
              return sanitizeXhrText(this, raw);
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
              if (typeof raw === 'string') return sanitizeXhrText(this, raw);
              return raw;
            },
          });
        } catch {
          /* ignore */
        }
      }
      if (respXmlDesc && typeof respXmlDesc.get === 'function') {
        try {
          Object.defineProperty(XHRProto, 'responseXML', {
            configurable: true,
            get() {
              const doc = respXmlDesc.get.call(this);
              if (
                state.enabled &&
                doc &&
                doc.documentElement &&
                String(doc.documentElement.tagName || '').toUpperCase() === 'VAST'
              ) {
                reportBlocked(1, 'vast-xhr-xml');
                try {
                  return new NativeDOMParser().parseFromString(EMPTY_VAST_XML, 'application/xml');
                } catch {
                  return doc;
                }
              }
              return doc;
            },
          });
        } catch {
          /* ignore */
        }
      }

      XHRProto.send = function sinkStreamingXHRSend() {
        const url = this.__sinkStreamUrl || '';
        if (state.enabled && isVastOrPrerollUrl(url)) {
          reportBlocked(1, 'vast-xhr');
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
                  return new NativeDOMParser().parseFromString(EMPTY_VAST_XML, 'application/xml');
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

    // 5. On HDRezka / streaming pages (or embedded player iframes), also run DOM observer + skipper.
    if (!isHDRezkaOrStreamingHost() && window === window.top) return;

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
    }, 220);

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
    '[id*="adfox"]',
    '[class*="adfox"]',
    '.vast-blocker',
    '.vjs-ad-playing .vjs-ad-overlay',
    'iframe[src*="videoroll"]',
    'iframe[src*="advmaker"]',
    'iframe[src*="videonow"]',
    'iframe[src*="trafmag"]',
    'iframe[src*="admixer"]',
    'iframe[src*="franecki"]',
    'iframe[src*="bidgear"]',
    'iframe[src*="vast"]',
    'iframe[src*="preroll"]',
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
      restoreStreamingVideo(document.querySelector('#cdnplayer video, #player video, video'));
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
    looksLikeVastXml,
  };
})();
