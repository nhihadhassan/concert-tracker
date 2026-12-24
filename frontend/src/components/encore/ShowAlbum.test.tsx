import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { ConcertRatingContext } from '../../hooks/useConcertRating'
import { apiRequest, importSpotifyAlbum, searchSpotifyAlbums } from '../../lib/api'
import type { Album, SpotifyAlbumOption } from '../../types'
import { AlbumPrompt, DetailAlbum, HomeAlbumCard, UpNext } from './ShowAlbum'
import { AlbumSuggestionContext, journalAlbumId, pickRelease, untilShow, type ShowAlbumEntry } from './showAlbums'

vi.mock('../../lib/api', () => ({ apiRequest: vi.fn(), importSpotifyAlbum: vi.fn(), searchSpotifyAlbums: vi.fn() }))

const album = (id: number, title: string, artist = 'Don Toliver') =>
  ({ id, title, artist, released: '2026-01-29', artwork_url: null, store_url: `https://music.apple.com/ca/album/${id}` })
const entry = (changes: Partial<ShowAlbumEntry> = {}): ShowAlbumEntry => ({
  concert_id: 'c1', artist: 'Don Toliver', tour: null, date: '2026-12-10', venue: 'Scotiabank Arena', when: 'after',
  show_score: 9.8, album: album(2, 'OCTANE'), source: 'tour', source_name: 'Octane World Tour',
  source_url: 'https://en.wikipedia.org/wiki/Octane_World_Tour', guess: false, answer: null,
  journal_album_id: null, reviewed: false, album_score: null, ...changes,
})

let page: { entries: ShowAlbumEntry[]; prompt: string | null; looking: boolean }
let single: { entry: ShowAlbumEntry | null; looking: boolean; has_album: boolean }
const onReview = vi.fn(async () => {})
const onScore = vi.fn(async () => {})
const onNotice = vi.fn()

const show = (children: ReactNode, active = true) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ConcertRatingContext value={{ preferences: { scale: 100, showGuide: true }, changePreferences: vi.fn() }}>
      <AlbumSuggestionContext value={active ? { scope: 'me:lib', onReview, onScore, onNotice } : null}>{children}</AlbumSuggestionContext>
    </ConcertRatingContext>
  </QueryClientProvider>,
)
const written = () => vi.mocked(apiRequest).mock.calls.filter(([, options]) => options?.method === 'PUT')
  .map(([path, options]) => [path, JSON.parse(String(options!.body))])

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); this.dispatchEvent(new Event('close')) }
})
beforeEach(() => {
  page = { entries: [entry()], prompt: 'c1', looking: false }
  single = { entry: entry(), looking: false, has_album: true }
  vi.mocked(apiRequest).mockImplementation(async (path: string) =>
    path.endsWith('/choices') ? { albums: [album(3, 'NITROUS'), album(2, 'OCTANE')] }
      : path.includes('/search') ? { albums: [album(9, 'Right One', 'Someone')] }
        : path.endsWith('/show-albums') ? page : single)
})
afterEach(() => vi.clearAllMocks())

it('puts one album on Home, in the member’s own rating scale', async () => {
  show(<HomeAlbumCard />)
  const card = await screen.findByRole('region', { name: 'You gave Don Toliver 98. Now rate the album.' })
  expect(within(card).getByRole('link', { name: 'From the Octane World Tour' })).toHaveAttribute('href', entry().source_url)
  fireEvent.click(within(card).getByRole('button', { name: 'Review it' }))
  await waitFor(() => expect(onReview).toHaveBeenCalledWith(entry()))
})

it('leaves Home alone when nothing is worth a card', async () => {
  page = { ...page, prompt: null }
  const { container } = show(<HomeAlbumCard />)
  await waitFor(() => expect(apiRequest).toHaveBeenCalled())
  expect(container).toBeEmptyDOMElement()
})

it('asks for nothing when suggestions are not part of the account', () => {
  show(<><HomeAlbumCard /><UpNext /><DetailAlbum concertId="c1" upcoming={false} /></>, false)
  expect(apiRequest).not.toHaveBeenCalled()
})

it('saves for later and turns an album down', async () => {
  show(<HomeAlbumCard />)
  fireEvent.click(await screen.findByRole('button', { name: 'Save for later' }))
  await waitFor(() => expect(onNotice).toHaveBeenCalledWith('OCTANE saved to Up next on Albums'))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Not for me' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Not for me' }))
  await waitFor(() => expect(written()).toEqual([
    ['/v1/encore/show-albums/c1', { album_id: 2, answer: 'saved' }],
    ['/v1/encore/show-albums/c1', { album_id: 2, answer: 'dismissed' }],
  ]))
})

it('takes a quick score, zero included', async () => {
  show(<HomeAlbumCard />)
  fireEvent.click(await screen.findByRole('button', { name: 'I know it' }))
  const field = screen.getByRole('spinbutton', { name: 'Your score out of 10' })
  fireEvent.change(field, { target: { value: '0' } })
  fireEvent.submit(field.closest('form')!)
  await waitFor(() => expect(onScore).toHaveBeenCalledWith(entry(), 0))
})

it('says what went wrong and keeps the card', async () => {
  onReview.mockRejectedValueOnce(new Error('Spotify album lookup failed'))
  show(<HomeAlbumCard />)
  fireEvent.click(await screen.findByRole('button', { name: 'Review it' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Spotify album lookup failed')
})

it('puts a wrong album right from the artist’s list or a search', async () => {
  show(<DetailAlbum concertId="c1" upcoming={false} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Different album?' }))
  const picker = await screen.findByRole('dialog', { name: 'Which album?' })
  expect(await within(picker).findByRole('button', { name: /OCTANE/ })).toHaveAttribute('aria-pressed', 'true')
  const search = within(picker).getByRole('searchbox', { name: 'Search all albums' })
  fireEvent.change(search, { target: { value: 'right one' } })
  fireEvent.submit(search.closest('form')!)
  fireEvent.click(await within(picker).findByRole('button', { name: /Right One/ }))
  await waitFor(() => expect(written()).toEqual([['/v1/encore/show-albums/c1', { album_id: 9, corrected: true }]]))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Which album?' })).toBeNull())
})

it('calls a guess a guess, and offers a choice when there is no album', async () => {
  single = { ...single, entry: entry({ source: 'recent', guess: true, source_url: null, source_name: null }) }
  const { unmount } = show(<DetailAlbum concertId="c1" upcoming={false} />)
  expect(await screen.findByText('Best guess: their newest album at the time')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Not for me' })).toBeNull()
  unmount()
  single = { entry: null, looking: false, has_album: true }
  show(<DetailAlbum concertId="c1" upcoming={false} />)
  expect(await screen.findByRole('button', { name: 'Pick one' })).toBeInTheDocument()
})

it('prompts once after a good show, never after a poor one', async () => {
  const onClose = vi.fn()
  const { unmount } = show(<AlbumPrompt concertId="c1" onClose={onClose} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Close' }))
  expect(onClose).toHaveBeenCalled()
  await waitFor(() => expect(written()).toEqual([['/v1/encore/show-albums/c1', { album_id: 2, answer: 'seen' }]]))
  unmount()
  for (const changes of [{ show_score: 4 }, { reviewed: true }, { answer: 'seen' as const }, { show_score: null }]) {
    vi.mocked(apiRequest).mockClear()
    single = { ...single, entry: entry(changes) }
    const view = show(<AlbumPrompt concertId="c1" onClose={onClose} />)
    await waitFor(() => expect(apiRequest).toHaveBeenCalled())
    await Promise.resolve()
    expect(view.container).toBeEmptyDOMElement()
    view.unmount()
  }
})

it('lists Up next and opens one with its answers', async () => {
  page.entries.push(entry({ concert_id: 'c2', artist: 'Yeat', album: album(5, '2093', 'Yeat'), when: 'before', date: '2099-02-11', answer: 'saved' }))
  show(<UpNext />)
  const row = await screen.findByRole('region', { name: 'Up next' })
  expect(within(row).getAllByRole('listitem')).toHaveLength(2)
  expect(row).toHaveTextContent('You gave the show 98')
  fireEvent.click(within(row).getByRole('button', { name: /2093/ }))
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByRole('link', { name: /Listen/ })).toHaveAttribute('href', 'https://music.apple.com/ca/album/5')
  expect(within(dialog).queryByRole('button', { name: 'Save for later' })).toBeNull()
})

it('counts down to a show in plain words', () => {
  expect(untilShow('2026-12-24', '2026-12-24', 'Yeat')).toBe('Yeat is tonight.')
  expect(untilShow('2026-12-25', '2026-12-24', 'Yeat')).toBe('Yeat is tomorrow.')
  expect(untilShow('2026-12-30', '2026-12-24', 'Yeat')).toBe('6 days until Yeat.')
  expect(untilShow('2027-01-14', '2026-12-24', 'Don Toliver')).toBe('Three weeks until Don Toliver.')
})

it('finds the same album on Spotify, and never a different one', async () => {
  const option = (id: string, title: string, artist = 'Don Toliver', album_type = 'album') =>
    ({ spotify_album_id: id, title, artist, album_type, total_tracks: album_type === 'single' ? 1 : 15, release_date: null, image_url: null, spotify_url: null }) as SpotifyAlbumOption
  const options = [option('s', 'OCTANE', 'Don Toliver', 'single'), option('d', 'OCTANE (Deluxe)'), option('a', 'Octane'), option('x', 'Octane', 'Someone Else')]
  expect(pickRelease(options, album(2, 'OCTANE'))?.spotify_album_id).toBe('a')
  expect(pickRelease([option('x', 'Octane', 'Someone Else'), option('t', 'Octane Tour Hits')], album(2, 'OCTANE'))).toBeNull()

  vi.mocked(searchSpotifyAlbums).mockResolvedValue({ results: options })
  vi.mocked(importSpotifyAlbum).mockResolvedValue({ album_id: 'new' } as never)
  expect(await journalAlbumId(entry(), [])).toBe('new')
  expect(importSpotifyAlbum).toHaveBeenCalledWith('a')
  const mine = [{ id: 'mine', title: 'OCTANE (Deluxe Edition)', artist: 'Don Toliver' }] as Album[]
  expect(await journalAlbumId(entry(), mine)).toBe('mine')
  expect(await journalAlbumId(entry({ journal_album_id: 'known' }), [])).toBe('known')
  expect(searchSpotifyAlbums).toHaveBeenCalledTimes(1)
})
