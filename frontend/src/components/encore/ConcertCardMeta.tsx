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
