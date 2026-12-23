import { useContext, useState, type ReactNode } from 'react'
import { ConcertRatingContext, defaultConcertRatingPreferences, type ConcertRatingPreferences } from '../hooks/useConcertRating'
import { concertRatingScale, concertRatingTiers } from '../lib/concertRating'
import { ConcertRatingBadge } from './ConcertRatingBadge'
import './ConcertRatingSettings.css'

const scaleOptions = [{ value: 100, label: 'Out of 100' }, { value: 10, label: 'Out of 10' }, { value: 5, label: '5 stars' }] as const

export function ConcertRatingProvider({ memberId, children }: { memberId: string; children: ReactNode }) {
  const key = `encore-concert-rating:${memberId}`
  const [preferences, setPreferences] = useState<ConcertRatingPreferences>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
      const scale = scaleOptions.find((option) => option.value === saved?.scale)?.value ?? defaultConcertRatingPreferences.scale
      // Saves from before the guide was on by default hold `showGuide`, which was off without being chosen.
      return { scale, showGuide: saved?.guide !== false }
    } catch {
      return defaultConcertRatingPreferences
    }
  })

  const changePreferences = (value: ConcertRatingPreferences) => {
    setPreferences(value)
    try {
      localStorage.setItem(key, JSON.stringify({ scale: value.scale, guide: value.showGuide }))
    } catch {
      // Keep the selection active for this session when browser storage is unavailable.
    }
  }

  return <ConcertRatingContext.Provider value={{ preferences, changePreferences }}>
    {children}
  </ConcertRatingContext.Provider>
}

export function ConcertRatingSettings({ children }: { children?: ReactNode }) {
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
      <p id="rating-guide-description">Stage lights mark each tier on concert scores.</p>
      {preferences.showGuide && <dl className="encore-rating-tiers">
        {concertRatingTiers.map((tier, index) => <div key={tier.id}>
          <dt><ConcertRatingBadge score={tier.minimum} /></dt>
          <dd>{index === 0 ? `Below ${rating.full(concertRatingTiers[1].minimum)}`
            : index === concertRatingTiers.length - 1 ? `${rating.full(tier.minimum)} and up`
              : `${rating.full(tier.minimum)} to below ${rating.full(concertRatingTiers[index + 1].minimum)}`}</dd>
        </div>)}
      </dl>}
    </div>
    <p className="encore-settings-note">Saved in this browser.</p>
    {children}
  </main>
}
