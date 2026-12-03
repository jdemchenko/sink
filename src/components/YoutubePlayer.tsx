import { useEffect, useRef } from 'react'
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
const COLD_START_KICK_DELAYS_MS = [350, 900, 1800, 3200]

/**
 * Hidden/sheet YouTube IFrame controller.
 * Runaway protection: on error, backoff and advance at most EMBED_SKIP_CAP times.
 * Never appends recommendations to the queue.
 */
export function YoutubePlayer() {
  const {
    library,
    player,
    setPlaying,
    setPosition,
    registerYtSeek,
    updateTrackDuration,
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
  const embedHostRef = useRef<string>(PRIMARY_EMBED_HOST)
  const fallbackAttemptedVideoRef = useRef<string | null>(null)
  const skipFailuresRef = useRef(player.skipFailures)
  const skipNextRef = useRef(skipNext)
  const setPlayingRef = useRef(setPlaying)
  const reportEmbedErrorRef = useRef(reportEmbedError)
  const updateTrackDurationRef = useRef(updateTrackDuration)
  const track = player.currentTrackId ? library.tracks[player.currentTrackId] : null
  const trackIdRef = useRef<string | null>(track?.id ?? null)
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
  trackIdRef.current = track?.id ?? null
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
          // in-iframe media/button click (overcomes iOS mobile embed autoplay gate).
          if (st === -1 || st === 2 || st === 5) {
            resumeAttemptsRef.current += 1
            if (readyRef.current) {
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
      // YouTube's "confirm you are not a bot" interstitial often never fires onError —
      // the iframe just sits paused. Treat "wanted play but never PLAYING" as a soft fail.
      botWallTimer.current = window.setTimeout(() => {
        if (!mountedRef.current || sawPlayingRef.current || !wantPlayRef.current) return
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

    function destroyPlayerInstance() {
      readyRef.current = false
      videoIdRef.current = null
      loadedTrackIdRef.current = null
      try {
        playerRef.current?.destroy?.()
      } catch {
        /* ignore */
      }
      playerRef.current = null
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
      if (effectCancelled || !mountedRef.current) return

      if (!playerRef.current) {
        readyRef.current = false
        const initialVideoId = youtubeIdRef.current || undefined
        const initialTrackId = initialVideoId ? trackIdRef.current : null
        const initialAutoplay = wantPlayRef.current ? 1 : 0
        // Record initial videoId immediately so onReady does not tear down an in-progress
        // autoplay load with a redundant loadVideoById() call on cold start.
        videoIdRef.current = initialVideoId ?? null
        loadedTrackIdRef.current = initialTrackId
        if (initialAutoplay === 1) {
          kickNativeIframePlayback()
        }

        const instance = new window.YT.Player(hostRef.current, {
          width: '100%',
          height: '100%',
          host: embedHostRef.current,
          videoId: initialVideoId,
          playerVars: {
            autoplay: initialAutoplay,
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
                sawPlayingRef.current = true
                resumeAttemptsRef.current = 0
                clearBotWallTimer()
                try {
                  const dur = Number(playerRef.current?.getDuration?.()) || 0
                  if (dur > 0 && trackIdRef.current && trackDurationRef.current <= 0) {
                    updateTrackDurationRef.current(trackIdRef.current, dur)
                  }
                } catch {
                  /* ignore */
                }
                setPlayingRef.current(true)
                return
              }

              if (e.data === buffering) {
                // Still loading — keep waiting for PLAYING / bot-wall timeout.
                return
              }

              if (e.data === cued) {
                if (wantPlayRef.current && !sawPlayingRef.current && resumeAttemptsRef.current < 5) {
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
                // During iOS screen-lock / background / unlock transitions, WebKit can emit a
                // transient PAUSED state even while already playing. Never drop React isPlaying
                // (which would trigger pauseVideo() and hard-stop audio); nudge playback instead.
                if (wantPlayRef.current && guard?.isInBackgroundTransition?.()) {
                  if (resumeAttemptsRef.current < 6) {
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
                // loadVideoById often emits a transient PAUSED — don't drop isPlaying
                // or the next track sits idle until the user hits play again.
                if (wantPlayRef.current && !sawPlayingRef.current && resumeAttemptsRef.current < 5) {
                  resumeAttemptsRef.current += 1
                  try {
                    playerRef.current?.playVideo()
                  } catch {
                    /* ignore */
                  }
                  kickNativeIframePlayback()
                  return
                }
                if (wantPlayRef.current && !sawPlayingRef.current) {
                  // Likely bot-wall / consent interstitial — don't spin playVideo forever.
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
              clearBotWallTimer()
              const code = Number(e?.data ?? 0)
              const curVid = youtubeIdRef.current
              // Automatic in-app embed host fallback (youtube.com <-> youtube-nocookie.com)
              // before reporting failure — never forces leaving the app for YouTube.
              if (
                curVid &&
                fallbackAttemptedVideoRef.current !== curVid &&
                (code === 101 || code === 150 || code === 152 || code === 153 || code === 2)
              ) {
                fallbackAttemptedVideoRef.current = curVid
                embedHostRef.current =
                  embedHostRef.current === PRIMARY_EMBED_HOST
                    ? FALLBACK_EMBED_HOST
                    : PRIMARY_EMBED_HOST
                destroyPlayerInstance()
                void ensurePlayer()
                return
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
        videoIdRef.current = curYoutubeId
        loadedTrackIdRef.current = curTrackId
        fallbackAttemptedVideoRef.current = null
        resumeAttemptsRef.current = 0
        sawPlayingRef.current = false
        try {
          if (shouldPlay) {
            kickNativeIframePlayback()
            p.loadVideoById(curYoutubeId)
            armBotWallWatch()
          } else {
            p.cueVideoById(curYoutubeId)
            clearBotWallTimer()
          }
        } catch {
          /* ignore */
        }
        return
      }
      if (shouldPlay) {
        try {
          kickNativeIframePlayback()
          p.playVideo()
          if (!sawPlayingRef.current) armBotWallWatch()
        } catch {
          /* ignore */
        }
      } else {
        clearBotWallTimer()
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

  // Position poll
  useEffect(() => {
    if (!player.isPlaying) return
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
    }, 500)
    return () => window.clearInterval(id)
  }, [player.isPlaying, setPosition])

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
