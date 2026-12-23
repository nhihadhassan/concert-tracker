import { useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { apiRequest } from '../../lib/api'
import { Dropdown } from '../Dropdown'
import { EditRow, MissingDetails, OriginalLines, VenueNames } from './ImportFixes'
import type { Preview, RowChange } from './importTypes'
import './historyImport.css'

type Field = 'artist' | 'date' | 'venue' | 'city' | 'tour' | 'type' | 'source_id'
type ImportResult = { import_id: string; imported: number; skipped: number; replayed?: boolean }
const fields: { key: Field; label: string; required: boolean }[] = [
  { key: 'artist', label: 'Artist', required: true },
  { key: 'date', label: 'Date', required: false },
  { key: 'venue', label: 'Venue', required: false },
  { key: 'city', label: 'City', required: false },
  { key: 'tour', label: 'Tour', required: false },
  { key: 'type', label: 'Show type', required: false },
  { key: 'source_id', label: 'Source performance ID', required: false },
]

const countLabels: Record<string, string> = {
  unmatched: 'new', needs: 'need a detail', likely: 'possible matches', exact: 'already in Encore', duplicate: 'repeated', skipped: 'left out',
}

const MAX_NOTES = 6000

function parseHeader(text: string) {
  const cells: string[] = []
  let value = ''
  let quoted = false
  let closedQuote = false
  let atFieldStart = true
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        value += '"'
        index += 1
      } else if (quoted) {
        quoted = false
        closedQuote = true
      } else if (atFieldStart) {
        quoted = true
        atFieldStart = false
      } else value += character
    } else if (character === ',' && !quoted) {
      cells.push(value.trim())
      value = ''
      closedQuote = false
      atFieldStart = true
    } else if ((character === '\n' || character === '\r') && !quoted) {
      break
    } else {
      value += character
      if (!closedQuote) atFieldStart = false
    }
  }
  cells.push(value.trim())
  return [
    ...new Set(cells.map((cell, index) => (index === 0 ? cell.replace(/^\uFEFF/, '') : cell))),
  ].filter(Boolean)
}

export function HistoryImport({ scope }: { scope: string }) {
  const cache = useQueryClient()
  const [fileName, setFileName] = useState('concert-history.csv')
  const [notes, setNotes] = useState('')
  const [reading, setReading] = useState(false)
  const [csvText, setCsvText] = useState('')
  const [columns, setColumns] = useState<string[]>([])
  const [mappings, setMappings] = useState<Partial<Record<Field, string>>>({})
  const [preview, setPreview] = useState<Preview | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [undoResult, setUndoResult] = useState<{ undone: number; kept: number } | null>(null)
  const [likelyChoices, setLikelyChoices] = useState<Record<number, 'link' | 'separate'>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const chooseFile = async (file?: File) => {
    if (!file) return
    setError('')
    setPreview(null)
    setResult(null)
    setUndoResult(null)
    try {
      if (file.size > 1_000_000) throw new Error('Choose a CSV file smaller than 1 MB.')
      const text = await file.text()
      const header = parseHeader(text)
      setFileName(file.name)
      setCsvText(text)
      setColumns(header.filter(Boolean))
      const guess = (names: string[]) =>
        header.find((column) => names.some((name) => column.toLowerCase().includes(name))) ?? ''
      setMappings({
        artist: guess(['artist', 'performer', 'headliner']),
        date: guess(['date', 'event date']),
        venue: guess(['venue', 'location', 'where', 'place']),
        city: guess(['city', 'town']),
        tour: guess(['tour']),
        type: guess(['type']),
        source_id: guess(['event id', 'performance id', 'source id']),
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The CSV could not be read.')
    }
  }

  const request = async <T,>(path: string, body: unknown) =>
    apiRequest<T>(
      path,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
      undefined,
      scope,
    )

  const makePreview = async (dateOrder?: 'mdy' | 'dmy') => {
    setBusy(true)
    setError('')
    try {
      const next = await request<Preview>('/v1/encore/import/preview', {
        csv_text: csvText,
        source_name: fileName,
        source_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
        date_order: dateOrder ?? null,
        mappings: Object.fromEntries(Object.entries(mappings).filter(([, value]) => value)),
      })
      setPreview(next)
      setLikelyChoices({})
      setResult(null)
      setUndoResult(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not prepare this import.')
    } finally {
      setBusy(false)
    }
  }

  const readNotes = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setReading(true)
    setError('')
    setPreview(null)
    try {
      setPreview(await request<Preview>('/v1/encore/import/notes', { text: notes }))
      setLikelyChoices({})
      setResult(null)
      setUndoResult(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Your notes could not be read.')
    } finally {
      setBusy(false)
      setReading(false)
    }
  }

  const saveRows = async (changes: RowChange[]) => {
    if (!preview) return false
    setBusy(true)
    setError('')
    try {
      const next = await request<Preview>('/v1/encore/import/rows', { import_id: preview.import_id, changes })
      const likely = new Set(next.rows.filter((row) => row.match === 'likely').map((row) => row.source_row))
      setPreview(next)
      setLikelyChoices((now) => Object.fromEntries(Object.entries(now).filter(([row]) => likely.has(Number(row)))))
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That change could not be saved.')
      return false
    } finally {
      setBusy(false)
    }
  }

  const commit = async () => {
    if (!preview) return
    setBusy(true)
    setError('')
    try {
      const receipt = await request<ImportResult>('/v1/encore/import/commit', {
        import_id: preview.import_id,
        likely_choices: Object.fromEntries(
          Object.entries(likelyChoices).map(([row, choice]) => [String(row), choice]),
        ),
      })
      setResult(receipt)
      await cache.invalidateQueries({ queryKey: ['concert-library', scope] })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The import could not be saved.')
    } finally {
      setBusy(false)
    }
  }

  const undo = async () => {
    if (!result) return
    setBusy(true)
    setError('')
    try {
      setUndoResult(
        await request<{ undone: number; kept: number }>('/v1/encore/import/undo', {
          import_id: result.import_id,
        }),
      )
      await cache.invalidateQueries({ queryKey: ['concert-library', scope] })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The import could not be undone.')
    } finally {
      setBusy(false)
    }
  }

  const downloadTemplate = async () => {
    try {
      const template = await apiRequest<{ filename: string; content: string }>('/v1/encore/import/template')
      const url = URL.createObjectURL(new Blob([template.content], { type: 'text/csv' }))
      const link = document.createElement('a')
      link.href = url
      link.download = template.filename
      link.click()
      URL.revokeObjectURL(url)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The template could not be downloaded.')
    }
  }

  const chosen = Object.keys(likelyChoices).length
  const undecided = (preview?.counts.likely ?? 0) - chosen
  const readyRows = (preview?.counts.unmatched ?? 0) + (preview?.counts.exact ?? 0) + chosen
  const missing = preview?.counts.needs ?? 0
  const [first, second] = preview?.unclear_date?.split(/[/.-]/).map(Number) ?? []
  const monthName = (month: number) => new Date(2000, month - 1, 1).toLocaleDateString('en', { month: 'long' })

  return (
    <section className="history-import stage-surface" aria-labelledby="history-import-title">
      <header className="history-import-heading">
        <div>
          <p className="history-import-kicker">Start with your history</p>
          <h2 id="history-import-title">Import concerts</h2>
        </div>
      </header>
      <p className="history-import-copy">Missing venues or dates are fine: you can fill them in before anything is added.</p>
      <form className="history-import-notes" onSubmit={(event) => void readNotes(event)}>
        <label>Paste your notes
          <textarea rows={6} maxLength={MAX_NOTES} value={notes} onChange={(event) => setNotes(event.target.value)}
            placeholder="Saw Drake at Scotiabank last summer with Mike, 9/10 but bad seats" aria-describedby="import-notes-help" />
        </label>
        <small id="import-notes-help">Your notes go to Google’s Gemini, which picks out the shows. A score like 9/10 is saved as a note on the show, not as a rating.
          {notes.length > MAX_NOTES - 500 ? ` ${notes.length} of ${MAX_NOTES} characters.` : ''}</small>
        <button className="button button-primary" type="submit" disabled={busy || !notes.trim()}>{reading ? 'Reading your notes…' : 'Find my shows'}</button>
      </form>
      <div className="history-import-or">
        <h3>Or use a CSV file</h3>
        <button className="button button-quiet" type="button" onClick={() => void downloadTemplate()}>Download CSV template</button>
      </div>
      <label className="history-import-file">
        Concert history CSV
        <input
          type="file"
          accept=".csv,text/csv"
          onChange={(event) => void chooseFile(event.currentTarget.files?.[0])}
        />
      </label>
      {columns.length > 0 && (
        <>
          <div className="history-import-mappings">
            {fields.map(({ key, label, required }) => (
              <label key={key}>
                {label}
                {required ? ' *' : ''}
                <Dropdown label={`Map ${label}`} value={mappings[key] ?? ''} onChange={(value) => setMappings((previous) => ({ ...previous, [key]: value }))} options={[{ value: '', label: 'Skip' }, ...columns.map((column) => ({ value: column, label: column }))]} />
              </label>
            ))}
          </div>
          <button
            className="button button-primary"
            type="button"
            disabled={busy || !csvText || !mappings.artist}
            onClick={() => void makePreview()}
          >
            {busy ? 'Preparing…' : 'Preview import'}
          </button>
        </>
      )}
      {error && (
        <p className="history-import-error" role="alert">
          {error}
        </p>
      )}
      {preview?.unclear_date && (
        <div className="history-import-preview" role="group" aria-labelledby="import-date-order">
          <h3 id="import-date-order">Which date is {preview.unclear_date}?</h3>
          <p>Your file writes some dates this way. The answer applies to all of them.</p>
          <div className="history-import-actions">
            <button className="button button-secondary" type="button" disabled={busy} onClick={() => void makePreview('mdy')}>{monthName(first)} {second}</button>
            <button className="button button-secondary" type="button" disabled={busy} onClick={() => void makePreview('dmy')}>{monthName(second)} {first}</button>
          </div>
        </div>
      )}
      {preview && !preview.unclear_date && !result && (
        <div className="history-import-preview">
          <h3>Review {preview.rows.length} {preview.rows.length === 1 ? 'show' : 'shows'}</h3>
          <ul className="history-import-counts">
            {Object.entries(countLabels).filter(([name]) => preview.counts[name]).map(([name, label]) => (
              <li key={name}>
                <strong>{preview.counts[name]}</strong> {label}
              </li>
            ))}
          </ul>
          <MissingDetails key={preview.import_id} preview={preview} scope={scope} busy={busy} onSave={saveRows} />
          <VenueNames key={`venues-${preview.import_id}`} preview={preview} busy={busy} onSave={saveRows} />
          <div className="history-import-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Show</th>
                  <th>Match</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.filter((row) => row.match !== 'needs').map((row) => (
                  <tr key={row.source_row}>
                    <td>{row.source_row}</td>
                    <td>
                      {[row.artist, row.venue, row.date].filter(Boolean).join(' · ') || 'Incomplete row'}
                      {row.companions ? <small>With {row.companions}</small> : null}
                      <OriginalLines row={row} />
                      <EditRow row={row} busy={busy} onSave={saveRows} />
                    </td>
                    <td>
                      {row.detail ?? (row.match === 'duplicate' ? 'Repeated' : row.match === 'skipped' ? 'Left out' : row.match)}
                      {row.match === 'likely' && row.target && (
                        <fieldset className="history-import-match-choice">
                          <legend>Choose for this row</legend>
                          <label>
                            <input
                              type="radio"
                              name={`likely-${row.source_row}`}
                              checked={likelyChoices[row.source_row] === 'link'}
                              onChange={() =>
                                setLikelyChoices((current) => ({ ...current, [row.source_row]: 'link' }))
                              }
                            />{' '}
                            Use {row.target.artist} at {row.target.venue} on {row.target.date}
                          </label>
                          <label>
                            <input
                              type="radio"
                              name={`likely-${row.source_row}`}
                              checked={likelyChoices[row.source_row] === 'separate'}
                              onChange={() =>
                                setLikelyChoices((current) => ({
                                  ...current,
                                  [row.source_row]: 'separate',
                                }))
                              }
                            />{' '}
                            Import this row separately
                          </label>
                        </fieldset>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {undecided > 0 ? <p>{undecided} possible {undecided === 1 ? 'match' : 'matches'} will be skipped until you choose an option.</p> : null}
          {missing > 0 && readyRows > 0 ? <p>{missing} {missing === 1 ? 'show that still needs a detail' : 'shows that still need a detail'} won’t be added. You can import the same shows again later; ones already in Encore aren’t added twice.</p> : null}
          <button
            className="button button-primary"
            type="button"
            disabled={busy || readyRows === 0}
            onClick={() => void commit()}
          >
            {busy ? 'Saving…' : `Add ${readyRows} ${readyRows === 1 ? 'show' : 'shows'} to concerts`}
          </button>
          <small>Preview expires {new Date(preview.expires_at).toLocaleString()}.</small>
        </div>
      )}
      {result && (
        <div className="history-import-result" role="status">
          <p>
            {result.replayed
              ? 'This import was already saved.'
              : `Added ${result.imported} ${result.imported === 1 ? 'show' : 'shows'}. ${result.skipped} skipped.`}
          </p>
          {!undoResult ? (
            <button
              className="button button-secondary"
              type="button"
              disabled={busy}
              onClick={() => void undo()}
            >
              Undo this import
            </button>
          ) : (
            <p>
              Removed {undoResult.undone} unchanged import records. Kept {undoResult.kept} records that have
              since changed.
            </p>
          )}
        </div>
      )}
    </section>
  )
}
