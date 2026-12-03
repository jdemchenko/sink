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
  apiLoading = new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      prev?.()
      resolve()
    }
    const tag = document.createElement('script')
    tag.src = 'https://www.youtube.com/iframe_api'
    document.head.appendChild(tag)
  })
  return apiLoading
}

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

    function scheduleColdStartKick() {
      if (kickTimer.current) window.clearTimeout(kickTimer.current)
      kickTimer.current = window.setTimeout(() => {
        kickTimer.current = null
        if (!mountedRef.current || sawPlayingRef.current || !wantPlayRef.current || !readyRef.current) return
        const p = playerRef.current
        if (!p) return
        try {
          const st = typeof p.getPlayerState === 'function' ? p.getPlayerState() : -1
          // -1 = unstarted, 2 = paused, 5 = cued: kick playVideo() on iOS cold-start or track-switch race.
          if ((st === -1 || st === 2 || st === 5) && resumeAttemptsRef.current < 3) {
            resumeAttemptsRef.current += 1
            p.playVideo?.()
            scheduleColdStartKick()
          }
        } catch {
          /* ignore */
        }
      }, 450)
    }

    function armBotWallWatch() {
      clearBotWallTimer()
      sawPlayingRef.current = false
      scheduleColdStartKick()
      // YouTube's "confirm you are not a bot" interstitial often never fires onError —
      // the iframe just sits paused. Treat "wanted play but never PLAYING" as a soft fail.
      botWallTimer.current = window.setTimeout(() => {
        if (!mountedRef.current || sawPlayingRef.current || !wantPlayRef.current) return
        reportEmbedErrorRef.current(
          'YouTube на этом устройстве просит проверку (не бот / cookies) — это не библиотека Sink. Открой на YouTube или войди в Google здесь',
        )
      }, BOT_WALL_MS)
    }

    async function ensurePlayer() {
      if (!hostRef.current || embedBlockedRef.current) return
      await loadYoutubeApi()
      if (effectCancelled || !mountedRef.current) return

      if (!playerRef.current) {
        readyRef.current = false
        const initialVideoId = youtubeIdRef.current || undefined
        const initialAutoplay = wantPlayRef.current ? 1 : 0
        playerRef.current = new window.YT.Player(hostRef.current, {
          width: '100%',
          height: '100%',
          host: 'https://www.youtube-nocookie.com',
          videoId: initialVideoId,
          playerVars: {
            autoplay: initialAutoplay,
            controls: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              readyRef.current = true
              syncPlayback()
            },
            onStateChange: (e: any) => {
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
                if (wantPlayRef.current && !sawPlayingRef.current && resumeAttemptsRef.current < 3) {
                  resumeAttemptsRef.current += 1
                  try {
                    playerRef.current?.playVideo()
                  } catch {
                    /* ignore */
                  }
                }
                return
              }

              if (e.data === paused) {
                // loadVideoById often emits a transient PAUSED — don't drop isPlaying
                // or the next track sits idle until the user hits play again.
                if (wantPlayRef.current && !sawPlayingRef.current && resumeAttemptsRef.current < 3) {
                  resumeAttemptsRef.current += 1
                  try {
                    playerRef.current?.playVideo()
                  } catch {
                    /* ignore */
                  }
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
            onError: () => {
              clearBotWallTimer()
              handleEmbedFail()
            },
          },
        })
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
        resumeAttemptsRef.current = 0
        sawPlayingRef.current = false
        try {
          if (shouldPlay) {
            const guard = (window as unknown as Record<string, any>).__sinkBrowserMediaGuard
            guard?.armTrackSwitchPlayback?.()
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
          p.playVideo()
          if (!sawPlayingRef.current) armBotWallWatch()
        } catch {
          /* ignore */
        }
      } else {
        clearBotWallTimer()
        try {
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
          'Не удалось встроить видео YouTube на этом устройстве — не библиотека Sink',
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
