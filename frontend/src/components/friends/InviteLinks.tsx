import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, Share } from 'lucide-react'
import { useCinematicMotion } from '../../hooks/useCinematicMotion'
import { samePerson } from '../../lib/guests'
import { StageLights } from '../show/OpeningStage'
import { Ticket } from '../show/ShowScene'
import { encoreKey, jsonWrite, previewRequest } from '../encore/api'

interface InviteLink {
  id: string
  display_name: string
  email: string | null
  expires_at: string
  status: 'waiting' | 'emailed' | 'joined' | 'expired'
  /** Set only when someone else made the link. */
  invited_by?: string | null
}

interface InviterShow {
  id: string
  artist: string
  date: string
  venue: string
  with: string[]
}

const night = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', year: 'numeric' })

const statusLabel = {
  waiting: 'Not used yet', emailed: 'Sign-up email sent', joined: 'Joined', expired: 'Expired',
}

const SHORT_LIST = 5

/** The top of Friends: one invite at a time, then everyone invited so far.
 * Every member can invite. The server limits what each one can see and cancel. */
export function InviteLinks({ scope, handle }: { scope: string; handle?: string | null }) {
  const { disabled } = useCinematicMotion()
  const client = useQueryClient()
  const [name, setName] = useState('')
  const [copied, setCopied] = useState(false)
  const key = [...encoreKey(scope), 'invite-links']
  const links = useQuery({
    queryKey: key,
    queryFn: () => previewRequest<InviteLink[]>(scope, '/invite-links'),
  })
  const attended = useQuery({
    queryKey: [...key, 'shows'],
    queryFn: () => previewRequest<InviterShow[]>(scope, '/invite-links/shows'),
  })
  // Ticks and unticks made by hand; everything else follows the name typed.
  const [choices, setChoices] = useState<Record<string, boolean>>({})
  const [showSent, setShowSent] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const together = (show: InviterShow) => show.with.some((guest) => samePerson(guest, name))
  const picked = (show: InviterShow) => choices[show.id] ?? together(show)
  const shows = Array.isArray(attended.data) ? attended.data : []
  const chosen = name.trim() ? shows.filter(picked) : []
  const listed = showAll ? shows : shows.filter((show) => show.id in choices || together(show))
  const create = useMutation({
    mutationFn: async (person: string) => ({
      person, ...await previewRequest<{ url: string }>(scope, '/invite-links', jsonWrite('POST', { display_name: person, concert_ids: chosen.map((show) => show.id) })),
    }),
    onSuccess: () => {
      setName('')
      setChoices({})
      setShowAll(false)
      setCopied(false)
      return client.invalidateQueries({ queryKey: key })
    },
  })
  const cancel = useMutation({
    mutationFn: (id: string) => previewRequest(scope, `/invite-links/${id}`, { method: 'DELETE' }),
    onSuccess: () => create.reset(),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    create.mutate(name.trim())
  }
  const ready = create.data
  const inviteAnother = () => {
    create.reset()
    setCopied(false)
  }
  const share = () => {
    if (ready) void navigator.share({ title: 'Encore', text: `${ready.person}, here is your Encore invite.`, url: ready.url }).catch(() => undefined)
  }
  const sent = links.data ?? []
  const visible = showSent ? sent : sent.slice(0, SHORT_LIST)
  const joined = sent.filter((link) => link.status === 'joined').length
  return <>
    <header className="invite-hero" data-still={disabled}>
      <StageLights />
      <div className="invite-hero-copy">
        <h1 data-view-heading tabIndex={-1}>Invite a friend to Encore</h1>
        {ready ? <div className="invite-ready">
          <label>Link for {ready.person}
            <input readOnly value={ready.url} onFocus={(event) => event.target.select()} />
          </label>
          <div className="friends-actions">
            <button className="button button-primary" type="button" autoFocus
              onClick={() => void navigator.clipboard.writeText(ready.url).then(() => setCopied(true), () => setCopied(false))}>
              {copied ? <Check size={18} aria-hidden="true" /> : <Copy size={18} aria-hidden="true" />}{copied ? 'Copied' : 'Copy link'}
            </button>
            {typeof navigator.share === 'function' ? <button className="button button-secondary" type="button" onClick={share}><Share size={18} aria-hidden="true" />Share</button> : null}
            <button className="button button-quiet" type="button" onClick={inviteAnother}>Invite someone else</button>
          </div>
          <p role="status">Send it now. It won’t be shown again.</p>
        </div> : <>
          <p>They get their own private library. You can suggest shows you went to together.</p>
          <form onSubmit={submit}>
            <div className="invite-name">
              <label>Their name<input required maxLength={80} autoComplete="off" value={name} onChange={(event) => { setName(event.target.value); setChoices({}) }} /></label>
              <button className="button button-primary" type="submit" disabled={create.isPending || !name.trim()}>{create.isPending ? 'Making…' : 'Make a link'}</button>
            </div>
            {name.trim() && shows.length ? <fieldset className="invite-shows">
              <legend>Shows you went to together</legend>
              <p>{chosen.length ? `${chosen.length} will be suggested when they sign up.` : 'Pick any to suggest when they sign up.'}</p>
              {listed.map((show) => <button type="button" key={show.id} className="invite-show" aria-pressed={picked(show)}
                onClick={() => setChoices((current) => ({ ...current, [show.id]: !picked(show) }))}>
                <span><strong>{show.artist}</strong><small>{night.format(new Date(`${show.date}T12:00:00`))} · {show.venue}</small></span>
                <i aria-hidden="true">{picked(show) ? <Check size={16} /> : null}</i>
              </button>)}
              {showAll || listed.length === shows.length ? null : <button type="button" className="button button-secondary" onClick={() => setShowAll(true)}>
                {listed.length ? 'Add another show' : `Choose from your ${shows.length} shows`}
              </button>}
            </fieldset> : null}
          </form>
        </>}
        {create.error ? <p role="alert">{create.error.message}</p> : null}
      </div>
      {/* The friend's name prints on the ticket as it is typed; a new link drops in a fresh one. */}
      <Ticket key={ready ? 'ready' : 'draft'} line={handle ? `From @${handle}` : 'Invite'} name={(ready?.person ?? name.trim()) || 'Your friend'} />
    </header>
    <section className="invite-steps" aria-label="How invites work">
      <ol>
        <li><strong>Send the link</strong><span>It works for one person and lasts seven days.</span></li>
        <li><strong>They sign up</strong><span>They use their own email and get a private library.</span></li>
        <li><strong>They add shows</strong><span>Any you suggested are ready to add.</span></li>
      </ol>
    </section>
    {sent.length || links.error || cancel.error ? <section className="invite-sent" aria-labelledby="invite-sent-title">
      <header><h2 id="invite-sent-title">Your invites</h2>{joined ? <span>{joined} joined</span> : null}</header>
      {links.error || cancel.error ? <p role="alert">{(links.error || cancel.error)?.message}</p> : null}
      <ul>
        {visible.map((link) => <li key={link.id}>
          <i aria-hidden="true">{Array.from(link.display_name.trim())[0]?.toLocaleUpperCase() ?? '?'}</i>
          <span className="invite-person"><strong>{link.display_name}</strong>
            {link.email || link.invited_by ? <small>{[link.invited_by ? `From ${link.invited_by}` : '', link.email].filter(Boolean).join(' · ')}</small> : null}</span>
          <span className="invite-status" data-status={link.status}>{link.status === 'joined' ? <Check size={15} aria-hidden="true" /> : null}{statusLabel[link.status]}</span>
          {link.status === 'joined' ? null : <button className="button button-quiet" type="button" disabled={cancel.isPending}
            onClick={() => cancel.mutate(link.id)} aria-label={`${link.status === 'expired' ? 'Remove' : 'Cancel'} link for ${link.display_name}`}>
            {link.status === 'expired' ? 'Remove' : 'Cancel'}</button>}
        </li>)}
      </ul>
      {sent.length > SHORT_LIST ? <button className="button button-quiet" type="button" aria-expanded={showSent} onClick={() => setShowSent(!showSent)}>{showSent ? 'Show fewer' : `Show all ${sent.length}`}</button> : null}
    </section> : null}
  </>
}
