import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { HistoryImport } from './HistoryImport'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../lib/api', async (load) => ({ ...await load<typeof import('../../lib/api')>(), apiRequest: request }))
vi.mock('../Dropdown', () => ({
  Dropdown: ({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: { value: string; label: string }[] }) => (
    <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  ),
}))

const row = (source_row: number, extra = {}) => ({
  source_row, artist: 'Example Act', date: '2019-08-03', venue: '', tour: null, date_text: '2019-08-03',
  hint: {}, needs: ['venue'], match: 'needs', ...extra,
})
const preview = (rows: ReturnType<typeof row>[], extra = {}) => ({
  import_id: 'one', rows, expires_at: '2030-01-01T00:00:00Z', unclear_date: null, lookup_available: true,
  known_venues: [], venue_suggestions: [],
  counts: { needs: rows.filter((item) => item.match === 'needs').length, unmatched: rows.filter((item) => item.match === 'unmatched').length, exact: 0, likely: 0, duplicate: 0 },
  ...extra,
})
const calls = (path: string) => request.mock.calls.filter(([url]) => url === `/v1/encore/import/${path}`).map(([, options]) => JSON.parse(options.body))

const open = async (header: string) => {
  render(<QueryClientProvider client={new QueryClient()}><HistoryImport scope="me:lib" /></QueryClientProvider>)
  const file = new File([`${header}\n`], 'shows.csv', { type: 'text/csv' })
  fireEvent.change(screen.getByLabelText('Concert history CSV'), { target: { files: [file] } })
  fireEvent.click(await screen.findByRole('button', { name: 'Preview import' }))
}
beforeEach(() => { request.mockReset() })

it('accepts a file with no venue, looks the show up, and saves only what was missing', async () => {
  const done = row(2, { venue: 'Example Hall', needs: [], match: 'unmatched', detail: 'New concert' })
  request.mockImplementation(async (path: string) => {
    if (path.endsWith('/lookup')) return { results: [{ date: '2019-08-03', venue: 'Example Hall', tour: 'Example Tour' }], more: false, clear: true }
    return preview([path.endsWith('/rows') ? done : row(2)])
  })
  await open('artist,date')
  expect(await screen.findByRole('heading', { name: '1 show needs a detail' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Add 0 shows to concerts' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Look up missing details' }))
  // Found, but nothing is saved until it is confirmed.
  const form = within(screen.getByRole('form', { name: 'Row 2: Example Act' }))
  await waitFor(() => expect(form.getByLabelText('Venue')).toHaveValue('Example Hall'))
  expect(calls('rows')).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByRole('button', { name: 'Add 1 show to concerts' })).toBeEnabled()
  expect(calls('rows')).toEqual([{ import_id: 'one', changes: [{ source_row: 2, venue: 'Example Hall', tour: 'Example Tour' }] }])
  expect(screen.queryByText(/needs a detail/)).not.toBeInTheDocument()
})

it('lists several shows without choosing, and drops the suggested tour once the venue is retyped', async () => {
  request.mockImplementation(async (path: string) => path.endsWith('/lookup')
    ? { results: [{ date: '2019-08-03', venue: 'One Hall', tour: 'T' }, { date: '2019-08-05', venue: 'Two Hall', tour: 'T' }], more: false, clear: false }
    : preview([row(2, { date: null, date_text: 'Summer 2019', hint: { year: 2019 }, needs: ['date', 'venue'] })]))
  await open('artist,date,venue')
  const form = within(await screen.findByRole('form', { name: 'Row 2: Example Act' }))
  expect(form.getByText('Your file says “Summer 2019”')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Look up missing details' }))
  const list = await form.findByLabelText('Shows on setlist.fm')
  expect(form.getByLabelText('Venue')).toHaveValue('')
  fireEvent.change(list, { target: { value: '1' } })
  expect(form.getByLabelText('Date')).toHaveValue('2019-08-05')
  fireEvent.change(form.getByLabelText('Venue'), { target: { value: 'Another Hall' } })
  fireEvent.click(form.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(calls('rows')[0]?.changes).toEqual([{ source_row: 2, date: '2019-08-05', venue: 'Another Hall' }]))
})

it('asks once about unclear dates before showing anything else', async () => {
  request.mockImplementation(async (_path: string, options: RequestInit) => JSON.parse(String(options.body)).date_order
    ? preview([row(2, { venue: 'Hall', needs: [], match: 'unmatched' })])
    : preview([row(2, { date: null })], { unclear_date: '03/04/2022' }))
  await open('artist,date,venue')
  expect(await screen.findByRole('heading', { name: 'Which date is 03/04/2022?' })).toBeInTheDocument()
  expect(screen.queryByText(/needs a detail/)).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'March 4' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'April 3' }))
  expect(await screen.findByRole('heading', { name: 'Review 1 show' })).toBeInTheDocument()
  expect(calls('preview')[1].date_order).toBe('dmy')
})

it('changes or keeps a venue name for every show that uses it', async () => {
  const hall = { venue: 'Scotiabank', needs: [], match: 'unmatched' }
  request.mockResolvedValue(preview([row(2, hall), row(3, hall)], { venue_suggestions: [
    { from: 'Scotiabank', to: 'Scotiabank Arena', rows: [2, 3] }, { from: 'Massey', to: 'Massey Hall', rows: [4] },
  ] }))
  await open('artist,date,venue')
  fireEvent.click(await screen.findByRole('button', { name: 'Keep Massey' }))
  expect(screen.queryByText('Massey Hall')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Change Scotiabank to Scotiabank Arena' }))
  await waitFor(() => expect(calls('rows')[0].changes).toEqual([
    { source_row: 2, venue: 'Scotiabank Arena' }, { source_row: 3, venue: 'Scotiabank Arena' },
  ]))
})

it('reads pasted notes, shows the original line, and lets a misread show be fixed or left out', async () => {
  const read = { needs: [], match: 'unmatched', detail: 'New concert', venue: 'Example Hall', artist: 'Exmple', source_text: 'exmple at example hall w/ mike', companions: 'mike' }
  request.mockImplementation(async (path: string, options: RequestInit) => {
    const [change] = path.endsWith('/rows') ? JSON.parse(String(options.body)).changes : []
    if (change?.skip) return preview([row(1, { ...read, match: 'skipped', detail: undefined })])
    return preview([row(1, change ? { ...read, artist: change.artist } : read)])
  })
  render(<QueryClientProvider client={new QueryClient()}><HistoryImport scope="me:lib" /></QueryClientProvider>)
  expect(screen.getByText(/go to Google’s Gemini/)).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText(/Paste your notes/), { target: { value: 'exmple at example hall w/ mike' } })
  fireEvent.click(screen.getByRole('button', { name: 'Find my shows' }))
  expect(await screen.findByText('exmple at example hall w/ mike', { selector: 'blockquote' })).toBeInTheDocument()
  expect(screen.getByText('With mike')).toBeInTheDocument()
  expect(calls('commit')).toEqual([])

  fireEvent.click(screen.getByRole('button', { name: 'Edit Exmple' }))
  const form = within(screen.getByRole('form', { name: 'Edit Exmple' }))
  fireEvent.change(form.getByLabelText('Artist'), { target: { value: 'Example Act' } })
  fireEvent.click(form.getByRole('button', { name: 'Save' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Leave out Example Act' }))
  expect(await screen.findByRole('button', { name: /^Put back/ })).toBeInTheDocument()
  expect(calls('rows').map((call) => call.changes[0])).toEqual([
    { source_row: 1, artist: 'Example Act', date: '2019-08-03', venue: 'Example Hall' }, { source_row: 1, skip: true },
  ])
  expect(screen.getByRole('button', { name: 'Add 0 shows to concerts' })).toBeDisabled()
})
