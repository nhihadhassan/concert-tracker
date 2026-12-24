import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { jsonWrite, previewRequest } from './api'
import { showAlbumsKey } from './showAlbums'

export interface PickerArtist {
  artist: string
  key: string
  /** The cover of their best-known album. Encore has no artist photos. */
  cover: string | null
}

export interface PickerPage {
  artists: PickerArtist[]
  picked: string[]
  answered: boolean
}

export interface TasteArtist extends PickerArtist {
  strength: number
  shows: number
  albums: number
  average: number | null
  picked: boolean
  ticket: boolean
  plays: number
}

export type Permission = 'suggestions' | 'offers' | 'totals'

export interface TastePage {
  settings: Record<Permission, boolean> & Record<`${Permission}_at` | 'reset_at', string | null>
  learning: boolean
  artists: TasteArtist[]
  styles: { style: string; share: number }[]
  decades: { decade: number; share: number }[]
  hidden: string[]
  listening: { artists: number; albums: number; first_day: string | null; last_day: string | null; added_at: string } | null
}

export interface OfferedShow {
  id: string
  artist: string
  date: string
  venue: string
  city: string | null
  ticket_url: string | null
  score: number
  from_show: boolean
}

export const styleNames: Record<string, string> = {
  rap: 'Hip-hop', rnb: 'R&B and soul', pop: 'Pop', indie: 'Indie and alternative', rock: 'Rock', metal: 'Metal',
  electronic: 'Electronic', country: 'Country', folk: 'Folk', kpop: 'K-pop', latin: 'Latin', jazz: 'Jazz', world: 'Global',
}

// Under the same key as the suggestions, so one refresh covers everything taste touches.
export const tasteKey = (scope: string) => [...showAlbumsKey(scope), 'taste'] as const

export const useTaste = (scope: string) => useQuery({
  queryKey: tasteKey(scope),
  queryFn: () => previewRequest<TastePage>(scope, '/taste'),
})

/** Any change to what taste is made of. Suggestions are worked out again afterwards. */
export function useTasteChange<Input = void>(scope: string, send: (input: Input) => [path: string, options: RequestInit]) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: Input) => previewRequest<unknown>(scope, ...send(input)),
    onSuccess: () => client.invalidateQueries({ queryKey: showAlbumsKey(scope) }),
  })
}

export const useSavePicks = (scope: string) =>
  useTasteChange<{ add?: string[]; remove?: string[] }>(scope, (picks) => ['/taste/picks', jsonWrite('PUT', picks)])

export const useHideArtist = (scope: string) =>
  useTasteChange<{ artist: string; hidden: boolean }>(scope, (body) => ['/taste/artist', jsonWrite('PUT', body)])

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

/** "1 show, 2 albums, average 9.1": why an artist is on the taste page. */
export function evidence(artist: TasteArtist) {
  const parts = [
    artist.shows ? plural(artist.shows, 'show') : null,
    artist.albums ? plural(artist.albums, 'album') : null,
    artist.average != null ? `average ${artist.average}` : null,
    artist.plays ? `${artist.plays.toLocaleString('en-CA')} plays` : null,
  ].filter(Boolean)
  if (artist.ticket && !artist.shows) parts.push('show coming up')
  if (!parts.length && artist.picked) parts.push('you picked them')
  const text = parts.join(', ')
  return text ? text[0].toUpperCase() + text.slice(1) : 'A favourite'
}
