import { useMemo, useRef, useState } from 'react'
import type { Track } from '../lib/types'
import { artworkForTrack, CoverThumb, sharedArtworkUrls } from './CoverThumb'
import { YoutubePlayer } from './YoutubePlayer'
import './PlayerChrome.css'

type Props = {
  track: Track | null
  queueTracks?: Track[]
  isPlaying: boolean
  shuffle: boolean
  repeat: boolean
  positionSec: number
  queueCount: number
  videoOpen: boolean
  lyricsOpen: boolean
  hasAutoLyrics?: boolean
  embedError: string | null
  hidden?: boolean
  onToggleHidden?: () => void
  onTogglePlay: () => void
  onPrev: () => void
  onNext: () => void
  onToggleShuffle: () => void
  onToggleRepeat: () => void
  onToggleVideo: () => void
  onCloseVideo: () => void
  onToggleLyrics: () => void
  onSeek: (sec: number) => void
  onScrubPreview?: (sec: number | null) => void
  onOpenQueue: () => void
  onClearError: () => void
}

function formatTime(sec: number) {
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

export function PlayerChrome({
  track,
  queueTracks = [],
  isPlaying,
  shuffle,
  repeat,
  positionSec,
  queueCount,
  videoOpen,
  lyricsOpen,
  hasAutoLyrics = false,
  embedError,
  hidden = false,
  onToggleHidden,
  onTogglePlay,
  onPrev,
  onNext,
  onToggleShuffle,
  onToggleRepeat,
  onToggleVideo,
  onCloseVideo,
  onToggleLyrics,
  onSeek,
  onScrubPreview,
  onOpenQueue,
  onClearError,
}: Props) {
  const duration = track?.durationSec ?? 0
  const canPlay = Boolean(track?.youtubeId)
  const canSeek = canPlay && duration > 0
  const canShuffle = queueCount > 1 || shuffle
  const sharedArt = useMemo(() => sharedArtworkUrls(queueTracks), [queueTracks])
  const coverUrl = track ? artworkForTrack(track, sharedArt) : undefined

  const trackId = track?.id ?? null
  const [scrubbing, setScrubbing] = useState(false)
  const [draftSec, setDraftSec] = useState(0)
  const [scrubTrackId, setScrubTrackId] = useState(trackId)
  const scrubbingRef = useRef(false)
  const draftSecRef = useRef(0)

  // Drop an in-progress scrub when the track changes (skip / auto-advance).
  if (scrubTrackId !== trackId) {
    setScrubTrackId(trackId)
    scrubbingRef.current = false
    if (scrubbing) setScrubbing(false)
    if (draftSec !== 0) setDraftSec(0)
  }

  const displaySec = scrubbing ? draftSec : positionSec
  const progress = duration ? Math.min(100, (displaySec / duration) * 100) : 0

  function beginScrub(sec: number) {
    scrubbingRef.current = true
    draftSecRef.current = sec
    setScrubbing(true)
    setDraftSec(sec)
    onScrubPreview?.(sec)
  }

  function moveScrub(sec: number) {
    if (!scrubbingRef.current) beginScrub(sec)
    else {
      draftSecRef.current = sec
      setDraftSec(sec)
      onScrubPreview?.(sec)
    }
  }

  function endScrub() {
    if (!scrubbingRef.current) return
    const sec = draftSecRef.current
    scrubbingRef.current = false
    setScrubbing(false)
    onScrubPreview?.(null)
    onSeek(sec)
  }

  return (
    <>
      {/* Docked above player chrome — never covers transport controls */}
      <div
        className={`yt-dock ${videoOpen && canPlay ? 'is-open' : ''}`}
        aria-hidden={!videoOpen || !canPlay}
      >
        <div className="yt-dock__bar">
          <span>YouTube</span>
          <button type="button" className="yt-dock__close" onClick={onCloseVideo} aria-label="Скрыть видео">
            Скрыть
          </button>
        </div>
        <div className="yt-dock__frame">
          <YoutubePlayer />
        </div>
      </div>

      <footer
        className={`player-chrome ${hidden ? 'is-hidden' : ''}`}
        aria-label="Плеер"
        aria-hidden={hidden || undefined}
      >
        <div className={`player-chrome__scrub ${scrubbing ? 'is-scrubbing' : ''}`}>
          <div className="player-chrome__progress" aria-hidden="true">
            <div className="player-chrome__progress-fill" style={{ width: `${progress}%` }} />
          </div>
          <input
            type="range"
            className="player-chrome__scrub-input"
            min={0}
            max={duration || 1}
            step={0.25}
            value={Math.min(displaySec, duration || 0)}
            disabled={!canSeek}
            aria-label="Перемотка"
            aria-valuetext={`${formatTime(displaySec)} из ${formatTime(duration)}`}
            onPointerDown={(e) => {
              if (!canSeek) return
              beginScrub(Number((e.target as HTMLInputElement).value))
            }}
            onChange={(e) => {
              if (!canSeek) return
              moveScrub(Number(e.target.value))
            }}
            onPointerUp={endScrub}
            onPointerCancel={endScrub}
            onKeyUp={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
                endScrub()
              }
            }}
            onBlur={endScrub}
          />
        </div>

        {embedError && (
          <div className="player-chrome__error" role="status">
            <span>{embedError}</span>
            <span className="player-chrome__error-actions">
              {canPlay && (
                <button
                  type="button"
                  className="player-chrome__error-btn"
                  onClick={() => {
                    onClearError()
                    if (!isPlaying) onTogglePlay()
                  }}
                >
                  Повтор
                </button>
              )}
              {queueCount > 1 && (
                <button type="button" className="player-chrome__error-btn" onClick={onNext}>
                  Следующий
                </button>
              )}
              <button type="button" className="player-chrome__error-btn" onClick={onClearError}>
                Понятно
              </button>
            </span>
          </div>
        )}

        <div className="player-chrome__inner">
          <div className="player-chrome__now">
            {track ? (
              <>
                <CoverThumb url={coverUrl} className="player-chrome__cover" />
                <span className="player-chrome__now-text">
                  <strong className="player-chrome__title">{track.title}</strong>
                  <span className="player-chrome__artist">{track.artist}</span>
                </span>
              </>
            ) : (
              <>
                <strong className="player-chrome__title">Ничего не играет</strong>
                <span className="player-chrome__artist">Вставь ссылку или открой трек из библиотеки</span>
              </>
            )}
          </div>

          <div className="player-chrome__controls">
            <button
              type="button"
              className={`btn btn--icon player-chrome__ctrl ${shuffle ? 'is-active' : ''}`}
              onClick={onToggleShuffle}
              aria-label={shuffle ? 'Выключить перемешивание' : 'Включить перемешивание'}
              aria-pressed={shuffle}
              disabled={!canShuffle}
            >
              <ShuffleIcon />
            </button>
            <button type="button" className="btn btn--icon player-chrome__ctrl" onClick={onPrev} aria-label="Предыдущий">
              <PrevIcon />
            </button>
            <button
              type="button"
              className="btn btn--icon btn--play"
              onClick={onTogglePlay}
              aria-label={isPlaying ? 'Пауза' : 'Играть'}
              disabled={!canPlay}
            >
              {isPlaying ? <PauseIcon /> : <PlayIcon />}
            </button>
            <button type="button" className="btn btn--icon player-chrome__ctrl" onClick={onNext} aria-label="Следующий">
              <NextIcon />
            </button>
            <button
              type="button"
              className={`btn btn--icon player-chrome__ctrl ${repeat ? 'is-active' : ''}`}
              onClick={onToggleRepeat}
              aria-label="Повтор"
              aria-pressed={repeat}
            >
              <RepeatIcon />
            </button>
          </div>

          <div className="player-chrome__meta">
            <span className="player-chrome__time">
              {formatTime(displaySec)} / {formatTime(duration)}
            </span>
            <button
              type="button"
              className={`player-chrome__lyrics ${lyricsOpen ? 'is-active' : ''} ${track?.lyrics || hasAutoLyrics ? 'has-lyrics' : ''}`}
              onClick={onToggleLyrics}
              disabled={!track}
              aria-pressed={lyricsOpen}
            >
              Слова
            </button>
            <button type="button" className="player-chrome__queue" onClick={onOpenQueue}>
              Очередь · {queueCount}
            </button>
            <button
              type="button"
              className={`btn btn--icon player-chrome__ctrl ${videoOpen ? 'is-active' : ''}`}
              onClick={onToggleVideo}
              aria-label={videoOpen ? 'Скрыть видео' : 'Показать видео'}
              disabled={!canPlay}
            >
              <VideoIcon />
            </button>
            {onToggleHidden && (
              <button
                type="button"
                className="btn btn--icon player-chrome__ctrl player-chrome__hide"
                onClick={onToggleHidden}
                aria-label="Скрыть плеер"
                title="Скрыть плеер"
              >
                <ChevronDownIcon />
              </button>
            )}
          </div>
        </div>
      </footer>

      {hidden && onToggleHidden && (
        <button
          type="button"
          className={`player-restore-pill ${isPlaying ? 'is-playing' : ''}`}
          onClick={onToggleHidden}
          aria-label="Показать плеер"
          title="Показать плеер"
        >
          <ChevronUpIcon />
          {isPlaying && <span className="player-restore-pill__dot" aria-hidden="true" />}
          <span>Плеер</span>
        </button>
      )}
    </>
  )
}

function PlayIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M8 5v14l11-7z" />
    </svg>
  )
}

function PauseIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6 5h4v14H6zm8 0h4v14h-4z" />
    </svg>
  )
}

function PrevIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6 6h2v12H6zm3.5 6 8.5 6V6z" />
    </svg>
  )
}

function NextIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z" />
    </svg>
  )
}

function RepeatIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z" />
    </svg>
  )
}

function ShuffleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z" />
    </svg>
  )
}

function VideoIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4 6h12a2 2 0 0 1 2 2v1.5l4-2.5v11l-4-2.5V16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" />
    </svg>
  )
}

function ChevronDownIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

function ChevronUpIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m18 15-6-6-6 6" />
    </svg>
  )
}
