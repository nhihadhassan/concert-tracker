import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import type { Album, Concert } from '../../types'
import { FriendsHighlights } from './Activity'
import { ArtistPreferenceSettings } from './ArtistPreferences'
import { ProfileJournal } from './ProfileJournal'
import { ProfilePhotoSettings } from './ProfilePhotos'
import { loadProfilePhotos, profilePhotosKey, useProfilePhotoUrl } from './useProfilePhotos'
import { PosterLink, StagePageHero } from './StageArtwork'
import { apiRequest } from '../../lib/api'
import { encoreKey, jsonWrite, previewRequest, useFavorites } from './api'
import { Dropdown } from '../Dropdown'
import './ProfileJournal.css'

interface Preferences {
  handle: string | null
  profile_name: string | null
  metro: 'Toronto' | null
  radius_km: number
  favorite_artists: string[]
  favorite_venues: string[]
  favorite_genres: string[]
  show_profile: boolean
  onboarding_completed: boolean
}

interface ProfileSummary {
  handle: string
  display_name: string
  metro: string | null
  favorite_artists: string[]
  following: boolean
}

function ProfileLookup({ scope, initialHandle }: { scope: string; initialHandle?: string }) {
  const client = useQueryClient()
  const [handle, setHandle] = useState(initialHandle ?? '')
  const [search, setSearch] = useState(initialHandle ?? '')
  const profile = useQuery({
    queryKey: [...encoreKey(scope), 'profile', search],
    queryFn: () => previewRequest<ProfileSummary>(scope, `/profiles/${encodeURIComponent(search)}`),
    enabled: Boolean(search),
    retry: false,
  })
  const follow = useMutation({
    mutationFn: (enabled: boolean) =>
      previewRequest(scope, `/profiles/${encodeURIComponent(search)}/follow?enabled=${enabled}`, {
        method: 'PUT',
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: encoreKey(scope) }),
  })
  return (
    <section aria-labelledby="encore-handle-lookup">
      <h2 id="encore-handle-lookup">Find people</h2>
      <form
        className="encore-actions"
        onSubmit={(event) => {
          event.preventDefault()
          setSearch(handle.trim().toLowerCase().replace(/^@/, ''))
        }}
      >
        <label>
          Exact handle
          <input
            value={handle}
            required
            maxLength={25}
            onChange={(event) => setHandle(event.target.value)}
          />
        </label>
        <button type="submit" className="button button-secondary">
          Find handle
        </button>
        <a href="/?view=friends">Friend requests and blocks</a>
      </form>
      {profile.isFetching ? <p role="status">Looking up handle…</p> : null}
      {profile.error || follow.error ? (
        <p role="alert">{(profile.error || follow.error)?.message}</p>
      ) : null}
      {profile.data ? (
        <div className="encore-entry">
          <h3>{profile.data.display_name}</h3>
          <p>
            @{profile.data.handle}
            {profile.data.metro ? ` · ${profile.data.metro}` : ''}
          </p>
          {profile.data.favorite_artists.length ? (
            <p>Favorite artists · {profile.data.favorite_artists.join(', ')}</p>
          ) : null}
          <button
            type="button"
            className="button button-secondary"
            disabled={follow.isPending}
            onClick={() => follow.mutate(!profile.data.following)}
          >
            {profile.data.following ? 'Unfollow' : 'Follow'}
          </button>
        </div>
      ) : null}
    </section>
  )
}

const names = (value: string) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

function PreferencesForm({
  scope,
  initial,
  setup,
}: {
  scope: string
  initial: Preferences
  setup: boolean
}) {
  const client = useQueryClient()
  const [handle, setHandle] = useState(initial.handle ?? '')
  const [profileName, setProfileName] = useState(initial.profile_name ?? '')
  const [metro, setMetro] = useState(initial.metro ?? '')
  const [radius, setRadius] = useState(initial.radius_km)
  const [showProfile, setShowProfile] = useState(initial.show_profile)
  const [artists, setArtists] = useState(initial.favorite_artists.join(', '))
  const [venues, setVenues] = useState(initial.favorite_venues.join(', '))
  const [genres, setGenres] = useState(initial.favorite_genres.join(', '))
  const save = useMutation({
    mutationFn: async (skip: boolean) => {
      if (!skip && !initial.handle && handle) {
        await apiRequest('/v1/friends/profile', jsonWrite('PUT', { handle }), undefined, scope)
      }
      const body = skip
        ? {
            metro: initial.metro,
            radius_km: initial.radius_km,
            profile_name: initial.profile_name,
            favorite_artists: initial.favorite_artists,
            favorite_venues: initial.favorite_venues,
            favorite_genres: initial.favorite_genres,
            show_profile: initial.show_profile,
          }
        : {
            metro: metro || null,
            radius_km: radius,
            profile_name: profileName || null,
            show_profile: showProfile,
            favorite_artists: names(artists),
            favorite_venues: names(venues),
            favorite_genres: names(genres),
          }
      await previewRequest(scope, '/preferences', jsonWrite('PUT', { ...body, onboarding_completed: true }))
    },
    onSuccess: () => client.invalidateQueries({ queryKey: encoreKey(scope) }),
  })
  return (
    <section aria-labelledby="encore-your-profile">
      <h2 id="encore-your-profile">{setup ? 'Set up your profile' : 'Your profile'}</h2>
      <form
        className="encore-form-grid"
        onSubmit={(event) => {
          event.preventDefault()
          save.mutate(false)
        }}
      >
        {initial.handle ? (
          <p>Your handle is @{initial.handle}.</p>
        ) : (
          <label>
            Handle
            <input
              pattern="[a-z0-9_]{3,24}"
              maxLength={24}
              autoCapitalize="none"
              value={handle}
              onChange={(event) => setHandle(event.target.value.toLowerCase())}
            />
          </label>
        )}
        <label>
          Display name
          <input
            value={profileName}
            maxLength={60}
            onChange={(event) => setProfileName(event.target.value)}
          />
        </label>
        <Dropdown label="Metro" value={metro} onChange={(value) => setMetro(value as '' | 'Toronto')} options={[{ value: '', label: 'Choose later' }, { value: 'Toronto', label: 'Toronto' }]} />
        <label>
          Travel radius (km)
          <input
            type="number"
            min={5}
            max={100}
            required
            value={radius}
            onChange={(event) => setRadius(event.target.valueAsNumber)}
          />
        </label>
        <label>
          Favorite artists, separated by commas
          <input value={artists} onChange={(event) => setArtists(event.target.value)} />
        </label>
        <label>
          Favorite venues, separated by commas
          <input value={venues} onChange={(event) => setVenues(event.target.value)} />
        </label>
        <label>
          Favorite genres, separated by commas
          <input value={genres} onChange={(event) => setGenres(event.target.value)} />
        </label>
        <label className="encore-checkbox">
          <input
            type="checkbox"
            checked={showProfile}
            onChange={(event) => setShowProfile(event.target.checked)}
          />{' '}
          Show my metro and favorite artists to account members who find my handle
        </label>
        <p>
          Activity only includes what you choose to share. Select Friends or Followers when you publish a
          review or plan.
        </p>
        <div className="encore-actions">
          <button type="submit" className="button button-primary" disabled={save.isPending}>
            Save profile
          </button>
          {setup && !initial.onboarding_completed ? (
            <button
              className="button button-secondary"
              type="button"
              disabled={save.isPending}
              onClick={() => save.mutate(true)}
            >
              Skip setup
            </button>
          ) : null}
        </div>
      </form>
      {save.isSuccess ? <p role="status">Profile saved.</p> : null}
      {save.error ? <p role="alert">{save.error.message}</p> : null}
      {setup ? (
        <div className="encore-actions">
          <a href="/?view=diary&import=1#import-history">Import concert history</a>
          <a href="/?view=diary">Log a past show</a>
          <a href="/?view=discover">Explore upcoming shows</a>
        </div>
      ) : null}
    </section>
  )
}

function Supporter({ scope }: { scope: string }) {
  const interest = useMutation({
    mutationFn: (body: unknown) => previewRequest(scope, '/supporter-interest', jsonWrite('PUT', body)),
  })
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    interest.mutate({ feature: data.get('feature'), billing_period: data.get('billing_period') })
  }
  return (
    <details>
      <summary>Supporter plan feedback</summary>
      <p>
        Encore is exploring a supporter plan at CAD $5 monthly or $40 annually. This form records interest.
      </p>
      <form className="encore-actions" onSubmit={submit}>
        <label>
          What would you use?
          <Dropdown name="feature" label="Feature" defaultValue="advanced_stats" options={[{ value: 'advanced_stats', label: 'Advanced stats' }, { value: 'recaps', label: 'Richer recaps' }, { value: 'media', label: 'More media storage' }]} />
        </label>
        <label>
          Billing preference
          <Dropdown name="billing_period" label="Billing preference" defaultValue="monthly" options={[{ value: 'monthly', label: 'Monthly' }, { value: 'annual', label: 'Annual' }]} />
        </label>
        <button className="button button-secondary" disabled={interest.isPending}>
          Record interest
        </button>
      </form>
      {interest.isSuccess ? <p role="status">Interest recorded.</p> : null}
      {interest.error ? <p role="alert">{interest.error.message}</p> : null}
    </details>
  )
}

interface ModerationReport {
  subject_kind: string
  subject_id: string
  reasons: string[]
  reported_at: string
}

function AccountTools({ scope, admin = false }: { scope: string; admin?: boolean }) {
  const client = useQueryClient()
  const [closureConfirmation, setClosureConfirmation] = useState('')
  const closure = useQuery({
    queryKey: [...encoreKey(scope), 'account-closure'],
    queryFn: () => previewRequest<{ requested_at: string | null }>(scope, '/account-closure'),
  })
  const closureRequest = useMutation({
    mutationFn: () => previewRequest<{ requested_at: string }>(scope, '/account-closure', jsonWrite('POST', { confirmation: 'Close my account' })),
    onSuccess: () => {
      setClosureConfirmation('')
      void client.invalidateQueries({ queryKey: [...encoreKey(scope), 'account-closure'] })
    },
  })
  const closureCancel = useMutation({
    mutationFn: () => previewRequest<{ requested_at: null }>(scope, '/account-closure', { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: [...encoreKey(scope), 'account-closure'] }),
  })
  const access = useQuery({
    queryKey: [...encoreKey(scope), 'moderation-access'],
    queryFn: () => previewRequest<{ allowed: boolean }>(scope, '/moderation/access'),
  })
  const [open, setOpen] = useState(admin)
  const queue = useQuery({
    queryKey: [...encoreKey(scope), 'moderation'],
    queryFn: () => previewRequest<ModerationReport[]>(scope, '/moderation'),
    enabled: Boolean(access.data?.allowed && open),
  })
  const pilot = useQuery({
    queryKey: [...encoreKey(scope), 'pilot-summary'],
    queryFn: () => previewRequest<Record<string, number>>(scope, '/pilot-summary'),
    enabled: Boolean(access.data?.allowed && open),
  })
  const closures = useQuery({
    queryKey: [...encoreKey(scope), 'moderation', 'closures'],
    queryFn: () => previewRequest<{ member_id: string; requested_at: string }[]>(
      scope, '/moderation/account-closures',
    ),
    enabled: Boolean(access.data?.allowed),
  })
  const decision = useMutation({
    mutationFn: ({ report, remove }: { report: ModerationReport; remove: boolean }) =>
      previewRequest(
        scope,
        `/moderation/${report.subject_kind}/${report.subject_id}?decision=${remove ? 'remove' : 'dismiss'}`,
        { method: 'PUT' },
      ),
    onSuccess: () => client.invalidateQueries({ queryKey: encoreKey(scope) }),
  })
  const download = useMutation({
    mutationFn: () => previewRequest<unknown>(scope, '/account-export'),
    onSuccess: (content) => {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' }),
      )
      const link = document.createElement('a')
      link.href = url
      link.download = 'encore-account-export.json'
      link.click()
      URL.revokeObjectURL(url)
    },
  })
  return (
    <section aria-labelledby="encore-account-tools">
      <header>
        <h2 id="encore-account-tools">Account tools</h2>
        <button
          className="button button-secondary"
          type="button"
          disabled={download.isPending}
          onClick={() => download.mutate()}
        >
          Download preview account data
        </button>
      </header>
      {download.error ? <p role="alert">{download.error.message}</p> : null}
      <section aria-labelledby="encore-account-closure">
        <h3 id="encore-account-closure">Close your account</h3>
        <p>Export your data first. Staff review closure requests. You can use your account and journal while the request is open.</p>
        {closure.data?.requested_at ? (
          <>
            <p role="status">Closure request sent on {new Date(closure.data.requested_at).toLocaleDateString()}. Your account remains available while staff review it. If you haven't heard back within a week, email <a href="mailto:privacy@nhihadhassan.ca">privacy@nhihadhassan.ca</a>.</p>
            <button className="button button-secondary" type="button" disabled={closureCancel.isPending} onClick={() => closureCancel.mutate()}>Cancel closure request</button>
          </>
        ) : (
          <form className="encore-actions" onSubmit={(event) => { event.preventDefault(); closureRequest.mutate() }}>
            <label>Type <strong>Close my account</strong> to request review
              <input value={closureConfirmation} onChange={(event) => setClosureConfirmation(event.target.value)} autoComplete="off" />
            </label>
            <button className="button button-secondary" type="submit" disabled={closureConfirmation !== 'Close my account' || closureRequest.isPending}>Request account closure</button>
          </form>
        )}
        {closure.error || closureRequest.error || closureCancel.error ? <p role="alert">{(closure.error || closureRequest.error || closureCancel.error)?.message}</p> : null}
      </section>
      {admin && access.data && !access.data.allowed ? <p role="status">This account does not have admin access.</p> : null}
      {access.data?.allowed ? (
        <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
          <summary>Pilot and moderation{closures.data?.length ? ` · ${closures.data.length} closure ${closures.data.length === 1 ? 'request' : 'requests'}` : ''}</summary>
          {pilot.data ? (
            <div className="encore-actions">
              <span>{pilot.data.invites_used} invites redeemed</span>
              <span>{pilot.data.going_rsvps} Going RSVPs</span>
              <span>{pilot.data.pairs_planning_across_weeks} pairs planned shows in different weeks</span>
            </div>
          ) : null}
          <h3>Account closure requests</h3>
          {closures.error ? <p role="alert">{closures.error.message}</p> : null}
          {closures.data?.length === 0 ? <p>No pending requests.</p> : null}
          {closures.data?.length ? (
            <ul className="encore-list">
              {closures.data.map((item) => (
                <li key={item.member_id}>
                  <span>{item.member_id}</span>
                  <time dateTime={item.requested_at}>{item.requested_at.slice(0, 10)}</time>
                </li>
              ))}
            </ul>
          ) : null}
          <h3>Moderation queue</h3>
          {queue.isPending ? <p role="status">Loading reports…</p> : null}
          {queue.error || decision.error ? (
            <p role="alert">{(queue.error || decision.error)?.message}</p>
          ) : null}
          {queue.data?.length === 0 ? <p>No open reports.</p> : null}
          <ul className="encore-list">
            {queue.data?.map((report) => (
              <li key={report.subject_id}>
                <strong>{report.subject_kind.replaceAll('_', ' ')}</strong>
                <time dateTime={report.reported_at}>{report.reported_at.slice(0, 10)}</time>
                <span>{report.reasons.join(' · ')}</span>
                <button
                  className="button button-secondary"
                  type="button"
                  disabled={decision.isPending}
                  onClick={() => decision.mutate({ report, remove: false })}
                >
                  Dismiss report
                </button>
                <button
                  className="button button-secondary"
                  type="button"
                  disabled={decision.isPending}
                  onClick={() => decision.mutate({ report, remove: true })}
                >
                  Remove reported content
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  )
}

const profileLinks = [
  { href: '/?view=diary', label: 'Diary' },
  { href: '/?view=albums', label: 'Album reviews' },
  { href: '/?view=wrapped', label: 'Wrapped' },
  { href: '/?view=friends', label: 'Friends' },
  { href: '/?view=stats', label: 'Stats' },
  { href: '/?view=groups', label: 'Groups' },
  { href: '/?view=media', label: 'Photo recaps' },
  { href: '/?view=discover&saved=1', label: 'Saved shows' },
  { href: '/?view=settings', label: 'Settings' },
]

export function Profile({
  scope,
  handle,
  setup = false,
  admin = false,
  memberId,
  memberName,
  concerts,
  libraryConcerts,
  albums,
}: {
  scope: string
  handle?: string
  setup?: boolean
  admin?: boolean
  memberId: string
  memberName: string
  concerts: Concert[]
  libraryConcerts: Concert[]
  albums: Album[]
}) {
  const preferences = useQuery({
    queryKey: [...encoreKey(scope), 'preferences'],
    queryFn: () => previewRequest<Preferences>(scope, '/preferences'),
    enabled: !handle,
  })
  const favorites = useFavorites(scope, !handle)
  const photos = useQuery({
    queryKey: profilePhotosKey(scope),
    queryFn: () => loadProfilePhotos(scope),
    enabled: !handle,
  })
  const avatar = useProfilePhotoUrl(scope, handle ? null : photos.data?.avatar)
  const banner = useProfilePhotoUrl(scope, handle ? null : photos.data?.banner)
  const [preferencesOpen, setPreferencesOpen] = useState(() => location.hash === '#profile-settings')
  const [accountOpen, setAccountOpen] = useState(admin)
  if (handle)
    return (
      <main className="encore-preview encore-profile">
        <StagePageHero label="Profile" title={`@${handle}`}>
          <a href="/?view=profile">Your profile</a>
        </StagePageHero>
        <ProfileLookup key={handle} scope={scope} initialHandle={handle} />
      </main>
    )
  const attended = concerts.filter((concert) => concert.status === 'Attended')
    .sort((left, right) => right.date.localeCompare(left.date))
  const catalog = new Map(libraryConcerts.map((concert) => [concert.id, concert]))
  const favoriteShows = favorites.data?.concert ?? []
  const favoriteArt = favoriteShows.map((show) => catalog.get(show.id)?.image).find(Boolean)
  const recentArt = attended.find((concert) => concert.image)?.image
  const favoriteAlbum = albums.find((album) => album.image_url && favorites.data?.album.some((row) => row.id === album.id))
  const heroArt = banner || favoriteArt || recentArt || favoriteAlbum?.image_url || albums.find((album) => album.image_url)?.image_url
  const profile = preferences.data
  const name = profile?.profile_name || memberName
  const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => Array.from(part)[0]).join('')
  const year = String(new Date().getFullYear())

  return (
    <main className="encore-preview encore-profile encore-profile-journal" id="profile-overview">
      <StagePageHero label="Profile" title={name} image={heroArt}
        portrait={<span className="profile-portrait" aria-hidden="true">{avatar ? <img src={avatar} alt="" /> : initials}</span>}
        controls={<dl className="profile-totals">
          <div><dt>Shows attended</dt><dd>{attended.length}</dd></div>
          <div><dt>In {year}</dt><dd>{attended.filter(({ date }) => date.startsWith(year)).length}</dd></div>
          <div><dt>Rated shows</dt><dd>{attended.filter((concert) => concert.personal_rating != null).length}</dd></div>
        </dl>}>
        {profile?.handle || profile?.metro ? (
          <p>{[profile.handle ? `@${profile.handle}` : null, profile.metro].filter(Boolean).join(' · ')}</p>
        ) : null}
        {!setup ? (
          <a className="profile-edit-link" href="#profile-settings" onClick={() => setPreferencesOpen(true)}>
            Edit profile
          </a>
        ) : null}
      </StagePageHero>
      {preferences.isPending ? <p role="status">Loading your profile…</p> : null}
      {preferences.error ? <p role="alert">{preferences.error.message}</p> : null}
      {setup && profile ? <PreferencesForm scope={scope} initial={profile} setup /> : null}
      <ProfileJournal attended={attended} favorites={favoriteShows} catalog={catalog} memberId={memberId}
        loadingFavorites={favorites.isPending} favoritesError={favorites.error?.message} />
      <nav className="encore-profile-menu" aria-label="Profile shortcuts">
        {profileLinks.map(({ href, label }) => (
          <a key={href} href={href}>
            {label}
            <ChevronRight size={19} aria-hidden="true" />
          </a>
        ))}
      </nav>
      <FriendsHighlights scope={scope} />
      {favorites.data && (favorites.data.album.length > 0 || favorites.data.track.length > 0) ? (
        <section>
          <header>
            <h2>Favorite albums and tracks</h2>
          </header>
          <div className="encore-poster-grid">
            {favorites.data.album.map((row) => (
              <PosterLink
                key={row.id}
                kind="album"
                title={row.title ?? 'Album'}
                subtitle={row.artist}
                href={`/?album=${row.id}`}
                image={albums.find((album) => album.id === row.id)?.image_url}
              />
            ))}
          </div>
          {favorites.data.track.length ? (
            <ul className="encore-list">
              {favorites.data.track.map((row) => (
                <li key={row.id}>
                  <a href={`/?album=${row.album_id}`}>{row.title}</a> · Track
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      <details
        id="profile-settings"
        className="encore-profile-disclosure"
        open={preferencesOpen}
        onToggle={(event) => setPreferencesOpen(event.currentTarget.open)}
      >
        <summary>
          Profile preferences <ArrowUpRight size={16} aria-hidden="true" />
        </summary>
        {!setup && profile ? <PreferencesForm scope={scope} initial={profile} setup={false} /> : null}
        {preferencesOpen && photos.data ? <ProfilePhotoSettings scope={scope} photos={photos.data} /> : null}
        {preferencesOpen && photos.error ? <p role="alert">{photos.error.message}</p> : null}
        {preferencesOpen ? <ArtistPreferenceSettings scope={scope} /> : null}
        <ProfileLookup scope={scope} />
      </details>
      <details className="encore-profile-disclosure" open={accountOpen} onToggle={(event) => setAccountOpen(event.currentTarget.open)}>
        <summary>
          Account and data <ArrowUpRight size={16} aria-hidden="true" />
        </summary>
        <Supporter scope={scope} />
        <AccountTools scope={scope} admin={admin} />
      </details>
    </main>
  )
}
