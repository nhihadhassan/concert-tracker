import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { apiRequest } from '../lib/api'
import { Welcome } from './Welcome'

vi.mock('../lib/api', () => ({ apiRequest: vi.fn() }))

const props = { userId: 'new', name: 'Sam Friend', eligible: true, friends: true, paused: false, onAddShow: vi.fn() }
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks() })

describe('Welcome', () => {
  it('walks a new account to a handle and does not return', async () => {
    vi.mocked(apiRequest).mockResolvedValue({ handle: null })
    const view = render(<Welcome {...props} />)
    click('Get started')
    click('Add a show')
    expect(props.onAddShow).toHaveBeenCalled()
    view.rerender(<Welcome {...props} paused />)
    expect(screen.queryByRole('dialog')).toBeNull()
    view.rerender(<Welcome {...props} eligible={false} />)
    fireEvent.change(screen.getByLabelText('Your handle'), { target: { value: 'Sam_F' } })
    click('Save and finish')
    await waitFor(() => expect(screen.getByRole('heading', { name: 'You’re in.' })).toBeTruthy())
    click('Open Encore')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(apiRequest).toHaveBeenCalledWith('/v1/friends/profile', { method: 'PUT', body: '{"handle":"sam_f"}' })
    view.unmount()
    render(<Welcome {...props} />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('stays away from a library that already has shows', () => {
    render(<Welcome {...props} eligible={false} />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('can be skipped, and has two steps without Friends', () => {
    render(<Welcome {...props} friends={false} />)
    expect(screen.getByText('1 of 2')).toBeTruthy()
    click('Skip')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(localStorage.getItem('encore-welcome:new')).toBe('1')
  })

  it('suggests the shows the inviter picked and adds the ticked ones', async () => {
    const show = (id: string, artist: string) => ({ id, artist, date: '2026-06-12', venue: 'Rogers Centre', image: null })
    vi.mocked(apiRequest).mockImplementation((path, init) => Promise.resolve(
      init?.method === 'POST' ? { added: 1 } : path === '/v1/encore/shared-shows' ? { from: 'Alex Lee', shows: [show('a', 'First Act'), show('b', 'Second Act')] } : { handle: null }))
    const onAdded = vi.fn()
    render(<Welcome {...props} onAdded={onAdded} />)
    click('Get started')
    await screen.findByRole('heading', { name: 'You werethere.' })
    fireEvent.click(screen.getByRole('button', { name: /Second Act/ }))
    click('Add 1 show')
    await screen.findByLabelText('Your handle')
    expect(onAdded).toHaveBeenCalled()
    expect(apiRequest).toHaveBeenCalledWith('/v1/encore/shared-shows', { method: 'POST', body: '{"ids":["a"]}' })
  })

  it('ends with the artists they listen to when the account has suggestions', async () => {
    const face = (artist: string) => ({ artist, key: artist.toLowerCase(), cover: null })
    vi.mocked(apiRequest).mockImplementation((path, init) => Promise.resolve(
      init?.method === 'PUT' ? {} : path.includes('/picker') ? { artists: ['Yeat', 'SZA'].map(face), picked: ['yeat'], answered: false }
        : path.includes('near=') ? { artists: [face('Future')] } : path === '/v1/encore/shared-shows' ? { from: null, shows: [] } : { handle: null }))
    render(<QueryClientProvider client={new QueryClient()}><Welcome {...props} scope="me" /></QueryClientProvider>)
    expect(screen.getByText('1 of 4')).toBeTruthy()
    click('Get started')
    click('Not now')
    await screen.findByLabelText('Your handle')
    click('Skip')
    await screen.findByRole('heading', { name: 'Who do youlisten to?' })
    fireEvent.click(await screen.findByRole('button', { name: 'SZA' }))
    await screen.findByRole('button', { name: 'Future' })
    click('Done')
    await screen.findByRole('heading', { name: 'You’re in.' })
    expect(screen.getByRole('link', { name: 'See your albums' })).toHaveAttribute('href', '/?view=albums')
    expect(apiRequest).toHaveBeenCalledWith('/v1/encore/taste/picks', expect.objectContaining({ method: 'PUT', body: '{"add":["Yeat","SZA"],"remove":[]}' }), undefined, 'me')
  })
})
