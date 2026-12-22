import { EncoreStatus } from '../components/EncoreStatus'
import { AppHeader } from '../components/AppHeader'
import { previewViews, type PreviewView } from '../lib/metadata'
import { useEncoreSignOut } from './AccountActions'

const savedThemeIsDark = () => localStorage.getItem('concert-theme') !== 'light'

const initialView = (): PreviewView | 'concerts' | 'albums' | 'stats' | 'wrapped' => {
  const params = new URLSearchParams(window.location.search)
  if (params.has('album') || params.get('view') === 'albums') return 'albums'
  if (params.get('view') === 'stats') return 'stats'
  if (params.get('view') === 'wrapped' || params.get('view') === 'scrapbook') return 'wrapped'
  const preview = previewViews.find((view) => view === params.get('view'))
  if (preview) return preview
  return 'concerts'
}

export function ViewLoading({ label = 'Loading view', compact = false }: { label?: string; compact?: boolean }) {
  return (
    <div className={`encore-view-loading${compact ? ' encore-view-loading-compact' : ''}`} role="status">
      <span className="encore-loading-indicator" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </div>
  )
}

export function EncoreLoading() {
  const darkMode = savedThemeIsDark()
  const view = initialView()
  return (
    <div className={`app stage-site ${darkMode ? 'theme-dark' : 'theme-light'}`}>
      <a className="skip-link" href="#encore-main">Skip to content</a>
      <AppHeader activeView={view} darkMode={darkMode} hasPreview={previewViews.some((preview) => preview === view)} loading />
      <main id="encore-main" tabIndex={-1} aria-label="Opening Encore" aria-busy="true">
        <h1 className="sr-only">Opening Encore</h1>
        <ViewLoading label="Opening Encore" />
      </main>
    </div>
  )
}

function BlockedScreen({ title, message, onSignOut }: { title: string; message: string; onSignOut?: () => void }) {
  const darkMode = savedThemeIsDark()
  return (
    <div className={`app ${darkMode ? 'theme-dark' : 'theme-light'}`}>
      <AppHeader activeView={initialView()} darkMode={darkMode} loading />
      <EncoreStatus title={title} message={message} alert>
        <button className="button button-primary" type="button" onClick={() => location.reload()}>Try again</button>
        {onSignOut ? <button className="button button-secondary" type="button" onClick={onSignOut}>Sign out</button> : null}
        <a href="/privacy.html#help">Get help</a>
      </EncoreStatus>
    </div>
  )
}

export function SessionError({ message }: { message: string }) {
  const signOut = useEncoreSignOut()
  const leave = signOut && (() => {
    // A spent invitation left in the address would be sent again with the next account.
    const url = new URL(window.location.href)
    for (const name of ['join', '__clerk_ticket', '__clerk_status']) url.searchParams.delete(name)
    window.history.replaceState(window.history.state, '', url)
    signOut()
  })
  return <BlockedScreen title="Library unavailable" message={message || 'The concert library could not be reached.'} onSignOut={leave} />
}

export function SignInUnavailable() {
  return <BlockedScreen title="Sign-in unavailable"
    message="Check your connection or turn off your ad blocker, then try again." />
}
