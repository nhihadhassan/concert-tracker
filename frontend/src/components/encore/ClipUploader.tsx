import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { Film, LoaderCircle } from 'lucide-react'
import { Choice } from './RecapUploader'
import type { ClipDetails } from './clipConvert'
import { CLIP_QUALITIES, CLIP_SOURCE_BYTES, formatClipTime, formatMediaSize, sendClip, type ClipQuality } from './mediaUpload'

export type ClipFields = { audience: string; caption: string; consent: boolean; size_bytes: number }
type Pick = ClipDetails & { file: File; url: string }

const estimate = (quality: ClipQuality, seconds: number) => `${Math.max(1, Math.round(CLIP_QUALITIES[quality].bitrate * seconds / 8_000_000))} MB`

/** Says what was picked and what it will become, such as "4K, 60 fps, 212 MB". */
function describe({ width, height, fps, file }: Pick) {
  const lines = Math.min(width, height)
  return `${lines >= 2160 ? '4K' : `${lines}p`}, ${fps} fps, ${formatMediaSize(file.size)}`
}

export function ClipUploader({ room, limit, seconds, uploadBytes, start, finish, discard, onSaved }: {
  /** Videos this show can still take. */
  room: number
  limit: number
  seconds: number
  uploadBytes: number
  start: (fields: ClipFields) => Promise<{ id: string; upload_url: string }>
  finish: (id: string) => Promise<unknown>
  discard: (id: string) => Promise<unknown>
  onSaved: () => Promise<unknown>
}) {
  const [pick, setPick] = useState<Pick | null>(null)
  const [opening, setOpening] = useState(false)
  const [from, setFrom] = useState(0)
  const [work, setWork] = useState<{ step: 'Preparing' | 'Uploading'; portion: number } | null>(null)
  const [problem, setProblem] = useState('')
  const [notice, setNotice] = useState('')
  const player = useRef<HTMLVideoElement>(null)
  const running = useRef<AbortController>(null)
  const openUrl = useRef('')
  const alive = useRef(true)
  // Kept so a dropped connection does not mean converting again.
  const converted = useRef<{ from: number; quality: ClipQuality; blob: Blob }>(null)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      running.current?.abort()
      URL.revokeObjectURL(openUrl.current)
    }
  }, [])

  const close = () => {
    URL.revokeObjectURL(openUrl.current)
    openUrl.current = ''
    converted.current = null
    setPick(null)
    setProblem('')
  }

  const choose = async (file: File | undefined) => {
    if (!file) return
    close()
    setNotice('')
    if (file.size > CLIP_SOURCE_BYTES) {
      setProblem(`This video is ${formatMediaSize(file.size)}. Choose one up to ${formatMediaSize(CLIP_SOURCE_BYTES)}, or trim it in your photo app first.`)
      return
    }
    setOpening(true)
    try {
      const { readClip } = await import('./clipConvert')
      const details = await readClip(file)
      if (!alive.current) return
      openUrl.current = URL.createObjectURL(file)
      setFrom(0)
      setPick({ file, url: openUrl.current, ...details })
    } catch (reason) {
      setProblem(reason instanceof Error ? reason.message : 'This video could not be opened.')
    } finally {
      setOpening(false)
    }
  }

  const upload = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!pick) return
    const fields = new FormData(event.currentTarget)
    const quality: ClipQuality = fields.get('quality') === '1080p' ? '1080p' : '720p'
    const controller = running.current = new AbortController()
    const { signal } = controller
    player.current?.pause()
    setProblem('')
    setWork({ step: 'Preparing', portion: 0 })
    // A phone that locks its screen pauses the page.
    const awake = await navigator.wakeLock?.request('screen').catch(() => null)
    let id = ''
    try {
      if (converted.current?.from !== from || converted.current.quality !== quality) {
        const { convertClip } = await import('./clipConvert')
        const blob = await convertClip(pick.file, { start: from, seconds, quality, signal, onProgress: (portion) => setWork({ step: 'Preparing', portion }) })
        converted.current = { from, quality, blob }
      }
      const { blob } = converted.current!
      if (blob.size > uploadBytes) throw new Error(quality === '1080p' ? 'This video is too large at 1080p. Choose 720p.' : 'This video is too large. Try a different part of it.')
      setWork({ step: 'Uploading', portion: 0 })
      const started = await start({
        audience: String(fields.get('audience')), caption: String(fields.get('caption') ?? ''),
        consent: fields.get('consent') === 'true', size_bytes: blob.size,
      })
      id = started.id
      await sendClip(started.upload_url, blob, signal, (portion) => setWork({ step: 'Uploading', portion }))
      await finish(id)
      id = ''
      await onSaved()
      close()
      setNotice('Added 1 video.')
    } catch (reason) {
      if (id) void discard(id).catch(() => undefined)
      if (!signal.aborted) setProblem(reason instanceof Error ? reason.message : 'Upload failed. Try again.')
    } finally {
      void awake?.release()
      setWork(null)
    }
  }

  const length = pick ? Math.min(seconds, pick.duration) : seconds
  const long = pick !== null && pick.duration > seconds + 0.1
  const sharp = pick !== null && Math.max(pick.width, pick.height) > CLIP_QUALITIES['720p'].edge
  const span = `${formatClipTime(from)} to ${formatClipTime(from + length)}`
  return (
    <section className="recap-uploader clip-uploader" aria-label="Add a video">
      {pick ? (
        <form onSubmit={(event) => void upload(event)}>
          <div className="clip-edit">
            <video ref={player} src={pick.url} controls playsInline muted aria-label="Chosen video"
              onTimeUpdate={({ currentTarget: video }) => {
                if (long && (video.currentTime > from + length || video.currentTime < from - 0.5)) video.currentTime = from
              }} />
            {long ? (
              <div className="clip-trim">
                <label htmlFor="clip-from">Choose {seconds} seconds</label>
                <div style={{ '--strip': `url(${pick.strip})`, '--window': `${100 * length / pick.duration}%` } as CSSProperties}>
                  <input id="clip-from" type="range" min={0} max={pick.duration - length} step={0.1} value={from} disabled={Boolean(work)}
                    aria-valuetext={span}
                    onChange={(event) => {
                      const next = Number(event.target.value)
                      setFrom(next)
                      if (player.current) player.current.currentTime = next
                    }} />
                </div>
                <p>{span}</p>
              </div>
            ) : null}
          </div>
          <fieldset className="recap-details" disabled={Boolean(work)}>
            <label className="recap-caption">
              Caption
              <input name="caption" maxLength={500} placeholder="Optional" />
            </label>
            <div className="clip-quality">
              {sharp ? <Choice name="quality" legend="Quality" options={[{ value: '720p', label: '720p' }, { value: '1080p', label: '1080p' }]} /> : null}
              <p>
                Original: {describe(pick)}.<br />
                Saves at 30 fps, about {estimate('720p', length)}{sharp ? ` in 720p or ${estimate('1080p', length)} in 1080p` : ''}.
              </p>
            </div>
            <Choice name="audience" legend="Who can see this?" options={[{ value: 'private', label: 'Only me' }, { value: 'friends', label: 'Friends' }]} />
            <label className="recap-consent">
              <input name="consent" type="checkbox" value="true" required />
              I have permission to share this video.
            </label>
          </fieldset>
          {problem ? <p role="alert">{problem}</p> : null}
          {work ? (
            <div className="clip-work">
              <p role="status">{work.step}…</p>
              <progress aria-label={`${work.step} video`} value={work.portion} max={1} />
              <button type="button" onClick={() => running.current?.abort()}>Cancel</button>
            </div>
          ) : (
            <div className="clip-send">
              <button type="submit" className="recap-submit">{problem ? 'Try again' : 'Add video'}</button>
              <button type="button" onClick={close}>Choose another</button>
            </div>
          )}
        </form>
      ) : room > 0 ? (
        <label className="recap-drop clip-drop" aria-busy={opening}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault()
            void choose([...event.dataTransfer.files].find((file) => file.type.startsWith('video/')))
          }}>
          {opening ? <LoaderCircle size={28} strokeWidth={1.4} className="clip-opening" aria-hidden="true" /> : <Film size={28} strokeWidth={1.4} aria-hidden="true" />}
          <strong>{opening ? 'Opening…' : 'Add a video'}</strong>
          <span>{seconds} seconds each, up to {room}{room < limit ? ' more' : ''}. Files up to {formatMediaSize(CLIP_SOURCE_BYTES)}.</span>
          <input type="file" accept="video/*" disabled={opening} aria-label="Choose a video"
            onChange={(event) => {
              void choose(event.currentTarget.files?.[0])
              event.currentTarget.value = ''
            }} />
        </label>
      ) : <p className="recap-full">This show has all {limit} videos. Remove one to add another.</p>}
      {problem && !pick ? <p role="alert">{problem}</p> : null}
      {notice ? <p className="recap-notice" role="status">{notice}</p> : null}
    </section>
  )
}
