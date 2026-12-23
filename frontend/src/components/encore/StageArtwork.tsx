import { useState, type ReactNode, type ComponentProps } from 'react'
import { AudioLines, Disc3 } from 'lucide-react'
import { AnimatePresence, m } from 'motion/react'
import { useCinematicMotion, useCinematicScene } from '../../hooks/useCinematicMotion'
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
  controls,
}: {
  label: string
  title?: string
  image?: string | null
  children?: ReactNode
  kind?: ArtworkKind
  portrait?: ReactNode
  controls?: ReactNode
  headerProps?: Pick<ComponentProps<'header'>, 'ref' | 'onMouseEnter' | 'onMouseLeave' | 'onFocus' | 'onBlur'>
}) {
  const scene = useCinematicScene()
  const { disabled } = useCinematicMotion()
  return (
    <header {...headerProps} ref={(element) => {
      scene.ref.current = element
      const callerRef = headerProps?.ref
      if (typeof callerRef === 'function') callerRef(element)
      else if (callerRef) callerRef.current = element
    }} data-scene-active={scene.playing} className={`encore-page-hero${image ? ' encore-page-hero-with-art' : ''}`}>
      <AnimatePresence initial={false}>
        <m.div key={image ?? 'stage-light'} className="encore-hero-artwork" aria-hidden="true"
          initial={{ opacity: disabled ? 1 : 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          transition={{ duration: disabled ? 0 : 0.55 }}>
          <StageArtwork image={image} hero kind={kind} />
        </m.div>
      </AnimatePresence>
      <span className="encore-hero-light" aria-hidden="true" />
      <div className="encore-page-hero-content">
        {portrait}
        <h1 data-view-heading tabIndex={-1} aria-label={title === label ? undefined : `${label}, ${title}`}>
          {title}
        </h1>
        {children}
      </div>
      {controls}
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
  subtitle?: ReactNode
  href?: string
  score?: string
}) {
  const { disabled } = useCinematicMotion()
  const Tag = href ? 'a' : 'div'
  return (
    <Tag className="encore-poster-link" data-motion-disabled={disabled} href={href}>
      <StageArtwork image={image} kind={kind} />
      <span className="encore-poster-caption">
        <strong>{title}</strong>
        {typeof subtitle === 'string' ? <small>{subtitle}</small> : subtitle}
        {score ? <b className="encore-poster-score">{score}</b> : null}
      </span>
    </Tag>
  )
}
