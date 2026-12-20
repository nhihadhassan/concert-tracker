import { AppHeader } from '../components/AppHeader'
import { previewViews, type PreviewView } from '../lib/metadata'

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

export function SessionError({ message }: { message: string }) {
  const darkMode = savedThemeIsDark()
  return (
    <div className={`app ${darkMode ? 'theme-dark' : 'theme-light'}`}>
      <AppHeader activeView={initialView()} darkMode={darkMode} loading />
      <main className="status-page">
        <section className="status-panel" aria-labelledby="session-error-title">
          <h1 id="session-error-title">Library unavailable</h1>
          <p>{message || 'The concert library could not be reached.'}</p>
          <button className="button button-primary" type="button" onClick={() => location.reload()}>Try again</button>
        </section>
      </main>
    </div>
  )
}
