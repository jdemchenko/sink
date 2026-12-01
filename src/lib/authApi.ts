import type { LibraryState } from './types'

export type AuthUser = {
  telegramId: number
  firstName: string
  lastName?: string
  username?: string
  photoUrl?: string
  displayName: string
}

export type AuthConfigResponse = {
  ok: true
  configured: boolean
  botUsername: string | null
  message: string | null
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
  })
  const text = await res.text()
  let data: { ok?: boolean; error?: string }
  try {
    data = JSON.parse(text) as { ok?: boolean; error?: string }
  } catch {
    throw new Error(
      res.ok
        ? 'Сервер вернул неожиданный ответ. Обнови страницу.'
        : 'Сервер временно недоступен. Попробуй позже.',
    )
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Ошибка ${res.status}`)
  }
  return data as T
}

export function fetchAuthConfig() {
  return jsonFetch<AuthConfigResponse>('/api/auth/config')
}

export function fetchMe() {
  return jsonFetch<{ ok: true; user: AuthUser | null }>('/api/auth/me')
}

export function loginWithTelegram(payload: Record<string, unknown>) {
  return jsonFetch<{ ok: true; user: AuthUser; library: LibraryState }>('/api/auth/telegram', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

export function logoutRequest() {
  return jsonFetch<{ ok: true }>('/api/auth/logout', { method: 'POST' })
}

export function fetchServerLibrary() {
  return jsonFetch<{ ok: true; library: LibraryState }>('/api/library/server')
}

export function saveServerLibrary(library: LibraryState) {
  return jsonFetch<{ ok: true; library: LibraryState }>('/api/library/server', {
    method: 'PUT',
    body: JSON.stringify(library),
  })
}

export function mergeGuestLibrary(library: LibraryState) {
  return jsonFetch<{ ok: true; library: LibraryState; message: string }>('/api/library/merge', {
    method: 'POST',
    body: JSON.stringify(library),
  })
}
