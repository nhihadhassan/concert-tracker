import { useQuery } from '@tanstack/react-query'
import { apiRequest } from '../../lib/api'
import { friendsKey } from '../friends/queryKey'

export interface Person { handle: string; display_name: string; muted: boolean; together: number }
export interface People {
  chat: boolean
  handle: string
  requests: Person[]
  friends: Person[]
  sent: Person[]
  blocked: Person[]
  suggestions: { handle: string; display_name: string; via: string }[]
}
export interface Badges { requests: number; unread: number }

export const usePeople = (scope: string) => useQuery({
  queryKey: [...friendsKey(scope), 'people'],
  queryFn: () => apiRequest<People>('/v1/encore/social/people', {}, undefined, scope),
  refetchInterval: 30_000,
})

export const useBadges = (scope: string, enabled = true) => useQuery({
  queryKey: [...friendsKey(scope), 'badges'],
  queryFn: () => apiRequest<Badges>('/v1/encore/social/badges', {}, undefined, scope),
  enabled: enabled && Boolean(scope), refetchInterval: 45_000, retry: false,
})

export const showCount = (count: number) => count === 1 ? '1 show' : count ? `${count} shows` : ''
export const showsTogether = (count: number) => count ? `${showCount(count)} together` : ''
