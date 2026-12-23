import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiRequest } from '../../lib/api'
import { friendsKey } from '../friends/queryKey'

interface Sharing { show_concerts: boolean; show_reviews: boolean }

/** Friends can see attended shows and reviews unless these are switched off. */
export function ShowSharing({ scope }: { scope: string }) {
  const client = useQueryClient()
  const key = [...friendsKey(scope), 'sharing']
  const sharing = useQuery({
    queryKey: key,
    queryFn: () => apiRequest<Sharing>('/v1/encore/social/sharing', {}, undefined, scope),
  })
  const save = useMutation({
    mutationFn: (change: Partial<Sharing>) => apiRequest<Sharing>(
      '/v1/encore/social/sharing', { method: 'PUT', body: JSON.stringify(change) }, undefined, scope),
    onSuccess: (data) => client.setQueryData(key, data),
  })
  if (!sharing.data) return sharing.error ? <p role="alert">{sharing.error.message}</p> : null
  return (
    <div className="encore-rating-guide">
      <label>
        <input type="checkbox" checked={sharing.data.show_concerts} disabled={save.isPending}
          aria-describedby="show-sharing-description" onChange={(event) => save.mutate({ show_concerts: event.target.checked })} />
        <strong>Show my concerts to friends</strong>
      </label>
      <p id="show-sharing-description">Artist, venue and date only.</p>
      <label>
        <input type="checkbox" checked={sharing.data.show_reviews} disabled={save.isPending}
          aria-describedby="review-sharing-description" onChange={(event) => save.mutate({ show_reviews: event.target.checked })} />
        <strong>Show my reviews to friends</strong>
      </label>
      <p id="review-sharing-description">Every rating and written review, on your profile and in Activity.</p>
      {save.error ? <p role="alert">{save.error.message}</p> : null}
    </div>
  )
}
