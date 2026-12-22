import { useEffect, useId, useRef, useState, type MouseEvent } from 'react'
import { BarChart3, CalendarPlus, ChevronDown, Cloud, Disc3, Download, FileJson, FileUp, House, ListMusic, LogOut, Moon, Radio, Plus, RefreshCw, Settings, Sparkles, Sun, Table2, TriangleAlert, UserRound, WifiOff } from 'lucide-react'
import { AnimatePresence, m } from 'motion/react'
import type { PreviewView } from '../lib/metadata'
import type { SyncState } from '../types'

type HeaderView = PreviewView | 'concerts' | 'albums' | 'stats' | 'wrapped' | 'settings' | 'friends' | 'saved-shows'

interface AppHeaderProps {
  activeView: HeaderView
  addLabel?: string
  hasFriends?: boolean
  hasPreview?: boolean
  /** While it is not yet known which tabs this member has. */
  hideNavigation?: boolean
  darkMode: boolean
  loading?: boolean
  memberName?: string
  pendingCount?: number
  syncState?: SyncState
  onAdd?: () => void
  onExportCalendar?: () => void
  onExportCsv?: () => void
  onExportJson?: () => void
  onHome?: (event: MouseEvent<HTMLAnchorElement>) => void
  onRestoreBackup?: () => void
  onSignOut?: () => void
  onThemeToggle?: () => void
  onViewNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void
}

const syncDisplay = (state: SyncState, pendingCount: number) => {
  if (state === 'offline') return { icon: WifiOff, label: pendingCount ? `Offline, ${pendingCount} pending` : 'Offline' }
  if (state === 'syncing') return { icon: RefreshCw, label: `Syncing ${pendingCount || ''}`.trim() }
  if (state === 'pending') return { icon: Cloud, label: `${pendingCount} pending` }
  if (state === 'conflict') return { icon: TriangleAlert, label: 'Needs review' }
  if (state === 'error') return { icon: TriangleAlert, label: pendingCount ? `Sync error, ${pendingCount} pending` : 'Sync error' }
  if (state === 'loading') return { icon: RefreshCw, label: 'Loading' }
  return { icon: Cloud, label: 'Synced' }
}

const previewNavigation = [
  { href: '/?view=home', icon: House, label: 'Home', view: 'home' },
  { href: '/?view=activity', icon: Radio, label: 'Activity', view: 'activity' },
  { href: '/', icon: ListMusic, label: 'Concerts', view: 'concerts' },
] as const

const legacyNavigation = [
  previewNavigation[2],
  { href: '/?view=albums', icon: Disc3, label: 'Albums', view: 'albums' },
  { href: '/?view=stats', icon: BarChart3, label: 'Stats', view: 'stats' },
  { href: '/?view=wrapped', icon: Sparkles, label: 'Wrapped', view: 'wrapped' },
  { href: '/?view=friends', icon: ListMusic, label: 'Friends', view: 'friends' },
  { href: '/?view=settings', icon: Settings, label: 'Settings', view: 'settings' },
] as const

const profileNavigation = [
  { href: '/?view=profile', label: 'Profile', view: 'profile' },
  { href: '/?view=diary', label: 'Diary', view: 'diary' },
  { href: '/?view=friends', label: 'Friends', view: 'friends' },
  { href: '/?view=groups', label: 'Groups', view: 'groups' },
  { href: '/?view=discover&saved=1', label: 'Saved shows', view: 'saved-shows' },
  { href: '/?view=albums', label: 'Album reviews', view: 'albums' },
  { href: '/?view=media', label: 'Photo recaps', view: 'media' },
  { href: '/?view=stats', label: 'Stats', view: 'stats' },
  { href: '/?view=wrapped', label: 'Wrapped', view: 'wrapped' },
  { href: '/?view=settings', label: 'Settings', view: 'settings' },
] as const

function ProfileNavigation({ activeView, active, onViewNavigate }: Pick<AppHeaderProps, 'activeView' | 'onViewNavigate'> & {
  active: boolean
}) {
  const [mode, setMode] = useState<'hover' | 'pressed' | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const links = useRef<HTMLUListElement>(null)
  const id = useId()
  const expanded = mode !== null

  useEffect(() => {
    if (!expanded) return
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setMode(null)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setMode(null)
      if (root.current?.contains(document.activeElement)) trigger.current?.focus()
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [expanded])

  return (
    <div ref={root} className="encore-profile-nav"
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setMode((current) => current ?? 'hover')
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse' && !links.current?.contains(document.activeElement)) {
          setMode((current) => current === 'hover' ? null : current)
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setMode(null)
      }}>
      <button ref={trigger} type="button" className={`encore-profile-trigger${active ? ' active' : ''}`}
        aria-controls={id} aria-expanded={expanded}
        onClick={() => setMode((current) => current === 'pressed' ? null : 'pressed')}>
        <UserRound size={17} aria-hidden="true" />
        <span>Profile<ChevronDown className="encore-profile-chevron" size={13} aria-hidden="true" /></span>
      </button>
      <ul ref={links} id={id} className="encore-profile-popover" aria-label="Profile shortcuts" hidden={!expanded}>
        {profileNavigation.map(({ href, label, view }) => (
          <li key={view}>
            <a href={href} aria-current={activeView === view ? 'page' : undefined} onClick={(event) => {
              setMode(null)
              onViewNavigate?.(event)
            }}>{label}</a>
          </li>
        ))}
      </ul>
    </div>
  )
}

function PrimaryNavigation({ activeView, onViewNavigate, hasFriends, hasPreview }: Pick<AppHeaderProps, 'activeView' | 'onViewNavigate' | 'hasFriends' | 'hasPreview'>) {
  const items = hasPreview ? previewNavigation : legacyNavigation.filter((item) => hasFriends || item.view !== 'friends')
  const section = hasPreview
    ? activeView === 'discover' ? 'home' : activeView === 'home' || activeView === 'concerts' || activeView === 'activity' ? activeView : 'profile'
    : activeView
  return (
    <nav className={`primary-nav encore-navigation${hasPreview ? ' encore-preview-nav' : ''}`} aria-label="Primary navigation">
      {items.map(({ href, icon: Icon, label, view }) => (
        <a key={view} href={href} className={section === view ? 'active' : ''}
          aria-current={section === view ? (activeView === view ? 'page' : 'location') : undefined}
          onClick={onViewNavigate}>
          <Icon size={17} aria-hidden="true" />{label}
        </a>
      ))}
      {hasPreview ? <ProfileNavigation key={section} activeView={activeView} active={section === 'profile'}
        onViewNavigate={onViewNavigate} /> : null}
    </nav>
  )
}

export function AppHeader(props: AppHeaderProps) {
  const exportMenu = useRef<HTMLDetailsElement>(null)
  const exportToggle = useRef<HTMLElement>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const sync = syncDisplay(props.syncState ?? 'loading', props.pendingCount ?? 0)
  const SyncIcon = sync.icon
  const runExport = (action: () => void) => {
    setExportOpen(false)
    action()
  }
  useEffect(() => {
    if (!exportOpen) return
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !exportMenu.current?.contains(event.target)) setExportOpen(false)
    }
    const closeWithKeyboard = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setExportOpen(false)
      exportToggle.current?.focus()
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeWithKeyboard)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeWithKeyboard)
    }
  }, [exportOpen])
  return <>
    <header className={`app-header encore-header${props.hasPreview ? ' encore-preview-header' : ''}`}>
      <div className="header-inner">
        <div className="header-status">
          {props.memberName ? <span className="header-member">{props.memberName}</span> : null}
          <AnimatePresence mode="popLayout" initial={false}><m.span key={`${props.syncState}-${sync.label}`} className={`sync-label sync-${props.syncState ?? 'loading'}`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}><SyncIcon size={13} aria-hidden="true" />{sync.label}</m.span></AnimatePresence>
        </div>
        <a className="brand-lockup" href="/" onClick={props.onHome} aria-label="Encore, return to Concerts">
          <svg className="encore-symbol" width="26" height="32" viewBox="0 0 26 32" fill="none" aria-hidden="true">
            <path d="M3 5H23M3 16H18M3 27H23" stroke="currentColor" strokeWidth="5" />
            <path d="M3 5V27" stroke="currentColor" strokeWidth="5" />
          </svg>
          <span className="brand-title">ENCORE<span className="brand-period">.</span></span>
        </a>
        {props.loading ? <div className="header-actions header-actions-loading" aria-hidden="true"><span className="skeleton" /><span className="skeleton" /></div> : <div className="header-actions">
          <button className="button button-secondary button-icon" type="button" onClick={props.onThemeToggle} title={props.darkMode ? 'Use light theme' : 'Use dark theme'}>
            {props.darkMode ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}<span className="button-label">{props.darkMode ? 'Light' : 'Dark'}</span>
          </button>
          <details className="export-menu" ref={exportMenu} open={exportOpen} onToggle={(event) => setExportOpen(event.currentTarget.open)}>
            <summary ref={exportToggle} className="button button-secondary" role="button" aria-label="Export options" aria-expanded={exportOpen}><Download size={18} aria-hidden="true" /><span>Export</span></summary>
            <div className="export-menu-popover" role="group" aria-label="Export concert data">
              <button type="button" onClick={() => props.onExportCsv && runExport(props.onExportCsv)}><Table2 size={17} aria-hidden="true" /><span><strong>CSV spreadsheet</strong><small>Concert rows for analysis</small></span></button>
              <button type="button" onClick={() => props.onExportJson && runExport(props.onExportJson)}><FileJson size={17} aria-hidden="true" /><span><strong>JSON backup</strong><small>Concerts and albums</small></span></button>
              {props.onRestoreBackup ? <button type="button" onClick={() => runExport(props.onRestoreBackup!)}><FileUp size={17} aria-hidden="true" /><span><strong>Restore backup</strong><small>Preview changes before restoring</small></span></button> : null}
              <button type="button" onClick={() => props.onExportCalendar && runExport(props.onExportCalendar)}><CalendarPlus size={17} aria-hidden="true" /><span><strong>Upcoming calendar</strong><small>ICS file for calendar apps</small></span></button>
            </div>
          </details>
          <button className="button button-primary" type="button" onClick={props.onAdd}><Plus size={18} aria-hidden="true" /><span>{props.addLabel}</span></button>
          {props.onSignOut ? <button className="button button-secondary header-sign-out" type="button" onClick={props.onSignOut} aria-label="Sign out" title="Sign out">
            <LogOut size={18} aria-hidden="true" /><span>Sign out</span>
          </button> : null}
        </div>}
      </div>
      {props.hideNavigation ? null : <PrimaryNavigation activeView={props.activeView} hasFriends={props.hasFriends} hasPreview={props.hasPreview} onViewNavigate={props.onViewNavigate} />}
    </header>
  </>
}
