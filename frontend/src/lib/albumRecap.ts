import type { Album } from '../types'

export function buildAlbumRecaps(albums: Album[], memberId: string) {
  const byYear = new Map<number, { id: string; title: string; artist: string; score: number }[]>()
  for (const album of albums) {
    const review = album.reviews.find((item) =>
      item.reviewer_user_id === memberId && item.status === 'published',
    )
    if (review?.overall_score == null || !review.published_at) continue
    const year = new Date(review.published_at).getFullYear()
    if (!Number.isFinite(year)) continue
    const entries = byYear.get(year) ?? []
    entries.push({ id: album.id, title: album.title, artist: album.artist, score: review.overall_score })
    byYear.set(year, entries)
  }

  return [...byYear.entries()].sort(([left], [right]) => right - left).map(([year, entries]) => ({
    year,
    count: entries.length,
    top: entries.sort((left, right) =>
      right.score - left.score || left.artist.localeCompare(right.artist) || left.title.localeCompare(right.title),
    ).slice(0, 5),
  }))
}
