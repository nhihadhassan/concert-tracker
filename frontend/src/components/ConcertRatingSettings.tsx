import { useContext, useState, type ReactNode } from 'react'
import { ConcertRatingContext, defaultConcertRatingPreferences, type ConcertRatingPreferences } from '../hooks/useConcertRating'
import { concertRatingScale, concertRatingVerdict, positiveConcertRating } from '../lib/concertRating'
import './ConcertRatingSettings.css'

const scaleOptions = [{ value: 100, label: 'Out of 100' }, { value: 10, label: 'Out of 10' }, { value: 5, label: '5 stars' }] as const

export function ConcertRatingProvider({ memberId, children }: { memberId: string; children: ReactNode }) {
  const key = `encore-concert-rating:${memberId}`
  const [preferences, setPreferences] = useState<ConcertRatingPreferences>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
      const scale = scaleOptions.find((option) => option.value === saved?.scale)?.value ?? defaultConcertRatingPreferences.scale
      return { scale, showGuide: saved?.showGuide === true }
    } catch {
      return defaultConcertRatingPreferences
    }
  })

  const changePreferences = (value: ConcertRatingPreferences) => {
    setPreferences(value)
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      // Keep the selection active for this session when browser storage is unavailable.
    }
  }

  return <ConcertRatingContext.Provider value={{ preferences, changePreferences }}>
    {children}
  </ConcertRatingContext.Provider>
}

export function ConcertRatingVerdict({ score }: { score: number }) {
  const verdict = concertRatingVerdict(score)
  return <span className="concert-rating-verdict" data-verdict={verdict}>{verdict}</span>
}

export function ConcertRatingSettings() {
  const context = useContext(ConcertRatingContext)
  if (!context) throw new Error('Settings requires concert rating preferences.')
  const { preferences, changePreferences } = context
  const rating = concertRatingScale(preferences.scale)
  return <main className="feature-shell encore-settings">
    <h1 data-view-heading tabIndex={-1}>Settings</h1>
    <fieldset>
      <legend>Concert rating scale</legend>
      <div className="encore-scale-options">
        {scaleOptions.map(({ value, label }) => (
          <label key={value}>
            <input type="radio" name="concert-rating-scale" checked={preferences.scale === value}
              onChange={() => changePreferences({ ...preferences, scale: value })} />
            <span><strong>{label}</strong><small aria-hidden="true">{concertRatingScale(value).full(8.5)}</small></span>
          </label>
        ))}
      </div>
    </fieldset>
    <div className="encore-rating-guide">
      <label>
        <input type="checkbox" checked={preferences.showGuide} aria-describedby="rating-guide-description"
          onChange={(event) => changePreferences({ ...preferences, showGuide: event.target.checked })} />
        <strong>Show rating guide</strong>
      </label>
      <p id="rating-guide-description">Positive at {rating.full(positiveConcertRating)} or higher. Negative below that score.</p>
    </div>
    <p className="encore-settings-note">Saved in this browser.</p>
  </main>
}
