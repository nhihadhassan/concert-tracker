import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ChangeEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { disconnectSpotify, fetchSpotifyStatus } from '../../lib/api'
import { resizeArtwork } from '../../lib/artwork'
import { stageDate } from '../stage/stageDate'
import { jsonWrite } from './api'
import { ArtistPickerDialog } from './ArtistPicker'
import { summarizeListening, type ListeningSummary } from './listeningSummary'
import { StagePageHero } from './StageArtwork'
import { evidence, styleNames, useHideArtist, useTaste, useTasteChange, type Permission, type TastePage as Taste } from './taste'
import './showAlbum.css'
import './taste.css'

const PERMISSIONS: { name: Permission; label: string; detail: string }[] = [
  { name: 'suggestions', label: 'Suggest albums', detail: 'Uses your shows, scores, picks and listening summary, only for you.' },
  { name: 'offers', label: 'Tell me about shows', detail: 'A note on Home when an artist you scored 8.5 or higher is playing near you. No emails.' },
  { name: 'totals', label: 'Count me in group totals', detail: 'Such as how many members like an artist. Only groups of 50 or more, never your name, notes, seats or prices.' },
]
const lastChanged = (value: string | null) => value ? stageDate(value.slice(0, 10)) : null
const problem = (error: Error | null) => error ? <p className="taste-error" role="alert">{error.message}</p> : null

function Shares({ title, rows }: { title: string; rows: { label: string; share: number }[] }) {
  if (!rows.length) return null
  return <section className="taste-shares" aria-label={title}>
    <h2>{title}</h2>
    <ul>{rows.map((row) => <li key={row.label} style={{ '--share': row.share } as React.CSSProperties}>
      <span>{row.label}</span><b>{Math.round(row.share * 100)}%</b>
    </li>)}</ul>
  </section>
}

/** For anyone who connected Spotify before the upload replaced it. */
function OldConnection({ scope }: { scope: string }) {
  const client = useQueryClient()
  const key = ['spotify-status', scope]
  const status = useQuery({ queryKey: key, queryFn: fetchSpotifyStatus, staleTime: Infinity, retry: false })
  const [error, setError] = useState<Error | null>(null)
  if (!status.data?.connected) return null
  return <div>
    <p>Encore no longer reads your Spotify account. Your old connection is still saved.</p>
    <div className="taste-actions"><button type="button" onClick={() => {
      disconnectSpotify().then((next) => client.setQueryData(key, next), setError)
    }}>Remove the connection</button></div>
    {problem(error)}
  </div>
}

function Listening({ scope, summary }: { scope: string; summary: Taste['listening'] }) {
  const save = useTasteChange<ListeningSummary>(scope, (body) => ['/taste/listening', jsonWrite('PUT', body)])
  const remove = useTasteChange(scope, () => ['/taste/listening', { method: 'DELETE' }])
  const [state, setState] = useState<{ reading?: boolean; error?: string }>({})
  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...event.currentTarget.files ?? []]
    event.currentTarget.value = ''
    if (!files.length) return
    setState({ reading: true })
    try {
      await save.mutateAsync(await summarizeListening(files))
      setState({})
    } catch (reason) {
      setState({ error: reason instanceof Error ? reason.message : 'That file couldn’t be read.' })
    }
  }
  return <section aria-labelledby="taste-listening">
    <h2 id="taste-listening">Listening history</h2>
    {summary ? <p>{summary.artists} artists and {summary.albums} albums{summary.first_day && summary.last_day ? `, ${stageDate(summary.first_day)} to ${stageDate(summary.last_day)}` : ''}. Added {lastChanged(summary.added_at)}.</p>
      : <p>Optional. Ask Spotify for your <a href="https://www.spotify.com/account/privacy/" target="_blank" rel="noreferrer">extended streaming history</a>, unzip it when it arrives, then choose the JSON files here.</p>}
    <p>The files are read on this device and never sent. Encore keeps only your top artists and albums, with plays, skips, minutes and the last date.</p>
    <div className="taste-actions">
      <label className="taste-file">{summary ? 'Replace files' : 'Choose files'}
        <input type="file" accept=".json,application/json" multiple disabled={state.reading} onChange={(event) => void choose(event)} /></label>
      {summary ? <button type="button" disabled={remove.isPending} onClick={() => remove.mutate()}>Delete summary</button> : null}
    </div>
    {state.reading ? <p role="status">Reading your files…</p> : null}
    {state.error ? <p className="taste-error" role="alert">{state.error}</p> : problem(remove.error)}
    <OldConnection scope={scope} />
  </section>
}

function Permissions({ scope, settings }: { scope: string; settings: Taste['settings'] }) {
  const change = useTasteChange<Partial<Record<Permission, boolean>>>(scope, (body) => ['/taste/settings', jsonWrite('PUT', body)])
  return <section aria-labelledby="taste-permissions">
    <h2 id="taste-permissions">Your choices</h2>
    <ul className="taste-switches">{PERMISSIONS.map(({ name, label, detail }) => <li key={name}>
      <label><span><strong>{label}</strong><small>{detail}</small>
        {settings[`${name}_at`] ? <small>Turned {settings[name] ? 'on' : 'off'} {lastChanged(settings[`${name}_at`])}</small> : null}</span>
        <input type="checkbox" role="switch" checked={settings[name]} disabled={change.isPending}
          onChange={(event) => change.mutate({ [name]: event.target.checked })} /></label>
    </li>)}</ul>
    {problem(change.error)}
  </section>
}

function StartOver({ scope }: { scope: string }) {
  const reset = useTasteChange(scope, () => ['/taste/start-over', { method: 'POST' }])
  const [asking, setAsking] = useState(false)
  return <section aria-labelledby="taste-reset">
    <h2 id="taste-reset">Start over</h2>
    <p>Clears your picks, removed artists, answers and listening summary. Your shows and reviews stay in your library, but only new or edited ones count from then on.</p>
    <div className="taste-actions">
      {asking ? <><button type="button" className="taste-danger" disabled={reset.isPending} onClick={() => reset.mutate(undefined, { onSuccess: () => setAsking(false) })}>Yes, start over</button>
        <button type="button" onClick={() => setAsking(false)}>Keep my taste</button></>
        : <button type="button" onClick={() => setAsking(true)}>Start over</button>}
    </div>
    {problem(reset.error)}
  </section>
}

function Page({ scope, taste }: { scope: string; taste: Taste }) {
  const hide = useHideArtist(scope)
  const [picking, setPicking] = useState(false)
  const pickButton = (label: string) => <button type="button" className="taste-pick" onClick={() => setPicking(true)}>{label}</button>
  const { artists } = taste
  let intro: ReactNode = null
  if (!artists.length) intro = <><p>Nothing here yet. Rate a show or an album, or pick a few artists.</p>{pickButton('Pick artists')}</>
  else if (taste.learning) intro = <><p>Still learning. A few more scores will sharpen this.</p>{pickButton('Pick artists')}</>
  else intro = pickButton('Edit your artists')
  return <>
    <StagePageHero label="Your taste" image={artists[0]?.cover ? resizeArtwork(artists[0].cover, 1000) : null}>{intro}</StagePageHero>
    {artists.length ? <section aria-labelledby="taste-artists">
      <h2 id="taste-artists">Top artists</h2>
      <ol className="taste-artists">{artists.map((artist) => <li key={artist.key}>
        {artist.cover ? <img src={resizeArtwork(artist.cover, 200)} alt="" width={96} height={96} loading="lazy" /> : <i aria-hidden="true">{artist.artist.slice(0, 1)}</i>}
        <div><strong>{artist.artist}</strong><span>{evidence(artist)}</span></div>
        <button type="button" aria-label={`Remove ${artist.artist}`} title="Remove" disabled={hide.isPending}
          onClick={() => hide.mutate({ artist: artist.artist, hidden: true })}><X size={18} aria-hidden="true" /></button>
      </li>)}</ol>
      {problem(hide.error)}
    </section> : null}
    {taste.styles.length ? <div className="taste-columns">
      <Shares title="Styles" rows={taste.styles.map(({ style, share }) => ({ label: styleNames[style] ?? 'Other', share }))} />
      <Shares title="Decades" rows={taste.decades.map(({ decade, share }) => ({ label: `${decade}s`, share }))} />
    </div> : null}
    {taste.hidden.length ? <section aria-labelledby="taste-hidden">
      <h2 id="taste-hidden">Removed artists</h2>
      <p>Never suggested, and left out of Discover.</p>
      <ul className="taste-hidden">{taste.hidden.map((artist) => <li key={artist}><span>{artist}</span>
        <button type="button" aria-label={`Allow ${artist} again`} disabled={hide.isPending} onClick={() => hide.mutate({ artist, hidden: false })}>Allow again</button></li>)}</ul>
    </section> : null}
    <Permissions scope={scope} settings={taste.settings} />
    <Listening scope={scope} summary={taste.listening} />
    <StartOver scope={scope} />
    {picking ? <ArtistPickerDialog scope={scope} onClose={() => setPicking(false)} /> : null}
  </>
}

/** What Encore thinks they like, the evidence for it, and every control over it. */
export function TastePage({ scope }: { scope: string }) {
  const taste = useTaste(scope)
  return <main className="encore-preview encore-taste">
    {taste.data ? <Page scope={scope} taste={taste.data} /> : <StagePageHero label="Your taste">
      {taste.error ? <p role="alert">{taste.error.message}</p> : <p role="status">Loading your taste…</p>}</StagePageHero>}
  </main>
}
