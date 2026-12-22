import { ClerkProvider, SignIn, SignUp, useAuth, useClerk } from '@clerk/react'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { EncoreLoading, SignInUnavailable } from './SessionScreens'
import { bindApiSession } from '../lib/api'
import { SignOutContext } from './AccountActions'
import { useCinematicMotion } from '../hooks/useCinematicMotion'
import { SiteFooter } from '../components/SiteFooter'
import './account.css'
import { clearOfflineProfile, readOfflineProfile } from './offlineProfile'

// Long enough for a slow connection, short enough to be usable in a venue with none.
const SIGN_IN_WAIT_MS = 8_000

function AccountSession({ children }: { children: ReactNode }) {
  const { getToken, isLoaded, isSignedIn, sessionId } = useAuth()
  const { signOut, status } = useClerk()
  const { disabled } = useCinematicMotion()
  const queryClient = useQueryClient()
  const [boundSession, setBoundSession] = useState<string | null>(null)
  const [waited, setWaited] = useState(false)
  // "Signed out" while the sign-in service is unreachable is not a real answer.
  const unreachable = isLoaded && !isSignedIn && (!navigator.onLine || status === 'degraded')
  const offline = (unreachable || (!isLoaded && (waited || !navigator.onLine))) && readOfflineProfile() !== null

  useEffect(() => {
    if (isLoaded) return
    const timer = window.setTimeout(() => setWaited(true), SIGN_IN_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [isLoaded])

  useEffect(() => {
    if (!offline) return
    // Requests fail like any dropped connection, so the saved copy and the outbox take over.
    const unbind = bindApiSession(async () => { throw new TypeError('Sign-in is unreachable.') })
    let retry = 0
    // Reload to sign in again, but never over an open form.
    const reconnect = () => {
      window.clearTimeout(retry)
      if (document.querySelector('dialog[open], [role="dialog"]')) retry = window.setTimeout(reconnect, 5_000)
      else window.location.reload()
    }
    window.addEventListener('online', reconnect)
    setBoundSession('offline')
    return () => {
      window.clearTimeout(retry)
      window.removeEventListener('online', reconnect)
      unbind()
    }
  }, [offline])

  useEffect(() => {
    if (isLoaded && !isSignedIn && !unreachable) clearOfflineProfile()
  }, [isLoaded, isSignedIn, unreachable])

  useEffect(() => {
    if (!isSignedIn || !sessionId) return
    const unbind = bindApiSession(getToken)
    setBoundSession(sessionId)
    return () => {
      unbind()
      void queryClient.cancelQueries()
      queryClient.clear()
    }
  }, [getToken, isSignedIn, queryClient, sessionId])

  if (offline && boundSession === 'offline') return <div key="offline">{children}</div>
  if (!isLoaded) return waited && !offline ? <SignInUnavailable /> : <EncoreLoading />
  if (!isSignedIn) {
    const params = new URLSearchParams(window.location.search)
    const acceptingInvite = params.has('__clerk_ticket')
    const adminLogin = params.get('view') === 'profile' && params.get('admin') === '1'
    return (
      <div className="encore-account-layout">
        <main className="encore-account-screen" data-motion-disabled={disabled} aria-label="Sign in to Encore">
          <div className="encore-account-intro">
            <a className="encore-account-wordmark" href="/" aria-label="Encore">
              <img src="/favicon.svg" width="56" height="56" alt="" />
              <span>ENCORE<span>.</span></span>
            </a>
            <p>Your concert and album journal</p>
          </div>
          <div className="encore-account-form">
            {acceptingInvite ? <SignUp routing="hash" /> : (
              <SignIn routing="hash" forceRedirectUrl={adminLogin ? '/?view=profile&admin=1' : undefined} />
            )}
            {acceptingInvite ? (
              <p className="encore-account-note">By creating an account you agree to the <a href="/terms.html">terms</a> and <a href="/privacy.html">privacy notice</a>.</p>
            ) : (
              <p className="encore-account-note">Encore is invite-only. <a href="/privacy.html#help">How to get an account</a></p>
            )}
          </div>
        </main>
        <SiteFooter />
      </div>
    )
  }
  if (boundSession !== sessionId) return <EncoreLoading />
  return <SignOutContext.Provider value={() => { clearOfflineProfile(); void signOut() }}><div key={sessionId}>{children}</div></SignOutContext.Provider>
}

export function AccountGate({ publishableKey, children }: { publishableKey: string; children: ReactNode }) {
  return <ClerkProvider publishableKey={publishableKey}>
    <AccountSession>{children}</AccountSession>
  </ClerkProvider>
}
