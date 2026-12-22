import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { apiRequest } from '../../lib/api'
import { Discover } from './Discover'

vi.mock('../../lib/api', async (original) => ({ ...await original<typeof import('../../lib/api')>(), apiRequest: vi.fn() }))

const show = (id: string, extra = {}) => ({
  id, artist: `Artist ${id}`, artist_key: `key-${id}`, artist_state: null, title: `Artist ${id}`, venue: 'Sample Hall', venue_id: null, city: null,
  date: '2027-01-08', time: null, zone: null, status: 'onsale', image: null, ticket_url: 'https://tickets.test/show', genre: null, distance_km: null,
  reason: null, saved: false, journal_id: null, journal_needs_review: false, ...extra,
})

it('offers each show action as a named button and plans only shows that are going ahead', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path: string) => path.includes('/releases')
    ? { entries: [], catalog: 'current' }
    : { configured: true, metro: 'Toronto', checked_at: null, entries: [show('a'), show('b', { saved: true, status: 'cancelled' })] })
  render(<QueryClientProvider client={new QueryClient()}><Discover scope="member:library" /></QueryClientProvider>)

  const first = within(await screen.findByRole('group', { name: 'Artist a show' }))
  expect(first.getByRole('button', { name: 'Plan Artist a, saves to your concerts' })).toBeEnabled()
  expect(first.getByRole('link', { name: 'Event details' })).toHaveAttribute('href', 'https://tickets.test/show')
  expect(screen.getByRole('button', { name: 'Interested in Artist a' })).toBeInTheDocument()
  fireEvent.click(first.getByRole('button', { name: 'Save show' }))
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).toContain('/v1/encore/discover/a?state=saved'))

  const cancelled = within(screen.getByRole('group', { name: 'Artist b show' }))
  expect(cancelled.getByRole('button', { name: 'Save show' })).toHaveAttribute('aria-pressed', 'true')
  expect(cancelled.queryByRole('button', { name: /^Plan/ })).not.toBeInTheDocument()
})
