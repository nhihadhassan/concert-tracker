import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { apiRequest } from '../../lib/api'
import { FriendProfile } from './FriendProfile'

vi.mock('../../lib/api', () => ({ apiRequest: vi.fn(), encoreFetch: vi.fn() }))
vi.mock('../../hooks/useConcertRating', () => ({
  useConcertRating: () => ({ compact: String, accessible: String }),
}))

const show = { id: 'a', artist: 'Sample Artist', date: '2026-05-03', venue: 'Sample Hall', image: null, favorite: false }
const friend = { handle: 'sam_1', display_name: 'Sam', metro: null, aura: 10, reviews: [] }

function open(profile: unknown) {
  vi.mocked(apiRequest).mockImplementation((path: string) => {
    if (path.endsWith('/people')) return Promise.resolve({ chat: true })
    return profile ? Promise.resolve(profile) : Promise.reject(new Error('Friend not found'))
  })
  render(<QueryClientProvider client={new QueryClient()}>
    <FriendProfile scope="member" handle="sam_1" fallback={<p>Lookup instead</p>} />
  </QueryClientProvider>)
}

afterEach(() => vi.clearAllMocks())

test('marks the shows you both went to and links only those', async () => {
  open({ ...friend, shows: [{ ...show, yours: 'mine' }, { ...show, id: 'b', artist: 'Low Tide', yours: null }] })
  expect(await screen.findByText('You too')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: /Sample Artist/ })).toHaveAttribute('href', '/?concert=mine')
  expect(screen.queryByRole('link', { name: /Low Tide/ })).not.toBeInTheDocument()
})

test('says when shows are private', async () => {
  open({ ...friend, shows: null })
  expect(await screen.findByText('Sam keeps their shows private.')).toBeInTheDocument()
})

test('falls back to the handle lookup for someone who is not a friend', async () => {
  open(null)
  expect(await screen.findByText('Lookup instead')).toBeInTheDocument()
})
