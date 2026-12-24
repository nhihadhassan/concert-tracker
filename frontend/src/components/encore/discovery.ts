import { useQuery } from '@tanstack/react-query'
import { apiRequest } from '../../lib/api'

export type ConcertEntry = {
  id: string
  artist: string
  artist_key?: string
  artist_state?: 'interested' | 'ignored' | null
  title: string
  venue: string
  venue_id: string | null
  city: string | null
  date: string | null
  time: string | null
  zone: string | null
  status: string | null
  image: string | null
  ticket_url: string | null
  genre: string | null
  distance_km: number | null
  reason: string | null
  reason_score?: number | null
  saved: boolean
  journal_id: string | null
  journal_needs_review: boolean
}
type DiscoverResult = {
  configured: boolean
  metro?: string
  entries: ConcertEntry[]
  checked_at: string | null
}
export type Filters = {
  artist: string
  venue: string
  city: string
  festival: string
  days: string
  savedOnly: boolean
}

const base = '/v1/encore'

/** Why a show is listed. A score in it is written in the member's own scale. */
export const discoverReason = (entry: { reason: string | null; reason_score?: number | null }, format: (score: number) => string) =>
  entry.reason_score == null ? entry.reason : entry.reason?.replace('{score}', format(entry.reason_score)) ?? null

export const discoverArtistLink = (artist: string) => `/?view=discover&artist=${encodeURIComponent(artist)}`

const TORONTO = 'America/Toronto'

/** How far a zone's clock is ahead of UTC at a given moment, in milliseconds. */
const zoneOffset = (instant: number, zone: string) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instant)
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value)
  return Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second')) - instant
}

/** The same moment on a Toronto clock. A show with no time or an unknown zone is left as listed. */
const inToronto = (date: string, time: string, zone: string | null) => {
  const wall = Date.parse(`${date}T${time.length === 5 ? `${time}:00` : time}Z`)
  if (Number.isNaN(wall)) return null
  if (!zone || zone === TORONTO) return wall
  try {
    const instant = wall - zoneOffset(wall - zoneOffset(wall, zone), zone)
    return instant + zoneOffset(instant, TORONTO)
  } catch {
    return wall
  }
}

/** Times read as 12-hour Toronto time, so no zone is printed. */
export const dateLabel = (date: string | null, time: string | null, zone: string | null) => {
  if (!date) return 'Date to be announced'
  const local = time ? inToronto(date, time, zone) : null
  const parsed = new Date(local ?? Date.parse(`${date}T12:00:00Z`))
  const day = Number.isNaN(parsed.getTime())
    ? date
    : parsed.toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      })
  if (local === null) return `${day}${time ? ` · ${time}` : ''}`
  const clock = parsed.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'UTC' })
  return `${day} · ${clock}`
}

export function useEvents(scope: string, filters: Filters) {
  const params = new URLSearchParams({
    artist: filters.artist,
    venue: filters.venue,
    city: filters.city,
    festival: filters.festival,
    days: filters.days,
    saved_only: String(filters.savedOnly),
  })
  return useQuery({
    queryKey: ['encore-discover', scope, params.toString()],
    queryFn: () => apiRequest<DiscoverResult>(`${base}/discover?${params}`, {}, undefined, scope),
    staleTime: 60_000,
  })
}

export function useNearbyShows(scope: string, days: number) {
  return useEvents(scope, {
    artist: '',
    venue: '',
    city: '',
    festival: '',
    days: String(days),
    savedOnly: false,
  })
}
