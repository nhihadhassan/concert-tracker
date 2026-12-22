export const stageDate = (date: string) =>
  new Intl.DateTimeFormat('en-CA', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(`${date}T12:00:00`))

export const venueName = (venue: string) => venue.replace(/\s*\([^)]*\)\s*$/, '').trim()
