import { useState, type FormEvent, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check, MessageCircle, MoreHorizontal, Plus, UserPlus, X } from 'lucide-react'
import { apiRequest } from '../../lib/api'
import { encoreKey } from '../encore/api'
import { friendsKey } from '../friends/queryKey'
import { showCount, usePeople, type Person } from './data'
import { Avatar, SocialTabs } from './shared'
import './social.css'

export function FriendsHome({ scope, children }: { scope: string; children?: ReactNode }) {
  const queryClient = useQueryClient()
  const people = usePeople(scope)
  const [handle, setHandle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const run = async (task: () => Promise<unknown>, done = '') => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await task()
      setNotice(done)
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
  const act = (person: { handle: string }, action: string, done = '') => void run(
    () => apiRequest(`/v1/friends/connections/${person.handle}/${action}`, { method: 'POST' }, undefined, scope), done)
  const message = (person: Person) => void run(async () => {
    const chat = await apiRequest<{ id: string }>(`/v1/encore/groups/chats/direct/${person.handle}`, { method: 'POST' }, undefined, scope)
    window.location.assign(`/?view=messages&chat=${chat.id}`)
  })
  const add = (event: FormEvent) => {
    event.preventDefault()
    const target = handle.trim().replace(/^@/, '').toLowerCase()
    void run(async () => {
      await apiRequest(`/v1/friends/connections/${encodeURIComponent(target)}/request`, { method: 'POST' }, undefined, scope)
      setHandle('')
    }, 'Friend request sent.')
  }
  const data = people.data

  return <section className="social" aria-labelledby="social-title">
    <h1 id="social-title" data-view-heading tabIndex={-1}>Friends</h1>
    <SocialTabs scope={scope} current="friends" chat={Boolean(data?.chat)} />
    {people.error ? <p role="alert">{people.error.message}</p> : null}
    {people.isLoading ? <p role="status">Loading friends…</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {notice ? <p role="status">{notice}</p> : null}

    {data?.requests.length ? <>
      <h2>Wants to be friends</h2>
      <ul>{data.requests.map((person) => <li className="social-row social-glow" key={person.handle}>
        <Avatar name={person.display_name} />
        <span className="social-who"><strong>{person.display_name}</strong><small>{showCount(person.together) || `@${person.handle}`}</small></span>
        <button type="button" className="social-button social-hot" disabled={busy} onClick={() => act(person, 'accept')}>
          <Check size={17} aria-hidden="true" />Accept<span className="sr-only"> {person.display_name}</span></button>
        <button type="button" className="social-button social-round" disabled={busy} aria-label={`Ignore ${person.display_name}`} onClick={() => act(person, 'remove')}>
          <X size={17} aria-hidden="true" /></button>
      </li>)}</ul>
    </> : null}

    {data ? <>
      <h2>Your friends</h2>
      {data.friends.length ? <ul>{data.friends.map((person) => <li className="social-row" key={person.handle}>
        <a className="social-person" href={`/?view=profile&handle=${encodeURIComponent(person.handle)}`}>
          <Avatar name={person.display_name} />
          <span className="social-who"><strong>{person.display_name}</strong><small>{showCount(person.together) || `@${person.handle}`}</small></span>
        </a>
        {data.chat ? <button type="button" className="social-button" disabled={busy} onClick={() => message(person)}>
          <MessageCircle size={17} aria-hidden="true" />Message<span className="sr-only"> {person.display_name}</span></button> : null}
        <details className="social-more">
          <summary aria-label={`More for ${person.display_name}`}><MoreHorizontal size={18} aria-hidden="true" /></summary>
          <div>
            <button type="button" disabled={busy} onClick={() => act(person, person.muted ? 'unmute' : 'mute')}>{person.muted ? 'Unmute posts' : 'Mute posts'}</button>
            <button type="button" disabled={busy} onClick={() => act(person, 'remove')}>Remove friend</button>
            <button type="button" disabled={busy} onClick={() => act(person, 'block')}>Block</button>
          </div>
        </details>
      </li>)}</ul> : <p className="social-empty">No friends yet. Invite someone, or add them by handle.</p>}

      {data.suggestions.length ? <>
        <h2>On Encore</h2>
        <ul>{data.suggestions.map((person) => <li className="social-row" key={person.handle}>
          <Avatar name={person.display_name} />
          <span className="social-who"><strong>{person.display_name}</strong><small>Friends with {person.via}</small></span>
          <button type="button" className="social-button social-hot" disabled={busy} onClick={() => act(person, 'request', 'Friend request sent.')}>
            <UserPlus size={17} aria-hidden="true" />Add<span className="sr-only"> {person.display_name}</span></button>
        </li>)}</ul>
      </> : null}

      <a className="social-button social-wide" href="/?view=friends&invite=1"><Plus size={18} aria-hidden="true" />Invite someone new</a>

      <details className="social-handle">
        <summary>Add by handle</summary>
        <p>Yours is <strong>@{data.handle}</strong></p>
        <form onSubmit={add}>
          <input aria-label="Friend's handle" required autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="their handle" value={handle} onChange={(event) => setHandle(event.target.value)} />
          <button className="social-button social-hot" type="submit" disabled={busy}>Send request</button>
        </form>
      </details>

      {data.sent.length ? <>
        <h2>Requested</h2>
        <ul>{data.sent.map((person) => <li className="social-row" key={person.handle}>
          <Avatar name={person.display_name} />
          <span className="social-who"><strong>@{person.handle}</strong><small>Waiting for an answer</small></span>
          <button type="button" className="social-button" disabled={busy} onClick={() => act(person, 'remove')}>Cancel<span className="sr-only"> request to {person.handle}</span></button>
        </li>)}</ul>
      </> : null}
      {data.blocked.length ? <>
        <h2>Blocked</h2>
        <ul>{data.blocked.map((person) => <li className="social-row" key={person.handle}>
          <span className="social-who"><strong>@{person.handle}</strong></span>
          <button type="button" className="social-button" disabled={busy} onClick={() => act(person, 'unblock')}>Unblock<span className="sr-only"> {person.handle}</span></button>
        </li>)}</ul>
      </> : null}
    </> : null}
    {children}
  </section>
}
