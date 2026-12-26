import { openDB } from 'idb'
import type { LibraryResponse, QueuedMutation } from '../types'

const dbPromise = openDB('concert-tracker', 1, {
  upgrade(database) {
    database.createObjectStore('snapshots')
    database.createObjectStore('outbox', { keyPath: 'id' })
  },
})

export async function readSnapshot(scope?: string): Promise<LibraryResponse | null> {
  return (await dbPromise).get('snapshots', scope || 'library') ?? null
}

export async function writeSnapshot(library: LibraryResponse, scope?: string): Promise<void> {
  await (await dbPromise).put('snapshots', library, scope || 'library')
}

/** Changes still waiting to sync stay, so signing out never loses them. */
export async function clearSnapshots(): Promise<void> {
  await (await dbPromise).clear('snapshots')
}

export async function listOutbox(scope?: string): Promise<QueuedMutation[]> {
  const rows = await (await dbPromise).getAll('outbox')
  return rows.filter((row) => row.scope === scope).sort((left, right) => left.createdAt.localeCompare(right.createdAt))
}

export async function queueMutation(mutation: QueuedMutation): Promise<void> {
  await (await dbPromise).put('outbox', mutation)
}

export async function removeMutation(id: string): Promise<void> {
  await (await dbPromise).delete('outbox', id)
}

/** All or nothing, so queued changes are never left half rewritten. */
export async function putMutations(mutations: QueuedMutation[]): Promise<void> {
  const transaction = (await dbPromise).transaction('outbox', 'readwrite')
  for (const mutation of mutations) await transaction.store.put(mutation)
  await transaction.done
}

export async function updateQueuedMutation(previous: QueuedMutation, replacement?: QueuedMutation): Promise<boolean> {
  const transaction = (await dbPromise).transaction('outbox', 'readwrite')
  const current = await transaction.store.get(previous.id)
  if (current?.idempotencyKey !== previous.idempotencyKey || current.reviewIssue?.kind !== previous.reviewIssue?.kind) {
    await transaction.done
    return false
  }
  if (replacement) await transaction.store.put(replacement)
  else await transaction.store.delete(previous.id)
  await transaction.done
  return true
}
