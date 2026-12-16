import { concertRatingTier } from '../lib/concertRating'
import './ConcertRatingBadge.css'

export function ConcertRatingBadge({ score }: { score: number }) {
  const tier = concertRatingTier(score)
  return <span className="concert-rating-badge" data-tier={tier.id}>
    <span className="concert-rating-lights" aria-hidden="true">
      <i className="concert-rating-light" />
      <i className="concert-rating-light concert-rating-light-secondary" />
    </span>
    <span className="concert-rating-badge-label">{tier.label}</span>
  </span>
}
