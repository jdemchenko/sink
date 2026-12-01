import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'

const databaseUrl = process.env.DATABASE_URL?.trim() ?? ''
let pool: pg.Pool | undefined
let local: Promise<PGlite> | undefined

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export async function sql<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  if (databaseUrl !== '') {
    pool ??= new pg.Pool({ connectionString: databaseUrl, max: 5 })
    return (await pool.query(text, params)).rows as T[]
  }
  local ??= startLocal().catch((error: unknown) => {
    local = undefined
    throw error
  })
  return (await (await local).query<T>(text, params)).rows
}

/** Repo root locally; on Netlify Functions, included migrations sit at cwd. */
async function resolveMigrationsDir(): Promise<string> {
  const candidates = [
    path.join(rootDir, 'migrations'),
    path.join(process.cwd(), 'migrations'),
    path.resolve('migrations'),
  ]
  for (const dir of candidates) {
    const files = await readdir(dir).catch(() => [] as string[])
    if (files.some((f) => f.endsWith('.sql'))) return dir
  }
  return candidates[0]!
}

async function startLocal(): Promise<PGlite> {
  const db = new PGlite()
  const migrationsDir = await resolveMigrationsDir()
  const files = (await readdir(migrationsDir).catch(() => []))
    .filter((f) => f.endsWith('.sql'))
    .sort()
  for (const file of files) {
    await db.exec(await readFile(path.join(migrationsDir, file), 'utf8'))
  }
  return db
}
