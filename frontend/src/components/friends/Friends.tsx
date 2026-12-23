import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy } from 'lucide-react'
import { apiRequest } from '../../lib/api'
import { formatConcertRating100 } from '../../lib/concertRating'
import './friends.css'

const base = '/v1/friends'
import { StagePageHero } from '../encore/StageArtwork'
import { encoreKey } from '../encore/api'
import { friendsKey } from './queryKey'
import { Followers } from './Followers'
import { InviteLinks } from './InviteLinks'
import { FriendsHome } from '../social/FriendsHome'

export interface FriendPost {
  id: string
  event_id: string
  kind: 'going' | 'review'
  published_at: string
  score: number | null
  review_text: string | null
  handle: string
  display_name: string
  artist: string
  venue: string
  local_date: string
  is_mine: boolean
}

interface Connection {
  handle: string
  display_name: string
  relationship: 'accepted' | 'requested' | 'received' | 'blocked'
  muted: boolean
}

interface Feed {
  upcoming: FriendPost[]
  reviews: FriendPost[]
  next_review: string | null
}

const formatDate = (date: string) => new Intl.DateTimeFormat('en-CA', {
  dateStyle: 'medium',
  timeZone: 'UTC',
}).format(new Date(`${date}T12:00:00Z`))

function ActivityList({
  posts, linkShows = true, onReport,
}: { posts: FriendPost[]; linkShows?: boolean; onReport: (post: FriendPost) => void }) {
  return <ul className="friends-list">
    {posts.map((post) => <li key={post.id}>
      <div>
        <small>{post.display_name}{post.kind === 'going' ? ' is going' : ' reviewed'}</small>
        <h3>{linkShows ? <a href={`/?show=${post.event_id}`}>{post.artist}</a> : post.artist}</h3>
        <p><time dateTime={post.local_date}>{formatDate(post.local_date)}</time> · {post.venue}</p>
        {post.review_text ? <p className="friend-review">{post.review_text}</p> : null}
        {!post.is_mine ? <button className="friend-report" type="button" onClick={() => onReport(post)}>Report</button> : null}
      </div>
      {post.score !== null ? <strong className="friend-score" aria-label={`${formatConcertRating100(post.score)} out of 100`}>{formatConcertRating100(post.score)}</strong> : null}
    </li>)}
  </ul>
}

const connectionActions = {
  accepted: ['remove', 'block'],
  requested: ['remove'],
  received: ['accept', 'remove', 'block'],
  blocked: ['unblock'],
} as const

// Requests waiting for an answer come first.
const connectionOrder = ['received', 'accepted', 'requested', 'blocked']

const actionLabel = {
  accept: 'Accept', remove: 'Remove', block: 'Block', unblock: 'Unblock', mute: 'Mute', unmute: 'Unmute',
}

export function Friends({ scope, eventId, stage = false }: { scope: string; eventId?: string; stage?: boolean }) {
  const queryClient = useQueryClient()
  const [handle, setHandle] = useState('')
  const [friendHandle, setFriendHandle] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState(false)
  // Results appear beside whatever was used, since the page is long.
  const [resultPlace, setResultPlace] = useState<'people' | 'activity'>('people')
  const [busy, setBusy] = useState(false)
  const [reporting, setReporting] = useState<FriendPost | null>(null)
  const [reason, setReason] = useState('')
  // Stage shows people first; making an invite has its own screen.
  const inviting = stage && !eventId && new URLSearchParams(window.location.search).has('invite')
  const social = stage && !eventId && !inviting
  const [cursor, setCursor] = useState<string | null>(null)
  const key = friendsKey(scope)
  const profile = useQuery({
    queryKey: [...key, 'profile'], queryFn: () => apiRequest<{ handle: string | null }>(`${base}/profile`),
  })
  const connections = useQuery({
    queryKey: [...key, 'connections'],
    queryFn: () => apiRequest<Connection[]>(`${base}/connections`),
    enabled: Boolean(profile.data?.handle && !eventId && !stage),
  })
  const feed = useQuery({
    queryKey: [...key, 'feed', cursor], enabled: !eventId && !inviting,
    queryFn: () => apiRequest<Feed>(`${base}/feed${cursor ? `?after=${cursor}` : ''}`),
    refetchInterval: 30_000, staleTime: 0,
  })
  const show = useQuery({
    queryKey: [...key, 'show', eventId], enabled: Boolean(eventId),
    queryFn: () => apiRequest<FriendPost[]>(`${base}/shows/${eventId}`),
    refetchInterval: 30_000, staleTime: 0,
  })

  const run = async (task: () => Promise<void>, message = '', place: 'people' | 'activity' = 'people') => {
    setBusy(true)
    setResultPlace(place)
    setError('')
    setNotice('')
    try {
      await task()
      setNotice(message)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: encoreKey(scope) }),
      ])
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save this change.')
    } finally {
      setBusy(false)
    }
  }
  const request = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      await apiRequest(`${base}/connections/${encodeURIComponent(friendHandle.trim().replace(/^@/, '').toLowerCase())}/request`, { method: 'POST' })
      setFriendHandle('')
    }, 'Friend request sent.')
  }
  const createHandle = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      await apiRequest(`${base}/profile`, { method: 'PUT', body: JSON.stringify({ handle: handle.toLowerCase().trim() }) })
    }, 'Handle set.')
  }
  const sendReport = (event: FormEvent) => {
    event.preventDefault()
    if (!reporting) return
    void run(async () => {
      await apiRequest(`${base}/posts/${reporting.id}/report`, {
        method: 'POST', body: JSON.stringify({ reason }),
      })
      setReporting(null)
      setReason('')
    }, 'Report sent.', 'activity')
  }
  const beginReport = (post: FriendPost) => {
    setReporting(post)
    setReason('')
  }
  const save = () => void run(async () => {
    const result = await apiRequest<{ concert_id: string }>(`${base}/shows/${eventId}/save`, { method: 'POST' })
    window.location.assign(`/?concert=${result.concert_id}`)
  })

  const title = eventId ? show.data?.[0]?.artist ?? 'Shared show' : 'Friends'
  const result = <>
    {error ? <p role="alert">{error}</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
  </>
  const people = [...connections.data ?? []].sort((a, b) => connectionOrder.indexOf(a.relationship) - connectionOrder.indexOf(b.relationship))
  const reportForm = reporting ? <form className="friends-panel friends-report" onSubmit={sendReport}>
    <label>Why are you reporting this post?<textarea required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} autoFocus /></label>
    <div className="friends-actions">
      <button className="button button-primary" type="submit" disabled={busy}>Send report</button>
      <button className="button button-secondary" type="button" onClick={() => setReporting(null)}>Cancel</button>
    </div>
  </form> : null
  const activity = <>
    {resultPlace === 'activity' ? result : null}
    {reportForm}
    {feed.isFetching && !feed.data ? <p role="status">Loading activity…</p> : null}
    {feed.error ? <p role="alert">{feed.error.message}</p> : null}
    {feed.data && !feed.error ? <div className="friends-feed">
      <section aria-labelledby="friend-upcoming">
        <h2 id="friend-upcoming">Upcoming</h2>
        {feed.data.upcoming.length ? <ActivityList posts={feed.data.upcoming} onReport={beginReport} /> : <p>No shared plans yet.</p>}
      </section>
      <section aria-labelledby="friend-reviews">
        <h2 id="friend-reviews">Recent reviews</h2>
        {feed.data.reviews.length ? <ActivityList posts={feed.data.reviews} onReport={beginReport} /> : <p>No shared reviews yet.</p>}
        {cursor ? <button className="button button-secondary" type="button" onClick={() => setCursor(null)}>Most recent reviews</button> : null}
        {feed.data.next_review ? <button className="button button-secondary" type="button" onClick={() => setCursor(feed.data?.next_review ?? null)}>Older reviews</button> : null}
      </section>
    </div> : null}
  </>
  if (social) return <main className="friends-page encore-preview stage-surface friends-social">
    <FriendsHome scope={scope}>
      <div className="friends-people"><Followers scope={scope} /></div>
      {activity}
    </FriendsHome>
  </main>
  return <main className={`friends-page${stage ? ' encore-preview stage-surface' : ''}`}>
    {inviting ? <><a className="button button-quiet" href="/?view=friends">Back to Friends</a><InviteLinks scope={scope} handle={profile.data?.handle} /></> : stage ? <StagePageHero label="Friends" title={title}>
      <a href="/?view=friends">Back to Friends</a>
    </StagePageHero> : <>
      {eventId ? <a href="/?view=friends">Back to Friends</a> : null}
      <h1 data-view-heading tabIndex={-1}>{title}</h1>
    </>}
    {eventId ? <>{result}{reportForm}</> : null}
    {eventId ? <section aria-label="Shared activity">
      {show.isFetching && !show.data ? <p role="status">Loading shared show…</p> : null}
      {show.error ? <p role="alert">{show.error.message}</p> : null}
      {show.data && !show.error ? <>
        <button className="button button-primary" type="button" onClick={save} disabled={busy}>Save show privately</button>
        <ActivityList posts={show.data} linkShows={false} onReport={beginReport} />
      </> : null}
    </section> : <>
      <div className="friends-people">
      <section className="friends-panel" aria-labelledby="friend-connections-title">
        <h2 id="friend-connections-title">Connections</h2>
        {profile.error ? <p role="alert">{profile.error.message}</p> : null}
        {connections.error ? <p role="alert">{connections.error.message}</p> : null}
        {profile.data && !profile.data.handle ? <form onSubmit={createHandle}>
          <label>Your handle<input required pattern="[a-zA-Z0-9_]{3,24}" value={handle} onChange={(event) => setHandle(event.target.value)} /></label>
          <button className="button button-primary" type="submit" disabled={busy}>Set handle</button>
        </form> : null}
        {profile.data?.handle ? <>
          <p className="friends-handle">Your handle is <strong>@{profile.data.handle}</strong>
            <button className="button button-quiet" type="button" aria-label={copied ? 'Handle copied' : 'Copy your handle'}
              onClick={() => void navigator.clipboard.writeText(`@${profile.data.handle}`).then(() => setCopied(true), () => setCopied(false))}>
              {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}{copied ? 'Copied' : 'Copy'}</button></p>
          <form className="friends-add" onSubmit={request}>
            <label>Friend's handle<input required autoCapitalize="none" autoComplete="off" spellCheck={false} value={friendHandle} onChange={(event) => setFriendHandle(event.target.value)} /></label>
            <button className="button button-secondary" type="submit" disabled={busy}>Send request</button>
          </form>
          {resultPlace === 'people' ? result : null}
          {people.length ? <ul className="friends-connections">
            {people.map((friend) => <li key={friend.handle}>
              <span>{friend.display_name} <small>@{friend.handle}{friend.relationship === 'requested' ? ' · Pending' : ''}</small></span>
              <div className="friends-actions">
                {[...connectionActions[friend.relationship], ...(friend.relationship === 'accepted' ? [friend.muted ? 'unmute' : 'mute'] as const : [])].map((action) => (
                  <button className={`button ${action === 'accept' ? 'button-primary' : 'button-secondary'}`} type="button" key={action} disabled={busy}
                    onClick={() => void run(async () => {
                      await apiRequest(`${base}/connections/${friend.handle}/${action}`, { method: 'POST' })
                    })}>{actionLabel[action]}<span className="sr-only"> {friend.display_name}</span></button>
                ))}
              </div>
            </li>)}
          </ul> : null}
        </> : resultPlace === 'people' ? result : null}
      </section>
      </div>
      {activity}
    </>}
  </main>
}
