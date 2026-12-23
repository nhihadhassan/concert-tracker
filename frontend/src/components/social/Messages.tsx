import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, MoreHorizontal, Plus, SendHorizontal, SquarePen, X } from 'lucide-react'
import { apiRequest } from '../../lib/api'
import type { Concert } from '../../types'
import { friendsKey } from '../friends/queryKey'
import { showsTogether, usePeople } from './data'
import { Avatar, SocialTabs } from './shared'
import './social.css'

const base = '/v1/encore/groups/chats'
const SHARED_SHOW = 'Shared a show'

interface Summary {
  id: string
  kind: 'direct' | 'group'
  title: string
  unread: boolean
  muted: boolean
  last: { body: string; created_at: string; mine: boolean; display_name: string } | null
}
interface Message {
  id: string
  member_id: string
  body: string
  created_at: string
  link_href: string | null
  show: { artist: string; venue: string; date: string; image: string | null } | null
}
interface Detail {
  chat: { id: string; kind: 'direct' | 'group'; name: string | null; muted: boolean }
  members: { member_id: string; handle: string; display_name: string; is_me: boolean }[]
  messages: Message[]
  older_messages: { before: string; before_id: string } | null
}

const day = (value: string) => new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric' }).format(new Date(value))
const clock = (value: string) => new Intl.DateTimeFormat('en-CA', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Toronto' }).format(new Date(value))
const stamp = (value: string) => new Date(value).toDateString() === new Date().toDateString() ? clock(value) : day(value)
const showDate = (value: string) => new Intl.DateTimeFormat('en-CA', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${value}T12:00:00Z`))
const errorText = (reason: unknown) => reason instanceof Error ? reason.message : 'Could not save this change.'

export function Messages({ scope, chatId, concerts }: { scope: string; chatId?: string; concerts: Concert[] }) {
  return chatId ? <Thread scope={scope} chatId={chatId} concerts={concerts} /> : <Inbox scope={scope} />
}

function Inbox({ scope }: { scope: string }) {
  const people = usePeople(scope)
  const chats = useQuery({
    queryKey: [...friendsKey(scope), 'chats'], queryFn: () => apiRequest<Summary[]>(base, {}, undefined, scope),
    refetchInterval: 15_000, retry: false,
  })
  const [composing, setComposing] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const friends = people.data?.friends ?? []
  const groupName = name.trim() || friends.filter((friend) => picked.includes(friend.handle)).map((friend) => friend.display_name.split(' ')[0]).join(', ').slice(0, 100)

  const start = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const chat = picked.length === 1
        ? await apiRequest<{ id: string }>(`${base}/direct/${picked[0]}`, { method: 'POST' }, undefined, scope)
        : await apiRequest<{ id: string }>(base, { method: 'POST', body: JSON.stringify({ name: groupName, handles: picked }) }, undefined, scope)
      window.location.assign(`/?view=messages&chat=${chat.id}`)
    } catch (reason) {
      setError(errorText(reason))
      setBusy(false)
    }
  }

  return <main className="social" aria-labelledby="social-title">
    <h1 id="social-title" data-view-heading tabIndex={-1}>Messages</h1>
    <SocialTabs scope={scope} current="messages" chat />
    {chats.error ? <p role="alert">{chats.error.message}</p> : <>
      <button type="button" className="social-button social-hot social-wide" aria-expanded={composing} onClick={() => setComposing(!composing)}>
        <SquarePen size={18} aria-hidden="true" />New message or group</button>
      {composing ? <form className="social-compose" onSubmit={start}>
        {friends.length ? <fieldset>
          <legend>Who's in it?</legend>
          {friends.map((friend) => <label className="social-row" key={friend.handle}>
            <Avatar name={friend.display_name} />
            <span className="social-who"><strong>{friend.display_name}</strong></span>
            <input type="checkbox" checked={picked.includes(friend.handle)}
              onChange={(event) => setPicked(event.target.checked ? [...picked, friend.handle] : picked.filter((handle) => handle !== friend.handle))} />
          </label>)}
        </fieldset> : <p className="social-empty">Add a friend first. <a href="/?view=friends">Go to Friends</a></p>}
        {picked.length > 1 ? <input aria-label="Group name" placeholder={groupName} maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /> : null}
        {error ? <p role="alert">{error}</p> : null}
        {picked.length ? <button type="submit" className="social-button social-hot social-wide" disabled={busy}>{picked.length > 1 ? 'Start group' : 'Open chat'}</button> : null}
      </form> : null}

      {chats.isLoading ? <p role="status">Loading chats…</p> : null}
      {chats.data?.length ? <>
        <h2>Chats</h2>
        <ul>{chats.data.map((chat) => <li key={chat.id}>
          <a className={`social-row${chat.unread ? ' social-glow' : ''}`} href={`/?view=messages&chat=${chat.id}`}>
            <Avatar name={chat.title} />
            <span className="social-who"><strong>{chat.title}</strong>
              <small>{chat.muted ? 'Muted' : chat.last ? `${chat.last.mine ? 'You: ' : chat.kind === 'group' ? `${chat.last.display_name}: ` : ''}${chat.last.body}` : 'No messages yet'}</small></span>
            {chat.unread ? <span className="social-dot"><span className="sr-only">Unread</span></span>
              : chat.last ? <time className="social-when" dateTime={chat.last.created_at}>{stamp(chat.last.created_at)}</time> : null}
          </a>
        </li>)}</ul>
      </> : chats.data ? <p className="social-empty">No chats yet.</p> : null}
    </>}
  </main>
}

function Thread({ scope, chatId, concerts }: { scope: string; chatId: string; concerts: Concert[] }) {
  const client = useQueryClient()
  const people = usePeople(scope)
  const key = [...friendsKey(scope), 'chat', chatId]
  const detail = useQuery({
    queryKey: key,
    queryFn: async () => {
      const result = await apiRequest<Detail>(`${base}/${chatId}`, {}, undefined, scope)
      // Opening a chat reads it.
      void client.invalidateQueries({ queryKey: [...friendsKey(scope), 'badges'] })
      return result
    },
    refetchInterval: 5_000, retry: false,
  })
  const [older, setOlder] = useState<Message[]>([])
  const [cursor, setCursor] = useState<Detail['older_messages']>()
  const [text, setText] = useState('')
  const [picking, setPicking] = useState(false)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const end = useRef<HTMLDivElement>(null)

  const data = detail.error ? undefined : detail.data
  const me = data?.members.find((member) => member.is_me)
  const others = data?.members.filter((member) => !member.is_me) ?? []
  const title = data?.chat.name ?? others[0]?.display_name ?? 'Chat'
  const together = data?.chat.kind === 'direct' ? people.data?.friends.find((friend) => friend.handle === others[0]?.handle)?.together ?? 0 : 0
  const messages = [...new Map([...older, ...(data?.messages ?? [])].map((item) => [item.id, item])).values()]
  const olderCursor = cursor === undefined ? data?.older_messages : cursor
  const newest = messages.at(-1)?.id

  useEffect(() => { end.current?.scrollIntoView?.({ block: 'end' }) }, [newest])

  const run = async (task: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await task()
      await client.invalidateQueries({ queryKey: friendsKey(scope) })
      return true
    } catch (reason) {
      setError(errorText(reason))
      return false
    } finally {
      setBusy(false)
    }
  }
  const post = (body: object) => apiRequest(`${base}/${chatId}/messages`, { method: 'POST', body: JSON.stringify(body) }, undefined, scope)
  const send = (event: FormEvent) => {
    event.preventDefault()
    const body = text.trim()
    if (!body) return
    void run(() => post({ body })).then((sent) => { if (sent) setText('') })
  }
  const share = (concert: Concert) => void run(() => post({ show_id: concert.id })).then((sent) => { if (sent) setPicking(false) })
  const memberAction = (action: string) => () => apiRequest(`${base}/${chatId}/members/${me?.member_id}/${action}`, { method: 'POST' }, undefined, scope)
  const loadOlder = () => void run(async () => {
    if (!olderCursor) return
    const page = await apiRequest<Detail>(`${base}/${chatId}?${new URLSearchParams(olderCursor)}`, {}, undefined, scope)
    setOlder((current) => [...page.messages, ...current])
    setCursor(page.older_messages)
  })
  const matching = concerts
    .filter((concert) => `${concert.artist} ${concert.venue}`.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30)

  return <main className="social chat-screen" aria-labelledby="chat-title">
    <header className="chat-top">
      <a className="social-button social-round" href="/?view=messages" aria-label="Back to messages"><ArrowLeft size={18} aria-hidden="true" /></a>
      <Avatar name={title} />
      <span className="social-who"><h1 id="chat-title" data-view-heading tabIndex={-1}>{title}</h1>
        <small>{data?.chat.kind === 'group' ? data.members.map((member) => member.is_me ? 'You' : member.display_name.split(' ')[0]).join(', ') : showsTogether(together)}</small></span>
      {data ? <details className="social-more">
        <summary aria-label="Chat options"><MoreHorizontal size={18} aria-hidden="true" /></summary>
        <div>
          <button type="button" disabled={busy} onClick={() => void run(memberAction(data.chat.muted ? 'unmute' : 'mute'))}>{data.chat.muted ? 'Unmute' : 'Mute'}</button>
          {data.chat.kind === 'group' ? <button type="button" disabled={busy} onClick={() => void run(memberAction('leave')).then((left) => { if (left) window.location.assign('/?view=messages') })}>Leave group</button> : null}
        </div>
      </details> : null}
    </header>

    {detail.isError ? <p role="alert">Could not load this chat. <button type="button" className="social-button" onClick={() => void detail.refetch()}>Try again</button></p> : null}
    {data?.chat.muted ? <p className="social-empty">This chat is muted. Unmute it to see messages.</p> : null}
    {olderCursor && !data?.chat.muted ? <button type="button" className="social-button chat-older" disabled={busy} onClick={loadOlder}>Earlier messages</button> : null}

    <ol className="chat-thread" aria-live="polite">
      {data?.chat.muted ? null : messages.map((item, index) => {
        const mine = item.member_id === me?.member_id
        const author = others.find((member) => member.member_id === item.member_id)?.display_name
        const dated = index === 0 || day(messages[index - 1].created_at) !== day(item.created_at)
        return <li key={item.id} className={mine ? 'chat-mine' : undefined}>
          {dated ? <span className="chat-day">{day(item.created_at)} · {clock(item.created_at)}</span> : null}
          {!mine && data?.chat.kind === 'group' ? <small>{author ?? 'Former member'}</small> : null}
          <button type="button" className="chat-bubble" aria-expanded={selected === item.id} onClick={() => setSelected(selected === item.id ? undefined : item.id)}>
            {item.show ? <span className="chat-show">
              {item.show.image ? <img src={item.show.image} alt="" /> : null}
              <strong>{item.show.artist}</strong>
              <span>{showDate(item.show.date)} · {item.show.venue}</span>
            </span> : null}
            {item.body === SHARED_SHOW && item.show ? null : <span>{item.body}</span>}
          </button>
          {item.link_href ? <a href={item.link_href}>Open shared item</a> : null}
          {selected === item.id ? <span className="chat-actions">
            <time dateTime={item.created_at}>{clock(item.created_at)}</time>
            {mine ? <button type="button" disabled={busy} onClick={() => void run(async () => {
              await apiRequest(`${base}/${chatId}/messages/${item.id}`, { method: 'DELETE' }, undefined, scope)
              setOlder((current) => current.filter((row) => row.id !== item.id))
            })}>Delete</button> : <button type="button" disabled={busy} onClick={() => {
              const reason = window.prompt('Why are you reporting this message?')?.trim()
              if (reason) void run(async () => {
                await apiRequest(`${base}/${chatId}/messages/${item.id}/report`, { method: 'POST', body: JSON.stringify({ reason }) }, undefined, scope)
                setNotice('Report sent.')
              })
            }}>Report</button>}
          </span> : null}
        </li>
      })}
    </ol>
    <div ref={end} />

    <div className="chat-bar">
      {error ? <p role="alert">{error}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {picking ? <section className="chat-picker" aria-label="Share a show">
        <header><h2>Share a show</h2><button type="button" className="social-button social-round" aria-label="Close" onClick={() => setPicking(false)}><X size={17} aria-hidden="true" /></button></header>
        <input aria-label="Search your shows" placeholder="Search your shows" value={search} onChange={(event) => setSearch(event.target.value)} />
        <ul>{matching.map((concert) => <li key={concert.id}>
          <button type="button" className="social-row" disabled={busy} onClick={() => share(concert)}>
            <span className="social-who"><strong>{concert.artist}</strong><small>{showDate(concert.date)} · {concert.venue}</small></span>
          </button>
        </li>)}</ul>
        {matching.length ? null : <p className="social-empty">No shows found.</p>}
      </section> : null}
      <form onSubmit={send}>
        <button type="button" className="social-button social-round" aria-label="Share a show" aria-expanded={picking} disabled={!data} onClick={() => setPicking(!picking)}><Plus size={20} aria-hidden="true" /></button>
        <input aria-label="Message" placeholder="Message" maxLength={2000} autoComplete="off" value={text} disabled={!data} onChange={(event) => setText(event.target.value)} />
        <button type="submit" className="social-button social-hot social-round" aria-label="Send" disabled={busy || !text.trim()}><SendHorizontal size={19} aria-hidden="true" /></button>
      </form>
    </div>
  </main>
}
