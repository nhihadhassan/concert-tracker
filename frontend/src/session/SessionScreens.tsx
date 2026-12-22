import { AppHeader } from '../components/AppHeader'
import { OpeningStage, StageLights } from '../components/show/OpeningStage'
import { previewViews, type PreviewView } from '../lib/metadata'
import { useEncoreSignOut } from './AccountActions'
import { readOfflineProfile } from './offlineProfile'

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
  // The last member on this device decides the tabs. Someone new sees none until the app knows theirs.
  const saved = readOfflineProfile()
  return (
    <div className={`app stage-site ${darkMode ? 'theme-dark' : 'theme-light'}`}>
      <a className="skip-link" href="#encore-main">Skip to content</a>
      <AppHeader activeView={view} darkMode={darkMode} hasFriends={Boolean(saved?.friends_enabled)}
        hasPreview={Boolean(saved?.commercial_enabled)} hideNavigation={!saved} loading />
      <main id="encore-main" tabIndex={-1} aria-label="Opening Encore" aria-busy="true">
        <OpeningStage label="Opening Encore"><h1 className="sr-only">Opening Encore</h1></OpeningStage>
      </main>
    </div>
  )
}

function BlockedScreen({ title, message, ticket, retry = true, onSignOut }: {
  title: string
  message: string
  ticket: string
  /** Off when trying again would only give the same answer. */
  retry?: boolean
  onSignOut?: () => void
}) {
  return (
    <main className="blocked" role="alert">
      <StageLights />
      <a className="blocked-wordmark" href="/" aria-label="Encore">
        <svg width="22" height="27" viewBox="0 0 26 32" fill="none" stroke="currentColor" strokeWidth="5" aria-hidden="true"><path d="M3 5H23M3 16H18M3 27H23M3 5V27" /></svg>
        <span>ENCORE<em>.</em></span>
      </a>
      <div className="torn" aria-hidden="true">
        <div className="torn-main"><span className="ticket-brand">ENCORE<em>.</em></span><strong>{ticket}</strong></div>
        <div className="torn-stub"><b /></div>
      </div>
      <div className="blocked-body">
        <h1>{title}</h1>
        <p>{message}</p>
        <div className="blocked-actions">
          {retry ? <button className="show-button show-button-primary" type="button" onClick={() => location.reload()}>Try again</button> : null}
          <a className={`show-button${retry ? '' : ' show-button-primary'}`} href="/privacy.html#help">Get help</a>
          {onSignOut ? <button className="show-button" type="button" onClick={onSignOut}>Sign out</button> : null}
        </div>
      </div>
    </main>
  )
}

// Wording set in backend/clerk_auth.py. An invite also fails when the account uses a different email address.
const INVITE_REFUSED = 'This Encore invitation is no longer valid'

export function SessionError({ message }: { message: string }) {
  const signOut = useEncoreSignOut()
  const leave = signOut && (() => {
    // A spent invitation left in the address would be sent again with the next account.
    const url = new URL(window.location.href)
    for (const name of ['join', '__clerk_ticket', '__clerk_status']) url.searchParams.delete(name)
    window.history.replaceState(window.history.state, '', url)
    signOut()
  })
  if (message === INVITE_REFUSED) return <BlockedScreen title="This invite won’t work" ticket="Not valid" retry={false} onSignOut={leave}
    message="It may have expired, been used already, or been sent to a different email address. Ask whoever invited you for a new one." />
  return <BlockedScreen title="Library unavailable" ticket="On hold" message={message || 'The concert library could not be reached.'} onSignOut={leave} />
}

export function SignInUnavailable() {
  return <BlockedScreen title="Sign-in unavailable" ticket="On hold"
    message="Check your connection or turn off your ad blocker, then try again." />
}
