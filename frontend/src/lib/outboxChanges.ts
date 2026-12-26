import type { LibraryResponse, QueuedMutation } from '../types'

export const queuedConcertId = ({ method, path, body }: QueuedMutation) =>
  method === 'POST' ? String((body as { id?: string }).id) : path.split('/')[3]

/** Server data with the changes it has not accepted yet laid back over it. */
export function withQueued(library: LibraryResponse, queued: QueuedMutation[]): LibraryResponse {
  let concerts = library.concerts
  for (const mutation of queued) {
    const row = mutation.optimistic
    if (row === undefined || mutation.syncIssue || mutation.reviewIssue) continue
    const id = queuedConcertId(mutation)
    if (row === null) concerts = concerts.filter((concert) => concert.id !== id)
    else if (concerts.some((concert) => concert.id === id)) {
      concerts = concerts.map((concert) => concert.id === id ? { ...row, pending: true } : concert)
    } else concerts = [{ ...row, pending: true }, ...concerts]
  }
  return concerts === library.concerts ? library : { ...library, concerts }
}

type Versioned = { expected_row_version?: number, expected_versions?: Record<string, number> }

/**
 * After the first change is moved onto the server's newer record, later edits of the same
 * part of that show still expect the old numbering. Move them by the same amount.
 */
export function rebaseLater(queued: QueuedMutation[], from: QueuedMutation, to: QueuedMutation): QueuedMutation[] {
  const before = from.body as Versioned | null
  const after = to.body as Versioned | null
  const attendance = from.path.endsWith('/attendees')
  const rowShift = Number(after?.expected_row_version) - Number(before?.expected_row_version)
  const later = queued.slice(queued.findIndex((row) => row.id === from.id) + 1)
  return later.flatMap((row) => {
    if (queuedConcertId(row) !== queuedConcertId(from) || row.path.endsWith('/attendees') !== attendance
        || row.path.endsWith('/review')) return []
    const body = { ...row.body as Versioned }
    if (attendance) {
      body.expected_versions = Object.fromEntries(Object.entries(body.expected_versions ?? {}).map(([user, version]) => {
        const shift = (after?.expected_versions?.[user] ?? NaN) - (before?.expected_versions?.[user] ?? NaN)
        return [user, version + (shift || 0)]
      }))
    } else if (body.expected_row_version !== undefined && rowShift) {
      body.expected_row_version += rowShift
    } else return []
    return [{ ...row, body }]
  })
}
