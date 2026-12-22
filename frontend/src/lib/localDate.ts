/** The calendar day on this device. `toISOString` gives the UTC day, which is already tomorrow on a Toronto evening. */
export const localDate = (date = new Date()) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-')

export const daysUntil = (date: string, today = localDate()) =>
  Math.max(0, Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000))
