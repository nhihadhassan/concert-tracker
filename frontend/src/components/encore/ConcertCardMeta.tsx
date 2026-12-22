import { daysUntil, localDate } from '../../lib/localDate'
import { venueName } from './concertMetadata'

const compactDay = new Intl.DateTimeFormat('en-CA', {
  month: 'short', day: 'numeric', timeZone: 'UTC',
})
const fullDay = new Intl.DateTimeFormat('en-CA', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
})

export function ConcertCardMeta({ venue, date }: { venue: string; date: string | null }) {
  const place = venueName(venue)
  const parsed = date ? new Date(`${date}T12:00:00Z`) : null
  const day = parsed && Number.isFinite(parsed.getTime()) ? parsed : null
  return (
    <small className="encore-concert-meta">
      {place}
      {place && date ? <span aria-hidden="true"> · </span> : null}
      {day && date ? (
        <time dateTime={date} aria-label={fullDay.format(day)}>
          {compactDay.format(day)}<span className="encore-meta-year">, {day.getUTCFullYear()}</span>
        </time>
      ) : date}
    </small>
  )
}

/** A badge that gets louder as the show gets closer. Undated and past shows get none. */
export function DateCue({ date }: { date: string | null }) {
  const today = localDate()
  if (!date || !(date >= today)) return null
  const days = daysUntil(date, today)
  const tone = days <= 1 ? 'now' : days <= 7 ? 'week' : days <= 30 ? 'month' : 'later'
  const label =
    days === 0 ? 'Today'
      : days === 1 ? 'Tomorrow'
        : days < 14 ? `In ${days} days`
          : days < 60 ? `In ${Math.floor(days / 7)} weeks`
            : `In ${Math.floor(days / 30)} months`
  return <span className="encore-date-cue" data-tone={tone}>{label}</span>
}
