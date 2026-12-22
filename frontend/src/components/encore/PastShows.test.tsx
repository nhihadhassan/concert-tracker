import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PastShows } from './PastShows'

const api = vi.hoisted(() => ({
  apiRequest: vi.fn(async (path: string) => path.endsWith('/past-shows')
    ? {
        configured: true,
        entries: [{ id: 'a', artists: ['Headliner', 'Opener'], headliner_known: true, venue: 'Scotiabank Arena', date: '2026-12-10', concert_id: null, attended: false }],
      }
    : { concert_id: 'new' }),
  searchArtwork: vi.fn(async () => ({ results: [] })),
}))
vi.mock('../../lib/api', () => api)

it('marks a recent show as attended in one tap, without a review', async () => {
  render(<QueryClientProvider client={new QueryClient()}><PastShows scope="s" /></QueryClientProvider>)
  fireEvent.click(await screen.findByRole('button', { name: /^I was there: Headliner/ }))
  await waitFor(() => expect(api.apiRequest).toHaveBeenCalledWith('/v1/encore/past-shows/attended', {
    method: 'POST',
    body: JSON.stringify({ artist: 'Headliner', venue: 'Scotiabank Arena', date: '2026-12-10', image: null }),
  }, undefined, 's'))
  expect(screen.getByText('with Opener')).toBeInTheDocument()
})
