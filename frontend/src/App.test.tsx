import { concertRatingTier } from './lib/concertRating'
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render as renderBare, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Album, Analytics, LibraryResponse, QueuedMutation } from './types'

const cloudState = vi.hoisted(() => ({
  error: '',
  reviewIssues: [] as QueuedMutation[],
  syncIssues: [] as QueuedMutation[],
  retryRejected: vi.fn().mockResolvedValue(undefined),
  queuedReviewIds: new Set<string>(),
  library: null as LibraryResponse | null,
  discardReviewDraft: vi.fn().mockResolvedValue(undefined),
  replaceRejectedReview: vi.fn().mockResolvedValue(undefined),
  executeMutation: vi.fn(),
  calculateConcertRating: vi.fn(),
}))

vi.mock('./lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/api')>()
  return {
    ...actual,
    calculateConcertRating: cloudState.calculateConcertRating,
    searchArtwork: vi.fn().mockResolvedValue({
      results: [{
        url: 'https://example.com/sincerely.jpg',
        title: 'Sincerely',
        artist: 'Kali Uchis',
        store_url: 'https://music.apple.com/ca/album/sincerely',
      }],
    }),
  }
})

const analytics: Analytics = {
  total_concerts: 1,
  status_counts: { Attended: 1 },
  date_first: '2025-09-17',
  date_last: '2025-09-17',
  spending: { total_spent_excluding_cancelled: 60, attended_spent: 60, upcoming_committed: 0, priced_concerts: 1, average_attended_ticket: 60, median_attended_ticket: 60 },
  rating_summaries: [{ scope: '11111111-1111-4111-8111-111111111111', rated_concerts: 1, average_rating: 8.5 }],
  projection: { compared_concerts: 1, mean_absolute_error: 0.5, root_mean_square_error: 0.5, bias: 0.5, within_one_point_percent: 100 },
  yearly_trends: [{ year: 2025, concerts: 1, attended: 1, total_spent: 60, average_combined_rating: 8.5 }],
  monthly_trends: [{ year: 2025, month: 9, concerts: 1, attended: 1 }],
  most_attended_weekday: { weekday: 'Wednesday', count: 1 },
  artist_summaries: [{ key: 'Kali Uchis', concerts: 1, attended: 1, total_spent: 60, average_combined_rating: 8.5 }],
  genre_summaries: [{ key: 'Latin', concerts: 1, attended: 1, total_spent: 60, average_combined_rating: 8.5 }],
  venue_summaries: [{ key: 'Scotiabank Arena', concerts: 1, attended: 1, total_spent: 60, average_combined_rating: 8.5 }],
  repeat_artists: [],
  rankings: {
    combined: [{ rank: 1, concert_id: '33333333-3333-4333-8333-333333333333', artist: 'Kali Uchis', concert_date: '2025-09-17', rating: 8.5 }],
    '11111111-1111-4111-8111-111111111111': [{ rank: 1, concert_id: '33333333-3333-4333-8333-333333333333', artist: 'Kali Uchis', concert_date: '2025-09-17', rating: 8.5 }],
  },
}

const library: LibraryResponse = {
  members: [
    { user_id: '11111111-1111-4111-8111-111111111111', email: 'owner@example.com', display_name: 'Nhihad' },
    { user_id: '22222222-2222-4222-8222-222222222222', email: 'partner@example.com', display_name: 'Rachel' },
  ],
  concerts: [{
    id: '33333333-3333-4333-8333-333333333333',
    artist: 'Kali Uchis',
    tour: 'Sincerely,',
    date: '2025-09-17',
    venue: 'Scotiabank Arena (40 Bay St., Toronto, ON M5J 2X2)',
    price: 60,
    genre: 'Latin',
    projected: 8,
    seat: 'Section 319',
    status: 'Attended',
    type: 'Concert',
    setlist_url: null,
    spotify_url: null,
    image: null,
    notes: 'Shared event note',
    companions: 'Rachel',
    row_version: 1,
    attendees: [{ user_id: '11111111-1111-4111-8111-111111111111', display_name: 'Nhihad', attendance_status: 'Attended', row_version: 1 }],
    reviews: [{ id: '44444444-4444-4444-8444-444444444444', reviewer_user_id: '11111111-1111-4111-8111-111111111111', reviewer_name: 'Nhihad', enjoyment_score: 9, stage_score: 8, setlist_score: 8.5, seat_score: 7.5, performance_score: 9, override_rating: null, override_reason: null, notes: 'Personal memory', calculated_rating: 8.7, final_rating: 8.7, is_overridden: false, row_version: 1 }],
    personal_rating: 8.5,
    combined_rating: 8.5,
  }, {
    id: '55555555-5555-4555-8555-555555555555',
    artist: 'J. Cole',
    tour: 'Dreamville Forever',
    date: '2099-12-14',
    venue: 'Scotiabank Arena',
    price: 90,
    genre: 'Hip-Hop',
    projected: 9,
    seat: null,
    status: 'Want to Go',
    type: 'Concert',
    setlist_url: null,
    spotify_url: null,
    image: 'https://example.com/j-cole.jpg',
    notes: null,
    companions: null,
    row_version: 1,
    attendees: [{ user_id: '11111111-1111-4111-8111-111111111111', display_name: 'Nhihad', attendance_status: 'Planned', row_version: 1 }],
    reviews: [],
    personal_rating: null,
    combined_rating: null,
  }],
  analytics,
  personal_analytics: analytics,
}

vi.mock('./hooks/useConcertLibrary', () => ({
  useConcertLibrary: () => ({
    conflict: null,
    discardConflict: vi.fn(),
    discardReviewDraft: cloudState.discardReviewDraft,
    error: cloudState.error,
    executeMutation: cloudState.executeMutation,
    flushOutbox: vi.fn(),
    library: cloudState.library ?? library,
    queuedReviewIds: cloudState.queuedReviewIds,
    pendingCount: 0,
    reviewIssues: cloudState.reviewIssues,
    syncIssues: cloudState.syncIssues,
    retryRejected: cloudState.retryRejected,
    discardRejected: vi.fn(),
    replaceRejectedReview: cloudState.replaceRejectedReview,
    refetch: vi.fn(),
    retryConflict: vi.fn(),
    syncState: 'synced',
  }),
}))

const albums: Album[] = [{
  id: 'aaaaaaaa-1111-4111-8111-111111111111',
  spotify_album_id: 'spotify-in-rainbows',
  title: 'In Rainbows',
  artist: 'Radiohead',
  album_type: 'album',
  release_date: '2007-10-10',
  release_date_precision: 'day',
  image_url: 'https://example.com/in-rainbows.jpg',
  spotify_url: 'https://open.spotify.com/album/example',
  label: 'XL Recordings',
  genres: ['alternative rock'],
  total_tracks: 2,
  duration_ms: 479000,
  row_version: 1,
  tracks: [{
    id: 'bbbbbbbb-1111-4111-8111-111111111111',
    spotify_track_id: 'track-1',
    title: '15 Step',
    disc_number: 1,
    track_number: 1,
    duration_ms: 237000,
    explicit: false,
    spotify_url: null,
  }, {
    id: 'cccccccc-1111-4111-8111-111111111111',
    spotify_track_id: 'track-2',
    title: 'Bodysnatchers',
    disc_number: 1,
    track_number: 2,
    duration_ms: 242000,
    explicit: false,
    spotify_url: null,
  }],
  reviews: [{
    id: 'dddddddd-1111-4111-8111-111111111111',
    reviewer_user_id: '11111111-1111-4111-8111-111111111111',
    reviewer_name: 'Nhihad',
    overall_score: 9.2,
    review_markdown: '## A patient, vivid record\n\nStill revealing details.',
    status: 'published',
    published_at: '2026-07-27T12:00:00Z',
    updated_at: '2026-07-27T12:00:00Z',
    row_version: 1,
    track_reviews: [{
      id: 'eeeeeeee-1111-4111-8111-111111111111',
      album_track_id: 'bbbbbbbb-1111-4111-8111-111111111111',
      personal_rank: 2,
      score: 9,
      notes: 'Perfect opener.',
      row_version: 1,
    }],
  }],
}]

vi.mock('./hooks/useAlbumLibrary', () => ({
  useAlbumLibrary: () => ({
    albums,
    error: '',
    loading: false,
    refetch: vi.fn(),
  }),
}))

import * as api from './lib/api'
import App, { Dashboard } from './App'

// The app always runs inside a query client.
const render = (ui: ReactNode) => {
  const client = new QueryClient()
  return renderBare(ui, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
}

const member = {
  user_id: '11111111-1111-4111-8111-111111111111',
  email: 'owner@example.com',
  display_name: 'Nhihad',
  data_mode: 'staging' as const,
}

const pick = (menu: string, option: string) => {
  fireEvent.click(screen.getByRole('button', { name: menu }))
  fireEvent.click(screen.getByRole('option', { name: option }))
}

describe('Concert Tracker cloud shell', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    cloudState.error = ''
    cloudState.reviewIssues = []
    cloudState.syncIssues = []
    cloudState.retryRejected.mockClear()
    localStorage.removeItem('encore-offline-profile')
    cloudState.queuedReviewIds = new Set()
    cloudState.library = null
    localStorage.removeItem(`encore-concert-rating:${member.user_id}`)
    localStorage.removeItem(`encore-hidden-concerts:${member.user_id}`)
    cloudState.executeMutation.mockClear()
    cloudState.calculateConcertRating.mockReset()
    cloudState.replaceRejectedReview.mockClear()
    window.history.replaceState({}, '', '/?view=classic')
    document.head.querySelector('link[rel="canonical"]')?.remove()
    document.head.querySelector('meta[name="robots"]')?.remove()
  })

  it('renders cloud totals and concert cards with a complete heading hierarchy', () => {
    render(<Dashboard member={member} />)
    expect(screen.getByRole('link', { name: "Encore, return to Concerts" })).toHaveAttribute('href', '/')
    expect(screen.getByRole('heading', { name: 'Concert Archive', level: 1 })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByText('Total concerts')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Kali Uchis' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Concert archive', level: 2 })).toBeInTheDocument()
    expect(screen.getAllByText('Scotiabank Arena').length).toBeGreaterThan(0)
    expect(screen.queryByText(/40 Bay St/)).not.toBeInTheDocument()
    expect(screen.getByText('Proj 80')).toBeInTheDocument()
    expect(screen.queryByText(/combined 8\.5/i)).not.toBeInTheDocument()
    expect(screen.queryByText('Past shows')).not.toBeInTheDocument()
    expect(screen.queryByText('Concert memory journal')).not.toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Ranked summary' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Ranked Summary' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Combined' })).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Artist' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Proj' })).not.toBeInTheDocument()
    expect(screen.getByText('Synced')).toBeInTheDocument()
  })

  it('filters the cloud list by artist', () => {
    render(<Dashboard member={member} />)
    fireEvent.change(screen.getByPlaceholderText('e.g. Kendrick, Scotiabank...'), { target: { value: 'No match' } })
    expect(screen.queryByRole('heading', { name: 'Kali Uchis' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'No concerts match' })).toBeInTheDocument()
  })

  it('prompts for past planned shows and moves an unrated show to Needs review after attendance syncs', async () => {
    window.history.replaceState({}, '', '/')
    const [, upcoming] = library.concerts
    const past = { ...upcoming, id: 'past', artist: 'Past planned show', date: '2024-07-18', image: null }
    const today = new Intl.DateTimeFormat('sv-SE').format(new Date())
    cloudState.library = {
      ...library,
      concerts: [
        past,
        upcoming,
        { ...past, id: 'today', date: today },
        { ...past, id: 'other', attendees: [{ ...past.attendees[0], user_id: library.members[1].user_id }] },
        { ...past, id: 'skipped', attendees: [{ ...past.attendees[0], attendance_status: 'Did Not Attend' }] },
        { ...past, id: 'cancelled', status: 'Cancelled' },
      ],
    }
    const view = render(<Dashboard member={member} />)
    const summary = await screen.findByText('Confirm attendance')
    const queue = summary.closest('details')!
    fireEvent.click(summary)
    expect(within(queue).getAllByRole('button')).toHaveLength(1)
    // One tap, no editor and no review.
    fireEvent.click(within(queue).getByRole('button', { name: /^I was there: Past planned show/ }))
    await waitFor(() => expect(cloudState.executeMutation).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(cloudState.executeMutation).toHaveBeenCalledWith(expect.objectContaining({
      method: 'PATCH',
      path: '/v1/concerts/past',
      body: expect.objectContaining({ status: 'Attended', expected_row_version: past.row_version }),
    }), expect.any(Function))

    cloudState.library = {
      ...cloudState.library,
      concerts: cloudState.library.concerts.map((row) => row.id !== past.id ? row : {
        ...row,
        status: 'Attended',
        attendees: row.attendees.map((attendee) => ({ ...attendee, attendance_status: 'Attended' })),
      }),
    }
    view.rerender(<Dashboard member={member} />)
    expect(screen.queryByText('Confirm attendance')).not.toBeInTheDocument()
    const reviewSummary = screen.getByText('Needs review')
    fireEvent.click(reviewSummary)
    expect(within(reviewSummary.closest('details')!).getByRole('button', { name: /^Review: Past planned show/ })).toBeInTheDocument()
  })

  it('queues only a personal rating for an attended show and removes it after sync', async () => {
    window.history.replaceState({}, '', '/')
    const [base, upcoming] = library.concerts
    const pending = { ...base, id: 'unrated', artist: 'Unrated show', personal_rating: null, reviews: [] }
    cloudState.library = {
      ...library,
      concerts: [
        pending,
        upcoming,
        { ...base, id: 'zero', artist: 'Zero score', personal_rating: 0 },
        { ...pending, id: 'other', artist: 'Rachel only', attendees: [{ ...base.attendees[0], user_id: library.members[1].user_id }] },
        { ...pending, id: 'skipped', artist: 'Skipped show', attendees: [{ ...base.attendees[0], attendance_status: 'Did Not Attend' }] },
      ],
    }
    const view = render(<Dashboard member={member} />)
    const summary = await screen.findByText('Needs review')
    const queue = summary.closest('details')!
    fireEvent.click(summary)
    const opener = within(queue).getByRole('button', { name: /^Review: Unrated show/ })
    expect(within(queue).getAllByRole('button')).toHaveLength(1)
    fireEvent.click(opener)
    const dialog = await screen.findByRole('dialog', { name: 'Review Unrated show' })
    const score = within(dialog).getByLabelText('Enjoyment (60%)')
    await waitFor(() => expect(score).toHaveFocus())
    expect(within(dialog).queryByLabelText('Artist')).not.toBeInTheDocument()
    const submit = within(dialog).getByRole('button', { name: 'Save review' })
    fireEvent.submit(submit.closest('form')!)
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter at least one score')
    expect(cloudState.executeMutation).not.toHaveBeenCalled()
    fireEvent.change(score, { target: { value: '0' } })
    fireEvent.submit(submit.closest('form')!)
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(cloudState.executeMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: 'PUT',
      path: '/v1/concerts/unrated/review',
      body: expect.objectContaining({ enjoyment_score: 0, expected_row_version: null }),
    }), expect.any(Function))

    cloudState.queuedReviewIds = new Set([pending.id])
    view.rerender(<Dashboard member={member} />)
    expect(within(queue).getByRole('button', { name: /^Pending sync: Unrated show/ })).toHaveAttribute('aria-disabled', 'true')

    cloudState.library = { ...library, concerts: [{ ...pending, personal_rating: 0 }] }
    cloudState.queuedReviewIds = new Set()
    view.rerender(<Dashboard member={member} />)
    expect(screen.queryByText('Needs review')).not.toBeInTheDocument()
  })

  it('shows archive year separators only when date sorting spans multiple years', async () => {
    window.history.replaceState({}, '', '/')
    render(<Dashboard member={member} />)
    const archive = await screen.findByRole('region', { name: 'Your shows.' })
    const yearHeadings = () => within(archive).queryAllByRole('heading', { level: 3, name: /^\d{4}$/ })
      .map((heading) => heading.textContent)
    expect(yearHeadings()).toEqual(['2099', '2025'])
    expect(within(archive).getByRole('region', { name: '2025' })).toContainElement(
      within(archive).getByRole('button', { name: 'Open Kali Uchis concert' }),
    )
    pick('Sort by', 'Highest score')
    expect(yearHeadings()).toEqual([])
    expect(within(archive).getAllByRole('button', { name: /^Open .* concert$/ }).map((button) => button.getAttribute('aria-label')))
      .toEqual(['Open Kali Uchis concert', 'Open J. Cole concert'])

    pick('Year', '2025')
    expect(within(archive).getByRole('button', { name: 'Filters (2)' })).toBeInTheDocument()
    fireEvent.click(within(archive).getByRole('button', { name: 'Clear' }))
    expect(yearHeadings()).toEqual(['2099', '2025'])
    pick('Year', '2025')
    expect(yearHeadings()).toEqual([])
    expect(within(archive).getByRole('button', { name: 'Open Kali Uchis concert' })).toBeInTheDocument()
    expect(within(archive).queryByRole('button', { name: 'Open J. Cole concert' })).not.toBeInTheDocument()
  })

  it('hides cancelled concerts from the member’s archive and restores them without a library write', async () => {
    window.history.replaceState({}, '', '/')
    const cancelled = { ...library.concerts[1], id: 'cancelled-show', artist: 'Cancelled show', status: 'Cancelled' as const }
    cloudState.library = { ...library, concerts: [...library.concerts, cancelled] }
    const archiveStorageKey = `encore-hidden-concerts:${member.user_id}`
    const view = render(<Dashboard member={member} />)
    const archive = await screen.findByRole('region', { name: 'Your shows.' })
    const openCancelled = () => within(archive).queryByRole('button', { name: 'Open Cancelled show concert' })
    fireEvent.click(openCancelled()!)
    let dialog = await screen.findByRole('dialog', { name: cancelled.artist })
    fireEvent.click(within(dialog).getByLabelText('Concert options'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hide from archive' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: cancelled.artist })).not.toBeInTheDocument())
    expect(openCancelled()).not.toBeInTheDocument()
    expect(screen.getByText('Cancelled show hidden from your archive')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(openCancelled()).toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem(archiveStorageKey)!)).toEqual([])

    fireEvent.click(openCancelled()!)
    dialog = await screen.findByRole('dialog', { name: cancelled.artist })
    fireEvent.click(within(dialog).getByLabelText('Concert options'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hide from archive' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: cancelled.artist })).not.toBeInTheDocument())
    expect(cloudState.executeMutation).not.toHaveBeenCalled()

    view.unmount()
    window.history.replaceState({}, '', '/?view=classic')
    const restoredView = render(<Dashboard member={member} />)
    expect(screen.queryByRole('button', { name: 'View Cancelled show details' })).not.toBeInTheDocument()
    const showHidden = screen.getByRole('checkbox', { name: 'Show hidden concerts (1)' })
    expect(showHidden).not.toBeChecked()
    fireEvent.click(showHidden)
    expect(screen.getByRole('button', { name: 'View Cancelled show details' })).toBeInTheDocument()

    restoredView.unmount()
    window.history.replaceState({}, '', '/?concert=cancelled-show')
    render(<Dashboard member={member} />)
    dialog = await screen.findByRole('dialog', { name: cancelled.artist })
    fireEvent.click(within(dialog).getByLabelText('Concert options'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Show in archive' }))
    expect(within(dialog).queryByText('Hidden from archive')).not.toBeInTheDocument()
    expect(JSON.parse(localStorage.getItem(archiveStorageKey)!)).toEqual([])
    expect(cloudState.executeMutation).not.toHaveBeenCalled()
  })

  it('remembers the concert rating scale and saves a star score using the existing rating scale', async () => {
    window.history.replaceState({}, '', '/')
    const [rated] = library.concerts
    const unrated = { ...rated, id: 'unrated', artist: 'Unrated show', reviews: [], personal_rating: null }
    cloudState.library = { ...library, concerts: [rated, unrated] }
    const view = render(<Dashboard member={member} />)
    fireEvent.click(screen.getByRole('link', { name: 'Settings' }))
    const settings = screen.getByRole('heading', { name: 'Settings' }).closest('main')!
    fireEvent.click(within(settings).getByRole('radio', { name: 'Out of 10' }))
    expect(within(settings).getByRole('radio', { name: 'Out of 10' })).toBeChecked()
    fireEvent.click(within(settings).getByRole('radio', { name: '5 stars' }))
    expect(within(settings).getByRole('checkbox', { name: 'Show rating guide' })).toBeChecked()
    expect(within(settings).getByText('4.75 ★ and up')).toBeInTheDocument()
    expect(cloudState.executeMutation).not.toHaveBeenCalled()
    view.unmount()

    render(<Dashboard member={member} />)
    expect(screen.getByRole('radio', { name: '5 stars' })).toBeChecked()
    fireEvent.click(screen.getByRole('link', { name: 'Concerts' }))
    const poster = await screen.findByRole('button', { name: 'Open Kali Uchis concert' })
    expect(within(poster).getByText('4.25')).toBeInTheDocument()
    expect(within(poster).getByLabelText('Rating: 4.25 out of 5 stars, Great Show')).toHaveAttribute('data-tier', 'great')
    expect(within(poster).queryByText('Great Show')).not.toBeInTheDocument()
    const summary = await screen.findByText('Needs review')
    fireEvent.click(summary)
    fireEvent.click(screen.getByRole('button', { name: /^Review: Unrated show/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Review Unrated show' })
    const field = within(dialog).getByLabelText('Enjoyment (60%)')
    expect(field).toHaveAttribute('max', '5')
    cloudState.calculateConcertRating.mockResolvedValue(8.5)
    const preview = within(dialog).getByRole('status', { name: 'Final rating preview' })
    const override = within(dialog).getByLabelText('Manual final rating (out of 5)')
    for (const [value, badge] of [['0', 'A miss'], ['2.5', 'Mixed night'], ['3.5', 'Worth seeing'], ['4.25', 'Great Show'], ['4.75', 'Encore']]) {
      fireEvent.change(override, { target: { value } })
      expect(within(preview).getByText(badge)).toBeInTheDocument()
    }
    expect(cloudState.calculateConcertRating).not.toHaveBeenCalled()
    fireEvent.change(override, { target: { value: '' } })
    fireEvent.change(field, { target: { value: '4.125' } })
    expect(await within(preview).findByText('Great Show')).toBeInTheDocument()
    expect(cloudState.calculateConcertRating).toHaveBeenCalledWith(
      { enjoyment_score: 8.25, stage_score: null, setlist_score: null, seat_score: null, performance_score: null },
      expect.any(AbortSignal),
    )
    fireEvent.submit(within(dialog).getByRole('button', { name: 'Save review' }).closest('form')!)
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(cloudState.executeMutation).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: '/v1/concerts/unrated/review',
      body: expect.objectContaining({ enjoyment_score: 8.25 }),
    }), expect.any(Function))
  })

  it('clears an unmatched Stage search in one action', async () => {
    render(<Dashboard member={member} />)
    fireEvent.click(await screen.findByRole('link', { name: 'Stage view' }))
    await screen.findByRole('link', { name: 'Classic view' })
    const search = screen.getByRole('searchbox', { name: 'Search artist or venue' })
    fireEvent.change(search, { target: { value: 'No matching artist' } })

    expect(await screen.findByRole('heading', { name: 'No matching shows.' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))

    expect(search).toHaveValue('')
    expect(await screen.findByText('2 shows')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument()
  })

  it('shows next concert timing without total spend on the main page', () => {
    render(<Dashboard member={member} />)
    expect(screen.getByText('Next concert')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'J. Cole' })).toBeInTheDocument()
    expect(screen.getByText('Monday')).toBeInTheDocument()
    expect(screen.queryByText('Total spent')).not.toBeInTheDocument()
  })

  it('opens the functional add form', async () => {
    render(<Dashboard member={member} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(screen.getByRole('button', { name: 'Concert' }))
    expect(
      await screen.findByRole('heading', { name: 'Add concert' }, { timeout: 5_000 }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Artist, date, and venue are enough. Everything else can wait.')).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Artist' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Venue' })).toBeInTheDocument()
    expect(screen.getAllByText('Your review').length).toBeGreaterThan(0)
  })

  it('repairs only the queued review using its original draft and row version', async () => {
    const draft = {
      id: library.concerts[0].reviews[0].id,
      expected_row_version: 7,
      enjoyment_score: 9.3,
      stage_score: 8,
      setlist_score: 8.5,
      seat_score: 7.5,
      performance_score: 9,
      override_rating: 0,
      override_reason: null,
      notes: 'Pending review note',
    }
    const rejected: QueuedMutation = {
      id: 'pending-review',
      idempotencyKey: 'original-request',
      method: 'PUT',
      path: '/v1/concerts/33333333-3333-4333-8333-333333333333/review',
      body: draft,
      label: 'Review Kali Uchis',
      createdAt: '2026-10-01T00:00:00Z',
      reviewIssue: { kind: 'invalid', message: 'Value error, override_reason is required when override_rating is set' },
    }
    cloudState.reviewIssues = [rejected]
    render(<Dashboard member={member} />)

    expect(screen.getByText('Kali Uchis’s queued review needs a reason for the manual rating.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Fix review' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: 'Fix review for Kali Uchis' })).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Manual final rating (out of 100)')).toHaveValue(0)
    expect(within(dialog).getByLabelText('Review notes')).toHaveValue(draft.notes)
    expect(within(dialog).queryByRole('combobox', { name: 'Artist' })).not.toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText('Override reason'), { target: { value: 'Manual adjustment' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry review' }))

    await waitFor(() => expect(cloudState.replaceRejectedReview).toHaveBeenCalledWith(
      rejected,
      { ...draft, override_reason: 'Manual adjustment' },
    ))
    expect(cloudState.executeMutation).not.toHaveBeenCalled()
  })

  it('reopens a rejected new concert with what was typed and resends the correction', async () => {
    const rejected: QueuedMutation = {
      id: 'rejected-create',
      idempotencyKey: 'original-request',
      method: 'POST',
      path: '/v1/concerts',
      body: {
        id: '99999999-9999-4999-8999-999999999999',
        artist: 'Rejected Band', tour: null, date: '2030-01-02', venue: 'History', price: null, genre: null,
        projected: null, seat: null, status: 'Want to Go', type: 'Concert', setlist_url: null, spotify_url: null,
        image: null, notes: 'Typed notes', companions: null, attendee_user_ids: [], review: null,
      },
      label: 'Add Rejected Band',
      createdAt: '2026-10-01T00:00:00Z',
      syncIssue: { message: 'Notes are too long' },
    }
    cloudState.syncIssues = [rejected]
    render(<Dashboard member={member} />)

    expect(screen.getByText(/Add Rejected Band wasn’t saved\. Notes are too long/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit', description: '' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('combobox', { name: 'Artist' })).toHaveValue('Rejected Band')
    expect(within(dialog).getByLabelText('Event notes')).toHaveValue('Typed notes')
    fireEvent.change(within(dialog).getByLabelText('Event notes'), { target: { value: 'Short' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(cloudState.retryRejected).toHaveBeenCalledWith(
      rejected,
      expect.objectContaining({ artist: 'Rejected Band', notes: 'Short' }),
    ))
    expect(cloudState.executeMutation).not.toHaveBeenCalled()
  })

  it('opens a stale review as a read-only draft without a force retry', async () => {
    const stale: QueuedMutation = {
      id: 'stale-review',
      idempotencyKey: 'original-request',
      method: 'PUT',
      path: '/v1/concerts/33333333-3333-4333-8333-333333333333/review',
      body: { notes: 'Older offline notes', performance_score: 7 },
      label: 'Review Kali Uchis',
      createdAt: '2026-10-01T00:00:00Z',
      reviewIssue: { kind: 'stale', message: 'Review changed' },
    }
    cloudState.reviewIssues = [stale]
    render(<Dashboard member={member} />)

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'View queued draft' }))
    const dialog = await screen.findByRole('dialog', { name: 'Queued review draft' })
    expect(within(dialog).getByLabelText('Review notes')).toHaveAttribute('readonly')
    expect(within(dialog).getByLabelText('Review notes')).toHaveValue('Older offline notes')
    expect(within(dialog).queryByRole('button', { name: 'Retry review' })).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard queued draft' }))
    await waitFor(() => expect(cloudState.discardReviewDraft).toHaveBeenCalledWith(stale))
    expect(cloudState.executeMutation).not.toHaveBeenCalled()
  })

  it('does not queue an unchanged review when editing concert details', async () => {
    render(<Dashboard member={member} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Kali Uchis' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(cloudState.executeMutation.mock.calls.map(([mutation]) => mutation.path)).toEqual([
      '/v1/concerts/33333333-3333-4333-8333-333333333333',
      '/v1/concerts/33333333-3333-4333-8333-333333333333/attendees',
    ])
  })

  it('prevents a manual final rating without a reason from being queued', async () => {
    render(<Dashboard member={member} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Kali Uchis' }))
    fireEvent.change(screen.getByLabelText('Manual final rating (out of 100)'), { target: { value: '84' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Add a reason for the manual final rating.')
    expect(screen.getByRole('heading', { name: 'Edit concert' })).toBeInTheDocument()
  })

  it('defaults a newly entered past concert to attended', async () => {
    const { container } = render(<Dashboard member={member} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.click(screen.getByRole('button', { name: 'Concert' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Select date' }))
    // Previous month's 1st is guaranteed to be in the past regardless of today's day-of-month.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previous month' }))
    fireEvent.click(within(dialog).getByRole('gridcell', { name: '1' }))
    const status = container.querySelector('select[name="status"]') as HTMLSelectElement
    expect(status.value).toBe('Attended')
  })

  it('preloads and selects artwork while editing a concert', async () => {
    render(<Dashboard member={member} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit Kali Uchis' }))
    const artworkOption = await screen.findByRole('button', { name: 'Use Sincerely artwork' })
    fireEvent.click(artworkOption)
    expect(artworkOption).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('img', { name: 'Kali Uchis artwork preview' })).toHaveAttribute(
      'src',
      'https://example.com/sincerely.jpg',
    )
  })

  it('switches between concerts and stats with rankings inside stats', async () => {
    render(<Dashboard member={member} />)
    const navigation = screen.getAllByRole('navigation', { name: 'Primary navigation' })[0]
    const concertsLink = within(navigation).getByRole('link', { name: 'Concerts' })
    const statsLink = within(navigation).getByRole('link', { name: 'Stats' })
    expect(concertsLink).toHaveAttribute('href', '/')
    expect(statsLink).toHaveAttribute('href', '/?view=stats')
    expect(concertsLink).toHaveAttribute('aria-current', 'page')
    fireEvent.click(statsLink)
    expect(statsLink).toHaveAttribute('aria-current', 'page')
    expect(window.location.search).toBe('?view=stats')
    expect(
      await screen.findByRole(
        'heading',
        { name: 'Concert Stats', level: 1 },
        { timeout: 5_000 },
      ),
    ).toBeInTheDocument()
    expect(screen.getByText("Nhihad's personal archive")).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(await screen.findByRole('heading', { name: 'Rankings' })).toBeInTheDocument()
  })

  it('does not reset Stats scroll on native section-anchor navigation', async () => {
    window.history.replaceState({}, '', '/?view=stats')
    render(<Dashboard member={member} />)
    await screen.findByRole('heading', { name: 'Concert Stats' })
    const scroll = vi.spyOn(window, 'scrollTo').mockClear()
    window.history.pushState({}, '', '/?view=stats#rankings-title')
    fireEvent(window, new PopStateEvent('popstate'))
    expect(scroll).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: 'Rankings' })).toBeInTheDocument()
    scroll.mockRestore()
  })

  it.each(['recap', 'wrapped'])('opens Live Recap from /?view=%s', async (view) => {
    window.history.replaceState({}, '', `/?view=${view}`)
    render(<Dashboard member={member} />)
    const navigation = screen.getAllByRole('navigation', { name: 'Primary navigation' })[0]
    expect(within(navigation).getByRole('link', { name: 'Live Recap' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(await screen.findByRole('heading', { name: 'Live Recap', level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Nhihad’s recap', level: 2 })).toBeInTheDocument()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByText('Highest rated show')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show me' })).toHaveTextContent('2025')
    expect(screen.getByRole('button', { name: 'Save recap card' })).toBeInTheDocument()
    expect(document.title).toBe('Encore | Live Recap')
    expect(document.querySelector('link[rel="canonical"]')).toHaveAttribute('href', expect.stringMatching(/\/\?view=recap$/))
    expect(document.body).not.toHaveTextContent(/wrapped/i)
  })

  it('returns to Live Recap from the scrapbook and with back and forward', async () => {
    window.history.replaceState({}, '', '/?view=wrapped')
    render(<Dashboard member={member} />)
    fireEvent.click(await screen.findByRole('link', { name: 'Open Scrapbook' }))
    expect(window.location.search).toBe('?view=scrapbook')
    expect(await screen.findByRole('heading', { name: 'Recap Scrapbook', level: 1 })).toBeInTheDocument()
    expect(document.title).toBe('Encore | Recap Scrapbook')
    expect(document.body).not.toHaveTextContent(/wrapped/i)

    window.history.pushState({}, '', '/?view=wrapped')
    fireEvent(window, new PopStateEvent('popstate'))
    expect(await screen.findByRole('heading', { name: 'Live Recap', level: 1 })).toBeInTheDocument()

    window.history.pushState({}, '', '/?view=scrapbook')
    fireEvent(window, new PopStateEvent('popstate'))
    const back = (await screen.findAllByRole('link', { name: 'Live Recap' })).find((link) => link.closest('.scrap-actions'))
    fireEvent.click(back!)
    expect(window.location.search).toBe('?view=recap')
    expect(await screen.findByRole('heading', { name: 'Live Recap', level: 1 })).toBeInTheDocument()
  })

  it('opens the album journal and keeps track order separate from personal rank', async () => {
    render(<Dashboard member={member} />)
    const navigation = screen.getAllByRole('navigation', { name: 'Primary navigation' })[0]
    fireEvent.click(within(navigation).getByRole('link', { name: 'Albums' }))
    expect(window.location.search).toBe('?view=albums')
    expect(await screen.findByRole('heading', { name: 'Album Journal', level: 1 })).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Open In Rainbows by Radiohead' }, { timeout: 5000 }))
    expect(window.location.search).toBe('?album=aaaaaaaa-1111-4111-8111-111111111111')
    expect(await screen.findByRole('heading', { name: 'In Rainbows', level: 1 }, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.getByText('A patient, vivid record')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'In Rainbows tracklist' })).toHaveTextContent('15 Step')
    expect(screen.getByRole('table', { name: 'In Rainbows tracklist' })).toHaveTextContent('Bodysnatchers')
    expect(screen.getByText('Perfect opener.')).toBeInTheDocument()
  })

  it('opens a formatted album review studio with optional track controls', async () => {
    window.history.replaceState({}, '', '/?album=aaaaaaaa-1111-4111-8111-111111111111')
    render(<Dashboard member={member} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit review' }))
    expect(window.location.search).toContain('mode=edit')
    expect(await screen.findByRole('toolbar', { name: 'Review formatting' })).toBeInTheDocument()
    expect(screen.getByLabelText('15 Step score')).toHaveValue(9)
    expect(screen.getByLabelText('15 Step personal rank')).toHaveValue(2)
    expect(screen.getByRole('button', { name: 'Publish review' })).toBeInTheDocument()
  })

  it('opens a concert detail and restores focus when returning to concerts', async () => {
    render(<Dashboard member={member} />)
    const opener = screen.getByRole('button', { name: 'View Kali Uchis details' })
    fireEvent.click(opener)
    expect(window.location.search).toBe('?concert=33333333-3333-4333-8333-333333333333&view=classic')
    const dialog = await screen.findByRole('dialog', { name: 'Kali Uchis' })
    expect(within(dialog).getByRole('heading', { name: 'Kali Uchis', level: 1 })).toBeInTheDocument()
    expect(within(dialog).getByText('Personal memory')).toBeInTheDocument()
    expect(within(dialog).getByText('Shared event note')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Concert totals' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close concert details' }))
    await waitFor(() => expect(window.location.search).toBe('?view=classic'))
    expect(screen.getByRole('region', { name: 'Concert totals' })).toBeInTheDocument()
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('returns focus to the featured concert button after closing details', async () => {
    render(<Dashboard member={member} />)
    const opener = screen.getByRole('button', { name: 'View concert' })
    opener.focus()
    fireEvent.click(opener)
    const close = await screen.findByRole('button', { name: 'Close concert details' })
    fireEvent.click(close)
    await waitFor(() => expect(window.location.search).toBe('?view=classic'))
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('keeps Stage separate from Classic and returns to Stage from concert details', async () => {
    window.history.replaceState({}, '', '/?view=stage')
    render(<Dashboard member={member} />)
    const footer = screen.getByRole('navigation', { name: 'Site footer' })
    expect(within(footer).getByRole('link', { name: 'Classic view' })).toHaveAttribute('href', '/?view=classic')
    expect(screen.queryByRole('region', { name: 'Concert totals' })).not.toBeInTheDocument()
    const opener = screen.getByRole('button', { name: 'Open Kali Uchis concert' })
    opener.focus()
    fireEvent.click(opener)
    const close = await screen.findByRole('button', { name: 'Close concert details' })
    expect(window.location.search).toBe('?concert=33333333-3333-4333-8333-333333333333')
    fireEvent.click(close)
    await waitFor(() => expect(window.location.search).toBe('?view=stage'))
    await waitFor(() => expect(opener).toHaveFocus())
    fireEvent.click(screen.getByRole('link', { name: 'Classic view' }))
    expect(screen.getByRole('region', { name: 'Concert totals' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Stage view' })).toHaveAttribute('href', '/')
    expect(window.location.search).toBe('?view=classic')
  })

  it('opens Stage by default and returns there through the logo and Concerts tab', async () => {
    window.history.replaceState({}, '', '/')
    render(<Dashboard member={member} />)
    expect(await screen.findByRole('link', { name: 'Classic view' })).toHaveAttribute('href', '/?view=classic')
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute('href', 'https://concert-tracker-sepia.vercel.app/')
    expect(document.head.querySelector('meta[name="robots"]')).not.toBeInTheDocument()
    const poster = screen.getByRole('button', { name: 'Open Kali Uchis concert' })
    expect(within(poster).getByLabelText('Rating: 85/100, Great Show')).toHaveTextContent('85')
    expect(within(poster).getByText('85')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: 'Classic view' }))
    expect(screen.getByRole('region', { name: 'Concert totals' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: 'Encore, return to Concerts' }))
    expect(await screen.findByRole('link', { name: 'Classic view' })).toBeInTheDocument()
    expect(window.location.search).toBe('')
    fireEvent.click(screen.getByRole('link', { name: 'Stats' }))
    expect(window.location.search).toBe('?view=stats')
    fireEvent.click(screen.getByRole('link', { name: 'Concerts' }))
    expect(await screen.findByRole('link', { name: 'Classic view' })).toBeInTheDocument()
    expect(window.location.search).toBe('')
  })

  it('searches the Stage archive from the shared footer', async () => {
    window.history.replaceState({}, '', '/?view=classic')
    render(<Dashboard member={member} />)
    const footer = screen.getByRole('contentinfo')
    const search = within(footer).getByRole('search', { name: 'Search concerts' })
    fireEvent.change(within(search).getByRole('searchbox'), { target: { value: 'Kali Uchis' } })
    fireEvent.submit(search)
    expect(window.location.search).toBe('?q=Kali+Uchis')
    expect(await screen.findByRole('button', { name: 'Open Kali Uchis concert' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open J. Cole concert' })).not.toBeInTheDocument()
  })

  it('shows the site-wide Back to top button only after scrolling and returns to the top', async () => {
    const originalScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY')
    render(<Dashboard member={member} />)
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    expect(screen.queryByRole('button', { name: 'Back to top' })).not.toBeInTheDocument()

    Object.defineProperty(window, 'scrollY', { configurable: true, value: 600 })
    fireEvent.scroll(window)
    const backToTop = await screen.findByRole('button', { name: 'Back to top' })
    fireEvent.click(backToTop)
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }))

    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
    fireEvent.scroll(window)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Back to top' })).not.toBeInTheDocument())
    if (originalScrollY) Object.defineProperty(window, 'scrollY', originalScrollY)
    else Reflect.deleteProperty(window, 'scrollY')
  })

  it('keeps the Back to top button off the Stage filter line on phones', async () => {
    window.history.replaceState({}, '', '/')
    const originals = (['scrollY', 'innerWidth'] as const).map((name) => [name, Object.getOwnPropertyDescriptor(window, name)] as const)
    render(<Dashboard member={member} />)
    const filters = await screen.findByRole('region', { name: 'Concert filters' })
    const place = vi.spyOn(filters, 'getBoundingClientRect')
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 })
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 700 })

    place.mockReturnValue(new DOMRect(0, 300, 390, 100))
    fireEvent.scroll(window)
    expect(screen.queryByRole('button', { name: 'Back to top' })).not.toBeInTheDocument()

    place.mockReturnValue(new DOMRect(0, -200, 390, 100))
    fireEvent.scroll(window)
    expect(await screen.findByRole('button', { name: 'Back to top' })).toBeInTheDocument()
    for (const [name, original] of originals) {
      if (original) Object.defineProperty(window, name, original)
      else Reflect.deleteProperty(window, name)
    }
  })

  it('filters Stage years, flips the ticket, and replays only attended personal shows', async () => {
    window.history.replaceState({}, '', '/?view=stage')
    render(<Dashboard member={member} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Flip ticket' }))
    expect(screen.getByRole('button', { name: 'Show artwork' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Going with')).toBeInTheDocument()
    pick('Year', '2025')
    expect(screen.queryByRole('button', { name: 'Open J. Cole concert' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open Kali Uchis concert' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Replay 2025' }))
    const replay = await screen.findByRole('dialog', { name: 'Concert Replay' })
    expect(within(replay).getByRole('heading', { name: 'Kali Uchis' })).toBeInTheDocument()
    expect(within(replay).getByRole('button', { name: 'Turn sound on' })).toHaveAttribute('aria-pressed', 'false')
    expect(within(replay).getByRole('button', { name: 'Next show' })).toBeDisabled()
    fireEvent.click(within(replay).getByRole('button', { name: 'Close Replay' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Replay 2025' })).toHaveFocus())
    pick('Year', '2099')
    expect(screen.getByRole('button', { name: 'Replay 2099' })).toBeDisabled()
  })

  it('resizes the Stage tiles and remembers the choice', async () => {
    window.history.replaceState({}, '', '/')
    const view = render(<Dashboard member={member} />)
    const slider = await screen.findByRole('slider', { name: 'Tile size' })
    expect(slider).toHaveAttribute('aria-valuetext', '3 across')
    fireEvent.change(slider, { target: { value: '2' } })
    expect(slider).toHaveAttribute('aria-valuetext', '6 across')
    view.unmount()
    render(<Dashboard member={member} />)
    expect(await screen.findByRole('slider', { name: 'Tile size' })).toHaveAttribute('aria-valuetext', '6 across')
    fireEvent.click(screen.getByRole('button', { name: 'List view' }))
    expect(screen.queryByRole('slider', { name: 'Tile size' })).not.toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('region', { name: '2025' })).getByRole('button', { name: 'Open Kali Uchis concert' }))
    expect(await screen.findByRole('dialog', { name: 'Kali Uchis' })).toBeInTheDocument()
    localStorage.removeItem('encore-tiles-wide')
    localStorage.removeItem('encore-shows-list')
  })

  it('shows the rating guide until someone turns it off, even with older saved settings', () => {
    const key = `encore-concert-rating:${member.user_id}`
    localStorage.setItem(key, JSON.stringify({ scale: 10, showGuide: false }))
    window.history.replaceState({}, '', '/?view=settings')
    const view = render(<Dashboard member={member} />)
    expect(screen.getByRole('radio', { name: 'Out of 10' })).toBeChecked()
    const guide = screen.getByRole('checkbox', { name: 'Show rating guide' })
    expect(guide).toBeChecked()
    fireEvent.click(guide)
    view.unmount()
    render(<Dashboard member={member} />)
    expect(screen.getByRole('checkbox', { name: 'Show rating guide' })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: 'Out of 10' })).toBeChecked()
    localStorage.removeItem(key)
  })

  it('lights the rating in show details by tier, without a badge', async () => {
    const key = `encore-concert-rating:${member.user_id}`
    window.history.replaceState({}, '', `/?concert=${library.concerts[0].id}`)
    render(<Dashboard member={member} />)
    const dialog = await screen.findByRole('dialog', { name: 'Kali Uchis' })
    const score = dialog.querySelector('.detail-rating-primary .tier-score')!
    expect(score).toHaveAttribute('data-tier', concertRatingTier(library.concerts[0].personal_rating!).id)
    expect(dialog.querySelector('.concert-rating-badge')).toBeNull()
    localStorage.removeItem(key)
  })

  it('closes a directly linked Stage concert back to the Stage page', async () => {
    window.history.replaceState({}, '', '/?concert=33333333-3333-4333-8333-333333333333')
    render(<Dashboard member={member} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Close concert details' }))
    await waitFor(() => expect(window.location.search).toBe(''))
    expect(await screen.findByRole('link', { name: 'Classic view' })).toBeInTheDocument()
  })

  it('reopens and closes concert details through browser history', async () => {
    render(<Dashboard member={member} />)
    fireEvent.click(screen.getByRole('button', { name: 'View Kali Uchis details' }))
    await screen.findByRole('dialog', { name: 'Kali Uchis' })

    window.history.back()
    fireEvent(window, new PopStateEvent('popstate'))
    await waitFor(() => expect(window.location.search).toBe('?view=classic'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    window.history.forward()
    fireEvent(window, new PopStateEvent('popstate'))
    await waitFor(() => expect(window.location.search).toContain('concert='))
    expect(await screen.findByRole('dialog', { name: 'Kali Uchis' })).toBeInTheDocument()
  })

  it('honors a shared stats deep link and scope switching', async () => {
    window.history.replaceState({}, '', '/?view=stats&scope=shared')
    render(<Dashboard member={member} />)
    expect(await screen.findByRole('heading', { name: 'Concert Stats' })).toBeInTheDocument()
    expect(screen.getByText('Shared archive')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Shared' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Personal' }))
    expect(await screen.findByText("Nhihad's personal archive")).toBeInTheDocument()
  })

  it('responds to popstate deep links and handles deleted concert URLs', async () => {
    render(<Dashboard member={member} />)
    window.history.pushState({}, '', '/?view=stats&scope=shared')
    fireEvent(window, new PopStateEvent('popstate'))
    expect(await screen.findByText('Shared archive')).toBeInTheDocument()

    window.history.pushState({}, '', '/?concert=deleted-concert&view=classic')
    fireEvent(window, new PopStateEvent('popstate'))
    expect(screen.getByRole('heading', { name: 'Concert not found' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Concert totals' })).toBeInTheDocument()
  })

  it('shows a branded not-found view for unknown paths', () => {
    window.history.replaceState({}, '', '/lost-show')
    render(<Dashboard member={member} />)
    expect(screen.getByRole('heading', { name: 'This page missed the encore' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: 'Back to concerts' }))
    expect(window.location.pathname).toBe('/')
  })

  it('omits empty optional detail metadata', async () => {
    const row = library.concerts[0]
    const original = { personal_rating: row.personal_rating, combined_rating: row.combined_rating, reviews: row.reviews, notes: row.notes }
    Object.assign(row, { personal_rating: null, combined_rating: null, reviews: [], notes: null })
    window.history.replaceState({}, '', `/?concert=${row.id}`)

    const view = render(<Dashboard member={member} />)
    const dialog = await screen.findByRole('dialog', { name: 'Kali Uchis' })
    expect(screen.queryByText('Not rated yet')).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('img', { name: 'Kali Uchis concert artwork' })).not.toBeInTheDocument()
    expect(within(dialog).queryByText('No personal memory recorded yet.')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('No shared event notes recorded.')).not.toBeInTheDocument()

    view.unmount()
    Object.assign(row, original)
  })

  it('expands secondary filters without hiding search', () => {
    render(<Dashboard member={member} />)
    const filterButton = screen.getByRole('button', { name: 'Filters' })
    expect(filterButton).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(filterButton)
    expect(filterButton).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByPlaceholderText('e.g. Kendrick, Scotiabank...')).toBeInTheDocument()
  })

  it('keeps exports in the menu, closes it with Escape and returns focus', async () => {
    render(<Dashboard member={member} />)
    const heading = screen.getByRole('heading', { name: 'Concert Archive', level: 1 })
    await waitFor(() => expect(heading).toHaveFocus())
    const toggle = screen.getByRole('button', { name: 'Menu' })
    fireEvent.click(toggle)
    const menu = screen.getByRole('dialog', { name: 'Menu' })
    expect(within(menu).getByRole('button', { name: 'Export spreadsheet (CSV)' })).toBeInTheDocument()
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument()
    expect(toggle).toHaveFocus()
  })

  it('offers a concert or an album from the one Add button, and opens the old diary link on Concerts', async () => {
    window.history.replaceState({}, '', '/?view=diary')
    render(<Dashboard member={member} />)
    expect(await screen.findByRole('navigation', { name: 'Library' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    const choices = screen.getByRole('group', { name: 'What to add' })
    expect(within(choices).getByRole('button', { name: 'Concert' })).toBeInTheDocument()
    expect(within(choices).getByRole('button', { name: 'Album' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'What to add' })).not.toBeInTheDocument()
  })

  it('opens straight into the library with no sign-in step', async () => {
    vi.spyOn(api, 'apiRequest').mockResolvedValue(member)
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Concert Archive' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: "Encore, return to Concerts" })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Sign in' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument()
  })

  it('opens with an Encore-native shell while the session is loading', () => {
    vi.spyOn(api, 'apiRequest').mockImplementation(() => new Promise(() => undefined))
    const view = render(<App />)
    expect(screen.getByRole('link', { name: "Encore, return to Concerts" })).toHaveAttribute('href', '/')
    expect(screen.getByRole('heading', { name: 'Opening Encore', level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('main', { name: 'Opening Encore' })).toHaveAttribute('aria-busy', 'true')
    expect(view.container.querySelector('.page-shell-feed, .dashboard-column, .ranking-column')).not.toBeInTheDocument()
    view.unmount()
  })

  it('updates titles, descriptions, and canonicals for detail views', async () => {
    window.history.replaceState({}, '', '/?concert=33333333-3333-4333-8333-333333333333')
    render(<Dashboard member={member} />)
    await screen.findByRole('heading', { name: 'Kali Uchis', level: 1 })
    expect(document.title).toBe('Kali Uchis at Scotiabank Arena | Encore')
    expect(document.head.querySelector('meta[name="description"]')).toHaveAttribute('content', expect.stringContaining('Kali Uchis at Scotiabank Arena'))
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute('href', 'https://concert-tracker-sepia.vercel.app/?concert=33333333-3333-4333-8333-333333333333')
    expect(document.head.querySelector('meta[property="og:title"]')).toHaveAttribute('content', document.title)
    expect(document.head.querySelector('meta[name="twitter:title"]')).toHaveAttribute('content', document.title)
  })

  it('normalizes stats and album-edit canonicals', async () => {
    window.history.replaceState({}, '', '/?view=stats&scope=shared')
    const view = render(<Dashboard member={member} />)
    await screen.findByText('Shared archive')
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute('href', 'https://concert-tracker-sepia.vercel.app/?view=stats')
    expect(document.title).toBe('Encore | Stats')

    view.unmount()
    window.history.replaceState({}, '', '/?album=aaaaaaaa-1111-4111-8111-111111111111&mode=edit')
    render(<Dashboard member={member} />)
    await screen.findByRole('heading', { name: 'In Rainbows', level: 1 })
    expect(document.title).toBe('In Rainbows by Radiohead | Encore')
    expect(document.head.querySelector('link[rel="canonical"]')).toHaveAttribute('href', 'https://concert-tracker-sepia.vercel.app/?album=aaaaaaaa-1111-4111-8111-111111111111')
  })

  it('removes canonicals and adds noindex for missing records', () => {
    window.history.replaceState({}, '', '/?concert=deleted-concert&view=classic')
    render(<Dashboard member={member} />)
    expect(screen.getByRole('heading', { name: 'Concert not found' })).toBeInTheDocument()
    expect(document.title).toBe('Encore | Concert Not Found')
    expect(document.head.querySelector('link[rel="canonical"]')).not.toBeInTheDocument()
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex')
  })

  it('shows an error screen when the profile cannot be loaded', async () => {
    vi.spyOn(api, 'apiRequest').mockRejectedValue(new Error('Cloud data service is unavailable'))
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Library unavailable' })).toBeInTheDocument()
    expect(screen.getByText('Cloud data service is unavailable')).toBeInTheDocument()
  })

  it('opens the saved profile when the server cannot be reached, but not when sign-in is refused', async () => {
    localStorage.setItem('encore-offline-profile', JSON.stringify(member))
    const request = vi.spyOn(api, 'apiRequest').mockRejectedValue(new TypeError('Failed to fetch'))
    const offline = render(<App />)
    expect(await screen.findByRole('heading', { name: 'Concert Archive' })).toBeInTheDocument()
    offline.unmount()

    request.mockRejectedValue(new api.ApiError(403, 'This Encore account is unavailable', null))
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Library unavailable' })).toBeInTheDocument()
  })
})
