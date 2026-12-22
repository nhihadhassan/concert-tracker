import { render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DateCue } from './ConcertCardMeta'

beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 11, 22, 20) }))
afterEach(() => vi.useRealTimers())

it.each([
  ['2026-12-22', 'Today', 'now'],
  ['2026-12-23', 'Tomorrow', 'now'],
  ['2026-12-29', 'In 7 days', 'week'],
  ['2027-01-10', 'In 2 weeks', 'month'],
  ['2027-03-07', 'In 2 months', 'later'],
])('labels %s as %s', (date, label, tone) => {
  const { container } = render(<DateCue date={date} />)
  expect(container.textContent).toBe(label)
  expect(container.firstElementChild?.getAttribute('data-tone')).toBe(tone)
})

it.each([null, '2026-12-21'])('shows nothing for %s', (date) => {
  expect(render(<DateCue date={date} />).container.textContent).toBe('')
})
