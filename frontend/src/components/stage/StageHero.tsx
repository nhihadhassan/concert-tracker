import { useState, type ReactNode } from 'react'
import { ArrowUpRight, Music2, RotateCcw } from 'lucide-react'
import type { Concert } from '../../types'
import { useCinematicScene } from '../../hooks/useCinematicMotion'
import { featuredArtworkSrcSet } from '../../lib/artwork'
import { parseGuests } from '../../lib/guests'
import { stageDate, venueName } from './stageDate'
import { Tilt } from './Tilt'
import './stage.css'

function FeaturedArtwork({ concert, backdrop = false }: { concert: Concert; backdrop?: boolean }) {
  const [useOriginal, setUseOriginal] = useState(false)
  const [unavailable, setUnavailable] = useState(false)

  if (!concert.image || unavailable) {
    return backdrop ? null : <span className="stage-art-fallback" aria-hidden="true"><Music2 size={70} /></span>
  }

  const srcSet = useOriginal ? undefined : featuredArtworkSrcSet(concert.image)
  return <img
    className={backdrop ? 'stage-backdrop' : undefined}
    src={concert.image}
    srcSet={srcSet}
    sizes={backdrop ? '112vw' : '(max-width: 700px) min(210px, 70vw), clamp(230px, 28vw, 430px)'}
    alt=""
    data-stage-featured-art={backdrop ? undefined : ''}
    data-concert-id={backdrop ? undefined : concert.id}
    decoding="async"
    draggable={false}
    onError={(event) => {
      if (srcSet && event.currentTarget.currentSrc !== event.currentTarget.src) setUseOriginal(true)
      else setUnavailable(true)
    }}
  />
}

function Ticket({
  concert,
  onOpen,
}: {
  concert: Concert
  onOpen: (concert: Concert) => void
}) {
  const [flipped, setFlipped] = useState(false)
  const guests = [
    ...concert.attendees
      .filter((a) => a.attendance_status !== 'Did Not Attend')
      .map((a) => a.display_name),
    ...parseGuests(concert.companions),
  ]
  return (
    <div className="stage-ticket-space">
      <div className="stage-ticket-float">
        <Tilt className="stage-ticket-tilt">
          <div className={`stage-ticket-turn${flipped ? ' is-flipped' : ''}`}>
            <button
              type="button"
              className="stage-ticket-front"
              aria-label={`Open featured concert: ${concert.artist}`}
              onClick={() => onOpen(concert)}
              tabIndex={flipped ? -1 : 0}
              aria-hidden={flipped}
              inert={flipped}
            >
              <FeaturedArtwork key={concert.image} concert={concert} />
              <span className="stage-ticket-label">
                <strong>{concert.tour || concert.artist}</strong>
                <small>{stageDate(concert.date)}</small>
              </span>
              <span className="stage-ticket-stub">
                <span>{concert.status}</span>
                <i aria-hidden="true" />
              </span>
            </button>
            <div
              className="stage-ticket-back"
              aria-hidden={!flipped}
              inert={!flipped}
            >
              <span className="stage-eyebrow">{stageDate(concert.date)}</span>
              <h2>{concert.artist}</h2>
              <dl>
                <div>
                  <dt>Venue</dt>
                  <dd>{venueName(concert.venue) || 'Not added'}</dd>
                </div>
                <div>
                  <dt>Seat</dt>
                  <dd>{concert.seat || 'Not added'}</dd>
                </div>
                <div>
                  <dt>
                    {concert.status === 'Want to Go'
                      ? 'Going with'
                      : 'Who went'}
                  </dt>
                  <dd>{[...new Set(guests)].join(', ') || 'Not added'}</dd>
                </div>
              </dl>
              <button
                className="stage-action"
                type="button"
                onClick={() => onOpen(concert)}
              >
                Open concert <ArrowUpRight size={16} />
              </button>
            </div>
          </div>
        </Tilt>
      </div>
      <button
        className="stage-ticket-flip"
        type="button"
        aria-pressed={flipped}
        onClick={() => setFlipped((v) => !v)}
      >
        <RotateCcw size={14} />
        {flipped ? 'Show artwork' : 'Flip ticket'}
      </button>
    </div>
  )
}

/** The lit featured-show scene. Concerts and Home share it. */
export function StageHero({
  concert,
  lead,
  onOpen,
  onAdd,
  children,
}: {
  concert?: Concert
  /** Replaces "Up next" or "Last show" above the artist. */
  lead?: string
  onOpen: (concert: Concert) => void
  onAdd: () => void
  children?: ReactNode
}) {
  const { ref, playing } = useCinematicScene()
  const parts = concert?.artist.split(/\s+(?:and|&)\s+/i)
  return (
    <section
      className="stage-hero"
      ref={ref}
      data-playing={playing}
      aria-label="Featured concert"
    >
      {concert?.image ? (
        <FeaturedArtwork key={concert.image} concert={concert} backdrop />
      ) : null}
      <div className="stage-haze" aria-hidden="true" />
      <div className="stage-beam" aria-hidden="true" />
      <div className="stage-beam stage-beam-two" aria-hidden="true" />
      <div className="stage-grain" aria-hidden="true" />
      <div className="stage-hero-copy">
        <span className="stage-eyebrow">
          <i />
          {concert
            ? lead ?? (concert.status === 'Want to Go'
              ? 'Up next'
              : 'Last show')
            : 'Concerts'}
          {concert ? ` · ${stageDate(concert.date)}` : ''}
        </span>
        <h1
          data-view-heading
          tabIndex={-1}
          className={
            (concert?.artist.length ?? 0) > 30 ? 'stage-title-long' : ''
          }
        >
          {parts?.length === 2 ? (
            <>
              {parts[0]}
              <span>
                <b>+</b>
                {parts[1]}
              </span>
            </>
          ) : (
            concert?.artist || 'Your next show.'
          )}
        </h1>
        {concert ? (
          <>
            <p>
              <strong>{concert.tour}</strong>
              {concert.tour ? <br /> : null}
              {venueName(concert.venue)}
            </p>
            <button
              className="stage-action"
              type="button"
              onClick={() => onOpen(concert)}
            >
              Open concert <ArrowUpRight size={17} />
            </button>
          </>
        ) : (
          <button className="stage-action" type="button" onClick={onAdd}>
            Add concert
          </button>
        )}
      </div>
      {concert ? (
        <Ticket key={concert.id} concert={concert} onOpen={onOpen} />
      ) : null}
      <span className="stage-hero-year" aria-hidden="true">
        {concert?.date.slice(0, 4)}
      </span>
      {children}
    </section>
  )
}
