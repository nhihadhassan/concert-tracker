import { useState } from 'react'
import type { Album, Concert } from '../../types'
import { useListens } from './api'
import { HistoryImport } from './HistoryImport'
import { PosterLink, StagePageHero } from './StageArtwork'
import { Stub } from './Stub'
import { formatConcertRating100 } from '../../lib/concertRating'

export function Diary({
  scope,
  albums,
  concerts,
  memberId,
  importing,
  onAddConcert,
  onFindAlbum,
  loadingAlbums,
}: {
  scope: string
  albums: Album[]
  concerts: Concert[]
  memberId: string
  importing?: boolean
  onAddConcert: () => void
  onFindAlbum: () => void
  loadingAlbums: boolean
}) {
  const [view, setView] = useState<'concerts' | 'albums'>('concerts')
  const [filter, setFilter] = useState('')
  const listens = useListens(scope)
  const term = filter.trim().toLowerCase()
  const attended = concerts.filter(
    (row) => row.status === 'Attended' && `${row.artist} ${row.venue}`.toLowerCase().includes(term),
  )
  const upcoming = concerts.filter(
    (row) => row.status === 'Want to Go' && `${row.artist} ${row.venue}`.toLowerCase().includes(term),
  )
  const albumHistory = albums
    .filter((row) => `${row.artist} ${row.title}`.toLowerCase().includes(term))
    .flatMap((album) => {
      const review = album.reviews.find((row) => row.reviewer_user_id === memberId)
      const dates = listens.data?.filter((row) => row.album_id === album.id) ?? []
      if (!dates.length && !review) return []
      return [
        { album, review, dates, date: dates[0]?.listened_on ?? review?.updated_at.slice(0, 10) ?? '' },
      ]
    })
    .sort((left, right) => right.date.localeCompare(left.date))
  return (
    <main className="encore-preview encore-diary">
      <StagePageHero
        label="Diary"
        image={
          view === 'albums'
            ? albumHistory.find(({ album }) => album.image_url)?.album.image_url
            : attended.find((row) => row.image)?.image
        }
      >
        <details className="diary-more">
          <summary aria-label="More views">•••</summary>
          <a href="/">Stage archive</a>
          <a href="/?view=classic">Classic</a>
        </details>
      </StagePageHero>
      <div className="diary-tools">
        <div className="diary-switch" role="group" aria-label="Diary sections">
          <button type="button" aria-pressed={view === 'concerts'} onClick={() => setView('concerts')}>
            Concerts
          </button>
          <button type="button" aria-pressed={view === 'albums'} onClick={() => setView('albums')}>
            Albums
          </button>
        </div>
        <input type="search" aria-label="Filter diary" placeholder="Search artist or venue"
          value={filter} onChange={(event) => setFilter(event.target.value)} />
      </div>
      {view === 'concerts' ? (
        <>
          <section>
            <header>
              <h2>Coming up</h2>
              <a href="/?view=discover">Find shows</a>
            </header>
            {upcoming.length ? (
              <div className="stub-stack">
                {[...upcoming]
                  .sort((a, b) => a.date.localeCompare(b.date))
                  .map((row) => (
                    <Stub key={row.id} href={`/?concert=${row.id}`} title={row.artist}
                      meta={`${row.venue} · ${row.date}`} image={row.image} />
                  ))}
              </div>
            ) : (
              <div className="encore-empty"><p>{term ? 'No matching plans.' : 'No plans yet. Your plans stay private.'}</p></div>
            )}
          </section>
          <section>
            <header>
              <h2>Been there</h2>
            </header>
            {attended.length ? (
              <div className="stub-stack">
                {[...attended]
                  .sort((a, b) => b.date.localeCompare(a.date))
                  .map((row) => (
                    <Stub key={row.id} href={`/?concert=${row.id}`} title={row.artist}
                      meta={`${row.venue} · ${row.date}`} image={row.image}
                      note={row.personal_rating == null ? undefined : `${formatConcertRating100(row.personal_rating)}/100`} />
                  ))}
              </div>
            ) : term ? (
              <p>No matching attended concerts.</p>
            ) : (
              <div className="stub-stack">
                <Stub title="Your first stub" meta="Artist, venue, date and your rating." />
                <span className="stub-ghost" aria-hidden="true" />
                <span className="stub-ghost" aria-hidden="true" />
              </div>
            )}
            <div className="diary-add encore-pills">
              <button type="button" className="button button-primary" onClick={onAddConcert}>
                Log a concert
              </button>
              <a href="/?view=diary&import=1#import-history">Import history</a>
            </div>
          </section>
          {importing ? (
            <section id="import-history">
              <HistoryImport scope={scope} />
            </section>
          ) : null}
        </>
      ) : (
        <section>
          <header>
            <h2>Albums</h2>
            <button type="button" className="button button-secondary" onClick={onFindAlbum}>
              Find album
            </button>
            <a href="/?view=albums">Album shelf</a>
          </header>
          {loadingAlbums || listens.isPending ? <p role="status">Loading albums…</p> : null}
          {listens.error ? <p role="alert">{listens.error.message}</p> : null}
          {!loadingAlbums && !listens.isPending && !albumHistory.length ? (
            <p>No album listens or reviews.</p>
          ) : null}
          <div className="encore-poster-grid">
            {albumHistory.map(({ album, dates, review }) => (
              <article className="encore-diary-album" key={album.id}>
                <PosterLink
                  kind="album"
                  title={album.title}
                  subtitle={album.artist}
                  image={album.image_url}
                  href={`/?album=${album.id}`}
                  score={review?.overall_score == null ? undefined : `${review.overall_score}/10`}
                />
                <dl>
                  {dates.length ? (
                    <div>
                      <dt>Listened</dt>
                      <dd>{dates.map((item) => item.listened_on).join(', ')}</dd>
                    </div>
                  ) : null}
                  {album.release_date ? (
                    <div>
                      <dt>Released</dt>
                      <dd>{album.release_date}</dd>
                    </div>
                  ) : null}
                  {review ? (
                    <div>
                      <dt>{review.published_at ? 'Reviewed' : 'Draft'}</dt>
                      <dd>{(review.published_at ?? review.updated_at).slice(0, 10)}</dd>
                    </div>
                  ) : null}
                </dl>
              </article>
            ))}
          </div>
        </section>
      )}
    </main>
  )
}
