import { useRef } from 'react'
import { useConcertRating } from '../hooks/useConcertRating'
import { Armchair, ArrowRight, CalendarDays, Disc3, Ellipsis, ExternalLink, Eye, EyeOff, Image, MapPin, Music2, Pencil, Plus, Star, Ticket, Trash2, Users, WalletCards, X } from 'lucide-react'
import { m, useReducedMotion } from 'motion/react'
import { useCinematicMotion } from '../hooks/useCinematicMotion'
import { downloadConcertCalendar } from '../lib/exports'
import './ConcertRatingBadge.css'
import { ConcertReviewShare } from './ConcertReviewShare'
import { spotifySearchUrl, verifiedSetlistsByConcertId } from '../lib/verifiedSetlists'
import type { Milestone } from '../lib/archiveInsights'
import type { SessionMember } from '../session/useSession'
import { parseGuests } from '../lib/guests'
import type { AttendanceStatus, Concert } from '../types'
import { lightUp } from '../lib/lightUp'

import { FavoriteButton } from './encore/AlbumTools'
import { DetailAlbum } from './encore/ShowAlbum'
import { ConcertSharing } from './friends/ConcertSharing'
import './ConcertDetail.css'

interface ConcertDetailProps {
  onAttendance?: (status: AttendanceStatus) => Promise<void>
  cinematic?: boolean
  hiddenFromArchive?: boolean
  onToggleArchiveVisibility?: () => void
  concert: Concert
  member: SessionMember
  milestones: Milestone[]
  onArtwork: (concert: Concert) => void
  onClose: () => void
  onDelete: (concert: Concert) => void
  onEdit: (concert: Concert) => void
}

const formatDate = (value: string) => new Intl.DateTimeFormat('en-CA', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(`${value}T12:00:00`))
const formatMoney = (value: number) => new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' }).format(value)

export function ConcertDetail({ cinematic = false, concert, member, milestones, onArtwork, onClose, onDelete, onEdit, onAttendance, hiddenFromArchive = false, onToggleArchiveVisibility }: ConcertDetailProps) {
  const options = useRef<HTMLDetailsElement>(null)
  const rating = useConcertRating()
  const ratingTier = concert.personal_rating === null ? undefined : rating.tier(concert.personal_rating)
  const reduced = useReducedMotion()
  const { disabled } = useCinematicMotion()
  const reduceMotion = reduced || (cinematic && disabled)
  const personalReview = concert.reviews.find((review) => review.reviewer_user_id === member.user_id)
  const attendees = concert.attendees.filter((attendee) => attendee.attendance_status !== 'Did Not Attend')
  const showMemberRatings = Boolean(member.library_id && concert.reviews.length > 1)
  const canArchive = !member.library_id || member.role === 'owner' || (
    concert.attendees.every((row) => row.user_id === member.user_id)
    && concert.reviews.every((row) => row.reviewer_user_id === member.user_id)
  )
  const scope = member.library_id ? `${member.user_id}:${member.library_id}` : null
  const personalAttendance = concert.attendees.find((row) => row.user_id === member.user_id)?.attendance_status
  const showEventStatus = !cinematic || !scope || !onAttendance || (
    concert.status !== personalAttendance && !(concert.status === 'Want to Go' && personalAttendance === 'Planned')
  )
  const reviewCard = concert.status !== 'Cancelled' && (
    personalReview || concert.personal_rating !== null || personalAttendance === 'Attended' || (!scope && concert.status === 'Attended')
  ) ? <ConcertReviewShare concert={concert} notes={personalReview?.notes} /> : null
  const favorite = scope && member.commercial_enabled
    ? <FavoriteButton scope={scope} kind="concert" id={concert.id} label={concert.artist} showIcon={cinematic} />
    : null
  const verifiedSetlist = verifiedSetlistsByConcertId[concert.id]
  const scores = [
    ['Enjoyment', personalReview?.enjoyment_score],
    ['Stage', personalReview?.stage_score],
    ['Setlist', personalReview?.setlist_score],
    ['Seat', personalReview?.seat_score],
    ['Performance', personalReview?.performance_score],
  ] as const
  const ratedScores = scores.filter(([, score]) => score != null)
  const hasRating = concert.personal_rating !== null || concert.combined_rating !== null || ratedScores.length > 0
  const archiveActionLabel = hiddenFromArchive ? 'Show in archive' : 'Hide from archive'
  const ArchiveIcon = hiddenFromArchive ? Eye : EyeOff
  const closeButton = <button className="detail-round-button concert-detail-close" type="button" onClick={onClose} aria-label="Close concert details" autoFocus><X size={20} aria-hidden="true" /></button>
  const runOption = (action: () => void) => {
    if (options.current) {
      options.current.open = false
      options.current.querySelector('summary')?.focus({ preventScroll: true })
    }
    action()
  }

  const content = (
    <>
      <section className={`detail-hero${concert.image ? '' : ' detail-hero-empty'}`}>
        {concert.image ? <m.img style={cinematic ? { viewTransitionName: 'stage-artwork' } : undefined} layoutId={reduceMotion || cinematic ? undefined : `concert-art-${concert.id}`} src={concert.image} alt={`${concert.artist} concert artwork`} decoding="async" /> : <span className="detail-art-fallback" aria-hidden="true"><Image size={54} /></span>}
        <span className="detail-hero-scrim" aria-hidden="true" />
        {!cinematic ? closeButton : null}
      </section>

      <div className="detail-panel">
        <header className="detail-heading">
          {!cinematic ? <div className="detail-top-actions">
            <div><button className="detail-round-button" type="button" onClick={() => onArtwork(concert)} aria-label={`Choose artwork for ${concert.artist}`}><Image size={18} /></button><button className="detail-round-button" type="button" onClick={() => onEdit(concert)} aria-label={`Edit ${concert.artist}`}><Pencil size={18} /></button>{onToggleArchiveVisibility ? (
              <button className="detail-round-button" type="button" onClick={onToggleArchiveVisibility} aria-label={archiveActionLabel} title={archiveActionLabel}><ArchiveIcon size={18} aria-hidden="true" /></button>
            ) : null}{canArchive ? <button className="detail-round-button detail-delete" type="button" onClick={() => onDelete(concert)} aria-label={`Delete ${concert.artist}`}><Trash2 size={18} /></button> : null}</div>
          </div> : null}
          <div className="detail-tags">
            {concert.genre ? <span className="genre-chip">{cinematic ? concert.genre : `#${concert.genre.replaceAll(' ', '')}`}</span> : null}
            {showEventStatus ? <span className={`status-chip status-${concert.status.toLowerCase().replaceAll(' ', '-')}`}>{concert.status}</span> : null}
            {hiddenFromArchive ? <span className="chip">Hidden from archive</span> : null}
            {concert.pending ? <span className="chip pending-chip">Pending sync</span> : null}
          </div>
          <h1 id="detail-title" data-view-heading tabIndex={-1}>{concert.artist}</h1>
          {concert.tour ? <p>{concert.tour}</p> : null}
        </header>

        <div className="detail-content">
          {scope && onAttendance
            ? <ConcertSharing concert={concert} memberId={member.user_id} socialEnabled={Boolean(member.friends_enabled)} commercialEnabled={member.commercial_enabled} scope={scope} onAttendance={onAttendance} favorite={favorite} reviewCard={reviewCard} />
            : favorite || reviewCard ? <div className="detail-action-row detail-standalone-actions">{favorite}{reviewCard}</div> : null}
          {favorite ? <nav className="detail-related" aria-label="More about this concert">
            <a href={`/?view=groups&forConcert=${concert.id}`}><Users size={16} aria-hidden="true" />Plan with friends<ArrowRight size={13} aria-hidden="true" /></a>
            <a href={`/?view=media&forConcert=${concert.id}`}><Image size={16} aria-hidden="true" />Photo recap<ArrowRight size={13} aria-hidden="true" /></a>
            <a href={`/?view=discover&artist=${encodeURIComponent(concert.artist)}&section=releases`}><Disc3 size={16} aria-hidden="true" />Related releases<ArrowRight size={13} aria-hidden="true" /></a>
          </nav> : null}
          {hasRating ? <section className="detail-rating" aria-labelledby="detail-rating-title">
            <div className="detail-rating-head">
              <div className="detail-rating-personal">
                <h2 id="detail-rating-title">{concert.personal_rating !== null ? 'Your rating' : 'Ratings'}</h2>
                {concert.personal_rating !== null ? <div className="detail-rating-primary">
                  <strong ref={lightUp} className="tier-score" data-tier={ratingTier?.id} title={ratingTier?.label}>{rating.format(concert.personal_rating)}</strong><small>{rating.suffix}</small>
                  {ratingTier ? <span className="sr-only">{ratingTier.label}</span> : null}
                </div> : null}
              </div>
              {concert.combined_rating !== null ? <div className="detail-rating-combined"><span>Combined</span><strong>{rating.full(concert.combined_rating)}</strong></div> : null}
            </div>
            {showMemberRatings ? <dl className="detail-scores" aria-label="Member ratings">
              {concert.reviews.map((review) => <div key={review.id}>
                <dt>{review.reviewer_name}</dt>
                <dd>{review.final_rating === null ? 'Unrated' : `${rating.full(review.final_rating)}`}</dd>
              </div>)}
            </dl> : null}
            {ratedScores.length ? <dl className="detail-scores detail-score-breakdown">{ratedScores.map(([label, score]) => <div key={label}><dt>{label}</dt><dd>{cinematic ? <><span aria-hidden="true">{rating.format(score!)}</span><span className="sr-only">{rating.accessible(score!)}</span></> : rating.full(score!)}</dd></div>)}</dl> : null}
          </section> : null}

          {concert.pending || concert.status === 'Cancelled' ? null
            : <DetailAlbum concertId={concert.id} upcoming={concert.status === 'Want to Go'} />}

          <section className="detail-people" aria-labelledby="detail-people-title">
            <div className="detail-section-heading"><Users aria-hidden="true" /><h2 id="detail-people-title">Who went</h2></div>
            {attendees.length || concert.companions ? <div className="people-list">{attendees.map((attendee) => <span key={attendee.user_id}><b aria-hidden="true">{attendee.display_name.slice(0, 1)}</b>{attendee.display_name}</span>)}{parseGuests(concert.companions).map((guest) => <span key={guest} className="guest-chip"><b aria-hidden="true">{guest.slice(0, 1).toUpperCase()}</b>{guest}</span>)}</div> : <p className="detail-empty-copy">No companions recorded.</p>}
          </section>

          <section className="detail-facts" aria-label="Concert details">
            <div><CalendarDays aria-hidden="true" /><span>Date</span><strong>{formatDate(concert.date)}</strong></div>
            <div><MapPin aria-hidden="true" /><span>Venue</span><strong>{concert.venue}</strong></div>
            {concert.seat ? <div><Armchair aria-hidden="true" /><span>Seat</span><strong>{concert.seat}</strong></div> : null}
            {concert.price !== null ? <div><WalletCards aria-hidden="true" /><span>Price</span><strong>{formatMoney(concert.price)}</strong></div> : null}
            <div><Ticket aria-hidden="true" /><span>Type</span><strong>{concert.type}</strong></div>
          </section>

          {verifiedSetlist ? <section className="detail-tracklist" aria-labelledby="detail-tracklist-title">
            <div className="detail-section-heading detail-tracklist-heading">
              <Music2 aria-hidden="true" />
              <h2 id="detail-tracklist-title">Setlist</h2>
              <span>{verifiedSetlist.tracks.length} songs</span>
              <a href={verifiedSetlist.sourceUrl} target="_blank" rel="noreferrer">Source <ExternalLink size={13} aria-hidden="true" /></a>
            </div>
            <p className="detail-tracklist-caption">{verifiedSetlist.isPartial
              ? 'The online report marks this setlist as incomplete; only the songs listed there are shown.'
              : 'Set order is listed online; song-by-song performance time codes were not provided.'}</p>
            <ol className="detail-tracklist-songs">
              {verifiedSetlist.tracks.map((track, index) => <li key={`${track.title}-${index}`}>
                <span className="detail-tracklist-number">{String(index + 1).padStart(2, '0')}</span>
                <div className="detail-tracklist-song">
                  {track.segment ? <span className="detail-tracklist-segment">{track.segment}</span> : null}
                  <strong>{track.title}</strong>
                  {track.note ? <small>{track.note}</small> : null}
                </div>
                {track.timecode ? <time className="detail-tracklist-time">{track.timecode}</time> : null}
                <a className="detail-tracklist-spotify" href={spotifySearchUrl(track)} target="_blank" rel="noreferrer">Spotify <ExternalLink size={12} aria-hidden="true" /></a>
              </li>)}
            </ol>
          </section> : null}

          {personalReview?.notes ? <section className="detail-notes" aria-labelledby="memory-title">
            <div className="detail-section-heading"><Star aria-hidden="true" /><h2 id="memory-title">Your memory</h2><button type="button" onClick={() => onEdit(concert)}><Pencil size={15} />Edit review</button></div>
            <p>{personalReview.notes}</p>
          </section> : null}

          {concert.notes ? <section className="detail-notes detail-event-notes" aria-labelledby="event-notes-title"><div className="detail-section-heading"><Music2 aria-hidden="true" /><h2 id="event-notes-title">Event notes</h2></div><p>{concert.notes}</p></section> : null}

          {milestones.length ? <section className="detail-milestones" aria-label="Archive milestones">{milestones.map((milestone) => <p key={milestone.label}><Star size={15} aria-hidden="true" />{milestone.label}</p>)}</section> : null}

          {concert.setlist_url ? <a className="detail-setlist" href={concert.setlist_url} target="_blank" rel="noreferrer"><Music2 aria-hidden="true" /><span><strong>View setlist</strong><small>Open the saved concert setlist.</small></span></a> : null}
          {concert.spotify_url ? <a className="detail-setlist" href={concert.spotify_url} target="_blank" rel="noreferrer"><Music2 aria-hidden="true" /><span><strong>Open playlist</strong><small>Play the saved Spotify setlist playlist.</small></span></a> : null}
          {concert.status === 'Want to Go' ? <button className="detail-setlist" type="button" onClick={() => downloadConcertCalendar(concert)}><Plus aria-hidden="true" /><span><strong>Add to calendar</strong><small>Download this concert as an all-day calendar event.</small></span></button> : null}
        </div>
      </div>
    </>
  )

  if (!cinematic) {
    return <article className="detail-page" aria-labelledby="detail-title">{content}</article>
  }

  return (
    <article className="detail-stage-layout" aria-labelledby="detail-title">
      <div className="detail-utility">
        {closeButton}
        <details ref={options} className="detail-options"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return
            event.preventDefault()
            event.currentTarget.open = false
            event.currentTarget.querySelector('summary')?.focus()
          }}>
          <summary className="detail-round-button" aria-label="Concert options"><Ellipsis size={20} aria-hidden="true" /></summary>
          <div className="detail-options-list">
            <button type="button" onClick={() => runOption(() => onArtwork(concert))}><Image size={16} aria-hidden="true" />Choose artwork</button>
            <button type="button" onClick={() => runOption(() => onEdit(concert))}><Pencil size={16} aria-hidden="true" />Edit concert</button>
            {onToggleArchiveVisibility ? <button type="button" onClick={() => runOption(onToggleArchiveVisibility)}><ArchiveIcon size={16} aria-hidden="true" />{archiveActionLabel}</button> : null}
            {canArchive ? <button type="button" onClick={() => runOption(() => onDelete(concert))}><Trash2 size={16} aria-hidden="true" />Delete concert</button> : null}
          </div>
        </details>
      </div>
      <div className="detail-stage-scroll">
        <div className="detail-page">{content}</div>
      </div>
    </article>
  )
}
