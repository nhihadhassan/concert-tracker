import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { samePerson } from '../../lib/guests'
import { encoreKey, jsonWrite, previewRequest } from '../encore/api'

interface InviteLink {
  id: string
  display_name: string
  email: string | null
  expires_at: string
  status: 'waiting' | 'emailed' | 'joined' | 'expired'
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

/** Shown only to the person who runs Encore. The server checks again on every request. */
export function InviteLinks({ scope }: { scope: string }) {
  const client = useQueryClient()
  const [name, setName] = useState('')
  const [copied, setCopied] = useState(false)
  const key = [...encoreKey(scope), 'invite-links']
  const access = useQuery({
    queryKey: [...encoreKey(scope), 'moderation-access'],
    queryFn: () => previewRequest<{ allowed: boolean }>(scope, '/moderation/access'),
  })
  const links = useQuery({
    queryKey: key, enabled: Boolean(access.data?.allowed),
    queryFn: () => previewRequest<InviteLink[]>(scope, '/invite-links'),
  })
  const attended = useQuery({
    queryKey: [...key, 'shows'], enabled: Boolean(access.data?.allowed),
    queryFn: () => previewRequest<InviterShow[]>(scope, '/invite-links/shows'),
  })
  // Ticks and unticks made by hand; everything else follows the name typed.
  const [choices, setChoices] = useState<Record<string, boolean>>({})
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
  if (!access.data?.allowed) return null
  const submit = (event: FormEvent) => {
    event.preventDefault()
    create.mutate(name.trim())
  }
  const error = links.error || create.error || cancel.error
  return <section className="friends-panel" aria-labelledby="invite-links-title">
    <h2 id="invite-links-title">Invite someone to Encore</h2>
    <p>Each link is for one person and lasts seven days. They enter their own email and get their own private library.</p>
    <form onSubmit={submit}>
      <label>Their name<input required maxLength={80} value={name} onChange={(event) => { setName(event.target.value); setChoices({}) }} /></label>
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
      <button className="button button-primary" type="submit" disabled={create.isPending || !name.trim()}>Make a link</button>
    </form>
    {error ? <p role="alert">{error.message}</p> : null}
    {create.data ? <div className="invite-link-ready">
      <label>Link for {create.data.person}
        <input readOnly value={create.data.url} onFocus={(event) => event.target.select()} />
      </label>
      <button className="button button-secondary" type="button"
        onClick={() => void navigator.clipboard.writeText(create.data.url).then(() => setCopied(true), () => setCopied(false))}>
        {copied ? 'Copied' : 'Copy link'}
      </button>
      <p role="status">Send it now. It won’t be shown again.</p>
    </div> : null}
    {links.data?.length ? <ul className="friends-connections invite-links">
      {links.data.map((link) => <li key={link.id}>
        <span>{link.display_name} <small>{link.email ? `${link.email} · ` : ''}{statusLabel[link.status]}</small></span>
        {link.status === 'joined' ? null : <button className="button button-secondary" type="button" disabled={cancel.isPending}
          onClick={() => cancel.mutate(link.id)} aria-label={`${link.status === 'expired' ? 'Remove' : 'Cancel'} link for ${link.display_name}`}>
          {link.status === 'expired' ? 'Remove' : 'Cancel'}</button>}
      </li>)}
    </ul> : null}
  </section>
}
