import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { ApiError, sendQueuedMutation } from '../lib/api'
import type { QueuedMutation, ReviewWrite } from '../types'
import { useConcertLibrary } from './useConcertLibrary'

const rows = vi.hoisted(() => new Map<string, QueuedMutation>())

vi.mock('../lib/offline', () => ({
  listOutbox: async () => [...rows.values()],
  queueMutation: async (mutation: QueuedMutation) => { rows.set(mutation.id, mutation) },
  updateQueuedMutation: async (previous: QueuedMutation, replacement?: QueuedMutation) => {
    const current = rows.get(previous.id)
    if (current?.idempotencyKey !== previous.idempotencyKey || current.reviewIssue?.kind !== previous.reviewIssue?.kind) return false
    if (replacement) rows.set(previous.id, replacement)
    else rows.delete(previous.id)
    return true
  },
  readSnapshot: async () => null,
  writeSnapshot: async () => undefined,
}))

vi.mock('../lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/api')>(),
  fetchLibrary: vi.fn().mockResolvedValue({ concerts: [] }),
  sendQueuedMutation: vi.fn().mockResolvedValue({}),
}))

const makeMutation = (id: string, path: string, body: unknown): QueuedMutation => ({
  id,
  idempotencyKey: id,
  method: 'PUT',
  path,
  body,
  label: id,
  createdAt: '2026-12-13T00:00:00Z',
})

function renderLibrary() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(useConcertLibrary, { wrapper })
}

beforeEach(() => {
  rows.clear()
  vi.mocked(sendQueuedMutation).mockReset().mockResolvedValue({
    concert_id: 'fixture',
    message: 'Saved',
    resource_row_version: 2,
    replayed: false,
  })
})

it('parks stale and invalid reviews, syncs the following edit, and skips parked drafts after reload', async () => {
  const stale = makeMutation('older', '/v1/concerts/first/review', { expected_row_version: 2 })
  const invalid = makeMutation('invalid', '/v1/concerts/second/review', { expected_row_version: 1 })
  const attendance = makeMutation('attendance', '/v1/concerts/first/attendees', { attendee_user_ids: [] })
  const following = makeMutation('following', '/v1/concerts/third/attendees', { attendee_user_ids: [] })
  for (const mutation of [stale, invalid, attendance]) rows.set(mutation.id, mutation)

  vi.mocked(sendQueuedMutation)
    .mockRejectedValueOnce(new ApiError(409, 'A newer review is saved', { current: { row_version: 3 } }))
    .mockRejectedValueOnce(new ApiError(422, 'Add an override reason', null))
  const { result, unmount } = renderLibrary()

  await waitFor(() => expect(result.current.syncState).toBe('conflict'))
  expect(vi.mocked(sendQueuedMutation).mock.calls.map(([mutation]) => mutation.id)).toEqual(['older', 'invalid', 'attendance'])
  expect(result.current.conflict).toBeNull()
  expect(result.current.reviewIssues.map((draft) => draft.reviewIssue?.kind)).toEqual(['stale', 'invalid'])
  expect(rows.get(stale.id)?.body).toEqual(stale.body)
  expect(rows.has(attendance.id)).toBe(false)
  unmount()

  rows.set(following.id, following)
  const reopened = renderLibrary()
  await waitFor(() => expect(rows.has(following.id)).toBe(false))
  await waitFor(() => expect(reopened.result.current.syncState).toBe('conflict'))
  expect(vi.mocked(sendQueuedMutation).mock.calls.map(([mutation]) => mutation.id)).toEqual(['older', 'invalid', 'attendance', 'following'])
  expect(reopened.result.current.reviewIssues).toHaveLength(2)
  await act(async () => {
    await expect(reopened.result.current.replaceRejectedReview(rows.get(stale.id)!, {} as ReviewWrite))
      .rejects.toThrow('This pending review changed.')
  })
})

it('retries a corrected review with its original identity and version', async () => {
  const original = { id: 'saved-review', expected_row_version: 2, override_rating: 9, override_reason: null } as ReviewWrite
  const rejected: QueuedMutation = {
    ...makeMutation('invalid', '/v1/concerts/first/review', original),
    reviewIssue: { kind: 'invalid', message: 'Add an override reason' },
  }
  rows.set(rejected.id, rejected)
  const { result } = renderLibrary()
  await waitFor(() => expect(result.current.syncState).toBe('conflict'))

  await act(async () => {
    await result.current.replaceRejectedReview(rejected, {
      ...original, id: 'other-review', expected_row_version: 9, override_reason: 'Fixture reason',
    })
  })

  expect(sendQueuedMutation).toHaveBeenCalledTimes(1)
  expect(sendQueuedMutation).toHaveBeenCalledWith(expect.objectContaining({
    id: rejected.id,
    body: { ...original, override_reason: 'Fixture reason' },
  }))
  expect(rows.size).toBe(0)
  expect(result.current.syncState).toBe('synced')
})

it('parks a rejected change, keeps syncing other shows, and resends the correction', async () => {
  const create: QueuedMutation = { ...makeMutation('create', '/v1/concerts', { id: 'new', notes: 'too long' }), method: 'POST' }
  const dependent = makeMutation('dependent', '/v1/concerts/new/attendees', {})
  const other = makeMutation('other', '/v1/concerts/other/attendees', {})
  for (const mutation of [create, dependent, other]) rows.set(mutation.id, mutation)
  vi.mocked(sendQueuedMutation).mockRejectedValueOnce(new ApiError(422, 'notes are too long', null))

  const { result } = renderLibrary()

  await waitFor(() => expect(rows.has(other.id)).toBe(false))
  await waitFor(() => expect(result.current.syncIssues).toHaveLength(1))
  expect(result.current.syncState).toBe('error')
  expect([...rows.keys()]).toEqual(['create', 'dependent'])

  await act(() => result.current.retryRejected(result.current.syncIssues[0], { id: 'new', notes: 'short' }))

  await waitFor(() => expect(rows.size).toBe(0))
  expect(vi.mocked(sendQueuedMutation).mock.calls.map(([mutation]) => mutation.id)).toEqual(['create', 'other', 'create', 'dependent'])
  expect(vi.mocked(sendQueuedMutation).mock.calls[2][0].body).toEqual({ id: 'new', notes: 'short' })
})
