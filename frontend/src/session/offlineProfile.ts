import type { SessionMember } from './useSession'

// Who last signed in on this device, so their saved copy can open without signal.
// Cleared as soon as sign-in reports signed out.
const KEY = 'encore-offline-profile'

export const readOfflineProfile = (): SessionMember | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as SessionMember | null
    return typeof saved?.user_id === 'string' ? saved : null
  } catch {
    return null
  }
}

export const saveOfflineProfile = (member: SessionMember) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(member))
  } catch {
    // Without storage there is no offline start; signing in still works.
  }
}

export const clearOfflineProfile = () => {
  localStorage.removeItem(KEY)
  void import('../lib/offline').then(({ clearSnapshots }) => clearSnapshots()).catch(() => undefined)
}
