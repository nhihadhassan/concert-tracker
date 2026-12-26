import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, fetchLibrary, queuedReviewConcertId, sendQueuedMutation } from '../lib/api'
import {
  listOutbox,
  putMutations,
  queueMutation as persistMutation,
  readSnapshot,
  removeMutation,
  updateQueuedMutation,
  writeSnapshot,
} from '../lib/offline'
import { queuedConcertId, rebaseLater, withQueued } from '../lib/outboxChanges'
import type { ConflictState, LibraryResponse, QueuedMutation, ReviewWrite, SyncState } from '../types'

const LEGACY_LIBRARY_KEY = ['concert-library'] as const
// Realtime needed a signed-in Supabase client; without one the library polls instead.
const REFRESH_INTERVAL_MS = 60_000
// Sending the same change again cannot succeed with these, so later changes must not wait on it.
// A 409 belongs here only when the server sends no newer record to reconcile against.
const REJECTED_STATUSES = [400, 403, 404, 409, 413, 422]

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
  // A server that is briefly unavailable is tried again, waiting longer each time.
  const retryTimer = useRef<number | undefined>(undefined)
  const retryDelay = useRef(5_000)

  const query = useQuery({
    queryKey: libraryKey,
    // Run even without signal: the query itself falls back to the saved copy.
    networkMode: 'always',
    queryFn: async () => {
      try {
        const library = await fetchLibrary()
        // The saved copy is a convenience: a full or blocked store must not hide fresh data.
        await writeSnapshot(library, scope).catch(() => undefined)
        setOnline(true)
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
            retryDelay.current = 5_000
            setOnline(true)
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
            if (!(error instanceof ApiError) || error.status === 429 || error.status >= 500) {
              window.clearTimeout(retryTimer.current)
              retryTimer.current = window.setTimeout(() => void flushRef.current(), retryDelay.current)
              retryDelay.current = Math.min(retryDelay.current * 2, 60_000)
            }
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
      window.clearTimeout(retryTimer.current)
    }
  }, [refreshPending])

  const executeMutation = useCallback(async (
    mutation: QueuedMutation,
    optimisticUpdate: (library: LibraryResponse) => LibraryResponse,
  ) => {
    if (!active.current) return
    const current = queryClient.getQueryData<LibraryResponse>(libraryKey)
    const updated = current && optimisticUpdate(withQueued(current, await listOutbox(scope)))
    const row = updated?.concerts.find((concert) => concert.id === queuedConcertId(mutation))
    const optimistic = mutation.method === 'DELETE' ? (updated ? null : undefined) : row
    await persistMutation({ ...mutation, optimistic, ...(scope ? { scope } : {}) })
    if (updated) {
      queryClient.setQueryData<LibraryResponse>(libraryKey, updated)
      void writeSnapshot(updated, scope).catch(() => undefined)
    }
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
      // Same id and time, so it still goes out before the changes made after it.
      idempotencyKey: crypto.randomUUID(),
      body,
    }
    const later = rebaseLater(await listOutbox(scope), conflict.mutation, replacement)
    await putMutations([replacement, ...later])
    setConflict(null)
    await refreshPending()
    void flushRef.current()
  }, [conflict, refreshPending, scope])

  const reviewIssues = useMemo(() => outbox.filter((mutation) => mutation.reviewIssue), [outbox])
  const queuedReviewIds = useMemo(() => new Set(outbox.flatMap((mutation) => {
    const concertId = queuedReviewConcertId(mutation)
    return concertId ? [concertId] : []
  })), [outbox])
  const syncIssues = useMemo(() => outbox.filter((mutation) => mutation.syncIssue), [outbox])
  const pendingCount = outbox.length
  const library = useMemo(() => query.data ? withQueued(query.data, outbox) : null, [outbox, query.data])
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
    library,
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
