import { useEffect, useState } from 'react'
import { ApiError, apiRequest, bindApiMember } from '../lib/api'
import { readOfflineProfile, saveOfflineProfile } from './offlineProfile'

export interface SessionMember {
  user_id: string
  email: string
  display_name: string
  data_mode: 'staging'
  library_id?: string | null
  role?: 'owner' | 'editor' | null
  friends_enabled?: boolean
  commercial_enabled?: boolean
}

export type SessionStatus = 'loading' | 'ready' | 'error'

interface SessionState {
  error: string
  member: SessionMember | null
  status: SessionStatus
}

/**
 * The session identifies the member and library used for reviews and stats.
 */
export function useSession(): SessionState {
  const [state, setState] = useState<SessionState>({ error: '', member: null, status: 'loading' })

  useEffect(() => {
    let active = true
    const current = new URL(window.location.href)
    const proof = current.searchParams.get('join')
    apiRequest<SessionMember>('/v1/session', {
      headers: proof ? { 'X-Encore-Enrollment': proof } : undefined,
    })
      .then((member) => {
        if (active) {
          if (proof) {
            current.searchParams.delete('join')
            current.searchParams.delete('__clerk_ticket')
            current.searchParams.delete('__clerk_status')
            window.history.replaceState(window.history.state, '', current)
          }
          bindApiMember(member.user_id, member.library_id)
          saveOfflineProfile(member)
          setState({ error: '', member, status: 'ready' })
        }
      })
      .catch((reason: unknown) => {
        if (!active) return
        // No answer, or the server is down: open the copy saved on this device.
        const unreachable = !(reason instanceof ApiError) || reason.status >= 500
        const saved = unreachable ? readOfflineProfile() : null
        if (saved) {
          bindApiMember(saved.user_id, saved.library_id)
          setState({ error: '', member: saved, status: 'ready' })
          return
        }
        setState({
          error: reason instanceof Error ? reason.message : 'Could not load this profile.',
          member: null,
          status: 'error',
        })
      })
    return () => {
      active = false
    }
  }, [])

  return state
}
