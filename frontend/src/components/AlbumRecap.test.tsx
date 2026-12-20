import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Album, AlbumReview } from '../types'
import { buildAlbumRecaps } from '../lib/albumRecap'
import { AlbumRecap } from './AlbumRecap'

function album(title: string, review: Partial<AlbumReview> = {}): Album {
  return {
    id: title, spotify_album_id: title, title, artist: 'Artist', album_type: 'album',
    release_date: null, release_date_precision: null, image_url: null, spotify_url: null,
    label: null, genres: [], total_tracks: 0, duration_ms: 0, row_version: 1, tracks: [],
    reviews: [{
      id: `review-${title}`, reviewer_user_id: 'me', reviewer_name: 'Member', row_version: 1,
      status: 'published', overall_score: 8, review_markdown: 'Personal review text',
      published_at: '2026-05-09T12:00:00Z', updated_at: '2026-05-09T12:00:00Z', track_reviews: [],
      ...review,
    }],
  }
}

it('groups and caps the ranked albums while ignoring drafts, unscored albums and other members', () => {
  const ranked = [5, 2, 9, 4, 6, 7].map((score) => album(`Album ${score}`, { overall_score: score }))
  const recaps = buildAlbumRecaps([
    ...ranked,
    album('Private draft', { status: 'draft', overall_score: 10 }),
    album('Other member', { reviewer_user_id: 'other', overall_score: 10 }),
    album('Unscored album', { overall_score: null }),
    album('Prior year', { published_at: '2025-10-09T12:00:00Z', overall_score: 0 }),
  ], 'me')

  expect(recaps.map(({ year, count }) => ({ year, count }))).toEqual([
    { year: 2026, count: 6 }, { year: 2025, count: 1 },
  ])
  expect(recaps[0].top.map(({ score }) => score)).toEqual([9, 7, 6, 5, 4])
  expect(recaps[1].top[0].score).toBe(0)
})

it('copies only the visible recap fields for the selected year', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

  try {
    render(<AlbumRecap albums={[
      album('Current album'),
      album('Previous album', { published_at: '2025-10-09T12:00:00Z' }),
    ]} memberId="me" />)

    fireEvent.click(screen.getByText('Album recap', { selector: 'summary' }))
    fireEvent.click(screen.getByRole('button', { name: 'Year' }))
    fireEvent.click(screen.getByRole('option', { name: '2025' }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy recap' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Recap copied.'))
    expect(writeText).toHaveBeenCalledWith('2025 album recap\n1 album rated\n\nArtist — Previous album · 8/10')
  } finally {
    if (previous) Object.defineProperty(navigator, 'clipboard', previous)
    else Reflect.deleteProperty(navigator, 'clipboard')
  }
})
