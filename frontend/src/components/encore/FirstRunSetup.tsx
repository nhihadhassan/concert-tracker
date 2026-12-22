import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { encoreKey, previewRequest } from './api'

const entryParams = ['join', '__clerk_ticket', '__clerk_status']

/** Arriving at the front door, not through a deep link. */
const atFrontDoor = () => window.location.pathname === '/'
  && [...new URLSearchParams(window.location.search).keys()].every((name) => entryParams.includes(name))

/** Mount for an empty library. Calls `onNeeded` once if profile setup was neither saved nor skipped. */
export function FirstRunSetup({ scope, onNeeded }: { scope: string; onNeeded: () => void }) {
  const [pending, setPending] = useState(atFrontDoor)
  const preferences = useQuery({
    queryKey: [...encoreKey(scope), 'preferences'],
    queryFn: () => previewRequest<{ onboarding_completed: boolean }>(scope, '/preferences'),
    enabled: pending,
  })
  const completed = preferences.data?.onboarding_completed

  useEffect(() => {
    if (!pending || completed === undefined) return
    setPending(false)
    // Never pull someone away from a screen or form they have already opened.
    if (!completed && atFrontDoor() && !document.querySelector('dialog[open], [role="dialog"]')) onNeeded()
  }, [completed, onNeeded, pending])

  return null
}
