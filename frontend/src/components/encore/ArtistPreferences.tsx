import { useQuery } from '@tanstack/react-query'
import { Star, X } from 'lucide-react'
import { encoreKey, previewRequest } from './api'
import type { ConcertEntry } from './discovery'
import { useArtistMutation, type ArtistActions, type ArtistPreference } from './useArtistPreferences'

export function ArtistFeedback({ entry, actions, icons = false }: { entry: ConcertEntry; actions: ArtistActions; icons?: boolean }) {
  if (!entry.artist_key) return null
  return (
    <div className={icons ? 'encore-artist-feedback encore-artist-icons' : 'encore-artist-feedback'} role="group" aria-label={`Recommendations for ${entry.artist}`}>
      <button type="button" aria-label={`Interested in ${entry.artist}`} title={icons ? 'Interested' : undefined}
        aria-pressed={entry.artist_state === 'interested'} disabled={actions.pending}
        onClick={() => actions.update(entry, 'interested')}>{icons ? <Star size={17} aria-hidden="true" /> : 'Interested'}</button>
      <button type="button" aria-label={`Not interested in ${entry.artist}`} title={icons ? 'Not interested' : undefined}
        aria-pressed={entry.artist_state === 'ignored'} disabled={actions.pending}
        onClick={() => actions.update(entry, 'ignored')}>{icons ? <X size={17} aria-hidden="true" /> : 'Not interested'}</button>
    </div>
  )
}

export function ArtistFeedbackStatus({ actions }: { actions: ArtistActions }) {
  const { lastChange, error } = actions
  const message = lastChange?.state === 'ignored'
    ? `Hidden ${lastChange.artist} from recommendations.`
    : lastChange?.state === 'interested'
      ? `Following shows by ${lastChange.artist}.`
      : 'Artist preference cleared.'
  return (
    <>
      {error ? <p role="alert">{error.message}</p> : null}
      {lastChange ? (
        <div className="encore-actions">
          <span role="status">{message}</span>
          <button type="button" className="button button-secondary" disabled={actions.pending} onClick={actions.undo}>Undo</button>
        </div>
      ) : null}
    </>
  )
}

export function ArtistPreferenceSettings({ scope }: { scope: string }) {
  const list = useQuery({
    queryKey: [...encoreKey(scope), 'artist-preferences'],
    queryFn: () => previewRequest<ArtistPreference[]>(scope, '/artist-preferences'),
  })
  const mutation = useArtistMutation(scope)
  return (
    <section aria-labelledby="encore-artist-preferences">
      <h3 id="encore-artist-preferences">Artist recommendations</h3>
      {list.isPending ? <p role="status">Loading artist preferences…</p> : null}
      {list.error || mutation.error ? <p role="alert">{(list.error || mutation.error)?.message}</p> : null}
      {list.data?.length === 0 ? <p>Mark artists as Interested or Not interested while browsing upcoming shows.</p> : null}
      {list.data?.length ? (
        <ul className="encore-list">
          {list.data.map((entry) => (
            <li key={entry.artist_key}>
              <strong>{entry.artist}</strong>
              <span>{entry.state === 'interested' ? 'Interested' : 'Hidden from recommendations'}</span>
              <button type="button" className="button button-secondary" aria-label={`Clear preference for ${entry.artist}`}
                disabled={mutation.isPending} onClick={() => mutation.mutate({ ...entry, state: 'clear' })}>Clear</button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
