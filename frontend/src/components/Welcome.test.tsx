import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
})
