import type { CSSProperties, PointerEvent, ReactNode } from 'react'
import { useCinematicMotion } from '../../hooks/useCinematicMotion'
import './show.css'

/** Deterministic scatter, so the scene is identical on every render. */
const scatter = (count: number, seed: number) => Array.from({ length: count }, (_, index) => {
  const at = (offset: number) => ((index + 1) * (seed + offset) * 0.6180339887) % 1
  return { '--x': at(1), '--y': at(7), '--s': at(13), '--d': at(19) } as CSSProperties
})

const DUST = scatter(26, 3)
const CROWD = scatter(34, 11)
const CONFETTI = scatter(70, 5)

const tilt = (event: PointerEvent<HTMLElement>) => {
  const box = event.currentTarget.getBoundingClientRect()
  if (!box.width || !box.height) return
  event.currentTarget.style.setProperty('--px', (((event.clientX - box.left) / box.width) * 2 - 1).toFixed(3))
  event.currentTarget.style.setProperty('--py', (((event.clientY - box.top) / box.height) * 2 - 1).toFixed(3))
}

/** A venue built from CSS: beams, a receding floor, dust and a crowd. Purely decorative behind its children. */
export function ShowScene({ children, burst = false }: { children: ReactNode; burst?: boolean }) {
  const { disabled } = useCinematicMotion()
  return (
    <div className="show" data-still={disabled} onPointerMove={disabled ? undefined : tilt}>
      <div className="show-set" aria-hidden="true">
        <div className="show-beams">{[0, 1, 2, 3, 4].map((beam) => <i key={beam} />)}</div>
        <div className="show-floor" />
        <div className="show-dust">{DUST.map((style, index) => <i key={index} style={style} />)}</div>
        <div className="show-crowd">{CROWD.map((style, index) => <i key={index} style={style} />)}</div>
      </div>
      {children}
      {burst && !disabled ? <div className="show-confetti" aria-hidden="true">{CONFETTI.map((style, index) => <i key={index} style={style} />)}</div> : null}
    </div>
  )
}

export function Ticket({ line, name }: { line: string; name: string }) {
  return (
    <div className="show-object" aria-hidden="true">
      <div className="ticket">
        {/* The back comes first so the front shows if a browser flattens the 3D. */}
        <div className="ticket-face ticket-back"><span className="ticket-brand">ENCORE<em>.</em></span></div>
        <div className="ticket-face">
          <div className="ticket-main">
            <span className="ticket-brand">ENCORE<em>.</em></span>
            <span className="ticket-line">{line}</span>
            <strong>{name}</strong>
          </div>
          <div className="ticket-stub"><span>Admit one</span><b /></div>
        </div>
      </div>
    </div>
  )
}

export function Record() {
  return (
    <div className="show-object" aria-hidden="true">
      <div className="deck">
        <div className="deck-disc"><span>ENCORE<em>.</em></span></div>
        <div className="deck-orbit">{[0, 1, 2, 3, 4, 5].map((card) => <i key={card} style={{ '--i': card } as CSSProperties} />)}</div>
      </div>
    </div>
  )
}

export function BackstagePass({ name, handle }: { name: string; handle: string }) {
  return (
    <div className="show-object" aria-hidden="true">
      <div className="pass">
        <i className="pass-strap" />
        <div className="pass-card">
          <span className="ticket-brand">ENCORE<em>.</em></span>
          <span className="pass-title">All access</span>
          <strong>{name}</strong>
          <span className="pass-handle">@{handle || 'yourhandle'}</span>
        </div>
      </div>
    </div>
  )
}
