import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { Followers } from './Followers'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../lib/api', () => ({ apiRequest: request }))

it('lets the member approve or decline a request and remove a follower', async () => {
  request.mockImplementation(async (_path: string, options?: RequestInit) => options ? { ok: true } : [
    { handle: 'sam', display_name: 'Sam', approved: false },
    { handle: 'alex', display_name: 'Alex', approved: true },
  ])
  render(<QueryClientProvider client={new QueryClient()}><Followers scope="one" /></QueryClientProvider>)
  const sent = () => request.mock.calls.filter(([, options]) => options?.method === 'PUT').map(([path]) => path)

  fireEvent.click(await screen.findByRole('button', { name: 'Approve Sam' }))
  await waitFor(() => expect(sent()).toEqual(['/v1/encore/followers/sam?approved=true']))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Decline Sam' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Decline Sam' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove Alex' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Remove Alex' }))
  await waitFor(() => expect(sent().slice(1)).toEqual([
    '/v1/encore/followers/sam?approved=false', '/v1/encore/followers/alex?approved=false',
  ]))
  expect(screen.queryByRole('button', { name: 'Approve Alex' })).not.toBeInTheDocument()
})
