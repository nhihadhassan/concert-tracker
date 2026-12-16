import { lazy, Suspense } from 'react'
import App from '../App'
import { EncoreLoading } from './SessionScreens'

const AccountGate = lazy(() => import('./AccountGate').then((module) => ({ default: module.AccountGate })))

export default function RootApp() {
  const clerkKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined
  if (!clerkKey) return <App />
  return <Suspense fallback={<EncoreLoading />}>
    <AccountGate publishableKey={clerkKey}><App /></AccountGate>
  </Suspense>
}
