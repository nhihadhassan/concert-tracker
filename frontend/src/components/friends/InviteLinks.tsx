import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { encoreKey, jsonWrite, previewRequest } from '../encore/api'

interface InviteLink {
  id: string
  display_name: string
  email: string | null
  expires_at: string
  status: 'waiting' | 'emailed' | 'joined' | 'expired'
}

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
  const create = useMutation({
    mutationFn: async (person: string) => ({
      person, ...await previewRequest<{ url: string }>(scope, '/invite-links', jsonWrite('POST', { display_name: person })),
    }),
    onSuccess: () => {
      setName('')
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
    <p>Each link is for one person and lasts seven days. They enter their own email and start with an empty library.</p>
    <form onSubmit={submit}>
      <label>Their name<input required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} /></label>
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
