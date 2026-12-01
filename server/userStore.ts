import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

type DbShape = {
  users: Record<string, StoredUser>
  libraries: Record<string, StoredLibrary>
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.join(__dirname, 'data')
const DB_PATH = path.join(DATA_DIR, 'db.json')

const emptyDb = (): DbShape => ({ users: {}, libraries: {} })

async function ensureDb(): Promise<DbShape> {
  await mkdir(DATA_DIR, { recursive: true })
  try {
    const raw = await readFile(DB_PATH, 'utf8')
    const parsed = JSON.parse(raw) as DbShape
    return {
      users: parsed.users || {},
      libraries: parsed.libraries || {},
    }
  } catch {
    const db = emptyDb()
    await writeFile(DB_PATH, JSON.stringify(db, null, 2), 'utf8')
    return db
  }
}

async function saveDb(db: DbShape) {
  await mkdir(DATA_DIR, { recursive: true })
  await writeFile(DB_PATH, JSON.stringify(db, null, 2), 'utf8')
}

export async function upsertUser(input: {
  telegramId: number
  firstName: string
  lastName?: string
  username?: string
  photoUrl?: string
}): Promise<StoredUser> {
  const db = await ensureDb()
  const key = String(input.telegramId)
  const now = new Date().toISOString()
  const prev = db.users[key]
  const user: StoredUser = {
    telegramId: input.telegramId,
    firstName: input.firstName,
    lastName: input.lastName,
    username: input.username,
    photoUrl: input.photoUrl,
    createdAt: prev?.createdAt || now,
    updatedAt: now,
  }
  db.users[key] = user
  if (!db.libraries[key]) {
    db.libraries[key] = { playlists: [], tracks: {}, updatedAt: now }
  }
  await saveDb(db)
  return user
}

export async function getUser(telegramId: number): Promise<StoredUser | null> {
  const db = await ensureDb()
  return db.users[String(telegramId)] || null
}

export async function getLibrary(telegramId: number): Promise<StoredLibrary> {
  const db = await ensureDb()
  const key = String(telegramId)
  return db.libraries[key] || { playlists: [], tracks: {}, updatedAt: new Date().toISOString() }
}

export async function saveLibrary(telegramId: number, library: {
  playlists: StoredPlaylist[]
  tracks: Record<string, StoredTrack>
}): Promise<StoredLibrary> {
  const db = await ensureDb()
  const key = String(telegramId)
  const stored: StoredLibrary = {
    playlists: library.playlists || [],
    tracks: library.tracks || {},
    updatedAt: new Date().toISOString(),
  }
  db.libraries[key] = stored
  await saveDb(db)
  return stored
}

/** Merge guest library into server library (union by playlist/track id). */
export async function mergeGuestLibrary(
  telegramId: number,
  guest: { playlists: StoredPlaylist[]; tracks: Record<string, StoredTrack> },
): Promise<StoredLibrary> {
  const current = await getLibrary(telegramId)
  const tracks = { ...current.tracks, ...(guest.tracks || {}) }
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
    displayName: [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || `id${user.telegramId}`,
  }
}
