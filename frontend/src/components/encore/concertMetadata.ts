export const venueName = (venue: string) => venue.split(/\s*\(\s*\d+\s+|,\s*\d+\s/)[0].trim()
