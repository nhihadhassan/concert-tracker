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

export const discoverArtistLink = (artist: string) => `/?view=discover&artist=${encodeURIComponent(artist)}`

export const dateLabel = (date: string | null, time: string | null, zone: string | null) => {
  if (!date) return 'Date to be announced'
  const parsed = new Date(`${date}T12:00:00Z`)
  const day = Number.isNaN(parsed.getTime())
    ? date
    : parsed.toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      })
  return `${day}${time ? ` · ${time}${zone ? ` ${zone}` : ''}` : ''}`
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
