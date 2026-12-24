import { createContext, useContext } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { importSpotifyAlbum, searchSpotifyAlbums } from '../../lib/api'
import type { Album, SpotifyAlbumOption } from '../../types'
import { encoreKey, jsonWrite, previewRequest } from './api'

export interface CatalogAlbum {
  id: number
  title: string
  artist: string
  released: string | null
  artwork_url: string | null
  store_url: string | null
}

export type AlbumAnswer = 'seen' | 'saved' | 'known' | 'dismissed'

/** Any album Encore suggests, whatever the reason. */
export interface SuggestedAlbum {
  album: CatalogAlbum
  journal_album_id: string | null
  reviewed?: boolean
}

export interface ShowAlbumEntry extends SuggestedAlbum {
  concert_id: string
  artist: string
  artist_key: string
  /** The festival's name, when this act was part of one. */
  festival: string | null
  tour: string | null
  date: string
  venue: string
  when: 'before' | 'after'
  show_score: number | null
  source: 'tour' | 'setlist' | 'recent' | 'known' | 'you' | 'members'
  source_name: string | null
  source_url: string | null
  guess: boolean
  answer: AlbumAnswer | null
  reviewed: boolean
  album_score: number | null
}

/** An album suggested because of what someone likes, not a single show. */
export interface TastePick extends SuggestedAlbum {
  kind: 'deeper' | 'classic' | 'meet' | 'new' | 'friend' | 'heard' | 'surprise' | 'night'
  /** `{score}` stands for `show_score`, in the member's own scale. */
  reason: string
  show_score: number | null
  answer: 'saved' | null
}

export type PickAnswer = 'later' | 'saved' | 'known' | 'dismissed'

export interface AfterPage {
  feeling: 'high' | 'middling' | 'low' | null
  picks: TastePick[]
}

export interface UpNextPage {
  enabled: boolean
  learning: boolean
  entries: ShowAlbumEntry[]
  picks: TastePick[]
  prompt: string | null
  looking: boolean
}

export interface ShowAlbumPage {
  entry: ShowAlbumEntry | null
  looking: boolean
  has_album: boolean
  festival: string | null
  /** Who they saw there, when it was a festival. */
  acts: string[]
}

/** What a suggestion can do. Null when suggestions are not part of this account. */
export interface AlbumSuggestions {
  scope: string
  onReview: (entry: SuggestedAlbum) => Promise<void>
  /** Saves a score on its own, with no writing. */
  onScore: (entry: SuggestedAlbum, score: number) => Promise<void>
  onNotice: (message: string) => void
}

export const AlbumSuggestionContext = createContext<AlbumSuggestions | null>(null)
export const useAlbumSuggestions = () => useContext(AlbumSuggestionContext)

export const showAlbumsKey = (scope: string) => [...encoreKey(scope), 'show-albums'] as const

const LOOKUP_POLL_MS = 4000
const MAX_POLLS = 20
// Lookups take a few seconds each. Give up quietly instead of asking forever.
const whileLooking = (query: { state: { data?: { looking: boolean }, dataUpdateCount: number } }) =>
  query.state.data?.looking && query.state.dataUpdateCount < MAX_POLLS ? LOOKUP_POLL_MS : false

export const useUpNext = (scope: string | undefined) => useQuery({
  queryKey: [...showAlbumsKey(scope ?? ''), 'up-next'],
  enabled: Boolean(scope),
  queryFn: () => previewRequest<UpNextPage>(scope!, '/taste/up-next'),
  refetchInterval: whileLooking,
})

export const useShowAlbum = (scope: string | undefined, concertId: string, enabled = true) => useQuery({
  queryKey: [...showAlbumsKey(scope ?? ''), 'show', concertId],
  enabled: Boolean(scope) && enabled,
  queryFn: () => previewRequest<ShowAlbumPage>(scope!, `/show-albums/${concertId}`),
  refetchInterval: whileLooking,
})

export function useAlbumAnswer(scope: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ concertId, ...body }: {
      concertId: string
      album_id: number
      artist_key?: string
      corrected?: boolean
      answer?: AlbumAnswer | null
    }) => previewRequest<ShowAlbumPage>(scope, `/show-albums/${concertId}`, jsonWrite('PUT', body)),
    onSuccess: async (page, { concertId }) => {
      client.setQueryData([...showAlbumsKey(scope), 'show', concertId], page)
      await client.invalidateQueries({ queryKey: showAlbumsKey(scope) })
    },
  })
}

export function useActs(scope: string, concertId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (acts: string[]) =>
      previewRequest<ShowAlbumPage>(scope, `/show-albums/${concertId}/acts`, jsonWrite('PUT', { acts })),
    onSuccess: (page) => client.setQueryData([...showAlbumsKey(scope), 'show', concertId], page),
  })
}

/** What to hear after an album they just scored. */
export const useAfterAlbum = (scope: string, albumId: string) => useQuery({
  queryKey: ['album-after', scope, albumId],
  queryFn: () => previewRequest<AfterPage>(scope, `/taste/after/${albumId}`),
  staleTime: Infinity,
  gcTime: 0,
  retry: false,
})

export function usePickAnswer(scope: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ album, answer }: { album: number; answer: PickAnswer }) =>
      previewRequest(scope, `/taste/suggestions/${album}`, jsonWrite('PUT', { answer })),
    onSuccess: () => client.invalidateQueries({ queryKey: showAlbumsKey(scope) }),
  })
}

const WORDS = ['Zero', 'One', 'Two', 'Three', 'Four']

/** "Three weeks until", "In 5 days", "Tonight": how far off a show is. */
export function untilShow(date: string, today: string, artist: string) {
  const days = Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000)
  if (days <= 0) return `${artist} is tonight.`
  if (days === 1) return `${artist} is tomorrow.`
  if (days < 14) return `${days} days until ${artist}.`
  const weeks = Math.round(days / 7)
  return `${WORDS[weeks] ?? weeks} weeks until ${artist}.`
}

export function whyThisAlbum(entry: ShowAlbumEntry) {
  switch (entry.source) {
    case 'tour': return entry.source_name ? `From the ${entry.source_name.replace(/^the /i, '')}` : 'The tour’s album'
    case 'setlist': return 'Most of the setlist came from it'
    case 'recent': return entry.when === 'before' ? 'Best guess: their newest album' : 'Best guess: their newest album at the time'
    case 'known': return 'Best guess: their best-known album'
    case 'you': return 'Your pick'
    case 'members': return 'Picked by people who were there'
  }
}

const nameKey = (value: string) =>
  value.normalize('NFKD').toLowerCase().replace(/\$/g, 's').replace(/&/g, 'and').replace(/[^\p{L}\p{N}]/gu, '')
const EDITION = /\s*(?:[-:,]\s*|[([]\s*)[^()[\]]*\b(?:deluxe|edition|expanded|explicit|clean|remaster(?:ed)?|anniversary|bonus|version|re-?issue|extended)\b[^()[\]]*[)\]]?\s*$/i
const titleKey = (title: string) => nameKey(title.replace(/\s+-\s+EP$/i, '').replace(EDITION, '')) || nameKey(title)
const sameArtist = (left: string, right: string) => {
  const [a, b] = [nameKey(left), nameKey(right)]
  return Boolean(a && b) && (a.includes(b) || b.includes(a))
}

/** The Spotify release for a catalog album: the plain edition when there is one, or nothing. */
export function pickRelease(options: SpotifyAlbumOption[], album: Pick<CatalogAlbum, 'title' | 'artist'>) {
  const matches = options.filter((option) => option.album_type !== 'single' || option.total_tracks > 3)
    .filter((option) => titleKey(option.title) === titleKey(album.title) && sameArtist(option.artist, album.artist))
  return matches.sort((left, right) => left.title.length - right.title.length)[0] ?? null
}

/** The album in the member's journal, added if it isn't there. Null when Spotify has no clear match. */
export async function journalAlbumId(entry: SuggestedAlbum, albums: Album[]) {
  if (entry.journal_album_id) return entry.journal_album_id
  const mine = albums.find((album) => titleKey(album.title) === titleKey(entry.album.title) && sameArtist(album.artist, entry.album.artist))
  if (mine) return mine.id
  const found = await searchSpotifyAlbums(`${entry.album.title} ${entry.album.artist}`)
  const release = pickRelease(found.results, entry.album)
  return release ? (await importSpotifyAlbum(release.spotify_album_id)).album_id : null
}
