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
/** Retries for iOS/Safari when playVideo runs after the tap gesture stack ends. */
const COLD_START_KICK_DELAYS_MS = [220, 650, 1300, 2300]
/** Ignore transient PAUSED right after loadVideoById so React isPlaying stays true. */
const TRACK_SWITCH_PAUSE_GRACE_MS = 2600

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
    lyricsTrackId,
    setPlaying,
    setPosition,
    registerYtSeek,
    reportEmbedError,
    skipNext,
  } = useApp()
  const hostRef = useRef<HTMLDivElement>(null)
  const playerRef = useRef<any>(null)
  const readyRef = useRef(false)
  const videoIdRef = useRef<string | null>(null)
  const failureTimer = useRef<number | null>(null)
  const botWallTimer = useRef<number | null>(null)
  const kickTimer = useRef<number | null>(null)
  const sawPlayingRef = useRef(false)
  const wantPlayRef = useRef(false)
  const resumeAttemptsRef = useRef(0)
  const trackSwitchAtRef = useRef(0)
  const skipNextRef = useRef(skipNext)
  const setPlayingRef = useRef(setPlaying)
  const reportEmbedErrorRef = useRef(reportEmbedError)
  const track = player.currentTrackId ? library.tracks[player.currentTrackId] : null
  const youtubeId = track?.youtubeId
  // Only hard-block unmatched (no video). Prior embed_unavailable is device-local —
  // retry the embed so a friend's bot-check doesn't kill playback forever.
  const embedBlocked = !youtubeId || track?.matchStatus === 'unmatched'

  wantPlayRef.current = player.isPlaying
  skipNextRef.current = skipNext
  setPlayingRef.current = setPlaying
  reportEmbedErrorRef.current = reportEmbedError

  // Pre-load IFrame API on mount so the first track tap does not await script download
  // after the user-gesture stack has already ended (common iOS Safari double-tap symptom).
  useEffect(() => {
    void loadYoutubeApi().catch(() => {})
    return () => {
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
    let cancelled = false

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
        if (typeof playerInstance.isMuted === 'function' && playerInstance.isMuted()) {
          playerInstance.unMute?.()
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

    function configureIframeAttributes(playerInstance: any) {
      try {
        const iframe = playerInstance?.getIframe?.() as HTMLIFrameElement | null | undefined
        if (!iframe) return
        iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen')
        iframe.setAttribute('playsinline', '1')
      } catch {
        /* ignore */
      }
    }

    /** Optional hook for Sink Browser (PR #16); no-op on plain Safari/web. */
    function armNativeTrackSwitch() {
      const guard = (window as unknown as Record<string, any>).__sinkBrowserMediaGuard
      guard?.armTrackSwitchPlayback?.()
    }

    function scheduleColdStartKick(attemptIdx = 0) {
      if (kickTimer.current) window.clearTimeout(kickTimer.current)
      if (attemptIdx >= COLD_START_KICK_DELAYS_MS.length) return
      const delay = COLD_START_KICK_DELAYS_MS[attemptIdx]!
      kickTimer.current = window.setTimeout(() => {
        kickTimer.current = null
        if (cancelled || sawPlayingRef.current || !wantPlayRef.current) return
        const p = playerRef.current
        if (!p) return
        try {
          const st =
            readyRef.current && typeof p.getPlayerState === 'function' ? p.getPlayerState() : -1
          // -1 unstarted, 2 paused, 5 cued — re-issue playVideo after the gesture stack.
          if (st === -1 || st === 2 || st === 5) {
            resumeAttemptsRef.current += 1
            if (readyRef.current) {
              ensureUnmuted(p)
              p.playVideo?.()
            }
            const guard = (window as unknown as Record<string, any>).__sinkBrowserMediaGuard
            guard?.kickIframePlay?.()
            scheduleColdStartKick(attemptIdx + 1)
          } else if (st === 3) {
            scheduleColdStartKick(attemptIdx + 1)
          }
        } catch {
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
        if (cancelled || sawPlayingRef.current || !wantPlayRef.current) return
        reportEmbedErrorRef.current(
          'YouTube на этом устройстве просит проверку (не бот / cookies) — это не библиотека Sink. Открой на YouTube или войди в Google здесь',
        )
      }, BOT_WALL_MS)
    }

    async function ensurePlayer() {
      if (!hostRef.current || embedBlocked) return
      await loadYoutubeApi()
      if (cancelled) return

      if (!playerRef.current) {
        readyRef.current = false
        const initialVideoId = youtubeId || undefined
        const initialAutoplay = wantPlayRef.current ? 1 : 0
        // Record videoId before onReady so syncPlayback does not reload the cold autoplay.
        videoIdRef.current = initialVideoId ?? null
        trackSwitchAtRef.current = initialAutoplay === 1 ? Date.now() : 0
        if (initialAutoplay === 1) {
          armNativeTrackSwitch()
        }

        playerRef.current = new window.YT.Player(hostRef.current, {
          width: '100%',
          height: '100%',
          host: 'https://www.youtube-nocookie.com',
          videoId: initialVideoId,
          playerVars: {
            // Cold create with autoplay:1 when the tap already set isPlaying — otherwise
            // loadVideoById/playVideo run only from useEffect after the gesture ended (iOS
            // then needs a second tap). Compatible with Sink Browser kicks in PR #16.
            autoplay: initialAutoplay,
            mute: 0,
            controls: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              readyRef.current = true
              configureIframeAttributes(playerRef.current)
              ensureUnmuted(playerRef.current)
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
                ensureUnmuted(playerRef.current)
                setPlayingRef.current(true)
                return
              }

              if (e.data === buffering) {
                // Still loading — keep waiting for PLAYING / bot-wall timeout.
                return
              }

              if (e.data === cued) {
                if (wantPlayRef.current && !sawPlayingRef.current && resumeAttemptsRef.current < 6) {
                  resumeAttemptsRef.current += 1
                  try {
                    ensureUnmuted(playerRef.current)
                    playerRef.current?.playVideo()
                  } catch {
                    /* ignore */
                  }
                }
                return
              }

              if (e.data === paused) {
                const inRecentTrackSwitch =
                  trackSwitchAtRef.current > 0 &&
                  Date.now() - trackSwitchAtRef.current < TRACK_SWITCH_PAUSE_GRACE_MS
                // loadVideoById often emits a transient PAUSED — don't drop isPlaying
                // or the next track sits idle until the user hits play again.
                if (
                  wantPlayRef.current &&
                  (!sawPlayingRef.current || inRecentTrackSwitch) &&
                  resumeAttemptsRef.current < 6
                ) {
                  resumeAttemptsRef.current += 1
                  try {
                    ensureUnmuted(playerRef.current)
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
                // Keep Sink Browser auto-advance path intact when the media guard is present.
                const guard = (window as unknown as Record<string, any>).__sinkBrowserMediaGuard
                guard?.armTrackSwitchPlayback?.()
                skipNextRef.current()
              }
            },
            onError: () => {
              clearBotWallTimer()
              handleEmbedFail()
            },
          },
        })
        configureIframeAttributes(playerRef.current)
        if (initialAutoplay === 1) {
          armBotWallWatch()
        }
      } else {
        syncPlayback()
      }
    }

    function syncPlayback() {
      const p = playerRef.current
      if (!p || !youtubeId || embedBlocked) return
      if (videoIdRef.current !== youtubeId) {
        videoIdRef.current = youtubeId
        resumeAttemptsRef.current = 0
        sawPlayingRef.current = false
        trackSwitchAtRef.current = player.isPlaying ? Date.now() : 0
        try {
          if (player.isPlaying) {
            armNativeTrackSwitch()
            ensureUnmuted(p)
            p.loadVideoById(youtubeId)
            armBotWallWatch()
          } else {
            p.cueVideoById(youtubeId)
            clearBotWallTimer()
          }
        } catch {
          /* ignore */
        }
        return
      }
      if (player.isPlaying) {
        try {
          armNativeTrackSwitch()
          ensureUnmuted(p)
          p.playVideo()
          if (!sawPlayingRef.current) armBotWallWatch()
        } catch {
          /* ignore */
        }
      } else {
        clearBotWallTimer()
        trackSwitchAtRef.current = 0
        try {
          p.pauseVideo()
        } catch {
          /* ignore */
        }
      }
    }

    function handleEmbedFail() {
      const failures = player.skipFailures
      const delay = Math.min(4000, 400 * 2 ** Math.min(failures, 3))
      if (failureTimer.current) window.clearTimeout(failureTimer.current)
      failureTimer.current = window.setTimeout(() => {
        reportEmbedErrorRef.current(
          'Не удалось встроить видео YouTube на этом устройстве — не библиотека Sink',
        )
      }, delay)
    }

    if (youtubeId && !embedBlocked) {
      void ensurePlayer()
    }

    return () => {
      cancelled = true
      if (failureTimer.current) window.clearTimeout(failureTimer.current)
      clearBotWallTimer()
    }
  }, [youtubeId, player.isPlaying, player.skipFailures, embedBlocked])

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
