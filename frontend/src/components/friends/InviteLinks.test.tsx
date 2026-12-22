import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { InviteLinks } from './InviteLinks'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../lib/api', () => ({ apiRequest: request }))
beforeEach(() => { request.mockReset() })
const show = () => render(<QueryClientProvider client={new QueryClient()}><InviteLinks scope="one" /></QueryClientProvider>)

it('stays hidden from everyone except the owner', async () => {
  request.mockResolvedValue({ allowed: false })
  const { container } = show()
  await waitFor(() => expect(request).toHaveBeenCalled())
  expect(container).toBeEmptyDOMElement()
  expect(request).toHaveBeenCalledTimes(1)
})

it('makes a link, and cancels only links nobody has used', async () => {
  request.mockImplementation(async (path: string, options?: RequestInit) => {
    if (path.endsWith('/access')) return { allowed: true }
    if (options?.method === 'POST') return { url: 'https://encore.test/#invite=secret' }
    if (options?.method === 'DELETE') return { ok: true }
    if (path.endsWith('/shows')) return []
    return [
      { id: 'a', display_name: 'Ryan', email: null, expires_at: '', status: 'waiting' },
      { id: 'b', display_name: 'Sam', email: 'sam@example.invalid', expires_at: '', status: 'joined' },
    ]
  })
  show()
  fireEvent.change(await screen.findByLabelText('Their name'), { target: { value: 'Ryan ' } })
  fireEvent.click(screen.getByRole('button', { name: 'Make a link' }))
  expect(await screen.findByLabelText('Link for Ryan')).toHaveValue('https://encore.test/#invite=secret')
  expect(screen.queryByRole('button', { name: 'Cancel link for Sam' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel link for Ryan' }))
  await waitFor(() => expect(request.mock.calls.some(([path, options]) =>
    path === '/v1/encore/invite-links/a' && options?.method === 'DELETE')).toBe(true))
  await waitFor(() => expect(screen.queryByLabelText('Link for Ryan')).not.toBeInTheDocument())
})

it('ticks the shows that mention the person and sends only the ticked ones', async () => {
  const row = (id: string, artist: string, guests: string[]) => ({ id, artist, date: '2026-06-12', venue: 'Rogers Centre', with: guests })
  request.mockImplementation(async (path: string, options?: RequestInit) => {
    if (path.endsWith('/access')) return { allowed: true }
    if (options?.method === 'POST') return { url: 'https://encore.test/#invite=secret' }
    if (path.endsWith('/shows')) return [row('a', 'First Act', ['Ryan Lee']), row('b', 'Second Act', ['Ryan']), row('c', 'Third Act', [])]
    return []
  })
  show()
  fireEvent.change(await screen.findByLabelText('Their name'), { target: { value: 'Ryan' } })
  fireEvent.click(await screen.findByRole('button', { name: /Second Act/ }))
  expect(screen.queryByRole('button', { name: /Third Act/ })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Add another show' }))
  fireEvent.click(screen.getByRole('button', { name: /Third Act/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Make a link' }))
  await screen.findByLabelText('Link for Ryan')
  expect(request.mock.calls.find(([, options]) => options?.method === 'POST')?.[1].body)
    .toBe('{"display_name":"Ryan","concert_ids":["a","c"]}')
})
