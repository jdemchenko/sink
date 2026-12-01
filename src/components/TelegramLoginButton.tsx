import { useEffect, useRef } from 'react'

type Props = {
  botUsername: string
  onAuth: (user: Record<string, unknown>) => void
  onError?: (message: string) => void
}

declare global {
  interface Window {
    __sinkTelegramAuth?: (user: Record<string, unknown>) => void
  }
}

/**
 * Renders the official Telegram Login Widget into a host node.
 * @see https://core.telegram.org/widgets/login
 */
export function TelegramLoginButton({ botUsername, onAuth, onError }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const onAuthRef = useRef(onAuth)
  onAuthRef.current = onAuth

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    window.__sinkTelegramAuth = (user) => {
      try {
        onAuthRef.current(user)
      } catch (err) {
        onError?.(err instanceof Error ? err.message : 'Ошибка входа')
      }
    }

    host.innerHTML = ''
    const script = document.createElement('script')
    script.src = 'https://telegram.org/js/telegram-widget.js?22'
    script.async = true
    script.setAttribute('data-telegram-login', botUsername)
    script.setAttribute('data-size', 'large')
    script.setAttribute('data-radius', '12')
    script.setAttribute('data-request-access', 'write')
    script.setAttribute('data-userpic', 'true')
    script.setAttribute('data-onauth', '__sinkTelegramAuth(user)')
    host.appendChild(script)

    return () => {
      delete window.__sinkTelegramAuth
      host.innerHTML = ''
    }
  }, [botUsername, onError])

  return <div className="tg-login-host" ref={hostRef} />
}
