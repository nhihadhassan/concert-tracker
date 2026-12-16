import { createContext, useContext } from 'react'
import { concertRatingScale, type ConcertRatingScale } from '../lib/concertRating'

export interface ConcertRatingPreferences {
  scale: ConcertRatingScale
  showGuide: boolean
}

export const defaultConcertRatingPreferences: ConcertRatingPreferences = { scale: 100, showGuide: false }
export const ConcertRatingContext = createContext<{
  preferences: ConcertRatingPreferences
  changePreferences: (preferences: ConcertRatingPreferences) => void
} | null>(null)

export function useConcertRating() {
  const preferences = useContext(ConcertRatingContext)?.preferences ?? defaultConcertRatingPreferences
  return { ...concertRatingScale(preferences.scale), showGuide: preferences.showGuide }
}
