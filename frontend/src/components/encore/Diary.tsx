import { useState } from 'react'
import type { Album, Concert } from '../../types'
import { useListens } from './api'
import { HistoryImport } from './HistoryImport'
import { PosterLink, StagePageHero } from './StageArtwork'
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
    <main className="encore-preview">
      <StagePageHero
        label="Diary"
        image={
          view === 'albums'
            ? albumHistory.find(({ album }) => album.image_url)?.album.image_url
            : attended.find((row) => row.image)?.image
        }
      >
        <a href="/">Stage archive</a>
        <a href="/?view=classic">Classic</a>
      </StagePageHero>
      <div className="encore-actions" aria-label="Diary sections">
        <button type="button" aria-pressed={view === 'concerts'} onClick={() => setView('concerts')}>
          Concerts
        </button>
        <button type="button" aria-pressed={view === 'albums'} onClick={() => setView('albums')}>
          Albums
        </button>
        <label>
          Filter diary
          <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} />
        </label>
      </div>
      {view === 'concerts' ? (
        <>
          <section>
            <header>
              <h2>Attended</h2>
              <button type="button" className="button button-secondary" onClick={onAddConcert}>
                Log a concert
              </button>
              <a href="/?view=diary&import=1#import-history">Import concert history</a>
            </header>
            {attended.length ? (
              <div className="encore-poster-grid">
                {[...attended]
                  .sort((a, b) => b.date.localeCompare(a.date))
                  .map((row) => (
                    <PosterLink
                      key={row.id}
                      href={`/?concert=${row.id}`}
                      image={row.image}
                      title={row.artist}
                      subtitle={`${row.venue} · ${row.date}`}
                      score={
                        row.personal_rating == null
                          ? undefined
                          : `${formatConcertRating100(row.personal_rating)}/100`
                      }
                    />
                  ))}
              </div>
            ) : (
              <p>No matching attended concerts.</p>
            )}
          </section>
          <section>
            <header>
              <h2>Private plans</h2>
              <a href="/?view=discover">Discover concerts</a>
            </header>
            {upcoming.length ? (
              <div className="encore-poster-grid">
                {[...upcoming]
                  .sort((a, b) => a.date.localeCompare(b.date))
                  .map((row) => (
                    <PosterLink
                      key={row.id}
                      href={`/?concert=${row.id}`}
                      image={row.image}
                      title={row.artist}
                      subtitle={`${row.venue} · ${row.date}`}
                      score={
                        row.personal_rating == null
                          ? undefined
                          : `${formatConcertRating100(row.personal_rating)}/100`
                      }
                    />
                  ))}
              </div>
            ) : (
              <p>No matching plans.</p>
            )}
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
