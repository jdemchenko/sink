import { Link } from 'react-router-dom'
import './EmptyState.css'

type Props = {
  title: string
  text: string
  actionLabel?: string
  actionTo?: string
  onAction?: () => void
  secondaryLabel?: string
  onSecondary?: () => void
}

export function EmptyState({
  title,
  text,
  actionLabel,
  actionTo,
  onAction,
  secondaryLabel,
  onSecondary,
}: Props) {
  return (
    <div className="empty-state anim-fade">
      <div className="empty-state__glow" aria-hidden="true" />
      <h2 className="empty-state__title">{title}</h2>
      <p className="empty-state__text">{text}</p>
      <div className="empty-state__actions">
        {actionLabel && actionTo && (
          <Link className="btn btn--primary" to={actionTo}>
            {actionLabel}
          </Link>
        )}
        {actionLabel && onAction && !actionTo && (
          <button type="button" className="btn btn--primary" onClick={onAction}>
            {actionLabel}
          </button>
        )}
        {secondaryLabel && onSecondary && (
          <button type="button" className="btn btn--ghost" onClick={onSecondary}>
            {secondaryLabel}
          </button>
        )}
      </div>
    </div>
  )
}
