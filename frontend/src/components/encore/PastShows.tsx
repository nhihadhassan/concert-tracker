import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { apiRequest, searchArtwork } from '../../lib/api'
import { StageArtwork } from './StageArtwork'

type PastShow = {
  id: string
  artists: string[]
  headliner_known: boolean
  venue: string
  date: string
  concert_id: string | null
  attended: boolean
}
type PastShows = { configured: boolean; entries: PastShow[] }

const night = new Intl.DateTimeFormat('en-CA', { weekday: 'short', month: 'short', day: 'numeric' })

function PastShowRow({ show, scope }: { show: PastShow; scope: string }) {
  const cache = useQueryClient()
  const [artist, setArtist] = useState(show.artists[0])
  const [state, setState] = useState<'idle' | 'saving' | 'failed'>('idle')
  // Cover art is decoration: match the artist exactly or show none.
  const art = useQuery({
    queryKey: ['past-show-art', artist],
    queryFn: () => searchArtwork(artist),
    staleTime: Infinity,
    retry: false,
  })
  const image = art.data?.results.find((option) => option.artist.toLocaleLowerCase() === artist.toLocaleLowerCase())?.url ?? null
  const others = show.artists.filter((name) => name !== artist)
  const attend = async () => {
    setState('saving')
    try {
      await apiRequest('/v1/encore/past-shows/attended', {
        method: 'POST',
        body: JSON.stringify({ artist, venue: show.venue, date: show.date, image }),
      }, undefined, scope)
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['encore-past-shows', scope] }),
        cache.invalidateQueries({ queryKey: ['concert-library', scope] }),
      ])
      setState('idle')
    } catch {
      setState('failed')
    }
  }
  return (
    <li className="past-show">
      <StageArtwork image={image} />
      <div className="past-show-copy">
        <strong>{artist}</strong>
        <small>{show.venue} · {night.format(new Date(`${show.date}T12:00:00`))}</small>
        {!show.headliner_known && !show.attended ? (
          // Nothing says who headlined, so ask which name to save.
          <div className="past-show-acts" role="group" aria-label={`Who you saw at ${show.venue}`}>
            {show.artists.map((name) => (
              <button type="button" key={name} aria-pressed={name === artist} onClick={() => setArtist(name)}>{name}</button>
            ))}
          </div>
        ) : others.length > 0 && (
          <small>with {others.slice(0, 2).join(', ')}{others.length > 2 ? ` and ${others.length - 2} more` : ''}</small>
        )}
        {state === 'failed' && <small role="alert">Couldn’t save. Try again.</small>}
      </div>
      {show.attended && show.concert_id ? (
        <a className="past-show-done" href={`/?concert=${encodeURIComponent(show.concert_id)}`} aria-label={`Attended: ${artist}`}>
          <Check size={16} aria-hidden="true" /> Attended
        </a>
      ) : (
        <button type="button" className="past-show-attend" disabled={state === 'saving'}
          aria-label={`I was there: ${artist}, ${night.format(new Date(`${show.date}T12:00:00`))}`}
          onClick={() => void attend()}>
          {state === 'saving' ? 'Saving…' : 'I was there'}
        </button>
      )}
    </li>
  )
}

export function PastShows({ scope }: { scope: string }) {
  const past = useQuery({
    queryKey: ['encore-past-shows', scope],
    queryFn: () => apiRequest<PastShows>('/v1/encore/past-shows', {}, undefined, scope),
    staleTime: 10 * 60_000,
  })
  if (past.isLoading) return <p>Loading recent shows…</p>
  if (past.error) return <p role="alert">Past shows are unavailable right now.</p>
  if (!past.data?.configured) return <p>Past shows are not set up.</p>
  if (!past.data.entries.length) return <p>No big-venue shows listed in the past 30 days.</p>
  return (
    <>
      <p className="discover-source">Toronto arenas, stadiums and the amphitheatre · from setlist.fm</p>
      <ul className="past-shows">
        {past.data.entries.map((show) => <PastShowRow key={show.id} show={show} scope={scope} />)}
      </ul>
    </>
  )
}
