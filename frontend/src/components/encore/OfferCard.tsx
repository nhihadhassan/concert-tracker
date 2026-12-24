import { useQuery } from '@tanstack/react-query'
import { useConcertRating } from '../../hooks/useConcertRating'
import { stageDate } from '../stage/stageDate'
import { discoverArtistLink } from './discovery'
import { previewRequest } from './api'
import { showAlbumsKey } from './showAlbums'
import type { OfferedShow } from './taste'
import './taste.css'

/** An artist they scored highly is playing nearby. Only for people who turned this on. */
export function OfferCard({ scope }: { scope: string }) {
  const rating = useConcertRating()
  const offers = useQuery({
    queryKey: [...showAlbumsKey(scope), 'offers'],
    queryFn: () => previewRequest<{ enabled: boolean; shows: OfferedShow[] }>(scope, '/taste/offers'),
    staleTime: 15 * 60_000,
    retry: false,
  })
  const show = offers.data?.shows?.[0]
  if (!show) return null
  return <section className="offer-card" aria-labelledby="offer-title">
    <h2 id="offer-title">{show.artist} is playing {show.city ?? 'near you'}</h2>
    <p>{stageDate(show.date)} at {show.venue}. You gave {show.from_show ? `them ${rating.format(show.score)} live` : `one of their albums ${show.score}/10`}.</p>
    <p><a href={discoverArtistLink(show.artist)}>See the show</a> · <a href="/?view=taste">Turn these off</a></p>
  </section>
}
