import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { ArrowLeft, ArrowUp, CheckCircle2, Sparkles } from 'lucide-react'
import { AnimatePresence, m } from 'motion/react'
import { useQueryClient } from '@tanstack/react-query'
import { EncoreLoading, SessionError, ViewLoading } from './session/SessionScreens'
import { useSession } from './session/useSession'
import type { SessionMember } from './session/useSession'
import { AppHeader } from './components/AppHeader'
import { EncoreStatus } from './components/EncoreStatus'
import { OpeningStage } from './components/show/OpeningStage'
import { LibrarySwitch } from './components/LibrarySwitch'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import { AfterAlbum, AlbumPrompt } from './components/encore/ShowAlbum'
import { AlbumSuggestionContext, journalAlbumId, showAlbumsKey, type AlbumSuggestions, type SuggestedAlbum } from './components/encore/showAlbums'
import { useHeaderBadges } from './components/social/useHeaderBadges'
import { SiteFooter } from './components/SiteFooter'
import { useEncoreSignOut } from './session/AccountActions'
import { ConcertCard } from './components/ConcertCard'
import { ConcertDetailOverlay } from './components/ConcertDetailOverlay'
import { FiltersBar } from './components/FiltersBar'
import { StageFilters } from './components/stage/StageFilters'
import { RankedSummary } from './components/RankedSummary'
import { StatsStrip } from './components/StatsStrip'
import { ConcertStage } from './components/cinematic/ConcertStage'
import { MemoryLane } from './components/MemoryLane'
import { useConcertLibrary } from './hooks/useConcertLibrary'
import { useAlbumLibrary } from './hooks/useAlbumLibrary'
import { ConcertRatingProvider, ConcertRatingSettings } from './components/ConcertRatingSettings'
import { downloadCsv, fetchAlbums, queuedReviewConcertId, saveAlbumReview } from './lib/api'
import { downloadJsonBackup, downloadUpcomingCalendar } from './lib/exports'
import { buildMemoryLane, buildMilestones } from './lib/archiveInsights'
import { useCinematicMotion } from './hooks/useCinematicMotion'
import { stageTransition } from './lib/stageTransition'
import { buildPageMetadata, previewViews, usePageMetadata, type PreviewView } from './lib/metadata'
import type {
  Album,
  AlbumReviewWrite,
  AttendanceWrite,
  Concert,
  ConcertCreate,
  ConcertFormSubmission,
  ConcertUpdate,
  QueuedMutation,
  Review,
  ReviewWrite,
} from './types'
import './App.css'
import './components/cinematic/cinematic.css'
import './components/AppHeader.css'
import './components/stage/stage-surfaces.css'
import './components/encore/encore.css'

interface NoticeAction { label: string; run: () => void }

const StageConcerts = lazy(() => import('./components/stage/StageConcerts').then((module) => ({ default: module.StageConcerts })))

const HelpChat = lazy(() => import('./components/HelpChat').then((module) => ({ default: module.HelpChat })))
const Welcome = lazy(() => import('./components/Welcome').then((module) => ({ default: module.Welcome })))
const AlbumJournal = lazy(() => import('./components/AlbumJournal').then((module) => ({
  default: module.AlbumJournal,
})))
const AddConcertDialog = lazy(() => import('./components/AddConcertDialog').then((module) => ({
  default: module.AddConcertDialog,
})))
const AlbumImportDialog = lazy(() => import('./components/AlbumImportDialog').then((module) => ({
  default: module.AlbumImportDialog,
})))
const AlbumLibrary = lazy(() => import('./components/AlbumLibrary').then((module) => ({
  default: module.AlbumLibrary,
})))
const AlbumReviewStudio = lazy(() => import('./components/AlbumReviewStudio').then((module) => ({
  default: module.AlbumReviewStudio,
})))
const ArtworkDialog = lazy(() => import('./components/ArtworkDialog').then((module) => ({
  default: module.ArtworkDialog,
})))
const ConcertDetail = lazy(() => import('./components/ConcertDetail').then((module) => ({
  default: module.ConcertDetail,
})))
const ConflictDialog = lazy(() => import('./components/ConflictDialog').then((module) => ({
  default: module.ConflictDialog,
})))
const BackupRestoreDialog = lazy(() => import('./components/BackupRestoreDialog').then((module) => ({
  default: module.BackupRestoreDialog,
})))
const StatsDashboard = lazy(() => import('./components/StatsDashboard').then((module) => ({
  default: module.StatsDashboard,
})))
const TastePage = lazy(() => import('./components/encore/TastePage').then((module) => ({ default: module.TastePage })))
const WrappedScrapbook = lazy(() => import('./components/scrapbook/WrappedScrapbook').then((module) => ({ default: module.WrappedScrapbook })))

const LiveWrapped = lazy(() => import('./components/LiveWrapped').then((module) => ({
  default: module.LiveWrapped,
})))

const sortConcerts = (rows: Concert[], sort: string) => [...rows].sort((left, right) => {
  if (sort === 'date-asc') return left.date.localeCompare(right.date)
  if (sort === 'price-desc') return (right.price ?? -1) - (left.price ?? -1)
  if (sort === 'rating-desc') return (right.personal_rating ?? -1) - (left.personal_rating ?? -1)
  if (sort === 'artist-asc') return left.artist.localeCompare(right.artist)
  return right.date.localeCompare(left.date)
})

type PreviewRoute = {
  kind: PreviewView
  post?: string
  people?: string
  artist?: string
  releases?: boolean
  days?: string
  announce?: boolean
  saved?: boolean
  importing?: boolean
  roomId?: string
  chatId?: string
  concertId?: string
  albumId?: string
  handle?: string
  setup?: boolean
  admin?: boolean
}

const isPreviewKind = (kind: string | null): kind is PreviewView =>
  previewViews.some((view) => view === kind)

type DashboardRoute =
  | PreviewRoute
  | { kind: 'concerts' }
  | { kind: 'stage'; query?: string }
  | { kind: 'albums' }
  | { kind: 'friends'; eventId?: string }
  | { kind: 'album-detail'; albumId: string; editing: boolean }
  | { kind: 'stats'; scope: 'personal' | 'shared' }
  | { kind: 'recap' }
  | { kind: 'scrapbook' }
  | { kind: 'settings' }
  | { kind: 'detail'; concertId: string; stage?: boolean }
  | { kind: 'not-found' }

const isPreviewRoute = (route: DashboardRoute): route is PreviewRoute => isPreviewKind(route.kind)

const readDashboardRoute = ({ pathname, search }: Pick<Location, 'pathname' | 'search'> = window.location): DashboardRoute => {
  if (pathname !== '/' && pathname !== '/index.html') return { kind: 'not-found' }
  const params = new URLSearchParams(search)
  const sharedShow = params.get('show')
  if (sharedShow || params.get('view') === 'friends') return { kind: 'friends', eventId: sharedShow ?? undefined }
  const albumId = params.get('album')
  if (albumId) return { kind: 'album-detail', albumId, editing: params.get('mode') === 'edit' }
  const concertId = params.get('concert')
  if (concertId) return { kind: 'detail', concertId, stage: params.get('view') !== 'classic' }
  const view = params.get('view')
  // Chats moved out of Groups; old links still open.
  if (view === 'groups' && params.get('chat')) return { kind: 'messages', chatId: params.get('chat') ?? undefined }
  // The diary merged into Concerts; only its import screen remains.
  if (view === 'diary' && params.get('import') !== '1') return { kind: 'stage' }
  if (isPreviewKind(view)) return {
    kind: view,
    post: params.get('post') ?? undefined,
    people: params.get('people') ?? undefined,
    artist: params.get('artist') ?? undefined,
    releases: params.get('section') === 'releases',
    days: params.get('days') ?? undefined,
    announce: params.get('announce') === '1',
    saved: params.get('saved') === '1',
    importing: params.get('import') === '1',
    roomId: params.get('room') ?? undefined,
    chatId: params.get('chat') ?? undefined,
    concertId: params.get('forConcert') ?? undefined,
    albumId: params.get('forAlbum') ?? undefined,
    handle: params.get('handle') ?? undefined,
    setup: params.get('setup') === '1',
    admin: params.get('admin') === '1',
  }
  if (view === 'stage') return { kind: 'stage', query: params.get('q')?.trim() || undefined }
  if (params.get('view') === 'stats') {
    return { kind: 'stats', scope: params.get('scope') === 'shared' ? 'shared' : 'personal' }
  }
  if (params.get('view') === 'settings') return { kind: 'settings' }
  if (params.get('view') === 'scrapbook') return { kind: 'scrapbook' }
  // This page was renamed; old links still open.
  if (view === 'recap' || view === 'wrapped') return { kind: 'recap' }
  if (params.get('view') === 'albums') return { kind: 'albums' }
  return view === 'classic' ? { kind: 'concerts' } : { kind: 'stage', query: params.get('q')?.trim() || undefined }
}

const routeUrl = (route: DashboardRoute) => {
  const params = new URLSearchParams()
  if (route.kind === 'stage' && route.query) params.set('q', route.query)
  if (route.kind === 'albums') params.set('view', 'albums')
  if (route.kind === 'friends') params.set(route.eventId ? 'show' : 'view', route.eventId ?? 'friends')
  if (route.kind === 'album-detail') {
    params.set('album', route.albumId)
    if (route.editing) params.set('mode', 'edit')
  }
  if (route.kind === 'detail') {
    params.set('concert', route.concertId)
    if (!route.stage) params.set('view', 'classic')
  }
  if (route.kind === 'concerts') params.set('view', 'classic')
  if (route.kind === 'stats') {
    params.set('view', 'stats')
    if (route.scope === 'shared') params.set('scope', 'shared')
  }
  if (route.kind === 'recap' || route.kind === 'scrapbook' || route.kind === 'settings') params.set('view', route.kind)
  if (isPreviewRoute(route)) {
    params.set('view', route.kind)
    const optional = {
      post: route.post, people: route.people, artist: route.artist, room: route.roomId,
      chat: route.chatId, forConcert: route.concertId, forAlbum: route.albumId,
      handle: route.handle, section: route.releases ? 'releases' : undefined,
      days: route.days, announce: route.announce ? '1' : undefined, admin: route.admin ? '1' : undefined,
      saved: route.saved ? '1' : undefined, import: route.importing ? '1' : undefined,
      setup: route.setup ? '1' : undefined,
    }
    Object.entries(optional).forEach(([key, value]) => { if (value) params.set(key, value) })
  }
  const query = params.toString()
  return `/${query ? `?${query}` : ''}`
}

const ShowSharing = lazy(() => import('./components/social/ShowSharing').then((module) => ({ default: module.ShowSharing })))
const Friends = lazy(() => import('./components/friends/Friends').then((module) => ({ default: module.Friends })))

const Activity = lazy(() => import('./components/encore/Activity').then((module) => ({ default: module.Activity })))
const Home = lazy(() => import('./components/encore/Activity').then((module) => ({ default: module.Home })))
const Diary = lazy(() => import('./components/encore/Diary').then((module) => ({ default: module.Diary })))
const Discover = lazy(() => import('./components/encore/Discover').then((module) => ({ default: module.Discover })))
const Groups = lazy(() => import('./components/encore/Groups').then((module) => ({ default: module.Groups })))
const Messages = lazy(() => import('./components/social/Messages').then((module) => ({ default: module.Messages })))
const Media = lazy(() => import('./components/encore/Media').then((module) => ({ default: module.Media })))
const Profile = lazy(() => import('./components/encore/Profile').then((module) => ({ default: module.Profile })))

const makeMutation = (
  method: QueuedMutation['method'],
  path: string,
  body: unknown,
  label: string,
): QueuedMutation => ({
  id: crypto.randomUUID(),
  idempotencyKey: crypto.randomUUID(),
  method,
  path,
  body,
  label,
  createdAt: new Date().toISOString(),
})

const optimisticReview = (review: ReviewWrite | null, member: SessionMember): Review[] => {
  if (!review) return []
  return [{
    id: review.id,
    reviewer_user_id: member.user_id,
    reviewer_name: member.display_name,
    enjoyment_score: review.enjoyment_score,
    stage_score: review.stage_score,
    setlist_score: review.setlist_score,
    seat_score: review.seat_score,
    performance_score: review.performance_score,
    override_rating: review.override_rating,
    override_reason: review.override_reason,
    notes: review.notes,
    calculated_rating: null,
    final_rating: null,
    is_overridden: review.override_rating !== null,
    // A saved review moves up one version each time, so a second queued edit must expect that.
    row_version: (review.expected_row_version ?? 0) + 1,
  }]
}

const attendanceFor = (status: Concert['status']) =>
  status === 'Attended' ? 'Attended' as const : status === 'Cancelled' ? 'Did Not Attend' as const : 'Planned' as const

// Mirrors the server: a status edit carries the editor's own attendance with it.
const followStatus = (concert: Concert, status: Concert['status'], memberId: string) => {
  if (status === concert.status) return concert.attendees
  return concert.attendees.map((row) => row.user_id !== memberId
    || (concert.status !== 'Cancelled' && row.attendance_status === 'Did Not Attend')
    ? row
    : { ...row, attendance_status: attendanceFor(status), row_version: row.row_version + 1 })
}

interface DashboardProps {
  member: SessionMember
}

export function Dashboard({ member }: DashboardProps) {
  return <ConcertRatingProvider key={member.user_id} memberId={member.user_id}>
    <ConcertDashboard member={member} />
  </ConcertRatingProvider>
}

function ConcertDashboard({ member }: DashboardProps) {
  const signOut = useEncoreSignOut()
  const scope = member.library_id ? `${member.user_id}:${member.library_id}` : undefined
  const cloud = useConcertLibrary(scope)
  const [route, setRoute] = useState<DashboardRoute>(readDashboardRoute)
  const stageView = route.kind === 'stage' || (route.kind === 'detail' && Boolean(route.stage))
  const { disabled: stageMotionDisabled } = useCinematicMotion()
  const [showBackToTop, setShowBackToTop] = useState(false)
  useEffect(() => {
    const updateVisibility = () => {
      // On phones the button would sit on the Stage filter line, so it waits until that line is off screen.
      const filters = window.innerWidth <= 760 ? document.querySelector('.stage-filters')?.getBoundingClientRect() : undefined
      const coversFilters = filters ? filters.bottom > 0 && filters.top < window.innerHeight : false
      setShowBackToTop(window.scrollY > 480 && !coversFilters)
    }
    updateVisibility()
    window.addEventListener('scroll', updateVisibility, { passive: true })
    window.addEventListener('resize', updateVisibility)
    return () => {
      window.removeEventListener('scroll', updateVisibility)
      window.removeEventListener('resize', updateVisibility)
    }
  }, [])
  const activeView = isPreviewRoute(route) ? route.kind : route.kind === 'settings' ? 'settings' : route.kind === 'friends' ? 'friends' : route.kind === 'stats'
    ? 'stats'
    : route.kind === 'recap' || route.kind === 'scrapbook'
      ? 'recap'
      : route.kind === 'albums' || route.kind === 'album-detail'
        ? 'albums'
        : 'concerts'
  const previewScope = member.commercial_enabled ? scope : undefined
  const badges = useHeaderBadges(member.friends_enabled ? previewScope : undefined, route.kind)
  const headerView = route.kind === 'discover' && route.saved ? 'saved-shows' : activeView
  const profileLibrary = route.kind === 'profile' && !route.handle && Boolean(previewScope)
  const albumCloud = useAlbumLibrary(activeView === 'albums' || profileLibrary, scope)
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem('concert-theme') !== 'light')
  const [dialogOpen, setDialogOpen] = useState(false)
  const queryClient = useQueryClient()
  const [albumDialogOpen, setAlbumDialogOpen] = useState(false)
  const [albumQuery, setAlbumQuery] = useState('')
  const [justRated, setJustRated] = useState<string | null>(null)
  const closeAlbumPrompt = useCallback(() => setJustRated(null), [])
  const [justScored, setJustScored] = useState<string | null>(null)
  const closeAfterAlbum = useCallback(() => setJustScored(null), [])
  const [albumSaving, setAlbumSaving] = useState(false)
  const [albumError, setAlbumError] = useState('')
  const stageEditorOpener = useRef<HTMLButtonElement>(null)
  const [editing, setEditing] = useState<Concert | null>(null)
  const [reviewRecovery, setReviewRecovery] = useState<QueuedMutation | null>(null)
  const [fixing, setFixing] = useState<QueuedMutation | null>(null)
  const [artworkEditing, setArtworkEditing] = useState<Concert | null>(null)
  const [artworkDialogOpen, setArtworkDialogOpen] = useState(false)
  const [restoreOpen, setRestoreOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [artworkSaving, setArtworkSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [artworkError, setArtworkError] = useState('')
  const [search, setSearch] = useState(() => route.kind === 'stage' ? route.query ?? '' : '')
  const [status, setStatus] = useState('')
  const [genre, setGenre] = useState('')
  const [sort, setSort] = useState('date-desc')
  const archiveStorageKey = `encore-hidden-concerts:${member.user_id}`
  const [hiddenConcertIds, setHiddenConcertIds] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(archiveStorageKey) ?? 'null')
      return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []
    } catch {
      return []
    }
  })
  const [showHiddenConcerts, setShowHiddenConcerts] = useState(false)
  const [notice, setNotice] = useState<{ message: string; celebratory: boolean; action?: NoticeAction } | null>(null)
  const noticeTimer = useRef<number | null>(null)
  const returnFocusConcertId = useRef<string | null>(null)
  const concertOpener = useRef<HTMLElement | null>(null)
  const returnFocusAlbumId = useRef<string | null>(null)
  const previousRoute = useRef(route)
  const stageSourceArt = useRef<HTMLImageElement | null>(null)

  useEffect(() => () => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
  }, [])

  useEffect(() => {
    const onPopState = () => {
      const next = readDashboardRoute()
      const previous = previousRoute.current
      // Native section anchors must not reset the page scroll or heading focus.
      if (routeUrl(next) === routeUrl(previous)) return
      const closingStage = previous.kind === 'detail' && previous.stage && next.kind === 'stage'
      const openingStage = next.kind === 'detail' && next.stage
      if (closingStage || openingStage) stageTransition(() => setRoute(next), stageMotionDisabled, openingStage ? stageSourceArt.current : null, closingStage ? stageSourceArt.current : null)
      else setRoute(next)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [stageMotionDisabled])

  useEffect(() => {
    const previous = previousRoute.current
    previousRoute.current = route
    if (route.kind === 'stage' && route.query !== undefined) setSearch(route.query)
    else if (previous.kind === 'stage' && previous.query !== undefined && route.kind === 'stage') setSearch('')
    const concertOverlayTransition = route.kind === 'detail'
      || (previous.kind === 'detail' && (route.kind === 'concerts' || route.kind === 'stage'))
    if (concertOverlayTransition) return

    window.scrollTo({ top: 0, behavior: 'auto' })
    const frame = window.requestAnimationFrame(() => {
      if (stageEditorOpener.current || document.querySelector('dialog[open]')) return
      if (route.kind === 'albums' && returnFocusAlbumId.current) {
        document.getElementById(`album-open-${returnFocusAlbumId.current}`)?.focus()
        returnFocusAlbumId.current = null
        return
      }
      document.querySelector<HTMLElement>('[data-view-heading]')?.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [route])

  const navigate = useCallback((
    nextRoute: DashboardRoute,
    replace = false,
    historyState: Record<string, unknown> = { concertTracker: true },
  ) => {
    const method = replace ? 'replaceState' : 'pushState'
    window.history[method](historyState, '', routeUrl(nextRoute))
    setRoute(nextRoute)
  }, [])
  const closeConcertOverlay = useCallback(() => {
    if (window.history.state?.concertOverlay === true) {
      window.history.back()
      return
    }
    if (stageView) stageTransition(() => navigate({ kind: 'stage' }, true), stageMotionDisabled, null, stageSourceArt.current)
    else navigate({ kind: 'concerts' }, true)
  }, [navigate, stageView, stageMotionDisabled])
  const restoreConcertFocus = useCallback(() => {
    const concertId = returnFocusConcertId.current
    window.requestAnimationFrame(() => {
      if (previousRoute.current.kind !== 'concerts' && previousRoute.current.kind !== 'stage') return
      const opener = concertOpener.current?.isConnected ? concertOpener.current : concertId ? document.getElementById(`concert-open-${concertId}`) : null
      concertOpener.current = null
      if (opener) opener.focus({ preventScroll: true })
      else document.querySelector<HTMLElement>('[data-view-heading]')?.focus({ preventScroll: true })
      if (returnFocusConcertId.current === concertId) returnFocusConcertId.current = null
    })
  }, [])

  useEffect(() => {
    if (route.kind === 'stage' && (returnFocusConcertId.current || document.activeElement === document.body)) restoreConcertFocus()
  }, [route, restoreConcertFocus])

  const navigateFromLink = useCallback((event: MouseEvent<HTMLAnchorElement>, nextRoute: DashboardRoute, replace = false) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.currentTarget.target) return
    event.preventDefault()
    navigate(nextRoute, replace)
  }, [navigate])

  const navigateHeader = (event: MouseEvent<HTMLAnchorElement>) =>
    navigateFromLink(event, readDashboardRoute(new URL(event.currentTarget.href)))

  const library = cloud.library
  const selectedConcert = route.kind === 'detail' ? library?.concerts.find((concert) => concert.id === route.concertId) ?? null : null
  const selectedAlbum = route.kind === 'album-detail' ? albumCloud.albums.find((album) => album.id === route.albumId) ?? null : null
  const pageMetadata = useMemo(() => buildPageMetadata({
    privateLibrary: Boolean(member.library_id),
    album: selectedAlbum,
    concert: selectedConcert,
    missing: route.kind === 'not-found'
      || (route.kind === 'detail' && Boolean(library) && !selectedConcert)
      || (route.kind === 'album-detail' && !albumCloud.loading && !albumCloud.error && !selectedAlbum),
    view: route.kind,
  }), [albumCloud.error, albumCloud.loading, route.kind, selectedAlbum, selectedConcert, library, member.library_id])
  usePageMetadata(pageMetadata)
  const personalConcerts = useMemo(() => library?.concerts.flatMap((concert) => {
    const attendance = concert.attendees.find((attendee) => attendee.user_id === member.user_id)
    const hasReview = concert.reviews.some((review) => review.reviewer_user_id === member.user_id)
    if ((!attendance || attendance.attendance_status === 'Did Not Attend') && !hasReview) return []
    if (!member.library_id || concert.status === 'Cancelled' || !attendance) return [concert]
    if (attendance.attendance_status === 'Did Not Attend') return []
    return [{ ...concert, status: attendance.attendance_status === 'Attended' ? 'Attended' as const : 'Want to Go' as const }]
  }) ?? [], [library, member.library_id, member.user_id])
  const hiddenConcerts = useMemo(() => {
    const savedIds = new Set(hiddenConcertIds)
    return new Set(library?.concerts.filter((concert) => concert.status === 'Cancelled' && savedIds.has(concert.id)).map((concert) => concert.id))
  }, [hiddenConcertIds, library])
  const archiveConcerts = useMemo(() => {
    if (!library) return []
    return showHiddenConcerts ? library.concerts : library.concerts.filter((concert) => !hiddenConcerts.has(concert.id))
  }, [hiddenConcerts, library, showHiddenConcerts])
  const setArchiveHidden = (id: string, hidden: boolean) => {
    if (hidden) setShowHiddenConcerts(false)
    setHiddenConcertIds((current) => {
      const others = current.filter((entry) => entry !== id)
      const next = hidden ? [...others, id] : others
      try {
        localStorage.setItem(archiveStorageKey, JSON.stringify(next))
      } catch {
        // Keep the archive preference active in this session.
      }
      return next
    })
  }
  const archiveVisibility = hiddenConcerts.size > 0 ? <label className="archive-visibility">
    <input type="checkbox" checked={showHiddenConcerts} onChange={(event) => setShowHiddenConcerts(event.target.checked)} />
    Show hidden concerts ({hiddenConcerts.size})
  </label> : null
  const filteredConcerts = useMemo(() => {
    const query = search.trim().toLowerCase()
    return sortConcerts(archiveConcerts.filter((concert) => {
      if (status && concert.status !== status) return false
      if (genre && concert.genre !== genre) return false
      if (query && !`${concert.artist} ${concert.venue}`.toLowerCase().includes(query)) return false
      return true
    }), sort)
  }, [archiveConcerts, genre, search, sort, status])
  const memory = useMemo(() => buildMemoryLane(library?.concerts ?? []), [library])
  const milestones = useMemo(() => buildMilestones(library?.concerts ?? []), [library])
  const genres = useMemo(() => [...new Set(
    (library?.concerts ?? []).map((concert) => concert.genre).filter((value): value is string => Boolean(value)),
  )].sort(), [library])

  const flashNotice = (message: string, celebratory = false, action?: NoticeAction) => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
    setNotice({ message, celebratory, action })
    noticeTimer.current = window.setTimeout(() => setNotice(null), action ? 8000 : 2600)
  }

  const toggleConcertArchiveVisibility = (concert: Concert) => {
    if (hiddenConcerts.has(concert.id)) {
      setArchiveHidden(concert.id, false)
      flashNotice(`${concert.artist} is back in your archive`)
      return
    }
    setArchiveHidden(concert.id, true)
    closeConcertOverlay()
    flashNotice(`${concert.artist} hidden from your archive`, false, {
      label: 'Undo',
      run: () => {
        setArchiveHidden(concert.id, false)
        setNotice(null)
      },
    })
  }

  // The rejected change as the form should show it: what was typed, not what the server holds.
  const rejectedConcert = (change: QueuedMutation): Concert | null => {
    if (change.method === 'POST' && change.path === '/v1/concerts') {
      const body = change.body as ConcertCreate
      return {
        ...body,
        row_version: 1,
        attendees: (library?.members ?? []).filter((row) => row.user_id === member.user_id || body.attendee_user_ids.includes(row.user_id))
          .map((row) => ({ user_id: row.user_id, display_name: row.display_name, attendance_status: attendanceFor(body.status), row_version: 1 })),
        reviews: optimisticReview(body.review, member),
        personal_rating: null,
        combined_rating: null,
      }
    }
    if (change.method !== 'PATCH') return null
    const current = library?.concerts.find((row) => change.path === `/v1/concerts/${row.id}`)
    const body = change.body as ConcertUpdate
    return current ? { ...current, ...body, row_version: body.expected_row_version } : null
  }

  const syncNotices = <>
    {cloud.syncIssues.map((change) => {
      const concert = rejectedConcert(change)
      return <div key={change.id} className="sync-error-banner" role="status">
        {change.label} wasn’t saved. {change.syncIssue?.message}
        <span className="sync-error-actions">
          {concert ? <button type="button" onClick={() => {
            setEditing(concert)
            setFixing(change)
            setFormError('')
            setDialogOpen(true)
          }}>Edit</button> : null}
          <button type="button" onClick={() => void cloud.retryRejected(change).catch(() => undefined)}>Retry</button>
          <button type="button" onClick={() => {
            if (window.confirm(`Discard “${change.label}”? This change has not been saved.`)) void cloud.discardRejected(change)
          }}>Discard</button>
        </span>
      </div>
    })}
    {cloud.error ? <div className="sync-error-banner" role="status">{cloud.error}<button type="button" onClick={() => { void cloud.flushOutbox(); if (!cloud.library) void cloud.refetch() }}>Retry sync</button></div> : null}
    {cloud.reviewIssues.map((draft) => {
      const concertId = queuedReviewConcertId(draft)
      const concert = library?.concerts.find((row) => row.id === concertId) ?? null
      const subject = concert ? `${concert.artist}’s queued review` : draft.label
      const canRetry = concert && draft.reviewIssue?.kind === 'invalid'
      const message = draft.reviewIssue?.kind === 'stale'
        ? `${subject} is older than the saved review.`
        : draft.reviewIssue?.kind === 'missing' || !concert
          ? `${subject} is saved on this device. The concert is unavailable.`
          : draft.reviewIssue?.message.includes('override_reason is required when override_rating is set')
            ? `${subject} needs a reason for the manual rating.`
            : `${subject} needs a correction.`
      return <div key={draft.id} className="sync-error-banner" role="status">
        {message}
        <button type="button" onClick={() => {
          setEditing(concert)
          setReviewRecovery(draft)
          setFormError('')
          setDialogOpen(true)
        }}>{canRetry ? 'Fix review' : 'View queued draft'}</button>
      </div>
    })}
  </>

  const closeConcertEditor = () => {
    setDialogOpen(false)
    setEditing(null)
    setReviewRecovery(null)
    setFixing(null)
    const opener = stageEditorOpener.current
    if (opener) {
      stageEditorOpener.current = null
      window.requestAnimationFrame(() => {
        const target = opener.isConnected ? opener
          : document.getElementById('stage-needs-review-toggle')
            ?? document.getElementById('stage-archive-title')
        target?.focus({ preventScroll: true })
      })
    }
  }

  const saveRecoveredReview = async (review: ReviewWrite) => {
    if (!reviewRecovery) return
    setSaving(true)
    setFormError('')
    try {
      await cloud.replaceRejectedReview(reviewRecovery, review)
      closeConcertEditor()
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Review could not be queued.')
    } finally {
      setSaving(false)
    }
  }

  const discardRecoveredReview = async () => {
    if (!reviewRecovery) return
    setSaving(true)
    setFormError('')
    try {
      await cloud.discardReviewDraft(reviewRecovery)
      closeConcertEditor()
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'The queued draft could not be discarded.')
    } finally {
      setSaving(false)
    }
  }

  const openNew = () => {
    setEditing(null)
    setFormError('')
    setDialogOpen(true)
  }

  const openStageEditor = (concert: Concert, button: HTMLButtonElement) => {
    stageEditorOpener.current = button
    setEditing(concert)
    setFormError('')
    setDialogOpen(true)
  }

  const openArtwork = (concert: Concert) => {
    setArtworkEditing(concert)
    setArtworkError('')
    setArtworkDialogOpen(true)
  }

  const queueConcertReview = (concert: Concert, review: ReviewWrite) =>
    cloud.executeMutation(
      makeMutation('PUT', `/v1/concerts/${concert.id}/review`, review, `Review ${concert.artist}`),
      (current) => ({
        ...current,
        concerts: current.concerts.map((row) => row.id === concert.id ? {
          ...row,
          reviews: [...row.reviews.filter((entry) => entry.reviewer_user_id !== member.user_id), ...optimisticReview(review, member)],
          pending: true,
        } : row),
      }),
    )

  const saveStageReview = async (review: ReviewWrite) => {
    if (!editing) return
    setSaving(true)
    setFormError('')
    try {
      await queueConcertReview(editing, review)
      setJustRated(editing.id)
      closeConcertEditor()
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Review could not be queued.')
    } finally {
      setSaving(false)
    }
  }

  const saveConcert = async (submission: ConcertFormSubmission) => {
    if (!library) return
    setSaving(true)
    setFormError('')
    try {
      if (fixing) {
        const create = fixing.method === 'POST'
        const previous = fixing.body as ConcertCreate & ConcertUpdate
        await cloud.retryRejected(fixing, create
          ? {
              ...previous,
              ...submission.fields,
              attendee_user_ids: member.library_id ? [] : submission.attendee_user_ids,
              review: submission.review && { ...submission.review, expected_row_version: null },
            }
          : { ...submission.fields, expected_row_version: previous.expected_row_version })
        flashNotice(`${submission.fields.artist} changes queued`)
      } else if (!editing) {
        const id = crypto.randomUUID()
        const payload: ConcertCreate = { id, ...submission.fields, attendee_user_ids: member.library_id ? [] : submission.attendee_user_ids, review: submission.review }
        await cloud.executeMutation(
          makeMutation('POST', '/v1/concerts', payload, `Add ${payload.artist}`),
          (current) => ({
            ...current,
            concerts: [{
              id,
              ...submission.fields,
              row_version: 1,
              attendees: current.members.filter((row) => (!member.library_id && submission.attendee_user_ids.includes(row.user_id)) || row.user_id === member.user_id).map((row) => ({ user_id: row.user_id, display_name: row.display_name, attendance_status: attendanceFor(submission.fields.status), row_version: 1 })),
              reviews: optimisticReview(submission.review, member),
              personal_rating: null,
              combined_rating: null,
              pending: true,
            }, ...current.concerts],
          }),
        )
        if (submission.review) setJustRated(id)
        flashNotice(`${payload.artist} queued for cloud sync`, payload.status === 'Attended')
      } else {
        const update: ConcertUpdate = { ...submission.fields, expected_row_version: editing.row_version }
        await cloud.executeMutation(
          makeMutation('PATCH', `/v1/concerts/${editing.id}`, update, `Edit ${editing.artist}`),
          (current) => ({ ...current, concerts: current.concerts.map((concert) => concert.id === editing.id ? { ...concert, ...submission.fields, row_version: concert.row_version + 1, attendees: member.library_id ? followStatus(concert, submission.fields.status, member.user_id) : concert.attendees, pending: true } : concert) }),
        )
        if (!member.library_id) {
          const attendance: AttendanceWrite = {
            attendee_user_ids: submission.attendee_user_ids,
            expected_versions: Object.fromEntries(editing.attendees.map((row) => [row.user_id, row.row_version])),
          }
          await cloud.executeMutation(
            makeMutation('PUT', `/v1/concerts/${editing.id}/attendees`, attendance, `Update ${editing.artist} attendance`),
            (current) => current,
          )
        }
        if (submission.review) {
          await queueConcertReview(editing, submission.review)
          setJustRated(editing.id)
        }
        flashNotice(`${submission.fields.artist} changes queued`, submission.fields.status === 'Attended')
      }
      closeConcertEditor()
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Concert could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  const setAttendance = async (concert: Concert, value: NonNullable<AttendanceWrite['personal_status']>) => {
    const record = concert.attendees.find((entry) => entry.user_id === member.user_id)
    await cloud.executeMutation(makeMutation('PUT', `/v1/concerts/${concert.id}/attendees`, {
      personal_status: value,
      expected_versions: record ? { [member.user_id]: record.row_version } : {},
    }, `Update ${concert.artist} attendance`), (current) => ({
      ...current,
      concerts: current.concerts.map((row) => row.id !== concert.id ? row : {
        ...row,
        attendees: row.attendees.map((entry) => entry.user_id === member.user_id && entry.attendance_status !== value
          ? { ...entry, attendance_status: value, row_version: entry.row_version + 1 }
          : entry),
      }),
    }))
    await cloud.refetch()
  }

  /** One tap: the show happened and you were there. A review can come later, or never. */
  const markAttended = async (concertId: string) => {
    const concert = library?.concerts.find((row) => row.id === concertId)
    if (!concert) return
    try {
      if (concert.status !== 'Attended') {
        const { artist, tour, date, venue, price, genre, projected, seat, type, setlist_url, spotify_url, image, notes, companions } = concert
        const update: ConcertUpdate = { artist, tour, date, venue, price, genre, projected, seat, status: 'Attended', type, setlist_url, spotify_url, image, notes, companions, expected_row_version: concert.row_version }
        await cloud.executeMutation(
          makeMutation('PATCH', `/v1/concerts/${concert.id}`, update, `Mark ${concert.artist} attended`),
          (current) => ({ ...current, concerts: current.concerts.map((row) => row.id === concert.id ? { ...row, status: 'Attended' as const, row_version: row.row_version + 1, attendees: followStatus(row, 'Attended', member.user_id), pending: true } : row) }),
        )
      }
      // A separate account keeps its own answer, which may differ from the show's status.
      if (member.library_id) await setAttendance(concert, 'Attended')
      flashNotice(`${concert.artist} marked as attended`, true)
    } catch (error) {
      flashNotice(error instanceof Error ? error.message : 'Could not mark this show.')
    }
  }

  const deleteConcert = async (concert: Concert) => {
    if (!window.confirm(`Delete ${concert.artist}? This removes it from your library.`)) return false
    await cloud.executeMutation(
      makeMutation('DELETE', `/v1/concerts/${concert.id}`, { expected_row_version: concert.row_version }, `Delete ${concert.artist}`),
      (current) => ({ ...current, concerts: current.concerts.filter((row) => row.id !== concert.id) }),
    )
    flashNotice(`${concert.artist} queued for deletion`)
    return true
  }

  const saveArtwork = async (concert: Concert, image: string | null) => {
    setArtworkSaving(true)
    setArtworkError('')
    try {
      const update: ConcertUpdate = {
        artist: concert.artist,
        tour: concert.tour,
        date: concert.date,
        venue: concert.venue,
        price: concert.price,
        genre: concert.genre,
        projected: concert.projected,
        seat: concert.seat,
        status: concert.status,
        type: concert.type,
        setlist_url: concert.setlist_url,
        spotify_url: concert.spotify_url,
        image,
        notes: concert.notes,
        companions: concert.companions,
        expected_row_version: concert.row_version,
      }
      await cloud.executeMutation(
        makeMutation('PATCH', `/v1/concerts/${concert.id}`, update, `Update ${concert.artist} artwork`),
        (current) => ({ ...current, concerts: current.concerts.map((row) => row.id === concert.id ? { ...row, image, row_version: row.row_version + 1, pending: true } : row) }),
      )
      setArtworkDialogOpen(false)
      setArtworkEditing(null)
      flashNotice(`${concert.artist} image queued for cloud sync`)
    } catch (error) {
      setArtworkError(error instanceof Error ? error.message : 'Artwork could not be saved.')
    } finally {
      setArtworkSaving(false)
    }
  }

  const exportCsv = async () => {
    try {
      await downloadCsv()
      flashNotice('Cloud CSV exported')
    } catch (error) {
      flashNotice(error instanceof Error ? error.message : 'CSV export failed')
    }
  }

  const exportJson = async () => {
    if (!library) return
    try {
      const { albums } = await fetchAlbums()
      downloadJsonBackup(library, albums)
      flashNotice('Backup of concerts and albums downloaded')
    } catch {
      downloadJsonBackup(library)
      flashNotice('Albums couldn’t be loaded. This backup has concerts only.')
    }
  }

  const exportCalendar = () => {
    if (!library) return
    try {
      downloadUpcomingCalendar(library.concerts)
      flashNotice('Upcoming concerts calendar downloaded')
    } catch (error) {
      flashNotice(error instanceof Error ? error.message : 'Calendar export failed')
    }
  }

  const importedAlbum = async (albumId: string, message: string) => {
    setAlbumDialogOpen(false)
    await albumCloud.refetch()
    navigate({ kind: 'album-detail', albumId, editing: false })
    flashNotice(message, true)
  }

  const saveReview = async (album: Album, review: AlbumReviewWrite) => {
    setAlbumSaving(true)
    setAlbumError('')
    try {
      const response = await saveAlbumReview(album.id, review)
      await Promise.all([albumCloud.refetch(), refreshSuggestions()])
      navigate({ kind: 'album-detail', albumId: album.id, editing: false }, true)
      flashNotice(response.message, response.message.includes('published'))
      if (previewScope && review.status === 'published' && review.overall_score != null) setJustScored(album.id)
    } catch (error) {
      setAlbumError(error instanceof Error ? error.message : 'The album review could not be saved.')
    } finally {
      setAlbumSaving(false)
    }
  }

  const refreshSuggestions = () => previewScope
    ? queryClient.invalidateQueries({ queryKey: showAlbumsKey(previewScope) }) : undefined

  const openAlbumSearch = (query = '') => {
    setAlbumQuery(query)
    setAlbumDialogOpen(true)
  }

  /** The suggested album in this journal, or the album search when Spotify has no clear match. */
  const suggestedAlbum = async (entry: SuggestedAlbum) => {
    const id = await journalAlbumId(entry, albumCloud.albums)
    if (!id) {
      openAlbumSearch(`${entry.album.title} ${entry.album.artist}`)
      return null
    }
    const fresh = await albumCloud.refetch()
    return fresh.data?.albums.find((album) => album.id === id) ?? null
  }

  const reviewSuggested = async (entry: SuggestedAlbum) => {
    const album = await suggestedAlbum(entry)
    if (!album) return
    navigate({ kind: 'album-detail', albumId: album.id, editing: !entry.reviewed })
  }

  const scoreSuggested = async (entry: SuggestedAlbum, score: number) => {
    const album = await suggestedAlbum(entry)
    if (!album) return
    // Words they already started stay a draft until they publish them.
    if (album.reviews.some((row) => row.reviewer_user_id === member.user_id)) {
      navigate({ kind: 'album-detail', albumId: album.id, editing: true })
      return
    }
    await saveAlbumReview(album.id, {
      id: crypto.randomUUID(), expected_row_version: null, overall_score: score,
      review_markdown: null, status: 'published', track_reviews: [],
    })
    await Promise.all([albumCloud.refetch(), refreshSuggestions()])
    flashNotice(`${album.title} scored ${score} out of 10`, true)
    setJustScored(album.id)
  }

  const suggestions: AlbumSuggestions | null = previewScope
    ? { scope: previewScope, onReview: reviewSuggested, onScore: scoreSuggested, onNotice: flashNotice }
    : null

  const toggleTheme = () => {
    setDarkMode((value) => {
      localStorage.setItem('concert-theme', value ? 'light' : 'dark')
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', value ? '#f3f5f9' : '#070b16')
      return !value
    })
  }

  if (!library) {
    return <div className={darkMode ? 'app stage-site theme-dark' : 'app stage-site theme-light'}>
      <a className="skip-link" href="#encore-main">Skip to content</a>
      <AppHeader activeView={headerView} hasFriends={Boolean(member.friends_enabled)} hasPreview={Boolean(previewScope)} darkMode={darkMode} loading memberName={member.display_name} pendingCount={cloud.pendingCount} syncState={cloud.syncState} onHome={(event) => navigateFromLink(event, { kind: 'stage' })} onViewNavigate={navigateHeader} />
      <div id="encore-main">
        {route.kind === 'settings' ? <ConcertRatingSettings /> : <main aria-label="Loading concert library" aria-busy="true">
          {syncNotices}
          <OpeningStage label="Loading concert library" />
        </main>}
      </div>
    </div>
  }

  const combinedRankings = library.analytics.rankings.combined ?? []
  const personalScopedRankings = library.personal_analytics.rankings[member.user_id] ?? []
  const openConcert = (concert: Concert) => {
    returnFocusConcertId.current = concert.id
    concertOpener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    const stage = stageView || isPreviewRoute(route)
    const show = () => navigate({ kind: 'detail', concertId: concert.id, stage }, false, { concertTracker: true, concertOverlay: true })
    if (stage) {
      const opener = concertOpener.current
      const featuredArt = document.querySelector<HTMLImageElement>('[data-stage-featured-art]')
      stageSourceArt.current = opener?.querySelector<HTMLImageElement>('img') ?? (featuredArt?.dataset.concertId === concert.id ? featuredArt : document.getElementById(`stage-open-${concert.id}`)?.querySelector<HTMLImageElement>('img') ?? null)
      const requestedFrom = route
      void import('./components/ConcertDetail').then(() => {
        if (previousRoute.current === requestedFrom) stageTransition(show, stageMotionDisabled, stageSourceArt.current)
      }).catch(() => { if (previousRoute.current === requestedFrom) show() })
    } else show()
  }
  const openAlbum = (album: Album) => {
    returnFocusAlbumId.current = album.id
    navigate({ kind: 'album-detail', albumId: album.id, editing: false })
  }
  const renderPreview = (preview: PreviewRoute) => {
    if (!previewScope) return <EncoreStatus title="Preview unavailable"
      message="This view isn’t available for your account.">
      <a className="encore-hero-cta" href="/" onClick={(event) => navigateFromLink(event, { kind: 'stage' })}>Back to concerts</a>
    </EncoreStatus>
    switch (preview.kind) {
      case 'home': return <Home scope={previewScope} personalConcerts={personalConcerts} onAddConcert={openNew} onOpenConcert={openConcert} />
      case 'activity': return <Activity key={preview.post ?? preview.people ?? 'feed'} scope={previewScope} post={preview.post} people={preview.people} />
      case 'diary': return <Diary scope={previewScope} />
      case 'discover': return <Discover key={`${preview.artist ?? ''}:${Boolean(preview.saved)}:${Boolean(preview.releases)}:${preview.days ?? ''}:${Boolean(preview.announce)}`} scope={previewScope}
        artist={preview.artist} releasesOnly={preview.releases} initiallySaved={preview.saved} initialDays={preview.days} announce={preview.announce} />
      case 'groups': return <Groups scope={previewScope} roomId={preview.roomId} concertId={preview.concertId}
        albumId={preview.albumId} artwork={library?.concerts.find((row) => row.id === preview.concertId)?.image} />
      case 'messages': return <Messages key={preview.chatId ?? 'inbox'} scope={previewScope} chatId={preview.chatId} concerts={library?.concerts ?? []} />
      case 'media': return <Media scope={previewScope} concertId={preview.concertId}
        concert={library?.concerts.find((row) => row.id === preview.concertId)} />
      case 'taste': return <TastePage scope={previewScope} />
      case 'profile': return <Profile scope={previewScope} handle={preview.handle} setup={preview.setup} admin={preview.admin} memberId={member.user_id} memberName={member.display_name} concerts={personalConcerts}
        libraryConcerts={library?.concerts ?? []} albums={albumCloud.albums} />
    }
  }

  const concertOverlay = route.kind === 'detail' ? <ConcertDetailOverlay key={route.concertId} onClose={closeConcertOverlay} cinematic={stageView}>
    {selectedConcert ? <Suspense fallback={<ViewLoading compact label="Loading concert details" />}><ConcertDetail cinematic={stageView} concert={selectedConcert} member={member}
      hiddenFromArchive={hiddenConcerts.has(selectedConcert.id)}
      onToggleArchiveVisibility={selectedConcert.status === 'Cancelled' ? () => toggleConcertArchiveVisibility(selectedConcert) : undefined}
      onAttendance={(value) => setAttendance(selectedConcert, value)} milestones={milestones.get(selectedConcert.id) ?? []} onArtwork={openArtwork} onClose={closeConcertOverlay} onEdit={(row) => { setEditing(row); setFormError(''); setDialogOpen(true) }} onDelete={(row) => { void deleteConcert(row).then((deleted) => { if (deleted) navigate({ kind: stageView ? 'stage' : 'concerts' }, true) }) }} /></Suspense> : <section className="detail-not-found"><ArrowLeft size={22} aria-hidden="true" /><h1 id="detail-title" tabIndex={-1}>Concert not found</h1><p>This concert may have been deleted or is not available in your library.</p><button className="button button-primary" type="button" onClick={closeConcertOverlay}>Back to concerts</button></section>}
  </ConcertDetailOverlay> : null
  return (
    <AlbumSuggestionContext value={suggestions}>
    <div className={darkMode ? 'app stage-site theme-dark' : 'app stage-site theme-light'} data-encore-motion={!stageMotionDisabled}>
      <a className="skip-link" href="#encore-main">Skip to content</a>
      <AppHeader activeView={headerView} hasFriends={Boolean(member.friends_enabled)} hasPreview={Boolean(previewScope)} previewScope={previewScope} badges={badges} darkMode={darkMode} memberName={member.display_name} pendingCount={cloud.pendingCount} syncState={cloud.syncState} onAdd={route.kind === 'messages' && route.chatId ? undefined : openNew} onAddAlbum={() => openAlbumSearch()} onExportCalendar={exportCalendar} onExportCsv={() => void exportCsv()} onExportJson={() => void exportJson()} onHome={(event) => navigateFromLink(event, { kind: 'stage' })} onRestoreBackup={!member.library_id || member.role === 'owner' ? () => setRestoreOpen(true) : undefined} onSignOut={signOut} onThemeToggle={toggleTheme} onViewNavigate={navigateHeader} />
      <div id="encore-main" tabIndex={-1}>
      <AppErrorBoundary key={route.kind === 'detail' ? (stageView ? 'stage' : 'concerts') : route.kind}>
      {isPreviewRoute(route) ? <Suspense fallback={<ViewLoading />}>{renderPreview(route)}</Suspense> : stageView ? <Suspense fallback={<OpeningStage label="Loading concerts" />}><StageConcerts switcher={<LibrarySwitch current="concerts" onNavigate={navigateHeader} />} notices={syncNotices} onStartElsewhere={previewScope ? navigateHeader : undefined} chronological={sort === 'date-desc' || sort === 'date-asc'} concerts={filteredConcerts} allConcerts={archiveConcerts} personalConcerts={personalConcerts} memberId={member.user_id} queuedReviewIds={cloud.queuedReviewIds} reviewIssues={cloud.reviewIssues} onReview={(concert, opener) => openStageEditor(concert, opener)} onConfirmAttendance={(concert) => void markAttended(concert.id)} onOpen={openConcert} onAdd={openNew} onClearSearch={() => setSearch('')} search={search}>
        {(year, count, size) => <>
          {syncNotices}
          <StageFilters year={year} count={count} size={size} genres={genres} genre={genre} search={search} sort={sort} status={status} onGenreChange={setGenre} onSearchChange={setSearch} onSortChange={setSort} onStatusChange={setStatus} />
          {archiveVisibility}
        </>}
      </StageConcerts></Suspense> : route.kind === 'concerts' || route.kind === 'detail' ? <main className="page-shell page-shell-feed stage-surface stage-classic">
        <h1 className="sr-only" data-view-heading tabIndex={-1}>Concert Archive</h1>
        <a className="stage-view-link" href="/" onClick={(event) => navigateFromLink(event, { kind: 'stage' })}>Stage view <span aria-hidden="true">↗</span></a>
        <ConcertStage concerts={personalConcerts} onOpen={openConcert} />
        <div className="dashboard-column">
          <StatsStrip concerts={library.concerts} />
          <MemoryLane memory={memory} onOpen={(concert) => openConcert(concert)} onRandom={() => {
            const attended = library.concerts.filter((concert) => concert.status === 'Attended')
            const concert = attended[Math.floor(Math.random() * attended.length)]
            if (concert) openConcert(concert)
          }} />
          {syncNotices}
          <FiltersBar genres={genres} genre={genre} search={search} sort={sort} status={status} onGenreChange={setGenre} onSearchChange={setSearch} onSortChange={setSort} onStatusChange={setStatus} />
          {archiveVisibility}
          <p className="list-meta">Showing {filteredConcerts.length} of {archiveConcerts.length} concerts</p>
          {filteredConcerts.length ? <><h2 className="sr-only" id="concert-archive-title">Concert archive</h2><section className="concert-grid" aria-labelledby="concert-archive-title">{filteredConcerts.map((concert, index) => <ConcertCard key={concert.id} concert={concert} index={index} onArtwork={openArtwork} onDelete={(row) => void deleteConcert(row)} onEdit={(row) => { setEditing(row); setFormError(''); setDialogOpen(true) }} onOpen={openConcert} />)}</section></> : <section className="empty-state"><h2>{library.concerts.length ? 'No concerts match' : 'Add your first concert'}</h2>{library.concerts.length ? <p>Clear a filter or try another artist or venue.</p> : null}{!library.concerts.length ? <button className="button button-primary" type="button" onClick={openNew}>Add concert</button> : null}</section>}
        </div>
        <div className="ranking-column"><RankedSummary personal={personalScopedRankings} /></div>
      </main> : route.kind === 'friends' ? <Suspense fallback={<ViewLoading />}>{scope && member.friends_enabled ? <Friends stage={Boolean(previewScope)} key={route.eventId ?? 'feed'} scope={scope} eventId={route.eventId} /> : <main className="feature-shell"><p>Sign in to use Friends.</p></main>}</Suspense> : route.kind === 'albums' ? <Suspense fallback={<ViewLoading label="Loading album journal" />}><AlbumLibrary switcher={<LibrarySwitch current="albums" onNavigate={navigateHeader} />} albums={albumCloud.albums} currentUserId={member.user_id} error={albumCloud.error} loading={albumCloud.loading} onAdd={() => openAlbumSearch()} onOpen={openAlbum} /></Suspense> : route.kind === 'album-detail' ? selectedAlbum ? <Suspense fallback={<ViewLoading label="Loading album journal" />}>{route.editing ? <AlbumReviewStudio allowScoreOnly={Boolean(previewScope)} album={selectedAlbum} currentUserId={member.user_id} error={albumError} saving={albumSaving} onCancel={() => navigate({ kind: 'album-detail', albumId: selectedAlbum.id, editing: false }, true)} onSave={(review) => saveReview(selectedAlbum, review)} /> : <AlbumJournal previewScope={previewScope} album={selectedAlbum} currentUserId={member.user_id} members={library.members} onBack={(event) => navigateFromLink(event, { kind: 'albums' }, true)} onEdit={() => navigate({ kind: 'album-detail', albumId: selectedAlbum.id, editing: true })} />}</Suspense> : <main className="feature-shell"><section className="detail-not-found"><ArrowLeft size={22} aria-hidden="true" /><h1 data-view-heading tabIndex={-1}>Album not found</h1><p>This album may have been removed or is not available in the shared journal.</p><a className="button button-primary" href="/?view=albums" onClick={(event) => navigateFromLink(event, { kind: 'albums' }, true)}>Back to albums</a></section></main> : route.kind === 'stats' ? <main className="feature-shell companion-shell"><Suspense fallback={<ViewLoading />}><StatsDashboard analytics={route.scope === 'personal' ? library.personal_analytics : library.analytics} concerts={route.scope === 'personal' ? personalConcerts : library.concerts} memberName={member.display_name} rankings={route.scope === 'personal' ? personalScopedRankings : combinedRankings} scope={route.scope} onEditConcert={(row) => { setEditing(row); setFormError(''); setDialogOpen(true) }} onScopeChange={(scope) => navigate({ kind: 'stats', scope }, true)} /></Suspense></main> : route.kind === 'recap' ? <main className="feature-shell companion-shell"><Suspense fallback={<ViewLoading />}><LiveWrapped concerts={personalConcerts} analytics={library.personal_analytics} memberName={member.display_name} onOpenScrapbook={(event) => navigateFromLink(event, { kind: 'scrapbook' })} /></Suspense></main>
      : route.kind === 'settings' ? <ConcertRatingSettings>{previewScope ? <Suspense fallback={null}><ShowSharing scope={previewScope} /></Suspense> : null}</ConcertRatingSettings>
      : route.kind === 'scrapbook' ? <Suspense fallback={<ViewLoading />}><WrappedScrapbook concerts={personalConcerts} memberId={member.user_id} memberName={member.display_name} onBack={(event) => navigateFromLink(event, { kind: 'recap' })} /></Suspense> : route.kind === 'not-found' ? <EncoreStatus code="404" title="This page missed the encore"
        message="This link may be out of date.">
        <a className="encore-hero-cta" href="/" onClick={(event) => navigateFromLink(event, { kind: 'stage' }, true)}>Back to concerts</a>
      </EncoreStatus> : null}
      {stageView ? concertOverlay : <AnimatePresence onExitComplete={restoreConcertFocus}>{concertOverlay}</AnimatePresence>}
      </AppErrorBoundary>
      </div>
      <SiteFooter member={{
        hasDiscover: Boolean(previewScope),
        classic: route.kind === 'concerts',
        darkMode,
        onNavigate: (event) => navigateFromLink(event, readDashboardRoute(new URL(event.currentTarget.href))),
        onSearch: (query) => navigate({ kind: 'stage', query }),
        onThemeToggle: toggleTheme,
      }} />
      {dialogOpen ? <Suspense fallback={null}><AddConcertDialog concert={editing} concerts={library.concerts} currentUserId={member.user_id} error={formError} members={member.library_id ? library.members.filter((row) => row.user_id === member.user_id) : library.members} open saving={saving} onClose={closeConcertEditor} onSave={saveConcert} onSaveReview={stageEditorOpener.current ? saveStageReview : undefined} recovery={reviewRecovery ? { draft: reviewRecovery.body as ReviewWrite, onSave: editing && reviewRecovery.reviewIssue?.kind === 'invalid' ? saveRecoveredReview : undefined, onDiscard: discardRecoveredReview } : undefined} /></Suspense> : null}
      {albumDialogOpen ? <Suspense fallback={null}><AlbumImportDialog open initialQuery={albumQuery} onClose={() => setAlbumDialogOpen(false)} onImported={(albumId, message) => void importedAlbum(albumId, message)} /></Suspense> : null}
      {artworkDialogOpen ? <Suspense fallback={null}><ArtworkDialog concert={artworkEditing} error={artworkError} open saving={artworkSaving} onClose={() => { setArtworkDialogOpen(false); setArtworkEditing(null) }} onSave={saveArtwork} /></Suspense> : null}
      {restoreOpen ? <Suspense fallback={null}><BackupRestoreDialog online={cloud.syncState !== 'offline'} pendingCount={cloud.pendingCount} onClose={() => setRestoreOpen(false)} onRestored={(message) => { setRestoreOpen(false); void cloud.refetch(); flashNotice(message) }} /></Suspense> : null}
      {cloud.conflict ? <Suspense fallback={null}><ConflictDialog conflict={cloud.conflict} onDiscard={() => void cloud.discardConflict()} onRetry={() => void cloud.retryConflict()} /></Suspense> : null}
      {showBackToTop ? <button className="site-back-to-top" type="button" aria-label="Back to top" onClick={() => window.scrollTo({ top: 0, behavior: stageMotionDisabled ? 'auto' : 'smooth' })}><ArrowUp size={15} aria-hidden="true" /><span>Top</span></button> : null}
      {justRated && route.kind !== 'detail' ? <AlbumPrompt key={justRated} concertId={justRated} onClose={closeAlbumPrompt} /> : null}
      {justScored && !(route.kind === 'album-detail' && route.editing) ? <AfterAlbum key={justScored} albumId={justScored} onClose={closeAfterAlbum} /> : null}
      {member.library_id ? <Suspense fallback={null}><HelpChat /></Suspense> : null}
      {member.library_id && library ? <Suspense fallback={null}><Welcome scope={previewScope} userId={member.user_id} name={member.display_name} eligible={library.concerts.length === 0 && (route.kind === 'stage' || route.kind === 'concerts')} friends={Boolean(member.friends_enabled)} paused={dialogOpen} onAddShow={openNew} onAdded={() => void cloud.refetch()} /></Suspense> : null}
      <AnimatePresence>{notice ? <m.div className={`toast${notice.celebratory ? ' toast-celebration' : ''}`} role="status" initial={{ opacity: 0, y: 12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8 }} transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}>{notice.celebratory ? <Sparkles size={18} /> : <CheckCircle2 size={18} />}{notice.message}{notice.action ? <button type="button" className="toast-action" onClick={notice.action.run}>{notice.action.label}</button> : null}</m.div> : null}</AnimatePresence>
    </div>
    </AlbumSuggestionContext>
  )
}

function App() {
  const { error, member, status } = useSession()
  if (status === 'loading') return <EncoreLoading />
  if (status === 'ready' && member) return <Dashboard member={member} />
  return <SessionError message={error} />
}

export default App
