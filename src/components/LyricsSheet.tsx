import { useCallback, useEffect, useRef, useState } from 'react'
import { lookupTrackLyrics } from '../lib/api'
import { MAX_LYRICS_LENGTH, normalizeLyrics } from '../lib/lyrics'
import type { Track } from '../lib/types'
import { CoverThumb } from './CoverThumb'
import './LyricsSheet.css'

type Props = {
  track: Track | null
  coverUrl?: string
  onSave: (trackId: string, lyrics: string) => void
  onClear: (trackId: string) => void
  onPinTrack: (trackId: string) => void
  onClose: () => void
}

export function LyricsSheet({
  track,
  coverUrl,
  onSave,
  onClear,
  onPinTrack,
  onClose,
}: Props) {
  const trackId = track?.id ?? null
  const savedLyrics = track?.lyrics ?? ''
  const [syncedTrackId, setSyncedTrackId] = useState<string | null>(trackId)
  const [editing, setEditing] = useState(!savedLyrics)
  const [draft, setDraft] = useState(savedLyrics)
  const [confirmClear, setConfirmClear] = useState(false)
  const [searching, setSearching] = useState(false)
  const [lookupStatus, setLookupStatus] = useState<string | null>(null)
  const autoLookedUpRef = useRef<Set<string>>(new Set())
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // Reset editor state when switching to a different track (or opening/closing).
  if (syncedTrackId !== trackId) {
    setSyncedTrackId(trackId)
    setEditing(!savedLyrics)
    setDraft(savedLyrics)
    setConfirmClear(false)
    setSearching(false)
    setLookupStatus(null)
  }

  const runLyricsLookup = useCallback(
    async (target: Track, manual: boolean) => {
      setSearching(true)
      setLookupStatus(null)
      try {
        const res = await lookupTrackLyrics({
          trackId: target.id,
          title: target.title,
          artist: target.artist,
          durationSec: target.durationSec,
        })
        const normalized = normalizeLyrics(res.lyrics)
        if (normalized) {
          onSave(target.id, normalized)
          setDraft(normalized)
          setEditing(false)
          setLookupStatus(res.source === 'cache' ? 'Из локального кэша' : 'Найдено через LRCLIB')
        } else if (manual) {
          setLookupStatus('Текст не найден — можно вставить вручную')
        }
      } finally {
        setSearching(false)
      }
    },
    [onSave],
  )

  useEffect(() => {
    if (!track || savedLyrics) return
    if (autoLookedUpRef.current.has(track.id)) return
    autoLookedUpRef.current.add(track.id)
    void runLyricsLookup(track, false)
  }, [track, savedLyrics, runLyricsLookup])

  useEffect(() => {
    if (!track) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      e.preventDefault()
      if (confirmClear) {
        setConfirmClear(false)
        return
      }
      if (editing && track?.lyrics) {
        setDraft(track.lyrics)
        setEditing(false)
        return
      }
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [track, confirmClear, editing, onClose])

  useEffect(() => {
    if (!track || !editing) return
    // Avoid auto-opening the soft keyboard on touch devices.
    if (!window.matchMedia?.('(pointer: coarse)').matches) {
      const el = textareaRef.current
      if (el) {
        el.focus()
        const end = el.value.length
        el.setSelectionRange(end, end)
      }
    }
  }, [track, editing])

  if (!track) return null

  const activeTrack = track
  const hasSaved = Boolean(savedLyrics)
  const normalizedDraft = normalizeLyrics(draft)
  const canSave = Boolean(normalizedDraft) || hasSaved

  function handleStartEdit() {
    onPinTrack(activeTrack.id)
    setDraft(savedLyrics)
    setConfirmClear(false)
    setEditing(true)
  }

  function handleSave() {
    if (!normalizedDraft) {
      onClear(activeTrack.id)
      setDraft('')
      setEditing(true)
      setConfirmClear(false)
      return
    }
    onSave(activeTrack.id, normalizedDraft)
    setDraft(normalizedDraft)
    setEditing(false)
    setConfirmClear(false)
  }

  function handleCancelEdit() {
    if (hasSaved) {
      setDraft(savedLyrics)
      setEditing(false)
      return
    }
    onClose()
  }

  function handleConfirmClear() {
    onClear(activeTrack.id)
    setDraft('')
    setConfirmClear(false)
    setEditing(true)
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
        className="lyrics-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="lyrics-sheet-title"
      >
        <header className="lyrics-sheet__header">
          <CoverThumb url={coverUrl} className="lyrics-sheet__cover" />
          <div className="lyrics-sheet__meta">
            <span className="lyrics-sheet__eyebrow">Слова</span>
            <h2 id="lyrics-sheet-title" className="lyrics-sheet__title">
              {activeTrack.title}
            </h2>
            <p className="lyrics-sheet__artist">{activeTrack.artist}</p>
          </div>
          <button
            type="button"
            className="btn btn--ghost lyrics-sheet__close"
            onClick={onClose}
            aria-label="Закрыть слова"
          >
            ✕
          </button>
        </header>

        <div className="lyrics-sheet__body">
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
                placeholder="Вставь или напиши слова песни…"
                onChange={(e) => {
                  const next = e.target.value
                  if (next !== savedLyrics) onPinTrack(activeTrack.id)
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
                <span>
                  {searching
                    ? 'Ищем текст в кэше и LRCLIB…'
                    : lookupStatus || 'Только обычный текст · сохраняется локально для этого трека'}
                </span>
                {draft.length > 15_000 && (
                  <span>
                    {draft.length} / {MAX_LYRICS_LENGTH}
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="lyrics-sheet__text">{savedLyrics}</div>
          )}
        </div>

        <footer className="lyrics-sheet__footer">
          {editing ? (
            <>
              <button
                type="button"
                className="btn btn--primary"
                onClick={handleSave}
                disabled={!canSave}
              >
                Сохранить
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                disabled={searching}
                onClick={() => void runLyricsLookup(activeTrack, true)}
              >
                {searching ? 'Ищем…' : 'Найти слова'}
              </button>
              <button type="button" className="btn btn--ghost" onClick={handleCancelEdit}>
                Отмена
              </button>
              {draft.length > 0 && (
                <button
                  type="button"
                  className="btn btn--ghost lyrics-sheet__clear-draft"
                  onClick={() => {
                    onPinTrack(activeTrack.id)
                    setDraft('')
                  }}
                >
                  Очистить
                </button>
              )}
            </>
          ) : confirmClear ? (
            <>
              <span className="lyrics-sheet__confirm-label">Удалить слова?</span>
              <button
                type="button"
                className="btn btn--ink"
                onClick={handleConfirmClear}
              >
                Удалить
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => setConfirmClear(false)}
              >
                Отмена
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn--primary" onClick={handleStartEdit}>
                Редактировать
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => setConfirmClear(true)}
              >
                Очистить
              </button>
            </>
          )}
        </footer>
      </section>
    </div>
  )
}
