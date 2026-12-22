import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { encoreKey } from './api'
import { names, savePreferences, type Preferences } from './preferences'
import './setup.css'

const GENRES = ['Pop', 'Hip-hop', 'R&B', 'Rock', 'Indie', 'Electronic', 'Country', 'Jazz', 'Metal', 'Latin']
const STEPS = 3

/** A list built from chips. Typed text counts even if it was never turned into a chip. */
function Picks({ label, picked, onPicked, draft, onDraft, suggestions = [] }: {
  label: string
  picked: string[]
  onPicked: (value: string[]) => void
  draft: string
  onDraft: (value: string) => void
  suggestions?: string[]
}) {
  const has = (name: string) => picked.some((item) => item.toLowerCase() === name.toLowerCase())
  const add = () => {
    onPicked([...picked, ...names(draft).filter((name) => !has(name))])
    onDraft('')
  }
  return (
    <div className="setup-picks">
      <div className="setup-add">
        <label>
          {label}
          <input
            value={draft}
            onChange={(event) => onDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              add()
            }}
          />
        </label>
        <button type="button" onClick={add}>Add</button>
      </div>
      <div className="setup-chips">
        {[...picked, ...suggestions.filter((name) => !has(name))].map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={has(name)}
            onClick={() => onPicked(has(name) ? picked.filter((item) => item.toLowerCase() !== name.toLowerCase()) : [...picked, name])}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  )
}

const withDraft = (picked: string[], draft: string) =>
  [...picked, ...names(draft).filter((name) => !picked.some((item) => item.toLowerCase() === name.toLowerCase()))]

export function ProfileSetup({ scope, initial, memberName, seenArtists }: {
  scope: string
  initial: Preferences
  memberName: string
  seenArtists: string[]
}) {
  const client = useQueryClient()
  const [step, setStep] = useState(0)
  const [handle, setHandle] = useState(initial.handle ?? '')
  const [profileName, setProfileName] = useState(initial.profile_name ?? '')
  const [metro, setMetro] = useState<'' | 'Toronto'>(initial.metro ?? '')
  const [radius, setRadius] = useState(initial.radius_km)
  const [venues, setVenues] = useState(initial.favorite_venues)
  const [artists, setArtists] = useState(initial.favorite_artists)
  const [genres, setGenres] = useState(initial.favorite_genres)
  const [showProfile, setShowProfile] = useState(initial.show_profile)
  const [venueDraft, setVenueDraft] = useState('')
  const [artistDraft, setArtistDraft] = useState('')
  const [genreDraft, setGenreDraft] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const moved = useRef(false)

  useEffect(() => {
    if (moved.current) heading.current?.focus()
  }, [step])
  const go = (next: number) => {
    moved.current = true
    setStep(next)
  }

  const save = useMutation({
    mutationFn: (skip: boolean) => savePreferences(scope, initial, skip ? null : {
      handle,
      profile_name: profileName || null,
      metro: metro || null,
      radius_km: radius,
      show_profile: showProfile,
      favorite_venues: withDraft(venues, venueDraft),
      favorite_artists: withDraft(artists, artistDraft),
      favorite_genres: withDraft(genres, genreDraft),
    }),
    onSuccess: () => client.invalidateQueries({ queryKey: encoreKey(scope) }),
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (step < STEPS - 1) go(step + 1)
    else save.mutate(false)
  }

  const title = save.isSuccess ? 'You’re set.' : ['Where do you see shows?', 'Who do you see live?', 'Last bit.'][step]
  const artistCount = withDraft(artists, artistDraft).length

  return (
    <section className="setup" aria-label="Set up your profile">
      {save.isSuccess ? null : (
        <div className="setup-progress" aria-hidden="true">
          {Array.from({ length: STEPS }, (_, index) => <i key={index} data-done={index <= step} />)}
        </div>
      )}
      <div className="setup-pass" aria-hidden="true">
        <span className="setup-pass-title">All access</span>
        <strong>{profileName || memberName}</strong>
        <span>{[handle ? `@${handle}` : '@yourhandle', metro || 'Your city'].join(' · ')}</span>
        <span>{artistCount ? `${artistCount} ${artistCount === 1 ? 'artist' : 'artists'}` : 'No artists yet'}</span>
      </div>
      {save.isSuccess ? null : <p className="setup-count">{step + 1} of {STEPS}</p>}
      <h1 ref={heading} data-view-heading tabIndex={-1}>{title}</h1>

      {save.isSuccess ? (
        <>
          <p role="status">Profile saved.</p>
          <div className="setup-next">
            <a className="setup-primary" href="/?view=home">Go to Home</a>
            <a href="/?view=diary&import=1#import-history">Import concert history</a>
            <a href="/?view=diary">Log a past show</a>
            <a href="/?view=discover">Explore upcoming shows</a>
          </div>
        </>
      ) : (
        <form onSubmit={submit}>
          {step === 0 ? (
            <>
              <div className="setup-chips" role="group" aria-label="City">
                {(['Toronto', ''] as const).map((city) => (
                  <button key={city || 'later'} type="button" aria-pressed={metro === city} onClick={() => setMetro(city)}>
                    {city || 'Choose later'}
                  </button>
                ))}
              </div>
              <label>
                Travel radius: {radius} km
                <input type="range" min={5} max={100} step={5} value={radius}
                  onChange={(event) => setRadius(event.target.valueAsNumber)} />
              </label>
              <Picks label="Favorite venues" picked={venues} onPicked={setVenues} draft={venueDraft} onDraft={setVenueDraft} />
            </>
          ) : null}
          {step === 1 ? (
            <Picks label="Favorite artists" picked={artists} onPicked={setArtists} draft={artistDraft}
              onDraft={setArtistDraft} suggestions={seenArtists} />
          ) : null}
          {step === 2 ? (
            <>
              <Picks label="Favorite genres" picked={genres} onPicked={setGenres} draft={genreDraft}
                onDraft={setGenreDraft} suggestions={GENRES} />
              <label>
                Display name
                <input value={profileName} maxLength={60} onChange={(event) => setProfileName(event.target.value)} />
              </label>
              {initial.handle ? null : (
                <label>
                  Handle
                  <input pattern="[a-z0-9_]{3,24}" maxLength={24} autoCapitalize="none" value={handle}
                    onChange={(event) => setHandle(event.target.value.toLowerCase())} />
                </label>
              )}
              <label className="setup-check">
                <input type="checkbox" checked={showProfile} onChange={(event) => setShowProfile(event.target.checked)} />
                Show my metro and favorite artists to account members who find my handle
              </label>
              <p className="setup-note">
                Activity only includes what you choose to share. Select Friends or Followers when you publish a review or plan.
              </p>
            </>
          ) : null}
          {save.error ? <p role="alert">{save.error.message}</p> : null}
          <div className="setup-actions">
            {step > 0 ? <button type="button" onClick={() => go(step - 1)}>Back</button> : null}
            <button type="submit" className="setup-primary" disabled={save.isPending}>
              {step < STEPS - 1 ? 'Next' : 'Save profile'}
            </button>
          </div>
          {initial.onboarding_completed ? null : (
            <button type="button" className="setup-skip" disabled={save.isPending} onClick={() => save.mutate(true)}>
              Skip setup
            </button>
          )}
        </form>
      )}
    </section>
  )
}
