import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, ImagePlus, Image as ImageIcon, LoaderCircle, Plus, X } from 'lucide-react'
import { preparePhotoUpload } from './mediaUpload'

const accept = 'image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif'

type Pick = { id: number; file: File; url: string; state: 'ready' | 'sending' | 'saved' | 'failed'; message?: string }

export function Choice<T extends string>({ name, legend, options }: {
  name: string
  legend: string
  options: readonly { value: T; label: string }[]
}) {
  return (
    <fieldset className="recap-choice">
      <legend>{legend}</legend>
      <div>
        {options.map(({ value, label }, index) => (
          <label key={value}>
            <input type="radio" name={name} value={value} defaultChecked={index === 0} />
            <span>{label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function Thumbnail({ url }: { url: string }) {
  const [failed, setFailed] = useState(false)
  return failed ? <ImageIcon size={26} aria-hidden="true" /> : <img src={url} alt="" onError={() => setFailed(true)} />
}

export function RecapUploader({ concertId, room, limit, uploadBytes, send, onSaved }: {
  concertId: string
  /** Photos this show can still take. */
  room: number
  limit: number
  uploadBytes: number
  send: (body: FormData) => Promise<unknown>
  onSaved: () => Promise<unknown>
}) {
  const [picks, setPicks] = useState<Pick[]>([])
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [notice, setNotice] = useState('')
  const nextId = useRef(0)
  const urls = useRef(new Set<string>())
  useEffect(() => {
    const open = urls.current
    return () => open.forEach((url) => URL.revokeObjectURL(url))
  }, [])

  const release = (gone: Pick[]) => gone.forEach(({ url }) => {
    URL.revokeObjectURL(url)
    urls.current.delete(url)
  })
  const mark = (id: number, change: Partial<Pick>) =>
    setPicks((current) => current.map((pick) => pick.id === id ? { ...pick, ...change } : pick))

  const choose = (files: File[]) => {
    const space = room - picks.length
    const added = files.slice(0, Math.max(0, space)).map((file): Pick => {
      const url = URL.createObjectURL(file)
      urls.current.add(url)
      return { id: nextId.current++, file, url, state: 'ready' }
    })
    setNotice('')
    setProblem(files.length > space
      ? `This show has room for ${room} more ${room === 1 ? 'photo' : 'photos'}, so ${files.length - added.length} ${files.length - added.length === 1 ? 'was' : 'were'} left out.`
      : '')
    setPicks((current) => [...current, ...added])
  }

  const remove = (pick: Pick) => {
    release([pick])
    setProblem('')
    setPicks((current) => current.filter(({ id }) => id !== pick.id))
  }

  const upload = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setBusy(true)
    setProblem('')
    setNotice('')
    const saved: Pick[] = []
    for (const pick of picks) {
      mark(pick.id, { state: 'sending', message: undefined })
      try {
        const body = new FormData()
        for (const [name, value] of fields) body.set(name, value)
        body.set('concert_id', concertId)
        body.set('upload', await preparePhotoUpload(pick.file, fields.get('quality'), uploadBytes))
        await send(body)
        saved.push(pick)
        mark(pick.id, { state: 'saved' })
      } catch (reason) {
        mark(pick.id, { state: 'failed', message: reason instanceof Error ? reason.message : 'Upload failed. Try again.' })
      }
    }
    if (saved.length) await onSaved()
    // Saved photos move to the gallery. Any that failed stay here to retry.
    release(saved)
    setPicks((current) => current.filter(({ state }) => state !== 'saved'))
    if (saved.length) setNotice(`Added ${saved.length} ${saved.length === 1 ? 'photo' : 'photos'}.`)
    setBusy(false)
  }

  const input = (
    <input type="file" multiple accept={accept} disabled={busy} aria-label="Choose photos"
      onChange={(event) => {
        choose([...event.currentTarget.files ?? []])
        event.currentTarget.value = ''
      }} />
  )
  const failures = picks.filter(({ state }) => state === 'failed')
  const sent = picks.filter(({ state }) => state === 'saved' || state === 'failed').length
  const count = `${picks.length} ${picks.length === 1 ? 'photo' : 'photos'}`

  return (
    <section className="recap-uploader" aria-label="Add photos">
      {picks.length ? (
        <form onSubmit={(event) => void upload(event)}>
          <ul className="recap-picks">
            {picks.map((pick) => (
              <li key={pick.id} data-state={pick.state}>
                <Thumbnail url={pick.url} />
                {pick.state === 'sending' ? <span className="recap-pick-state"><LoaderCircle size={26} aria-hidden="true" /></span>
                  : pick.state === 'saved' ? <span className="recap-pick-state"><Check size={26} aria-hidden="true" /></span>
                    : <button type="button" disabled={busy} aria-label={`Take out ${pick.file.name}`} onClick={() => remove(pick)}>
                        <X size={16} aria-hidden="true" />
                      </button>}
              </li>
            ))}
            {!busy && picks.length < room ? <li className="recap-pick-more"><label><Plus size={26} aria-hidden="true" />{input}</label></li> : null}
          </ul>
          {failures.length ? (
            <ul className="recap-problems" role="alert">
              {failures.map(({ id, file, message }) => <li key={id}><strong>{file.name}</strong> {message}</li>)}
            </ul>
          ) : null}
          {problem ? <p role="alert">{problem}</p> : null}
          <fieldset className="recap-details" disabled={busy}>
            <label className="recap-caption">
              Caption
              <input name="caption" maxLength={500} placeholder="Optional" />
            </label>
            <div className="recap-choices">
              <Choice name="audience" legend="Who can see this?" options={[{ value: 'private', label: 'Only me' }, { value: 'friends', label: 'Friends' }]} />
              <Choice name="quality" legend="Quality" options={[{ value: 'compact', label: 'Standard' }, { value: 'high', label: 'High' }]} />
            </div>
            <label className="recap-consent">
              <input name="consent" type="checkbox" value="true" required />
              I have permission to share these photos.
            </label>
          </fieldset>
          <button type="submit" className="recap-submit" disabled={busy}>
            {busy ? `Uploading ${Math.min(sent + 1, picks.length)} of ${picks.length}…` : failures.length ? `Try ${count} again` : `Add ${count}`}
          </button>
          {busy ? <progress className="sr-only" aria-label="Uploading photos" value={sent} max={picks.length} /> : null}
        </form>
      ) : room > 0 ? (
        <label className="recap-drop"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault()
            choose([...event.dataTransfer.files].filter((file) => file.type.startsWith('image/') || /\.hei[cf]$/i.test(file.name)))
          }}>
          <ImagePlus size={34} strokeWidth={1.4} aria-hidden="true" />
          <strong>Add photos</strong>
          <span>Up to {room}{room < limit ? ' more' : ''}</span>
          {input}
        </label>
      ) : <p className="recap-full">This show has all {limit} photos. Remove one to add another.</p>}
      {notice ? <p className="recap-notice" role="status">{notice}</p> : null}
    </section>
  )
}
