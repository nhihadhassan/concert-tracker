import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Bookmark, Check, Disc3, Ellipsis, Search, X } from 'lucide-react'
import { useConcertRating } from '../../hooks/useConcertRating'
import { resizeArtwork } from '../../lib/artwork'
import { localDate } from '../../lib/localDate'
import { stageDate } from '../stage/stageDate'
import { previewRequest } from './api'
import { ArtistPickerDialog } from './ArtistPicker'
import {
  showAlbumsKey, untilShow, useActs, useAfterAlbum, useAlbumAnswer, useAlbumSuggestions, usePickAnswer, useShowAlbum, useUpNext, whyThisAlbum,
  type AlbumAnswer, type AlbumSuggestions, type CatalogAlbum, type PickAnswer, type ShowAlbumEntry, type TastePick,
} from './showAlbums'
import './showAlbum.css'

const errorText = (error: unknown) => error instanceof Error ? error.message : 'That didn’t work. Try again.'

function Cover({ album, size }: { album: CatalogAlbum; size: number }) {
  return <span className="show-album-cover">
    {album.artwork_url
      ? <img src={resizeArtwork(album.artwork_url, size)} alt="" width={size} height={size} loading="lazy" decoding="async" />
      : <Disc3 size={40} aria-hidden="true" />}
  </span>
}

const releaseYear = (album: CatalogAlbum) => album.released ? ` · ${album.released.slice(0, 4)}` : ''

/** Runs one action at a time and keeps what went wrong. */
function useRun(onDone?: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await action()
      onDone?.()
    } catch (problem) {
      setError(errorText(problem))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run }
}

function ScoreForm({ busy, onSave, onCancel }: { busy: boolean; onSave: (score: number) => void; onCancel: () => void }) {
  const id = useId()
  return <form className="show-album-score" onSubmit={(event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onSave(Number(new FormData(event.currentTarget).get('score')))
  }}>
    <label htmlFor={id}>Your score out of 10</label>
    <div>
      <input id={id} name="score" type="number" inputMode="decimal" min="0" max="10" step="0.1" required autoFocus />
      <button type="submit" className="show-album-main" disabled={busy}>Save score</button>
      <button type="button" className="show-album-quiet" onClick={onCancel}>Cancel</button>
    </div>
  </form>
}

/** Two buttons at most. Everything else waits behind the third. */
function Actions({ children, more }: { children: ReactNode; more: ReactNode }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return <>
    <div className="show-album-actions">
      {children}
      <button type="button" className="show-album-second show-album-more" aria-label="More options" aria-expanded={open} aria-controls={id}
        onClick={() => setOpen(!open)}><Ellipsis size={20} aria-hidden="true" /></button>
    </div>
    <div id={id} className="show-album-options" hidden={!open}>{more}</div>
  </>
}

function Listen({ album, main }: { album: CatalogAlbum; main: boolean }) {
  return album.store_url ? <a className={main ? 'show-album-main' : 'show-album-second'} href={album.store_url} target="_blank" rel="noreferrer">
    Listen<span className="sr-only"> on Apple Music</span><ArrowUpRight size={15} aria-hidden="true" /></a> : null
}

function AlbumTitle({ album, id, as: Heading = 'h2' }: { album: CatalogAlbum; id: string; as?: 'h2' | 'h3' }) {
  return <Heading id={id} className={`show-album-title${album.title.length > 22 ? ' is-long' : ''}`}>{album.title}</Heading>
}

/** The reason, with a show's score in the scale the member chose. */
const useReason = () => {
  const rating = useConcertRating()
  return (pick: TastePick) => pick.show_score == null ? pick.reason
    : pick.reason.replace('{score}', rating.format(pick.show_score))
}

/** An album suggested from their taste and the true reason for it. */
function PickCue({ pick, suggestions, title, onDone }: {
  pick: TastePick
  suggestions: AlbumSuggestions
  title: ReactNode
  onDone?: () => void
}) {
  const [scoring, setScoring] = useState(false)
  const { busy, error, run } = useRun(onDone)
  const answer = usePickAnswer(suggestions.scope)
  const reason = useReason()
  const { album } = pick
  const say = (value: PickAnswer, message: string) => run(async () => {
    await answer.mutateAsync({ album: album.id, answer: value })
    suggestions.onNotice(message)
  })
  return <div className="show-album-cue">
    <Cover album={album} size={320} />
    <div className="show-album-copy">
      {title}
      <p className="show-album-name">{album.artist}{releaseYear(album)}</p>
      <p className="show-album-because">{reason(pick)}</p>
    </div>
    <div className="show-album-foot">
      {scoring ? <ScoreForm busy={busy} onCancel={() => setScoring(false)}
        onSave={(score) => void run(() => suggestions.onScore(pick, score))} /> : <Actions more={<>
        <button type="button" disabled={busy} onClick={() => setScoring(true)}>Give it a score</button>
        <button type="button" disabled={busy} onClick={() => void say('later', `${album.title} is off the list for two weeks`)}>Hide for two weeks</button>
        <button type="button" disabled={busy} onClick={() => void say('dismissed', `${album.title} won’t be suggested again`)}>Not for me</button>
      </>}>
        <Listen album={album} main />
        {pick.answer === 'saved' ? <button type="button" className="show-album-second" disabled={busy} onClick={() => void run(() => suggestions.onReview(pick))}>Review it</button>
          : <button type="button" className="show-album-second" disabled={busy} onClick={() => void say('saved', `${album.title} saved to Up next on Albums`)}>Save</button>}
      </Actions>}
      {error ? <p className="show-album-error" role="alert">{error}</p> : null}
    </div>
  </div>
}

/** The album behind one show, why it was chosen, and what to do about it. */
function AlbumCue({ entry, suggestions, title, answers = true, onDone }: {
  entry: ShowAlbumEntry
  suggestions: AlbumSuggestions
  title: ReactNode
  /** The "not now" answers. Off in a show's details, where the album just sits quietly. */
  answers?: boolean
  onDone?: () => void
}) {
  const [scoring, setScoring] = useState(false)
  const [picking, setPicking] = useState(false)
  const { busy, error, run } = useRun(onDone)
  const answer = useAlbumAnswer(suggestions.scope)
  const { album } = entry
  const before = entry.when === 'before'

  const say = (value: AlbumAnswer, message: string) => run(async () => {
    await answer.mutateAsync({ concertId: entry.concert_id, artist_key: entry.artist_key, album_id: album.id, answer: value })
    suggestions.onNotice(message)
  })
  const save = answers && entry.answer !== 'saved'
  const saveIt = () => void say('saved', `${album.title} saved to Up next on Albums`)
  const why = entry.source_url
    ? <a href={entry.source_url} target="_blank" rel="noreferrer">{whyThisAlbum(entry)}</a>
    : <span>{whyThisAlbum(entry)}</span>

  return <div className="show-album-cue">
    <Cover album={album} size={320} />
    <div className="show-album-copy">
      {title}
      {/* A show's details have their own heading, so the album's name goes here instead. */}
      <p className="show-album-name">{answers ? null : <strong>{album.title}</strong>}{answers ? `${album.artist}${releaseYear(album)}` : <span>{album.artist}{releaseYear(album)}</span>}</p>
      {answers ? <p className="show-album-because"><Because entry={entry} /></p> : null}
      {entry.guess ? <p className="show-album-why">{why}</p> : null}
    </div>
    <div className="show-album-foot">
      {scoring ? <ScoreForm busy={busy} onCancel={() => setScoring(false)}
        onSave={(score) => void run(() => suggestions.onScore(entry, score))} /> : <Actions more={<>
        {entry.reviewed ? null : <button type="button" disabled={busy} onClick={() => setScoring(true)}>Give it a score</button>}
        {save && !before ? <button type="button" disabled={busy} onClick={saveIt}>Save for later</button> : null}
        <button type="button" disabled={busy} onClick={() => setPicking(true)}>Different album</button>
        {answers ? <button type="button" disabled={busy}
          onClick={() => void say('dismissed', `${album.title} won’t be suggested again`)}>Not for me</button> : null}
        {entry.guess ? null : <p className="show-album-why">{why}</p>}
      </>}>
        {before ? <Listen album={album} main /> : null}
        {before && answers ? save ? <button type="button" className="show-album-second" disabled={busy} onClick={saveIt}>Save</button> : null
          : <button type="button" className={before ? 'show-album-second' : 'show-album-main'} disabled={busy}
            onClick={() => void run(() => suggestions.onReview(entry))}>{entry.reviewed ? 'Your review' : 'Review it'}</button>}
        {before ? null : <Listen album={album} main={false} />}
      </Actions>}
      {error ? <p className="show-album-error" role="alert">{error}</p> : null}
    </div>
    {picking ? <AlbumPicker concertId={entry.concert_id} artist={entry.artist} artistKey={entry.artist_key} current={album.id}
      suggestions={suggestions} onClose={() => setPicking(false)} /> : null}
  </div>
}

/** The one line that says why this album is here. */
function Because({ entry }: { entry: ShowAlbumEntry }) {
  const rating = useConcertRating()
  if (entry.when === 'before') return untilShow(entry.date, localDate(new Date()), entry.artist).replace(/\.$/, '')
  return entry.show_score != null ? `You gave the show ${rating.format(entry.show_score)}` : `Seen ${stageDate(entry.date)}`
}

/** Home shows one album at most, and only for a show coming up or one they loved. */
export function HomeAlbumCard() {
  const suggestions = useAlbumSuggestions()
  const page = useUpNext(suggestions?.scope)
  const id = useId()
  const entry = page.data?.entries.find((item) => item.concert_id === page.data?.prompt)
  if (!suggestions || !entry) return null
  return <section className="show-album show-album-home" aria-labelledby={id}>
    <AlbumCue key={entry.concert_id} entry={entry} suggestions={suggestions} title={<AlbumTitle album={entry.album} id={id} />} />
  </section>
}

/** The album in a show's details, whatever they scored it. */
export function DetailAlbum({ concertId, upcoming }: { concertId: string; upcoming: boolean }) {
  const suggestions = useAlbumSuggestions()
  const page = useShowAlbum(suggestions?.scope, concertId)
  const [picking, setPicking] = useState(false)
  if (!suggestions || !page.data?.has_album) return null
  const { entry, looking, festival, acts } = page.data
  if (festival && !acts.length) return <FestivalActs concertId={concertId} suggestions={suggestions} acts={acts} upcoming={upcoming} />
  return <section className="show-album show-album-detail" aria-labelledby="detail-album-title">
    {entry ? <AlbumCue key={entry.album.id} entry={entry} suggestions={suggestions} answers={false}
      title={<h2 id="detail-album-title" className="show-album-title">{upcoming ? 'Hear it first' : 'The album'}
        {entry.album_score != null ? <span className="show-album-yours">{entry.album_score}<small>/10</small></span> : null}</h2>} />
      : <><h2 id="detail-album-title" className="show-album-title">The album</h2>
        {looking ? <p role="status" className="show-album-why">Finding the album for this show…</p>
          : <p className="show-album-why">No album found.<button type="button" onClick={() => setPicking(true)}>Pick one</button></p>}
        {picking ? <AlbumPicker concertId={concertId} artist="" suggestions={suggestions} onClose={() => setPicking(false)} /> : null}</>}
    {festival ? <FestivalActs concertId={concertId} suggestions={suggestions} acts={acts} upcoming={upcoming} /> : null}
  </section>
}

/** A festival has many artists, so Encore asks which ones they saw. */
function FestivalActs({ concertId, suggestions, acts, upcoming }: {
  concertId: string
  suggestions: AlbumSuggestions
  acts: string[]
  upcoming: boolean
}) {
  const save = useActs(suggestions.scope, concertId)
  const id = useId()
  const [text, setText] = useState('')
  const add = (event: FormEvent) => {
    event.preventDefault()
    const names = text.split(',').map((name) => name.trim()).filter(Boolean)
    if (names.length) save.mutate([...acts, ...names], { onSuccess: () => setText('') })
  }
  const question = upcoming ? 'Who do you want to see?' : 'Who did you see?'
  const form = <form className="show-album-acts" onSubmit={add}>
    {acts.length ? <ul aria-label="Artists you saw">{acts.map((act) => <li key={act}>
      <button type="button" disabled={save.isPending} aria-label={`Remove ${act}`} onClick={() => save.mutate(acts.filter((item) => item !== act))}>{act}<X size={14} aria-hidden="true" /></button>
    </li>)}</ul> : null}
    <label htmlFor={id}>{acts.length ? 'Add another artist' : 'Add the artists, separated by commas. Encore finds an album for each.'}</label>
    <div><input id={id} type="text" value={text} maxLength={400} autoComplete="off" onChange={(event) => setText(event.target.value)} />
      <button type="submit" className="show-album-main" disabled={save.isPending || !text.trim()}>Add</button></div>
    {save.error ? <p className="show-album-error" role="alert">{errorText(save.error)}</p> : null}
  </form>
  if (acts.length) return form
  return <section className="show-album show-album-detail" aria-labelledby="detail-album-title">
    <h2 id="detail-album-title" className="show-album-title">{question}</h2>
    {form}
  </section>
}

/** Appears once, right after an album gets a score. */
export function AfterAlbum({ albumId, onClose }: { albumId: string; onClose: () => void }) {
  const suggestions = useAlbumSuggestions()
  const page = useAfterAlbum(suggestions?.scope ?? '', albumId)
  const id = useId()
  const reason = useReason()
  const [lead, setLead] = useState(0)
  const picks = page.data?.picks ?? []
  const pick = picks[lead] ?? picks[0]
  if (!suggestions || !pick) return null
  const others = picks.filter((item) => item !== pick)
  return <section className="show-album show-album-prompt stage-surface" aria-labelledby={id}>
    <button type="button" className="show-album-close" aria-label="Close" onClick={onClose}><X size={18} aria-hidden="true" /></button>
    <h2 id={id} className="show-album-lead">{page.data?.feeling === 'high' ? 'Hear this next' : 'Try something different'}</h2>
    <PickCue key={pick.album.id} pick={pick} suggestions={suggestions} onDone={onClose}
      title={<AlbumTitle album={pick.album} id={`${id}-album`} as="h3" />} />
    {others.length ? <ul className="show-album-others" aria-label="Other albums">
      {others.map((item) => <li key={item.album.id}><button type="button" onClick={() => setLead(picks.indexOf(item))}>
        <Cover album={item.album} size={120} />
        <span><strong>{item.album.title}</strong><small>{item.album.artist}</small><small>{reason(item)}</small></span>
      </button></li>)}
    </ul> : null}
  </section>
}

/** Appears once, right after they rate a show. Closing it keeps the album in Up next. */
export function AlbumPrompt({ concertId, onClose }: { concertId: string; onClose: () => void }) {
  const suggestions = useAlbumSuggestions()
  const page = useShowAlbum(suggestions?.scope, concertId)
  const answer = useAlbumAnswer(suggestions?.scope ?? '')
  const id = useId()
  const entry = page.data?.entry
  // The rating reaches the server a moment after it is saved here.
  const unscored = Boolean(entry) && entry!.show_score == null
  const { refetch } = page
  useEffect(() => {
    if (!unscored) return
    const timer = window.setInterval(() => void refetch(), 3000)
    const stop = window.setTimeout(onClose, 45_000)
    return () => { window.clearInterval(timer); window.clearTimeout(stop) }
  }, [unscored, refetch, onClose])
  if (!suggestions || !entry || entry.show_score == null) return null
  // A show they didn't enjoy is not the moment to suggest its album.
  if (entry.show_score < 6 || entry.reviewed || entry.answer) return null
  return <section className="show-album show-album-prompt stage-surface" aria-labelledby={id}>
    <button type="button" className="show-album-close" aria-label="Close"
      onClick={() => { answer.mutate({ concertId, artist_key: entry.artist_key, album_id: entry.album.id, answer: 'seen' }); onClose() }}><X size={18} aria-hidden="true" /></button>
    <AlbumCue entry={entry} suggestions={suggestions} onDone={onClose} title={<AlbumTitle album={entry.album} id={id} />} />
  </section>
}

function UpNextDialog({ item, suggestions, onClose }: { item: ShowAlbumEntry | TastePick; suggestions: AlbumSuggestions; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    ref.current?.showModal()
    ref.current?.focus() // Not the close button, which phones would draw a ring around.
  }, [])
  return <dialog ref={ref} tabIndex={-1} className="show-album show-album-dialog stage-surface" aria-labelledby={id} onClose={onClose}
    onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
    <button type="button" className="show-album-close" aria-label="Close" onClick={() => ref.current?.close()}><X size={18} aria-hidden="true" /></button>
    {'kind' in item
      ? <PickCue pick={item} suggestions={suggestions} onDone={() => ref.current?.close()} title={<AlbumTitle album={item.album} id={id} />} />
      : <AlbumCue entry={item} suggestions={suggestions} onDone={() => ref.current?.close()} title={<AlbumTitle album={item.album} id={id} />} />}
  </dialog>
}

/** A festival can hold several albums. */
const entryKey = (entry: ShowAlbumEntry) => `${entry.concert_id}:${entry.artist_key}`

/** Up to six albums: some from their shows, the rest from what they like. */
export function UpNext() {
  const suggestions = useAlbumSuggestions()
  const page = useUpNext(suggestions?.scope)
  const [open, setOpen] = useState<string | number | null>(null)
  const [picking, setPicking] = useState(false)
  const rating = useConcertRating()
  const reason = useReason()
  if (!suggestions || !page.data?.enabled) return null
  const { entries, looking, picks, learning } = page.data
  const picker = picking ? <ArtistPickerDialog scope={suggestions.scope} onClose={() => setPicking(false)} /> : null
  if (!entries.length && !picks.length) return <><section className="show-album-up-next" aria-labelledby="up-next-title">
    <h3 id="up-next-title">Up next</h3>
    {looking ? <p className="show-album-looking" role="status">Finding albums from your shows…</p>
      : <><p className="show-album-looking">Pick a few artists and Encore suggests albums to start with.</p>
        <button type="button" className="show-album-main" onClick={() => setPicking(true)}>Pick artists</button></>}
  </section>{picker}</>
  const selected = entries.find((entry) => entryKey(entry) === open) ?? picks.find((pick) => pick.album.id === open)
  return <><section className="show-album-up-next" aria-labelledby="up-next-title">
    <header>
      <h3 id="up-next-title">Up next</h3>
      <p><button type="button" className="show-album-quiet" onClick={() => setPicking(true)}>{learning ? 'Pick artists you like' : 'Your artists'}</button>
        <a className="show-album-quiet" href="/?view=taste">Your taste</a></p>
    </header>
    <ul>
      {entries.map((entry) => <li key={entryKey(entry)}>
        <button type="button" onClick={() => setOpen(entryKey(entry))}>
          <Cover album={entry.album} size={320} />
          <strong>{entry.album.title}</strong>
          <span>{entry.album.artist}</span>
          <small>
            {entry.answer === 'saved' ? <><Bookmark size={12} aria-hidden="true" />Saved</>
              : entry.when === 'before' ? `Show on ${stageDate(entry.date)}`
                : entry.show_score != null ? `You gave the show ${rating.format(entry.show_score)}` : `Seen ${stageDate(entry.date)}`}
          </small>
        </button>
      </li>)}
      {picks.map((pick) => <li key={pick.album.id}>
        <button type="button" onClick={() => setOpen(pick.album.id)}>
          <Cover album={pick.album} size={320} />
          <strong>{pick.album.title}</strong>
          <span>{pick.album.artist}</span>
          <small>{pick.answer === 'saved' ? <><Bookmark size={12} aria-hidden="true" />Saved</> : reason(pick)}</small>
        </button>
      </li>)}
    </ul>
  </section>
    {selected ? <UpNextDialog key={open} item={selected} suggestions={suggestions} onClose={() => setOpen(null)} /> : null}
    {picker}
  </>
}

function AlbumPicker({ concertId, artist, artistKey, current, suggestions, onClose }: {
  concertId: string
  artist: string
  /** Which act this is for, at a festival. */
  artistKey?: string
  current?: number
  suggestions: AlbumSuggestions
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  const [query, setQuery] = useState('')
  const [asked, setAsked] = useState('')
  const answer = useAlbumAnswer(suggestions.scope)
  const path = `/show-albums/${concertId}`
  const own = useQuery({
    queryKey: [...showAlbumsKey(suggestions.scope), 'choices', concertId, artistKey],
    queryFn: () => previewRequest<{ albums: CatalogAlbum[] }>(suggestions.scope, `${path}/choices${artistKey ? `?artist=${encodeURIComponent(artistKey)}` : ''}`),
  })
  const found = useQuery({
    queryKey: [...showAlbumsKey(suggestions.scope), 'search', concertId, asked],
    enabled: asked.length > 1,
    queryFn: () => previewRequest<{ albums: CatalogAlbum[] }>(suggestions.scope, `${path}/search?q=${encodeURIComponent(asked)}`),
  })
  useEffect(() => { ref.current?.showModal() }, [])
  const list = asked ? found : own
  const pick = async (album: CatalogAlbum) => {
    try {
      await answer.mutateAsync({ concertId, artist_key: artistKey, album_id: album.id, corrected: true })
      ref.current?.close()
    } catch { /* The message below says what went wrong. */ }
  }
  return <dialog ref={ref} className="show-album-dialog show-album-picker stage-surface" aria-labelledby={id}
    onClose={(event) => { event.stopPropagation(); onClose() }} onCancel={(event) => event.stopPropagation()}
    onClick={(event) => { event.stopPropagation(); if (event.target === event.currentTarget) event.currentTarget.close() }}>
    <button type="button" className="show-album-close" aria-label="Close" onClick={() => ref.current?.close()}><X size={18} aria-hidden="true" /></button>
    <h2 id={id} className="show-album-title">Which album?</h2>
    <form role="search" onSubmit={(event) => { event.preventDefault(); setAsked(query.trim()) }}>
      <label className="sr-only" htmlFor={`${id}-q`}>Search all albums</label>
      <input id={`${id}-q`} type="search" value={query} maxLength={160} placeholder="Search all albums" autoComplete="off"
        onChange={(event) => { setQuery(event.target.value); if (!event.target.value) setAsked('') }} />
      <button type="submit" className="show-album-quiet" aria-label="Search"><Search size={17} aria-hidden="true" /></button>
    </form>
    {list.isLoading ? <p role="status">{asked ? 'Searching…' : 'Loading albums…'}</p>
      : list.error || answer.error ? <p className="show-album-error" role="alert">{errorText(answer.error ?? list.error)}</p>
        : list.data?.albums.length ? null
          : <p role="status">{asked ? 'No matching albums.' : artist ? `No albums listed for ${artist}. Search instead.` : 'Search for the album.'}</p>}
    <ul>
      {list.data?.albums.map((album) => <li key={album.id}>
        <button type="button" aria-pressed={album.id === current} disabled={answer.isPending} onClick={() => void pick(album)}>
          <Cover album={album} size={120} />
          <span><strong>{album.title}</strong><small>{album.artist}{releaseYear(album)}</small></span>
          {album.id === current ? <Check size={17} aria-hidden="true" /> : null}
        </button>
      </li>)}
    </ul>
  </dialog>
}
