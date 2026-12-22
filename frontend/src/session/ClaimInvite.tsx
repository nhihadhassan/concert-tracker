import { useState, type FormEvent } from 'react'
import { apiRequest } from '../lib/api'

export function ClaimInvite({ token }: { token: string }) {
  const [email, setEmail] = useState('')
  const [sentTo, setSentTo] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await apiRequest('/v1/invite-links/claim', { method: 'POST', body: JSON.stringify({ token, email: email.trim() }) })
      setSentTo(email.trim())
    } catch (reason) {
      setError(reason instanceof TypeError ? 'Check your connection and try again.'
        : reason instanceof Error ? reason.message : 'Try again shortly.')
    } finally {
      setBusy(false)
    }
  }
  if (sentTo) return <section className="encore-claim" role="status">
    <h1>Check your email</h1>
    <p>Open the message sent to <strong>{sentTo}</strong> to finish signing up. It lasts two days. Check spam if you don’t see it.</p>
    <button type="button" onClick={() => setSentTo('')}>Use a different email</button>
  </section>
  return <form className="encore-claim" onSubmit={(event) => void submit(event)}>
    <h1>Join Encore</h1>
    <p>Enter the email you want to sign in with. You’ll get a message there to finish signing up.</p>
    <label>Email address
      <input type="email" name="email" autoComplete="email" autoCapitalize="none" required maxLength={254}
        value={email} onChange={(event) => setEmail(event.target.value)} />
    </label>
    {error ? <p role="alert">{error}</p> : null}
    <button type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send my sign-up email'}</button>
  </form>
}
