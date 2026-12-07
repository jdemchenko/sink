import { useEffect, useRef } from 'react'
import { resolveEmbeddableYouTubeAlternative } from '../lib/api'
import { EMBED_SKIP_CAP, useApp } from '../lib/AppContext'

declare global {
  interface Window {
    YT?: any
    onYouTubeIframeAPIReady?: () => void
  }
}

/** Soft stall watchdog — long enough to avoid false fails on slow networks. */
const BOT_WALL_MS = 12000

let apiLoading: Promise<void> | null = null

function loadYoutubeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve()
  if (apiLoading) return apiLoading
  apiLoading = new Promise((resolve, reject) => {
    let settled = false
    const prev = window.onYouTubeIframeAPIReady
    const cleanup = () => {
      window.clearTimeout(timer)
    }
    const finishOk = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    const finishErr = (err: Error, tag?: HTMLScriptElement) => {
      if (settled) return
      settled = true
      cleanup()
      if (tag && tag.parentNode) tag.parentNode.removeChild(tag)
      apiLoading = null
      reject(err)
    }

    window.onYouTubeIframeAPIReady = () => {
      prev?.()
      finishOk()
    }

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src^="https://www.youtube.com/iframe_api"]',
    )
    const tag = existing ?? document.createElement('script')
    const timer = window.setTimeout(() => {
      if (window.YT?.Player) finishOk()
      else finishErr(new Error('YouTube IFrame API timeout'), existing ? undefined : tag)
    }, 8000)

    if (!existing) {
      tag.src = 'https://www.youtube.com/iframe_api'
      tag.async = true
      tag.onerror = () => finishErr(new Error('YouTube IFrame API load failed'), tag)
      document.head.appendChild(tag)
    } else if (window.YT?.Player) {
      finishOk()
    }
  })
  return apiLoading
}

const PRIMARY_EMBED_HOST = 'https://www.youtube.com'
const FALLBACK_EMBED_HOST = 'https://www.youtube-nocookie.com'
const COLD_START_KICK_DELAYS_MS = [220, 650, 1300, 2300, 3800]
const TRACK_SWITCH_PAUSE_GRACE_MS = 2600

/**
 * Hidden/sheet YouTube IFrame controller.
 * Runaway protection: on error, backoff and advance at most EMBED_SKIP_CAP times.
 * Never appends recommendations to the queue.
 */
export function YoutubePlayer() {
  const {
    library,
    player,
    lyricsTrackId,
    setPlaying,
    setPosition,
    registerYtSeek,
    updateTrackDuration,
    replaceTrackYoutubeMatch,
    reportEmbedError,
    skipNext,
  } = useApp()
  const hostRef = useRef<HTMLDivElement>(null)
  const playerRef = useRef<any>(null)
  const mountedRef = useRef(true)
  const readyRef = useRef(false)
  const videoIdRef = useRef<string | null>(null)
  const loadedTrackIdRef = useRef<string | null>(null)
  const failureTimer = useRef<number | null>(null)
  const botWallTimer = useRef<number | null>(null)
  const kickTimer = useRef<number | null>(null)
  const sawPlayingRef = useRef(false)
  const wantPlayRef = useRef(false)
  const resumeAttemptsRef = useRef(0)
  const trackSwitchAtRef = useRef(0)
  const reloadRetriedForVideoRef = useRef<string | null>(null)
  const playerErroredRef = useRef(false)
  const embedHostRef = useRef<string>(PRIMARY_EMBED_HOST)
  const fallbackAttemptedVideoRef = useRef<string | null>(null)
  const failedVideoIdsByTrackRef = useRef<Map<string, Set<string>>>(new Map())
  const resolvingAltForTrackRef = useRef<string | null>(null)
  const skipFailuresRef = useRef(player.skipFailures)
  const skipNextRef = useRef(skipNext)
  const setPlayingRef = useRef(setPlaying)
  const reportEmbedErrorRef = useRef(reportEmbedError)
  const updateTrackDurationRef = useRef(updateTrackDuration)
  const replaceTrackYoutubeMatchRef = useRef(replaceTrackYoutubeMatch)
  const track = player.currentTrackId ? library.tracks[player.currentTrackId] : null
  const trackIdRef = useRef<string | null>(track?.id ?? null)
  const trackTitleRef = useRef<string>(track?.title ?? '')
  const trackArtistRef = useRef<string>(track?.artist ?? '')
  const trackDurationRef = useRef<number>(track?.durationSec ?? 0)
  const youtubeId = track?.youtubeId
  // Only hard-block unmatched (no video). Prior embed_unavailable is device-local —
  // retry the embed so a friend's bot-check doesn't kill playback forever.
  const embedBlocked = !youtubeId || track?.matchStatus === 'unmatched'
  const youtubeIdRef = useRef<string | null>(youtubeId ?? null)
  const embedBlockedRef = useRef<boolean>(embedBlocked)

  wantPlayRef.current = player.isPlaying
  skipFailuresRef.current = player.skipFailures
  skipNextRef.current = skipNext
  setPlayingRef.current = setPlaying
  reportEmbedErrorRef.current = reportEmbedError
  updateTrackDurationRef.current = updateTrackDuration
  replaceTrackYoutubeMatchRef.current = replaceTrackYoutubeMatch
  trackIdRef.current = track?.id ?? null
  trackTitleRef.current = track?.title ?? ''
  trackArtistRef.current = track?.artist ?? ''
  trackDurationRef.current = track?.durationSec ?? 0
  youtubeIdRef.current = youtubeId ?? null
  embedBlockedRef.current = embedBlocked

  useEffect(() => {
    mountedRef.current = true
    // Pre-load YouTube IFrame API immediately on app mount so cold-start playback doesn't wait
    // for script download when the user opens the player and taps Play.
    void loadYoutubeApi().catch(() => {})
    return () => {
      mountedRef.current = false
      if (failureTimer.current) window.clearTimeout(failureTimer.current)
      if (botWallTimer.current) window.clearTimeout(botWallTimer.current)
      if (kickTimer.current) window.clearTimeout(kickTimer.current)
    }
  }, [])

  // Bridge PlayerChrome scrubber → IFrame API seekTo (allowSeekAhead=true).
  useEffect(() => {
    registerYtSeek((sec) => {
      const p = playerRef.current
      if (!p?.seekTo) return
      try {
        const dur = Number(p.getDuration?.()) || 0
        const target = dur > 0 ? Math.min(Math.max(0, sec), Math.max(0, dur - 0.05)) : Math.max(0, sec)
        p.seekTo(target, true)
      } catch {
        /* ignore */
      }
    })
    return () => registerYtSeek(null)
  }, [registerYtSeek])

  useEffect(() => {
    let effectCancelled = false

    function clearFailureTimer() {
      if (failureTimer.current) {
        window.clearTimeout(failureTimer.current)
        failureTimer.current = null
      }
    }

    function clearBotWallTimer() {
      if (botWallTimer.current) {
        window.clearTimeout(botWallTimer.current)
        botWallTimer.current = null
      }
      if (kickTimer.current) {
        window.clearTimeout(kickTimer.current)
        kickTimer.current = null
      }
    }

    function ensureUnmuted(playerInstance: any) {
      if (!playerInstance) return
      try {
        if (typeof playerInstance.isMuted === 'function') {
          if (playerInstance.isMuted()) {
            playerInstance.unMute?.()
          }
        } else {
          playerInstance.unMute?.()
        }
        if (typeof playerInstance.getVolume === 'function') {
          const vol = Number(playerInstance.getVolume())
          if (!Number.isFinite(vol) || vol <= 0) {
            playerInstance.setVolume?.(100)
          }
        }
      } catch {
        /* ignore */
      }
    }

    function armNativeTrackSwitch() {
      const guard = (window as unknown as Record<string, any>).__sinkBrowserMediaGuard
      guard?.armTrackSwitchPlayback?.()
    }

    function ensureNativeAudiblePlayback() {
      const guard = (window as unknown as Record<string, any>).__sinkBrowserMediaGuard
      guard?.ensureAudiblePlayback?.()
    }

    function kickNativeIframePlayback() {
      const guard = (window as unknown as Record<string, any>).__sinkBrowserMediaGuard
      guard?.armTrackSwitchPlayback?.()
      guard?.kickIframePlay?.()
    }

    function scheduleColdStartKick(attemptIdx = 0) {
      if (kickTimer.current) window.clearTimeout(kickTimer.current)
      if (attemptIdx >= COLD_START_KICK_DELAYS_MS.length) return
      const delay = COLD_START_KICK_DELAYS_MS[attemptIdx]!
      kickTimer.current = window.setTimeout(() => {
        kickTimer.current = null
        if (!mountedRef.current || sawPlayingRef.current || !wantPlayRef.current) return
        const p = playerRef.current
        if (!p) return
        try {
          const st =
            readyRef.current && typeof p.getPlayerState === 'function' ? p.getPlayerState() : -1
          // -1 = unstarted, 2 = paused, 5 = cued: kick both IFrame API playVideo() and
          // in-iframe media/movie_player play (overcomes iOS mobile embed autoplay gate).
          if (st === -1 || st === 2 || st === 5) {
            resumeAttemptsRef.current += 1
            const curVid = youtubeIdRef.current
            // If loadVideoById stalled in UNSTARTED/CUED on iOS WKWebView, re-issue loadVideoById
            // once at ~1.3s and rebuild the YT.Player cleanly at ~2.3s (matching manual Play retry).
            if (
              attemptIdx === 2 &&
              readyRef.current &&
              curVid &&
              (st === -1 || st === 5) &&
              reloadRetriedForVideoRef.current !== curVid &&
              typeof p.loadVideoById === 'function'
            ) {
              reloadRetriedForVideoRef.current = curVid
              trackSwitchAtRef.current = Date.now()
              p.loadVideoById(curVid)
              kickNativeIframePlayback()
              scheduleColdStartKick(attemptIdx + 1)
              return
            }
            if (attemptIdx === 3 && st === -1 && curVid) {
              destroyPlayerInstance()
              void ensurePlayer()
              return
            }
            if (readyRef.current) {
              ensureUnmuted(p)
              p.playVideo?.()
            }
            kickNativeIframePlayback()
            scheduleColdStartKick(attemptIdx + 1)
          } else if (st === 3) {
            // Buffering — re-check later in case it stalls back into paused/cued.
            scheduleColdStartKick(attemptIdx + 1)
          }
        } catch {
          kickNativeIframePlayback()
          scheduleColdStartKick(attemptIdx + 1)
        }
      }, delay)
    }

    function armBotWallWatch() {
      clearBotWallTimer()
      sawPlayingRef.current = false
      scheduleColdStartKick(0)
      // YouTube's "confirm you are not a bot" or restricted-embed interstitial sometimes never
      // fires onError — the iframe just sits paused. Try an embeddable alternative first before
      // surfacing the error banner.
      botWallTimer.current = window.setTimeout(() => {
        if (!mountedRef.current || sawPlayingRef.current || !wantPlayRef.current) return
        const curVid = youtubeIdRef.current
        const curTrackId = trackIdRef.current
        if (curVid && curTrackId && tryResolveAlternativeEmbed(curVid, curTrackId)) {
          return
        }
        reportEmbedErrorRef.current(
          'Плеер не получил поток от YouTube — нажмите «Повтор» или переключите трек',
        )
      }, BOT_WALL_MS)
    }

    function configureIframeAttributes(playerInstance: any) {
      try {
        const iframe = playerInstance?.getIframe?.() as HTMLIFrameElement | null | undefined
        if (!iframe) return
        iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen')
        iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin')
        iframe.setAttribute('playsinline', '1')
      } catch {
        /* ignore */
      }
    }

    function hydrateDurationIfNeeded(playerInstance: any) {
      try {
        const dur = Number(playerInstance?.getDuration?.()) || 0
        if (dur > 0 && trackIdRef.current && trackDurationRef.current <= 0) {
          updateTrackDurationRef.current(trackIdRef.current, dur)
        }
      } catch {
        /* ignore */
      }
    }

    function destroyPlayerInstance() {
      clearBotWallTimer()
      clearFailureTimer()
      readyRef.current = false
      playerErroredRef.current = false
      videoIdRef.current = null
      loadedTrackIdRef.current = null
      try {
        playerRef.current?.destroy?.()
      } catch {
        /* ignore */
      }
      playerRef.current = null
      if (hostRef.current) {
        hostRef.current.innerHTML = ''
      }
    }

    function tryResolveAlternativeEmbed(failedVideoId: string, curTrackId: string): boolean {
      const title = trackTitleRef.current.trim()
      if (!title || !curTrackId) return false
      if (resolvingAltForTrackRef.current === curTrackId) return true

      let failedSet = failedVideoIdsByTrackRef.current.get(curTrackId)
      if (!failedSet) {
        failedSet = new Set<string>()
        failedVideoIdsByTrackRef.current.set(curTrackId, failedSet)
      }
      failedSet.add(failedVideoId)
      // Cap automatic alternative searches per track at 2 to prevent loops.
      if (failedSet.size > 3) return false

      resolvingAltForTrackRef.current = curTrackId
      const excludeList = Array.from(failedSet)
      const artist = trackArtistRef.current.trim()

      void resolveEmbeddableYouTubeAlternative({
        videoId: failedVideoId,
        title,
        artist,
        excludeVideoIds: excludeList,
      }).then((alt) => {
        if (resolvingAltForTrackRef.current === curTrackId) {
          resolvingAltForTrackRef.current = null
        }
        if (!mountedRef.current || trackIdRef.current !== curTrackId) return
        const isAgeRestricted = Boolean(alt?.ageRestricted)
        // If user is signed into YouTube in-app and this video is 18+ / age-restricted,
        // play the original video directly through the signed-in first-party in-app YouTube player!
        const sinkExt = (window as unknown as Record<string, any>).__sinkExtension
        if (isAgeRestricted && sinkExt?.requestYouTubeAccountPlayback) {
          const handledBySignedInAccount = Boolean(
            sinkExt.requestYouTubeAccountPlayback(curTrackId, failedVideoId, true),
          )
          if (handledBySignedInAccount) {
            clearFailureTimer()
            clearBotWallTimer()
            destroyPlayerInstance()
            return
          }
        }
        if (alt && alt.ok && alt.youtubeVideoId && !failedSet!.has(alt.youtubeVideoId)) {
          embedHostRef.current = PRIMARY_EMBED_HOST
          fallbackAttemptedVideoRef.current = null
          destroyPlayerInstance()
          replaceTrackYoutubeMatchRef.current(curTrackId, {
            youtubeId: alt.youtubeVideoId,
            youtubeTitle: alt.youtubeTitle,
            durationSec: alt.durationSec,
            artworkUrl: alt.artworkUrl,
            matchNote: 'Встраиваемая версия на YouTube',
          })
          return
        }
        // If no embeddable alternative exists, still let a signed-in in-app YouTube account
        // play the video directly before giving up.
        if (sinkExt?.requestYouTubeAccountPlayback) {
          const handledBySignedInAccount = Boolean(
            sinkExt.requestYouTubeAccountPlayback(curTrackId, failedVideoId, isAgeRestricted),
          )
          if (handledBySignedInAccount) {
            clearFailureTimer()
            clearBotWallTimer()
            destroyPlayerInstance()
            return
          }
        }
        if (isAgeRestricted) {
          reportEmbedErrorRef.current(
            'Трек 18+ — войдите в аккаунт YouTube прямо в плеере, чтобы слушать внутри приложения',
            { stopHere: true },
          )
          return
        }
        handleEmbedFail()
      })
      return true
    }

    async function ensurePlayer() {
      if (!hostRef.current || embedBlockedRef.current) return
      try {
        await loadYoutubeApi()
      } catch {
        if (!effectCancelled && mountedRef.current && wantPlayRef.current) {
          handleEmbedFail()
        }
        return
      }
      if (effectCancelled || !mountedRef.current || !hostRef.current) return

      if (!playerRef.current) {
        readyRef.current = false
        const initialVideoId = youtubeIdRef.current || undefined
        const initialTrackId = initialVideoId ? trackIdRef.current : null
        const initialAutoplay = wantPlayRef.current ? 1 : 0
        // Record initial videoId immediately so onReady does not tear down an in-progress
        // autoplay load with a redundant loadVideoById() call on cold start.
        videoIdRef.current = initialVideoId ?? null
        loadedTrackIdRef.current = initialTrackId
        trackSwitchAtRef.current = initialAutoplay === 1 ? Date.now() : 0
        if (initialAutoplay === 1) {
          armNativeTrackSwitch()
        }

        // Always mount YT.Player into a fresh child node inside hostRef so YT's DOM
        // replacement (div -> iframe) never detaches hostRef itself on rebuild/fallback.
        hostRef.current.innerHTML = ''
        const mountEl = document.createElement('div')
        mountEl.className = 'yt-player-host__el'
        hostRef.current.appendChild(mountEl)

        const instance = new window.YT.Player(mountEl, {
          width: '100%',
          height: '100%',
          host: embedHostRef.current,
          videoId: initialVideoId,
          playerVars: {
            autoplay: initialAutoplay,
            mute: 0,
            enablejsapi: 1,
            controls: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            iv_load_policy: 3,
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              if (playerRef.current !== instance) return
              readyRef.current = true
              configureIframeAttributes(instance)
              ensureUnmuted(instance)
              hydrateDurationIfNeeded(instance)
              syncPlayback()
            },
            onStateChange: (e: any) => {
              if (playerRef.current !== instance) return
              const YT = window.YT?.PlayerState
              const playing = YT?.PLAYING ?? 1
              const paused = YT?.PAUSED ?? 2
              const ended = YT?.ENDED ?? 0
              const buffering = YT?.BUFFERING ?? 3
              const cued = YT?.CUED ?? 5

              if (e.data === playing) {
                // Ignore stale PLAYING events still belonging to the outgoing video right after
                // loadVideoById() — accepting them early cancels autoplay kicks and lets the
                // incoming video's initial PAUSED event flip React isPlaying to false.
                const loadedVid =
                  typeof playerRef.current?.getVideoData === 'function'
                    ? playerRef.current.getVideoData()?.video_id
                    : undefined
                if (loadedVid && youtubeIdRef.current && loadedVid !== youtubeIdRef.current) {
                  return
                }
                playerErroredRef.current = false
                sawPlayingRef.current = true
                resumeAttemptsRef.current = 0
                reloadRetriedForVideoRef.current = null
                clearBotWallTimer()
                clearFailureTimer()
                ensureUnmuted(playerRef.current)
                ensureNativeAudiblePlayback()
                hydrateDurationIfNeeded(playerRef.current)
                setPlayingRef.current(true)
                return
              }

              if (e.data === buffering) {
                hydrateDurationIfNeeded(playerRef.current)
                // Still loading — keep waiting for PLAYING / bot-wall timeout.
                return
              }

              if (e.data === cued) {
                hydrateDurationIfNeeded(playerRef.current)
                if (wantPlayRef.current && !sawPlayingRef.current && resumeAttemptsRef.current < 8) {
                  resumeAttemptsRef.current += 1
                  try {
                    playerRef.current?.playVideo()
                  } catch {
                    /* ignore */
                  }
                  kickNativeIframePlayback()
                }
                return
              }

              if (e.data === paused) {
                const guard = (window as unknown as Record<string, any>).__sinkBrowserMediaGuard
                const explicitPause = Boolean(guard?.isExplicitUserPause?.())
                const inBackgroundLock = Boolean(
                  guard?.isInBackgroundTransition?.() || guard?.isInBackgroundLock?.(),
                )
                const inRecentTrackSwitch =
                  trackSwitchAtRef.current > 0 &&
                  Date.now() - trackSwitchAtRef.current < TRACK_SWITCH_PAUSE_GRACE_MS
                // During iOS screen-lock / background / unlock transitions, WebKit can emit
                // PAUSED even while the user never tapped Pause. Never drop React isPlaying
                // (which would trigger markUserPause() + pauseVideo() and hard-stop audio);
                // nudge playback instead until either playing resumes or user explicitly pauses.
                if (wantPlayRef.current && !explicitPause && inBackgroundLock) {
                  if (resumeAttemptsRef.current < 10) {
                    resumeAttemptsRef.current += 1
                    try {
                      playerRef.current?.playVideo()
                    } catch {
                      /* ignore */
                    }
                    guard?.resumeAfterBackground?.()
                  }
                  return
                }
                // loadVideoById often emits a transient PAUSED (even briefly after PLAYING on iOS
                // WKWebView) — don't drop isPlaying or the next track stalls until a 2nd Play tap.
                if (wantPlayRef.current && !explicitPause && (!sawPlayingRef.current || inRecentTrackSwitch)) {
                  if (resumeAttemptsRef.current < 8) {
                    resumeAttemptsRef.current += 1
                    try {
                      playerRef.current?.playVideo()
                    } catch {
                      /* ignore */
                    }
                    kickNativeIframePlayback()
                  }
                  return
                }
                setPlayingRef.current(false)
                return
              }

              if (e.data === ended) {
                clearBotWallTimer()
                const guard = (window as unknown as Record<string, any>).__sinkBrowserMediaGuard
                guard?.armTrackSwitchPlayback?.()
                skipNextRef.current({ autoAdvance: true })
              }
            },
            onError: (e: any) => {
              if (playerRef.current !== instance) return
              playerErroredRef.current = true
              clearBotWallTimer()
              clearFailureTimer()
              const code = Number(e?.data ?? 0)
              const curVid = youtubeIdRef.current
              const curTrackId = trackIdRef.current
              const isEmbedRecoverable =
                code === 101 || code === 150 || code === 152 || code === 153 || code === 100 || code === 2 || code === 5
              // Step 1: Automatic in-app embed host fallback (youtube.com <-> youtube-nocookie.com)
              // before trying an alternative video — never forces leaving the app for YouTube.
              // Skip youtube-nocookie.com when user is signed into YouTube in-app since nocookie strips auth cookies.
              const signedInYT = Boolean((window as unknown as Record<string, any>).__sinkYouTubeAccountSignedIn)
              if (!signedInYT && curVid && fallbackAttemptedVideoRef.current !== curVid && isEmbedRecoverable) {
                fallbackAttemptedVideoRef.current = curVid
                embedHostRef.current =
                  embedHostRef.current === PRIMARY_EMBED_HOST
                    ? FALLBACK_EMBED_HOST
                    : PRIMARY_EMBED_HOST
                destroyPlayerInstance()
                void ensurePlayer()
                return
              }
              // Step 2: If both embed hosts reject this videoId (e.g. Content-ID / uploader disabled
              // embedding on a music reupload), resolve an embeddable alternative in-app via the
              // local embedded server and persist the working videoId automatically.
              if (curVid && curTrackId && isEmbedRecoverable) {
                if (tryResolveAlternativeEmbed(curVid, curTrackId)) {
                  return
                }
              }
              handleEmbedFail()
            },
          },
        })
        playerRef.current = instance
        configureIframeAttributes(instance)
        if (initialAutoplay === 1) {
          armBotWallWatch()
        }
      } else {
        syncPlayback()
      }
    }

    function syncPlayback() {
      const p = playerRef.current
      const curYoutubeId = youtubeIdRef.current
      const curTrackId = trackIdRef.current
      const shouldPlay = wantPlayRef.current
      if (!p || !readyRef.current || !curYoutubeId || embedBlockedRef.current) return
      const trackSwitched =
        videoIdRef.current !== curYoutubeId || loadedTrackIdRef.current !== curTrackId
      if (trackSwitched) {
        clearFailureTimer()
        clearBotWallTimer()
        fallbackAttemptedVideoRef.current = null
        reloadRetriedForVideoRef.current = null
        resumeAttemptsRef.current = 0
        sawPlayingRef.current = false
        trackSwitchAtRef.current = shouldPlay ? Date.now() : 0
        // If the previous YT.Player instance entered an error state, destroy and rebuild cleanly
        // so loadVideoById cannot silently stall on a broken iframe.
        if (playerErroredRef.current || typeof p.loadVideoById !== 'function') {
          destroyPlayerInstance()
          void ensurePlayer()
          return
        }
        videoIdRef.current = curYoutubeId
        loadedTrackIdRef.current = curTrackId
        try {
          if (shouldPlay) {
            armNativeTrackSwitch()
            ensureUnmuted(p)
            p.loadVideoById(curYoutubeId)
            armBotWallWatch()
          } else {
            p.cueVideoById(curYoutubeId)
          }
        } catch {
          destroyPlayerInstance()
          void ensurePlayer()
        }
        return
      }
      if (shouldPlay) {
        clearFailureTimer()
        try {
          const st = typeof p.getPlayerState === 'function' ? p.getPlayerState() : -1
          // When user taps Play on a track stuck in UNSTARTED (-1) or after an earlier error,
          // rebuild the player instance cleanly instead of calling a no-op playVideo().
          if (playerErroredRef.current || (!sawPlayingRef.current && st === -1 && resumeAttemptsRef.current > 0)) {
            fallbackAttemptedVideoRef.current = null
            destroyPlayerInstance()
            void ensurePlayer()
            return
          }
          armNativeTrackSwitch()
          ensureUnmuted(p)
          p.playVideo()
          ensureNativeAudiblePlayback()
          if (!sawPlayingRef.current) armBotWallWatch()
        } catch {
          destroyPlayerInstance()
          void ensurePlayer()
        }
      } else {
        clearBotWallTimer()
        clearFailureTimer()
        trackSwitchAtRef.current = 0
        try {
          const guard = (window as unknown as Record<string, any>).__sinkBrowserMediaGuard
          guard?.markUserPause?.()
          p.pauseVideo()
        } catch {
          /* ignore */
        }
      }
    }

    function handleEmbedFail() {
      const failures = skipFailuresRef.current
      const delay = Math.min(4000, 400 * 2 ** Math.min(failures, 3))
      if (failureTimer.current) window.clearTimeout(failureTimer.current)
      failureTimer.current = window.setTimeout(() => {
        if (!mountedRef.current) return
        reportEmbedErrorRef.current(
          'Не удалось запустить трек во встроенном плеере — нажмите «Повтор» или переключите трек',
        )
      }, delay)
    }

    if (youtubeId && !embedBlocked) {
      void ensurePlayer()
    }

    return () => {
      effectCancelled = true
    }
  }, [player.currentTrackId, youtubeId, player.isPlaying, player.skipFailures, embedBlocked])

  // Position poll — tighter cadence while karaoke sheet is open for smooth line highlight.
  const karaokeActive = Boolean(lyricsTrackId)
  useEffect(() => {
    if (!player.isPlaying) return
    const intervalMs = karaokeActive ? 150 : 500
    const id = window.setInterval(() => {
      const p = playerRef.current
      if (!p?.getCurrentTime) return
      try {
        setPosition(Number(p.getCurrentTime()) || 0)
        const dur = Number(p.getDuration?.()) || 0
        if (dur > 0 && trackIdRef.current && trackDurationRef.current <= 0) {
          updateTrackDurationRef.current(trackIdRef.current, dur)
        }
      } catch {
        /* ignore */
      }
    }, intervalMs)
    return () => window.clearInterval(id)
  }, [player.isPlaying, karaokeActive, setPosition])

  // Cap guard — if somehow still advancing, hard stop
  useEffect(() => {
    if (player.skipFailures > EMBED_SKIP_CAP && player.isPlaying) {
      setPlaying(false)
    }
  }, [player.skipFailures, player.isPlaying, setPlaying])

  // Keep the iframe mounted even when the dock is closed so the next track can
  // keep playing; visibility is handled by `.yt-dock` CSS, not the HTML hidden attr.
  return (
    <div className="yt-player-host">
      <div ref={hostRef} className="yt-player-host__el" />
    </div>
  )
}
