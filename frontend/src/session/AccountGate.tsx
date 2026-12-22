import { ClerkProvider, SignIn, SignUp, useAuth, useClerk } from '@clerk/react'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { EncoreLoading } from './SessionScreens'
import { bindApiSession } from '../lib/api'
import { SignOutContext } from './AccountActions'
import { useCinematicMotion } from '../hooks/useCinematicMotion'
import { SiteFooter } from '../components/SiteFooter'
import './account.css'

function AccountSession({ children }: { children: ReactNode }) {
  const { getToken, isLoaded, isSignedIn, sessionId } = useAuth()
  const { signOut } = useClerk()
  const { disabled } = useCinematicMotion()
  const queryClient = useQueryClient()
  const [boundSession, setBoundSession] = useState<string | null>(null)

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

  if (!isLoaded) return <EncoreLoading />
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
  return <SignOutContext.Provider value={() => { void signOut() }}><div key={sessionId}>{children}</div></SignOutContext.Provider>
}

export function AccountGate({ publishableKey, children }: { publishableKey: string; children: ReactNode }) {
  return <ClerkProvider publishableKey={publishableKey}>
    <AccountSession>{children}</AccountSession>
  </ClerkProvider>
}
