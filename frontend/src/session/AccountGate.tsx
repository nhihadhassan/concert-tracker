import { ClerkProvider, SignIn, SignUp, useAuth, useClerk } from '@clerk/react'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { EncoreLoading } from './SessionScreens'
import { bindApiSession } from '../lib/api'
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
    const acceptingInvite = new URLSearchParams(window.location.search).has('__clerk_ticket')
    return <main className="encore-account-screen" aria-label="Sign in to Encore">
      <a className="brand-lockup" href="/" aria-label="Encore"><span className="brand-title">ENCORE<span className="brand-period">.</span></span></a>
      {acceptingInvite ? <SignUp routing="hash" /> : <SignIn routing="hash" />}
    </main>
  }
  if (boundSession !== sessionId) return <EncoreLoading />
  return <div key={sessionId}>
    <div className="encore-account-actions">
      <button className="button button-secondary" type="button" onClick={() => void signOut()}>Sign out</button>
    </div>
    {children}
  </div>
}

export function AccountGate({ publishableKey, children }: { publishableKey: string; children: ReactNode }) {
  return <ClerkProvider publishableKey={publishableKey}>
    <AccountSession>{children}</AccountSession>
  </ClerkProvider>
}
