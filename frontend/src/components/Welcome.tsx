import { useEffect, useRef, useState, type FormEvent } from 'react'
import { apiRequest } from '../lib/api'
import { BackstagePass, Record, ShowScene, Ticket } from './show/ShowScene'
import './Welcome.css'

type Step = 'welcome' | 'show' | 'friends' | 'done'

interface WelcomeProps {
  userId: string
  name: string
  /** A new account: its own library, with nothing in it yet. Read once, on the first render. */
  eligible: boolean
  friends: boolean
  /** True while the concert editor is open on top. */
  paused: boolean
  onAddShow: () => void
}

const seenKey = (userId: string) => `encore-welcome:${userId}`

export function Welcome({ userId, name, eligible, friends, paused, onAddShow }: WelcomeProps) {
  const [step, setStep] = useState<Step | null>(() => eligible && !localStorage.getItem(seenKey(userId)) ? 'welcome' : null)
  const [handle, setHandle] = useState('')
  const [saved, setSaved] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const visible = step !== null && !paused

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

  const steps: Step[] = friends ? ['welcome', 'show', 'friends'] : ['welcome', 'show']
  const remember = () => localStorage.setItem(seenKey(userId), '1')
  const finish = () => {
    remember()
    setStep(null)
  }
  const celebrate = () => {
    remember()
    setStep('done')
  }
  const afterShow = () => friends ? setStep('friends') : celebrate()
  const first = name.split(' ')[0]

  const saveHandle = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await apiRequest('/v1/friends/profile', { method: 'PUT', body: JSON.stringify({ handle }) })
      celebrate()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save that handle.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog ref={dialog} className="welcome" aria-labelledby="welcome-title" onCancel={(event) => { event.preventDefault(); finish() }}>
      <ShowScene burst={step === 'done'}>
        <div className="welcome-stage">
          {step === 'done' ? null : <p className="welcome-count">{steps.indexOf(step) + 1} of {steps.length}<span aria-hidden="true">{steps.map((item) => <i key={item} data-on={steps.indexOf(item) <= steps.indexOf(step)} />)}</span></p>}
          <div className="welcome-prop" key={`prop-${step}`}>
            {step === 'show' ? <Record /> : step === 'friends' ? <BackstagePass name={name} handle={saved ?? handle} /> : <Ticket line={step === 'done' ? 'Doors are open' : 'Your ticket in'} name={first} />}
          </div>
          <div className="welcome-body" key={step}>
            {step === 'welcome' ? <>
              <h2 id="welcome-title" ref={heading} tabIndex={-1}>Welcome,<br />{first}.</h2>
              <p>Encore keeps the concerts you’ve seen, the ones coming up and the albums you’ve rated.</p>
              <p>Your library is private. Friends only see what you share.</p>
              <div className="welcome-actions">
                <button type="button" className="welcome-primary" onClick={() => setStep('show')}>Get started</button>
                <button type="button" onClick={finish}>Skip</button>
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
                  ? <button type="button" className="welcome-primary" onClick={celebrate}>Done</button>
                  : <><button type="submit" className="welcome-primary" disabled={busy}>Save and finish</button><button type="button" onClick={celebrate}>Skip</button></>}
              </div>
            </form> : <>
              <h2 id="welcome-title" ref={heading} tabIndex={-1}>You’re in.</h2>
              <p>Questions or ideas? Use the chat button in the bottom corner.</p>
              <div className="welcome-actions">
                <button type="button" className="welcome-primary" onClick={finish}>Open Encore</button>
              </div>
            </>}
          </div>
        </div>
      </ShowScene>
    </dialog>
  )
}
