import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { encoreKey, previewRequest } from '../encore/api'

interface Follower {
  handle: string
  display_name: string
  approved: boolean
}

export function Followers({ scope }: { scope: string }) {
  const client = useQueryClient()
  const list = useQuery({
    queryKey: [...encoreKey(scope), 'followers'],
    queryFn: () => previewRequest<Follower[]>(scope, '/followers'),
  })
  const answer = useMutation({
    mutationFn: ({ handle, approved }: { handle: string; approved: boolean }) =>
      previewRequest(scope, `/followers/${encodeURIComponent(handle)}?approved=${approved}`, { method: 'PUT' }),
    onSettled: () => client.invalidateQueries({ queryKey: [...encoreKey(scope), 'followers'] }),
  })
  const error = list.error || answer.error
  return <section className="friends-panel" aria-labelledby="followers-title">
    <h2 id="followers-title">Followers</h2>
    <p>Only people you approve can see posts you share with Followers.</p>
    {error ? <p role="alert">{error.message}</p> : null}
    {list.data?.length ? <ul className="friends-connections">
      {list.data.map(({ handle, display_name: name, approved }) => <li key={handle}>
        <span>{name} <small>@{handle}{approved ? '' : ' · Wants to follow you'}</small></span>
        <div className="friends-actions">
          {approved ? null : <button className="button button-primary" type="button" disabled={answer.isPending}
            onClick={() => answer.mutate({ handle, approved: true })} aria-label={`Approve ${name}`}>Approve</button>}
          <button className="button button-secondary" type="button" disabled={answer.isPending}
            onClick={() => answer.mutate({ handle, approved: false })} aria-label={`${approved ? 'Remove' : 'Decline'} ${name}`}>{approved ? 'Remove' : 'Decline'}</button>
        </div>
      </li>)}
    </ul> : list.data ? <p>No followers yet.</p> : null}
  </section>
}
