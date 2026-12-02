import { sql } from './db.ts'

export type StoredUser = {
  telegramId: number
  firstName: string
  lastName?: string
  username?: string
  photoUrl?: string
  createdAt: string
  updatedAt: string
}

export type StoredTrack = {
  id: string
  title: string
  artist: string
  durationSec: number
  youtubeId?: string
  youtubeTitle?: string
  matchPercent?: number
  matchStatus?: string
  matchNote?: string
  artworkUrl?: string
  sourceUrl?: string
  platform?: string
  lyrics?: string
}

const MAX_LYRICS_LENGTH = 20_000

function stripControlChars(input: string): string {
  let out = ''
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    if (code === 9 || code === 10 || (code >= 32 && code !== 127)) {
      out += input[i]
    }
  }
  return out
}

function normalizeLyrics(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = stripControlChars(value.replace(/\r\n?/g, '\n')).trim()
  if (!cleaned) return undefined
  return cleaned.length > MAX_LYRICS_LENGTH ? cleaned.slice(0, MAX_LYRICS_LENGTH).trimEnd() : cleaned
}

function sanitizeTrack(track: StoredTrack): StoredTrack {
  const lyrics = normalizeLyrics(track.lyrics)
  if (lyrics) return { ...track, lyrics }
  if ('lyrics' in track) {
    const rest = { ...track }
    delete rest.lyrics
    return rest
  }
  return track
}

function sanitizeTracks(tracks: Record<string, StoredTrack> | undefined): Record<string, StoredTrack> {
  const out: Record<string, StoredTrack> = {}
  for (const [id, track] of Object.entries(tracks || {})) {
    if (!track || typeof track !== 'object') continue
    out[id] = sanitizeTrack(track)
  }
  return out
}

export type StoredPlaylist = {
  id: string
  name: string
  description?: string
  trackIds: string[]
  createdAt: string
  sourceUrl?: string
  platform?: string
}

export type StoredLibrary = {
  playlists: StoredPlaylist[]
  tracks: Record<string, StoredTrack>
  updatedAt: string
}

type UserRow = {
  telegram_id: string | number
  first_name: string
  last_name: string | null
  username: string | null
  photo_url: string | null
  created_at: string | Date
  updated_at: string | Date
}

type LibraryRow = {
  telegram_id: string | number
  playlists: StoredPlaylist[] | string
  tracks: Record<string, StoredTrack> | string
  updated_at: string | Date
}

function asIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : String(value)
}

function parseJson<T>(value: T | string, fallback: T): T {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T
    } catch {
      return fallback
    }
  }
  return (value ?? fallback) as T
}

function mapUser(row: UserRow): StoredUser {
  return {
    telegramId: Number(row.telegram_id),
    firstName: row.first_name,
    lastName: row.last_name || undefined,
    username: row.username || undefined,
    photoUrl: row.photo_url || undefined,
    createdAt: asIso(row.created_at),
    updatedAt: asIso(row.updated_at),
  }
}

function mapLibrary(row: LibraryRow | undefined): StoredLibrary {
  if (!row) {
    return { playlists: [], tracks: {}, updatedAt: new Date().toISOString() }
  }
  return {
    playlists: parseJson(row.playlists, []),
    tracks: parseJson(row.tracks, {}),
    updatedAt: asIso(row.updated_at),
  }
}

export async function upsertUser(input: {
  telegramId: number
  firstName: string
  lastName?: string
  username?: string
  photoUrl?: string
}): Promise<StoredUser> {
  const rows = await sql<UserRow>(
    `insert into users (telegram_id, first_name, last_name, username, photo_url, created_at, updated_at)
     values ($1, $2, $3, $4, $5, now(), now())
     on conflict (telegram_id) do update set
       first_name = excluded.first_name,
       last_name = excluded.last_name,
       username = excluded.username,
       photo_url = excluded.photo_url,
       updated_at = now()
     returning telegram_id, first_name, last_name, username, photo_url, created_at, updated_at`,
    [
      input.telegramId,
      input.firstName,
      input.lastName ?? null,
      input.username ?? null,
      input.photoUrl ?? null,
    ],
  )
  await sql(
    `insert into libraries (telegram_id, playlists, tracks, updated_at)
     values ($1, '[]'::jsonb, '{}'::jsonb, now())
     on conflict (telegram_id) do nothing`,
    [input.telegramId],
  )
  return mapUser(rows[0])
}

export async function getUser(telegramId: number): Promise<StoredUser | null> {
  const rows = await sql<UserRow>(
    `select telegram_id, first_name, last_name, username, photo_url, created_at, updated_at
     from users where telegram_id = $1`,
    [telegramId],
  )
  return rows[0] ? mapUser(rows[0]) : null
}

export async function getLibrary(telegramId: number): Promise<StoredLibrary> {
  const rows = await sql<LibraryRow>(
    `select telegram_id, playlists, tracks, updated_at from libraries where telegram_id = $1`,
    [telegramId],
  )
  return mapLibrary(rows[0])
}

export async function saveLibrary(
  telegramId: number,
  library: { playlists: StoredPlaylist[]; tracks: Record<string, StoredTrack> },
): Promise<StoredLibrary> {
  const tracks = sanitizeTracks(library.tracks)
  const rows = await sql<LibraryRow>(
    `insert into libraries (telegram_id, playlists, tracks, updated_at)
     values ($1, $2::jsonb, $3::jsonb, now())
     on conflict (telegram_id) do update set
       playlists = excluded.playlists,
       tracks = excluded.tracks,
       updated_at = now()
     returning telegram_id, playlists, tracks, updated_at`,
    [telegramId, JSON.stringify(library.playlists || []), JSON.stringify(tracks)],
  )
  return mapLibrary(rows[0])
}

/** Merge guest library into server library (union by playlist/track id). */
export async function mergeGuestLibrary(
  telegramId: number,
  guest: { playlists: StoredPlaylist[]; tracks: Record<string, StoredTrack> },
): Promise<StoredLibrary> {
  const current = await getLibrary(telegramId)
  const tracks = sanitizeTracks(current.tracks)
  for (const [id, rawGuestTrack] of Object.entries(guest.tracks || {})) {
    if (!rawGuestTrack || typeof rawGuestTrack !== 'object') continue
    const guestTrack = sanitizeTrack(rawGuestTrack)
    const existing = tracks[id]
    if (!existing) {
      tracks[id] = guestTrack
      continue
    }
    const mergedLyrics = existing.lyrics || guestTrack.lyrics
    const merged: StoredTrack = { ...existing, ...guestTrack }
    if (mergedLyrics) merged.lyrics = mergedLyrics
    else delete merged.lyrics
    tracks[id] = merged
  }
  const byId = new Map<string, StoredPlaylist>()
  for (const pl of current.playlists) byId.set(pl.id, pl)
  for (const pl of guest.playlists || []) {
    const existing = byId.get(pl.id)
    if (!existing) {
      byId.set(pl.id, pl)
      continue
    }
    const trackIds = [...new Set([...existing.trackIds, ...pl.trackIds])]
    byId.set(pl.id, {
      ...existing,
      name: existing.name || pl.name,
      description: existing.description || pl.description,
      trackIds,
      sourceUrl: existing.sourceUrl || pl.sourceUrl,
      platform: existing.platform || pl.platform,
    })
  }
  return saveLibrary(telegramId, {
    playlists: [...byId.values()],
    tracks,
  })
}

export function publicUser(user: StoredUser) {
  return {
    telegramId: user.telegramId,
    firstName: user.firstName,
    lastName: user.lastName,
    username: user.username,
    photoUrl: user.photoUrl,
    displayName:
      [user.firstName, user.lastName].filter(Boolean).join(' ') ||
      user.username ||
      `id${user.telegramId}`,
  }
}
