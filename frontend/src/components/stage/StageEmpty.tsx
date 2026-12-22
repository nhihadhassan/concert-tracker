import { CalendarSearch, ChevronRight, FileUp, Plus } from 'lucide-react'
import type { MouseEvent, ReactNode } from 'react'
import { useCinematicScene } from '../../hooks/useCinematicMotion'
import { MotionToggle } from '../cinematic/CinematicMotion'
import './stage-empty.css'

/** A library with no shows yet: a blank ticket to fill in, and the other two ways to start. */
export function StageEmpty({ notices, onAdd, onNavigate }: {
  notices?: ReactNode
  onAdd: () => void
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  const { ref, playing } = useCinematicScene()
  return (
    <section className="stage-first" ref={ref} data-playing={playing} aria-labelledby="stage-first-title">
      <div className="stage-haze" aria-hidden="true" />
      <div className="stage-beam" aria-hidden="true" />
      <div className="stage-beam stage-beam-two" aria-hidden="true" />
      <div className="stage-grain" aria-hidden="true" />
      <MotionToggle />
      {notices ? <div className="stage-first-notices">{notices}</div> : null}
      <div className="stage-first-copy">
        <h1 id="stage-first-title" data-view-heading tabIndex={-1}>Your first show.</h1>
        <p>Add one you’ve been to, or one you have tickets for.</p>
      </div>
      <button type="button" className="blank-ticket" onClick={onAdd} aria-label="Add your first concert">
        <span className="blank-ticket-main">
          <span className="blank-ticket-field blank-ticket-artist"><small>Artist</small><i /></span>
          <span className="blank-ticket-field"><small>Date</small><i /></span>
          <span className="blank-ticket-field"><small>Venue</small><i /></span>
        </span>
        <span className="blank-ticket-stub"><Plus size={30} strokeWidth={2.75} aria-hidden="true" /><strong>Add</strong></span>
      </button>
      {onNavigate ? (
        <nav className="stage-first-ways" aria-label="Other ways to start">
          <a href="/?view=discover" onClick={onNavigate}>
            <CalendarSearch size={22} aria-hidden="true" />
            <span><strong>Find upcoming shows<ChevronRight size={16} aria-hidden="true" /></strong><small>Search by artist or city</small></span>
          </a>
          <a href="/?view=diary&import=1" onClick={onNavigate}>
            <FileUp size={22} aria-hidden="true" />
            <span><strong>Import past shows<ChevronRight size={16} aria-hidden="true" /></strong><small>From a CSV spreadsheet</small></span>
          </a>
        </nav>
      ) : null}
    </section>
  )
}
