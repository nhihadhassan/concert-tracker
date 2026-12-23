import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiRequest } from '../../lib/api'
import { friendsKey } from '../friends/queryKey'

/** Friends can see attended shows unless this is switched off. */
export function ShowSharing({ scope }: { scope: string }) {
  const client = useQueryClient()
  const key = [...friendsKey(scope), 'sharing']
  const sharing = useQuery({
    queryKey: key,
    queryFn: () => apiRequest<{ show_concerts: boolean }>('/v1/encore/social/sharing', {}, undefined, scope),
  })
  const save = useMutation({
    mutationFn: (show_concerts: boolean) => apiRequest<{ show_concerts: boolean }>(
      '/v1/encore/social/sharing', { method: 'PUT', body: JSON.stringify({ show_concerts }) }, undefined, scope),
    onSuccess: (data) => client.setQueryData(key, data),
  })
  if (!sharing.data) return sharing.error ? <p role="alert">{sharing.error.message}</p> : null
  return (
    <div className="encore-rating-guide">
      <label>
        <input type="checkbox" checked={sharing.data.show_concerts} disabled={save.isPending}
          aria-describedby="show-sharing-description" onChange={(event) => save.mutate(event.target.checked)} />
        <strong>Show my concerts to friends</strong>
      </label>
      <p id="show-sharing-description">Artist, venue and date only. Never price, seat or notes.</p>
      {save.error ? <p role="alert">{save.error.message}</p> : null}
    </div>
  )
}
