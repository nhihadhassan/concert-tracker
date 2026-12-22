import type { ReactNode } from 'react'
import { StageArtwork } from './StageArtwork'
import './stubs.css'

/** A ticket stub. The torn end holds artwork or a score when there is one. */
export function Stub({ href, title, meta, note, image, children }: {
  href?: string
  title: string
  meta?: string
  note?: string
  image?: string | null
  children?: ReactNode
}) {
  const body = (
    <>
      <span className="stub-body">
        {note ? <span className="stub-note">{note}</span> : null}
        <strong>{title}</strong>
        {meta ? <span className="stub-meta">{meta}</span> : null}
        {children}
      </span>
      {image ? <span className="stub-art"><StageArtwork image={image} /></span> : null}
    </>
  )
  return href ? <a className="stub" href={href}>{body}</a> : <div className="stub">{body}</div>
}
