import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check } from 'lucide-react'
import { apiRequest } from '../lib/api'
import { ArtistPicker } from './encore/ArtistPicker'
import { BackstagePass, Record, ShowScene, Ticket } from './show/ShowScene'
import './Welcome.css'

type Step = 'welcome' | 'show' | 'friends' | 'artists' | 'done'

/** Shows the inviter picked as ones they went to with this person. */
interface SharedShows {
  from: string
  shows: { id: string; artist: string; date: string; venue: string; image: string | null }[]
}

const night = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', year: 'numeric' })

interface WelcomeProps {
  /** Set when this account gets album suggestions, which adds the artist step. */
  scope?: string | null
  userId: string
  name: string
  /** A new account: its own library, with nothing in it yet. Read once, on the first render. */
  eligible: boolean
  friends: boolean
  /** True while the concert editor is open on top. */
  paused: boolean
  onAddShow: () => void
  /** Called after suggested shows are saved, so the library reloads. */
  onAdded?: () => void
}

const seenKey = (userId: string) => `encore-welcome:${userId}`

export function Welcome({ scope, userId, name, eligible, friends, paused, onAddShow, onAdded }: WelcomeProps) {
  const [step, setStep] = useState<Step | null>(() => eligible && !localStorage.getItem(seenKey(userId)) ? 'welcome' : null)
  const [handle, setHandle] = useState('')
  const [saved, setSaved] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const visible = step !== null && !paused
  const [shared, setShared] = useState<SharedShows | null>(null)
  const [missed, setMissed] = useState<string[]>([])
  const [picked, setPicked] = useState(0)
  const asking = step !== null

  useEffect(() => {
    if (!asking) return
    let active = true
    // Suggestions are a bonus: without them the usual first-show step appears.
    Promise.resolve(apiRequest<SharedShows>('/v1/encore/shared-shows'))
      .then((result) => { if (active && result?.shows?.length) setShared(result) })
      .catch(() => undefined)
    return () => { active = false }
  }, [asking])

  useEffect(() => {
    const element = dialog.current
    if (!visible || !element || element.open) return
    if (typeof element.showModal === 'function') element.showModal()
    else element.setAttribute('open', '')
  }, [visible])

  useEffect(() => { if (visible) heading.current?.focus() }, [step, visible])

  useEffect(() => {
    if (step !== 'friends') return
    let active = true
    apiRequest<{ handle: string | null }>('/v1/friends/profile')
      .then((profile) => { if (active) setSaved(profile.handle) })
      .catch(() => undefined)
    return () => { active = false }
  }, [step])

  if (!visible) return null

  const steps: Step[] = ['welcome', 'show', ...(friends ? ['friends' as const] : []), ...(scope ? ['artists' as const] : [])]
  const remember = () => localStorage.setItem(seenKey(userId), '1')
  const finish = () => {
    remember()
    setStep(null)
  }
  const celebrate = () => {
    remember()
    setStep('done')
  }
  const afterFriends = () => scope ? setStep('artists') : celebrate()
  const afterShow = () => friends ? setStep('friends') : afterFriends()
  const first = name.split(' ')[0]
  const chosen = shared?.shows.filter((show) => !missed.includes(show.id)) ?? []
  const suggesting = step === 'show' && shared !== null
  const wide = suggesting || step === 'artists'

  const addShared = async () => {
    setBusy(true)
    setError('')
    try {
      await apiRequest('/v1/encore/shared-shows', { method: 'POST', body: JSON.stringify({ ids: chosen.map((show) => show.id) }) })
      setShared(null)
      onAdded?.()
      afterShow()
    } catch {
      setError('Couldn’t add those shows. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const saveHandle = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await apiRequest('/v1/friends/profile', { method: 'PUT', body: JSON.stringify({ handle }) })
      afterFriends()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save that handle.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog ref={dialog} className="welcome" aria-labelledby="welcome-title" onCancel={(event) => { event.preventDefault(); finish() }}>
      <ShowScene burst={step === 'done'}>
        <div className="welcome-stage" data-list={wide || undefined} data-wall={step === 'artists' || undefined}>
          {step === 'done' ? null : <p className="welcome-count">{steps.indexOf(step) + 1} of {steps.length}<span aria-hidden="true">{steps.map((item) => <i key={item} data-on={steps.indexOf(item) <= steps.indexOf(step)} />)}</span></p>}
          {wide ? null : <div className="welcome-prop" key={`prop-${step}`}>
            {step === 'show' ? <Record /> : step === 'friends' ? <BackstagePass name={name} handle={saved ?? handle} /> : <Ticket line={step === 'done' ? 'Doors are open' : 'Your ticket in'} name={first} />}
          </div>}
          <div className="welcome-body" key={`${step}-${suggesting}`}>
            {step === 'welcome' ? <>
              <h2 id="welcome-title" ref={heading} tabIndex={-1}>Welcome,<br />{first}.</h2>
              <p>Encore keeps the concerts you’ve seen, the ones coming up and the albums you’ve rated.</p>
              <p>Your library is private. Friends only see what you share.</p>
              <div className="welcome-actions">
                <button type="button" className="welcome-primary" onClick={() => setStep('show')}>Get started</button>
                <button type="button" onClick={finish}>Skip</button>
              </div>
            </> : suggesting ? <>
              <h2 id="welcome-title" ref={heading} tabIndex={-1}>You were<br />there.</h2>
              <p>{shared.from.split(' ')[0]} says you went to {shared.shows.length === 1 ? 'this one' : 'these'} together. Untick any you missed.</p>
              <ul className="welcome-shows">
                {shared.shows.map((show) => <li key={show.id}>
                  <button type="button" aria-pressed={!missed.includes(show.id)} onClick={() => setMissed((current) => current.includes(show.id) ? current.filter((id) => id !== show.id) : [...current, show.id])}>
                    {show.image ? <img src={show.image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="welcome-show-blank" aria-hidden="true" />}
                    <span><strong>{show.artist}</strong><small>{night.format(new Date(`${show.date}T12:00:00`))} · {show.venue}</small></span>
                    <i aria-hidden="true">{missed.includes(show.id) ? null : <Check size={16} />}</i>
                  </button>
                </li>)}
              </ul>
              {error ? <p className="welcome-error" role="alert">{error}</p> : null}
              <div className="welcome-actions">
                <button type="button" className="welcome-primary" disabled={busy || !chosen.length} onClick={() => void addShared()}>{busy ? 'Adding…' : `Add ${chosen.length === 1 ? '1 show' : `${chosen.length} shows`}`}</button>
                <button type="button" disabled={busy} onClick={() => { setShared(null); setError('') }}>Not now</button>
              </div>
            </> : step === 'show' ? <>
              <h2 id="welcome-title" ref={heading} tabIndex={-1}>Your first<br />show.</h2>
              <p>Add one you’ve been to, or one you have tickets for. An artist and a date is a good start.</p>
              <div className="welcome-actions">
                <button type="button" className="welcome-primary" onClick={() => { afterShow(); onAddShow() }}>Add a show</button>
                <button type="button" onClick={afterShow}>Not now</button>
              </div>
            </> : step === 'friends' ? <form onSubmit={(event) => void saveHandle(event)}>
              <h2 id="welcome-title" ref={heading} tabIndex={-1}>Find your<br />friends.</h2>
              {saved ? <p>Your handle is <strong>@{saved}</strong>.</p> : <>
                <p>Pick a handle and give it to friends so they can send you a request.</p>
                <label>Your handle<input required pattern="[a-z0-9_]{3,24}" title="3 to 24 letters, numbers or underscores" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={24} value={handle} onChange={(event) => setHandle(event.target.value.toLowerCase())} /></label>
              </>}
              {error ? <p className="welcome-error" role="alert">{error}</p> : null}
              <div className="welcome-actions">
                {saved
                  ? <button type="button" className="welcome-primary" onClick={afterFriends}>{scope ? 'Next' : 'Done'}</button>
                  : <><button type="submit" className="welcome-primary" disabled={busy}>{scope ? 'Save handle' : 'Save and finish'}</button><button type="button" onClick={afterFriends}>Skip</button></>}
              </div>
            </form> : step === 'artists' && scope ? <ArtistPicker scope={scope} onDone={(count) => { setPicked(count ?? 0); celebrate() }} heading={(counter) => <>
              <h2 id="welcome-title" ref={heading} tabIndex={-1}>Who do you<br />listen to?</h2>
              <p>Tap an artist and similar ones slide in. {counter}</p>
            </>} /> : <>
              <h2 id="welcome-title" ref={heading} tabIndex={-1}>You’re in.</h2>
              {picked ? <p>Your first albums are waiting.</p> : null}
              <p>Questions or ideas? Use the chat button in the bottom corner.</p>
              <div className="welcome-actions">
                <button type="button" className="welcome-primary" onClick={finish}>Open Encore</button>
                {picked ? <a href="/?view=albums" onClick={remember}>See your albums</a> : null}
              </div>
            </>}
          </div>
        </div>
      </ShowScene>
    </dialog>
  )
}
