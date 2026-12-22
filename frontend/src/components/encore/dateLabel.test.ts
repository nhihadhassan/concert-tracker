import { expect, it } from 'vitest'
import { dateLabel } from './discovery'

it.each([
  ['2027-01-10', '22:00', 'America/Toronto', 'Jan 10', '10:00 p.m.'],
  ['2027-07-10', '19:30:00', 'America/Vancouver', 'Jul 10', '10:30 p.m.'],
  ['2027-01-10', '23:00', 'America/Los_Angeles', 'Jan 11', '2:00 a.m.'],
  ['2027-01-10', '20:00', 'Europe/London', 'Jan 10', '3:00 p.m.'],
  ['2027-01-10', '20:00', null, 'Jan 10', '8:00 p.m.'],
])('shows %s %s %s in Toronto time', (date, time, zone, day, clock) => {
  const label = dateLabel(date, time, zone)
  expect(label).toContain(day)
  expect(label.replace(/\s/g, ' ')).toContain(clock)
  if (zone) expect(label).not.toContain(zone)
})

it('leaves the time out when none is listed', () => {
  expect(dateLabel('2027-01-10', null, 'America/Toronto')).not.toContain('·')
})
