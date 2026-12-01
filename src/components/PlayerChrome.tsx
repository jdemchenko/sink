import type { Track } from '../lib/types'
import { YoutubePlayer } from './YoutubePlayer'
import './PlayerChrome.css'

type Props = {
  track: Track | null
  isPlaying: boolean
  repeat: boolean
  positionSec: number
  queueCount: number
  videoOpen: boolean
  embedError: string | null
  onTogglePlay: () => void
  onPrev: () => void
  onNext: () => void
  onToggleRepeat: () => void
  onToggleVideo: () => void
  onCloseVideo: () => void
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
  isPlaying,
  repeat,
  positionSec,
  queueCount,
  videoOpen,
  embedError,
  onTogglePlay,
  onPrev,
  onNext,
  onToggleRepeat,
  onToggleVideo,
  onCloseVideo,
  onOpenQueue,
  onClearError,
}: Props) {
  const duration = track?.durationSec ?? 0
  const progress = duration ? Math.min(100, (positionSec / duration) * 100) : 0
  const canPlay = Boolean(track?.youtubeId)

  return (
    <>
      {videoOpen && (
        <div className="video-sheet" role="dialog" aria-label="Видео YouTube">
          <div className="video-sheet__panel anim-fade">
            <div className="video-sheet__bar">
              <span>Видео</span>
              <button type="button" className="btn btn--ghost" onClick={onCloseVideo}>
                Скрыть
              </button>
            </div>
            <div className="video-sheet__frame">
              {canPlay ? (
                <div className="video-sheet__placeholder">
                  <p>Видео играет ниже. На мобиле оно не перекрывает кнопки управления.</p>
                </div>
              ) : (
                <div className="video-sheet__placeholder">
                  <p>Для этого трека нет видео YouTube.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Single IFrame instance — docked above player chrome, not covering controls */}
      <div
        className={`yt-dock ${videoOpen && canPlay ? 'is-open' : ''}`}
        aria-hidden={!videoOpen || !canPlay}
      >
        <YoutubePlayer />
      </div>

      <footer className="player-chrome" aria-label="Плеер">
        <div className="player-chrome__progress" aria-hidden="true">
          <div className="player-chrome__progress-fill" style={{ width: `${progress}%` }} />
        </div>

        {embedError && (
          <div className="player-chrome__error" role="status">
            <span>{embedError}</span>
            <button type="button" onClick={onClearError}>
              Понятно
            </button>
          </div>
        )}

        <div className="player-chrome__inner">
          <div className="player-chrome__now">
            {track ? (
              <>
                <strong className="player-chrome__title">{track.title}</strong>
                <span className="player-chrome__artist">
                  {track.artist}
                  {track.matchPercent != null ? ` · ${track.matchPercent}%` : ''}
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
              {formatTime(positionSec)} / {formatTime(duration)}
            </span>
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
          </div>
        </div>
      </footer>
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

function VideoIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M4 6h12a2 2 0 0 1 2 2v1.5l4-2.5v11l-4-2.5V16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" />
    </svg>
  )
}
