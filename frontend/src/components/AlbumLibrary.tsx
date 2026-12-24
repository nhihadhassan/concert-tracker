import { useState, type ReactNode } from 'react'
import './stage/stage.css'
import { MotionToggle } from './cinematic/CinematicMotion'
import { Tilt } from './stage/Tilt'
import { useCinematicMotion } from '../hooks/useCinematicMotion'
import { RecordRoom } from './cinematic/RecordRoom'
import { Disc3, Plus, Search } from 'lucide-react'
import type { Album } from '../types'
import { AlbumRecap } from './AlbumRecap'
import { UpNext } from './encore/ShowAlbum'

interface AlbumLibraryProps {
  albums: Album[]
  currentUserId: string
  error: string
  loading: boolean
  onAdd: () => void
  onOpen: (album: Album) => void
  switcher?: ReactNode
}

const albumYear = (value: string | null) => value?.slice(0, 4) || 'Date unknown'

export function AlbumLibrary({
  albums,
  currentUserId,
  error,
  loading,
  onAdd,
  onOpen,
  switcher,
}: AlbumLibraryProps) {
  const [view, setView] = useState<'posters' | 'shelf'>(() => {
    try { return sessionStorage.getItem('encore-album-view') === 'shelf' ? 'shelf' : 'posters' } catch { return 'posters' }
  })
  const changeView = (next: 'posters' | 'shelf') => {
    setView(next)
    try { sessionStorage.setItem('encore-album-view', next) } catch { /* Storage is optional. */ }
  }
  const { disabled } = useCinematicMotion()
  const mine = (album: Album) => album.reviews.find((row) => row.reviewer_user_id === currentUserId)
  const reviewed = albums.filter((album) => mine(album)).length

  return (
    <main className="stage-page stage-albums" data-motion={disabled ? 'off' : 'on'}>
      <div className="stage-toolbar">
        {switcher}
        <MotionToggle />
      </div>
      <section className="stage-archive" aria-labelledby="album-archive-title">
        <h1 className="sr-only" data-view-heading tabIndex={-1}>Album Journal</h1>
        <div className="stage-archive-head">
          <div>
            <span className="stage-eyebrow">{albums.length ? `${reviewed} of ${albums.length} reviewed` : 'Album reviews'}</span>
            <h2 id="album-archive-title">Your albums.</h2>
          </div>
          <button type="button" className="stage-replay-launch" onClick={onAdd}>
            <Plus size={15} aria-hidden="true" />Review an album
          </button>
        </div>

        {error ? (
          <div className="sync-error-banner" role="status">
            {error}
            <button type="button" onClick={onAdd}>Try Spotify search</button>
          </div>
        ) : null}

        {loading ? null : <UpNext />}

        {albums.length && !loading ? <div className="album-view-switch" role="group" aria-label="Album view">
          <button type="button" aria-pressed={view === 'posters'} onClick={() => changeView('posters')}>Posters</button>
          <button type="button" aria-pressed={view === 'shelf'} onClick={() => changeView('shelf')}>Record room</button>
        </div> : null}

        {loading ? (
          <p role="status">Loading albums…</p>
        ) : !albums.length ? (
          <div className="stage-empty">
            <h3>No albums yet.</h3>
            <p>Find one on Spotify, then rate it track by track.</p>
            <button type="button" className="stage-action" onClick={onAdd}><Search size={17} aria-hidden="true" />Search Spotify</button>
          </div>
        ) : view === 'shelf' ? (
          <RecordRoom albums={albums} onOpen={onOpen} />
        ) : (
          <div className="stage-posters">
            {albums.map((album) => {
              const review = mine(album)
              const score = review?.overall_score
              return (
                <div className="stage-poster" key={album.id}>
                  {album.image_url ? <img className="stage-poster-glow" alt="" src={album.image_url} loading="lazy" /> : null}
                  <Tilt className="stage-poster-tilt">
                    <button type="button" className="stage-poster-open" id={`album-open-${album.id}`} aria-label={`Open ${album.title} by ${album.artist}`} onClick={() => onOpen(album)}>
                      <span className="stage-poster-image">
                        {album.image_url
                          ? <img src={album.image_url} alt="" loading="lazy" decoding="async" draggable={false} />
                          : <span className="stage-art-fallback"><Disc3 size={64} aria-hidden="true" /></span>}
                        <span className="stage-poster-shade" />
                        {score == null
                          ? <span className="stage-poster-status">{review ? (review.status === 'published' ? 'Reviewed' : 'Draft') : 'Not reviewed'}</span>
                          : <span className="stage-poster-rating">{score}<small className="stage-rating-unit">/10</small></span>}
                        <strong className="stage-poster-title">{album.title}</strong>
                      </span>
                      <span className="stage-poster-meta">
                        <span>{album.artist}</span>
                        <span>{albumYear(album.release_date)}{review?.status === 'draft' ? ' · Draft' : ''}</span>
                      </span>
                    </button>
                  </Tilt>
                </div>
              )
            })}
          </div>
        )}

        {!loading && !error ? <AlbumRecap albums={albums} memberId={currentUserId} /> : null}
      </section>
    </main>
  )
}
