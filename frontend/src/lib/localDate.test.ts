import { expect, it } from 'vitest'
import { daysUntil, localDate } from './localDate'

it('uses the day on the device late in the evening', () => {
  expect(localDate(new Date(2026, 11, 21, 23, 59))).toBe('2026-12-21')
  expect(localDate(new Date(2026, 0, 5, 0, 1))).toBe('2026-01-05')
})

it('counts whole calendar days, so a show today is zero days away', () => {
  expect(daysUntil('2026-12-21', '2026-12-21')).toBe(0)
  expect(daysUntil('2026-12-22', '2026-12-21')).toBe(1)
  expect(daysUntil('2027-03-15', '2027-03-13')).toBe(2)
})
