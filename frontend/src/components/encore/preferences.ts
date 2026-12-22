import { apiRequest } from '../../lib/api'
import { jsonWrite, previewRequest } from './api'

export interface Preferences {
  handle: string | null
  profile_name: string | null
  metro: 'Toronto' | null
  radius_km: number
  favorite_artists: string[]
  favorite_venues: string[]
  favorite_genres: string[]
  show_profile: boolean
  onboarding_completed: boolean
}

export type PreferenceValues = Omit<Preferences, 'handle' | 'onboarding_completed'> & { handle: string }

export const names = (value: string) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

/** Saves the profile form. With no values it keeps what is stored and only marks setup as done. */
export async function savePreferences(scope: string, initial: Preferences, values: PreferenceValues | null) {
  if (values?.handle && !initial.handle) {
    await apiRequest('/v1/friends/profile', jsonWrite('PUT', { handle: values.handle }), undefined, scope)
  }
  const source = values ?? initial
  await previewRequest(scope, '/preferences', jsonWrite('PUT', {
    metro: source.metro,
    radius_km: source.radius_km,
    profile_name: source.profile_name,
    show_profile: source.show_profile,
    favorite_artists: source.favorite_artists,
    favorite_venues: source.favorite_venues,
    favorite_genres: source.favorite_genres,
    onboarding_completed: true,
  }))
}
