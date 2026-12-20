import { ClerkProvider, SignIn, SignUp, useAuth, useClerk } from '@clerk/react'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { EncoreLoading } from './SessionScreens'
import { bindApiSession } from '../lib/api'
import { SignOutContext } from './AccountActions'
import './account.css'

function AccountSession({ children }: { children: ReactNode }) {
  const { getToken, isLoaded, isSignedIn, sessionId } = useAuth()
  const { signOut } = useClerk()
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
        <main className="encore-account-screen" aria-label="Sign in to Encore">
          <a className="brand-lockup" href="/" aria-label="Encore"><span className="brand-title">ENCORE<span className="brand-period">.</span></span></a>
          {acceptingInvite ? <SignUp routing="hash" /> : (
            <SignIn routing="hash" forceRedirectUrl={adminLogin ? '/?view=profile&admin=1' : undefined} />
          )}
        </main>
        <footer className="encore-site-footer">
          <nav aria-label="Site footer">
            <a href="/" aria-current={adminLogin ? undefined : 'page'}>Client login</a>
            <a href="/?view=profile&admin=1" aria-current={adminLogin ? 'page' : undefined}>Admin login</a>
          </nav>
        </footer>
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
