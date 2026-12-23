import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { MessageCircle } from 'lucide-react'
import { useConcertRating } from '../../hooks/useConcertRating'
import { apiRequest } from '../../lib/api'
import { Points } from '../encore/Aura'
import { PosterLink, StageArtwork, StagePageHero } from '../encore/StageArtwork'
import { friendsKey } from '../friends/queryKey'
import { stageDate } from '../stage/stageDate'
import { usePeople } from './data'
import '../encore/ProfileJournal.css'
import './FriendProfile.css'

interface Show { id: string; artist: string; date: string; venue: string; image: string | null; favorite: boolean; yours: string | null }
interface Review { id: string; artist: string; venue: string; date: string; score: number | null; text: string | null; image: string | null }
interface Friend {
  handle: string
  display_name: string
  metro: string | null
  aura: number
  shows: Show[] | null
  reviews: Review[]
}

const venueName = (venue: string) => venue.split(' (')[0].trim()
const month = new Intl.DateTimeFormat('en-CA', { month: 'short' })
const yourShow = (id: string | null) => id ? `/?concert=${encodeURIComponent(id)}` : undefined

/** A friend's profile, laid out like your own. Anyone who is not a friend gets `fallback`. */
export function FriendProfile({ scope, handle, fallback }: { scope: string; handle: string; fallback: ReactNode }) {
  const rating = useConcertRating()
  const people = usePeople(scope)
  const [allShows, setAllShows] = useState(false)
  const [allReviews, setAllReviews] = useState(false)
  const [error, setError] = useState('')
  const profile = useQuery({
    queryKey: [...friendsKey(scope), 'profile', handle],
    queryFn: () => apiRequest<Friend>(`/v1/encore/social/friends/${encodeURIComponent(handle)}`, {}, undefined, scope),
    retry: false,
  })
  if (profile.isPending) return <main className="encore-preview"><p role="status">Loading profile…</p></main>
  if (!profile.data) return fallback

  const { display_name: name, metro, aura, shows, reviews } = profile.data
  const favorites = shows?.filter((show) => show.favorite) ?? []
  const together = shows?.filter((show) => show.yours).length ?? 0
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join('')
  const art = [...favorites, ...(shows ?? []), ...reviews].find((row) => row.image)?.image
  const message = async () => {
    setError('')
    try {
      const chat = await apiRequest<{ id: string }>(`/v1/encore/groups/chats/direct/${handle}`, { method: 'POST' }, undefined, scope)
      window.location.assign(`/?view=messages&chat=${chat.id}`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not open the chat.')
    }
  }

  return <main className="encore-preview encore-profile encore-profile-journal friend-profile">
    <StagePageHero label="Profile" title={name} image={art}
      portrait={<span className="profile-portrait" aria-hidden="true">{initials}</span>}
      controls={<dl className="profile-totals">
        {shows ? <>
          <div><dt>Shows attended</dt><dd>{shows.length}</dd></div>
          <div><dt>With you</dt><dd>{together}</dd></div>
        </> : null}
        <div><dt>Reviews</dt><dd>{reviews.length}</dd></div>
      </dl>}>
      <p>{[`@${profile.data.handle}`, metro].filter(Boolean).join(' · ')}</p>
      {people.data?.chat ? <button type="button" className="profile-edit-link friend-message" onClick={() => void message()}>
        <MessageCircle size={17} aria-hidden="true" />Message
      </button> : null}
    </StagePageHero>
    {error ? <p role="alert">{error}</p> : null}
    <p className="friend-aura"><Points total={aura} size={30} /></p>

    {favorites.length ? <section className="profile-journal-section profile-favorite-shows" aria-labelledby="friend-favorites">
      <header><h2 id="friend-favorites">Favorite shows</h2></header>
      <div className="encore-poster-grid profile-show-posters">
        {favorites.map((show) => <PosterLink key={show.id} href={yourShow(show.yours)} title={show.artist}
          subtitle={venueName(show.venue)} image={show.image} />)}
      </div>
    </section> : null}

    <div className="profile-journal-columns">
      <section className="profile-journal-section" aria-labelledby="friend-reviews">
        <header><h2 id="friend-reviews">Recent reviews</h2></header>
        {reviews.length ? <ul className="profile-journal-list">
          {(allReviews ? reviews : reviews.slice(0, 4)).map((review) => <li key={review.id}>
            <div className="friend-row profile-review-row">
              <StageArtwork image={review.image} />
              <span className="profile-journal-copy">
                <strong>{review.artist}</strong>
                <small><time dateTime={review.date}>{stageDate(review.date)}</time> · {venueName(review.venue)}</small>
                {review.text ? <span className="profile-review-excerpt">{review.text}</span> : null}
              </span>
              {review.score != null ? <span className="profile-review-score">
                <span aria-hidden="true">{rating.compact(review.score)}</span>
                <span className="sr-only">{rating.accessible(review.score)}</span>
              </span> : null}
            </div>
          </li>)}
        </ul> : <p className="profile-empty">No reviews shared yet.</p>}
        {reviews.length > 4 ? <button type="button" className="profile-text-action" aria-expanded={allReviews}
          onClick={() => setAllReviews((value) => !value)}>{allReviews ? 'Show fewer' : `See all ${reviews.length} reviews`}</button> : null}
      </section>

      <section className="profile-journal-section" aria-labelledby="friend-diary">
        <header><h2 id="friend-diary">Show diary</h2></header>
        {!shows ? <p className="profile-empty">{name} keeps their shows private.</p>
          : !shows.length ? <p className="profile-empty">No shows yet.</p>
            : <ul className="profile-journal-list">
              {(allShows ? shows : shows.slice(0, 6)).map((show) => {
                const Row = show.yours ? 'a' : 'div'
                return <li key={show.id}>
                  <Row href={yourShow(show.yours)} className="friend-row profile-diary-row">
                    <time className="profile-diary-date" dateTime={show.date} aria-label={stageDate(show.date)}>
                      <span>{month.format(new Date(`${show.date}T12:00:00`))}</span>
                      <strong>{Number(show.date.slice(-2))}</strong>
                    </time>
                    <span className="profile-journal-copy">
                      <strong>{show.artist}</strong>
                      <small>{venueName(show.venue)} · {show.date.slice(0, 4)}</small>
                    </span>
                    {show.yours ? <b className="friend-you">You too</b> : null}
                  </Row>
                </li>
              })}
            </ul>}
        {shows && shows.length > 6 ? <button type="button" className="profile-text-action" aria-expanded={allShows}
          onClick={() => setAllShows((value) => !value)}>{allShows ? 'Show fewer' : `See all ${shows.length} shows`}</button> : null}
      </section>
    </div>
  </main>
}
