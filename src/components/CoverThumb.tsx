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

function youtubeThumb(youtubeId: string): string {
  return `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`
}

/**
 * Artwork URLs that appear on more than one track in a list — often a leftover
 * playlist-level cover from older imports (B1x soft demotion → YouTube thumb).
 */
export function sharedArtworkUrls(
  tracks: Array<{ artworkUrl?: string | null } | null | undefined>,
): Set<string> {
  const counts = new Map<string, number>()
  for (const t of tracks) {
    const url = t?.artworkUrl?.trim()
    if (!url) continue
    counts.set(url, (counts.get(url) || 0) + 1)
  }
  const shared = new Set<string>()
  for (const [url, n] of counts) {
    if (n > 1) shared.add(url)
  }
  return shared
}

/**
 * B1: Spotify/meta artwork → YouTube thumb → placeholder.
 * B1x: if artwork is shared across the current list and a match exists, prefer YouTube.
 */
export function artworkForTrack(
  track: {
    artworkUrl?: string
    youtubeId?: string
  },
  sharedArt?: Set<string>,
): string | undefined {
  const meta = track.artworkUrl?.trim() || undefined
  const yt = track.youtubeId ? youtubeThumb(track.youtubeId) : undefined
  const metaIsShared = Boolean(meta && sharedArt?.has(meta))

  if (meta && !(metaIsShared && yt)) return meta
  if (yt) return yt
  return meta
}
