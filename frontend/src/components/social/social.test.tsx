import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Concert } from '../../types'
import { FriendsHome } from './FriendsHome'
import { Messages } from './Messages'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../lib/api', () => ({ apiRequest: request }))
beforeEach(() => { request.mockReset() })
const wrap = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>)
const posts = () => request.mock.calls.filter(([, options]) => options?.method === 'POST')

it('accepts a request and adds a friend of a friend without typing a handle', async () => {
  request.mockImplementation(async (path: string, options?: RequestInit) => {
    if (options?.method === 'POST') return { ok: true }
    if (path.endsWith('/badges')) return { requests: 1, unread: 0 }
    return {
      chat: true, handle: 'me', sent: [], blocked: [], friends: [],
      requests: [{ handle: 'robin_1', display_name: 'Robin', muted: false, together: 4 }],
      suggestions: [{ handle: 'devon_1', display_name: 'Devon', via: 'Casey' }],
    }
  })
  wrap(<FriendsHome scope="one" />)
  expect(await screen.findByText('4 shows')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /Accept\s*Robin/ }))
  await waitFor(() => expect(posts().map(([path]) => path)).toEqual(['/v1/friends/connections/robin_1/accept']))
  await waitFor(() => expect(screen.getByRole('button', { name: /Add\s*Devon/ })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: /Add\s*Devon/ }))
  await waitFor(() => expect(posts()[1][0]).toBe('/v1/friends/connections/devon_1/request'))
})

it('sends a message and shares a show', async () => {
  request.mockImplementation(async (path: string, options?: RequestInit) => {
    if (options?.method === 'POST') return {}
    if (path.endsWith('/people')) return { friends: [] }
    if (path.endsWith('/badges')) return { requests: 0, unread: 0 }
    return {
      chat: { id: 'c', kind: 'direct', name: null, muted: false }, older_messages: null, messages: [],
      members: [{ member_id: 'me', handle: 'me', display_name: 'Me', is_me: true }, { member_id: 'r', handle: 'r', display_name: 'Rachel', is_me: false }],
    }
  })
  wrap(<Messages scope="one" chatId="c" concerts={[{ id: 'show-1', artist: 'First Act', venue: 'Hall', date: '2027-01-16' } as Concert]} />)
  expect(await screen.findByRole('heading', { name: 'Rachel' })).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hi' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue(''))
  fireEvent.click(screen.getByRole('button', { name: 'Share a show' }))
  fireEvent.click(screen.getByRole('button', { name: /First Act/ }))
  await waitFor(() => expect(posts().map(([, options]) => options.body)).toEqual(['{"body":"hi"}', '{"show_id":"show-1"}']))
})
