import type {
  AlbumLibraryResponse,
  AlbumMutationResponse,
  AlbumReviewWrite,
  ArtworkSearchResponse,
  BackupPreview,
  BackupRestoreResult,
  ConcertSuggestionMode,
  ConcertSuggestionResponse,
  DiscoveryStatus,
  LibraryResponse,
  LyricBreakdown,
  QueuedMutation,
  ReviewWrite,
  SpotifyAlbumOption,
  SpotifyInsights,
  SpotifyPulse,
  SpotifyRange,
  SpotifyStatus,
} from '../types'

export class ApiError extends Error {
  status: number
  detail: unknown

  constructor(status: number, message: string, detail: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }
}

const detailMessage = (detail: unknown) => {
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    const messages = detail.map((item) => {
      if (!item || typeof item !== 'object') return ''
      const error = item as { loc?: unknown[]; msg?: unknown }
      const location = Array.isArray(error.loc)
        ? error.loc.filter((part) => part !== 'body').map(String).join(' → ')
        : ''
      const message = typeof error.msg === 'string' ? error.msg : ''
      return [location, message].filter(Boolean).join(': ')
    }).filter(Boolean)
    if (messages.length) return messages.join(' · ')
  }
  if (detail && typeof detail === 'object' && 'message' in detail) {
    return String((detail as { message: unknown }).message)
  }
  return 'Cloud request failed.'
}

type SessionBinding = {
  getToken: () => Promise<string | null>
  memberId?: string
  libraryId?: string | null
}

let sessionBinding: SessionBinding | undefined

export function bindApiSession(getToken: SessionBinding['getToken']) {
  const binding: SessionBinding = { getToken }
  sessionBinding = binding
  return () => {
    if (sessionBinding === binding) sessionBinding = undefined
  }
}

export function bindApiMember(memberId: string, libraryId?: string | null) {
  if (sessionBinding) {
    sessionBinding.memberId = memberId
    sessionBinding.libraryId = libraryId
  }
}

export async function encoreFetch(path: string, options: RequestInit = {}, expectedScope?: string) {
  const headers = new Headers(options.headers)
  const active = sessionBinding
  const [expectedMember, expectedLibrary] = expectedScope?.split(':') ?? []
  if (expectedMember && (active?.memberId !== expectedMember || active.libraryId !== expectedLibrary)) {
    throw new ApiError(401, 'Sign in to the account that queued this change.', null)
  }
  if (active) {
    const token = await active.getToken()
    if (!token || sessionBinding !== active) {
      throw new ApiError(401, 'Sign in to Encore again.', null)
    }
    headers.set('Authorization', `Bearer ${token}`)
    if (expectedMember) headers.set('X-Encore-Member', expectedMember)
    if (expectedLibrary) headers.set('X-Encore-Library', expectedLibrary)
  }
  const response = await fetch(`/api${path}`, { ...options, headers })
  if (sessionBinding !== active) throw new ApiError(401, 'Your Encore account changed.', null)
  return response
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  idempotencyKey?: string,
  expectedScope?: string,
): Promise<T> {
  const headers = new Headers(options.headers)
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  if (idempotencyKey) headers.set('Idempotency-Key', idempotencyKey)
  const response = await encoreFetch(path, { ...options, headers }, expectedScope)
  if (!response.ok) {
    const body = await response.json().catch(() => ({ detail: 'Cloud request failed.' }))
    throw new ApiError(response.status, detailMessage(body.detail), body.detail)
  }
  return response.json() as Promise<T>
}

export const fetchLibrary = () =>
  apiRequest<LibraryResponse>('/v1/library')

export type ConcertScoreComponents = Pick<ReviewWrite,
  'enjoyment_score' | 'stage_score' | 'setlist_score' | 'seat_score' | 'performance_score'>

export async function calculateConcertRating(scores: ConcertScoreComponents, signal: AbortSignal) {
  const result = await apiRequest<{ reviews: { final_rating: number | null }[] }>('/v1/ratings/calculate', {
    method: 'POST',
    body: JSON.stringify({ reviews: [{ reviewer_user_id: 'preview', ...scores }] }),
    signal,
  })
  return result.reviews[0]?.final_rating ?? null
}

export const fetchAlbums = () =>
  apiRequest<AlbumLibraryResponse>('/v1/albums')

export const searchSpotifyAlbums = (
  query: string,
  signal?: AbortSignal,
) =>
  apiRequest<{ results: SpotifyAlbumOption[] }>(`/v1/albums/search?q=${encodeURIComponent(query)}`,
    { signal },
  )

export const importSpotifyAlbum = (
  spotifyAlbumId: string,
  idempotencyKey = crypto.randomUUID(),
) =>
  apiRequest<AlbumMutationResponse>('/v1/albums/import',
    {
      method: 'POST',
      body: JSON.stringify({
        id: crypto.randomUUID(),
        spotify_album_id: spotifyAlbumId,
      }),
    },
    idempotencyKey,
  )

export const saveAlbumReview = (
  albumId: string,
  review: AlbumReviewWrite,
  idempotencyKey = crypto.randomUUID(),
) =>
  apiRequest<AlbumMutationResponse>(`/v1/albums/${albumId}/review`,
    { method: 'PUT', body: JSON.stringify(review) },
    idempotencyKey,
  )

export const searchArtwork = (query: string, signal?: AbortSignal) =>
  apiRequest<ArtworkSearchResponse>(`/v1/artwork/search?q=${encodeURIComponent(query)}`,
    { signal },
  )

export const fetchDiscoveryStatus = (signal?: AbortSignal) =>
  apiRequest<DiscoveryStatus>('/v1/discovery/status', { signal })

export const searchConcertSuggestions = (
  artist: string,
  mode: ConcertSuggestionMode,
  signal?: AbortSignal,
) =>
  apiRequest<ConcertSuggestionResponse>(
    // The backend ignores `city` -- Ticketmaster search is a fixed radius
    // around Toronto, and the other providers use Toronto directly.
    `/v1/discovery/concerts?artist=${encodeURIComponent(artist)}&mode=${mode}`,
    { signal },
  )

export const previewBackup = (backup: unknown) =>
  apiRequest<BackupPreview>('/v1/backups/preview', { method: 'POST', body: JSON.stringify({ backup }) })

export const restoreBackup = (
  backup: unknown,
  preview: Pick<BackupPreview, 'backup_hash' | 'revision_hash'>,
  resolutions: Array<{ key: string, action: 'keep_existing' | 'use_backup' }>,
  idempotencyKey = crypto.randomUUID(),
) => apiRequest<BackupRestoreResult>('/v1/backups/restore', {
  method: 'POST',
  body: JSON.stringify({ backup, ...preview, resolutions }),
}, idempotencyKey)

export const fetchSpotifyStatus = () =>
  apiRequest<SpotifyStatus>('/v1/spotify/status')

export const startSpotifyLogin = () =>
  apiRequest<{ authorize_url: string }>('/v1/spotify/login')

export const connectSpotify = (refreshToken: string) =>
  apiRequest<SpotifyStatus>('/v1/spotify/connect', {
    method: 'POST',
    body: JSON.stringify({ refresh_token: refreshToken }),
  })

export const disconnectSpotify = () =>
  apiRequest<SpotifyStatus>('/v1/spotify/disconnect', { method: 'POST' })

export const fetchSpotifyPulse = (signal?: AbortSignal) =>
  apiRequest<SpotifyPulse>('/v1/spotify/pulse', { signal })

export const fetchSpotifyInsights = (range: SpotifyRange, signal?: AbortSignal) =>
  apiRequest<SpotifyInsights>(`/v1/spotify/insights?range=${range}`, { signal })

export const fetchLyricBreakdown = (artist: string, track?: string, signal?: AbortSignal) => {
  const params = new URLSearchParams({ artist })
  if (track) params.set('track', track)
  return apiRequest<LyricBreakdown>(`/v1/lyrics/breakdown?${params.toString()}`, { signal })
}

export const queuedReviewConcertId = ({ method, path }: QueuedMutation) =>
  method === 'PUT' ? path.match(/^\/v1\/concerts\/([^/]+)\/review$/)?.[1] : undefined

export const sendQueuedMutation = (mutation: QueuedMutation) => {
  const query = mutation.method === 'DELETE' && mutation.body && typeof mutation.body === 'object'
    ? `?expected_row_version=${encodeURIComponent(String((mutation.body as { expected_row_version: number }).expected_row_version))}`
    : ''
  return apiRequest<{
    concert_id: string
    resource_row_version: number
    replayed: boolean
    message: string
  }>(`${mutation.path}${query}`,
    {
      method: mutation.method,
      body: mutation.method === 'DELETE' ? undefined : JSON.stringify(mutation.body),
    },
    mutation.idempotencyKey,
    mutation.scope,
  )
}

export async function downloadCsv(): Promise<void> {
  const response = await encoreFetch('/v1/concerts/export.csv')
  if (!response.ok) throw new ApiError(response.status, 'CSV export failed.', null)
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'concert-tracker.csv'
  link.click()
  URL.revokeObjectURL(url)
}
