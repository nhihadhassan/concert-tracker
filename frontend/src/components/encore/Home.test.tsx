import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ConcertRatingContext } from '../../hooks/useConcertRating'
import { apiRequest } from '../../lib/api'
import type { Concert } from '../../types'
import { Home } from './Activity'

vi.mock('../../lib/api', () => ({ apiRequest: vi.fn() }))

const concert = (id: string, artist: string, date: string, status: string, rating: number | null) => ({
  id, artist, date, status, venue: 'Rebel', image: null, tour: null, seat: null, companions: null,
  attendees: [], personal_rating: rating,
}) as unknown as Concert

const replies: Record<string, unknown> = {
  '/discover': { configured: true, checked_at: null, entries: [{ id: 'n1', artist: 'Night Lovell', artist_key: 'night-lovell',
    artist_state: null, title: 'Night Lovell', venue: 'Danforth', date: '2099-01-02', image: null }] },
  '/activity?': { cursor: null, entries: [{ id: 'a1', subject_id: 's', journal_id: 'past', category: 'concert', kind: 'review',
    score: null, review_text: null, published_at: '2026-12-13T12:00:00Z', local_date: '2026-09-22', audience: 'private',
    artist: 'Esdeekid', title: 'Rebel', handle: 'me', display_name: 'Me', is_mine: true }] },
  '/preferences': { onboarding_completed: false },
  '/releases': { entries: [], catalog: 'current' },
}

const renderHome = (concerts: Concert[]) => {
  vi.mocked(apiRequest).mockImplementation(async (path: string) =>
    Object.entries(replies).find(([key]) => path.includes(key))?.[1] ?? [])
  const open = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ConcertRatingContext value={{ preferences: { scale: 100, showGuide: true }, changePreferences: vi.fn() }}>
        <Home scope="member:library" personalConcerts={concerts} onAddConcert={vi.fn()} onOpenConcert={open} />
      </ConcertRatingContext>
    </QueryClientProvider>,
  )
  return open
}

afterEach(() => vi.clearAllMocks())

const past = concert('past', 'Esdeekid', '2026-09-22', 'Attended', 9.6)

it('opens the next show from the Concerts scene and keeps both Home links', async () => {
  const next = concert('next', 'Nemzzz', '2099-02-11', 'Want to Go', null)
  const open = renderHome([past, next])
  const scene = screen.getByRole('region', { name: 'Featured concert' })
  expect(within(scene).getByRole('heading', { level: 1, name: 'Nemzzz' })).toBeInTheDocument()
  expect(scene).toHaveTextContent(/In \d+ days/)
  fireEvent.click(within(scene).getByRole('button', { name: 'Open concert' }))
  expect(open).toHaveBeenCalledWith(next)
  expect(screen.getByRole('link', { name: 'Discover shows' })).toBeInTheDocument()
  expect(await screen.findByRole('link', { name: 'Set up your profile' })).toBeInTheDocument()
})

it('shows a private Diary review as a poster with its library score', async () => {
  renderHome([past])
  const poster = await screen.findByRole('link', { name: /Esdeekid.*You reviewed/ })
  expect(poster).toHaveAttribute('href', '/?concert=past')
  expect(poster.querySelector('.tier-score')).toHaveAttribute('data-tier', 'encore')
  expect(poster).toHaveTextContent('96')
})

it('saves interest in a nearby artist from its icon', async () => {
  renderHome([past])
  fireEvent.click(await screen.findByRole('button', { name: 'Interested in Night Lovell' }))
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(
    '/v1/encore/artist-preferences', expect.objectContaining({ method: 'PUT' }), undefined, 'member:library'))
  expect(screen.getByRole('button', { name: 'Not interested in Night Lovell' })).toBeInTheDocument()
})
