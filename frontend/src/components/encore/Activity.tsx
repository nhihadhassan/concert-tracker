import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { localDate } from '../../lib/localDate'
import { ArrowRight, ChevronRight, Disc3, Music2, SlidersHorizontal, Ticket } from 'lucide-react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCinematicMotion } from '../../hooks/useCinematicMotion'
import type { Concert } from '../../types'
import { formatConcertRating100 } from '../../lib/concertRating'
import { encoreKey, jsonWrite, previewRequest } from './api'
import { UpcomingConcerts, UpcomingReleases } from './Discover'
import { dateLabel } from './discovery'
import { ConcertCardMeta } from './ConcertCardMeta'
import { venueName } from './concertMetadata'
import { PostReactions } from './PostReactions'
import { HomeAlbumCard } from './ShowAlbum'
import { OfferCard } from './OfferCard'
import { PosterLink, StageArtwork, StagePageHero } from './StageArtwork'
import { StageHero } from '../stage/StageHero'
import { stageDate } from '../stage/stageDate'
import { Tilt } from '../stage/Tilt'
import { MotionToggle } from '../cinematic/CinematicMotion'
import { useConcertRating } from '../../hooks/useConcertRating'
import { selectFeaturedConcert } from '../../lib/cinematic'
import { artworkSrcSet, resizeArtwork } from '../../lib/artwork'
import { lightUp } from '../../lib/lightUp'
import '../ConcertRatingBadge.css'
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
  like_count?: number
  comment_count?: number
  liked?: boolean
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
const entryLink = (entry: ActivityEntry) => entry.audience === 'private' && entry.journal_id
  ? `/?concert=${encodeURIComponent(entry.journal_id)}`
  : activityLink(entry.id)
const titleOf = (entry: ActivityEntry) => (entry.category === 'album' ? entry.title : entry.artist)
const actionOf = (entry: ActivityEntry) =>
  entry.audience === 'private' ? 'Private review'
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
const feedTimeZone = 'America/Toronto'
const publishedDate = new Intl.DateTimeFormat('en-CA', {
  month: 'short', day: 'numeric', timeZone: feedTimeZone,
})
const feedDate = new Intl.DateTimeFormat('en-CA', {
  month: 'long', day: 'numeric', year: 'numeric', timeZone: feedTimeZone,
})
const civilDate = new Intl.DateTimeFormat('sv-SE', { timeZone: feedTimeZone })
const relativeTime = new Intl.RelativeTimeFormat('en-CA', { style: 'short' })
const formatPublished = (value: string) => publishedDate.format(new Date(value))

function publishedLabel(value: string, now: Date) {
  const date = new Date(value)
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000)
  if (minutes >= 0 && minutes < 60) return relativeTime.format(-minutes, 'minute')
  if (minutes >= 60 && minutes < 1_440) return relativeTime.format(-Math.floor(minutes / 60), 'hour')
  return formatPublished(value)
}

function ActivityRow({ entry }: { entry: ActivityEntry }) {
  const { disabled } = useCinematicMotion()
  const href = entryLink(entry)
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

function FeedEntry({ entry, now, scope }: { entry: ActivityEntry; now: Date; scope: string }) {
  const title = titleOf(entry)
  const href = entryLink(entry)
  const name = entry.is_mine ? 'You' : entry.display_name
  const initials = name.trim().split(/\s+/u).slice(0, 2).map((part) => Array.from(part)[0]).join('')
  const avatar = <span className="encore-feed-avatar" aria-hidden="true">{initials.toLocaleUpperCase()}</span>
  const timestamp = <time dateTime={entry.published_at} title={feedDate.format(new Date(entry.published_at))}>
    {publishedLabel(entry.published_at, now)}
  </time>
  const reactions = entry.audience === 'private' ? null
    : <PostReactions post={entry} scope={scope} title={title} />
  if (entry.kind === 'going') return (
    <>
    <article className="encore-feed-going">
      {avatar}
      <Ticket size={16} aria-hidden="true" />
      <p><strong>{name}</strong> {entry.is_mine ? 'are' : 'is'} going to <a href={href}>{title}</a>
        <span className="encore-feed-meta">{detailOf(entry)}</span>
      </p>
      {timestamp}
    </article>
    {reactions}
    </>
  )

  const [score, scale] = scoreOf(entry)?.split('/') ?? []
  return (
    <article className="encore-feed-review">
      <a href={href} className="encore-feed-art" tabIndex={-1} aria-hidden="true">
        <StageArtwork image={entry.artwork_url} kind={entry.category} />
      </a>
      <div className="encore-feed-copy">
        <div className="encore-feed-byline">
          {avatar}
          <span><strong>{name}</strong> {entry.audience === 'private' ? 'reviewed privately' :
            entry.category === 'album' ? 'shared an album review' : 'shared a concert review'}</span>
          {timestamp}
        </div>
        <div className="encore-feed-title">
          <h3><a href={href}>{title}</a></h3>
          {score != null ? <>
            <span className="encore-feed-score" aria-hidden="true">{score}<small>/{scale}</small></span>
            <span className="sr-only">{`Rating ${score} out of ${scale}`}</span>
          </> : null}
        </div>
        {entry.category === 'concert' ? <ConcertCardMeta venue={entry.title} date={entry.local_date} /> :
          <p className="encore-feed-meta">{[detailOf(entry), 'Album'].filter(Boolean).join(' · ')}</p>}
        {entry.review_text ? <>
          <p className="encore-feed-excerpt">{entry.review_text}</p>
          <a className="encore-feed-read" href={href} aria-label={`Read review of ${title}`}>
            Read review <ArrowRight size={14} aria-hidden="true" />
          </a>
        </> : null}
        {reactions}
      </div>
    </article>
  )
}

function useFriendsGoing(scope: string, enabled = true) {
  return useQuery({
    queryKey: [...encoreKey(scope), 'home', 'plans'],
    queryFn: ({ signal }) => previewRequest<ActivityEntry[]>(scope, '/friends-going', { signal }),
    enabled,
  })
}

function FriendsGoingRail({ entries }: { entries: ActivityEntry[] }) {
  if (!entries.length) return null
  return (
    <aside className="encore-feed-plans" aria-labelledby="encore-feed-plans-heading">
      <h2 id="encore-feed-plans-heading">Friends going</h2>
      <ul>
        {entries.map((entry) => (
          <li key={entry.id}>
            <a href={entryLink(entry)}>
              <StageArtwork image={entry.artwork_url} />
              <span className="encore-feed-plan-copy">
                <strong>{titleOf(entry)}</strong>
                <ConcertCardMeta venue={entry.title} date={entry.local_date} />
              </span>
              <ArrowRight size={15} aria-hidden="true" />
            </a>
          </li>
        ))}
      </ul>
    </aside>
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
          <PostReactions post={entry} scope={scope} title={titleOf(entry)} startOpen />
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
const postTypes = [
  { value: 'all', label: 'All posts' },
  { value: 'concert', label: 'Concerts' },
  { value: 'album', label: 'Albums' },
]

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
  const plans = useFriendsGoing(scope, !post)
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
  const now = new Date()
  const today = civilDate.format(now)
  const midnight = Date.parse(`${today}T00:00:00Z`)
  const yesterday = new Date(midnight - 86_400_000).toISOString().slice(0, 10)
  const upcoming = plans.isSuccess ? plans.data.slice(0, 3) : []
  return (
    <main className="encore-preview encore-activity">
      <header className="encore-feed-header">
        <h1 data-view-heading tabIndex={-1}>Activity</h1>
      </header>
      <div className="encore-feed-layout">
        <div className="encore-feed-people" aria-label="Filter by people" role="group">
          {peopleFilters.map(([value, label]) => (
            <button key={value} type="button" aria-pressed={relationship === value}
              onClick={() => setRelationship(value)}>{label}</button>
          ))}
        </div>
        <div className="encore-feed-filter">
          <SlidersHorizontal size={17} aria-hidden="true" />
          <Dropdown label="Post type" value={category} onChange={setCategory} options={postTypes} />
        </div>
        <section className="encore-feed-stream" aria-label="Activity feed">
          {feed.isPending ? <p role="status">Loading Activity…</p> : null}
          {feed.error ? <p role="alert">{feed.error.message}</p> : null}
          {feed.isSuccess && !entries.length ? (
            <div className="encore-feed-empty">
              <h2>{relationship === 'friends' || relationship === 'following' ? 'No shared posts yet' : 'No activity yet'}</h2>
              <a href={relationship === 'friends' || relationship === 'following' ? '/?view=friends' : '/'}>
                {relationship === 'friends' || relationship === 'following' ? 'Open Friends' : 'Open your concerts'}
                <ArrowRight size={16} aria-hidden="true" />
              </a>
            </div>
          ) : null}
          {entries.map((entry, index) => {
            const date = new Date(entry.published_at)
            const day = civilDate.format(date)
            const previous = entries[index - 1]
            const startsDay = !previous || day !== civilDate.format(new Date(previous.published_at))
            return (
              <Fragment key={`${entry.audience}:${entry.id}`}>
                {startsDay ? <h2 className="encore-feed-day">
                  {day === today ? 'Today' : day === yesterday ? 'Yesterday' : feedDate.format(date)}
                </h2> : null}
                <FeedEntry entry={entry} now={now} scope={scope} />
              </Fragment>
            )
          })}
          {feed.hasNextPage ? (
            <div ref={sentinel} className="encore-activity-pagination">
              <button className="button button-secondary" type="button"
                onClick={() => void fetchNextPage({ cancelRefetch: false })} disabled={isFetching}>
                {feed.isFetchingNextPage ? 'Loading older activity…' : isFetchNextPageError ? 'Retry older activity' : 'Load older activity'}
              </button>
            </div>
          ) : null}
        </section>
        <FriendsGoingRail entries={upcoming} />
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

/** An archive poster, as on Concerts, with who posted it underneath. */
function ActivityPoster({ href, image, kind = 'concert', title, score, byline, venue, date }: {
  href: string
  image?: string | null
  kind?: 'concert' | 'album'
  title: string
  score?: number | null
  byline?: ReactNode
  venue: string
  date: string | null
}) {
  const rating = useConcertRating()
  const [failed, setFailed] = useState(false)
  const art = failed ? null : image
  const Fallback = kind === 'album' ? Disc3 : Music2
  const tier = kind === 'concert' && score != null ? rating.tier(score) : undefined
  const unit = kind === 'album' ? '/10' : rating.scale === 100 ? '' : rating.suffix
  return (
    <article className="stage-poster">
      {art ? <img className="stage-poster-glow" alt="" src={resizeArtwork(art, 300)} loading="lazy" /> : null}
      <Tilt className="stage-poster-tilt">
        <a className="stage-poster-open" href={href}>
          <span className="stage-poster-image">
            {art ? (
              <img src={resizeArtwork(art, 640)} srcSet={artworkSrcSet(art, [300, 640, 960])}
                sizes="(max-width: 760px) 45vw, 22vw" alt="" loading="lazy" decoding="async"
                draggable={false} onError={() => setFailed(true)} />
            ) : <span className="stage-art-fallback"><Fallback size={64} aria-hidden="true" /></span>}
            <span className="stage-poster-shade" />
            {score != null ? (
              <span ref={lightUp} className="stage-poster-rating tier-score" data-tier={tier?.id} title={tier?.label}>
                <span className="sr-only">{tier ? `${tier.label}, rating ` : 'Rating '}</span>
                {kind === 'album' ? score : rating.format(score)}
                {unit ? <small className="stage-rating-unit">{unit}</small> : null}
              </span>
            ) : null}
            <strong className="stage-poster-title">{title}</strong>
          </span>
          <span className="stage-poster-meta">
            {byline ? <span className="encore-poster-byline">{byline}</span> : null}
            <span>{kind === 'album' ? venue : venueName(venue)}</span>
            {date ? <span>{stageDate(date)}</span> : null}
          </span>
        </a>
      </Tilt>
    </article>
  )
}

const deedOf = (entry: ActivityEntry) => entry.kind === 'going'
  ? entry.is_mine ? 'are going' : 'is going' : 'reviewed'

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
    .slice(0, 4), [personalConcerts])
  // Private Diary entries arrive without a score, so read it from the library.
  const scoreFor = (entry: ActivityEntry) => entry.score
    ?? (entry.is_mine && entry.category === 'concert'
      ? personalConcerts?.find((concert) => concert.id === entry.journal_id)?.personal_rating : null)
  const posters = (children: ReactNode) => (
    <div className="stage-page encore-stage-posters" data-motion={disabled ? 'off' : 'on'}>
      <div className="stage-posters">{children}</div>
    </div>
  )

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
      ) : isHome && results.data?.entries.length ? posters(results.data.entries.map((entry) => (
        <ActivityPoster key={entry.id} href={entryLink(entry)} image={entry.artwork_url} kind={entry.category}
          title={titleOf(entry)} score={scoreFor(entry)}
          byline={<><b>{entry.is_mine ? 'You' : entry.display_name}</b> {deedOf(entry)}</>}
          venue={entry.category === 'album' ? entry.artist : entry.title} date={entry.local_date} />
      ))) : results.data?.entries.length ? (
        <div className="encore-activity-stream">
          {results.data.entries.slice(0, 2).map((entry) => (
            <ActivityRow key={entry.id} entry={entry} />
          ))}
        </div>
      ) : diary.length ? (
        <>
          <h3>From your diary</h3>
          {posters(diary.map((concert) => (
            <ActivityPoster key={concert.id} href={`/?concert=${concert.id}`} image={concert.image}
              title={concert.artist} score={concert.personal_rating} venue={concert.venue} date={concert.date} />
          )))}
        </>
      ) : isHome ? (
        <div className="encore-empty">
          <p>No recent activity yet.</p>
          <div className="encore-pills"><a href="/">Open your concerts</a></div>
        </div>
      ) : (
        <p>No posts shared by friends yet.</p>
      )}
    </section>
  )
}

const countdown = (date: string, today: string) => {
  const days = Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000)
  return days === 0 ? 'Tonight' : days === 1 ? 'Tomorrow' : `In ${days} days`
}

export function Home({ scope, personalConcerts, onAddConcert, onOpenConcert }: {
  scope: string
  personalConcerts: Concert[]
  onAddConcert: () => void
  onOpenConcert: (concert: Concert) => void
}) {
  const { disabled } = useCinematicMotion()
  const [days, setDays] = useState(30)
  const plans = useFriendsGoing(scope)
  const popular = useQuery({
    queryKey: [...encoreKey(scope), 'home', 'popular'],
    queryFn: () => previewRequest<PopularShow[]>(scope, '/popular'),
  })
  const profile = useQuery({
    queryKey: [...encoreKey(scope), 'preferences'],
    queryFn: () => previewRequest<{ onboarding_completed: boolean }>(scope, '/preferences'),
  })
  const today = localDate(new Date())
  const featured = selectFeaturedConcert(personalConcerts, today)
  const cutoff = new Date()
  cutoff.setDate(cutoff.getDate() + days)
  const endDate = localDate(cutoff)
  const upcomingPlans =
    plans.data?.filter((entry) => !entry.local_date || entry.local_date <= endDate) ?? []
  return (
    <main>
      <div className="stage-page encore-home-stage" data-motion={disabled ? 'off' : 'on'}>
        <StageHero concert={featured} onOpen={onOpenConcert} onAdd={onAddConcert}
          lead={featured?.status === 'Want to Go' ? countdown(featured.date, today) : undefined}>
          <MotionToggle />
        </StageHero>
      </div>
      <div className="encore-preview encore-home">
        <div className="encore-actions encore-home-actions">
          <a href="/?view=discover">Discover shows</a>
          {profile.data && !profile.data.onboarding_completed ? (
            <a href="/?view=profile&setup=1">Set up your profile</a>
          ) : null}
        </div>
        <HomeAlbumCard />
        <OfferCard scope={scope} />
        <UpcomingConcerts scope={scope} days={days} onDaysChange={setDays} />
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
      </div>
    </main>
  )
}
