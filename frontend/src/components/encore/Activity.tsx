import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, ArrowUpRight, ChevronRight, Pause, Play } from 'lucide-react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCinematicMotion, useCinematicScene } from '../../hooks/useCinematicMotion'
import type { Concert } from '../../types'
import { formatConcertRating100 } from '../../lib/concertRating'
import { encoreKey, jsonWrite, previewRequest } from './api'
import { UpcomingConcerts, UpcomingReleases } from './Discover'
import { dateLabel, discoverArtistLink, useNearbyShows } from './discovery'
import { ConcertCardMeta } from './ConcertCardMeta'
import { venueName } from './concertMetadata'
import { PosterLink, StageArtwork, StagePageHero } from './StageArtwork'
import { Dropdown } from '../Dropdown'

interface ActivityEntry {
  id: string
  subject_id: string
  journal_id: string | null
  category: 'concert' | 'album'
  kind: 'going' | 'review'
  score: number | null
  review_text: string | null
  published_at: string
  local_date: string | null
  audience: 'friends' | 'followers' | 'private'
  artist: string
  title: string
  handle: string
  display_name: string
  is_mine: boolean
  artwork_url?: string | null
}

interface Cursor {
  before: string
  before_id: string
}

interface ActivityPage {
  entries: ActivityEntry[]
  cursor: Cursor | null
}

const activityLink = (id: string) => `/?view=activity&post=${encodeURIComponent(id)}`
const titleOf = (entry: ActivityEntry) => (entry.category === 'album' ? entry.title : entry.artist)
const actionOf = (entry: ActivityEntry) =>
  entry.audience === 'private' ? 'Reviewed in Diary'
    : entry.kind === 'going' ? 'Going' : entry.category === 'album' ? 'Album review' : 'Concert review'
const scoreOf = (entry: ActivityEntry) =>
  entry.score == null
    ? undefined
    : entry.category === 'album'
      ? `${entry.score}/10`
      : `${formatConcertRating100(entry.score)}/100`
const detailOf = (entry: ActivityEntry) =>
  [
    entry.category === 'album' ? entry.artist : venueName(entry.title),
    entry.local_date ? dateLabel(entry.local_date, null, null) : '',
  ]
    .filter(Boolean)
    .join(' · ')
const formatPublished = (value: string) =>
  new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', timeZone: 'America/Toronto' }).format(
    new Date(value),
  )

const activityMonthLabel = new Intl.DateTimeFormat('en-CA', {
  month: 'long', year: 'numeric', timeZone: 'America/Toronto',
})

function ActivityRow({ entry }: { entry: ActivityEntry }) {
  const { disabled } = useCinematicMotion()
  const href = entry.audience === 'private' && entry.journal_id
    ? `/?concert=${encodeURIComponent(entry.journal_id)}`
    : activityLink(entry.id)
  return (
    <article className="encore-activity-row" data-motion-disabled={disabled}>
      <a href={href} className="encore-activity-art" tabIndex={-1} aria-hidden="true">
        <StageArtwork image={entry.artwork_url} kind={entry.category} />
      </a>
      <div className="encore-activity-body">
        <p className="encore-activity-attribution">
          {entry.is_mine ? 'You' : entry.display_name} <span>· {actionOf(entry)}</span>
        </p>
        <h2>
          <a href={href}>{titleOf(entry)}</a>
        </h2>
        {entry.category === 'concert'
          ? <ConcertCardMeta venue={entry.title} date={entry.local_date} />
          : <p className="encore-activity-detail">{detailOf(entry)}</p>}
        {entry.review_text ? <p className="encore-activity-excerpt">{entry.review_text}</p> : null}
      </div>
      <div className="encore-activity-aside">
        {scoreOf(entry) ? <strong aria-label={`Rating ${scoreOf(entry)}`}>{scoreOf(entry)}</strong> : null}
        <time dateTime={entry.published_at}>{formatPublished(entry.published_at)}</time>
        <ChevronRight size={19} aria-hidden="true" />
      </div>
    </article>
  )
}

function PostActions({ entry, scope }: { entry: ActivityEntry; scope: string }) {
  const queryClient = useQueryClient()
  const [reporting, setReporting] = useState(false)
  const [reason, setReason] = useState('')
  const withdraw = useMutation({
    mutationFn: () => previewRequest(scope, `/activity/${entry.id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: encoreKey(scope) }),
  })
  const report = useMutation({
    mutationFn: () => previewRequest(scope, `/activity/${entry.id}/report`, jsonWrite('PUT', { reason })),
    onSuccess: () => setReporting(false),
  })
  return (
    <>
      <div className="encore-actions">
        {entry.journal_id ? (
          <a href={`/?${entry.category === 'album' ? 'album' : 'concert'}=${entry.journal_id}`}>
            Open journal entry
          </a>
        ) : null}
        {entry.kind === 'going' && entry.audience === 'friends' ? (
          <a href={`/?show=${entry.subject_id}`}>View show</a>
        ) : null}
        {entry.is_mine ? (
          <button
            type="button"
            className="button button-secondary"
            disabled={withdraw.isPending}
            onClick={() => withdraw.mutate()}
          >
            Withdraw
          </button>
        ) : (
          <button
            type="button"
            className="button button-secondary"
            aria-expanded={reporting}
            onClick={() => setReporting(!reporting)}
          >
            Report
          </button>
        )}
      </div>
      {reporting ? (
        <form
          className="encore-actions"
          onSubmit={(event) => {
            event.preventDefault()
            report.mutate()
          }}
        >
          <label>
            Reason
            <input
              required
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
            />
          </label>
          <button className="button button-primary" disabled={report.isPending}>
            Submit report
          </button>
        </form>
      ) : null}
      {report.isSuccess ? <p role="status">Report submitted.</p> : null}
      {withdraw.error || report.error ? (
        <p role="alert">{(withdraw.error || report.error)?.message}</p>
      ) : null}
    </>
  )
}

function DirectPost({ scope, post }: { scope: string; post: string }) {
  const query = useQuery({
    queryKey: [...encoreKey(scope), 'post', post],
    queryFn: () => previewRequest<ActivityEntry>(scope, `/activity/${encodeURIComponent(post)}`),
    retry: false,
    refetchOnMount: 'always',
  })
  const entry = query.isFetching || query.isError ? undefined : query.data
  return (
    <main className="encore-preview encore-post">
      <StagePageHero
        label="Activity"
        title={entry ? titleOf(entry) : undefined}
        image={entry?.artwork_url}
        kind={entry?.category}
      >
        {entry ? <p>{detailOf(entry)}</p> : null}
        <a href="/?view=activity">Back to Activity</a>
      </StagePageHero>
      {query.isFetching ? <p role="status">Checking post access…</p> : null}
      {query.error ? <p role="alert">{query.error.message}</p> : null}
      {entry ? (
        <section className="encore-post-reading" aria-label="Shared post">
          <header>
            <h2>{actionOf(entry)}</h2>
            {entry.is_mine ? (
              <span>{entry.display_name}</span>
            ) : (
              <a href={`/?view=profile&handle=${encodeURIComponent(entry.handle)}`}>{entry.display_name}</a>
            )}
            <small>
              {formatPublished(entry.published_at)} ·{' '}
              {entry.audience === 'friends' ? 'Friends' : 'Followers'}
            </small>
          </header>
          {scoreOf(entry) ? <strong className="encore-post-score">{scoreOf(entry)}</strong> : null}
          {entry.review_text ? <p className="encore-review-copy">{entry.review_text}</p> : null}
          <PostActions entry={entry} scope={scope} />
        </section>
      ) : null}
    </main>
  )
}

const peopleFilters = [
  ['all', 'All'],
  ['friends', 'Friends'],
  ['recent', 'Friends and me'],
  ['following', 'Following'],
  ['me', 'Me'],
] as const

export function Activity({ scope, post, people }: { scope: string; post?: string; people?: string }) {
  const [relationship, setRelationship] = useState(peopleFilters.find(([value]) => value === people)?.[0] ?? 'all')
  const [category, setCategory] = useState('all')
  const feed = useInfiniteQuery({
    queryKey: [...encoreKey(scope), 'activity', relationship, category],
    enabled: !post,
    initialPageParam: null as Cursor | null,
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams({ relationship, category, include_journal: 'true' })
      if (pageParam) {
        params.set('before', pageParam.before)
        params.set('before_id', pageParam.before_id)
      }
      return previewRequest<ActivityPage>(scope, `/activity?${params}`, { signal })
    },
    getNextPageParam: (page) => page.cursor ?? undefined,
  })
  const sentinel = useRef<HTMLDivElement>(null)
  const { fetchNextPage, hasNextPage, isFetching, isFetchNextPageError } = feed
  useEffect(() => {
    const target = sentinel.current
    if (post || !target || !hasNextPage || isFetching || isFetchNextPageError
      || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      void fetchNextPage({ cancelRefetch: false })
    }, { rootMargin: '0px 0px 400px' })
    observer.observe(target)
    return () => observer.disconnect()
  }, [post, fetchNextPage, hasNextPage, isFetching, isFetchNextPageError])

  if (post) return <DirectPost scope={scope} post={post} />
  const entries = feed.data?.pages.flatMap((page) => page.entries) ?? []
  return (
    <main className="encore-preview encore-activity">
      <StagePageHero label="Activity" image={entries.find((entry) => entry.artwork_url)?.artwork_url} />
      <div className="encore-activity-content">
        <div className="encore-activity-controls">
          <div className="encore-filters" aria-label="Filter by people" role="group">
            {peopleFilters.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={relationship === value}
                onClick={() => setRelationship(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <Dropdown label="Post type" value={category} onChange={setCategory} options={[{ value: 'all', label: 'All posts' }, { value: 'concert', label: 'Concerts' }, { value: 'album', label: 'Albums' }]} />
        </div>
        {feed.isPending ? <p role="status">Loading Activity…</p> : null}
        {feed.error ? <p role="alert">{feed.error.message}</p> : null}
        {feed.isSuccess && !entries.length ? (
          <div className="encore-activity-empty">
            <h2>{relationship === 'friends' || relationship === 'following' ? 'No shared posts yet' : 'No activity yet'}</h2>
            <a href={relationship === 'friends' || relationship === 'following' ? '/?view=friends' : '/?view=diary'}>
              {relationship === 'friends' || relationship === 'following' ? 'Open Friends' : 'Open your diary'}
              <ArrowRight size={16} aria-hidden="true" />
            </a>
          </div>
        ) : null}
        <div className="encore-activity-stream">
          {entries.map((entry, index) => {
            const month = activityMonthLabel.format(new Date(entry.published_at))
            const previous = entries[index - 1]
            const startsMonth = !previous || month !== activityMonthLabel.format(new Date(previous.published_at))
            return (
              <div key={`${entry.audience}:${entry.id}`}>
                {startsMonth ? <p className="encore-activity-month">{month}</p> : null}
                <ActivityRow entry={entry} />
              </div>
            )
          })}
        </div>
        {feed.hasNextPage ? (
          <div ref={sentinel} className="encore-activity-pagination">
            <button className="button button-secondary" type="button"
              onClick={() => void fetchNextPage({ cancelRefetch: false })} disabled={isFetching}>
              {feed.isFetchingNextPage ? 'Loading older activity…' : isFetchNextPageError ? 'Retry older activity' : 'Load older activity'}
            </button>
          </div>
        ) : null}
      </div>
    </main>
  )
}

interface PopularShow {
  subject_id: string
  artist: string
  title: string
  local_date: string
  members: number
}

export function FriendsHighlights({ scope, personalConcerts }: { scope: string; personalConcerts?: Concert[] }) {
  const { disabled } = useCinematicMotion()
  const isHome = personalConcerts !== undefined
  const relationship = isHome ? 'recent' : 'friends'
  const results = useQuery({
    queryKey: [...encoreKey(scope), 'highlights', relationship],
    queryFn: () => previewRequest<ActivityPage>(scope, `/activity?relationship=${relationship}&limit=4&include_journal=${isHome}`),
  })
  const diary = useMemo(() => (personalConcerts ?? [])
    .filter((concert) => concert.status === 'Attended')
    .sort((left, right) => right.date.localeCompare(left.date))
    .slice(0, 2), [personalConcerts])

  return (
    <section className="encore-activity-highlights" data-motion-disabled={disabled}>
      <header>
        <h2>{isHome ? 'Recent activity' : 'Friends’ activity'}</h2>
        <a className="encore-forward-link" href={`/?view=activity&people=${relationship}`}>
          See all <ArrowRight size={16} aria-hidden="true" />
        </a>
      </header>
      {results.error ? (
        <p role="alert">{results.error.message}</p>
      ) : results.isPending ? (
        <p role="status">Loading Activity…</p>
      ) : results.data?.entries.length ? (
        <div className="encore-activity-stream">
          {results.data.entries.slice(0, 2).map((entry) => (
            <ActivityRow key={entry.id} entry={entry} />
          ))}
        </div>
      ) : diary.length ? (
        <>
          <h3>From your diary</h3>
          <div className="encore-poster-grid encore-diary-highlights">
            {diary.map((concert) => (
              <PosterLink key={concert.id} title={concert.artist} image={concert.image} href={`/?concert=${concert.id}`}
                subtitle={<ConcertCardMeta venue={concert.venue} date={concert.date} />} />
            ))}
          </div>
        </>
      ) : isHome ? (
        <p>No recent activity yet. <a href="/?view=diary">Open your diary</a></p>
      ) : (
        <p>No posts shared by friends yet.</p>
      )}
    </section>
  )
}

const heroRotationMs = 8000

export function Home({ scope, personalConcerts }: { scope: string; personalConcerts: Concert[] }) {
  const [days, setDays] = useState(30)
  const nearby = useNearbyShows(scope, days)
  const featured = useMemo(() => (nearby.data?.entries ?? []).filter(
    (show) => show.image && show.date && !['cancelled', 'canceled', 'postponed'].includes(show.status ?? ''),
  ).slice(0, 5), [nearby.data])
  const [slide, setSlide] = useState(0)
  const [paused, setPaused] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const { paused: motionPaused, reduced } = useCinematicMotion()
  const scene = useCinematicScene()
  const slideCount = featured.length
  const activeSlide = slideCount ? slide % slideCount : 0
  const lead = featured[activeSlide]
  const rotating = slideCount > 1 && scene.playing && !paused && !hovered && !focused

  useEffect(() => {
    if (!rotating) return
    const timer = window.setInterval(() => setSlide((current) => (current + 1) % slideCount), heroRotationMs)
    return () => window.clearInterval(timer)
  }, [rotating, slideCount])

  const plans = useQuery({
    queryKey: [...encoreKey(scope), 'home', 'plans'],
    queryFn: () => previewRequest<ActivityEntry[]>(scope, '/friends-going'),
  })
  const popular = useQuery({
    queryKey: [...encoreKey(scope), 'home', 'popular'],
    queryFn: () => previewRequest<PopularShow[]>(scope, '/popular'),
  })
  const profile = useQuery({
    queryKey: [...encoreKey(scope), 'preferences'],
    queryFn: () => previewRequest<{ onboarding_completed: boolean }>(scope, '/preferences'),
  })
  const cutoff = new Date()
  cutoff.setUTCDate(cutoff.getUTCDate() + days)
  const endDate = cutoff.toISOString().slice(0, 10)
  const upcomingPlans =
    plans.data?.filter((entry) => !entry.local_date || entry.local_date <= endDate) ?? []
  return (
    <main className="encore-preview encore-home">
      <StagePageHero label="Home" title={lead?.artist} image={lead?.image} headerProps={{
        ref: scene.ref,
        onMouseEnter: () => setHovered(true),
        onMouseLeave: () => setHovered(false),
        onFocus: (event) => setFocused(event.target.matches('a, button')),
        onBlur: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) },
      }} controls={slideCount > 1 ? (
        <div className="encore-hero-navigation" role="group" aria-label="Featured shows">
          {featured.map((show, index) => (
            <button key={show.id} type="button" className="encore-hero-dot"
              aria-label={`Show ${show.artist} (${index + 1} of ${slideCount})`}
              aria-current={index === activeSlide ? 'true' : undefined}
              onClick={() => setSlide(index)} />
          ))}
          {!reduced && !motionPaused ? (
            <button type="button" className="encore-hero-pause" data-paused={paused}
              aria-label={paused ? 'Play featured shows' : 'Pause featured shows'} onClick={() => setPaused(!paused)}>
              {paused ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}
            </button>
          ) : null}
        </div>
      ) : null}>
        {lead ? (
          <p>
            {venueName(lead.venue)} · {dateLabel(lead.date, lead.time, lead.zone)}
          </p>
        ) : null}
        <div className="encore-actions">
          <a className="encore-hero-cta" href={lead ? discoverArtistLink(lead.artist) : '/?view=discover'}>
            {lead ? 'See the show' : 'Discover shows'} <ArrowUpRight size={18} aria-hidden="true" />
          </a>
          {lead ? <a href="/?view=discover">Discover</a> : null}
          {profile.data && !profile.data.onboarding_completed ? (
            <a href="/?view=profile&setup=1">Set up your profile</a>
          ) : null}
        </div>
      </StagePageHero>
      <UpcomingConcerts scope={scope} days={days} onDaysChange={(nextDays) => { setDays(nextDays); setSlide(0) }} />
      {popular.error ? <p role="alert">{popular.error.message}</p> : null}
      {popular.data?.length ? (
        <section>
          <header>
            <h2>Popular this week</h2>
            <a href="/?view=activity&people=friends">Friends’ Activity</a>
          </header>
          <ul className="encore-list">
            {popular.data.map((show) => (
              <li key={show.subject_id}>
                <a href={`/?show=${show.subject_id}`}>{show.artist}</a> · {show.title} · {show.local_date} ·{' '}
                {show.members} friends
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {plans.error ? <p role="alert">{plans.error.message}</p> : null}
      {upcomingPlans.length ? (
        <section>
          <header>
            <h2>Friends are going</h2>
            <a href="/?view=friends">Shared shows</a>
          </header>
          <div className="encore-poster-grid">
            {upcomingPlans.slice(0, 4).map((entry) => (
              <PosterLink
                key={entry.id}
                title={entry.artist}
                image={entry.artwork_url}
                href={activityLink(entry.id)}
                subtitle={`${entry.display_name} · ${entry.local_date ? dateLabel(entry.local_date, null, null) : entry.title}`}
              />
            ))}
          </div>
        </section>
      ) : null}
      <FriendsHighlights scope={scope} personalConcerts={personalConcerts} />
      <UpcomingReleases scope={scope} />
    </main>
  )
}
