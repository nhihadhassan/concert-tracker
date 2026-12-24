import { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useConcertRating } from '../../hooks/useConcertRating'
import { Bookmark, CalendarPlus, ExternalLink, EyeOff, Users } from 'lucide-react'
import { apiRequest } from '../../lib/api'
import { ArtistFeedback, ArtistFeedbackStatus } from './ArtistPreferences'
import { useArtistActions } from './useArtistPreferences'
import { Dropdown } from '../Dropdown'
import { DatePicker } from '../DatePicker'
import { ConcertCardMeta, DateCue } from './ConcertCardMeta'
import { PosterLink, StageArtwork, StagePageHero } from './StageArtwork'
import { PastShows } from './PastShows'
import { SpotifyReleaseImportControls } from './SpotifyReleaseImportControls'
import { spotifyReleaseArtists, useSpotifyReleaseImport } from './spotifyReleaseImport'
import {
  dateLabel,
  discoverArtistLink,
  useEvents,
  useNearbyShows,
  type ConcertEntry,
  discoverReason,
  type Filters,
} from './discovery'

type ReleaseEntry = {
  id: string
  artist: string
  title: string
  date: string
  precision: 'year' | 'month' | 'day'
  source: string
  source_url: string | null
  image_url?: string | null
  last_checked: string | null
  editable: boolean
  album_id: string | null
  conflicting: boolean
}
type ReleaseCalendar = {
  entries: ReleaseEntry[]
  catalog: 'current' | 'refreshing' | 'stale' | 'unavailable' | 'no_artists' | 'outside_window'
}

const nearbyRanges = [
  { value: '7', label: 'Next 7 days' },
  { value: '30', label: 'Next 30 days' },
  { value: '90', label: 'Next 90 days' },
]
const discoverRanges = [...nearbyRanges, { value: '180', label: 'Next 180 days' }]
const releasePrecisions = [
  { value: 'day', label: 'Exact date' },
  { value: 'month', label: 'Month and year' },
  { value: 'year', label: 'Year only' },
]
const monthOptions = [
  { value: '', label: 'Select month' },
  ...Array.from({ length: 12 }, (_, month) => ({
    value: String(month + 1).padStart(2, '0'),
    label: new Intl.DateTimeFormat('en-CA', { month: 'long' }).format(new Date(2020, month, 1)),
  })),
]
type ReleaseWriteResult = { id: string }
const base = '/v1/encore'
const safeHttpUrl = (value: string | null) => {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}
const releaseDateLabel = (release: ReleaseEntry) =>
  release.precision === 'year'
    ? release.date.slice(0, 4)
    : release.precision === 'month'
      ? new Date(`${release.date}-01T12:00:00Z`).toLocaleDateString(undefined, {
          month: 'long',
          year: 'numeric',
          timeZone: 'UTC',
        })
      : new Date(`${release.date}T12:00:00Z`).toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
          timeZone: 'UTC',
        })
const whenChecked = (value: string | null) =>
  value ? `Checked ${new Date(value).toLocaleDateString()}` : 'Check date unavailable'

async function putPreference(scope: string, id: string, state: 'saved' | 'hidden' | 'clear') {
  await apiRequest(
    `${base}/discover/${encodeURIComponent(id)}?state=${state}`,
    { method: 'PUT' },
    undefined,
    scope,
  )
}

function useReleases(scope: string, artist: string, start = '', end = '', includeImport = true) {
  const snapshot = useSpotifyReleaseImport(scope)
  const imported = includeImport ? snapshot : null
  const artists = spotifyReleaseArtists(imported)
  const params = new URLSearchParams({ artist })
  if (start) params.set('start', start)
  if (end) params.set('end', end)
  return useQuery({
    queryKey: ['encore-releases', scope, params.toString(), imported?.revision],
    queryFn: ({ signal }) =>
      apiRequest<ReleaseCalendar>(
        `${base}/releases/calendar?${params}`,
        artists.length ? { signal, method: 'POST', body: JSON.stringify({ artists }) } : { signal },
        undefined,
        scope,
      ),
    refetchInterval: (query) =>
      query.state.data?.catalog === 'refreshing' && query.state.dataUpdateCount < 15 ? 8_000 : false,
    staleTime: 60_000,
  })
}

function ConcertCards({ entries, scope }: { entries: ConcertEntry[]; scope: string }) {
  const rating = useConcertRating()
  const cache = useQueryClient()
  const artistActions = useArtistActions(scope)
  const [actionError, setActionError] = useState('')
  const [saving, setSaving] = useState('')
  const change = async (entry: ConcertEntry, state: 'saved' | 'hidden' | 'clear') => {
    setActionError('')
    try {
      await putPreference(scope, entry.id, state)
      await cache.invalidateQueries({ queryKey: ['encore-discover', scope] })
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not update this show.')
    }
  }
  const plan = async (entry: ConcertEntry) => {
    setActionError('')
    setSaving(entry.id)
    try {
      const result = await apiRequest<{ concert_id: string }>(
        `${base}/discover/${encodeURIComponent(entry.id)}/journal`,
        { method: 'POST' },
        undefined,
        scope,
      )
      await cache.invalidateQueries({ queryKey: ['concert-library', scope] })
      location.assign(`/?view=groups&forConcert=${encodeURIComponent(result.concert_id)}`)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not add this show to your concerts.')
      setSaving('')
    }
  }
  return (
    <>
      {actionError && (
        <p className="encore-error" role="alert">
          {actionError}
        </p>
      )}
      <ArtistFeedbackStatus actions={artistActions} />
      <div className="discover-concert-grid">
        {entries.map((entry) => {
          const ticket = safeHttpUrl(entry.ticket_url)
          return (
            <article className="discover-concert" key={entry.id}>
              <PosterLink
                image={entry.image}
                title={entry.artist}
                href={discoverArtistLink(entry.artist)}
                subtitle={[entry.venue, dateLabel(entry.date, entry.time, entry.zone)]
                  .filter(Boolean)
                  .join(' · ')}
              />
              <DateCue date={entry.date} />
              <div className="discover-concert-detail">
                {entry.title !== entry.artist ? <p>{entry.title}</p> : null}
                {entry.reason || entry.distance_km != null ? (
                  <p className="discover-source">
                    {[discoverReason(entry, rating.format), entry.distance_km != null ? `${entry.distance_km} km` : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                ) : null}
                {entry.status && !['onsale', 'offsale'].includes(entry.status) && (
                  <p role="status">{entry.status}</p>
                )}
                {entry.journal_needs_review ? <p>Provider and saved schedules differ.</p> : null}
              </div>
              <ArtistFeedback entry={entry} actions={artistActions} icons />
              <div className="discover-show-actions" role="group" aria-label={`${entry.artist} show`}>
                {entry.journal_id && entry.journal_needs_review ? (
                  <a href={`/?concert=${encodeURIComponent(entry.journal_id)}`}>Review your entry</a>
                ) : entry.journal_id && !['cancelled', 'canceled', 'postponed'].includes(entry.status ?? '') ? (
                  <a href={`/?view=groups&forConcert=${encodeURIComponent(entry.journal_id)}`}>
                    <Users size={17} aria-hidden="true" /> Plan together
                  </a>
                ) : entry.date && !['cancelled', 'canceled', 'postponed'].includes(entry.status ?? '') ? (
                  <button type="button" disabled={Boolean(saving)} title="Save to your concerts and plan"
                    aria-label={`Plan ${entry.artist}, saves to your concerts`} onClick={() => void plan(entry)}>
                    <CalendarPlus size={17} aria-hidden="true" /> {saving === entry.id ? 'Saving…' : 'Plan'}
                  </button>
                ) : null}
                <button type="button" className="discover-icon" aria-label="Save show" title={entry.saved ? 'Saved' : 'Save show'}
                  aria-pressed={entry.saved} onClick={() => void change(entry, entry.saved ? 'clear' : 'saved')}>
                  <Bookmark size={19} aria-hidden="true" />
                </button>
                <button type="button" className="discover-icon" aria-label="Hide show" title="Hide show"
                  onClick={() => void change(entry, 'hidden')}>
                  <EyeOff size={19} aria-hidden="true" />
                </button>
                {ticket && (
                  <a className="discover-icon" href={ticket} target="_blank" rel="noopener noreferrer" aria-label="Event details" title="Event details">
                    <ExternalLink size={19} aria-hidden="true" />
                  </a>
                )}
              </div>
            </article>
          )
        })}
      </div>
    </>
  )
}

function ReleaseCards({
  releases,
  scope,
  preview = false,
}: {
  releases: ReleaseEntry[]
  scope: string
  preview?: boolean
}) {
  const cache = useQueryClient()
  const [error, setError] = useState('')
  const remove = async (id: string) => {
    setError('')
    try {
      await apiRequest(`${base}/releases/${encodeURIComponent(id)}`, { method: 'DELETE' }, undefined, scope)
      await cache.invalidateQueries({ queryKey: ['encore-releases', scope] })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not remove this announcement.')
    }
  }
  return (
    <>
      {error && (
        <p className="encore-error" role="alert">
          {error}
        </p>
      )}
      <div className={preview ? 'encore-preview-list' : 'discover-release-grid'}>
        {releases.map((release) => {
          const source = safeHttpUrl(release.source_url)
          return (
            <article className="discover-release" key={`${release.source}:${release.id}`}>
              {release.image_url ? <StageArtwork kind="album" image={release.image_url} /> : null}
              <h3>
                <a
                  href={
                    release.album_id
                      ? `/?album=${encodeURIComponent(release.album_id)}`
                      : discoverArtistLink(release.artist)
                  }
                >
                  {release.title}
                </a>
              </h3>
              <p>{release.artist}</p>
              <p>
                {releaseDateLabel(release)}
                {release.conflicting ? ' · Conflicting date reports' : ''}
              </p>
              <small>
                {release.source} · {whenChecked(release.last_checked)}
              </small>
              <div className="discover-actions">
                {release.album_id && (
                  <a href={`/?view=albums&album=${encodeURIComponent(release.album_id)}`}>Open album</a>
                )}
                {source && (
                  <a href={source} target="_blank" rel="noopener noreferrer">
                    Source
                  </a>
                )}
                {release.editable && !preview && (
                  <button type="button" onClick={() => void remove(release.id)}>
                    Remove announcement
                  </button>
                )}
              </div>
            </article>
          )
        })}
      </div>
    </>
  )
}

function ReleaseForm({ scope, artist: initialArtist = '' }: { scope: string; artist?: string }) {
  const cache = useQueryClient()
  const [artist, setArtist] = useState(initialArtist)
  const [title, setTitle] = useState('')
  const [precision, setPrecision] = useState('day')
  const [date, setDate] = useState('')
  const [year, setYear] = useState('')
  const [month, setMonth] = useState('')
  const [resetKey, setResetKey] = useState(0)
  const [sourceUrl, setSourceUrl] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    setSaved(false)
    const announcedDate = precision === 'day' ? date : precision === 'month' ? `${year}-${month}` : year
    if (!announcedDate || (precision === 'month' && !month)) {
      setError(precision === 'month' ? 'Select the announced month.' : 'Select the announced date.')
      return
    }
    setBusy(true)
    try {
      await apiRequest<ReleaseWriteResult>(
        `${base}/releases`,
        {
          method: 'PUT',
          body: JSON.stringify({ artist, title, announced_date: announcedDate, source_url: sourceUrl }),
        },
        undefined,
        scope,
      )
      setTitle('')
      setDate('')
      setYear('')
      setMonth('')
      setResetKey((key) => key + 1)
      setSourceUrl('')
      setSaved(true)
      await cache.invalidateQueries({ queryKey: ['encore-releases', scope] })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save this release announcement.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="discover-release-form" onSubmit={(event) => void submit(event)}>
      <label>
        Artist
        <input
          required
          maxLength={160}
          value={artist}
          onChange={(event) => setArtist(event.target.value)}
        />
      </label>
      <label>
        Album title
        <input required maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} />
      </label>
      <div className="encore-control-field">
        <span>Announcement date precision</span>
        <Dropdown label="Announcement date precision" value={precision} options={releasePrecisions} onChange={setPrecision} />
      </div>
      {precision === 'day' ? (
        <div className="encore-control-field">
          <span>Announced date</span>
          <DatePicker key={resetKey} name="announced-date" label="Announced date" defaultValue={date} onDateChange={setDate} />
        </div>
      ) : (
        <label>
          Announced year
          <input required inputMode="numeric" pattern="[0-9]{4}" maxLength={4} value={year} onChange={(event) => setYear(event.target.value)} />
        </label>
      )}
      {precision === 'month' ? (
        <div className="encore-control-field">
          <span>Announced month</span>
          <Dropdown label="Announced month" value={month} options={monthOptions} onChange={setMonth} />
        </div>
      ) : null}
      <label>
        Source URL
        <input
          required
          type="url"
          inputMode="url"
          value={sourceUrl}
          onChange={(event) => setSourceUrl(event.target.value)}
        />
      </label>
      {error && (
        <p className="encore-error" role="alert">
          {error}
        </p>
      )}
      {saved && <p role="status">Announcement saved to your private calendar.</p>}
      <button className="button button-primary" type="submit" disabled={busy}>
        {busy ? 'Saving…' : 'Save announcement'}
      </button>
    </form>
  )
}

export function UpcomingConcerts({
  scope,
  days,
  onDaysChange,
}: {
  scope: string
  days: number
  onDaysChange: (days: number) => void
}) {
  const rating = useConcertRating()
  const result = useNearbyShows(scope, days)
  const artistActions = useArtistActions(scope)
  const shows = result.data?.entries.slice(0, 4) ?? []
  return (
    <section className="encore-home-section" aria-labelledby="upcoming-nearby-title">
      <header>
        <h2 id="upcoming-nearby-title">Near you</h2>
        <Dropdown
          className="encore-nearby-range"
          label="Upcoming timeframe"
          value={String(days)}
          onChange={(value) => onDaysChange(Number(value))}
          options={nearbyRanges}
        />
      </header>
      <ArtistFeedbackStatus actions={artistActions} />
      {result.isLoading ? (
        <p role="status">Loading upcoming shows…</p>
      ) : result.error || result.data?.configured === false ? (
        <p>Show discovery is unavailable right now.</p>
      ) : shows.length ? (
        <div className="encore-poster-grid">
          {shows.map((show) => (
            <article key={show.id} className="encore-nearby-show">
              <PosterLink
                image={show.image}
                title={show.artist}
                href={discoverArtistLink(show.artist)}
                subtitle={<ConcertCardMeta venue={show.venue} date={show.date} />}
              />
              <DateCue date={show.date} />
              {show.reason ? <p className="discover-source">{discoverReason(show, rating.format)}</p> : null}
              <ArtistFeedback entry={show} actions={artistActions} icons />
            </article>
          ))}
        </div>
      ) : (
        <div className="encore-empty"><p>No upcoming shows found for your area.</p></div>
      )}
      <nav className="encore-pills" aria-label="Concert discovery">
        <a href={`/?view=discover&days=${days}`}>See all shows</a>
        <a href="/?view=profile#profile-settings">Refine your taste</a>
      </nav>
    </section>
  )
}

const releaseCalendarDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Toronto' })

function RecentlyReleased({ scope }: { scope: string }) {
  const end = new Date()
  end.setUTCDate(end.getUTCDate() - 1)
  const start = new Date(end)
  start.setUTCDate(start.getUTCDate() - 89)
  const result = useReleases(scope, '', releaseCalendarDay.format(start), releaseCalendarDay.format(end), false)
  const releases = result.data?.entries.filter((release) => release.precision === 'day').slice(-4).reverse()
  if (!releases?.length) return null

  return (
    <div className="encore-recent-releases">
      <h3>Recently released</h3>
      <ReleaseCards releases={releases} scope={scope} preview />
    </div>
  )
}

function releaseEmptyMessage(catalog: ReleaseCalendar['catalog'] | undefined, filtered = false) {
  if (catalog === 'refreshing') return 'Checking for newly announced releases…'
  if (catalog === 'unavailable' || catalog === 'stale') {
    return 'Automatic release dates are temporarily unavailable.'
  }
  if (filtered || catalog === 'outside_window') return 'No release dates match these filters.'
  if (catalog === 'no_artists') {
    return 'Mark an artist Interested or log a listen to get automatic release dates here.'
  }
  return 'No albums are currently listed for your artists in the next 90 days.'
}

export function UpcomingReleases({ scope }: { scope: string }) {
  const result = useReleases(scope, '')
  const releases = result.data?.entries.slice(0, 4) ?? []
  return (
    <section className="encore-home-section" aria-labelledby="upcoming-albums-title">
      <header>
        <h2 id="upcoming-albums-title">New albums</h2>
        <a href="/?view=discover&section=releases">Calendar</a>
      </header>
      {result.isLoading ? (
        <p>Loading release dates…</p>
      ) : result.error ? (
        <p role="alert">Release dates could not be loaded.</p>
      ) : releases.length ? (
        <ReleaseCards releases={releases} scope={scope} preview />
      ) : (
        <>
          <div className="encore-empty"><p role="status">{releaseEmptyMessage(result.data?.catalog)}</p></div>
          <RecentlyReleased scope={scope} />
        </>
      )}
    </section>
  )
}

export function Discover({
  scope,
  artist = '',
  releasesOnly = false,
  initiallySaved = false,
  initialDays = '30',
  announce = false,
}: {
  scope: string
  artist?: string
  releasesOnly?: boolean
  initiallySaved?: boolean
  initialDays?: string
  announce?: boolean
}) {
  const [filters, setFilters] = useState<Filters>({
    artist,
    venue: '',
    city: '',
    festival: '',
    days: ['7', '30', '90', '180'].includes(initialDays) ? initialDays : '30',
    savedOnly: initiallySaved,
  })
  const [searched, setSearched] = useState(filters)
  const [releaseFilters, setReleaseFilters] = useState({ artist, start: '', end: '' })
  const events = useEvents(scope, searched)
  const releases = useReleases(scope, releaseFilters.artist, releaseFilters.start, releaseFilters.end)
  const [section, setSection] = useState<'events' | 'releases'>(releasesOnly ? 'releases' : 'events')
  const [when, setWhen] = useState<'upcoming' | 'past'>('upcoming')
  const related = useMemo(() => {
    const names = new Set(events.data?.entries.map((entry) => entry.artist.toLocaleLowerCase()) ?? [])
    return (releases.data?.entries ?? []).filter((release) => names.has(release.artist.toLocaleLowerCase()))
  }, [events.data, releases.data])
  const update = (key: keyof Filters, value: string | boolean) =>
    setFilters((current) => ({ ...current, [key]: value }))
  return (
    <main className="encore-preview discover-page">
      <StagePageHero
        label="Discover"
        image={
          section === 'events'
            ? events.data?.entries.find((entry) => entry.image)?.image
            : releases.data?.entries.find((entry) => entry.image_url)?.image_url
        }
      />
      <nav className="discover-tabs" aria-label="Discover sections">
        <button type="button" aria-pressed={section === 'events'} onClick={() => setSection('events')}>
          Concerts
        </button>
        <button type="button" aria-pressed={section === 'releases'} onClick={() => setSection('releases')}>
          Albums
        </button>
      </nav>
      {section === 'events' && (
        <div className="discover-when" role="group" aria-label="Show dates">
          <button type="button" aria-pressed={when === 'upcoming'} onClick={() => setWhen('upcoming')}>
            Coming up
          </button>
          <button type="button" aria-pressed={when === 'past'} onClick={() => setWhen('past')}>
            Past 30 days
          </button>
        </div>
      )}
      {section === 'events' && when === 'past' && <PastShows scope={scope} />}
      {section === 'events' && when === 'upcoming' && (
        <>
          <details className="discover-filter-panel" open={Boolean(artist || initiallySaved)}>
            <summary>Find a show</summary>
            <form
              className="discover-filters"
              onSubmit={(event) => {
                event.preventDefault()
                setSearched(filters)
              }}
            >
              {(
                [
                  ['artist', 'Artist'],
                  ['city', 'City'],
                  ['venue', 'Venue'],
                  ['festival', 'Festival'],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input
                    value={filters[key]}
                    onChange={(event) => update(key, event.target.value)}
                    maxLength={key === 'city' ? 80 : 120}
                  />
                </label>
              ))}
              <div className="encore-control-field">
                <span>Date range</span>
                <Dropdown label="Concert date range" value={filters.days} onChange={(value) => update('days', value)} options={discoverRanges} />
              </div>
              <label className="discover-saved-filter">
                <input
                  type="checkbox"
                  checked={filters.savedOnly}
                  onChange={(event) => update('savedOnly', event.target.checked)}
                />{' '}
                Saved shows
              </label>
              <button type="submit" className="button button-secondary">
                Search concerts
              </button>
            </form>
          </details>
          {events.isLoading ? (
            <p>Loading nearby shows…</p>
          ) : events.error ? (
            <p role="alert">Concert discovery is unavailable right now.</p>
          ) : events.data?.configured === false ? (
            <p>Concert discovery is not configured for this account.</p>
          ) : events.data?.entries.length ? (
            <>
              <p className="discover-source">
                {events.data.metro ? `Near ${events.data.metro}` : 'Nearby shows'} ·{' '}
                {whenChecked(events.data.checked_at)}
              </p>
              <ConcertCards entries={events.data.entries} scope={scope} />
              {related.length > 0 && (
                <section className="discover-related">
                  <header>
                    <h2>Related releases</h2>
                    <a
                      href={`/?view=discover&artist=${encodeURIComponent(filters.artist || related[0].artist)}&section=releases`}
                    >
                      See release calendar
                    </a>
                  </header>
                  <ReleaseCards releases={related.slice(0, 6)} scope={scope} preview />
                </section>
              )}
            </>
          ) : (
            <p>No upcoming concerts match these filters.</p>
          )}
        </>
      )}
      {section === 'releases' && (
        <>
          <form
            className="discover-release-search"
            onSubmit={(event) => {
              event.preventDefault()
              const fields = new FormData(event.currentTarget)
              setReleaseFilters({
                artist: String(fields.get('artist') ?? ''),
                start: String(fields.get('start') ?? ''),
                end: String(fields.get('end') ?? ''),
              })
            }}
          >
            <label>
              Filter by artist
              <input name="artist" defaultValue={artist} maxLength={160} />
            </label>
            <div className="encore-control-field">
              <span>From</span>
              <DatePicker name="start" label="From" clearable />
            </div>
            <div className="encore-control-field">
              <span>Through</span>
              <DatePicker name="end" label="Through" clearable />
            </div>
            <button className="button button-secondary" type="submit">
              Filter releases
            </button>
          </form>
          {releases.isLoading ? (
            <p>Loading album release dates…</p>
          ) : releases.error ? (
            <p role="alert">Release dates are unavailable right now.</p>
          ) : releases.data?.entries.length ? (
            <>
              <ReleaseCards releases={releases.data.entries} scope={scope} />
            </>
          ) : (
            <p role="status">
              {releaseEmptyMessage(
                releases.data?.catalog,
                Boolean(releaseFilters.artist || releaseFilters.start || releaseFilters.end),
              )}
            </p>
          )}
          <SpotifyReleaseImportControls key={scope} scope={scope} />
          <details className="discover-filter-panel" open={announce}>
            <summary>Add an announcement</summary>
            <ReleaseForm key={artist} scope={scope} artist={artist} />
          </details>
        </>
      )}
    </main>
  )
}
