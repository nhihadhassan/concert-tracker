import { expect, it } from 'vitest'
import type { Concert, LibraryResponse, QueuedMutation } from '../types'
import { rebaseLater, withQueued } from './outboxChanges'

const show = (artist: string) => ({ id: 'a', artist }) as Concert
const change = (id: string, path: string, body: object, extra: Partial<QueuedMutation> = {}) =>
  ({ id, method: 'PATCH', path, body, ...extra }) as QueuedMutation

it('keeps unsent changes on top of server data', () => {
  const library = { concerts: [show('Old')] } as LibraryResponse
  const edit = change('1', '/v1/concerts/a', {}, { optimistic: show('New') })

  expect(withQueued(library, [edit]).concerts).toMatchObject([{ artist: 'New', pending: true }])
  expect(withQueued(library, [{ ...edit, optimistic: null }]).concerts).toEqual([])
  expect(withQueued(library, [{ ...edit, syncIssue: { message: 'No' } }])).toBe(library)
})

it('moves later edits of the same show onto the newer record', () => {
  const first = change('1', '/v1/concerts/a', { expected_row_version: 2 })
  const second = change('2', '/v1/concerts/a', { expected_row_version: 3 })
  const other = change('3', '/v1/concerts/b', { expected_row_version: 3 })

  expect(rebaseLater([first, second, other], first, { ...first, body: { expected_row_version: 7 } }))
    .toMatchObject([{ id: '2', body: { expected_row_version: 8 } }])
})
