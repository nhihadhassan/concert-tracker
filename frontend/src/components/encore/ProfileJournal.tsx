import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { useConcertRating } from '../../hooks/useConcertRating'
import type { Concert } from '../../types'
import { stageDate } from '../stage/stageDate'
import { PosterLink, StageArtwork } from './StageArtwork'
import type { Favorite } from './api'

const venueName = (venue: string | undefined) => venue?.split(' (')[0].trim()
const concertUrl = (id: string) => `/?concert=${encodeURIComponent(id)}`
const monthDate = new Intl.DateTimeFormat('en-CA', { month: 'short' })

export function ProfileJournal({
  attended, favorites, catalog, memberId, loadingFavorites, favoritesError,
}: {
  attended: Concert[]
  favorites: Favorite[]
  catalog: ReadonlyMap<string, Concert>
  memberId: string
  loadingFavorites: boolean
  favoritesError?: string
}) {
  const rating = useConcertRating()
  const [showAll, setShowAll] = useState(false)
  const reviews = attended.flatMap((concert) => {
    const review = concert.reviews.find((row) => row.reviewer_user_id === memberId)
    const notes = review?.notes?.trim()
    return notes || concert.personal_rating != null ? [{ concert, notes }] : []
  })
  const bins = Array.from({ length: 10 }, () => 0)
  for (const { personal_rating } of attended) {
    if (personal_rating != null) bins[Math.min(9, Math.max(0, Math.floor(personal_rating)))] += 1
  }
  const peak = Math.max(1, ...bins)
  const ratedShows = bins.reduce((total, count) => total + count, 0)

  return <>
    <nav className="profile-journal-nav" aria-label="Profile sections">
      <a href="#profile-overview">Overview</a>
      <a href="#profile-favorites">Favorites</a>
      <a href="#profile-reviews">Reviews</a>
      <a href="#profile-diary">Diary</a>
      <a href="#profile-ratings">Ratings</a>
    </nav>
    <section className="profile-journal-section profile-favorite-shows" id="profile-favorites" aria-labelledby="profile-favorites-title">
      <header>
        <h2 id="profile-favorites-title">Favorite shows</h2>
        {favorites.length > 4 ? <button className="profile-text-action" type="button" aria-expanded={showAll}
          aria-controls="profile-favorite-posters" onClick={() => setShowAll((value) => !value)}>
          {showAll ? 'Show fewer' : `Show all ${favorites.length}`}
        </button> : null}
      </header>
      {favoritesError ? <p role="alert">{favoritesError}</p> : null}
      {favorites.length ? <div id="profile-favorite-posters" className="encore-poster-grid profile-show-posters">
        {(showAll ? favorites : favorites.slice(0, 4)).map((favorite) => {
          const concert = catalog.get(favorite.id)
          return <PosterLink key={favorite.id} href={concertUrl(favorite.id)}
            title={concert?.artist ?? favorite.artist ?? 'Concert'} subtitle={venueName(concert?.venue ?? favorite.venue)}
            image={concert?.image} score={concert?.personal_rating == null ? undefined : rating.compact(concert.personal_rating)} />
        })}
      </div> : loadingFavorites ? <p role="status">Loading favorites…</p> : !favoritesError ? (
        <p className="profile-empty">Favorite a show from its concert details to add it here. <a href="/">Browse concerts</a></p>
      ) : null}
    </section>

    <div className="profile-journal-columns">
      <section className="profile-journal-section" id="profile-reviews" aria-labelledby="profile-reviews-title">
        <header>
          <h2 id="profile-reviews-title">Recent reviews</h2>
          <a href="/?view=activity">Activity <ArrowUpRight size={14} aria-hidden="true" /></a>
        </header>
        {reviews.length ? <ul className="profile-journal-list">
          {reviews.slice(0, 4).map(({ concert, notes }) => <li key={concert.id}>
            <a href={concertUrl(concert.id)} className="profile-review-row">
              <StageArtwork image={concert.image} />
              <span className="profile-journal-copy">
                <strong>{concert.artist}</strong>
                <small><time dateTime={concert.date}>{stageDate(concert.date)}</time>{venueName(concert.venue) ? ` · ${venueName(concert.venue)}` : ''}</small>
                {notes ? <span className="profile-review-excerpt">{notes}</span> : null}
              </span>
              {concert.personal_rating != null ? <span className="profile-review-score">
                <span aria-hidden="true">{rating.compact(concert.personal_rating)}</span>
                <span className="sr-only">{rating.accessible(concert.personal_rating)}</span>
              </span> : null}
            </a>
          </li>)}
        </ul> : <p className="profile-empty">Your concert reviews will appear here.</p>}
      </section>

      <div>
        <section className="profile-journal-section" id="profile-diary" aria-labelledby="profile-diary-title">
          <header>
            <h2 id="profile-diary-title">Show diary</h2>
            <a href="/?view=diary">View diary <ArrowUpRight size={14} aria-hidden="true" /></a>
          </header>
          {attended.length ? <ul className="profile-journal-list">
            {attended.slice(0, 4).map((concert) => <li key={concert.id}>
              <a href={concertUrl(concert.id)} className="profile-diary-row">
                <time className="profile-diary-date" dateTime={concert.date} aria-label={stageDate(concert.date)}>
                  <span>{monthDate.format(new Date(`${concert.date}T12:00:00`))}</span>
                  <strong>{Number(concert.date.slice(-2))}</strong>
                </time>
                <span className="profile-journal-copy">
                  <strong>{concert.artist}</strong>
                  <small>{venueName(concert.venue)}</small>
                </span>
              </a>
            </li>)}
          </ul> : <p className="profile-empty">Your attended shows will appear here.</p>}
        </section>

        <section className="profile-journal-section profile-ratings" id="profile-ratings" aria-labelledby="profile-ratings-title">
          <header>
            <h2 id="profile-ratings-title">Ratings</h2>
            <span>{ratedShows} rated {ratedShows === 1 ? 'show' : 'shows'}</span>
          </header>
          {ratedShows ? <>
            <ul className="profile-rating-chart" aria-label={`Concert rating distribution out of ${rating.scale}`}>
              {bins.map((count, index) => {
                const range = `${rating.format(index)} to ${index === 9 ? '' : 'under '}${rating.format(index + 1)}`
                const label = `${range}: ${count} ${count === 1 ? 'show' : 'shows'}`
                return <li key={index} title={label} style={{ height: `max(2px, ${count / peak * 100}%)` }}>
                  <span className="sr-only">{label}</span>
                </li>
              })}
            </ul>
            <div className="profile-rating-axis" aria-hidden="true"><span>0</span><span>{rating.scale === 5 ? '5 ★' : rating.scale}</span></div>
          </> : <p className="profile-empty">Rate an attended show to see your distribution.</p>}
        </section>
      </div>
    </div>
  </>
}
