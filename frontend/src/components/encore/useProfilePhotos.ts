import { useEffect, useState } from 'react'
import { encoreFetch } from '../../lib/api'
import { encoreKey, previewRequest } from './api'

export const photoPath = '/media/profile-photos'

export interface PhotoSlots {
  avatar: string | null
  banner: string | null
  available: boolean
}

export const profilePhotosKey = (scope: string) => [...encoreKey(scope), 'profile-photos'] as const
export const loadProfilePhotos = (scope: string) => previewRequest<PhotoSlots>(scope, photoPath)

export function useProfilePhotoUrl(scope: string, id?: string | null) {
  const [resource, setResource] = useState<{ id: string; url: string }>()
  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    let url: string | undefined
    void encoreFetch(`/v1/encore/media/${id}/content`, { signal: controller.signal }, scope)
      .then(async (response) => {
        if (!response.ok) return
        const blob = await response.blob()
        if (controller.signal.aborted) return
        url = URL.createObjectURL(blob)
        setResource({ id, url })
      }).catch(() => {
        // Leave the normal profile artwork in place if the photo cannot be reached.
      })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [scope, id])
  return resource && resource.id === id ? resource.url : undefined
}

