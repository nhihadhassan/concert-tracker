import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SignOutContext } from './AccountActions'
import { SessionError } from './SessionScreens'

afterEach(() => {
  cleanup()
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
