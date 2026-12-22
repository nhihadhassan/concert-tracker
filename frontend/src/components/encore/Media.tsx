import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { encoreFetch } from '../../lib/api'
import { Dropdown } from '../Dropdown'
import type { Concert } from '../../types'
import { StagePageHero } from './StageArtwork'
import { formatMediaSize, preparePhotoUpload } from './mediaUpload'
import { stageDate } from '../stage/stageDate'
import { RecapPhoto } from './RecapPhoto'
import { RecapUploader } from './RecapUploader'
import { ClipPlayer } from './ClipPlayer'
import { ClipUploader } from './ClipUploader'
import './media.css'

type MediaItem = {
  id: string
  kind: 'recap_photo' | 'seat_view' | 'clip'
  audience: 'private' | 'friends'
  caption: string
  created_at: string
  status: string
  size_bytes: number
  mime_type: string
  concert_id: string | null
  venue: string | null
  section: string | null
  row: string | null
  configuration: string | null
  obstruction: string | null
  is_mine: boolean
}

type Capabilities = {
  recaps: boolean
  seat_views: boolean
  clips: boolean
  photo_upload_bytes: number
  recap_photos: number
  recap_clips: number
  clip_seconds: number
  clip_upload_bytes: number
  concert_bytes: number
  account_bytes: number
}
const base = '/v1/encore/media'

async function ensureOk(response: Response, fallback: string) {
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { detail?: unknown } | null
    throw new Error(typeof body?.detail === 'string' ? body.detail : fallback)
  }
}

async function request<T>(path: string, options?: RequestInit, scope?: string): Promise<T> {
  const response = await encoreFetch(`${base}${path}`, options, scope)
  await ensureOk(response, 'Could not load Encore media.')
  return response.json() as Promise<T>
}

const post = (body?: object): RequestInit =>
  ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) })

function PhotoUploadFields() {
  return (
    <>
      <label>
        Photo
        <input name="upload" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" required />
      </label>
      <label>
        Photo quality
        <Dropdown name="quality" label="Photo quality" defaultValue="compact" options={[{ value: 'compact', label: 'Compact · up to 1,600 px' }, { value: 'high', label: 'High quality · up to 2,400 px' }]} />
      </label>
    </>
  )
}

function MediaPreview({
  item,
  scope,
  onRemove,
  onReport,
  onAudienceChange,
  removeLabel = 'Remove',
  reportLabel = 'Report',
  canRemove = false,
  canReport = !item.is_mine,
}: {
  item: MediaItem
  scope: string
  onRemove: () => void
  onReport: () => void
  onAudienceChange?: (audience: 'private' | 'friends') => void
  removeLabel?: string
  reportLabel?: string
  canRemove?: boolean
  canReport?: boolean
}) {
  const card = useRef<HTMLElement>(null)
  const [load, setLoad] = useState(false)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const { id, kind, status } = item
  useEffect(() => {
    if (kind === 'clip' || status === 'rejected' || load || !card.current) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setLoad(true)
    })
    observer.observe(card.current)
    return () => observer.disconnect()
  }, [kind, status, load])
  useEffect(() => {
    if (status === 'rejected' || !load) return
    const controller = new AbortController()
    let objectUrl = ''
    void encoreFetch(`${base}/${id}/content`, { signal: controller.signal }, scope)
      .then(async (response) => {
        await ensureOk(response, 'This media is no longer available.')
        const blob = await response.blob()
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : 'Media could not be loaded.')
        }
      })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [id, status, scope, load])
  if (kind === 'recap_photo' && status !== 'rejected') return (
    <article className="recap-photo" ref={card}>
      <RecapPhoto id={id} url={url} caption={item.caption} isMine={item.is_mine} audience={item.audience}
        onAudienceChange={onAudienceChange} onRemove={onRemove} onReport={onReport}>
        {url ? <img src={url} alt={item.caption || 'Concert recap photo'} /> : null}
        {error ? <p role="alert">{error}</p> : null}
      </RecapPhoto>
    </article>
  )
  if (kind === 'clip' && status !== 'rejected') {
    const links = (signal?: AbortSignal) => request<{ url: string; download_url: string }>(`/clips/${id}/playback`, { signal }, scope)
    return (
      <article className="recap-photo">
        <RecapPhoto id={id} url="" noun="video" caption={item.caption} isMine={item.is_mine} audience={item.audience}
          onDownload={() => {
            setError('')
            links().then(({ download_url }) => window.location.assign(download_url))
              .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Could not download this video.'))
          }}
          onAudienceChange={onAudienceChange} onRemove={onRemove} onReport={onReport}>
          <ClipPlayer caption={item.caption} getUrl={async (signal) => (await links(signal)).url} />
        </RecapPhoto>
        {error ? <p role="alert">{error}</p> : null}
      </article>
    )
  }
  return (
    <article className="encore-media-item" ref={card}>
      {status !== 'rejected' && url ? (
        <img
          src={url}
          alt={item.caption || `${kind === 'seat_view' ? 'Seat view' : 'Concert recap'} photo`}
        />
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {item.kind === 'seat_view' ? (
        <p>
          {item.venue} · {item.section}
          {item.row ? ` · Row ${item.row}` : ''}
          {item.configuration ? ` · ${item.configuration}` : ''}
          {item.obstruction ? ` · ${item.obstruction}` : ''}
        </p>
      ) : null}
      {item.caption ? <p>{item.caption}</p> : null}
      <p className="encore-media-meta">
        {item.audience === 'private' ? 'Private' : 'Friends'} ·{' '}
        {item.status === 'pending_review'
          ? 'Awaiting review'
          : item.status === 'rejected'
            ? 'Rejected'
            : 'Saved'} · {formatMediaSize(item.size_bytes)}
      </p>
      <div className="encore-media-actions">
        {status !== 'rejected' && url ? (
          <a href={url} download={`encore-${id}.jpg`}>Download</a>
        ) : null}
        {item.is_mine || canRemove ? (
          <button type="button" onClick={onRemove}>
            {removeLabel}
          </button>
        ) : null}
        {canReport ? (
          <button type="button" onClick={onReport}>
            {reportLabel}
          </button>
        ) : null}
      </div>
    </article>
  )
}

export function Media({
  scope,
  concertId,
  concert,
}: {
  scope: string
  concertId?: string
  concert?: Concert
}) {
  const queryClient = useQueryClient()
  const key = ['encore-media', scope, concertId]
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [seatFilter, setSeatFilter] = useState('')
  const [reporting, setReporting] = useState<string | null>(null)
  const [uploadError, setUploadError] = useState<{ path: string; message: string } | null>(null)
  const capabilities = useQuery({
    queryKey: [...key, 'capabilities'],
    queryFn: () => request<Capabilities>('/capabilities'),
  })
  const media = useQuery({
    queryKey: key,
    queryFn: () =>
      request<MediaItem[]>(`?${concertId ? `concert_id=${encodeURIComponent(concertId)}` : ''}`),
    refetchInterval: 30_000,
  })
  const reviewQueue = useQuery({
    queryKey: [...key, 'seat-review'],
    enabled: Boolean(capabilities.data?.seat_views),
    queryFn: () => request<MediaItem[]>('/seat-views/review-queue'),
  })

  const remove = async (id: string) => {
    setBusy(true)
    setError('')
    try {
      await request(`/${id}`, { method: 'DELETE' })
      await queryClient.invalidateQueries({ queryKey: key })
      setNotice('Media removed.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not remove media.')
    } finally {
      setBusy(false)
    }
  }

  const sendReport = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!reporting) return
    const data = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await request(`/${reporting}/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: data.get('reason') }),
      })
      setReporting(null)
      setNotice('Report sent.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not send report.')
    } finally {
      setBusy(false)
    }
  }

  const upload = async (event: FormEvent<HTMLFormElement>, path: string) => {
    event.preventDefault()
    const limits = capabilities.data
    if (!limits) return
    const form = event.currentTarget
    const body = new FormData(form)
    const file = body.get('upload')
    if (!(file instanceof File) || !file.size) return
    setBusy(true)
    setUploadError(null)
    setError('')
    setNotice('Preparing your photo…')
    try {
      body.set('upload', await preparePhotoUpload(file, body.get('quality'), limits.photo_upload_bytes))
      const item = await request<MediaItem>(path, { method: 'POST', body })
      form.reset()
      await queryClient.invalidateQueries({ queryKey: key })
      setNotice(`Saved · ${formatMediaSize(item.size_bytes)}`)
    } catch (reason) {
      setUploadError({ path, message: reason instanceof Error ? reason.message : 'Upload failed. Try again.' })
      setNotice('')
    } finally {
      setBusy(false)
    }
  }

  const decideSeatView = async (id: string, decision: 'approve' | 'reject') => {
    setBusy(true)
    setError('')
    try {
      await request(`/seat-views/${id}/review/${decision}`, { method: 'POST' })
      await queryClient.invalidateQueries({ queryKey: key })
      setNotice(decision === 'approve' ? 'Seat view approved.' : 'Seat view removed.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not review this seat view.')
    } finally {
      setBusy(false)
    }
  }

  const changeAudience = async (id: string, nextAudience: 'private' | 'friends') => {
    setBusy(true)
    setError('')
    try {
      await request(`/${id}/audience`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audience: nextAudience }),
      })
      await queryClient.invalidateQueries({ queryKey: key })
      setNotice(nextAudience === 'private' ? 'Only you can see it now.' : 'Shared with Friends.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not change who can see it.')
    } finally {
      setBusy(false)
    }
  }

  const gallery = (media.data ?? []).filter((item) => item.kind !== 'seat_view' && item.status !== 'rejected')
  const photos = gallery.filter((item) => item.kind === 'recap_photo')
  const clips = gallery.filter((item) => item.kind === 'clip')
  const count = [[photos.length, 'photo'], [clips.length, 'video']].filter(([total]) => total)
    .map(([total, noun]) => `${total} ${noun}${total === 1 ? '' : 's'}`).join(', ')
  const others = (media.data ?? []).filter((item) => !gallery.includes(item) && (item.kind !== 'seat_view' || item.status === 'rejected'))

  return (
    <main className="encore-preview encore-media">
      <StagePageHero label="Photo recaps" title={concert?.artist} image={concert?.image}>
        {concert ? (
          <p>
            {concert.venue} · {stageDate(concert.date)}
          </p>
        ) : null}
        <div className="encore-actions">
          {concertId ? <a href={`/?concert=${encodeURIComponent(concertId)}`}>Back to show</a> : <a href="/?view=profile">Back to profile</a>}
        </div>
      </StagePageHero>
      {capabilities.error ? <p role="alert">{capabilities.error.message}</p> : null}
      {concertId && capabilities.data?.recaps && !media.isLoading ? (
        <RecapUploader concertId={concertId} limit={capabilities.data.recap_photos}
          room={capabilities.data.recap_photos - photos.filter((item) => item.is_mine).length}
          uploadBytes={capabilities.data.photo_upload_bytes}
          send={(body) => request<MediaItem>('/recaps', { method: 'POST', body })}
          onSaved={() => queryClient.invalidateQueries({ queryKey: key })} />
      ) : !concertId ? (
        <div className="encore-empty">
          <p>Open a show to add photos.</p>
          <div className="encore-pills"><a href="/">Your shows</a></div>
        </div>
      ) : null}
      {concertId && capabilities.data?.clips && !media.isLoading ? (
        <ClipUploader limit={capabilities.data.recap_clips} seconds={capabilities.data.clip_seconds}
          room={capabilities.data.recap_clips - clips.filter((item) => item.is_mine).length}
          uploadBytes={capabilities.data.clip_upload_bytes}
          start={(fields) => request('/clips', post({ ...fields, concert_id: concertId }), scope)}
          finish={(id) => request(`/clips/${id}/finish`, post(), scope)}
          discard={(id) => request(`/${id}`, { method: 'DELETE' }, scope)}
          onSaved={() => queryClient.invalidateQueries({ queryKey: key })} />
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {busy ? <progress aria-label="Uploading or saving media" /> : null}
      {error ? <p role="alert">{error}</p> : null}
      {media.isLoading ? <p role="status">Loading photos…</p> : null}
      {media.error ? <p role="alert">{media.error.message}</p> : null}
      {capabilities.data?.seat_views ? (() => {
        const seatViews = (media.data ?? []).filter((item) => item.kind === 'seat_view' && item.status === 'available')
        const needle = seatFilter.trim().toLocaleLowerCase()
        const filtered = seatViews.filter((item) =>
          [item.venue, item.section, item.configuration].some((value) => value?.toLocaleLowerCase().includes(needle)),
        )
        const groups = filtered.reduce((result, item) => {
          const venue = item.venue || 'Venue not listed'
          result.set(venue, [...(result.get(venue) ?? []), item])
          return result
        }, new Map<string, MediaItem[]>())
        return (
          <section aria-labelledby="seat-gallery-heading" className="encore-seat-gallery">
            <h2 id="seat-gallery-heading">Seat views</h2>
            <label>
              Filter by venue, section, or configuration
              <input type="search" value={seatFilter} onChange={(event) => setSeatFilter(event.target.value)} />
            </label>
            {groups.size ? Array.from(groups, ([venue, items]) => (
              <section key={venue} aria-label={venue}>
                <h3>{venue}</h3>
                <div className="encore-media-grid">
                  {items.map((item) => <MediaPreview scope={scope} key={`${scope}:${item.id}:${item.status}`} item={item}
                    onRemove={() => void remove(item.id)} onReport={() => setReporting(item.id)} />)}
                </div>
              </section>
            )) : <p>No seat views match this filter.</p>}
          </section>
        )
      })() : null}
      {gallery.length ? (
        <section className="recap-gallery" aria-labelledby="recap-gallery-heading">
          <header>
            <h2 id="recap-gallery-heading">{concertId ? 'From this show' : clips.length ? 'Your photos and videos' : 'Your photos'}</h2>
            <span>{count}</span>
          </header>
          <div className="recap-photos">
            {gallery.map((item) => (
              <MediaPreview scope={scope} key={`${scope}:${item.id}:${item.status}`} item={item}
                onRemove={() => void remove(item.id)} onReport={() => setReporting(item.id)}
                onAudienceChange={(nextAudience) => void changeAudience(item.id, nextAudience)} />
            ))}
          </div>
        </section>
      ) : null}
      {others.length ? (
        <div className="encore-media-grid">
          {others.map((item) => (
            <MediaPreview scope={scope} key={`${scope}:${item.id}:${item.status}`} item={item}
              onRemove={() => void remove(item.id)} onReport={() => setReporting(item.id)} />
          ))}
        </div>
      ) : null}
      {reporting ? (
        <form onSubmit={(event) => void sendReport(event)} className="encore-media-report">
          <label>
            Reason for report
            <textarea name="reason" required maxLength={500} />
          </label>
          <button type="submit" disabled={busy}>
            Send report
          </button>
          <button type="button" onClick={() => setReporting(null)}>
            Cancel
          </button>
        </form>
      ) : null}
      {capabilities.data?.seat_views && concertId ? (
        <form
          className="encore-media-prototype-form"
          onSubmit={(event) => void upload(event, '/seat-views')}
        >
          <h3>Submit a seat view</h3>
          <input type="hidden" name="concert_id" value={concertId} />
          <label>
            Venue
            <input name="venue" required maxLength={200} />
          </label>
          <label>
            Section
            <input name="section" required maxLength={100} />
          </label>
          <label>
            Row (optional)
            <input name="row_label" maxLength={50} />
          </label>
          <label>
            Configuration
            <input
              name="configuration"
              required
              maxLength={200}
              placeholder="Stage layout or event setup"
            />
          </label>
          <label>
            Obstruction notes
            <input name="obstruction" maxLength={300} />
          </label>
          <PhotoUploadFields />
          <label className="encore-media-consent">
            <input name="consent" type="checkbox" value="true" required />I have permission to submit this
            venue photo.
          </label>
          {uploadError?.path === "/seat-views" ? <p role="alert">{uploadError.message}</p> : null}
          <button type="submit" disabled={busy}>
            Submit for review
          </button>
        </form>
      ) : null}
      {reviewQueue.data?.length ? (
        <section aria-labelledby="seat-review-heading">
          <h3 id="seat-review-heading">Seat views awaiting review</h3>
          <div className="encore-media-grid">
            {reviewQueue.data.map((item) => (
              <MediaPreview
                scope={scope}
                key={`${scope}:${item.id}:${item.status}`}
                item={item}
                onRemove={() => void decideSeatView(item.id, 'reject')}
                onReport={() => void decideSeatView(item.id, 'approve')}
                removeLabel="Reject"
                reportLabel="Approve"
                canRemove
                canReport
              />
            ))}
          </div>
        </section>
      ) : null}
    </main>
  )
}
