import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { InviteLinks } from './InviteLinks'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../lib/api', () => ({ apiRequest: request }))
beforeEach(() => { request.mockReset() })
const show = () => render(<QueryClientProvider client={new QueryClient()}><InviteLinks scope="one" /></QueryClientProvider>)

it('makes a link, and cancels only links nobody has used', async () => {
  request.mockImplementation(async (path: string, options?: RequestInit) => {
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

it('prints the name on the ticket, copies the link, and shortens a long list', async () => {
  const copy = vi.fn(() => Promise.resolve())
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: copy } })
  request.mockImplementation(async (path: string, options?: RequestInit) => {
    if (options?.method === 'POST') return { url: 'https://encore.test/#invite=secret' }
    if (path.endsWith('/shows')) return []
    return Array.from({ length: 7 }, (_, n) => ({ id: `${n}`, display_name: `Guest ${n}`, email: null, expires_at: '', status: 'joined' }))
  })
  const { container } = show()
  const ticket = () => container.querySelector('.ticket-main strong')
  expect(ticket()).toHaveTextContent('Your friend')
  fireEvent.change(screen.getByLabelText('Their name'), { target: { value: 'Ryan' } })
  expect(ticket()).toHaveTextContent('Ryan')

  expect(await screen.findByText('7 joined')).toBeInTheDocument()
  expect(screen.queryByText('Guest 6')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Show all 7' }))
  expect(screen.getByText('Guest 6')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Make a link' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Copy link' }))
  expect(await screen.findByRole('button', { name: 'Copied' })).toHaveFocus()
  expect(copy).toHaveBeenCalledWith('https://encore.test/#invite=secret')
  fireEvent.click(screen.getByRole('button', { name: 'Invite someone else' }))
  expect(await screen.findByLabelText('Their name')).toHaveValue('')
  vi.unstubAllGlobals()
})
