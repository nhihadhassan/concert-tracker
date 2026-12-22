import { useSyncExternalStore } from 'react'

const watchHash = (changed: () => void) => {
  window.addEventListener('hashchange', changed)
  return () => window.removeEventListener('hashchange', changed)
}

/** The secret from a one-time link. It sits after the # so it never reaches a server log. */
export const useInviteToken = () => useSyncExternalStore(
  watchHash, () => new URLSearchParams(window.location.hash.slice(1)).get('invite'),
)
