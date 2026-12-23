import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ApiError, apiRequest } from '../../lib/api'
import { Dropdown } from '../Dropdown'
import type { Detail, Lookup, Preview, PreviewRow, RowChange } from './importTypes'

type Save = (changes: RowChange[]) => Promise<boolean>
const SHOWN = 20
/** One press never uses up the day's searches for everyone. */
const LOOKUPS_PER_PRESS = 100
const LOOKUP_GAP_MS = 700
const BUSY_WAIT_MS = 10_000
const BUSY_RETRIES = 7
const labels: Record<Detail, string> = { artist: 'Artist', date: 'Date', venue: 'Venue' }

const formatDate = (value: string) => new Date(`${value}T12:00:00`)
  .toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' })

const canLookUp = (row: PreviewRow) => Boolean(row.artist && (row.date || row.venue || row.hint.year))

/** Only the details the row is missing, so nothing the file already says is replaced. */
function changeFrom(row: PreviewRow, show: Lookup['results'][number]): RowChange {
  return {
    source_row: row.source_row,
    ...(row.needs.includes('date') ? { date: show.date } : {}),
    ...(row.needs.includes('venue') ? { venue: show.venue } : {}),
    ...(!row.tour && show.tour ? { tour: show.tour } : {}),
  }
}

/** What the notes said, so a misreading is easy to spot. */
export function OriginalLines({ row }: { row: PreviewRow }) {
  if (!row.source_text) return null
  return <blockquote className="history-import-original"><span className="sr-only">You wrote: </span>{row.source_text}</blockquote>
}

export function EditRow({ row, busy, onSave }: { row: PreviewRow; busy: boolean; onSave: Save }) {
  const [open, setOpen] = useState(false)
  const [values, setValues] = useState({ artist: row.artist, date: row.date ?? '', venue: row.venue })
  const name = row.artist || `row ${row.source_row}`
  if (row.match === 'skipped') return (
    <button className="button button-quiet" type="button" disabled={busy} aria-label={`Put back ${name}`}
      onClick={() => void onSave([{ source_row: row.source_row, skip: false }])}>Put back</button>
  )
  if (!open) return (
    <div className="history-import-actions">
      <button className="button button-quiet" type="button" aria-label={`Edit ${name}`} onClick={() => {
        setValues({ artist: row.artist, date: row.date ?? '', venue: row.venue })
        setOpen(true)
      }}>Edit</button>
      <button className="button button-quiet" type="button" disabled={busy} aria-label={`Leave out ${name}`}
        onClick={() => void onSave([{ source_row: row.source_row, skip: true }])}>Leave out</button>
    </div>
  )
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (await onSave([{ source_row: row.source_row, ...values }])) setOpen(false)
  }
  return (
    <form className="history-import-fix-fields" aria-label={`Edit ${name}`} onSubmit={(event) => void submit(event)}>
      {(['artist', 'date', 'venue'] as const).map((field) => (
        <label key={field}>{labels[field]}
          <input type={field === 'date' ? 'date' : 'text'} required value={values[field]} min={field === 'date' ? '1900-01-01' : undefined}
            maxLength={field === 'date' ? undefined : field === 'artist' ? 200 : 300}
            onChange={(event) => setValues((now) => ({ ...now, [field]: event.target.value }))} />
        </label>
      ))}
      <button className="button button-secondary" type="submit" disabled={busy}>Save</button>
      <button className="button button-quiet" type="button" onClick={() => setOpen(false)}>Cancel</button>
    </form>
  )
}

function FixRow({ row, lookup, busy, venueList, onSave }: {
  row: PreviewRow
  lookup?: Lookup
  busy: boolean
  venueList: string
  onSave: Save
}) {
  const [typed, setTyped] = useState<Partial<Record<Detail, string>>>({})
  const [picked, setPicked] = useState<number | null>(null)
  const index = picked ?? (lookup?.clear ? 0 : -1)
  const show = lookup?.results[index]
  const suggested = show ? changeFrom(row, show) : null
  const value = (need: Detail) => typed[need] ?? suggested?.[need] ?? ''
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const change: RowChange = { source_row: row.source_row }
    for (const need of row.needs) if (value(need).trim()) change[need] = value(need).trim()
    // The tour belongs to the suggested show, so it goes only with that show unchanged.
    if (suggested?.tour && row.needs.every((need) => value(need) === suggested[need])) change.tour = suggested.tour
    void onSave([change])
  }
  const known = [row.date ? formatDate(row.date) : null, row.venue].filter(Boolean).join(' · ')
  return (
    <li>
      <form onSubmit={submit} aria-label={`Row ${row.source_row}: ${row.artist || 'no artist'}`}>
        <div className="history-import-fix-title">
          <strong>{row.artist || `Row ${row.source_row}`}</strong>
          <span>{known}{!row.date && row.date_text && !row.source_text ? `${known ? ' · ' : ''}Your file says “${row.date_text}”` : ''}</span>
        </div>
        <OriginalLines row={row} />
        {lookup && !lookup.results.length ? <p>No match on setlist.fm. Type it in below.</p> : null}
        {lookup && lookup.results.length > 0 ? (
          <div className="history-import-fix-choice">
            <span>{lookup.clear ? 'One match on setlist.fm' : `Pick the show you went to${lookup.more ? '. Not every show is listed' : ''}`}</span>
            <Dropdown label="Shows on setlist.fm" value={String(index)}
              onChange={(next) => { setPicked(Number(next)); setTyped({}) }}
              options={[{ value: '-1', label: 'Choose a show' }, ...lookup.results.map((item, position) => ({
                value: String(position), label: `${formatDate(item.date)} · ${item.venue}`,
              }))]} />
          </div>
        ) : null}
        <div className="history-import-fix-fields">
          {row.needs.map((need) => (
            <label key={need}>{labels[need]}
              <input type={need === 'date' ? 'date' : 'text'} value={value(need)} min={need === 'date' ? '1900-01-01' : undefined}
                maxLength={need === 'date' ? undefined : need === 'artist' ? 200 : 300} list={need === 'venue' ? venueList : undefined}
                onChange={(event) => setTyped((now) => ({ ...now, [need]: event.target.value }))} />
            </label>
          ))}
          <button className="button button-secondary" type="submit" disabled={busy || !row.needs.some((need) => value(need).trim())}>Save</button>
          {row.needs.length === 1 && row.needs[0] === 'venue' ? (
            <button className="button button-quiet" type="button" disabled={busy}
              onClick={() => void onSave([{ source_row: row.source_row, venue: 'Venue unknown' }])}>I don’t know the venue</button>
          ) : null}
          <button className="button button-quiet" type="button" disabled={busy} aria-label={`Leave out ${row.artist || `row ${row.source_row}`}`}
            onClick={() => void onSave([{ source_row: row.source_row, skip: true }])}>Leave out</button>
        </div>
      </form>
    </li>
  )
}

export function MissingDetails({ preview, scope, busy, onSave }: {
  preview: Preview
  scope: string
  busy: boolean
  onSave: Save
}) {
  const [found, setFound] = useState<Record<number, Lookup>>({})
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [note, setNote] = useState('')
  const [shown, setShown] = useState(SHOWN)
  const run = useRef(0)
  useEffect(() => () => { run.current += 1 }, [])
  const rows = preview.rows.filter((row) => row.match === 'needs')
  const waiting = rows.filter((row) => canLookUp(row) && !found[row.source_row])
  const clear = rows.filter((row) => found[row.source_row]?.clear)
  if (!rows.length) return null

  const lookUp = async () => {
    const mine = ++run.current
    const batch = waiting.slice(0, LOOKUPS_PER_PRESS)
    const pause = (time: number) => new Promise((done) => window.setTimeout(done, time))
    setNote('')
    let retries = 0
    for (let index = 0; index < batch.length;) {
      const { source_row } = batch[index]
      setProgress({ done: index, total: batch.length })
      try {
        const result = await apiRequest<Lookup>('/v1/encore/import/lookup', {
          method: 'POST',
          body: JSON.stringify({ import_id: preview.import_id, source_row }),
        }, undefined, scope)
        if (mine !== run.current) return
        setFound((now) => ({ ...now, [source_row]: result }))
        index += 1
        retries = 0
        if (index < batch.length) await pause(LOOKUP_GAP_MS)
      } catch (cause) {
        if (mine !== run.current) return
        if (cause instanceof ApiError && cause.status === 429 && retries < BUSY_RETRIES) {
          retries += 1
          await pause(BUSY_WAIT_MS)
        } else {
          setNote(cause instanceof ApiError && cause.status === 429
            ? 'The show lookup is busy. Try again later, or type the details in.'
            : cause instanceof Error ? cause.message : 'The lookup stopped. Try again.')
          break
        }
      }
      if (mine !== run.current) return
    }
    setProgress(null)
  }
  const stop = () => { run.current += 1; setProgress(null) }

  return (
    <section className="history-import-fixes" aria-labelledby="import-needs-title">
      <h4 id="import-needs-title">{rows.length} {rows.length === 1 ? 'show needs' : 'shows need'} a detail</h4>
      <p>These won’t be added until they have an artist, a date and a venue.</p>
      <div className="history-import-actions">
        {progress ? (
          <><span role="status">Looking up {progress.done + 1} of {progress.total}…</span>
            <button className="button button-secondary" type="button" onClick={stop}>Stop</button></>
        ) : preview.lookup_available && waiting.length ? (
          <button className="button button-primary" type="button" onClick={() => void lookUp()}>
            Look up {waiting.length > LOOKUPS_PER_PRESS ? `the next ${LOOKUPS_PER_PRESS}` : 'missing details'}
          </button>
        ) : null}
        {clear.length > 1 && !progress ? (
          <button className="button button-secondary" type="button" disabled={busy}
            onClick={() => void onSave(clear.map((row) => changeFrom(row, found[row.source_row].results[0])))}>
            Use all {clear.length} single matches
          </button>
        ) : null}
      </div>
      {note ? <p className="history-import-error" role="alert">{note}</p> : null}
      <datalist id="import-venues">{preview.known_venues.map((venue) => <option key={venue} value={venue} />)}</datalist>
      <ul>
        {rows.slice(0, shown).map((row) => (
          <FixRow key={`${row.source_row}-${row.needs.join()}`} row={row} lookup={found[row.source_row]} busy={busy} venueList="import-venues" onSave={onSave} />
        ))}
      </ul>
      {rows.length > shown ? (
        <button className="button button-secondary" type="button" onClick={() => setShown(shown + SHOWN)}>Show {Math.min(SHOWN, rows.length - shown)} more</button>
      ) : null}
      {preview.lookup_available ? <small>Past shows come from <a href="https://www.setlist.fm" target="_blank" rel="noreferrer">setlist.fm</a>.</small> : null}
    </section>
  )
}

export function VenueNames({ preview, busy, onSave }: { preview: Preview; busy: boolean; onSave: Save }) {
  const [kept, setKept] = useState<string[]>([])
  const names = preview.venue_suggestions.filter((item) => !kept.includes(item.from))
  if (!names.length) return null
  return (
    <section className="history-import-fixes" aria-labelledby="import-venues-title">
      <h4 id="import-venues-title">Same venue, different name?</h4>
      <ul>
        {names.map((item) => (
          <li key={item.from} className="history-import-venue">
            <span>{item.from} → <strong>{item.to}</strong> <small>{item.rows.length} {item.rows.length === 1 ? 'show' : 'shows'}</small></span>
            <div className="history-import-actions">
              <button className="button button-secondary" type="button" disabled={busy} aria-label={`Change ${item.from} to ${item.to}`}
                onClick={() => void onSave(item.rows.map((source_row) => ({ source_row, venue: item.to })))}>Change</button>
              <button className="button button-quiet" type="button" aria-label={`Keep ${item.from}`} onClick={() => setKept([...kept, item.from])}>Keep</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
