/** Concert ratings are stored on a 10-point scale; the interface uses 100 points. */
export const formatConcertRating100 = (rating: number): string =>
  String(Math.round(rating * 1000) / 100)

export const toStoredConcertRating = (rating: number | null): number | null =>
  rating === null ? null : Math.round((rating / 10) * 100) / 100

export type ConcertRatingScale = 100 | 10 | 5

const showConcertRating = (value: number, digits: number) =>
  String(Math.round(value * 10 ** digits) / 10 ** digits)

export const concertRatingScale = (scale: ConcertRatingScale) => {
  const format = (rating: number) => scale === 100
    ? formatConcertRating100(rating)
    : showConcertRating(rating * scale / 10, 2)
  const suffix = scale === 5 ? ' ★' : `/${scale}`
  return {
    scale,
    format,
    suffix,
    step: scale === 5 ? '0.005' : scale === 10 ? '0.01' : '0.1',
    full: (rating: number) => format(rating) + suffix,
    compact: (rating: number) => scale === 100 ? format(rating) : format(rating) + suffix,
    accessible: (rating: number) => `${format(rating)} out of ${scale}${scale === 5 ? ' stars' : ''}`,
    inputValue: (rating: number | null | undefined) =>
      rating == null ? '' : showConcertRating(rating * scale / 10, scale === 5 ? 3 : 2),
    store: (rating: number | null) =>
      toStoredConcertRating(rating === null ? null : rating * 100 / scale),
  }
}

export const positiveConcertRating = 6
export const concertRatingVerdict = (rating: number) => rating >= positiveConcertRating ? 'Positive' : 'Negative'
