import './CoverThumb.css'

type Props = {
  url?: string | null
  className?: string
}

/** Square cover with CSS gradient fallback when no image URL. */
export function CoverThumb({ url, className = 'track-row__thumb' }: Props) {
  if (!url) {
    return <span className={className} aria-hidden="true" />
  }
  return (
    <span className={`${className} has-art`} aria-hidden="true">
      <img className="cover-thumb__img" src={url} alt="" loading="lazy" decoding="async" />
    </span>
  )
}

/** Prefer source artwork; otherwise YouTube frame for a matched video. */
export function artworkForTrack(track: {
  artworkUrl?: string
  youtubeId?: string
}): string | undefined {
  if (track.artworkUrl) return track.artworkUrl
  if (track.youtubeId) return `https://i.ytimg.com/vi/${track.youtubeId}/hqdefault.jpg`
  return undefined
}
