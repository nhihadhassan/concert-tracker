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
        for (const mutation of queued) {
          if (!active.current) return
          if (mutation.reviewIssue) continue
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
              if (error.status === 409) {
                setConflict(conflictFromError(mutation, error))
                return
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
  const pendingCount = outbox.length
  const syncState = useMemo<SyncState>(() => {
    if (conflict) return 'conflict'
    if (!online) return 'offline'
    if (flushing) return 'syncing'
    if (syncError || query.isError) return 'error'
    if (pendingCount > reviewIssues.length) return 'pending'
    if (reviewIssues.length) return 'conflict'
    if (query.isLoading) return 'loading'
    return 'synced'
  }, [conflict, flushing, online, pendingCount, query.isError, query.isLoading, reviewIssues.length, syncError])

  return {
    conflict,
    discardConflict,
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
    syncState,
  }
}
