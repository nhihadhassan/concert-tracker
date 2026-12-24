import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { apiRequest, disconnectSpotify, fetchSpotifyStatus } from '../../lib/api'
import { ArtistPicker } from './ArtistPicker'
import { summarizeListening } from './listeningSummary'
import { OfferCard } from './OfferCard'
import { TastePage } from './TastePage'
import { evidence, type TasteArtist, type TastePage as Taste } from './taste'

vi.mock('../../lib/api', () => ({ apiRequest: vi.fn(), disconnectSpotify: vi.fn(), fetchSpotifyStatus: vi.fn() }))

const face = (artist: string) => ({ artist, key: artist.toLowerCase().replace(/ /g, ''), cover: null })
const artist = (name: string, changes: Partial<TasteArtist> = {}): TasteArtist =>
  ({ ...face(name), strength: 5, shows: 0, albums: 0, average: null, picked: false, ticket: false, plays: 0, ...changes })
let taste: Taste
let offers: unknown
const show = (children: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>)
const written = () => vi.mocked(apiRequest).mock.calls.filter(([, options]) => options?.method)
  .map(([path, options]) => [options!.method, path.replace('/v1/encore/taste', ''), options!.body ? JSON.parse(String(options!.body)) : null])
const file = (name: string, rows: unknown) => new File([JSON.stringify(rows)], name, { type: 'application/json' })

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); this.dispatchEvent(new Event('close')) }
})
beforeEach(() => {
  taste = {
    settings: { suggestions: true, offers: false, totals: false, suggestions_at: null, offers_at: null, totals_at: null, reset_at: null },
    learning: false, artists: [artist('Travis Scott', { shows: 1, albums: 2, average: 9.1 }), artist('SZA', { picked: true })],
    styles: [{ style: 'rap', share: 0.7 }, { style: 'rnb', share: 0.3 }], decades: [{ decade: 2020, share: 1 }], hidden: ['Drake'], listening: null,
  }
  offers = { enabled: true, shows: [{ id: 's', artist: 'Yeat', date: '2027-02-11', venue: 'History', city: 'Toronto', ticket_url: null, score: 9.2, from_show: true }] }
  vi.mocked(fetchSpotifyStatus).mockResolvedValue({ connected: false })
  vi.mocked(apiRequest).mockImplementation(async (path: string) =>
    path.includes('/picker') ? { artists: ['Travis Scott', 'SZA', 'Phoebe Bridgers'].map(face), picked: ['sza'], answered: false }
      : path.includes('near=') ? { artists: ['Don Toliver', 'SZA', 'Future', 'Yeat', 'Gunna'].map(face) }
        : path.includes('q=') ? { artists: path.includes('nobody') ? [] : [face('Turnstile')] }
          : path.endsWith('/offers') ? offers : taste)
})
afterEach(() => vi.clearAllMocks())

const names = () => screen.getAllByRole('listitem').map((item) => within(item).getByRole('button').textContent!.replace(/^[A-Z](?=[A-Z])/, ''))

it('brings three similar artists in beside a picked one, and saves the choices', async () => {
  const onDone = vi.fn()
  show(<ArtistPicker scope="me" onDone={onDone} heading={(counter) => <p>{counter}</p>} />)
  expect(await screen.findByRole('button', { name: 'SZA' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('1 picked. 2 more helps.')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Travis Scott' }))
  await screen.findByRole('button', { name: 'Don Toliver' })
  expect(names()).toEqual(['Travis Scott', 'Don Toliver', 'Future', 'Yeat', 'SZA', 'Phoebe Bridgers'])
  expect(screen.getByText('Added Don Toliver, Future, Yeat after Travis Scott')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'SZA' }))
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  await waitFor(() => expect(onDone).toHaveBeenCalledWith(1))
  expect(written()).toEqual([['PUT', '/picks', { add: ['Travis Scott'], remove: ['SZA'] }]])
})

it('finds an artist by name, accepts one it does not know, and can be skipped', async () => {
  const onDone = vi.fn()
  show(<ArtistPicker scope="me" onDone={onDone} heading={() => null} />)
  await screen.findByRole('button', { name: 'SZA' })
  const search = screen.getByRole('searchbox', { name: 'Search artists' })
  fireEvent.change(search, { target: { value: 'turn' } })
  fireEvent.click(await screen.findByRole('button', { name: 'Turnstile' }))
  await waitFor(() => expect(names()[0]).toBe('Turnstile'))
  fireEvent.change(search, { target: { value: 'nobody' } })
  fireEvent.click(await screen.findByRole('button', { name: 'Add “nobody”' }))
  expect(await screen.findByRole('button', { name: 'nobody' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
  await waitFor(() => expect(onDone).toHaveBeenCalledWith(null))
  expect(written()).toEqual([['PUT', '/picks', {}]])
})

it('shows the evidence for each artist and every control', async () => {
  show(<TastePage scope="me" />)
  expect(await screen.findByText('1 show, 2 albums, average 9.1')).toBeInTheDocument()
  expect(screen.getByText('You picked them')).toBeInTheDocument()
  expect(within(screen.getByRole('region', { name: 'Styles' })).getByText('Hip-hop').closest('li')).toHaveTextContent('70%')
  expect(screen.getByRole('switch', { name: /Tell me about shows/ })).not.toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: 'Remove Travis Scott' }))
  fireEvent.click(await screen.findByRole('switch', { name: /Tell me about shows/ }))
  await waitFor(() => expect(written()).toHaveLength(2))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Allow Drake again' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Allow Drake again' }))
  fireEvent.click(screen.getByRole('button', { name: 'Start over' }))
  expect(written().some(([, path]) => path === '/start-over')).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Yes, start over' }))
  await waitFor(() => expect(written()).toEqual([
    ['PUT', '/artist', { artist: 'Travis Scott', hidden: true }], ['PUT', '/settings', { offers: true }],
    ['PUT', '/artist', { artist: 'Drake', hidden: false }], ['POST', '/start-over', null],
  ]))
})

it('says when it is still learning, and removes an old Spotify connection', async () => {
  taste = { ...taste, learning: true }
  vi.mocked(fetchSpotifyStatus).mockResolvedValue({ connected: true })
  vi.mocked(disconnectSpotify).mockResolvedValue({ connected: false })
  show(<TastePage scope="me" />)
  expect(await screen.findByText('Still learning. A few more scores will sharpen this.')).toBeInTheDocument()
  fireEvent.click(await screen.findByRole('button', { name: 'Remove the connection' }))
  await waitFor(() => expect(screen.queryByText(/old connection/)).toBeNull())
})

it('reads a listening export here and sends only the summary', async () => {
  const stream = (track: string, ms: number, day: string, by = 'SZA', album = 'SOS') => ({
    ts: `${day}T10:00:00Z`, ms_played: ms, master_metadata_track_name: track, master_metadata_album_artist_name: by,
    master_metadata_album_album_name: album, ip_addr: '10.0.0.1', conn_country: 'CA', platform: 'ios',
  })
  const rows = [stream('Kill Bill', 180_000, '2025-03-01'), stream('Snooze', 200_000, '2025-04-01'), stream('Low', 9_000, '2025-05-01'),
    { ts: '2025-06-01T10:00:00Z', ms_played: 900_000, master_metadata_track_name: null, episode_name: 'A podcast' }]
  const old = [{ endTime: '2023-01-05 12:00', artistName: 'Yeat', trackName: 'Monëy so big', msPlayed: 150_000 }]
  taste = { ...taste }
  show(<TastePage scope="me" />)
  fireEvent.change(await screen.findByLabelText('Choose files'), { target: { files: [file('a.json', rows), file('b.json', old)] } })
  await waitFor(() => expect(written()).toHaveLength(1))
  expect(written()[0]).toEqual(['PUT', '/listening', {
    artists: [{ artist: 'SZA', plays: 2, skips: 1, minutes: 6, last_played: '2025-04-01' }, { artist: 'Yeat', plays: 1, skips: 0, minutes: 3, last_played: '2023-01-05' }],
    albums: [{ artist: 'SZA', title: 'SOS', plays: 2, skips: 1, minutes: 6, last_played: '2025-04-01' }],
    first_day: '2023-01-05', last_day: '2025-05-01',
  }])
  expect(JSON.stringify(written())).not.toMatch(/10\.0\.0\.1|Kill Bill|podcast/)
})

it('explains a file it cannot use', async () => {
  await expect(summarizeListening([new File(['PK'], 'data.zip')])).rejects.toThrow('Unzip the download first')
  await expect(summarizeListening([file('Playlist1.json', [{ name: 'x' }])])).rejects.toThrow('No music history found')
})

it('tells them about a show only when there is one', async () => {
  const { unmount } = show(<OfferCard scope="me" />)
  const card = await screen.findByRole('region', { name: 'Yeat is playing Toronto' })
  expect(card).toHaveTextContent('You gave them 92 live.')
  unmount()
  offers = { enabled: false, shows: [] }
  vi.mocked(apiRequest).mockClear()
  const { container } = show(<OfferCard scope="me" />)
  await waitFor(() => expect(apiRequest).toHaveBeenCalled())
  expect(container).toBeEmptyDOMElement()
})

it('writes evidence in plain words', () => {
  expect(evidence(artist('A', { shows: 2, plays: 1234 }))).toBe('2 shows, 1,234 plays')
  expect(evidence(artist('A', { ticket: true }))).toBe('Show coming up')
  expect(evidence(artist('A'))).toBe('A favourite')
})
