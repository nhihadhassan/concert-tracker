import { Heart } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Album } from '../../types'
import { encoreKey, jsonWrite, previewRequest, useFavorites, useListens, type FavoriteKind } from './api'
import { Dropdown } from '../Dropdown'
import { DatePicker } from '../DatePicker'

function clientDate() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'America/Toronto',
  }).formatToParts(new Date())
  const get = (field: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === field)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function FavoriteButton({
  scope,
  kind,
  id,
  label,
  showIcon = false,
}: {
  scope: string
  kind: FavoriteKind
  id: string
  label: string
  showIcon?: boolean
}) {
  const client = useQueryClient()
  const favorites = useFavorites(scope)
  const active = favorites.data?.[kind].some((record) => record.id === id) ?? false
  const save = useMutation({
    mutationFn: () =>
      previewRequest(scope, `/favorites/${kind}/${id}?enabled=${!active}`, { method: 'PUT' }),
    onSuccess: () => client.invalidateQueries({ queryKey: [...encoreKey(scope), 'favorites'] }),
  })
  return (
    <>
      <button
        className="button button-secondary"
        type="button"
        disabled={save.isPending || !favorites.data}
        aria-pressed={active}
        aria-label={`${active ? 'Remove favorite' : 'Favorite'} ${label}`}
        onClick={() => save.mutate()}
      >
        {showIcon ? <Heart size={16} fill={active ? 'currentColor' : 'none'} aria-hidden="true" /> : null}
        {active ? 'Favorited' : 'Favorite'}
      </button>
      {save.error || favorites.error ? (
        <span role="alert">{(save.error || favorites.error)?.message}</span>
      ) : null}
    </>
  )
}

interface SharedAlbum {
  id: string
  audience: 'friends' | 'followers'
  score: number | null
  review_text: string | null
}

export function AlbumTools({ scope, album, memberId }: { scope: string; album: Album; memberId: string }) {
  const client = useQueryClient()
  const listens = useListens(scope)
  const [date, setDate] = useState(clientDate)
  const [audience, setAudience] = useState<SharedAlbum['audience']>('friends')
  const [rating, setRating] = useState(false)
  const [reviewText, setReviewText] = useState(false)
  const [editing, setEditing] = useState(false)
  const review = album.reviews.find(
    (row) => row.reviewer_user_id === memberId && row.status === 'published',
  )
  const dates = listens.data?.filter((entry) => entry.album_id === album.id) ?? []
  const path = `/albums/${album.id}/activity`
  const post = useQuery({
    queryKey: [...encoreKey(scope), 'album-activity', album.id],
    queryFn: () => previewRequest<SharedAlbum | null>(scope, path),
  })
  const updateListen = useMutation({
    mutationFn: ({ listenedOn, enabled }: { listenedOn: string; enabled: boolean }) =>
      previewRequest(scope, `/listens/${album.id}/${listenedOn}?enabled=${enabled}`, { method: 'PUT' }),
    onSuccess: () => client.invalidateQueries({ queryKey: [...encoreKey(scope), 'listens'] }),
  })
  const publication = useMutation({
    mutationFn: (withdraw: boolean) =>
      withdraw && post.data
        ? previewRequest(scope, `/activity/${post.data.id}`, { method: 'DELETE' })
        : previewRequest(
            scope,
            path,
            jsonWrite('PUT', { audience, share_rating: rating, share_review: reviewText }),
          ),
    onSuccess: async () => {
      setEditing(false)
      await client.invalidateQueries({ queryKey: encoreKey(scope) })
    },
  })
  const toggleEdit = () => {
    setAudience(post.data?.audience ?? 'friends')
    setRating(post.data ? post.data.score !== null : review?.overall_score != null)
    setReviewText(Boolean(post.data?.review_text))
    setEditing(!editing)
  }
  const log = (event: FormEvent) => {
    event.preventDefault()
    if (date > clientDate()) return
    updateListen.mutate({ listenedOn: date, enabled: true })
  }
  return (
    <section className="encore-journal-tools" aria-label="Album actions">
      <div className="encore-actions">
        <FavoriteButton scope={scope} kind="album" id={album.id} label={album.title} />
        <a href={`/?view=groups&forAlbum=${album.id}`}>Start an album room</a>
        <a href={`/?view=discover&artist=${encodeURIComponent(album.artist)}`}>
          Find shows by {album.artist}
        </a>
      </div>
      <form className="encore-actions" onSubmit={log}>
        <label>
          Listen date
          <DatePicker name="listen_date" label="Listen date" required max={clientDate()} defaultValue={date} onDateChange={setDate} />
        </label>
        <button className="button button-secondary" disabled={updateListen.isPending}>
          Log listen
        </button>
      </form>
      {dates.length ? (
        <ul className="encore-list">
          {dates.map((entry) => (
            <li key={entry.listened_on}>
              <time dateTime={entry.listened_on}>{entry.listened_on}</time>
              <button
                type="button"
                className="button button-secondary"
                disabled={updateListen.isPending}
                aria-label={`Remove listen on ${entry.listened_on}`}
                onClick={() => updateListen.mutate({ listenedOn: entry.listened_on, enabled: false })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {post.data ? (
        <div className="encore-actions">
          <a href={`/?view=activity&post=${post.data.id}`}>Shared with {post.data.audience}</a>
          <button
            type="button"
            className="button button-secondary"
            disabled={publication.isPending}
            onClick={() => publication.mutate(true)}
          >
            Withdraw
          </button>
        </div>
      ) : null}
      {review ? (
        <button type="button" className="button button-secondary" onClick={toggleEdit}>
          {editing ? 'Cancel' : post.data ? 'Update shared review' : 'Share in Activity'}
        </button>
      ) : null}
      {editing && review ? (
        <form
          className="encore-sharing-form"
          onSubmit={(event) => {
            event.preventDefault()
            publication.mutate(false)
          }}
        >
          <label>
            Audience
            <Dropdown label="Audience" value={audience} onChange={(value) => setAudience(value as SharedAlbum['audience'])} options={[{ value: 'friends', label: 'Friends' }, { value: 'followers', label: 'Followers' }]} />
          </label>
          {review.overall_score !== null ? (
            <label>
              <input
                type="checkbox"
                checked={rating}
                onChange={(event) => setRating(event.target.checked)}
              />{' '}
              Share {review.overall_score}/10
            </label>
          ) : null}
          {review.review_markdown && review.review_markdown.length <= 1000 ? (
            <label>
              <input
                type="checkbox"
                checked={reviewText}
                onChange={(event) => setReviewText(event.target.checked)}
              />{' '}
              Share review text
            </label>
          ) : null}
          {reviewText && review.review_markdown ? (
            <p className="encore-review-copy">{review.review_markdown}</p>
          ) : null}
          <button
            className="button button-primary"
            disabled={
              publication.isPending ||
              (!(rating && review.overall_score != null) && !(reviewText && review.review_markdown))
            }
          >
            Share review
          </button>
        </form>
      ) : null}
      {[post.error, publication.error, listens.error, updateListen.error].map((error, index) =>
        error ? (
          <p key={index} role="alert">
            {error.message}
          </p>
        ) : null,
      )}
    </section>
  )
}
