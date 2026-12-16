import { useConcertRating } from '../../hooks/useConcertRating'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { m, useMotionValue, useSpring } from 'motion/react'
import {
  ArrowDown,
  ArrowLeft,
  ArrowUpRight,
  CalendarCheck,
  ChevronDown,
  Music2,
  PencilLine,
  Play,
  RotateCcw,
} from 'lucide-react'
import type { Concert, QueuedMutation } from '../../types'
import { queuedReviewConcertId } from '../../lib/api'
import { artworkSrcSet, featuredArtworkSrcSet, resizeArtwork } from '../../lib/artwork'
import { ConcertRatingVerdict } from '../ConcertRatingSettings'
import { selectFeaturedConcert } from '../../lib/cinematic'
import { parseGuests } from '../../lib/guests'
import { MotionToggle } from '../cinematic/CinematicMotion'
import {
  useCinematicMotion,
  useCinematicScene,
} from '../../hooks/useCinematicMotion'
import { StageReplay } from './StageReplay'
import './stage.css'

import { stageDate } from './stageDate'
const venueName = (venue: string) =>
  venue.replace(/\s*\([^)]*\)\s*$/, '').trim()
const palettes = ['#ff7149', '#ad8ff0', '#50cbb8', '#e8a559', '#e985b0']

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

function ArchiveJump({ toolbar = false }: { toolbar?: boolean }) {
  return <a className={toolbar ? 'stage-archive-jump-toolbar' : 'stage-archive-jump'} href="#stage-archive">
    The archive <ArrowDown size={13} aria-hidden="true" />
  </a>
}

function Tilt({
  children,
  className,
}: {
  children: ReactNode
  className: string
}) {
  const { disabled } = useCinematicMotion()
  const x = useMotionValue(0),
    y = useMotionValue(0)
  const rotateX = useSpring(x, { stiffness: 180, damping: 24 })
  const rotateY = useSpring(y, { stiffness: 180, damping: 24 })
  useEffect(() => {
    if (disabled) {
      x.set(0)
      y.set(0)
      rotateX.jump(0)
      rotateY.jump(0)
    }
  }, [disabled, x, y, rotateX, rotateY])
  return (
    <m.div
      className={className}
      style={{ rotateX, rotateY }}
      onPointerMove={(event) => {
        if (disabled || event.pointerType === 'touch') return
        const rect = event.currentTarget.getBoundingClientRect()
        x.set((0.5 - (event.clientY - rect.top) / rect.height) * 9)
        y.set(((event.clientX - rect.left) / rect.width - 0.5) * 13)
      }}
      onPointerLeave={() => {
        x.set(0)
        y.set(0)
      }}
      onPointerCancel={() => {
        x.set(0)
        y.set(0)
      }}
    >
      {children}
    </m.div>
  )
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

function StageHero({
  concert,
  onOpen,
  onAdd,
}: {
  concert?: Concert
  onOpen: (concert: Concert) => void
  onAdd: () => void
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
            ? concert.status === 'Want to Go'
              ? 'Up next'
              : 'Last show'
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
      <ArchiveJump />
    </section>
  )
}

function ConcertRibbon({
  concerts,
  onOpen,
}: {
  concerts: Concert[]
  onOpen: (concert: Concert) => void
}) {
  const { ref, playing } = useCinematicScene()
  const rows = useMemo(
    () =>
      [...concerts].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 10),
    [concerts],
  )
  if (!rows.length) return null
  return (
    <section
      ref={ref}
      className="stage-ticker"
      data-playing={playing}
      aria-label="Concert strip"
    >
      <div className="stage-ribbon-viewport">
        <div className="stage-ribbon">
          {[false, true].map((duplicate) => (
            <div
              key={String(duplicate)}
              className="stage-ribbon-group"
              aria-hidden={duplicate}
            >
              {rows.map((concert) => (
                <button
                  type="button"
                  key={concert.id}
                  onClick={() => onOpen(concert)}
                  tabIndex={duplicate ? -1 : 0}
                  onFocus={(event) => {
                    const button = event.currentTarget
                    requestAnimationFrame(() => {
                      const viewport = button.closest<HTMLElement>('.stage-ribbon-viewport')
                      if (!viewport || document.activeElement !== button || getComputedStyle(viewport).overflowX !== 'auto') return
                      const visible = viewport.getBoundingClientRect()
                      const item = button.getBoundingClientRect()
                      const left = Math.max(0, visible.left) + 8
                      const right = Math.min(window.innerWidth, visible.right) - 8
                      if (item.left < left) viewport.scrollLeft += item.left - left
                      else if (item.right > right) viewport.scrollLeft += item.right - right
                    })
                  }}
                >
                  <span>{concert.artist}</span>
                  <small>{stageDate(concert.date)}</small>
                  <i aria-hidden="true">✦</i>
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

export function StageConcerts({
  chronological,
  concerts,
  allConcerts,
  personalConcerts,
  memberId,
  queuedReviewIds,
  reviewIssues,
  onReview,
  onConfirmAttendance,
  onOpen,
  onClassic,
  onAdd,
  search,
  onClearSearch,
  children,
}: {
  chronological: boolean
  concerts: Concert[]
  allConcerts: Concert[]
  personalConcerts: Concert[]
  memberId: string
  queuedReviewIds: ReadonlySet<string>
  reviewIssues: QueuedMutation[]
  onReview: (concert: Concert, opener: HTMLButtonElement) => void
  onConfirmAttendance: (concert: Concert, opener: HTMLButtonElement) => void
  onOpen: (concert: Concert) => void
  onClassic: (event: MouseEvent<HTMLAnchorElement>) => void
  onAdd: () => void
  search: string
  onClearSearch: () => void
  children: (yearFilter: ReactNode, yearActive: boolean) => ReactNode
}) {
  const rating = useConcertRating()
  const [year, setYear] = useState('all')
  const [replay, setReplay] = useState(false)
  const replayButton = useRef<HTMLButtonElement>(null)
  const { disabled } = useCinematicMotion()
  const years = useMemo(
    () =>
      [...new Set(allConcerts.map((c) => c.date.slice(0, 4)))].sort().reverse(),
    [allConcerts],
  )
  const selectedYear = year === 'all' || years.includes(year) ? year : 'all'
  const filtered = concerts.filter(
    (c) => selectedYear === 'all' || c.date.startsWith(selectedYear),
  )
  const byYear = new Map<string, Concert[]>()
  if (chronological && selectedYear === 'all') {
    for (const concert of filtered) {
      const archiveYear = concert.date.slice(0, 4)
      const group = byYear.get(archiveYear)
      if (group) group.push(concert)
      else byYear.set(archiveYear, [concert])
    }
  }
  const groups = byYear.size > 1 ? [...byYear] : [['', filtered] as const]
  const attended = personalConcerts
    .filter(
      (c) =>
        c.status === 'Attended' &&
        (selectedYear === 'all' || c.date.startsWith(selectedYear)),
    )
    .sort((a, b) => a.date.localeCompare(b.date))
  const needsReview = personalConcerts.filter((concert) =>
    concert.status === 'Attended' && concert.personal_rating == null
    && concert.attendees.some((attendee) => attendee.user_id === memberId && attendee.attendance_status === 'Attended'),
  ).sort((a, b) => b.date.localeCompare(a.date))
  const reviewIssuesByConcert = new Set(reviewIssues.map(queuedReviewConcertId))
  const today = new Date()
  const localDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const needsAttendance = personalConcerts.filter((concert) =>
    concert.status === 'Want to Go' && concert.date < localDate
    && concert.attendees.some((attendee) => attendee.user_id === memberId && attendee.attendance_status === 'Planned'),
  ).sort((a, b) => b.date.localeCompare(a.date))
  const featured = selectFeaturedConcert(personalConcerts, localDate)
  const palette =
    selectedYear === 'all' ? 0 : Number(selectedYear) % palettes.length
  const yearFilter = (
    <div className="stage-year-tabs" role="group" aria-label="Filter by year">
      {['all', ...years].map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={selectedYear === value}
          onClick={() => setYear(value)}
        >
          {value === 'all' ? 'All years' : value}
        </button>
      ))}
    </div>
  )
  return (
    <main
      className="stage-page"
      data-motion={disabled || replay ? 'off' : 'on'}
      style={{ '--stage-accent': palettes[palette] } as CSSProperties}
    >
      <div className="stage-toolbar">
        <a href="/?view=classic" onClick={onClassic}>
          <ArrowLeft size={15} />
          Classic view
        </a>
        <ArchiveJump toolbar />
        <MotionToggle />
      </div>
      <StageHero concert={featured} onOpen={onOpen} onAdd={onAdd} />
      <ConcertRibbon concerts={allConcerts} onOpen={onOpen} />
      <section
        className="stage-archive"
        id="stage-archive"
        tabIndex={-1}
        aria-labelledby="stage-archive-title"
      >
        <div className="stage-archive-head">
          <div>
            <span className="stage-eyebrow">Concert archive</span>
            <h2 id="stage-archive-title" tabIndex={-1}>Your shows.</h2>
          </div>
          <button
            ref={replayButton}
            type="button"
            className="stage-replay-launch"
            disabled={!attended.length}
            onClick={() => setReplay(true)}
          >
            <Play size={15} />
            Replay{selectedYear === 'all' ? '' : ` ${selectedYear}`}
          </button>
        </div>
        {needsAttendance.length > 0 && (
          <details className="stage-review-queue">
            <summary id="stage-attendance-toggle">
              <CalendarCheck size={18} aria-hidden="true" />
              <span>Confirm attendance</span>
              <span className="stage-review-count">{needsAttendance.length}</span>
              <ChevronDown className="stage-review-chevron" size={17} aria-hidden="true" />
            </summary>
            <ul>
              {needsAttendance.map((concert) => (
                <li key={concert.id}>
                  <div>
                    <strong>{concert.artist}</strong>
                    <small>{stageDate(concert.date)} · {venueName(concert.venue)}</small>
                  </div>
                  <button
                    type="button"
                    aria-label={`Confirm attendance for ${concert.artist}, ${stageDate(concert.date)}`}
                    onClick={(event) => onConfirmAttendance(concert, event.currentTarget)}
                  >
                    Confirm
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {needsReview.length > 0 && (
          <details className="stage-review-queue">
            <summary id="stage-needs-review-toggle">
              <PencilLine size={18} aria-hidden="true" />
              <span>Needs review</span>
              <span className="stage-review-count">{needsReview.length}</span>
              <ChevronDown className="stage-review-chevron" size={17} aria-hidden="true" />
            </summary>
            <ul>
              {needsReview.map((concert) => {
                const queued = queuedReviewIds.has(concert.id)
                const action = reviewIssuesByConcert.has(concert.id) ? 'Check sync' : queued ? 'Pending sync' : 'Review'
                return (
                  <li key={concert.id}>
                    <div>
                      <strong>{concert.artist}</strong>
                      <small>{stageDate(concert.date)} · {venueName(concert.venue)}</small>
                    </div>
                    <button
                      type="button"
                      aria-label={`${action}: ${concert.artist}, ${stageDate(concert.date)}`}
                      aria-disabled={queued}
                      onClick={(event) => { if (!queued) onReview(concert, event.currentTarget) }}
                    >
                      {action}
                    </button>
                  </li>
                )
              })}
            </ul>
          </details>
        )}
        {children(yearFilter, selectedYear !== 'all')}
        <p className="stage-result-count" role="status">
          {filtered.length} {filtered.length === 1 ? 'show' : 'shows'}
        </p>
        <div className="stage-poster-area">
          {groups.length === 1 && <span
            key={selectedYear}
            className="stage-year-ghost"
            aria-hidden="true"
          >
            {selectedYear === 'all' ? 'ENCORE' : selectedYear}
          </span>}
          {filtered.length ? groups.map(([archiveYear, group]) => (
            <section key={archiveYear} className={archiveYear ? 'stage-archive-year' : undefined} aria-labelledby={archiveYear ? `stage-year-header-${archiveYear}` : undefined}>
              {archiveYear && (
                <div className="stage-archive-year-rule">
                  <h3 id={`stage-year-header-${archiveYear}`}>{archiveYear}</h3>
                </div>
              )}
              <div className="stage-posters">
                {group.map((concert) => (
                  <div className="stage-poster" key={concert.id}>
                    {concert.image ? (
                      <img
                        className="stage-poster-glow"
                        alt=""
                        src={resizeArtwork(concert.image, 300)}
                        loading="lazy"
                      />
                    ) : null}
                    <Tilt className="stage-poster-tilt">
                      <button
                        type="button"
                        className="stage-poster-open"
                        id={`stage-open-${concert.id}`}
                        aria-label={`Open ${concert.artist} concert`}
                        onClick={() => onOpen(concert)}
                      >
                        <span className="stage-poster-image">
                          {concert.image ? (
                            <img
                              src={resizeArtwork(concert.image, 640)}
                              srcSet={artworkSrcSet(
                                concert.image,
                                [300, 640, 960],
                              )}
                              sizes="(max-width: 700px) 44vw, 28vw"
                              alt=""
                              loading="lazy"
                              decoding="async"
                              draggable={false}
                            />
                          ) : (
                            <span className="stage-art-fallback">
                              <Music2 size={64} />
                            </span>
                          )}
                          <span className="stage-poster-shade" />
                          {concert.personal_rating != null ? (
                            <span className="stage-poster-rating" aria-label={`Rating: ${rating.scale === 100 ? rating.full(concert.personal_rating) : rating.accessible(concert.personal_rating)}`}>
                              {rating.format(concert.personal_rating)}{rating.scale !== 100 && <small className="stage-rating-unit">{rating.suffix}</small>}
                              {rating.showGuide && <ConcertRatingVerdict score={concert.personal_rating} />}
                            </span>
                          ) : (
                            <span className="stage-poster-status">{concert.status}</span>
                          )}
                          <strong className="stage-poster-title">
                            {concert.artist}
                          </strong>
                        </span>
                        <span className="stage-poster-meta">
                          <span>{venueName(concert.venue)}</span>
                          <span>{stageDate(concert.date)}</span>
                        </span>
                      </button>
                    </Tilt>
                  </div>
                ))}
              </div>
            </section>
          )) : (
            <div className="stage-empty">
              <h3>
                {allConcerts.length
                  ? 'No matching shows.'
                  : 'Add your first concert.'}
              </h3>
              {allConcerts.length ? (
                <>
                  <p>Try another year or clear a filter.</p>
                  {search.trim() ? (
                    <button
                      type="button"
                      className="stage-action"
                      onClick={onClearSearch}
                    >
                      Clear search
                    </button>
                  ) : null}
                </>
              ) : (
                <button type="button" className="stage-action" onClick={onAdd}>
                  Add concert
                </button>
              )}
            </div>
          )}
        </div>
      </section>
      {replay ? (
        <StageReplay
          concerts={attended}
          period={selectedYear}
          onClose={() => {
            setReplay(false)
            requestAnimationFrame(() => replayButton.current?.focus())
          }}
        />
      ) : null}
    </main>
  )
}
