import { openDB } from 'idb'
import type { Concert } from '../../types'

export const profileFields = [
  ['name', 'Name'], ['title', 'Subtitle'], ['birthplace', 'Birthplace'], ['height', 'Height'],
  ['eyes', 'Eyes'], ['hair', 'Hair'], ['gender', 'Gender'], ['signature', 'Signature'],
] as const

export interface EventDetails {
  city?: string
  endDate?: string
  festival?: boolean
  lineup?: string
  songs?: string
}

export interface ScrapbookDetails {
  profile: Record<string, string>
  events: Record<string, EventDetails>
  photos: Record<string, string>
}

export const emptyScrapbook = (): ScrapbookDetails => ({ profile: {}, events: {}, photos: {} })

const database = () => openDB('encore-wrapped-scrapbook', 1, {
  upgrade(db) { db.createObjectStore('years') },
})

export async function readScrapbook(key: string) {
  const db = await database()
  try {
    return (await db.get('years', key) as ScrapbookDetails | undefined) ?? emptyScrapbook()
  } finally {
    db.close()
  }
}

export async function saveScrapbook(key: string, details: ScrapbookDetails) {
  const db = await database()
  try {
    await db.put('years', details, key)
  } finally {
    db.close()
  }
}

export async function readPhoto(file: File) {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Photo conversion unavailable')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/webp', 0.86)
  } finally {
    URL.revokeObjectURL(url)
  }
}

const keyOf = (name: string) => name.trim().toLocaleLowerCase('en-CA')
const lines = (value = '') => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)

const venueParts = (label: string) => {
  const fullLabel = label.trim()
  const match = /^(.*?)\s*\(([^()]*)\)$/.exec(fullLabel)
  const location = match?.[2].trim() ?? ''
  const address = location.split(',').map((part) => part.trim())
  const city = address.length >= 3 ? address[1] : /^\p{L}[\p{L}\p{M} .’'-]*$/u.test(location) ? location : ''
  return { name: match?.[1].trim() || fullLabel, city }
}

export const isFestival = (concert: Concert) => /\bfestival\b/i.test(concert.type)

const recordArtist = (artists: Map<string, { name: string; image?: string }>, name: string, image?: string) => {
  const key = keyOf(name)
  const previous = artists.get(key)
  if (key && !previous?.image) artists.set(key, { name: previous?.name ?? name.trim(), image })
}

export function buildScrapbook(concerts: Concert[], details: ScrapbookDetails, archive = concerts) {
  const artists = new Map<string, { name: string; image?: string }>()
  const cities = new Map<string, string>()
  const venues = new Map<string, { key: string; name: string; city: string; count: number }>()
  const months = new Map<string, { events: number; artists: Map<string, { name: string; image?: string }> }>()
  const monthOf = (date: string) => {
    const monthKey = date.slice(0, 7)
    const month = months.get(monthKey) ?? { events: 0, artists: new Map() }
    months.set(monthKey, month)
    return month
  }
  const songs: { title: string; artist: string; concertId: string }[] = []
  let festivals = 0
  let shows = 0
  let missingCities = 0

  // Reuse explicit city labels for older records that share an unambiguous venue name.
  const knownCities = new Map<string, Map<string, string>>()
  for (const concert of archive) {
    const venue = venueParts(concert.venue)
    const city = details.events[concert.id]?.city?.trim() || venue.city
    if (!city) continue
    const venueKey = keyOf(venue.name)
    const candidates = knownCities.get(venueKey) ?? new Map<string, string>()
    candidates.set(keyOf(city), city)
    knownCities.set(venueKey, candidates)
  }

  const events = concerts.map((concert) => {
    const extra = details.events[concert.id] ?? {}
    const venue = venueParts(concert.venue)
    const candidates = knownCities.get(keyOf(venue.name))
    const city = extra.city?.trim() || venue.city || (candidates?.size === 1 ? candidates.values().next().value : '') || ''
    const festival = extra.festival ?? isFestival(concert)
    if (festival) festivals += 1
    else shows += 1
    if (city) cities.set(keyOf(city), city)
    else missingCities += 1
    if (venue.name) {
      const venueKey = keyOf(`${venue.name}|${city}`)
      const previous = venues.get(venueKey)
      venues.set(venueKey, { key: venueKey, name: venue.name, city, count: (previous?.count ?? 0) + 1 })
    }

    const endDate = extra.endDate && extra.endDate >= concert.date ? extra.endDate : ''
    const month = monthOf(concert.date)
    month.events += 1
    if (!festival) {
      recordArtist(artists, concert.artist, concert.image ?? undefined)
      recordArtist(month.artists, concert.artist, concert.image ?? undefined)
    }
    for (const entry of lines(extra.lineup)) {
      const [name, date] = entry.split('|').map((part) => part.trim())
      if (!name) continue
      const performanceDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date)
        && date >= concert.date && date <= (endDate || concert.date) && date.slice(0, 4) === concert.date.slice(0, 4)
        && Number.isFinite(Date.parse(date)) ? date : concert.date
      recordArtist(artists, name)
      recordArtist(monthOf(performanceDate).artists, name)
    }

    for (const entry of lines(extra.songs)) {
      const [title, ...credits] = entry.split('|')
      if (title.trim()) songs.push({ title: title.trim(), artist: credits.join('|').trim() || concert.artist, concertId: concert.id })
    }

    return { concert, venue: venue.name, city, festival, endDate }
  })

  const peak = [...months.entries()].sort(([leftDate, left], [rightDate, right]) =>
    right.artists.size - left.artists.size || right.events - left.events || leftDate.localeCompare(rightDate))[0]

  return {
    events, shows, festivals, missingCities, songs,
    artists: [...artists.values()],
    cities: [...cities.values()].sort((a, b) => a.localeCompare(b)),
    venues: [...venues.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    peak: peak ? {
      date: peak[0],
      artists: [...peak[1].artists.values()].map((artist) => ({ ...artist, image: artist.image ?? artists.get(keyOf(artist.name))?.image })),
    } : null,
  }
}
