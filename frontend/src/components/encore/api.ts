import { useQuery } from '@tanstack/react-query'
import { apiRequest } from '../../lib/api'

export const encoreKey = (scope: string) => ['encore-preview', scope] as const

export function previewRequest<T>(scope: string, path: string, options?: RequestInit) {
  return apiRequest<T>(`/v1/encore${path}`, options, undefined, scope)
}

export function jsonWrite(method: 'POST' | 'PUT', data: unknown): RequestInit {
  return { method, body: JSON.stringify(data) }
}

export interface Favorite {
  id: string
  title?: string
  artist?: string
  album_id?: string
  venue?: string
  concert_date?: string
}

export interface Listen {
  album_id: string
  listened_on: string
}

export function useFavorites(scope: string, enabled = true) {
  return useQuery({
    queryKey: [...encoreKey(scope), 'favorites'],
    enabled,
    queryFn: () => previewRequest<Record<FavoriteKind, Favorite[]>>(scope, '/favorites'),
  })
}

export type FavoriteKind = 'album' | 'track' | 'concert'

export function useListens(scope: string) {
  return useQuery({
    queryKey: [...encoreKey(scope), 'listens'],
    queryFn: () => previewRequest<Listen[]>(scope, '/listens'),
  })
}
