import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiRequest } from '../../lib/api'
import type { AttendanceStatus, Concert } from '../../types'
import { formatConcertRating100 } from '../../lib/concertRating'
import type { FriendPost } from './Friends'
import { encoreKey } from '../encore/api'
import { friendsKey } from './queryKey'
import { Dropdown } from '../Dropdown'

type OwnPost = Pick<FriendPost, 'id' | 'event_id' | 'kind' | 'score' | 'review_text'> & { audience?: 'friends' | 'followers' }

interface Props {
  concert: Concert
  scope: string
  memberId: string
  socialEnabled: boolean
  commercialEnabled?: boolean
  onAttendance: (value: AttendanceStatus) => Promise<void>
}

export function ConcertSharing({ concert, scope, memberId, socialEnabled, commercialEnabled = false, onAttendance }: Props) {
  const queryClient = useQueryClient()
  const active = concert.attendees.find((attendee) => attendee.user_id === memberId)
  const review = concert.reviews.find((item) => item.reviewer_user_id === memberId)
  const [attendance, setAttendance] = useState<AttendanceStatus>(active?.attendance_status ?? 'Did Not Attend')
  const [editKind, setEditKind] = useState<'going' | 'review' | null>(null)
  const [audience, setAudience] = useState<'friends' | 'followers'>('friends')
  const [text, setText] = useState('')
  const [rating, setRating] = useState(false)
  const [zone, setZone] = useState('America/Toronto')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const path = `/v1/friends/concerts/${concert.id}/posts`
  const posts = useQuery({
    queryKey: [...friendsKey(scope), 'posts', concert.id],
    enabled: socialEnabled,
    queryFn: () => apiRequest<OwnPost[]>(path, {}, undefined, scope),
  })

  const run = async (task: () => Promise<void>, message: string) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await task()
      setNotice(message)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: friendsKey(scope) }),
        queryClient.invalidateQueries({ queryKey: encoreKey(scope) }),
      ])
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save this change.')
    } finally {
      setBusy(false)
    }
  }
  const start = (kind: 'going' | 'review') => {
    const shared = posts.data?.find((post) => post.kind === kind)
    setEditKind(kind)
    setText(shared?.review_text ?? '')
    setAudience(shared?.audience ?? 'friends')
    setRating(shared ? shared.score !== null : review?.final_rating != null)
  }
  const share = (event: FormEvent) => {
    event.preventDefault()
    if (!editKind) return
    void run(async () => {
      await apiRequest(path, {
        method: 'POST',
        body: JSON.stringify({
          kind: editKind, share_rating: editKind === 'review' && rating,
          review_text: editKind === 'review' ? text : '', venue_zone: zone,
          ...(commercialEnabled ? { audience } : {}),
        }),
      }, undefined, scope)
      setEditKind(null)
    }, commercialEnabled ? 'Shared in Activity.' : 'Shared with friends.')
  }
  return <section className="friends-panel concert-sharing" aria-labelledby="concert-sharing-title">
    <h2 id="concert-sharing-title">{socialEnabled ? 'Attendance and sharing' : 'Your attendance'}</h2>
    <form onSubmit={(event) => {
      event.preventDefault()
      void run(() => onAttendance(attendance), 'Attendance change saved to your journal.')
    }}>
      <label>Your attendance<Dropdown label="Your attendance" value={attendance} onChange={(value) => setAttendance(value as AttendanceStatus)} options={[{ value: 'Did Not Attend', label: 'Not going' }, { value: 'Planned', label: 'Going', disabled: concert.status === 'Cancelled' }, { value: 'Attended', label: 'Attended', disabled: concert.status === 'Cancelled' }]} /></label>
      <button className="button button-secondary" type="submit" disabled={busy || active?.attendance_status === attendance}>Save attendance</button>
    </form>
    {error ? <p role="alert">{error}</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {posts.error ? <p role="alert">{posts.error.message}</p> : null}
    {posts.data?.map((post) => <div className="friends-actions" key={post.id}>
      <a href={commercialEnabled ? `/?view=activity&post=${post.id}` : `/?show=${post.event_id}`}>{post.kind === 'going' ? 'Shared plan' : 'Shared review'}</a>
      <button className="button button-secondary" type="button" onClick={() => start(post.kind)} disabled={busy}>Update</button>
      <button className="button button-secondary" type="button" disabled={busy}
        onClick={() => void run(async () => {
          await apiRequest(`/v1/friends/posts/${post.id}`, { method: 'DELETE' }, undefined, scope)
        }, 'Post withdrawn.')}>Withdraw</button>
    </div>)}
    {socialEnabled && !editKind && active?.attendance_status === 'Planned' && !posts.data?.some((post) => post.kind === 'going')
      ? <button className="button button-primary" type="button" onClick={() => start('going')}>Share Going</button> : null}
    {socialEnabled && !editKind && active?.attendance_status === 'Attended' && !posts.data?.some((post) => post.kind === 'review')
      ? <button className="button button-primary" type="button" onClick={() => start('review')}>Share review</button> : null}
    {editKind ? <form onSubmit={share}>
      {commercialEnabled ? <label>Audience<Dropdown label="Audience" value={audience} onChange={(value) => setAudience(value as typeof audience)} options={[{ value: 'friends', label: 'Friends' }, { value: 'followers', label: 'Followers' }]} /></label> : <p>Current and future accepted friends can see this post.</p>}
      {editKind === 'review' ? <>
        <label className="friends-check"><input type="checkbox" checked={rating} disabled={review?.final_rating == null} onChange={(event) => setRating(event.target.checked)} />
          {review?.final_rating == null ? 'No rating saved' : `Include your ${formatConcertRating100(review.final_rating)}/100 rating`}
        </label>
        <label>Text to share<textarea value={text} onChange={(event) => setText(event.target.value)} maxLength={1000} /></label>
      </> : null}
      <label>Venue time zone<input value={zone} onChange={(event) => setZone(event.target.value)} required /></label>
      <div className="friends-actions">
        <button className="button button-primary" type="submit" disabled={busy || (editKind === 'review' && !rating && !text.trim())}>{commercialEnabled ? 'Share in Activity' : 'Share with friends'}</button>
        <button className="button button-secondary" type="button" onClick={() => setEditKind(null)}>Cancel</button>
      </div>
    </form> : null}
  </section>
}
