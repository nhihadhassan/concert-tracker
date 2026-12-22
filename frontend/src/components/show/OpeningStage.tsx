import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { useCinematicMotion } from '../../hooks/useCinematicMotion'
import { Ticket } from './ShowScene'
import './opening.css'

// Long enough that a normal slow connection never sees it.
const SLOW_MS = 8_000

// Several loading steps mount this in turn. Sharing one clock keeps the ticket moving through all of them.
let started = 0
let ended = -Infinity
let mounted = 0
const elapsed = () => {
  const now = performance.now()
  if (!mounted && now - ended > 1_000) started = now
  return now - started
}

/** Two house lights over an empty stage, shared by the loading and blocked screens. */
export function StageLights() {
  return <div className="stage-lights" aria-hidden="true"><i /><i /></div>
}

/** Encore opening: the ticket from sign-in being scanned at the door. */
export function OpeningStage({ label, children }: { label: string; children?: ReactNode }) {
  const { disabled } = useCinematicMotion()
  const [since] = useState(elapsed)
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    mounted += 1
    return () => {
      mounted -= 1
      ended = performance.now()
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS)
    return () => window.clearTimeout(timer)
  }, [])

  return (
    <div className="opening" data-still={disabled} style={{ '--since': `${-Math.round(since)}ms` } as CSSProperties}>
      <StageLights />
      {children}
      <Ticket line="Now opening" name="Library" />
      <div className="opening-status" role="status">
        <span className="sr-only">{label}</span>
        {slow ? <>
          <p>This is taking longer than usual.</p>
          <button type="button" className="show-button" onClick={() => window.location.reload()}>Reload</button>
        </> : null}
      </div>
    </div>
  )
}
