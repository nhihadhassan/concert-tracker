import { useEffect, useId, useRef, useState } from 'react'
import { Camera, Download, Ellipsis, Link, MessageCircle, PencilLine, Share, Users, X } from 'lucide-react'
import { useConcertRating } from '../hooks/useConcertRating'
import { resizeArtwork } from '../lib/artwork'
import { downloadBlob } from '../lib/exports'
import { createConcertReviewCard } from '../lib/showShareCard'
import type { Concert } from '../types'
import './ConcertReviewShare.css'

const lineLimit = 120

function reviewExcerpt(notes: string | null | undefined) {
  const paragraph = notes?.trim().split(/\r?\n/)[0]?.trim() ?? ''
  const sentence = paragraph.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? paragraph
  if (sentence.length <= lineLimit) return sentence
  const clipped = sentence.slice(0, lineLimit - 1)
  return `${clipped.replace(/\s+\S*$/, '')}…`
}

export function ConcertReviewShare({ concert, notes }: { concert: Concert; notes?: string | null }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const modal = useRef<HTMLDialogElement>(null)
  const headingId = useId()
  const editorId = useId()
  const editor = useRef<HTMLLabelElement>(null)
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [line, setLine] = useState('')
  const [card, setCard] = useState<{ line: string; file: File; url: string } | null>(null)
  const [error, setError] = useState('')
  const [sharing, setSharing] = useState(false)
  const [feedback, setFeedback] = useState<'stories' | 'copied' | 'copy-fallback' | 'send-fallback' | null>(null)
  const concertUrl = new URL('/', window.location.origin)
  concertUrl.searchParams.set('concert', concert.id)
  const link = concertUrl.href
  const whatsApp = `https://wa.me/?text=${encodeURIComponent(link)}`
  const { artist, date, image, venue, personal_rating: score } = concert
  const rating = useConcertRating()
  const { scale } = rating

  useEffect(() => {
    const dialog = modal.current
    if (open && dialog && !dialog.open) dialog.showModal()
  }, [open])

  useEffect(() => {
    if (editing) editor.current?.scrollIntoView({ block: 'nearest' })
  }, [editing])

  useEffect(() => {
    if (!open) return
    let active = true
    let url: string | undefined
    const timer = window.setTimeout(() => {
      void createConcertReviewCard({
        artist, date, venue, image: image ? resizeArtwork(image, 1200) : null,
        rating: score, ratingScale: scale, reviewLine: line,
      }).then((blob) => {
        if (!active) return
        const name = artist.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'concert'
        const file = new File([blob], `encore-${name}-${date}.png`, { type: 'image/png' })
        url = URL.createObjectURL(file)
        setCard({ line, file, url })
      }).catch(() => {
        if (active) setError('Could not create the card. Close it and try again.')
      })
    }, 150)
    return () => {
      active = false
      window.clearTimeout(timer)
      if (url) URL.revokeObjectURL(url)
    }
  }, [artist, date, image, line, open, scale, score, venue])

  const ready = card?.line === line ? card : null
  const nativeShare = Boolean(ready && typeof navigator.share === 'function' && navigator.canShare?.({ files: [ready.file] }))
  const shareCard = async (stories = false) => {
    if (!ready) return
    setError('')
    setFeedback(stories ? 'stories' : null)
    if (!nativeShare) {
      if (!stories) setFeedback('send-fallback')
      return
    }
    setSharing(true)
    try {
      await navigator.share({ files: [ready.file] })
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === 'AbortError')) {
        setError('Could not open sharing. You can still save the PNG.')
      }
    } finally {
      setSharing(false)
    }
  }

  const copyLink = async () => {
    setError('')
    try {
      await navigator.clipboard.writeText(link)
      setFeedback('copied')
    } catch {
      setFeedback('copy-fallback')
    }
  }

  return <>
    <button ref={trigger} className="button button-primary" type="button" aria-haspopup="dialog" onClick={() => {
      setCard(null)
      setEditing(false)
      setError('')
      setFeedback(null)
      setLine(reviewExcerpt(notes))
      setOpen(true)
    }}>
      <Share size={16} aria-hidden="true" />Share review
    </button>
    {open ? <dialog ref={modal} className="concert-review-share" aria-labelledby={headingId}
      onCancel={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const bounds = event.currentTarget.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX >= bounds.right || event.clientY < bounds.top || event.clientY >= bounds.bottom) {
          modal.current?.close()
        }
      }}
      onClose={() => {
        setOpen(false)
        trigger.current?.focus({ preventScroll: true })
      }}>
      <header>
        <h2 id={headingId}>Share review</h2>
        <button className="review-card-close" type="button" aria-label="Close share review" onClick={() => modal.current?.close()} autoFocus>
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      <div className="review-card-layout">
        <div className="review-card-preview">
          {ready ? <img src={ready.url} alt={[artist, venue.split(' (')[0], score !== null ? rating.accessible(score) : null].filter(Boolean).join(' · ')} /> : (
            <p role="status">{error || 'Creating preview…'}</p>
          )}
        </div>
        <div className="review-card-controls">
          <p>1080 × 1920 · Instagram Story</p>
          <div className="review-card-actions" role="group" aria-label="Share destinations" tabIndex={0}>
            <button className="button button-primary review-card-action review-card-stories" type="button"
              disabled={!ready || sharing} onClick={() => void shareCard(true)}>
              <span className="review-card-action-icon"><Camera size={20} aria-hidden="true" /></span>Instagram Stories
            </button>
            <button className="button button-secondary review-card-action" type="button" disabled={!ready} onClick={() => {
              if (ready) downloadBlob(ready.file, ready.file.name)
            }}>
              <span className="review-card-action-icon"><Download size={20} aria-hidden="true" /></span>Save PNG
            </button>
            <button className="button button-secondary review-card-action" type="button" disabled={!ready || sharing} onClick={() => void shareCard()}>
              <span className="review-card-action-icon"><Users size={20} aria-hidden="true" /></span>Friends &amp; groups
            </button>
            <a className="button button-secondary review-card-action review-card-whatsapp" href={whatsApp} target="_blank" rel="noreferrer">
              <span className="review-card-action-icon"><MessageCircle size={20} aria-hidden="true" /></span>WhatsApp link
            </a>
            <button className="button button-secondary review-card-action" type="button" onClick={() => void copyLink()}>
              <span className="review-card-action-icon"><Link size={20} aria-hidden="true" /></span>Copy link
            </button>
            <button className="button button-secondary review-card-action" type="button" disabled={!ready || sharing} onClick={() => void shareCard()}>
              <span className="review-card-action-icon"><Ellipsis size={20} aria-hidden="true" /></span>More apps
            </button>
            <button className="button button-secondary review-card-action review-card-edit" type="button" aria-expanded={editing}
              aria-controls={editorId} onClick={() => setEditing((value) => !value)}>
              <span className="review-card-action-icon"><PencilLine size={20} aria-hidden="true" /></span>Edit line
            </button>
          </div>
          {feedback === 'stories' ? <div className="review-card-feedback">
            <p role="status">{nativeShare ? 'Choose Instagram if it appears in your share sheet. Otherwise, save the PNG and upload it to a Story.' : 'Save the PNG, then open Instagram and add it to a Story.'}</p>
            <a href="https://www.instagram.com/" target="_blank" rel="noreferrer">Open Instagram</a>
          </div> : null}
          {feedback === 'send-fallback' ? <div className="review-card-feedback">
            <p role="status">Save the PNG to attach it in a chat or another app.</p>
          </div> : null}
          {feedback === 'copied' ? <div className="review-card-feedback">
            <p role="status">Concert link copied. It opens for people with access to this concert in Encore.</p>
          </div> : null}
          {feedback === 'copy-fallback' ? <div className="review-card-feedback">
            <label>Concert link <input value={link} readOnly onFocus={(event) => event.currentTarget.select()} /></label>
          </div> : null}
          <label id={editorId} ref={editor} className={`review-card-editor${editing ? ' is-open' : ''}`}>Review line <span>(optional)</span>
            <textarea rows={3} maxLength={lineLimit} value={line} onChange={(event) => {
              setCard(null)
              setError('')
              setLine(event.target.value)
            }} />
          </label>
          {ready && error ? <p role="alert">{error}</p> : null}
        </div>
      </div>
    </dialog> : null}
  </>
}
