import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, apiRequest } from '../../lib/api'
import { StagePageHero } from './StageArtwork'
import './groups.css'

const base = '/v1/encore/groups'
type RoomSummary = {
  id: string
  kind: 'concert' | 'album'
  title: string
  artist: string
  subject: string
  venue: string | null
  local_date: string | null
  venue_zone: string | null
  host_id: string
  rsvp: string | null
  muted: boolean
  closed_at: string | null
  schedule_status: 'current' | 'changed' | 'cancelled' | null
}
type RoomDetail = {
  room: RoomSummary
  schedule_update: { artist: string; concert_date: string; venue: string; revision: number } | null
  members: {
    member_id: string
    handle: string
    display_name: string
    rsvp: string | null
    muted: boolean
    is_me: boolean
  }[]
  details: {
    meetup_note: string | null
    listening_links: string[]
    listening_start: string | null
    listening_timezone: string | null
  }
  poll: { question: string; options: string[]; updated_by: string; tallies: number[] } | null
  my_vote: number | null
  tracks: { id: string; title: string; disc_number: number; track_number: number }[]
  ballot: { member_id: string; track_id: string; track: string; rank: number | null }[]
  scores: { member_id: string; score: number; submitted_at: string }[]
  my_score: number | null
  ballot_revealed: boolean
  messages: { id: string; member_id: string; body: string; created_at: string; link_href: string | null }[]
  older_messages: { before: string; before_id: string } | null
}
type Chat = { id: string; kind: 'direct' | 'group'; name: string | null; muted: boolean }
type Connection = { handle: string; display_name: string; relationship: 'accepted' | 'requested' | 'received' | 'blocked'; muted: boolean }
type ChatDetail = { chat: Chat; members: RoomDetail['members']; messages: RoomDetail['messages']; older_messages: RoomDetail['older_messages'] }

function downloadCalendar(room: RoomSummary, details?: RoomDetail['details']) {
  const concertDate = room.local_date?.replaceAll('-', '')
  const listeningDate = details?.listening_start
    ? new Date(details.listening_start)
        .toISOString()
        .replaceAll('-', '')
        .replaceAll(':', '')
        .replace(/\.\d{3}Z$/, 'Z')
    : null
  const dateLine =
    concertDate && room.venue
      ? `DTSTART;VALUE=DATE:${concertDate}`
      : listeningDate
        ? `DTSTART:${listeningDate}`
        : null
  if (!dateLine) return
  const escape = (value: string) =>
    value.replaceAll('\\', '\\\\').replaceAll(';', '\\;').replaceAll(',', '\\,').replaceAll('\n', '\\n')
  const location = room.venue ? `LOCATION:${escape(room.venue)}` : ''
  const timezone = details?.listening_timezone
    ? `DESCRIPTION:${escape(`Listening party · ${details.listening_timezone}`)}`
    : ''
  const content = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Encore//Groups//EN',
    'BEGIN:VEVENT',
    `DTSTAMP:${new Date()
      .toISOString()
      .replaceAll('-', '')
      .replaceAll(':', '')
      .replace(/\.\d{3}Z$/, 'Z')}`,
    `UID:${room.id}@encore`,
    dateLine,
    `SUMMARY:${escape(room.title)}`,
    location,
    timezone,
    'END:VEVENT',
    'END:VCALENDAR',
  ]
    .filter(Boolean)
    .join('\r\n')
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }))
  link.download = 'encore-show.ics'
  link.click()
  URL.revokeObjectURL(link.href)
}

function mergeMessages(older: RoomDetail['messages'], current: RoomDetail['messages']) {
  return Array.from(new Map([...older, ...current].map((item) => [item.id, item])).values())
    .sort((left, right) => left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id))
}

function zonedInputValue(timestamp: string | null, timezone: string) {
  if (!timestamp) return ''
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(timestamp))
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`
}

export function Groups({
  scope,
  concertId,
  albumId,
  roomId,
  chatId,
  artwork,
}: {
  scope: string
  concertId?: string
  albumId?: string
  roomId?: string
  chatId?: string
  artwork?: string | null
}) {
  const client = useQueryClient()
  const key = ['encore-groups', scope]
  const scopedRequest = <T,>(path: string, options: RequestInit = {}) =>
    apiRequest<T>(path, options, undefined, scope)
  const [handle, setHandle] = useState('')
  const [pollQuestion, setPollQuestion] = useState('')
  const [pollOptions, setPollOptions] = useState('')
  const [meetup, setMeetup] = useState<string>()
  const [message, setMessage] = useState('')
  const [score, setScore] = useState('')
  const [chatName, setChatName] = useState('')
  const [chatHandles, setChatHandles] = useState('')
  const [chatMessage, setChatMessage] = useState('')
  const [linkKind, setLinkKind] = useState<'' | 'concert' | 'album'>('')
  const [linkId, setLinkId] = useState('')
  const [links, setLinks] = useState<string>()
  const [listeningStart, setListeningStart] = useState<string>()
  const [listeningTimezone, setListeningTimezone] = useState<string>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [olderPages, setOlderPages] = useState<Record<string, RoomDetail['messages']>>({})
  const [olderCursors, setOlderCursors] = useState<Record<string, RoomDetail['older_messages']>>({})
  const [olderError, setOlderError] = useState<{ key: string; message: string } | null>(null)
  const [olderBusy, setOlderBusy] = useState(false)
  const rooms = useQuery({ queryKey: [...key, 'list'], queryFn: () => scopedRequest<RoomSummary[]>(base) })
  const connections = useQuery({ queryKey: [...key, 'invite-suggestions'], queryFn: () => scopedRequest<Connection[]>('/v1/friends/connections'), enabled: Boolean(roomId) })
  const detail = useQuery({
    queryKey: [...key, 'room', roomId],
    queryFn: () => scopedRequest<RoomDetail>(`${base}/${roomId}`),
    enabled: Boolean(roomId),
    refetchInterval: roomId ? 20_000 : false,
  })
  const chats = useQuery({
    queryKey: [...key, 'chats'],
    queryFn: () => scopedRequest<Chat[]>(`${base}/chats`),
    retry: false,
  })
  const chatDetail = useQuery({
    queryKey: [...key, 'chat', chatId],
    queryFn: () => scopedRequest<ChatDetail>(`${base}/chats/${chatId}`),
    enabled: Boolean(chatId),
    refetchInterval: chatId ? 20_000 : false,
  })
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: key })
  }
  const act = async (request: () => Promise<unknown>, done = 'Saved.') => {
    setError('')
    setNotice('')
    try {
      await request()
      await refresh()
      setNotice(done)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save this change.')
    }
  }
  const openRoom = (id: string) => {
    window.location.assign(`/?view=groups&room=${encodeURIComponent(id)}`)
  }
  const openChat = (id: string) => {
    window.location.assign(`/?view=groups&chat=${encodeURIComponent(id)}`)
  }
  const create = async () => {
    const body = concertId
      ? { kind: 'concert', concert_id: concertId }
      : albumId
        ? { kind: 'album', album_id: albumId }
        : null
    if (!body) return
    await act(async () => {
      const result = await scopedRequest<{ id: string }>(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      openRoom(result.id)
    }, 'Room created.')
  }
  const submitMessage = (event: FormEvent) => {
    event.preventDefault()
    void act(async () => {
      await scopedRequest(`${base}/${roomId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          body: message,
          link_kind: linkKind || null,
          link_id: linkKind ? linkId : null,
        }),
      })
      setMessage('')
      setLinkId('')
    }, 'Message sent.')
  }
  const loadOlder = async (kind: 'room' | 'chat') => {
    const resource = kind === 'room' ? detail.data : chatDetail.data
    const id = kind === 'room' ? roomId : chatId
    if (!id) return
    const pageKey = `${kind}:${scope}:${id}`
    const cursor = pageKey in olderCursors ? olderCursors[pageKey] : resource?.older_messages
    if (!cursor) return
    setOlderBusy(true)
    setOlderError(null)
    try {
      const params = new URLSearchParams({ before: cursor.before, before_id: cursor.before_id })
      const path = kind === 'room' ? `${base}/${id}?${params}` : `${base}/chats/${id}?${params}`
      const page = await scopedRequest<RoomDetail | ChatDetail>(path)
      setOlderPages((current) => ({ ...current, [pageKey]: mergeMessages(current[pageKey] ?? [], page.messages) }))
      setOlderCursors((current) => ({ ...current, [pageKey]: page.older_messages }))
      await client.invalidateQueries({ queryKey: [...key, kind === 'room' ? 'room' : 'chat', id] })
    } catch (reason) {
      if (reason instanceof ApiError && [401, 403, 404].includes(reason.status)) {
        setOlderPages((current) => ({ ...current, [pageKey]: [] }))
        await client.invalidateQueries({ queryKey: [...key, kind, id] })
      }
      setOlderError({
        key: pageKey,
        message: reason instanceof Error ? reason.message : 'Could not load older messages.',
      })
    } finally {
      setOlderBusy(false)
    }
  }
  const room = detail.error ? undefined : detail.data
  const activeChat = chatDetail.error ? undefined : chatDetail.data
  const roomKey = `room:${scope}:${roomId}`
  const chatKey = `chat:${scope}:${chatId}`
  const roomCursor = roomKey in olderCursors ? olderCursors[roomKey] : room?.older_messages
  const chatCursor = chatKey in olderCursors ? olderCursors[chatKey] : activeChat?.older_messages
  const roomMessages = room && !room.room.muted
    ? mergeMessages(olderPages[roomKey] ?? [], room.messages)
    : []
  const chatMessages = activeChat && !activeChat.chat.muted
    ? mergeMessages(olderPages[chatKey] ?? [], activeChat.messages)
    : []
  const pruneOlderMessage = (pageKey: string, id: string) =>
    setOlderPages((current) => ({
      ...current,
      [pageKey]: (current[pageKey] ?? []).filter((item) => item.id !== id),
    }))
  const roomLinks = room?.details.listening_links.join('\n') ?? ''
  const scheduleBlocked = room?.room.kind === 'concert' && ['changed', 'cancelled'].includes(room.room.schedule_status ?? '')
  const scheduleUpdate = room?.schedule_update
  const isHost = room?.members.some((member) => member.is_me && member.member_id === room.room.host_id) ?? false
  const roomTimezone = room?.details.listening_timezone ?? 'America/Toronto'
  const localTime = listeningStart ?? zonedInputValue(room?.details.listening_start ?? null, roomTimezone)
  const listeningZone = listeningTimezone ?? roomTimezone

  return (
    <main className="encore-preview encore-groups">
      <StagePageHero
        label="Groups"
        title={room?.room.title ?? activeChat?.chat.name ?? undefined}
        image={artwork}
      >
        {roomId || chatId ? <a href="/?view=groups">All rooms</a> : null}
      </StagePageHero>
      {error ? (
        <p role="alert" className="groups-feedback is-error">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="groups-feedback">
          {notice}
        </p>
      ) : null}
      {roomId && detail.isError ? (
        <p role="alert" className="groups-feedback is-error">
          Could not load this room. <button type="button" onClick={() => void detail.refetch()}>Try again</button>
        </p>
      ) : null}
      {chatId && chatDetail.isError ? (
        <p role="alert" className="groups-feedback is-error">
          Could not load this conversation. <button type="button" onClick={() => void chatDetail.refetch()}>Try again</button>
        </p>
      ) : null}
      {roomId && room ? (
        <>
          <section className="groups-panel groups-room-intro">
            <div>
              <p>{room.room.kind === 'concert' ? 'CONCERT ROOM' : 'ALBUM LISTENING PARTY'}</p>
              <h2>
                {room.room.artist} · {room.room.subject}
              </h2>
              {room.room.venue && room.room.local_date ? (
                <p>
                  {room.room.local_date} · {room.room.venue}
                </p>
              ) : null}
            </div>
            {room.room.kind === 'concert' && scheduleBlocked ? (
              <p role="status" className="groups-feedback is-error">
                {room.room.schedule_status === 'cancelled' ? 'This show is cancelled.' : 'The show schedule changed. Confirm the updated date and venue before planning.'}
              </p>
            ) : null}
            {isHost && scheduleUpdate ? (
              <div>
                <p>{scheduleUpdate.artist} · {scheduleUpdate.concert_date} · {scheduleUpdate.venue}</p>
                <p>Sharing this update clears the old RSVPs, meetup note, and poll.</p>
                <button type="button" onClick={() => void act(
                  () => scopedRequest(`${base}/${roomId}/schedule/confirm`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ revision: scheduleUpdate.revision }),
                  }),
                  'Updated schedule shared.',
                )}>Share updated schedule</button>
              </div>
            ) : null}
            {room.room.kind === 'concert' ? (
              !scheduleBlocked ? <button type="button" onClick={() => downloadCalendar(room.room, room.details)}>Add to calendar</button> : null
            ) : room.details.listening_start ? (
              <button type="button" onClick={() => downloadCalendar(room.room, room.details)}>Add to calendar</button>
            ) : null}
          </section>
          <div className="groups-columns">
            <section className="groups-panel">
              <h2>Going together</h2>
              <div className="groups-actions">
                {(['interested', 'going', 'pass'] as const).map((status) => (
                  <button
                    key={status}
                    className={
                      room.members.find((item) => item.is_me)?.rsvp === status ? 'is-selected' : ''
                    }
                    disabled={scheduleBlocked && status !== 'pass'}
                    onClick={() =>
                      void act(
                        () =>
                          scopedRequest(`${base}/${roomId}/rsvp`, {
                            method: 'PUT',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ status }),
                          }),
                        'RSVP updated.',
                      )
                    }
                  >
                    {status === 'interested' ? 'Interested' : status === 'going' ? 'Going' : 'Pass'}
                  </button>
                ))}
              </div>
              <ul className="groups-members">
                {room.members.map((member) => (
                  <li key={member.member_id}>
                    <span>
                      {member.display_name} <small>@{member.handle}</small>
                    </span>
                    <span>{member.rsvp ?? 'No RSVP'}</span>
                    {member.is_me ? (
                      <button
                        type="button"
                        onClick={() =>
                          void act(
                            () =>
                              scopedRequest(
                                `${base}/${roomId}/members/${member.member_id}/${member.muted ? 'unmute' : 'mute'}`,
                                { method: 'POST' },
                              ),
                            member.muted ? 'Room unmuted.' : 'Room muted.',
                          )
                        }
                      >
                        {member.muted ? 'Unmute' : 'Mute'}
                      </button>
                    ) : null}
                    {member.is_me && member.member_id !== room.room.host_id ? (
                      <button
                        type="button"
                        onClick={() =>
                          void act(
                            () =>
                              scopedRequest(`${base}/${roomId}/members/${member.member_id}/leave`, {
                                method: 'POST',
                              }),
                            'You left the room.',
                          )
                        }
                      >
                        Leave
                      </button>
                    ) : null}
                    {!member.is_me &&
                    room.room.host_id === room.members.find((entry) => entry.is_me)?.member_id ? (
                      <button
                        type="button"
                        onClick={() =>
                          void act(
                            () =>
                              scopedRequest(`${base}/${roomId}/members/${member.member_id}/remove`, {
                                method: 'POST',
                              }),
                            'Member removed.',
                          )
                        }
                      >
                        Remove
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void act(
                    () =>
                      scopedRequest(`${base}/${roomId}/members`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ handle }),
                      }),
                    'Invite added.',
                  ).then(() => setHandle(''))
                }}
              >
                <label>
                  Invite an accepted friend
                  <input
                    value={handle}
                    onChange={(event) => setHandle(event.target.value)}
                    placeholder="handle"
                    list="encore-room-friend-suggestions"
                    autoComplete="off"
                    required
                  />
                  <datalist id="encore-room-friend-suggestions">
                    {(connections.data ?? []).filter((friend) => friend.relationship === 'accepted' && !room.members.some((member) => member.handle.toLowerCase() === friend.handle.toLowerCase())).map((friend) => (
                      <option key={friend.handle} value={friend.handle}>{friend.display_name}</option>
                    ))}
                  </datalist>
                </label>
                <button type="submit">Invite</button>
              </form>
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void act(
                    () =>
                      scopedRequest(`${base}/${roomId}/meetup`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ details: meetup ?? room.details.meetup_note ?? '' }),
                      }),
                    'Meetup details saved.',
                  )
                }}
              >
                <label>
                  Meetup details
                  <textarea
                    value={meetup ?? room.details.meetup_note ?? ''}
                    onChange={(event) => setMeetup(event.target.value)}
                    maxLength={1000}
                    disabled={scheduleBlocked}
                  />
                </label>
                <button type="submit" disabled={scheduleBlocked}>Save details</button>
              </form>
            </section>
            <section className="groups-panel">
              <h2>Decide together</h2>
              {room.poll ? (
                <>
                  <h3>{room.poll.question}</h3>
                  {room.poll.options.map((option, index) => (
                    <label className="groups-option" key={`${index}-${option}`}>
                      <input
                        type="radio"
                        name="group-poll"
                        checked={room.my_vote === index}
                        disabled={scheduleBlocked}
                        onChange={() =>
                          void act(
                            () =>
                              scopedRequest(`${base}/${roomId}/poll/vote`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ option_index: index }),
                              }),
                            'Vote saved.',
                          )
                        }
                      />
                      <span>{option}</span>
                      <small>{room.poll?.tallies[index] ?? 0} votes</small>
                    </label>
                  ))}
                </>
              ) : (
                <p>No poll yet.</p>
              )}
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void act(
                    () =>
                      scopedRequest(`${base}/${roomId}/poll`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          question: pollQuestion,
                          options: pollOptions
                            .split('\n')
                            .map((option) => option.trim())
                            .filter(Boolean),
                        }),
                      }),
                    'Poll saved.',
                  )
                }}
              >
                <label>
                  Poll question
                  <input
                    value={pollQuestion}
                    onChange={(event) => setPollQuestion(event.target.value)}
                    maxLength={200}
                    disabled={scheduleBlocked}
                  />
                </label>
                <label>
                  Options, one per line
                  <textarea value={pollOptions} onChange={(event) => setPollOptions(event.target.value)} disabled={scheduleBlocked} />
                </label>
                <button type="submit" disabled={scheduleBlocked}>Save poll</button>
              </form>
            </section>
          </div>
          {room.room.kind === 'album' ? (
            <section className="groups-panel">
              <h2>Listen and rank tracks</h2>
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void act(
                    () =>
                      scopedRequest(`${base}/${roomId}/listening`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          links: (links ?? roomLinks)
                            .split('\n')
                            .map((link) => link.trim())
                            .filter(Boolean),
                          scheduled_local: localTime || null,
                          timezone: localTime ? listeningZone : null,
                        }),
                      }),
                    'Listening plan saved.',
                  )
                }}
              >
                <label>
                  Listening links, one per line
                  <textarea value={links ?? roomLinks} onChange={(event) => setLinks(event.target.value)} />
                </label>
                <label>
                  Listening time
                  <input
                    type="datetime-local"
                    value={localTime}
                    onChange={(event) => setListeningStart(event.target.value)}
                  />
                </label>
                <label>
                  Time zone
                  <input
                    value={listeningZone}
                    onChange={(event) => setListeningTimezone(event.target.value)}
                    placeholder="America/Toronto"
                  />
                </label>
                <button type="submit">Save listening plan</button>
              </form>
              <ol className="groups-tracks">
                {room.tracks.map((track) => (
                  <li key={track.id}>
                    <span>{track.title}</span>
                    <label>
                      Rank
                      <input
                        type="number"
                        min="1"
                        max="100"
                        aria-label={`Rank ${track.title}`}
                        onBlur={(event) => {
                          if (event.target.value)
                            void act(
                              () =>
                                scopedRequest(`${base}/${roomId}/ballot`, {
                                  method: 'POST',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({
                                    track_id: track.id,
                                    rank: Number(event.target.value),
                                  }),
                                }),
                              'Track rank saved.',
                            )
                        }}
                      />
                    </label>
                  </li>
                ))}
              </ol>
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void act(
                    () =>
                      scopedRequest(`${base}/${roomId}/score`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ score: Number(score) }),
                      }),
                    'Your score is locked in.',
                  )
                }}
              >
                <label>
                  Your album score, from 0 to 10
                  <input
                    type="number"
                    min="0"
                    max="10"
                    step="0.01"
                    value={score}
                    onChange={(event) => setScore(event.target.value)}
                    disabled={room.my_score !== null || Boolean(room.room.closed_at)}
                    required
                  />
                </label>
                <button type="submit" disabled={room.my_score !== null || Boolean(room.room.closed_at)}>
                  {room.my_score === null ? 'Submit score once' : `Submitted ${room.my_score}/10`}
                </button>
              </form>
              {room.room.host_id === room.members.find((member) => member.is_me)?.member_id ? (
                <button
                  type="button"
                  disabled={Boolean(room.room.closed_at)}
                  onClick={() =>
                    void act(
                      () => scopedRequest(`${base}/${roomId}/reveal`, { method: 'POST' }),
                      'Ballot closed and revealed.',
                    )
                  }
                >
                  Close ballot and reveal
                </button>
              ) : null}
              {room.ballot_revealed ? (
                <>
                  <h3>Group scores</h3>
                  <ul>
                    {room.scores.map((entry) => (
                      <li key={entry.member_id}>
                        {room.members.find((member) => member.member_id === entry.member_id)?.display_name}:{' '}
                        {entry.score}/10
                      </li>
                    ))}
                  </ul>
                  <h3>Track rankings</h3>
                  <ul>
                    {room.ballot.map((row, index) => (
                      <li key={`${row.member_id}-${row.track_id}-${index}`}>
                        {room.members.find((member) => member.member_id === row.member_id)?.display_name}:{' '}
                        {row.track} · {row.rank ?? '—'}
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p>
                  Submit your score to reveal submitted group scores, or wait for the host to close voting.
                </p>
              )}
            </section>
          ) : null}
          <section className="groups-panel">
            <h2>Room chat</h2>
            {!room.room.muted && roomCursor ? (
              <button type="button" disabled={olderBusy} onClick={() => void loadOlder('room')}>
                Load older messages
              </button>
            ) : null}
            {olderError?.key === roomKey ? <p role="alert">{olderError.message}</p> : null}
            <ul className="groups-messages">
              {roomMessages.map((item) => (
                <li key={item.id}>
                  <small>
                    {room.members.find((member) => member.member_id === item.member_id)?.display_name ??
                      'Member'}
                  </small>
                  <p>{item.body}</p>
                  {item.link_href ? <a href={item.link_href}>Open shared Encore entry</a> : null}
                  {room.members.find((member) => member.is_me)?.member_id === item.member_id ? (
                    <button
                      type="button"
                      onClick={() =>
                        void act(
                          async () => {
                            await scopedRequest(`${base}/${roomId}/messages/${item.id}`, { method: 'DELETE' })
                            pruneOlderMessage(roomKey, item.id)
                          },
                          'Message deleted.',
                        )
                      }
                    >
                      Delete
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        const reason = window.prompt('Why are you reporting this message?')
                        if (reason?.trim())
                          void act(
                            () =>
                              scopedRequest(`${base}/${roomId}/messages/${item.id}/report`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ reason }),
                              }),
                            'Report submitted.',
                          )
                      }}
                    >
                      Report
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <form onSubmit={submitMessage}>
              <label>
                Message
                <input
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  maxLength={2000}
                  required
                />
              </label>
              <label>
                Encore link type
                <select
                  value={linkKind}
                  onChange={(event) => setLinkKind(event.target.value as typeof linkKind)}
                >
                  <option value="">No link</option>
                  <option value="concert">Shared concert</option>
                  <option value="album">Album</option>
                </select>
              </label>
              {linkKind ? (
                <label>
                  Encore entry ID
                  <input value={linkId} onChange={(event) => setLinkId(event.target.value)} required />
                </label>
              ) : null}
              <button type="submit">Send</button>
            </form>
          </section>
        </>
      ) : chatId && activeChat ? (
        <section className="groups-panel">
          <h2>
            {activeChat.chat.name ??
              activeChat.members.find((member) => !member.is_me)?.display_name ??
              'Direct message'}
          </h2>
          <div className="groups-actions">
            <button
              type="button"
              onClick={() =>
                void act(
                  () =>
                    scopedRequest(
                      `${base}/chats/${chatId}/members/${activeChat.members.find((member) => member.is_me)?.member_id}/${activeChat.chat.muted ? 'unmute' : 'mute'}`,
                      { method: 'POST' },
                    ),
                  activeChat.chat.muted ? 'Chat unmuted.' : 'Chat muted.',
                )
              }
            >
              {activeChat.chat.muted ? 'Unmute' : 'Mute'}
            </button>
            <button
              type="button"
              onClick={() =>
                void act(
                  () =>
                    scopedRequest(
                      `${base}/chats/${chatId}/members/${activeChat.members.find((member) => member.is_me)?.member_id}/leave`,
                      { method: 'POST' },
                    ),
                  'You left the chat.',
                )
              }
            >
              Leave chat
            </button>
          </div>
          {!activeChat.chat.muted && chatCursor ? (
            <button type="button" disabled={olderBusy} onClick={() => void loadOlder('chat')}>
              Load older messages
            </button>
          ) : null}
          {olderError?.key === chatKey ? <p role="alert">{olderError.message}</p> : null}
          <ul className="groups-messages">
            {chatMessages.map((item) => (
              <li key={item.id}>
                <small>
                  {activeChat.members.find((member) => member.member_id === item.member_id)?.display_name ??
                    'Member'}
                </small>
                <p>{item.body}</p>
                {item.link_href ? <a href={item.link_href}>Open shared Encore entry</a> : null}
                {activeChat.members.find((member) => member.is_me)?.member_id === item.member_id ? (
                  <button
                    type="button"
                    onClick={() =>
                      void act(
                        async () => {
                          await scopedRequest(`${base}/chats/${chatId}/messages/${item.id}`, {
                            method: 'DELETE',
                          })
                          pruneOlderMessage(chatKey, item.id)
                        },
                        'Message deleted.',
                      )
                    }
                  >
                    Delete
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      const reason = window.prompt('Why are you reporting this message?')
                      if (reason?.trim())
                        void act(
                          () =>
                            scopedRequest(`${base}/chats/${chatId}/messages/${item.id}/report`, {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ reason }),
                            }),
                          'Report submitted.',
                        )
                    }}
                  >
                    Report
                  </button>
                )}
              </li>
            ))}
          </ul>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void act(async () => {
                await scopedRequest(`${base}/chats/${chatId}/messages`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    body: chatMessage,
                    link_kind: linkKind || null,
                    link_id: linkKind ? linkId : null,
                  }),
                })
                setChatMessage('')
                setLinkId('')
              }, 'Message sent.')
            }}
          >
            <label>
              Message
              <input
                value={chatMessage}
                onChange={(event) => setChatMessage(event.target.value)}
                maxLength={2000}
                required
              />
            </label>
            <label>
              Encore link type
              <select
                value={linkKind}
                onChange={(event) => setLinkKind(event.target.value as typeof linkKind)}
              >
                <option value="">No link</option>
                <option value="concert">Shared concert</option>
                <option value="album">Album</option>
              </select>
            </label>
            {linkKind ? (
              <label>
                Encore entry ID
                <input value={linkId} onChange={(event) => setLinkId(event.target.value)} required />
              </label>
            ) : null}
            <button type="submit">Send</button>
          </form>
        </section>
      ) : (
        <>
          <section className="groups-panel groups-create">
            <h2>Start with something you’re sharing</h2>
            {concertId || albumId ? (
              <button type="button" onClick={() => void create()}>
                Create {concertId ? 'concert room' : 'album listening party'}
              </button>
            ) : (
              <p>Open a concert or album to start a room with your friends.</p>
            )}
          </section>
          <section className="groups-room-list" aria-label="Your rooms">
            {rooms.data?.map((item) => (
              <a href={`/?view=groups&room=${item.id}`} key={item.id}>
                <small>{item.kind === 'concert' ? 'CONCERT' : 'ALBUM'}</small>
                <strong>{item.title}</strong>
                {item.kind === 'concert' && item.schedule_status && item.schedule_status !== 'current' ? <strong>{item.schedule_status === 'cancelled' ? 'Cancelled' : 'Schedule changed'}</strong> : null}
                <span>
                  {item.artist}
                  {item.local_date ? ` · ${item.local_date}` : ''}
                </span>
              </a>
            ))}
            {rooms.isLoading ? <p>Loading rooms…</p> : null}
            {rooms.isError ? <p role="alert">Could not load rooms. <button type="button" onClick={() => void rooms.refetch()}>Try again</button></p> : null}
            {rooms.data?.length === 0 ? <p>Your rooms will appear here.</p> : null}
          </section>
          {!chats.error ? (
            <section className="groups-panel">
              <h2>Friends chat</h2>
              <label>
                Accepted friend handles
                <input
                  value={chatHandles}
                  onChange={(event) => setChatHandles(event.target.value)}
                  placeholder="alex, sam"
                />
              </label>
              <div className="groups-actions">
                <button
                  type="button"
                  onClick={() =>
                    void act(async () => {
                      const first = chatHandles.split(',')[0]?.trim()
                      if (!first) throw new Error('Enter an accepted friend handle.')
                      const result = await scopedRequest<{ id: string }>(
                        `${base}/chats/direct/${encodeURIComponent(first)}`,
                        { method: 'POST' },
                      )
                      openChat(result.id)
                    }, 'Opening direct message.')
                  }
                >
                  Message first friend
                </button>
                <input
                  aria-label="Group chat name"
                  value={chatName}
                  onChange={(event) => setChatName(event.target.value)}
                  placeholder="Group chat name"
                />
                <button
                  type="button"
                  onClick={() =>
                    void act(async () => {
                      const result = await scopedRequest<{ id: string }>(`${base}/chats`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          name: chatName,
                          handles: chatHandles
                            .split(',')
                            .map((value) => value.trim())
                            .filter(Boolean),
                        }),
                      })
                      openChat(result.id)
                    }, 'Chat created.')
                  }
                >
                  Create group chat
                </button>
              </div>
              {chats.data?.map((chat) => (
                <a className="groups-chat-link" href={`/?view=groups&chat=${chat.id}`} key={chat.id}>
                  {chat.name ?? 'Direct message'}
                </a>
              ))}
            </section>
          ) : null}
        </>
      )}
    </main>
  )
}
