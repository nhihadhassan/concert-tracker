import { useEffect, useState } from 'react'
import { useConcertRating } from '../hooks/useConcertRating'
import { calculateConcertRating, type ConcertScoreComponents } from '../lib/api'
import { ConcertRatingBadge } from './ConcertRatingBadge'

export interface ConcertRatingDraft {
  manual: number | null
  components: ConcertScoreComponents
  invalid: boolean
}

export function ConcertRatingPreview({ draft, initialScore }: {
  draft: ConcertRatingDraft | null
  initialScore: number | null
}) {
  const rating = useConcertRating()
  const [result, setResult] = useState<{ scores: ConcertScoreComponents; score: number | null; error: boolean } | null>(null)
  const scores = draft && !draft.invalid && draft.manual === null &&
    Object.values(draft.components).some((score) => score !== null) ? draft.components : null

  useEffect(() => {
    if (!scores) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void calculateConcertRating(scores, controller.signal).then((score) => {
        if (!controller.signal.aborted) setResult({ scores, score, error: false })
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ scores, score: null, error: true })
      })
    }, 200)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [scores])

  const currentResult = result?.scores === scores ? result : null
  const score = draft ? draft.invalid ? null : draft.manual ?? currentResult?.score ?? null : initialScore
  const message = draft?.invalid ? 'Enter a valid score.'
    : currentResult?.error ? 'Preview unavailable.'
      : scores && !currentResult ? 'Calculating…' : 'Enter a score to preview.'
  return <output className="concert-rating-preview" aria-label="Final rating preview">
    <span>Final rating preview</span>
    {score === null ? <small>{message}</small> : <span className="concert-rating-preview-value">
      <strong>{rating.full(score)}</strong>
      <ConcertRatingBadge score={score} />
    </span>}
  </output>
}
