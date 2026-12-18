import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { apiRequest } from '../../lib/api'
import './historyImport.css'

type Field = 'artist' | 'date' | 'venue' | 'tour' | 'type' | 'source_id'
type PreviewRow = {
  source_row: number
  artist?: string
  date?: string
  venue?: string
  match: string
  detail?: string
  target?: { artist: string; venue: string; date: string }
  errors: string[]
}
type Preview = {
  import_id: string
  columns: string[]
  rows: PreviewRow[]
  counts: Record<string, number>
  expires_at: string
}
type ImportResult = { import_id: string; imported: number; skipped: number; replayed?: boolean }
const fields: { key: Field; label: string; required: boolean }[] = [
  { key: 'artist', label: 'Artist', required: true },
  { key: 'date', label: 'Date', required: true },
  { key: 'venue', label: 'Venue', required: true },
  { key: 'tour', label: 'Tour', required: false },
  { key: 'type', label: 'Show type', required: false },
  { key: 'source_id', label: 'Source performance ID', required: false },
]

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
  const [csvText, setCsvText] = useState('')
  const [columns, setColumns] = useState<string[]>([])
  const [mappings, setMappings] = useState<Partial<Record<Field, string>>>({})
  const [timezone, setTimezone] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [undoResult, setUndoResult] = useState<{ undone: number; kept: number } | null>(null)
  const [likelyChoices, setLikelyChoices] = useState<Record<number, 'link' | 'separate'>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const rowsWithErrors = useMemo(() => preview?.rows.filter((row) => row.errors?.length) ?? [], [preview])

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
        venue: guess(['venue', 'location']),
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

  const makePreview = async () => {
    setBusy(true)
    setError('')
    try {
      const next = await request<Preview>('/v1/encore/import/preview', {
        csv_text: csvText,
        source_name: fileName,
        source_timezone: timezone || null,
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

  const readyRows =
    (preview?.counts.unmatched ?? 0) + (preview?.counts.exact ?? 0) + Object.keys(likelyChoices).length

  return (
    <section className="history-import stage-surface" aria-labelledby="history-import-title">
      <header className="history-import-heading">
        <div>
          <p className="history-import-kicker">Start with your history</p>
          <h2 id="history-import-title">Import concerts</h2>
        </div>
        <button className="button button-secondary" type="button" onClick={() => void downloadTemplate()}>
          Download CSV template
        </button>
      </header>
      <p className="history-import-copy">
        Choose a CSV, map its columns, and review matches before adding anything to your Diary.
      </p>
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
                <select
                  value={mappings[key] ?? ''}
                  onChange={(event) =>
                    setMappings((previous) => ({ ...previous, [key]: event.target.value }))
                  }
                >
                  <option value="">Skip</option>
                  {columns.map((column) => (
                    <option key={column} value={column}>
                      {column}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <label>
              Dates use this timezone
              <input
                value={timezone}
                onChange={(event) => setTimezone(event.target.value)}
                placeholder="e.g. America/Toronto"
                maxLength={80}
              />
            </label>
          </div>
          <button
            className="button button-primary"
            type="button"
            disabled={busy || !csvText || !mappings.artist || !mappings.date || !mappings.venue}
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
      {preview && (
        <div className="history-import-preview">
          <h3>Review {preview.rows.length} rows</h3>
          <ul className="history-import-counts">
            {Object.entries(preview.counts).map(([name, count]) => (
              <li key={name}>
                <strong>{count}</strong> {name}
              </li>
            ))}
          </ul>
          {rowsWithErrors.length > 0 && (
            <p className="history-import-error">
              Fix or remove rows with errors in your CSV, then preview it again.
            </p>
          )}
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
                {preview.rows.map((row) => (
                  <tr key={row.source_row}>
                    <td>{row.source_row}</td>
                    <td>
                      {[row.artist, row.venue, row.date].filter(Boolean).join(' · ') || 'Incomplete row'}
                      {row.errors?.map((item) => (
                        <small key={item}>{item}</small>
                      ))}
                    </td>
                    <td>
                      {row.detail ?? row.match}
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
          <p>
            {preview.counts.likely - Object.keys(likelyChoices).length} likely matches will be skipped until
            you choose an option.
          </p>
          <button
            className="button button-primary"
            type="button"
            disabled={busy || readyRows === 0}
            onClick={() => void commit()}
          >
            {busy ? 'Saving…' : `Add ${readyRows} rows to Diary`}
          </button>
          <small>Preview expires {new Date(preview.expires_at).toLocaleString()}.</small>
        </div>
      )}
      {result && (
        <div className="history-import-result" role="status">
          <p>
            {result.replayed
              ? 'This import was already saved.'
              : `Added ${result.imported} rows. ${result.skipped} rows were skipped.`}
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
