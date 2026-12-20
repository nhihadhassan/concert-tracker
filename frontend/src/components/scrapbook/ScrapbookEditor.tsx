import { useState, type FormEvent } from 'react'
import { DatePicker } from '../DatePicker'
import { profileFields, readPhoto, saveScrapbook, type buildScrapbook, type EventDetails, type ScrapbookDetails } from './scrapbookData'

type ScrapbookStory = ReturnType<typeof buildScrapbook>

export function ScrapbookEditor({ storageKey, details, story, memberName, onSave }: {
  storageKey: string
  details: ScrapbookDetails
  story: ScrapbookStory
  memberName: string
  onSave: (details: ScrapbookDetails) => void
}) {
  const [draft, setDraft] = useState(details)
  const [pendingPhotos, setPendingPhotos] = useState(0)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')

  const setEvent = (id: string, changes: EventDetails) => setDraft((current) => ({
    ...current,
    events: { ...current.events, [id]: { ...current.events[id], ...changes } },
  }))

  async function upload(key: string, file?: File) {
    if (!file) return
    setPendingPhotos((count) => count + 1)
    setMessage('')
    try {
      const photo = await readPhoto(file)
      setDraft((current) => ({ ...current, photos: { ...current.photos, [key]: photo } }))
    } catch {
      setMessage('Could not read that photo. Try a JPG, PNG, or WebP file.')
    } finally {
      setPendingPhotos((count) => count - 1)
    }
  }

  const photoField = (key: string, label: string) => (
    <div className="scrap-photo-field" key={key}>
      <label>{label}
        <input type="file" accept="image/*" onChange={(event) => {
          void upload(key, event.currentTarget.files?.[0])
          event.currentTarget.value = ''
        }} />
      </label>
      {draft.photos[key] && <>
        <img src={draft.photos[key]} alt="" />
        <button type="button" onClick={() => setDraft((current) => {
          const photos = { ...current.photos }
          delete photos[key]
          return { ...current, photos }
        })}>Remove {label.toLowerCase()}</button>
      </>}
    </div>
  )

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setMessage('')
    try {
      await saveScrapbook(storageKey, draft)
      onSave(draft)
    } catch {
      setMessage('Could not save your edits in this browser.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="scrap-editor" onSubmit={(event) => void submit(event)}>
      <h2>Personalize your scrapbook</h2>
      <p>Edits and photos are saved in this browser for this year.</p>
      <fieldset disabled={saving}>
        <legend>Concert passport</legend>
        <div className="scrap-form-grid">
          {profileFields.map(([key, label]) => <label key={key}>{label}
            <input type="text" maxLength={90} value={draft.profile[key] ?? ''} placeholder={key === 'name' ? memberName : undefined}
              onChange={(event) => {
                const value = event.currentTarget.value
                setDraft((current) => ({ ...current, profile: { ...current.profile, [key]: value } }))
              }} />
          </label>)}
        </div>
        {photoField('portrait', 'Portrait')}
      </fieldset>
      <fieldset disabled={saving}>
        <legend>Cover photos</legend>
        <div className="scrap-form-grid">
          {Array.from({ length: 4 }, (_, index) => photoField(`cover-${index}`, `Cover photo ${index + 1}`))}
        </div>
      </fieldset>
      {story.events.length > 0 && <fieldset disabled={saving}>
        <legend>Dates, cities, lineups and surprise songs</legend>
        {story.events.map(({ concert, city, festival, endDate }) => {
          const extra = draft.events[concert.id]
          return (
            <details key={concert.id}>
              <summary>{concert.artist} <span>{concert.date}</span></summary>
              <div className="scrap-form-grid">
                <label>City
                  <input type="text" maxLength={90} value={extra?.city ?? ''} placeholder={city || 'Add city'}
                    onChange={(event) => setEvent(concert.id, { city: event.currentTarget.value })} />
                </label>
                <div>
                  <span>End date</span>
                  <DatePicker name={`end-date-${concert.id}`} label="End date" min={concert.date} defaultValue={extra?.endDate ?? endDate} clearable onDateChange={(value) => setEvent(concert.id, { endDate: value })} />
                </div>
                <label className="scrap-checkbox">
                  <input type="checkbox" checked={extra?.festival ?? festival}
                    onChange={(event) => setEvent(concert.id, { festival: event.currentTarget.checked })} />
                  Festival
                </label>
                <label>Performers seen
                  <textarea rows={3} value={extra?.lineup ?? ''} placeholder={(extra?.festival ?? festival) ? 'One festival performer per line' : 'One additional performer per line'}
                    onChange={(event) => setEvent(concert.id, { lineup: event.currentTarget.value })} />
                  {(extra?.festival ?? festival) && <small>For a multi-day festival, use Artist | YYYY-MM-DD to place a performer on the right date.</small>}
                </label>
                <label>Surprise songs
                  <textarea rows={3} value={extra?.songs ?? ''} placeholder="One per line, Song title | Artist"
                    onChange={(event) => setEvent(concert.id, { songs: event.currentTarget.value })} />
                </label>
              </div>
            </details>
          )
        })}
      </fieldset>}
      {story.venues.length > 0 && <fieldset disabled={saving}>
        <legend>Venue photos</legend>
        <div className="scrap-form-grid">
          {story.venues.map((venue) => photoField(`venue-${venue.key}`, venue.city ? `${venue.name}, ${venue.city}` : venue.name))}
        </div>
      </fieldset>}
      {message && <p role="status">{message}</p>}
      <button type="submit" disabled={saving || pendingPhotos > 0}>{saving ? 'Saving…' : pendingPhotos ? 'Preparing photos…' : 'Save scrapbook details'}</button>
    </form>
  )
}
