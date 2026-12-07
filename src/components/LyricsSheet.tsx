import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fetchTrackLyrics } from '../lib/api'
import {
  findKaraokeLine,
  isLrcText,
  MAX_LYRICS_LENGTH,
  normalizeLyrics,
  parseLrc,
  readCachedLyrics,
  writeCachedLyrics,
  type LyricsLookupResult,
} from '../lib/lyrics'
import type { Track } from '../lib/types'
import { CoverThumb } from './CoverThumb'
import './LyricsSheet.css'

type Props = {
  track: Track | null
  coverUrl?: string
  isCurrentTrack: boolean
  isPlaying: boolean
  positionSec: number
  isScrubbing: boolean
  canSeek: boolean
  onSeek: (sec: number) => void
  onSave: (trackId: string, lyrics: string) => void
  onClear: (trackId: string) => void
  onPinTrack: (trackId: string) => void
  onLyricsResolved?: () => void
  onClose: () => void
}

function formatLineTime(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

export function LyricsSheet({
  track,
  coverUrl,
  isCurrentTrack,
  isPlaying,
  positionSec,
  isScrubbing,
  canSeek,
  onSeek,
  onSave,
  onClear,
  onPinTrack,
  onLyricsResolved,
  onClose,
}: Props) {
  const trackId = track?.id ?? null
  const trackArtist = track?.artist ?? ''
  const trackTitle = track?.title ?? ''
  const trackDuration = track?.durationSec ?? 0
  const manualLyrics = track?.lyrics ?? ''
  const [syncedTrackId, setSyncedTrackId] = useState<string | null>(trackId)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(manualLyrics)
  const [autoResult, setAutoResult] = useState<LyricsLookupResult | null>(() =>
    track && !manualLyrics ? readCachedLyrics(track) : null,
  )
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const [resolvedRefreshTick, setResolvedRefreshTick] = useState(0)
  const [userScrolled, setUserScrolled] = useState(false)

  const bodyRef = useRef<HTMLDivElement>(null)
  const lineRefs = useRef<Array<HTMLButtonElement | HTMLParagraphElement | null>>([])
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const lastScrollIndexRef = useRef(-1)
  const lastPositionRef = useRef(positionSec)
  const userScrollTimerRef = useRef<number | null>(null)

  // Reset sheet state when switching to a different track or opening/closing.
  if (syncedTrackId !== trackId) {
    setSyncedTrackId(trackId)
    setEditing(false)
    setDraft(manualLyrics)
    setFetchError(null)
    setUserScrolled(false)
    setRefreshTick(0)
    setResolvedRefreshTick(0)
    setAutoResult(track && !manualLyrics ? readCachedLyrics(track) : null)
  }

  const cachedForTrack =
    trackId && !manualLyrics && refreshTick === resolvedRefreshTick
      ? readCachedLyrics({ artist: trackArtist, title: trackTitle, durationSec: trackDuration })
      : null
  const effectiveAutoResult = autoResult ?? cachedForTrack

  const isRefreshing = refreshTick > resolvedRefreshTick
  const loading = Boolean(
    trackId && !manualLyrics && !fetchError && (!effectiveAutoResult || isRefreshing),
  )

  // Automatic lyrics lookup whenever a track without manual override is shown.
  useEffect(() => {
    if (!trackId || !trackTitle || manualLyrics) return

    const query = { artist: trackArtist, title: trackTitle, durationSec: trackDuration }
    const forceRefresh = refreshTick > resolvedRefreshTick
    if (!forceRefresh && readCachedLyrics(query)) return

    const controller = new AbortController()
    fetchTrackLyrics({
      artist: trackArtist,
      title: trackTitle,
      durationSec: trackDuration,
      refresh: forceRefresh,
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return
        writeCachedLyrics(query, res)
        setAutoResult(res)
        setFetchError(null)
        setResolvedRefreshTick(refreshTick)
        onLyricsResolved?.()
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setFetchError(err instanceof Error ? err.message : 'Не удалось загрузить слова.')
        setResolvedRefreshTick(refreshTick)
      })

    return () => controller.abort()
  }, [
    trackId,
    trackArtist,
    trackTitle,
    trackDuration,
    manualLyrics,
    refreshTick,
    resolvedRefreshTick,
    onLyricsResolved,
  ])

  useEffect(() => {
    if (!track) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      e.preventDefault()
      if (editing) {
        setDraft(manualLyrics)
        setEditing(false)
        return
      }
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [track, editing, manualLyrics, onClose])

  useEffect(() => {
    if (!track || !editing) return
    if (!window.matchMedia?.('(pointer: coarse)').matches) {
      const el = textareaRef.current
      if (el) {
        el.focus()
        const end = el.value.length
        el.setSelectionRange(end, end)
      }
    }
  }, [track, editing])

  const manualIsLrc = useMemo(() => (manualLyrics ? isLrcText(manualLyrics) : false), [manualLyrics])

  const syncedSourceText = manualLyrics
    ? manualIsLrc
      ? manualLyrics
      : null
    : effectiveAutoResult?.status === 'synced'
      ? effectiveAutoResult.syncedLyrics
      : null

  const plainSourceText = manualLyrics
    ? manualIsLrc
      ? null
      : manualLyrics
    : effectiveAutoResult?.status === 'plain'
      ? effectiveAutoResult.plainLyrics
      : null

  const lrcLines = useMemo(() => parseLrc(syncedSourceText), [syncedSourceText])
  const hasSynced = lrcLines.length > 0

  const { activeIndex, scrollIndex } = useMemo(() => {
    if (!hasSynced || !isCurrentTrack) return { activeIndex: -1, scrollIndex: -1 }
    return findKaraokeLine(lrcLines, positionSec)
  }, [hasSynced, isCurrentTrack, lrcLines, positionSec])

  const scrollLineIntoCenter = useCallback((idx: number, instant = false) => {
    const container = bodyRef.current
    const el = idx >= 0 ? lineRefs.current[idx] : null
    if (!container) return
    if (!el) {
      container.scrollTo({ top: 0, behavior: instant ? 'instant' : 'smooth' })
      return
    }
    const targetTop = el.offsetTop - container.clientHeight * 0.38 + el.offsetHeight / 2
    container.scrollTo({
      top: Math.max(0, targetTop),
      behavior: instant ? 'instant' : 'smooth',
    })
  }, [])

  // Reset scroll tracking when switching tracks (must run before auto-scroll effect).
  useEffect(() => {
    lastScrollIndexRef.current = -1
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }, [trackId])

  // Re-enable auto-scroll whenever the user drags the seek scrubber or jumps > 2.5s.
  useEffect(() => {
    const jumped = Math.abs(positionSec - lastPositionRef.current) > 2.5
    lastPositionRef.current = positionSec
    if (isScrubbing || jumped) {
      setUserScrolled(false)
    }
  }, [positionSec, isScrubbing])

  // Keep the active karaoke line centered smoothly as playback progresses or scrubs.
  useEffect(() => {
    if (!track || editing || !hasSynced || !isCurrentTrack) return
    if (userScrolled && !isScrubbing) return

    const changed = lastScrollIndexRef.current !== scrollIndex
    if (!changed && !isScrubbing) return
    lastScrollIndexRef.current = scrollIndex

    scrollLineIntoCenter(scrollIndex, isScrubbing)
  }, [track, editing, hasSynced, isCurrentTrack, scrollIndex, userScrolled, isScrubbing, scrollLineIntoCenter])

  useEffect(() => {
    return () => {
      if (userScrollTimerRef.current) window.clearTimeout(userScrollTimerRef.current)
    }
  }, [])

  if (!track) return null

  const activeTrack = track
  const hasManual = Boolean(manualLyrics)
  const normalizedDraft = normalizeLyrics(draft)
  const canSave = Boolean(normalizedDraft) || hasManual
  const eyebrow = editing ? 'Свой текст' : hasSynced ? 'Караоке' : 'Слова'
  const showIntroDots = hasSynced && isCurrentTrack && activeIndex === -1 && positionSec < (lrcLines[0]?.timeSec ?? 0)

  function handleUserManualScroll() {
    if (!hasSynced || !isCurrentTrack || isScrubbing) return
    setUserScrolled(true)
    if (userScrollTimerRef.current) window.clearTimeout(userScrollTimerRef.current)
    userScrollTimerRef.current = window.setTimeout(() => {
      setUserScrolled(false)
    }, 6500)
  }

  function handleJumpToActive() {
    if (userScrollTimerRef.current) window.clearTimeout(userScrollTimerRef.current)
    setUserScrolled(false)
    scrollLineIntoCenter(scrollIndex, false)
  }

  function handleLineClick(timeSec: number, idx: number) {
    if (!isCurrentTrack || !canSeek) return
    setUserScrolled(false)
    lastScrollIndexRef.current = idx
    onSeek(timeSec)
    scrollLineIntoCenter(idx, false)
  }

  function handleStartEdit() {
    onPinTrack(activeTrack.id)
    setDraft(manualLyrics || effectiveAutoResult?.syncedLyrics || effectiveAutoResult?.plainLyrics || '')
    setEditing(true)
  }

  function handleSave() {
    if (!normalizedDraft) {
      onClear(activeTrack.id)
      setDraft('')
      setEditing(false)
      return
    }
    onSave(activeTrack.id, normalizedDraft)
    setDraft(normalizedDraft)
    setEditing(false)
  }

  function handleCancelEdit() {
    setDraft(manualLyrics)
    setEditing(false)
  }

  function handleRestoreAuto() {
    onClear(activeTrack.id)
    setDraft('')
    setEditing(false)
    setAutoResult(readCachedLyrics(activeTrack))
  }

  function handleRetryFetch() {
    setFetchError(null)
    setRefreshTick((n) => n + 1)
  }

  return (
    <div
      className="lyrics-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <section
        className={`lyrics-sheet ${hasSynced && !editing ? 'lyrics-sheet--karaoke' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="lyrics-sheet-title"
      >
        <header className="lyrics-sheet__header">
          <CoverThumb url={coverUrl} className="lyrics-sheet__cover" />
          <div className="lyrics-sheet__meta">
            <span className="lyrics-sheet__eyebrow">{eyebrow}</span>
            <h2 id="lyrics-sheet-title" className="lyrics-sheet__title">
              {activeTrack.title}
            </h2>
            <p className="lyrics-sheet__artist">{activeTrack.artist}</p>
          </div>
          <button
            type="button"
            className="btn lyrics-sheet__close"
            onClick={onClose}
            aria-label="Закрыть слова"
          >
            ✕
          </button>
        </header>

        <div
          ref={bodyRef}
          className="lyrics-sheet__body"
          onWheel={handleUserManualScroll}
          onTouchStart={handleUserManualScroll}
        >
          {editing ? (
            <div className="lyrics-sheet__editor">
              <label className="sr-only" htmlFor="lyrics-editor-textarea">
                Текст песни
              </label>
              <textarea
                ref={textareaRef}
                id="lyrics-editor-textarea"
                className="field__input lyrics-sheet__textarea"
                value={draft}
                maxLength={MAX_LYRICS_LENGTH}
                placeholder="Вставь обычный текст или LRC с таймкодами [00:15.00]…"
                onChange={(e) => {
                  const next = e.target.value
                  if (next !== manualLyrics) onPinTrack(activeTrack.id)
                  setDraft(next)
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSave) {
                    e.preventDefault()
                    handleSave()
                  }
                }}
              />
              <div className="lyrics-sheet__hint">
                <span>Обычный текст или LRC · сохраняется только для этого трека</span>
                {draft.length > 15_000 && (
                  <span>
                    {draft.length} / {MAX_LYRICS_LENGTH}
                  </span>
                )}
              </div>
            </div>
          ) : hasSynced ? (
            <div className="karaoke-list" role="list" aria-label="Слова с синхронизацией">
              {!isCurrentTrack && (
                <p className="karaoke-banner">Включи этот трек, чтобы строки подсвечивались под музыку</p>
              )}
              {showIntroDots && (
                <div className={`karaoke-intro ${isPlaying ? 'is-playing' : ''}`} aria-label="Вступление">
                  <span />
                  <span />
                  <span />
                </div>
              )}
              {lrcLines.map((line, idx) => {
                const isActive = isCurrentTrack && idx === activeIndex
                const isPast = isCurrentTrack && activeIndex >= 0 && idx < activeIndex
                const stateClass = isActive
                  ? 'is-active'
                  : isPast
                    ? 'is-past'
                    : isCurrentTrack
                      ? 'is-upcoming'
                      : 'is-static'

                if (isCurrentTrack && canSeek) {
                  return (
                    <button
                      key={`${line.timeSec}-${idx}`}
                      ref={(el) => {
                        lineRefs.current[idx] = el
                      }}
                      type="button"
                      role="listitem"
                      className={`karaoke-line ${stateClass}`}
                      aria-current={isActive ? 'true' : undefined}
                      onClick={() => handleLineClick(line.timeSec, idx)}
                      title={`Перемотать на ${formatLineTime(line.timeSec)}`}
                    >
                      <span className="karaoke-line__text">{line.text}</span>
                    </button>
                  )
                }

                return (
                  <p
                    key={`${line.timeSec}-${idx}`}
                    ref={(el) => {
                      lineRefs.current[idx] = el
                    }}
                    role="listitem"
                    className={`karaoke-line ${stateClass}`}
                    aria-current={isActive ? 'true' : undefined}
                  >
                    <span className="karaoke-line__text">{line.text}</span>
                  </p>
                )
              })}
            </div>
          ) : plainSourceText ? (
            <div className="lyrics-sheet__text">{plainSourceText}</div>
          ) : loading ? (
            <div className="lyrics-state" role="status" aria-live="polite">
              <div className="lyrics-skeleton" aria-hidden="true">
                <span style={{ width: '72%' }} />
                <span style={{ width: '88%' }} />
                <span style={{ width: '64%' }} />
                <span style={{ width: '82%' }} />
                <span style={{ width: '56%' }} />
              </div>
              <p className="lyrics-state__sub">Ищем слова…</p>
            </div>
          ) : fetchError ? (
            <div className="lyrics-state" role="status">
              <p className="lyrics-state__title">Не удалось загрузить слова</p>
              <p className="lyrics-state__sub">{fetchError}</p>
              <div className="lyrics-state__actions">
                <button type="button" className="btn lyrics-btn--primary" onClick={handleRetryFetch}>
                  Попробовать ещё раз
                </button>
                <button type="button" className="btn lyrics-btn--ghost" onClick={handleStartEdit}>
                  Вставить свой текст
                </button>
              </div>
            </div>
          ) : effectiveAutoResult?.status === 'instrumental' ? (
            <div className="lyrics-state" role="status">
              <p className="lyrics-state__title">Инструментальный трек</p>
              <p className="lyrics-state__sub">В этом треке нет слов.</p>
              <div className="lyrics-state__actions">
                <button type="button" className="btn lyrics-btn--ghost" onClick={handleStartEdit}>
                  Вставить свой текст
                </button>
              </div>
            </div>
          ) : (
            <div className="lyrics-state" role="status">
              <p className="lyrics-state__title">Слова не нашли</p>
              <p className="lyrics-state__sub">
                Для «{activeTrack.title}» пока нет текста в открытой базе.
              </p>
              <div className="lyrics-state__actions">
                <button type="button" className="btn lyrics-btn--ghost" onClick={handleStartEdit}>
                  Вставить свой текст
                </button>
                <button type="button" className="btn lyrics-btn--subtle" onClick={handleRetryFetch}>
                  Искать ещё раз
                </button>
              </div>
            </div>
          )}

          {hasSynced && isCurrentTrack && userScrolled && !editing && (
            <button
              type="button"
              className="karaoke-resync"
              onClick={handleJumpToActive}
            >
              К текущей строке
            </button>
          )}
        </div>

        <footer className="lyrics-sheet__footer">
          {editing ? (
            <>
              <button
                type="button"
                className="btn lyrics-btn--primary"
                onClick={handleSave}
                disabled={!canSave}
              >
                Сохранить
              </button>
              <button type="button" className="btn lyrics-btn--ghost" onClick={handleCancelEdit}>
                Отмена
              </button>
              {hasManual && (
                <button
                  type="button"
                  className="btn lyrics-btn--subtle lyrics-sheet__footer-end"
                  onClick={handleRestoreAuto}
                >
                  Вернуть автопоиск
                </button>
              )}
            </>
          ) : (
            <>
              <span className="lyrics-sheet__source">
                {hasManual
                  ? manualIsLrc
                    ? 'Свой LRC'
                    : 'Свой текст'
                  : hasSynced
                    ? 'Синхронизировано · LRCLIB'
                    : plainSourceText
                      ? 'Без таймкодов · LRCLIB'
                      : 'База LRCLIB'}
              </span>
              <div className="lyrics-sheet__footer-actions">
                {hasManual && (
                  <button
                    type="button"
                    className="btn lyrics-btn--subtle"
                    onClick={handleRestoreAuto}
                  >
                    Автопоиск
                  </button>
                )}
                {(hasSynced || plainSourceText || hasManual) && (
                  <button
                    type="button"
                    className="btn lyrics-btn--ghost"
                    onClick={handleStartEdit}
                  >
                    {hasManual ? 'Править' : 'Свой текст'}
                  </button>
                )}
              </div>
            </>
          )}
        </footer>
      </section>
    </div>
  )
}
