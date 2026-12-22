import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, fetchLibrary, queuedReviewConcertId, sendQueuedMutation } from '../lib/api'
import {
  listOutbox,
  queueMutation as persistMutation,
  readSnapshot,
  removeMutation,
  replaceMutation,
  updateQueuedMutation,
  writeSnapshot,
} from '../lib/offline'
import type { ConflictState, LibraryResponse, QueuedMutation, ReviewWrite, SyncState } from '../types'

const LEGACY_LIBRARY_KEY = ['concert-library'] as const
// Realtime needed a signed-in Supabase client; without one the library polls instead.
const REFRESH_INTERVAL_MS = 60_000
// Sending the same change again cannot succeed with these, so later changes must not wait on it.
// A 409 belongs here only when the server sends no newer record to reconcile against.
const REJECTED_STATUSES = [400, 403, 404, 409, 413, 422]

const queuedConcertId = ({ method, path, body }: QueuedMutation) =>
  method === 'POST' ? String((body as { id?: string }).id) : path.split('/')[3]

const conflictFromError = (mutation: QueuedMutation, error: ApiError): ConflictState => {
  const detail = error.detail && typeof error.detail === 'object'
    ? error.detail as { current?: Record<string, unknown>; message?: string }
    : null
  return {
    mutation,
    current: detail?.current ?? null,
    message: detail?.message ?? error.message,
  }
}

export function useConcertLibrary(scope?: string) {
  const libraryKey = useMemo(() => scope ? [...LEGACY_LIBRARY_KEY, scope] : LEGACY_LIBRARY_KEY, [scope])
  const active = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const queryClient = useQueryClient()
  const [outbox, setOutbox] = useState<QueuedMutation[]>([])
  const [online, setOnline] = useState(() => navigator.onLine)
  const [flushing, setFlushing] = useState(false)
  const [conflict, setConflict] = useState<ConflictState | null>(null)
  const [syncError, setSyncError] = useState('')
  const flushingRef = useRef(false)
  const flushRequested = useRef(false)
  const flushRef = useRef<() => Promise<void>>(async () => undefined)

  const query = useQuery({
    queryKey: libraryKey,
    // Run even without signal: the query itself falls back to the saved copy.
    networkMode: 'always',
    queryFn: async () => {
      try {
        const library = await fetchLibrary()
        await writeSnapshot(library, scope)
        return library
      } catch (error) {
        if (error instanceof ApiError && error.status < 500) throw error
        const snapshot = await readSnapshot(scope)
        if (snapshot) return snapshot
        throw error
      }
    },
    refetchInterval: REFRESH_INTERVAL_MS,
    refetchOnWindowFocus: true,
  })

  const refreshPending = useCallback(async () => {
    setOutbox(await listOutbox(scope))
  }, [scope])

  const flushOutbox = useCallback(async () => {
    if (!navigator.onLine || conflict) return
    if (flushingRef.current) {
      flushRequested.current = true
      return
    }
    flushingRef.current = true
    setFlushing(true)
    setSyncError('')
    let refreshLibrary = false
    try {
      do {
        flushRequested.current = false
        const queued = await listOutbox(scope)
        // Changes to a show that was never created wait until that is fixed.
        const uncreated = new Set(queued.filter((row) => row.method === 'POST' && row.syncIssue).map(queuedConcertId))
        for (const mutation of queued) {
          if (!active.current) return
          if (mutation.reviewIssue || mutation.syncIssue || uncreated.has(queuedConcertId(mutation))) continue
          try {
            await sendQueuedMutation(mutation)
            await updateQueuedMutation(mutation)
            refreshLibrary = true
            await refreshPending()
          } catch (error) {
            if (error instanceof ApiError) {
              const kind = error.status === 409 ? 'stale'
                : error.status === 422 ? 'invalid'
                  : error.status === 404 ? 'missing' : null
              if (kind && queuedReviewConcertId(mutation)) {
                // Keep the exact draft and its original row version. Retrying a
                // stale review against the latest version would overwrite it.
                await updateQueuedMutation(mutation, { ...mutation, reviewIssue: { kind, message: error.message } })
                refreshLibrary = true
                await refreshPending()
                continue
              }
              const clash = error.status === 409 ? conflictFromError(mutation, error) : null
              if (clash?.current) {
                setConflict(clash)
                return
              }
              if (REJECTED_STATUSES.includes(error.status)) {
                await updateQueuedMutation(mutation, { ...mutation, syncIssue: { message: error.message } })
                if (mutation.method === 'POST') uncreated.add(queuedConcertId(mutation))
                refreshLibrary = true
                await refreshPending()
                continue
              }
            }
            if (!(error instanceof ApiError)) setOnline(false)
            setSyncError(error instanceof Error ? error.message : 'Pending changes could not sync.')
            return
          }
        }
        if (refreshLibrary) {
          refreshLibrary = false
          await queryClient.invalidateQueries({ queryKey: libraryKey })
        }
      } while (flushRequested.current)
    } finally {
      if (refreshLibrary) await queryClient.invalidateQueries({ queryKey: libraryKey })
      flushingRef.current = false
      setFlushing(false)
    }
  }, [conflict, libraryKey, queryClient, refreshPending, scope])

  flushRef.current = flushOutbox

  useEffect(() => {
    void refreshPending().then(() => {
      if (navigator.onLine) void flushRef.current()
    })
    const handleOnline = () => {
      setOnline(true)
      void flushRef.current()
    }
    const handleOffline = () => setOnline(false)
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [refreshPending])

  const executeMutation = useCallback(async (
    mutation: QueuedMutation,
    optimisticUpdate: (library: LibraryResponse) => LibraryResponse,
  ) => {
    if (!active.current) return
    await persistMutation(scope ? { ...mutation, scope } : mutation)
    queryClient.setQueryData<LibraryResponse>(libraryKey, (current) => {
      if (!current) return current
      const updated = optimisticUpdate(current)
      void writeSnapshot(updated, scope)
      return updated
    })
    await refreshPending()
    if (navigator.onLine) await flushRef.current()
  }, [libraryKey, queryClient, refreshPending, scope])

  const replaceRejectedReview = useCallback(async (rejected: QueuedMutation, review: ReviewWrite) => {
    const original = rejected.body as ReviewWrite
    if (!queuedReviewConcertId(rejected) || rejected.reviewIssue?.kind !== 'invalid'
        || !await updateQueuedMutation(rejected, {
          ...rejected,
          idempotencyKey: crypto.randomUUID(),
          body: { ...review, id: original.id, expected_row_version: original.expected_row_version },
          reviewIssue: undefined,
        })) {
      throw new Error('This pending review changed. Close the editor and check sync again.')
    }
    await refreshPending()
    await flushRef.current()
  }, [refreshPending])

  const discardReviewDraft = useCallback(async (draft: QueuedMutation) => {
    if (!draft.reviewIssue || !queuedReviewConcertId(draft) || !await updateQueuedMutation(draft)) {
      throw new Error('This pending review changed. Close the editor and check sync again.')
    }
    await refreshPending()
  }, [refreshPending])

  const retryRejected = useCallback(async (rejected: QueuedMutation, body = rejected.body) => {
    if (!await updateQueuedMutation(rejected, {
      ...rejected,
      idempotencyKey: crypto.randomUUID(),
      body,
      syncIssue: undefined,
    })) throw new Error('This pending change is no longer waiting. Close the editor and check sync again.')
    await refreshPending()
    await flushRef.current()
  }, [refreshPending])

  const discardRejected = useCallback(async (rejected: QueuedMutation) => {
    if (rejected.method === 'POST') {
      // Nothing queued for a show that will not exist can ever be saved.
      const concertId = queuedConcertId(rejected)
      for (const row of await listOutbox(scope)) {
        if (queuedConcertId(row) === concertId) await removeMutation(row.id)
      }
    } else await removeMutation(rejected.id)
    await refreshPending()
    await queryClient.invalidateQueries({ queryKey: libraryKey })
    await flushRef.current()
  }, [libraryKey, queryClient, refreshPending, scope])

  const discardConflict = useCallback(async () => {
    if (!conflict) return
    await removeMutation(conflict.mutation.id)
    setConflict(null)
    await refreshPending()
    await queryClient.invalidateQueries({ queryKey: libraryKey })
    void flushRef.current()
  }, [conflict, libraryKey, queryClient, refreshPending])

  const retryConflict = useCallback(async () => {
    if (!conflict?.current || queuedReviewConcertId(conflict.mutation)) return
    const rowVersion = Number(conflict.current.row_version)
    const body = conflict.mutation.body && typeof conflict.mutation.body === 'object'
      ? { ...conflict.mutation.body as Record<string, unknown> }
      : {}
    if (conflict.mutation.path.endsWith('/attendees')) {
      const userId = String(conflict.current.user_id ?? '')
      body.expected_versions = {
        ...(body.expected_versions as Record<string, number> ?? {}),
        [userId]: rowVersion,
      }
    } else {
      body.expected_row_version = rowVersion
    }
    const replacement: QueuedMutation = {
      ...conflict.mutation,
      id: crypto.randomUUID(),
      idempotencyKey: crypto.randomUUID(),
      body,
      createdAt: new Date().toISOString(),
    }
    await removeMutation(conflict.mutation.id)
    await replaceMutation(replacement)
    setConflict(null)
    await refreshPending()
    void flushRef.current()
  }, [conflict, refreshPending])

  const reviewIssues = useMemo(() => outbox.filter((mutation) => mutation.reviewIssue), [outbox])
  const queuedReviewIds = useMemo(() => new Set(outbox.flatMap((mutation) => {
    const concertId = queuedReviewConcertId(mutation)
    return concertId ? [concertId] : []
  })), [outbox])
  const syncIssues = useMemo(() => outbox.filter((mutation) => mutation.syncIssue), [outbox])
  const pendingCount = outbox.length
  const syncState = useMemo<SyncState>(() => {
    if (conflict) return 'conflict'
    if (!online) return 'offline'
    if (flushing) return 'syncing'
    if (syncError || query.isError || syncIssues.length) return 'error'
    if (pendingCount > reviewIssues.length) return 'pending'
    if (reviewIssues.length) return 'conflict'
    if (query.isLoading) return 'loading'
    return 'synced'
  }, [conflict, flushing, online, pendingCount, query.isError, query.isLoading, reviewIssues.length, syncError, syncIssues.length])

  return {
    conflict,
    discardConflict,
    discardRejected,
    discardReviewDraft,
    error: syncError || (query.error instanceof Error ? query.error.message : ''),
    executeMutation,
    flushOutbox,
    library: query.data ?? null,
    pendingCount,
    queuedReviewIds,
    reviewIssues,
    replaceRejectedReview,
    refetch: query.refetch,
    retryConflict,
    retryRejected,
    syncIssues,
    syncState,
  }
}
