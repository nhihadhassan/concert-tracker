import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FirstRunSetup } from './FirstRunSetup'

const request = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ encoreKey: (scope: string) => [scope], previewRequest: request }))

afterEach(() => {
  cleanup()
  request.mockReset()
  window.history.replaceState(null, '', '/')
})

const run = (url: string, completed: boolean) => {
  window.history.replaceState(null, '', url)
  request.mockResolvedValue({ onboarding_completed: completed })
  const onNeeded = vi.fn()
  render(<QueryClientProvider client={new QueryClient()}>
    <FirstRunSetup scope="member:library" onNeeded={onNeeded} />
  </QueryClientProvider>)
  return onNeeded
}

it('opens setup for a new account arriving from an invitation', async () => {
  const onNeeded = run('/?__clerk_status=complete', false)
  await waitFor(() => expect(onNeeded).toHaveBeenCalledTimes(1))
})

it('stays put once setup is saved or skipped', async () => {
  const onNeeded = run('/', true)
  await waitFor(() => expect(request).toHaveBeenCalled())
  expect(onNeeded).not.toHaveBeenCalled()
})

it('leaves deep links alone', () => {
  expect(run('/?view=discover', false)).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})
