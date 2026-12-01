import { Link } from 'react-router-dom'
import './BrandMark.css'

type Props = {
  size?: 'hero' | 'nav' | 'compact'
  to?: string
}

export function BrandMark({ size = 'nav', to = '/' }: Props) {
  const content = (
    <span className={`brand-mark brand-mark--${size}`}>
      <svg className="brand-mark__glyph" viewBox="0 0 48 48" aria-hidden="true">
        <path
          d="M8 26c10-16 22-16 32 0"
          fill="none"
          stroke="currentColor"
          strokeWidth="4.5"
          strokeLinecap="round"
        />
        <path
          d="M14 34c7-11 13-11 20 0"
          fill="none"
          stroke="currentColor"
          strokeWidth="3.5"
          strokeLinecap="round"
          opacity="0.7"
        />
      </svg>
      <span className="brand-mark__word">Синк</span>
    </span>
  )

  if (to) {
    return (
      <Link to={to} className="brand-mark-link" aria-label="Синк — на главную">
        {content}
      </Link>
    )
  }

  return content
}
