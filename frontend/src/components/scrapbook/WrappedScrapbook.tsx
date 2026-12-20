import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, Disc3, MapPin, Pencil, Printer, Ticket } from 'lucide-react'
import type { Concert } from '../../types'
import { resizeArtwork } from '../../lib/artwork'
import { buildConcertStory } from '../../lib/concertInsights'
import { stageDate } from '../stage/stageDate'
import { Dropdown } from '../Dropdown'
import { ScrapbookEditor } from './ScrapbookEditor'
import { buildScrapbook, emptyScrapbook, profileFields, readScrapbook, type ScrapbookDetails } from './scrapbookData'
import './scrapbook.css'

const chapters = ['Cover', 'Passport', 'Artists', 'Venues', 'Surprise songs', 'Busiest month', 'Postcard']
const shortDate = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric' })
const monthDate = new Intl.DateTimeFormat('en-CA', { month: 'long' })
const atNoon = (date: string) => new Date(`${date}T12:00:00`)
const plural = (count: number, singular: string, multiple = `${singular}s`) => count === 1 ? singular : multiple

function ScrapImage({ source, fallback, size = 480 }: { source?: string; fallback: ReactNode; size?: number }) {
  const [failed, setFailed] = useState<string>()
  return source && source !== failed
    ? <img src={resizeArtwork(source, size)} alt="" decoding="async" onError={() => setFailed(source)} />
    : <span className="scrap-image-placeholder" aria-hidden="true">{fallback}</span>
}

function ArtistGrid({ artists }: { artists: { name: string; image?: string }[] }) {
  return <ul className="scrap-artist-grid">{artists.map((artist) => <li key={artist.name}>
    <div><ScrapImage source={artist.image} fallback={<Disc3 />} /></div>
    <span>{artist.name}</span>
  </li>)}</ul>
}

function ScrapbookYear({ concerts, archive, year, memberName, storageKey, onBack }: {
  concerts: Concert[]
  archive: Concert[]
  year: number
  memberName: string
  storageKey: string
  onBack: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  const [details, setDetails] = useState<ScrapbookDetails>(emptyScrapbook)
  const [loading, setLoading] = useState(true)
  const [storageError, setStorageError] = useState(false)
  const [active, setActive] = useState(0)
  const [editing, setEditing] = useState(false)
  const [printStatus, setPrintStatus] = useState('')
  const editButton = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    void readScrapbook(storageKey).then((saved) => {
      if (!cancelled) setDetails(saved)
    }).catch(() => {
      if (!cancelled) setStorageError(true)
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [storageKey])

  const story = buildScrapbook(concerts, details, archive)
  const name = details.profile.name?.trim() || memberName
  const first = name.trim().split(/\s+/)[0]
  const coverArt = concerts.filter((concert) => concert.image)
  const portrait = details.photos.portrait

  function closeEditor() {
    setEditing(false)
    editButton.current?.focus()
  }

  async function print() {
    setPrintStatus('Preparing scrapbook…')
    // Decode the visible and print-only images before opening the print dialog.
    const photos = Array.from(content.current?.querySelectorAll('img') ?? [])
    let timeout: number | undefined
    await Promise.race([
      Promise.allSettled(photos.map((photo) => photo.decode())),
      new Promise<void>((resolve) => { timeout = window.setTimeout(resolve, 2500) }),
    ])
    window.clearTimeout(timeout)
    if (!content.current) return
    setPrintStatus('')
    window.print()
  }

  const page = (index: number, kind: string, body: ReactNode) => (
    <section className={`scrap-page scrap-${kind}`} data-active={active === index} aria-labelledby={`scrap-chapter-${index}`}>
      {body}
    </section>
  )

  return <>
    <div className="scrap-actions">
      <a href="/?view=wrapped" onClick={onBack}><ArrowLeft size={16} /> Wrapped</a>
      <button ref={editButton} type="button" aria-expanded={editing} disabled={loading} onClick={() => editing ? closeEditor() : setEditing(true)}>
        <Pencil size={15} /> {editing ? 'Close editor' : 'Personalize'}
      </button>
      <button type="button" disabled={loading || Boolean(printStatus)} onClick={() => void print()}><Printer size={16} /> Print or save PDF</button>
    </div>
    {printStatus && <p className="scrap-status" role="status">{printStatus}</p>}
    {storageError && <p className="scrap-status" role="status">Saved scrapbook details are unavailable in this browser.</p>}
    {editing && <ScrapbookEditor storageKey={storageKey} details={details} story={story} memberName={memberName} onSave={(saved) => {
      setDetails(saved)
      setStorageError(false)
      closeEditor()
    }} />}
    <div className="scrap-navigation">
      <nav aria-label="Scrapbook chapters">
        {chapters.map((chapter, index) => <button type="button" key={chapter}
          aria-current={active === index ? 'step' : undefined} onClick={() => setActive(index)}>{chapter}</button>)}
      </nav>
      <div className="scrap-pager">
        <button type="button" aria-label="Previous chapter" disabled={active === 0} onClick={() => setActive(active - 1)}><ChevronLeft size={20} /></button>
        <span aria-live="polite">{active + 1} / {chapters.length}</span>
        <button type="button" aria-label="Next chapter" disabled={active === chapters.length - 1} onClick={() => setActive(active + 1)}><ChevronRight size={20} /></button>
      </div>
    </div>
    <div className="scrap-book" ref={content}>
      {page(0, 'cover', <>
        <div className="scrap-cover-art">
          {Array.from({ length: 4 }, (_, index) => <div key={index}>
            <ScrapImage source={details.photos[`cover-${index}`] || coverArt[index]?.image || undefined} size={640} fallback={<Ticket />} />
          </div>)}
          <div className="scrap-ticket">
            <span>{first}’s</span>
            <h2 id="scrap-chapter-0">Concert<br />Wrapped</h2>
            <em>{year}</em>
          </div>
        </div>
        <div className="scrap-itinerary">
          <h3>The concert log</h3>
          {story.events.length ? <ol>{story.events.map(({ concert, venue, endDate, festival }) => (
            <li key={concert.id}>
              <span><time dateTime={concert.date}>{shortDate.format(atNoon(concert.date))}</time>
                {endDate && endDate !== concert.date && <>–<time dateTime={endDate}>{shortDate.format(atNoon(endDate))}</time></>}
              </span>
              <strong>{concert.artist}{festival && <small className="scrap-festival-label">Festival</small>}</strong>
              <small>{venue || 'Venue not added'}</small>
            </li>
          ))}</ol> : <p>No attended concerts in {year}.</p>}
        </div>
      </>)}

      {page(1, 'passport', <>
        <div className="scrap-passport-photo">
          <ScrapImage source={portrait || coverArt[0]?.image || undefined} size={640} fallback={<Ticket />} />
          <span className="scrap-entry-stamp" aria-hidden="true">Encore<br />{year}</span>
        </div>
        <div className="scrap-passport-paper">
          <h2 id="scrap-chapter-1">Concert passport</h2>
          <div className="scrap-passport-details">
            <div className="scrap-id-photo"><ScrapImage source={portrait} fallback={<Ticket />} /></div>
            <dl>
              <div><dt>Name</dt><dd>{name}</dd></div>
              <div><dt>Recap</dt><dd>{year}</dd></div>
              {profileFields.filter(([key]) => key !== 'name' && details.profile[key]?.trim()).map(([key, label]) => (
                <div key={key} className={key === 'signature' ? 'scrap-signature' : undefined}><dt>{label}</dt><dd>{details.profile[key].trim()}</dd></div>
              ))}
            </dl>
          </div>
        </div>
      </>)}

      {page(2, 'artists', <>
        <header className="scrap-chapter-heading">
          <h2 id="scrap-chapter-2">Artists seen live</h2>
          <p><strong>{story.artists.length}</strong> {plural(story.artists.length, 'artist')}</p>
        </header>
        {story.artists.length ? <ArtistGrid artists={story.artists} /> : <p className="scrap-empty">No performers logged.</p>}
      </>)}

      {page(3, 'venues', <>
        <header className="scrap-chapter-heading">
          <h2 id="scrap-chapter-3">Venues visited</h2>
          <p><strong>{story.venues.length}</strong> {plural(story.venues.length, 'venue')}</p>
        </header>
        {story.venues.length ? <ul className="scrap-venue-grid">{story.venues.map((venue) => <li key={venue.key}>
          <div>
            <ScrapImage source={details.photos[`venue-${venue.key}`]} fallback={<MapPin />} />
            <span className="scrap-visit-count" aria-label={`${venue.count} ${plural(venue.count, 'visit')}`}>×{venue.count}</span>
          </div>
          <strong>{venue.name}</strong>
          {venue.city && <small>{venue.city}</small>}
        </li>)}</ul> : <p className="scrap-empty">No venues logged.</p>}
      </>)}

      {page(4, 'songs', <>
        <header className="scrap-chapter-heading"><h2 id="scrap-chapter-4">Surprise songs</h2><p>Heard live in {year}</p></header>
        {story.songs.length ? <ol className="scrap-song-stack">{story.songs.map((song, index) => (
          <li key={`${song.concertId}-${index}`}><span>{String(index + 1).padStart(2, '0')}</span><strong>{song.title}</strong><em>{song.artist}</em></li>
        ))}</ol> : <p className="scrap-empty">No surprise songs logged. Add them under Personalize.</p>}
      </>)}

      {page(5, 'month', <>
        <header className="scrap-chapter-heading">
          <h2 id="scrap-chapter-5">{story.peak ? monthDate.format(atNoon(`${story.peak.date}-01`)) : 'Busiest month'}</h2>
          {story.peak && <p>Busiest month · <strong>{story.peak.artists.length}</strong> {plural(story.peak.artists.length, 'artist')} seen live</p>}
        </header>
        {story.peak?.artists.length ? <ArtistGrid artists={story.peak.artists} /> : <p className="scrap-empty">No performers logged for this chapter.</p>}
      </>)}

      {page(6, 'postcard', <>
        <div className="scrap-postcard-paper">
          <h2 id="scrap-chapter-6">Postcard</h2>
          <div className="scrap-postcard-content">
            <dl>
              <div><dt>{plural(story.shows, 'Show')}</dt><dd>{story.shows}</dd></div>
              <div><dt>{plural(story.festivals, 'Festival')}</dt><dd>{story.festivals}</dd></div>
              <div><dt>{plural(story.cities.length, 'City', 'Cities')} logged</dt><dd>{story.cities.length}</dd></div>
            </dl>
            <div className="scrap-postcard-note">
              <span className="scrap-postmark" aria-hidden="true"><Ticket /></span>
              <p>See you in {year + 1}.</p>
              {story.cities.length > 0 && <small>{story.cities.join(' · ')}</small>}
              {story.missingCities > 0 && <small>{story.missingCities} {plural(story.missingCities, 'event')} missing city details</small>}
            </div>
          </div>
        </div>
        <div className="scrap-photo-strip" aria-hidden="true">
          {[portrait || details.photos['cover-0'] || coverArt[0]?.image, details.photos['cover-1'] || coverArt[1]?.image, details.photos['cover-2'] || coverArt[2]?.image].map((source, index) => (
            <ScrapImage key={index} source={source || undefined} fallback={<Ticket />} size={240} />
          ))}
        </div>
      </>)}
    </div>
    <div className="scrap-footer" aria-label="Recap period">{year} · {concerts.length ? `${stageDate(concerts[0].date)} – ${stageDate(concerts[concerts.length - 1].date)}` : 'No attended events'}</div>
  </>
}

export function WrappedScrapbook({ concerts, memberId, memberName, onBack }: {
  concerts: Concert[]
  memberId: string
  memberName: string
  onBack: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  const currentYear = new Date().getFullYear()
  const personalConcerts = concerts.filter((concert) => {
    const attendee = concert.attendees.find((entry) => entry.user_id === memberId)
    return !attendee || attendee.attendance_status === 'Attended'
  })
  const { attended } = buildConcertStory(personalConcerts, 'all')
  const years = [...new Set([currentYear, ...attended.map((concert) => Number(concert.date.slice(0, 4)))])].sort((a, b) => b - a)
  const [selectedYear, setSelectedYear] = useState<number>()
  const year = selectedYear && years.includes(selectedYear) ? selectedYear : currentYear
  const storageKey = JSON.stringify([memberId, year])

  return <main className="scrapbook">
    <header className="scrap-topline">
      <h1 data-view-heading tabIndex={-1}>Wrapped Scrapbook</h1>
      <Dropdown label="Scrapbook year" value={String(year)} onChange={(value) => setSelectedYear(Number(value))}
        options={years.map((value) => ({ value: String(value), label: String(value) }))} />
    </header>
    <ScrapbookYear key={storageKey} storageKey={storageKey} year={year} memberName={memberName} onBack={onBack}
      archive={attended} concerts={attended.filter((concert) => concert.date.startsWith(`${year}-`))} />
  </main>
}
