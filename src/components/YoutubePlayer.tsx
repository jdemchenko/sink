import { useEffect, useRef } from 'react'
import { EMBED_SKIP_CAP, useApp } from '../lib/AppContext'

declare global {
  interface Window {
    YT?: any
    onYouTubeIframeAPIReady?: () => void
  }
}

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
  const { library, player, setPlaying, setPosition, reportEmbedError, skipNext } = useApp()
  const hostRef = useRef<HTMLDivElement>(null)
  const playerRef = useRef<any>(null)
  const videoIdRef = useRef<string | null>(null)
  const failureTimer = useRef<number | null>(null)
  const track = player.currentTrackId ? library.tracks[player.currentTrackId] : null
  const youtubeId = track?.youtubeId

  useEffect(() => {
    let cancelled = false

    async function ensurePlayer() {
      if (!hostRef.current) return
      await loadYoutubeApi()
      if (cancelled) return

      if (!playerRef.current) {
        playerRef.current = new window.YT.Player(hostRef.current, {
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 0,
            controls: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              syncPlayback()
            },
            onStateChange: (e: any) => {
              // 0 ended, 1 playing, 2 paused
              if (e.data === 1) setPlaying(true)
              if (e.data === 2) setPlaying(false)
              if (e.data === 0) {
                // Natural end — advance once, reset failure streak via skipNext
                skipNext()
              }
            },
            onError: () => {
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
      if (!p || !youtubeId) return
      if (videoIdRef.current !== youtubeId) {
        videoIdRef.current = youtubeId
        p.loadVideoById(youtubeId)
      }
      if (player.isPlaying) {
        try {
          p.playVideo()
        } catch {
          /* ignore */
        }
      } else {
        try {
          p.pauseVideo()
        } catch {
          /* ignore */
        }
      }
    }

    function handleEmbedFail() {
      // Backoff before advancing: 400ms * 2^failures (approx)
      const failures = player.skipFailures
      const delay = Math.min(4000, 400 * 2 ** Math.min(failures, 3))
      if (failureTimer.current) window.clearTimeout(failureTimer.current)
      failureTimer.current = window.setTimeout(() => {
        reportEmbedError('Не удалось загрузить видео YouTube (эмбед недоступен)')
      }, delay)
    }

    if (youtubeId) {
      void ensurePlayer()
    }

    return () => {
      cancelled = true
      if (failureTimer.current) window.clearTimeout(failureTimer.current)
    }
  }, [youtubeId, player.isPlaying, player.skipFailures, reportEmbedError, setPlaying, skipNext])

  // Position poll
  useEffect(() => {
    if (!player.isPlaying) return
    const id = window.setInterval(() => {
      const p = playerRef.current
      if (!p?.getCurrentTime) return
      try {
        setPosition(Number(p.getCurrentTime()) || 0)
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

  return (
    <div className="yt-player-host" hidden={!player.videoOpen}>
      <div ref={hostRef} className="yt-player-host__el" />
    </div>
  )
}
