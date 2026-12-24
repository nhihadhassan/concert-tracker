import { useEffect, useId, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Search, X } from 'lucide-react'
import { resizeArtwork } from '../../lib/artwork'
import { previewRequest } from './api'
import { showAlbumsKey } from './showAlbums'
import { useSavePicks, type PickerArtist, type PickerPage } from './taste'
import './artistPicker.css'

const SUGGESTED = 3
const RELATED = 3

/** "Who do you listen to?" Tapping an artist brings three more like them in beside it. */
export function ArtistPicker({ scope, heading, doneLabel = 'Done', onCancel, onDone }: {
  scope: string
  heading: (counter: string) => React.ReactNode
  doneLabel?: string
  /** Closes without saving. At sign-up there is a Skip instead, which is remembered. */
  onCancel?: () => void
  /** Called with how many artists are picked, or null when skipped. */
  onDone: (picked: number | null) => void
}) {
  const id = useId()
  const client = useQueryClient()
  const save = useSavePicks(scope)
  const [query, setQuery] = useState('')
  const [asked, setAsked] = useState('')
  const [added, setAdded] = useState<{ after: string; artists: PickerArtist[] }[]>([])
  const [changes, setChanges] = useState<Map<string, boolean>>(new Map())
  const [news, setNews] = useState('')
  const expanded = useRef(new Set<string>())

  const start = useQuery({
    queryKey: [...showAlbumsKey(scope), 'picker'],
    queryFn: () => previewRequest<PickerPage>(scope, '/taste/picker'),
    staleTime: Infinity,
    gcTime: 0,
  })
  const found = useQuery({
    queryKey: ['taste-artists', scope, asked],
    enabled: asked.length > 1,
    queryFn: () => previewRequest<{ artists: PickerArtist[] }>(scope, `/taste/artists?q=${encodeURIComponent(asked)}`),
  })
  useEffect(() => {
    const timer = window.setTimeout(() => setAsked(query.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [query])

  const wall: PickerArtist[] = []
  const place = (artist: PickerArtist) => {
    if (wall.some((item) => item.key === artist.key)) return
    wall.push(artist)
    added.filter((group) => group.after === artist.key).forEach((group) => group.artists.forEach(place))
  }
  added.filter((group) => group.after === '').forEach((group) => group.artists.forEach(place))
  start.data?.artists.forEach(place)
  const before = new Set(start.data?.picked)
  const isPicked = (key: string) => changes.get(key) ?? before.has(key)
  const picked = wall.filter((artist) => isPicked(artist.key))

  const toggle = async (artist: PickerArtist) => {
    const on = !isPicked(artist.key)
    setChanges((current) => new Map(current).set(artist.key, on))
    if (asked && on) {
      setAdded((current) => [{ after: '', artists: [artist] }, ...current])
      setQuery('')
      setAsked('')
    }
    if (!on || expanded.current.has(artist.key)) return
    expanded.current.add(artist.key)
    try {
      const near = await client.fetchQuery({
        queryKey: ['taste-near', scope, artist.key],
        queryFn: () => previewRequest<{ artists: PickerArtist[] }>(scope, `/taste/artists?near=${encodeURIComponent(artist.artist)}`),
      })
      const shown = new Set([artist.key, ...wall.map((item) => item.key)])
      const fresh = near.artists.filter((item) => !shown.has(item.key)).slice(0, RELATED)
      if (!fresh.length) return
      setAdded((current) => [...current, { after: artist.key, artists: fresh }])
      setNews(`Added ${fresh.map((item) => item.artist).join(', ')} after ${artist.artist}`)
    } catch { /* The wall is fine without them. */ }
  }
  const finish = (skipped: boolean) => save.mutate(skipped ? {} : {
    add: picked.map((artist) => artist.artist).slice(0, 60),
    remove: wall.filter((artist) => before.has(artist.key) && !isPicked(artist.key)).map((artist) => artist.artist),
  }, { onSuccess: () => onDone(skipped ? null : picked.length) })

  const count = picked.length
  const counter = count === 0 ? `Pick ${SUGGESTED} or more.`
    : count < SUGGESTED ? `${count} picked. ${SUGGESTED - count} more helps.` : `${count} picked.`
  const list = asked.length > 1 ? found.data?.artists ?? [] : wall
  return <div className="artist-picker">
    {heading(counter)}
    <div className="artist-picker-search">
      <Search size={18} aria-hidden="true" />
      <label className="sr-only" htmlFor={`${id}-q`}>Search artists</label>
      <input id={`${id}-q`} type="search" value={query} maxLength={160} placeholder="Search artists" autoComplete="off" onChange={(event) => setQuery(event.target.value)} />
      {query ? <button type="button" aria-label="Clear search" onClick={() => { setQuery(''); setAsked('') }}><X size={18} aria-hidden="true" /></button> : null}
    </div>
    {start.isPending ? <p role="status">Loading artists…</p> : null}
    {start.error || save.error ? <p className="artist-picker-error" role="alert">{(save.error ?? start.error)?.message}</p> : null}
    {asked.length > 1 && found.data?.artists.length === 0 ? <p className="artist-picker-none" role="status">
      Not on our list. <button type="button" onClick={() => {
        const key = asked.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
        if (key) void toggle({ artist: asked, key, cover: null })
      }}>Add “{asked}”</button></p> : null}
    <ul>
      {list.map((artist) => <li key={artist.key}>
        <button type="button" aria-pressed={isPicked(artist.key)} onClick={() => void toggle(artist)}>
          <span className="artist-picker-sleeve">
            {artist.cover ? <img src={resizeArtwork(artist.cover, 300)} alt="" width={150} height={150} loading="lazy" decoding="async" />
              : <span aria-hidden="true">{artist.artist.slice(0, 1)}</span>}
            <i aria-hidden="true"><Check size={18} strokeWidth={3} /></i>
          </span>
          <strong>{artist.artist}</strong>
        </button>
      </li>)}
    </ul>
    <p className="sr-only" role="status">{news}</p>
    <div className="artist-picker-actions">
      <button type="button" className="artist-picker-done" disabled={save.isPending || start.isPending} onClick={() => finish(false)}>{save.isPending ? 'Saving…' : doneLabel}</button>
      <button type="button" disabled={save.isPending} onClick={onCancel ?? (() => finish(true))}>{onCancel ? 'Cancel' : 'Skip'}</button>
    </div>
  </div>
}

/** The same picker for people who are already members. */
export function ArtistPickerDialog({ scope, onClose }: { scope: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => { ref.current?.showModal() }, [])
  const close = () => ref.current?.close()
  return <dialog ref={ref} className="show-album-dialog artist-picker-dialog stage-surface" aria-labelledby={id} onClose={onClose}>
    <button type="button" className="show-album-close" aria-label="Close" onClick={close}><X size={18} aria-hidden="true" /></button>
    <ArtistPicker scope={scope} onCancel={close} doneLabel="Save" onDone={close} heading={(counter) => <header>
      <h2 id={id} className="show-album-title">Who do you listen to?</h2><p>{counter}</p>
    </header>} />
  </dialog>
}
