import { expect, it } from 'vitest'
import type { Concert } from '../../types'
import { buildScrapbook, emptyScrapbook } from './scrapbookData'

const event = (id: string, fields: Partial<Concert>): Concert => ({
  id, artist: 'The Headliner', tour: null, date: '2026-07-31', venue: 'The Club',
  price: null, genre: null, projected: null, seat: null, status: 'Attended',
  type: 'Concert', setlist_url: null, spotify_url: null, image: null, notes: null,
  companions: null, row_version: 1, attendees: [], reviews: [], personal_rating: null, combined_rating: null,
  ...fields,
})

it('counts festivals separately, uses known venue cities and respects dated festival performances', () => {
  const prior = event('prior', { date: '2025-07-01', venue: 'The Club (5 Main St, Toronto, ON)' })
  const show = event('show', {})
  const repeat = event('repeat', { artist: 'the headliner', venue: 'The Club (Toronto)', date: '2026-08-08', image: '/real-art.jpg' })
  const festival = event('festival', { artist: 'The Festival', type: 'Music Festival', venue: 'The Park (Montréal)' })
  const details = emptyScrapbook()
  details.events.festival = {
    endDate: '2026-08-02',
    lineup: 'Opener | 2026-07-31\nNight Act | 2026-08-01\nFinal Act | 2026-08-02',
    songs: 'An encore | Final Act',
  }
  const recap = buildScrapbook([show, festival, repeat], details, [prior, show, festival, repeat])
  expect(recap.shows).toBe(2)
  expect(recap.festivals).toBe(1)
  expect(recap.missingCities).toBe(0)
  expect(recap.cities).toEqual(['Montréal', 'Toronto'])
  expect(recap.venues[0]).toMatchObject({ name: 'The Club', city: 'Toronto', count: 2 })
  expect(recap.artists).toHaveLength(4)
  expect(recap.artists[0]).toEqual({ name: 'The Headliner', image: '/real-art.jpg' })
  expect(recap.peak?.date).toBe('2026-08')
  expect(recap.peak?.artists.map((artist) => artist.name)).toEqual(['Night Act', 'Final Act', 'the headliner'])
  expect(recap.songs).toEqual([{ title: 'An encore', artist: 'Final Act', concertId: 'festival' }])
})
