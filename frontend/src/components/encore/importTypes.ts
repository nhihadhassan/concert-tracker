export type Detail = 'artist' | 'date' | 'venue'
export type PreviewRow = {
  source_row: number
  artist: string
  date: string | null
  venue: string
  tour: string | null
  date_text: string
  hint: { year?: number; month?: number; city?: string }
  needs: Detail[]
  match: string
  /** The lines a show came from, when it was read out of pasted notes. */
  source_text?: string
  companions?: string
  notes?: string
  detail?: string
  target?: { artist: string; venue: string; date: string }
}
export type Preview = {
  import_id: string
  rows: PreviewRow[]
  counts: Record<string, number>
  expires_at: string
  unclear_date: string | null
  lookup_available: boolean
  known_venues: string[]
  venue_suggestions: { from: string; to: string; rows: number[] }[]
}
export type RowChange = { source_row: number; artist?: string; date?: string; venue?: string; tour?: string; skip?: boolean }
export type Lookup = {
  results: { date: string; venue: string; tour: string | null }[]
  more: boolean
  clear: boolean
}
