import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { encoreFetch } from '../../lib/api'
import { Dropdown } from '../Dropdown'
import type { Concert } from '../../types'
import { StagePageHero } from './StageArtwork'
import { formatMediaSize, preparePhotoUpload } from './mediaUpload'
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
  clip_compression: boolean
  photo_upload_bytes: number
  recap_photos: number
  clip_upload_bytes: number
  clip_original_bytes: number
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

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await encoreFetch(`${base}${path}`, options)
  await ensureOk(response, 'Could not load Encore media.')
  return response.json() as Promise<T>
}

function PhotoUploadFields({ multiple = false }: { multiple?: boolean }) {
  return (
    <>
      <label>
        {multiple ? 'Photos' : 'Photo'}
        <input name="upload" type="file" multiple={multiple} accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" required />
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
  const [attempt, setAttempt] = useState(0)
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
  }, [id, status, scope, load, attempt])
  const extension = kind === 'clip' ? (item.mime_type === 'video/webm' ? 'webm' : 'mp4') : 'jpg'
  return (
    <article className="encore-media-item" ref={card}>
      {status !== 'rejected' && kind === 'clip' ? (
        url ? (
          <video controls preload="none" src={url} />
        ) : (
          <button
            type="button"
            disabled={load && !error}
            onClick={() => {
              setError('')
              setLoad(true)
              setAttempt((current) => current + 1)
            }}
          >
            {error ? 'Retry clip' : load ? 'Loading clip…' : `Load clip · ${formatMediaSize(item.size_bytes)}`}
          </button>
        )
      ) : status !== 'rejected' && url ? (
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
      {item.is_mine && item.kind === 'recap_photo' && onAudienceChange ? (
        <label>
          Who can see this?
          <Dropdown label="Who can see this?" value={item.audience} onChange={(value) => onAudienceChange(value as 'private' | 'friends')} options={[{ value: 'private', label: 'Only me' }, { value: 'friends', label: 'Friends' }]} />
        </label>
      ) : null}
      <div className="encore-media-actions">
        {status !== 'rejected' && url ? (
          <a href={url} download={`encore-${id}.${extension}`}>Download</a>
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
    setNotice(path === '/clips' ? 'Preparing your clip…' : 'Preparing your photo…')
    try {
      if (path === '/clips') {
        const limit = body.get('quality') === 'original' ? limits.clip_original_bytes : limits.clip_upload_bytes
        if (file.size > limit) throw new Error(`Clips must be ${formatMediaSize(limit)} or smaller.`)
      } else {
        body.set('upload', await preparePhotoUpload(file, body.get('quality'), limits.photo_upload_bytes))
      }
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

  const uploadRecap = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const limits = capabilities.data
    if (!limits) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const input = form.elements.namedItem('upload')
    if (!(input instanceof HTMLInputElement) || !input.files?.length) return
    const files = [...input.files]
    const path = '/recaps'
    const saved = media.data?.filter((item) => item.is_mine && item.kind === 'recap_photo').length ?? 0
    const room = limits.recap_photos - saved
    if (files.length > room) {
      setUploadError({ path, message: room > 0
        ? `You can add ${room} more ${room === 1 ? 'photo' : 'photos'} to this show.`
        : `This show already has ${limits.recap_photos} photos. Remove one to add another.` })
      return
    }
    setBusy(true)
    setUploadError(null)
    setError('')
    const failed: { file: File; message: string }[] = []
    for (const [index, file] of files.entries()) {
      setNotice(files.length === 1 ? 'Uploading your photo…' : `Uploading photo ${index + 1} of ${files.length}…`)
      try {
        const body = new FormData(form)
        body.set('upload', await preparePhotoUpload(file, fields.get('quality'), limits.photo_upload_bytes))
        await request<MediaItem>(path, { method: 'POST', body })
      } catch (reason) {
        failed.push({ file, message: reason instanceof Error ? reason.message : 'Upload failed. Try again.' })
      }
    }
    const added = files.length - failed.length
    setNotice(added ? `Added ${added} ${added === 1 ? 'photo' : 'photos'}.` : '')
    if (failed.length) {
      // Keep only the photos that still need uploading, so trying again adds no duplicates.
      try {
        const rest = new DataTransfer()
        for (const { file } of failed) rest.items.add(file)
        input.files = rest.files
      } catch {
        input.value = ''
      }
      setUploadError({ path, message: files.length === 1
        ? failed[0].message
        : `Not added: ${failed.map(({ file, message }) => `${file.name} (${message})`).join(', ')}` })
    } else form.reset()
    await queryClient.invalidateQueries({ queryKey: key })
    setBusy(false)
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
      setNotice(nextAudience === 'private' ? 'Photo is private.' : 'Photo is shared with Friends.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not update photo audience.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="encore-preview encore-media">
      <StagePageHero label="Photo recaps" title={concert?.artist} image={concert?.image}>
        {concert ? (
          <p>
            {concert.venue} · {concert.date}
          </p>
        ) : null}
        <a href="/?view=profile">Back to profile</a>
      </StagePageHero>
      {capabilities.data ? (
        <p className="encore-media-meta">
          Storage and daily downloads · {formatMediaSize(capabilities.data.concert_bytes)} per concert
          {' · '}{formatMediaSize(capabilities.data.account_bytes)} per account
        </p>
      ) : null}
      {capabilities.error ? <p role="alert">{capabilities.error.message}</p> : null}
      {concertId && capabilities.data?.recaps ? (
        <form className="encore-media-form" onSubmit={(event) => void uploadRecap(event)}>
          <input type="hidden" name="concert_id" value={concertId} />
          <PhotoUploadFields multiple />
          <label>
            Caption
            <input name="caption" maxLength={500} />
          </label>
          <label>
            Who can see this?
            <Dropdown name="audience" label="Who can see this?" defaultValue="private" options={[{ value: 'private', label: 'Only me' }, { value: 'friends', label: 'Friends' }]} />
          </label>
          <label className="encore-media-consent">
            <input name="consent" type="checkbox" value="true" required />
            I have permission to share these photos.
          </label>
          {uploadError?.path === "/recaps" ? <p role="alert">{uploadError.message}</p> : null}
          <button type="submit" disabled={busy}>Add photos</button>
        </form>
      ) : !concertId ? (
        <p>Open a concert to add a recap.</p>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {busy ? <progress aria-label="Uploading or saving media" /> : null}
      {error ? <p role="alert">{error}</p> : null}
      {media.isLoading ? <p role="status">Loading recaps…</p> : null}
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
      <div className="encore-media-grid">
        {media.data?.filter((item) => item.kind !== 'seat_view' || item.status === 'rejected').map((item) => (
          <MediaPreview
            scope={scope}
            key={`${scope}:${item.id}:${item.status}`}
            item={item}
            onRemove={() => void remove(item.id)}
            onReport={() => setReporting(item.id)}
            onAudienceChange={(nextAudience) => void changeAudience(item.id, nextAudience)}
          />
        ))}
      </div>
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
      {capabilities.data?.clips && concertId ? (
        <form
          className="encore-media-prototype-form"
          onSubmit={(event) => void upload(event, '/clips')}
        >
          <h3>Private household clip</h3>
          <input type="hidden" name="concert_id" value={concertId} />
          <label>
            Clip
            <input
              name="upload"
              type="file"
              accept={capabilities.data.clip_compression ? 'video/mp4,video/webm,video/quicktime,.mov' : 'video/mp4,video/webm'}
              required
            />
          </label>
          {capabilities.data.clip_compression ? (
            <label>
              Clip quality
              <Dropdown name="quality" label="Clip quality" defaultValue="720p" options={[{ value: '720p', label: 'Compact · up to 720p' }, { value: '1080p', label: 'High quality · up to 1080p' }, { value: 'original', label: `Keep original · up to ${formatMediaSize(capabilities.data.clip_original_bytes)}` }]} />
            </label>
          ) : (
            <input type="hidden" name="quality" value="original" />
          )}
          <label>
            Caption
            <input name="caption" maxLength={500} />
          </label>
          <label className="encore-media-consent">
            <input name="recording_consent" type="checkbox" value="true" required />I recorded this clip or
            have permission to use it.
          </label>
          <label className="encore-media-consent">
            <input name="publication_consent" type="checkbox" value="true" required />I consent to private
            sharing within this household.
          </label>
          {uploadError?.path === "/clips" ? <p role="alert">{uploadError.message}</p> : null}
          <button type="submit" disabled={busy}>
            Add private clip
          </button>
        </form>
      ) : null}
    </main>
  )
}
