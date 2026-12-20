import { useState, type ReactNode, type ComponentProps } from 'react'
import { AudioLines, Disc3 } from 'lucide-react'
import { artworkSrcSet, featuredArtworkSrcSet, resizeArtwork } from '../../lib/artwork'

type ArtworkKind = 'concert' | 'album'

export function StageArtwork({
  image,
  kind = 'concert',
  hero = false,
}: {
  image?: string | null
  kind?: ArtworkKind
  hero?: boolean
}) {
  const [failedImage, setFailedImage] = useState<string | null>(null)
  const Icon = kind === 'album' ? Disc3 : AudioLines
  return (
    <span className={`encore-artwork encore-artwork-${kind}`} aria-hidden="true">
      {image && image !== failedImage ? (
        <img
          src={resizeArtwork(image, hero ? 960 : 400)}
          srcSet={hero ? featuredArtworkSrcSet(image) : artworkSrcSet(image, [240, 400, 640])}
          sizes={hero ? '100vw' : '(max-width: 650px) 45vw, 260px'}
          loading={hero ? 'eager' : 'lazy'}
          fetchPriority={hero ? 'high' : undefined}
          decoding="async"
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setFailedImage(image)}
        />
      ) : !hero ? (
        <Icon size={36} strokeWidth={1.15} />
      ) : null}
    </span>
  )
}

export function StagePageHero({
  label,
  title = label,
  image,
  children,
  kind,
  headerProps,
  portrait,
}: {
  label: string
  title?: string
  image?: string | null
  children?: ReactNode
  kind?: ArtworkKind
  portrait?: ReactNode
  headerProps?: Pick<ComponentProps<'header'>, 'ref' | 'onMouseEnter' | 'onMouseLeave' | 'onFocus' | 'onBlur'>
}) {
  return (
    <header {...headerProps} className={`encore-page-hero${image ? ' encore-page-hero-with-art' : ''}`}>
      <StageArtwork image={image} hero kind={kind} />
      <div className="encore-page-hero-content">
        {portrait}
        <h1 data-view-heading tabIndex={-1} aria-label={title === label ? undefined : `${label}, ${title}`}>
          {title}
        </h1>
        {children}
      </div>
    </header>
  )
}

export function PosterLink({
  image,
  kind,
  title,
  subtitle,
  href,
  score,
}: {
  image?: string | null
  kind?: ArtworkKind
  title: string
  subtitle?: string
  href: string
  score?: string
}) {
  return (
    <a className="encore-poster-link" href={href}>
      <StageArtwork image={image} kind={kind} />
      <span className="encore-poster-caption">
        <strong>{title}</strong>
        {subtitle ? <small>{subtitle}</small> : null}
        {score ? <b className="encore-poster-score">{score}</b> : null}
      </span>
    </a>
  )
}
