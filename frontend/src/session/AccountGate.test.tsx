import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AccountGate } from './AccountGate'

const clerk = vi.hoisted(() => ({
  auth: { isLoaded: false, isSignedIn: false as boolean | undefined, sessionId: null, getToken: async () => null },
  status: 'loading',
}))

vi.mock('@clerk/react', () => ({
  ClerkProvider: ({ children }: { children: React.ReactNode }) => children,
  SignIn: () => <p>Sign-in form</p>,
  SignUp: () => null,
  useAuth: () => clerk.auth,
  useClerk: () => ({ signOut: vi.fn(), status: clerk.status }),
}))
const clearSnapshots = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('../lib/offline', () => ({ clearSnapshots }))
vi.mock('../hooks/useCinematicMotion', () => ({
  useCinematicMotion: () => ({ disabled: true }),
  useCinematicScene: () => ({ ref: { current: null }, playing: false }),
}))
vi.mock('../components/SiteFooter', () => ({ SiteFooter: () => null }))

const saved = () => localStorage.getItem('encore-offline-profile')
const renderGate = () => render(
  <QueryClientProvider client={new QueryClient()}>
    <AccountGate publishableKey="pk_test"><p>Saved library</p></AccountGate>
  </QueryClientProvider>,
)
const online = (value: boolean) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value)

beforeEach(() => {
  localStorage.setItem('encore-offline-profile', JSON.stringify({ user_id: 'member' }))
  clerk.auth.isLoaded = false
  clerk.auth.isSignedIn = false
  clerk.status = 'loading'
  clearSnapshots.mockClear()
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('opens the saved library when sign-in cannot load without signal', async () => {
  online(false)
  renderGate()
  expect(await screen.findByText('Saved library')).toBeInTheDocument()
})

it('keeps the saved library when an unreachable service reports signed out', async () => {
  online(true)
  clerk.auth.isLoaded = true
  clerk.status = 'degraded'
  renderGate()
  expect(await screen.findByText('Saved library')).toBeInTheDocument()
  expect(saved()).not.toBeNull()
  expect(clearSnapshots).not.toHaveBeenCalled()
})

it('asks for sign-in and forgets the saved profile after a real sign-out', async () => {
  online(true)
  clerk.auth.isLoaded = true
  clerk.status = 'ready'
  renderGate()
  expect(await screen.findByText('Sign-in form')).toBeInTheDocument()
  expect(screen.queryByText('Saved library')).not.toBeInTheDocument()
  expect(saved()).toBeNull()
  await waitFor(() => expect(clearSnapshots).toHaveBeenCalled())
})

it('shows nothing from a previous member when there is no saved profile', () => {
  online(false)
  localStorage.clear()
  renderGate()
  expect(screen.queryByText('Saved library')).not.toBeInTheDocument()
})

it('replaces the endless spinner when sign-in never loads for a new visitor', async () => {
  online(true)
  localStorage.clear()
  vi.useFakeTimers()
  renderGate()
  await act(() => vi.advanceTimersByTimeAsync(8_000))
  expect(screen.getByRole('heading', { name: 'Sign-in unavailable' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
})

it('asks for an email instead of a password when a one-time link is opened', async () => {
  online(true)
  clerk.auth.isLoaded = true
  clerk.status = 'ready'
  window.location.hash = '#invite=secret'
  renderGate()
  expect(await screen.findByRole('heading', { name: 'Join Encore' })).toBeInTheDocument()
  expect(screen.queryByText('Sign-in form')).not.toBeInTheDocument()
  window.location.hash = ''
})
