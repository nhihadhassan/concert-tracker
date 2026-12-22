import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ExternalLink, Image, LoaderCircle, Search, Sparkles, X } from 'lucide-react'
import { AnimatePresence, m } from 'motion/react'
import { fetchDiscoveryStatus, searchArtwork, searchConcertSuggestions } from '../lib/api'
import { Combobox } from './Combobox'
import { DatePicker } from './DatePicker'
import { Dropdown, type DropdownOption } from './Dropdown'
import { addGuests, parseGuests, serializeGuests } from '../lib/guests'
import { localDate } from '../lib/localDate'
import { useConcertRating } from '../hooks/useConcertRating'
import { ConcertRatingPreview, type ConcertRatingDraft } from './ConcertRatingPreview'
import { artworkSrcSet, resizeArtwork } from '../lib/artwork'
import { stageDate } from './stage/stageDate'
import { formatPriceRange, formatShowTime, statusLabel, suggestionVenueValue } from '../lib/suggestions'
import type {
  ArtworkOption,
  Concert,
  ConcertFormSubmission,
  ConcertStatus,
  ConcertSuggestion,
  ConcertSuggestionMode,
  DiscoveryStatus,
  MemberSummary,
  ReviewWrite,
} from '../types'

interface ConcertDialogProps {
  concert: Concert | null
  concerts: Concert[]
  currentUserId: string
  error: string
  members: MemberSummary[]
  open: boolean
  saving: boolean
  recovery?: { draft: ReviewWrite; onSave?: (review: ReviewWrite) => Promise<void>; onDiscard: () => Promise<void> }
  confirmAttendance?: boolean
  onSaveReview?: (review: ReviewWrite) => Promise<void>
  onClose: () => void
  onSave: (submission: ConcertFormSubmission) => Promise<void>
}

const numberOrNull = (value: FormDataEntryValue | null) => {
  const text = String(value ?? '').trim()
  return text ? Number(text) : null
}

const readComponentScores = (form: FormData, store: (score: number | null) => number | null) => ({
  enjoyment_score: store(numberOrNull(form.get('enjoyment'))),
  stage_score: store(numberOrNull(form.get('stage'))),
  setlist_score: store(numberOrNull(form.get('setlist'))),
  seat_score: store(numberOrNull(form.get('seatScore'))),
  performance_score: store(numberOrNull(form.get('performance'))),
})

const cleanArtistName = (value: string) => value
  .replace(/\b(19|20)\d{2}\b/g, ' ')
  .split(/\s+(?:ft\.?|feat\.?|x|&|,|\/)\s+/i)[0]
  .replace(/\s+/g, ' ')
  .trim()

const STATUS_OPTIONS: DropdownOption[] = [
  { value: 'Want to Go', label: 'Want to Go' },
  { value: 'Attended', label: 'Attended' },
  { value: 'Cancelled', label: 'Cancelled' },
]

const autoStatusForDate = (dateValue: string) =>
  dateValue < localDate() ? 'Attended' : 'Want to Go'

export function AddConcertDialog({
  concert,
  concerts,
  currentUserId,
  error,
  members,
  open,
  saving,
  recovery,
  confirmAttendance = false,
  onSaveReview,
  onClose,
  onSave,
}: ConcertDialogProps) {
  const rating = useConcertRating()
  const [ratingDraft, setRatingDraft] = useState<ConcertRatingDraft | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeDialog = () => {
    dialogRef.current?.close()
    onClose()
  }
  const formRef = useRef<HTMLFormElement>(null)
  const artworkRequest = useRef<AbortController | null>(null)
  const suggestionRequest = useRef<AbortController | null>(null)
  const statusTouched = useRef(false)
  const [imageUrl, setImageUrl] = useState(concert?.image ?? '')
  const [artworkQuery, setArtworkQuery] = useState('')
  const [artworkResults, setArtworkResults] = useState<ArtworkOption[]>([])
  const [artworkLoading, setArtworkLoading] = useState(false)
  const [artworkError, setArtworkError] = useState('')
  const [reviewValidationError, setReviewValidationError] = useState('')
  const [discovery, setDiscovery] = useState<DiscoveryStatus>({ upcoming: true, past: false })
  const [suggestQuery, setSuggestQuery] = useState('')
  const [suggestMode, setSuggestMode] = useState<ConcertSuggestionMode>('upcoming')
  const [suggestions, setSuggestions] = useState<ConcertSuggestion[]>([])
  const [suggestLoading, setSuggestLoading] = useState(false)
  const [suggestMessage, setSuggestMessage] = useState('')
  const [appliedSuggestion, setAppliedSuggestion] = useState<string | null>(null)
  const [guests, setGuests] = useState<string[]>(() => parseGuests(concert?.companions))
  const [guestDraft, setGuestDraft] = useState('')
  const personalReview = useMemo(
    () => concert?.reviews.find((review) => review.reviewer_user_id === currentUserId) ?? null,
    [concert, currentUserId],
  )
  const ratingConcert = Boolean(onSaveReview)
  const reviewOnly = Boolean(recovery) || ratingConcert
  const readOnlyDraft = Boolean(recovery && !recovery.onSave)
  const reviewDraft = recovery?.draft ?? personalReview
  const archiveSuggestions = useMemo(() => {
    const unique = (values: Array<string | null>) => [...new Set(values
      .map((value) => value?.trim())
      .filter((value): value is string => Boolean(value)))]
      .sort((left, right) => left.localeCompare(right))
    return {
      artists: unique(concerts.map((row) => row.artist)),
      venues: unique(concerts.map((row) => row.venue)),
      genres: unique(concerts.map((row) => row.genre)),
      types: unique(concerts.map((row) => row.type)),
    }
  }, [concerts])

  const loadArtwork = useCallback(async (query: string) => {
    const trimmedQuery = query.trim()
    if (!trimmedQuery) {
      setArtworkResults([])
      setArtworkError('Enter an artist, album, or tour name.')
      return
    }
    artworkRequest.current?.abort()
    const controller = new AbortController()
    artworkRequest.current = controller
    setArtworkLoading(true)
    setArtworkError('')
    try {
      const response = await searchArtwork(trimmedQuery, controller.signal)
      setArtworkResults(response.results)
      if (!response.results.length) setArtworkError('No artwork found. Try an album or tour name.')
    } catch (searchError) {
      if (searchError instanceof DOMException && searchError.name === 'AbortError') return
      setArtworkResults([])
      setArtworkError('Artwork search failed. You can retry or paste an image URL.')
    } finally {
      if (artworkRequest.current === controller) setArtworkLoading(false)
    }
  }, [])

  useEffect(() => {
    if (reviewOnly) return
    const controller = new AbortController()
    fetchDiscoveryStatus(controller.signal)
      .then((status) => setDiscovery(status))
      .catch(() => {})
    return () => controller.abort()
  }, [reviewOnly])

  useEffect(() => {
    if (!discovery.past) setSuggestMode('upcoming')
  }, [discovery.past])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    let focusFrame: number | null = null
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
    if (open && reviewOnly) {
      if (readOnlyDraft) return
      const frame = window.requestAnimationFrame(() => {
        const field = formRef.current?.elements.namedItem(ratingConcert ? 'enjoyment' : 'overrideReason')
        if (field instanceof HTMLInputElement) field.focus()
      })
      return () => window.cancelAnimationFrame(frame)
    }
    if (open) {
      statusTouched.current = confirmAttendance
      setImageUrl(concert?.image ?? '')
      const initialQuery = concert
        ? [cleanArtistName(concert.artist), concert.tour].filter(Boolean).join(' ')
        : ''
      setArtworkQuery(initialQuery)
      setArtworkResults([])
      setArtworkError('')
      setSuggestQuery('')
      setSuggestMode('upcoming')
      setSuggestions([])
      setSuggestMessage('')
      setSuggestLoading(false)
      setAppliedSuggestion(null)
      setGuests(parseGuests(concert?.companions))
      setGuestDraft('')
      if (initialQuery) void loadArtwork(initialQuery)
      if (!concert || confirmAttendance) {
        focusFrame = window.requestAnimationFrame(() => {
          if (confirmAttendance) {
            dialog.querySelector<HTMLElement>('#concert-editor-title')?.focus()
          } else {
            const artist = formRef.current?.elements.namedItem('artist')
            if (artist instanceof HTMLInputElement) artist.focus()
          }
        })
      }
    }
    return () => {
      if (focusFrame !== null) window.cancelAnimationFrame(focusFrame)
      artworkRequest.current?.abort()
      suggestionRequest.current?.abort()
    }
  }, [concert, confirmAttendance, loadArtwork, open, ratingConcert, readOnlyDraft, reviewOnly])

  const loadSuggestions = useCallback(async (artistName: string, mode: ConcertSuggestionMode) => {
    const trimmed = artistName.trim()
    if (!trimmed) return
    suggestionRequest.current?.abort()
    const controller = new AbortController()
    suggestionRequest.current = controller
    setSuggestLoading(true)
    setSuggestMessage('')
    setSuggestions([])
    try {
      const response = await searchConcertSuggestions(trimmed, mode, controller.signal)
      if (controller.signal.aborted) return
      if (!response.configured) {
        setSuggestMessage(mode === 'past'
          ? 'Past-show search needs a setlist.fm key.'
          : `Upcoming-show search needs a ticket provider key.${discovery.past ? ' Try "Already played" to find shows you have been to.' : ''}`)
      } else if (!response.results.length) {
        setSuggestMessage(mode === 'past'
          ? `No past shows found for ${trimmed}.`
          : `No upcoming shows found for ${trimmed} near Toronto.`)
      }
      setSuggestions(response.results)
    } catch (error) {
      if (controller.signal.aborted) return
      setSuggestMessage(error instanceof Error ? error.message : 'Show lookup failed.')
    } finally {
      if (!controller.signal.aborted) setSuggestLoading(false)
    }
  }, [discovery.past])

  // The form is uncontrolled, so prefill writes straight to the inputs and
  // leaves anything the suggestion does not know about untouched.
  const applySuggestion = useCallback((suggestion: ConcertSuggestion) => {
    const form = formRef.current
    if (!form) return
    const setField = (name: string, value: string | null) => {
      if (!value) return
      const field = form.elements.namedItem(name)
      if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) {
        field.value = value
        // Dropdown/DatePicker mirror a hidden native element and listen for this to stay in
        // sync with their own displayed React state, since this direct write bypasses React.
        field.dispatchEvent(new Event('input', { bubbles: true }))
      }
    }
    setField('artist', suggestion.artist)
    setField('tour', suggestion.tour)
    setField('date', suggestion.date)
    setField('venue', suggestionVenueValue(suggestion))
    setField('genre', suggestion.genre)
    setField('setlistUrl', suggestion.setlist_url)
    setField('spotify', suggestion.spotify_url)
    setField('price', suggestion.price_min !== null ? String(suggestion.price_min) : null)
    setField(
      'status',
      suggestion.event_status === 'cancelled'
        ? 'Cancelled'
        : suggestMode === 'past' ? 'Attended' : 'Want to Go',
    )
    // The date onChange handler auto-picks a status based on past/future
    // unless the user has touched Status directly; without marking it
    // touched here, a later date edit would silently revert a prefilled
    // Cancelled status back to "Want to Go".
    statusTouched.current = true
    if (suggestion.image) setImageUrl(suggestion.image)
    setAppliedSuggestion(`${suggestion.date}|${suggestion.venue}`)
    // setlist.fm carries no artwork, so fall back to the iTunes lookup.
    if (!artworkResults.length) void loadArtwork(cleanArtistName(suggestion.artist))
  }, [artworkResults.length, loadArtwork, suggestMode])

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (readOnlyDraft) return
    const form = new FormData(event.currentTarget)
    const overrideRating = numberOrNull(form.get('overrideRating'))
    const overrideReason = String(form.get('overrideReason') ?? '').trim()
    if (overrideRating !== null && !overrideReason) {
      setReviewValidationError('Add a reason for the manual final rating.')
      return
    }
    if (overrideRating === null && overrideReason) {
      setReviewValidationError('Enter a manual final rating or clear the override reason.')
      return
    }
    setReviewValidationError('')
    const reviewValues = {
      ...readComponentScores(form, rating.store),
      override_rating: rating.store(overrideRating),
      override_reason: overrideReason || null,
      notes: String(form.get('reviewNotes') ?? '').trim() || null,
    }
    if (ratingConcert && overrideRating === null && [
      reviewValues.enjoyment_score, reviewValues.stage_score, reviewValues.setlist_score,
      reviewValues.seat_score, reviewValues.performance_score,
    ].every((score) => score === null)) {
      setReviewValidationError('Enter at least one score to rate this concert.')
      return
    }
    const changedReview = (Object.keys(reviewValues) as (keyof typeof reviewValues)[])
      .some((field) => reviewValues[field] !== (personalReview?.[field] ?? null))
    const review: ReviewWrite = {
      id: reviewDraft?.id ?? crypto.randomUUID(),
      expected_row_version: recovery ? recovery.draft.expected_row_version : personalReview?.row_version ?? null,
      ...reviewValues,
    }
    if (recovery?.onSave) {
      await recovery.onSave(review)
      return
    }
    if (onSaveReview) {
      await onSaveReview(review)
      return
    }
    await onSave({
      fields: {
        artist: String(form.get('artist') ?? '').trim(),
        tour: String(form.get('tour') ?? '').trim() || null,
        date: String(form.get('date') ?? ''),
        venue: String(form.get('venue') ?? '').trim(),
        price: numberOrNull(form.get('price')),
        genre: String(form.get('genre') ?? '').trim() || null,
        projected: rating.store(numberOrNull(form.get('projected'))),
        seat: String(form.get('seat') ?? '').trim() || null,
        status: String(form.get('status') ?? 'Want to Go') as ConcertStatus,
        type: String(form.get('type') ?? '').trim() || 'Concert',
        setlist_url: String(form.get('setlistUrl') ?? '').trim() || null,
        spotify_url: String(form.get('spotify') ?? '').trim() || null,
        image: String(form.get('image') ?? '').trim() || null,
        notes: String(form.get('notes') ?? '').trim() || null,
        // Include a name still sitting in the input so it is not lost by
        // submitting without pressing Enter first.
        companions: serializeGuests(addGuests(guests, guestDraft)),
      },
      attendee_user_ids: members
        .filter((member) => (confirmAttendance && member.user_id === currentUserId) || form.get(`attendee-${member.user_id}`) === 'on')
        .map((member) => member.user_id),
      review: changedReview ? review : null,
    })
  }

  return (
    <dialog ref={dialogRef} className="concert-dialog stage-surface stage-concert-editor" aria-labelledby="concert-editor-title" onClose={onClose} onCancel={(event) => { event.preventDefault(); closeDialog() }}>
      <m.form
        key={concert?.id ?? 'new-concert'}
        ref={formRef}
        className="dialog-shell"
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        onSubmit={(event) => void handleSubmit(event)}
      >
        <div className="stage-editor-fields">
        <div className="dialog-head">
          <div>
            <h2 id="concert-editor-title" tabIndex={confirmAttendance ? -1 : undefined}>{recovery?.onSave ? `Fix review for ${concert?.artist}` : readOnlyDraft ? 'Queued review draft' : ratingConcert ? `Review ${concert?.artist}` : confirmAttendance ? `Confirm attendance for ${concert?.artist}` : concert ? 'Edit concert' : 'Add concert'}</h2>
          </div>
          <button className="icon-button" type="button" onClick={closeDialog} title="Close" aria-label="Close concert form">
            <X size={20} />
          </button>
        </div>

        {readOnlyDraft ? <p className="conflict-detail">This draft is saved on this device. To apply any of its details, edit the current concert review.</p> : null}
        {reviewOnly ? null : <>
        {concert ? null : <details className="form-disclosure show-finder">
          <summary><span><Sparkles size={15} aria-hidden="true" />Find a show and fill it in</span></summary>
          <div className="suggest-box">
              <div className="suggest-head">
                <span className="suggest-title">Search free show sources</span>
                {discovery.past ? <div className="suggest-modes" role="group" aria-label="Show search mode">
                  <button
                    type="button"
                    className={suggestMode === 'upcoming' ? 'active' : ''}
                    aria-pressed={suggestMode === 'upcoming'}
                    onClick={() => { setSuggestMode('upcoming'); setSuggestions([]); setSuggestMessage('') }}
                  >Upcoming</button>
                  <button
                    type="button"
                    className={suggestMode === 'past' ? 'active' : ''}
                    aria-pressed={suggestMode === 'past'}
                    onClick={() => { setSuggestMode('past'); setSuggestions([]); setSuggestMessage('') }}
                  >Past</button>
                </div> : null}
              </div>
              <div className="suggest-search-row">
                <label className="field field-wide">
                  <span className="sr-only">Artist to search</span>
                  <span className="input-with-icon">
                    <Search size={16} aria-hidden="true" />
                    <input
                      type="search"
                      value={suggestQuery}
                      autoComplete="off"
                      placeholder={suggestMode === 'past' ? 'Artist you saw' : 'Artist playing near Toronto'}
                      onChange={(event) => setSuggestQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter') return
                        event.preventDefault()
                        void loadSuggestions(suggestQuery, suggestMode)
                      }}
                    />
                  </span>
                </label>
                <button type="button" className="button button-secondary" disabled={suggestLoading || !suggestQuery.trim()} onClick={() => void loadSuggestions(suggestQuery, suggestMode)}>
                  {suggestLoading ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <Search size={16} aria-hidden="true" />}
                  {suggestLoading ? 'Searching…' : 'Search'}
                </button>
              </div>
              {suggestMessage ? <p className="suggest-note" role="status">{suggestMessage}</p> : null}
              {suggestions.length ? <ul className="suggest-results">{suggestions.map((suggestion) => {
                const key = `${suggestion.date}|${suggestion.venue}`
                const applied = appliedSuggestion === key
                const badge = statusLabel(suggestion.event_status)
                const extra = [
                  formatShowTime(suggestion.start_time),
                  formatPriceRange(suggestion.price_min, suggestion.price_max, suggestion.price_currency),
                ].filter(Boolean).join(' · ')
                return <li key={key}>
                  <button type="button" className={applied ? 'applied' : ''} aria-pressed={applied} onClick={() => applySuggestion(suggestion)}>
                    {suggestion.image
                      ? <img src={suggestion.image} alt="" loading="lazy" decoding="async" />
                      : <span className="suggest-art-fallback" aria-hidden="true" />}
                    <span className="suggest-meta">
                      <div className="suggest-title-row">
                        <strong>{suggestion.tour ?? suggestion.artist}</strong>
                        {badge ? <span className="suggest-status">{badge}</span> : null}
                      </div>
                      <span>{suggestion.venue}{suggestion.city ? `, ${suggestion.city}` : ''}</span>
                      {extra ? <span className="suggest-extra">{extra}</span> : null}
                    </span>
                    <span className="suggest-date">{suggestion.date}{applied ? <em><Check size={13} aria-hidden="true" />Filled in</em> : null}</span>
                  </button>
                  {suggestion.ticket_url ? <a
                    className="suggest-ticket"
                    href={suggestion.ticket_url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Tickets for ${suggestion.tour ?? suggestion.artist}`}
                  ><ExternalLink size={15} aria-hidden="true" /></a> : null}
                </li>
              })}</ul> : null}
          </div>
        </details>}

        <fieldset className="form-section quick-event" id="concert-form-event">
          <legend>Concert</legend>
          <div className="form-grid quick-event-grid">
            <label className="field field-wide"><span>Artist</span><Combobox name="artist" maxLength={200} suggestions={archiveSuggestions.artists} required defaultValue={concert?.artist} onBlur={(event) => {
              if (concert || artworkQuery.trim()) return
              const query = cleanArtistName(event.currentTarget.value)
              if (!query) return
              setArtworkQuery(query)
              void loadArtwork(query)
            }} /></label>
            <label className="field"><span>Date</span><DatePicker name="date" required defaultValue={concert?.date} onDateChange={(value) => {
              if (concert || statusTouched.current) return
              const field = formRef.current?.elements.namedItem('status')
              if (field instanceof HTMLSelectElement) {
                field.value = autoStatusForDate(value)
                field.dispatchEvent(new Event('input', { bubbles: true }))
              }
            }} /></label>
            <label className="field"><span>Status</span><Dropdown name="status" label="Status" defaultValue={confirmAttendance ? 'Attended' : concert?.status ?? 'Want to Go'} options={STATUS_OPTIONS} onChange={() => { statusTouched.current = true }} /></label>
            <label className="field field-wide"><span>Venue</span><Combobox name="venue" maxLength={300} suggestions={archiveSuggestions.venues} required defaultValue={concert?.venue} /></label>
          </div>
        </fieldset>

        <details className="form-disclosure" open={Boolean(concert)}>
          <summary><span>Event details</span></summary>
          <div className="form-grid disclosure-content">
            <label className="field field-wide"><span>Tour name</span><input name="tour" maxLength={300} defaultValue={concert?.tour ?? ''} /></label>
            <label className="field"><span>Price</span><input name="price" type="number" min="0" step="0.01" defaultValue={concert?.price ?? ''} /></label>
            <label className="field"><span>Projected rating (out of {rating.scale})</span><input name="projected" type="number" min="0" max={rating.scale} step={rating.step} defaultValue={rating.inputValue(concert?.projected)} /></label>
            <label className="field"><span>Genre</span><Combobox name="genre" maxLength={100} suggestions={archiveSuggestions.genres} defaultValue={concert?.genre ?? ''} /></label>
            <label className="field"><span>Type</span><Combobox name="type" maxLength={100} suggestions={archiveSuggestions.types} defaultValue={concert?.type ?? 'Concert'} /></label>
            <label className="field field-wide"><span>Seat</span><input name="seat" maxLength={300} defaultValue={concert?.seat ?? ''} /></label>
          </div>
        </details>

        <details className="form-disclosure" open={Boolean(concert)}>
          <summary><span>Attendance</span></summary>
          <fieldset className="disclosure-fieldset" id="concert-form-attendance">
          <legend className="sr-only">Attendance</legend>
          <div className="attendance-options">
            {members.map((member) => {
              const checked = member.user_id === currentUserId || concert?.attendees.some(
                (attendee) => attendee.user_id === member.user_id && attendee.attendance_status !== 'Did Not Attend',
              )
              return <label className="check-field" key={member.user_id}><input name={`attendee-${member.user_id}`} type="checkbox" defaultChecked={checked} disabled={confirmAttendance && member.user_id === currentUserId} /><span>{member.display_name} attended</span></label>
            })}
          </div>
          <div className="field field-wide guest-field">
            <span className="guest-label" id="guest-label">Guests</span>
            {guests.length ? <ul className="guest-chips">{guests.map((guest) => (
              <li key={guest}>
                <span>{guest}</span>
                <button type="button" aria-label={`Remove ${guest}`} onClick={() => setGuests((current) => current.filter((name) => name !== guest))}>
                  <X size={13} aria-hidden="true" />
                </button>
              </li>
            ))}</ul> : null}
            <input
              type="text"
              aria-labelledby="guest-label"
              placeholder="Add a name, then press Enter"
              value={guestDraft}
              onChange={(event) => {
                // Typing a comma commits the name, matching how the list reads.
                if (event.target.value.includes(',')) {
                  setGuests((current) => addGuests(current, event.target.value))
                  setGuestDraft('')
                  return
                }
                setGuestDraft(event.target.value)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  setGuests((current) => addGuests(current, guestDraft))
                  setGuestDraft('')
                  return
                }
                if (event.key === 'Backspace' && !guestDraft && guests.length) {
                  setGuests((current) => current.slice(0, -1))
                }
              }}
              onBlur={() => {
                if (!guestDraft.trim()) return
                setGuests((current) => addGuests(current, guestDraft))
                setGuestDraft('')
              }}
            />
          </div>
          </fieldset>
        </details>

        </>}

        <details className="form-disclosure" open={ratingConcert || Boolean(reviewDraft)}>
          <summary><span>Your review{rating.scale !== 100 ? ` · out of ${rating.scale}` : ''}</span></summary>
          <fieldset className="disclosure-fieldset" id="concert-form-review" onChange={(event) => {
            const target = event.target
            if (!rating.showGuide || !(target instanceof HTMLInputElement) || target.type !== 'number' || !target.form) return
            const form = new FormData(target.form)
            setRatingDraft({
              manual: rating.store(numberOrNull(form.get('overrideRating'))),
              components: readComponentScores(form, rating.store),
              invalid: Array.from(event.currentTarget.querySelectorAll('input[type="number"]')).some((field) =>
                field instanceof HTMLInputElement && !field.validity.valid),
            })
          }}>
          <legend className="sr-only">Your review (out of {rating.scale})</legend>
          <div className="score-grid">
            <label className="field"><span>Enjoyment (60%)</span><input readOnly={readOnlyDraft} name="enjoyment" type="number" min="0" max={rating.scale} step={rating.step} defaultValue={rating.inputValue(reviewDraft?.enjoyment_score)} /></label>
            <label className="field"><span>Stage (10%)</span><input readOnly={readOnlyDraft} name="stage" type="number" min="0" max={rating.scale} step={rating.step} defaultValue={rating.inputValue(reviewDraft?.stage_score)} /></label>
            <label className="field"><span>Setlist (10%)</span><input readOnly={readOnlyDraft} name="setlist" type="number" min="0" max={rating.scale} step={rating.step} defaultValue={rating.inputValue(reviewDraft?.setlist_score)} /></label>
            <label className="field"><span>Seat (10%)</span><input readOnly={readOnlyDraft} name="seatScore" type="number" min="0" max={rating.scale} step={rating.step} defaultValue={rating.inputValue(reviewDraft?.seat_score)} /></label>
            <label className="field"><span>Performance (10%)</span><input readOnly={readOnlyDraft} name="performance" type="number" min="0" max={rating.scale} step={rating.step} defaultValue={rating.inputValue(reviewDraft?.performance_score)} /></label>
          </div>
          {rating.showGuide && <ConcertRatingPreview
            draft={ratingDraft}
            initialScore={recovery ? recovery.draft.override_rating : concert?.personal_rating ?? null}
          />}
          <div className="score-grid">
            <label className="field"><span>Manual final rating (out of {rating.scale})</span><input readOnly={readOnlyDraft} name="overrideRating" type="number" min="0" max={rating.scale} step={rating.step} defaultValue={rating.inputValue(reviewDraft?.override_rating)} onChange={() => setReviewValidationError('')} /></label>
            <label className="field"><span>Override reason</span><input readOnly={readOnlyDraft} name="overrideReason" maxLength={500} defaultValue={reviewDraft?.override_reason ?? ''} onChange={() => setReviewValidationError('')} /></label>
          </div>
          {reviewValidationError ? <p className="form-error" role="alert">{reviewValidationError}</p> : null}
          <label className="field"><span>Review notes</span><textarea readOnly={readOnlyDraft} name="reviewNotes" maxLength={4000} rows={3} defaultValue={reviewDraft?.notes ?? ''} /></label>
          </fieldset>
        </details>

        {reviewOnly ? null : <details className="form-disclosure" open={Boolean(concert?.image || concert?.setlist_url || concert?.spotify_url || concert?.notes)}>
          <summary><span>Artwork and notes</span></summary>
          <fieldset className="disclosure-fieldset" id="concert-form-details">
          <legend className="sr-only">Artwork and notes</legend>
          <div className="form-grid">
            <div className="artwork-picker field-wide">
              <div className="artwork-picker-head">
                <div><strong>Choose artwork</strong></div>
                {imageUrl ? <button className="text-action" type="button" onClick={() => setImageUrl('')}>Remove artwork</button> : null}
              </div>
              <div className="artwork-search-row">
                <label className="field"><span>Search artwork</span><span className="input-with-icon"><Search size={16} /><input type="search" value={artworkQuery} placeholder="Artist, album, or tour" onChange={(event) => setArtworkQuery(event.target.value)} onKeyDown={(event) => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  void loadArtwork(artworkQuery)
                }} /></span></label>
                <button className="button button-secondary" type="button" disabled={artworkLoading} onClick={() => void loadArtwork(artworkQuery)}>{artworkLoading ? <LoaderCircle className="artwork-spinner" size={16} /> : <Search size={16} />}{artworkLoading ? 'Searching...' : 'Search'}</button>
              </div>
              {artworkError ? <p className="artwork-search-status" role="status">{artworkError}</p> : null}
              {artworkResults.length ? <div className="artwork-results" aria-label="Artwork options">{artworkResults.map((option) => <button key={option.url} type="button" className={imageUrl === option.url ? 'selected' : ''} aria-label={`Use ${option.title} artwork`} aria-pressed={imageUrl === option.url} title={`${option.title} by ${option.artist}`} onClick={() => setImageUrl(option.url)}><img src={option.url} alt="" loading="lazy" />{imageUrl === option.url ? <span><Check size={16} />Selected</span> : null}</button>)}</div> : null}
            </div>
            <label className="field field-wide"><span>Artwork URL</span><input name="image" maxLength={4000} value={imageUrl} onChange={(event) => setImageUrl(event.target.value)} /></label>
            <div className="image-preview field-wide">
              <AnimatePresence mode="wait" initial={false}>{imageUrl ? <m.img key={imageUrl} src={imageUrl} alt={concert ? `${concert.artist} artwork preview` : 'Selected concert artwork preview'} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} /> : <m.span key="empty-preview" initial={{ opacity: 0 }} animate={{ opacity: 1 }}><Image size={18} />No artwork selected</m.span>}</AnimatePresence>
            </div>
            <label className="field field-wide"><span>Concert setlist URL</span><input name="setlistUrl" maxLength={2000} type="url" defaultValue={concert?.setlist_url ?? ''} /></label>
            <label className="field field-wide"><span>Spotify link</span><input name="spotify" maxLength={2000} type="url" placeholder="Playlist or artist page" defaultValue={concert?.spotify_url ?? ''} /></label>
            <label className="field field-wide"><span>Event notes</span><textarea name="notes" maxLength={4000} rows={3} defaultValue={concert?.notes ?? ''} /></label>
          </div>
          </fieldset>
        </details>}

        {error ? <p className="form-error" role="alert">{error}</p> : null}
        <div className="dialog-actions">
          <button className="button button-secondary" type="button" onClick={closeDialog}>{readOnlyDraft ? 'Close' : 'Cancel'}</button>
          {readOnlyDraft
            ? <button className="button button-secondary" type="button" disabled={saving} onClick={() => void recovery?.onDiscard()}>Discard queued draft</button>
            : <button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Saving...' : recovery ? 'Retry review' : ratingConcert ? 'Save review' : confirmAttendance ? 'Save attendance' : concert ? 'Save changes' : 'Save concert'}</button>}
        </div>
        </div>
        <aside className="stage-editor-poster" aria-label="Concert preview">
          {imageUrl ? <img src={resizeArtwork(imageUrl, 640)} srcSet={artworkSrcSet(imageUrl, [320, 480, 640])} sizes="330px" alt="" decoding="async" /> : null}
          <div>
            <h3>{concert?.artist ?? (recovery ? 'Concert unavailable' : 'New concert')}</h3>
            {concert ? <><p>{concert.venue}</p><p>{stageDate(concert.date)}</p></> : null}
            {concert?.personal_rating != null ? <><strong>{rating.format(concert.personal_rating)}<small>{rating.suffix}</small></strong><span>Your rating</span></> : null}
          </div>
        </aside>
      </m.form>
    </dialog>
  )
}
