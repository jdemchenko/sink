import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  fetchAuthConfig,
  fetchMe,
  fetchServerLibrary,
  loginWithTelegram,
  logoutRequest,
  mergeGuestLibrary,
  saveServerLibrary,
  type AuthUser,
} from './authApi'
import { useApp } from './AppContext'
import type { LibraryState } from './types'

type AuthContextValue = {
  ready: boolean
  configured: boolean
  botUsername: string | null
  configMessage: string | null
  user: AuthUser | null
  mergeOffer: boolean
  authError: string | null
  loginFromTelegram: (payload: Record<string, unknown>) => Promise<void>
  logout: () => Promise<void>
  acceptMerge: () => Promise<void>
  declineMerge: () => Promise<void>
  clearAuthError: () => void
}

const AuthContext = createContext<AuthContextValue | null>(null)

function libraryIsEmpty(lib: LibraryState) {
  return lib.playlists.length === 0 && Object.keys(lib.tracks).length === 0
}

function AuthInner({ children }: { children: ReactNode }) {
  const { library, replaceLibrary } = useApp()
  const [ready, setReady] = useState(false)
  const [configured, setConfigured] = useState(false)
  const [botUsername, setBotUsername] = useState<string | null>(null)
  const [configMessage, setConfigMessage] = useState<string | null>(null)
  const [user, setUser] = useState<AuthUser | null>(null)
  const [mergeOffer, setMergeOffer] = useState(false)
  const [guestSnapshot, setGuestSnapshot] = useState<LibraryState | null>(null)
  const [authError, setAuthError] = useState<string | null>(null)
  const syncTimer = useRef<number | null>(null)
  const skipNextSync = useRef(false)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const cfg = await fetchAuthConfig()
        if (cancelled) return
        setConfigured(cfg.configured)
        setBotUsername(cfg.botUsername)
        setConfigMessage(cfg.message)
        const me = await fetchMe()
        if (cancelled) return
        setUser(me.user)

        // Multi-device: on session restore, server library is source of truth.
        // Never write localStorage over the account until we have pulled first.
        if (me.user) {
          skipNextSync.current = true
          try {
            const server = await fetchServerLibrary()
            if (cancelled) return
            const hasServer = !libraryIsEmpty(server.library)
            const hasLocal = !libraryIsEmpty(library)
            if (hasServer) {
              replaceLibrary(server.library)
            } else if (hasLocal) {
              // Seed empty account from this browser (write-through on next sync tick).
              skipNextSync.current = false
            }
          } catch {
            // Keep local cache; sync stays skipped until next library edit.
          }
        }
      } catch (err) {
        if (!cancelled) {
          setConfigMessage(err instanceof Error ? err.message : 'Не удалось проверить вход')
        }
      } finally {
        if (!cancelled) setReady(true)
      }
    })()
    return () => {
      cancelled = true
    }
    // Intentionally once on mount: use initial local library snapshot only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Debounced write-through when logged in
  useEffect(() => {
    if (!user) return
    if (skipNextSync.current) {
      skipNextSync.current = false
      return
    }
    if (syncTimer.current) window.clearTimeout(syncTimer.current)
    syncTimer.current = window.setTimeout(() => {
      void saveServerLibrary(library).catch(() => {
        /* keep local; sync best-effort */
      })
    }, 900)
    return () => {
      if (syncTimer.current) window.clearTimeout(syncTimer.current)
    }
  }, [library, user])

  const loginFromTelegram = useCallback(
    async (payload: Record<string, unknown>) => {
      setAuthError(null)
      try {
        const guest = library
        const result = await loginWithTelegram(payload)
        setUser(result.user)
        const hasGuest = !libraryIsEmpty(guest)
        const hasServer = !libraryIsEmpty(result.library)
        if (hasGuest) {
          setGuestSnapshot(guest)
          setMergeOffer(true)
          skipNextSync.current = true
          if (hasServer) replaceLibrary(result.library)
        } else if (hasServer) {
          skipNextSync.current = true
          replaceLibrary(result.library)
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Не удалось войти'
        setAuthError(message)
        throw err
      }
    },
    [library, replaceLibrary],
  )

  const logout = useCallback(async () => {
    setAuthError(null)
    await logoutRequest()
    setUser(null)
    setMergeOffer(false)
    setGuestSnapshot(null)
  }, [])

  const acceptMerge = useCallback(async () => {
    if (!guestSnapshot) {
      setMergeOffer(false)
      return
    }
    const result = await mergeGuestLibrary(guestSnapshot)
    skipNextSync.current = true
    replaceLibrary(result.library)
    setMergeOffer(false)
    setGuestSnapshot(null)
  }, [guestSnapshot, replaceLibrary])

  const declineMerge = useCallback(async () => {
    setMergeOffer(false)
    setGuestSnapshot(null)
    // Keep whatever is currently shown (server lib if loaded, else guest already there)
  }, [])

  const value = useMemo(
    () => ({
      ready,
      configured,
      botUsername,
      configMessage,
      user,
      mergeOffer,
      authError,
      loginFromTelegram,
      logout,
      acceptMerge,
      declineMerge,
      clearAuthError: () => setAuthError(null),
    }),
    [
      ready,
      configured,
      botUsername,
      configMessage,
      user,
      mergeOffer,
      authError,
      loginFromTelegram,
      logout,
      acceptMerge,
      declineMerge,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

/** Must wrap inside AppProvider (needs replaceLibrary). */
export function AuthProvider({ children }: { children: ReactNode }) {
  return <AuthInner>{children}</AuthInner>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
