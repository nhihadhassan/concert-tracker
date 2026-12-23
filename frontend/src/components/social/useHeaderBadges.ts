import { useEffect, useState } from 'react'
import { apiRequest } from '../../lib/api'
import type { Badges } from './data'

// The header sits outside the query cache, so it keeps its own counts.
export function useHeaderBadges(scope: string | undefined, view: string) {
  const [badges, setBadges] = useState<Badges>()
  useEffect(() => {
    if (!scope) return
    let current = true
    const load = () => void apiRequest<Badges>('/v1/encore/social/badges', {}, undefined, scope)
      .then((result) => { if (current) setBadges(result) }, () => {})
    load()
    const timer = window.setInterval(load, 45_000)
    return () => { current = false; window.clearInterval(timer) }
  }, [scope, view])
  return scope ? badges : undefined
}
