import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SignOutContext } from './AccountActions'
import { EncoreLoading, SessionError } from './SessionScreens'

afterEach(() => {
  cleanup()
  localStorage.clear()
  window.history.replaceState(null, '', '/')
})

it('lets someone with a bad invitation sign out and drops the spent link', () => {
  window.history.replaceState(null, '', '/?join=spent&__clerk_ticket=old')
  const signOut = vi.fn()
  render(<SignOutContext.Provider value={signOut}>
    <SessionError message="This Encore invitation is no longer valid" />
  </SignOutContext.Provider>)
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  expect(signOut).toHaveBeenCalled()
  expect(window.location.search).toBe('')
  expect(screen.getByRole('link', { name: 'Get help' })).toHaveAttribute('href', '/privacy.html#help')
})

it('offers no sign out when accounts are off', () => {
  render(<SessionError message="" />)
  expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument()
})

it('explains a refused invitation without offering a retry that cannot work', () => {
  render(<SessionError message="This Encore invitation is no longer valid" />)
  expect(screen.getByRole('heading', { name: 'This invite won’t work' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
})

it('shows the last member’s tabs while opening, and none to someone new', () => {
  const first = render(<EncoreLoading />)
  expect(screen.queryByRole('navigation', { name: 'Primary navigation' })).not.toBeInTheDocument()
  first.unmount()
  localStorage.setItem('encore-offline-profile', JSON.stringify({ user_id: 'member', commercial_enabled: true }))
  render(<EncoreLoading />)
  expect(screen.getByRole('link', { name: 'Activity' })).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Live Recap' })).not.toBeInTheDocument()
})
