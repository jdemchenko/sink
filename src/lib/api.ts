import type { ImportJobClient } from './types'

export async function startImport(url: string, playlistName: string): Promise<ImportJobClient> {
  const res = await fetch('/api/import/url', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, playlistName }),
  })
  const data = await res.json()
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Не удалось начать импорт')
  }
  return data.job as ImportJobClient
}

export async function fetchImportJob(id: string): Promise<ImportJobClient> {
  const res = await fetch(`/api/import/jobs/${id}`)
  const data = await res.json()
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Задача не найдена')
  }
  return data.job as ImportJobClient
}

export async function validateImportUrl(url: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await fetch('/api/import/validate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  })
  const data = await res.json()
  if (!res.ok || !data.ok) return { ok: false, error: data.error || 'Некорректная ссылка' }
  return { ok: true }
}
