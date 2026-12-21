import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { encoreKey, jsonWrite, previewRequest } from './api'
import type { ConcertEntry } from './discovery'

type ArtistState = 'interested' | 'ignored' | 'clear'
export interface ArtistPreference {
  artist_key: string
  artist: string
  state: ArtistState
}

interface ArtistChange extends ArtistPreference {
  previous: ArtistState
}

export function useArtistMutation(scope: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ artist_key, artist, state }: ArtistPreference) =>
      previewRequest(scope, '/artist-preferences', jsonWrite('PUT', { artist_key, artist, state })),
    onSuccess: () => Promise.all([
      client.invalidateQueries({ queryKey: [...encoreKey(scope), 'artist-preferences'] }),
      client.invalidateQueries({ queryKey: ['encore-discover', scope] }),
      client.invalidateQueries({ queryKey: ['encore-releases', scope] }),
    ]),
  })
}

export function useArtistActions(scope: string) {
  const [lastChange, setLastChange] = useState<ArtistChange>()
  const mutation = useArtistMutation(scope)
  const update = (entry: ConcertEntry, requested: Exclude<ArtistState, 'clear'>) => {
    if (!entry.artist_key) return
    const previous = entry.artist_state ?? 'clear'
    const state = previous === requested ? 'clear' : requested
    const change = { artist_key: entry.artist_key, artist: entry.artist, state, previous } as const
    mutation.mutate(change, { onSuccess: () => setLastChange(change) })
  }
  const undo = () => {
    if (!lastChange) return
    mutation.mutate({ ...lastChange, state: lastChange.previous }, { onSuccess: () => setLastChange(undefined) })
  }
  return { update, undo, lastChange, pending: mutation.isPending, error: mutation.error }
}

export type ArtistActions = ReturnType<typeof useArtistActions>

