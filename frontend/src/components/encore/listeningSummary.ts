/** Turns a Spotify listening export into a short summary, on this device. The file is never sent. */

const MAX_FILE_BYTES = 40 * 1024 * 1024
const MAX_ARTISTS = 300
const MAX_ALBUMS = 500
const SKIP_MS = 30_000

interface Tally { name: string; title: string; ms: number; plays: number; skips: number; last: string }

export interface ListeningSummary {
  artists: { artist: string; plays: number; skips: number; minutes: number; last_played: string | null }[]
  albums: { artist: string; title: string; plays: number; skips: number; minutes: number; last_played: string | null }[]
  first_day: string | null
  last_day: string | null
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const text = (value: unknown, most: number) => typeof value === 'string' && value.trim() && value.trim().length <= most ? value.trim() : ''
const day = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : ''

/** Reads one stream from either export format. Podcasts and audiobooks give nothing. */
function readStream(value: unknown) {
  const stream = object(value)
  const extended = 'ms_played' in stream
  const track = text(extended ? stream.master_metadata_track_name : stream.trackName, 500)
  const artist = text(extended ? stream.master_metadata_album_artist_name : stream.artistName, 160)
  const ms = extended ? stream.ms_played : stream.msPlayed
  if (!track || !artist || typeof ms !== 'number' || ms <= 0) return null
  return {
    artist,
    album: extended ? text(stream.master_metadata_album_album_name, 300) : '',
    ms,
    skipped: ms < SKIP_MS,
    day: day(extended ? stream.ts : stream.endTime),
  }
}

export async function summarizeListening(files: File[]): Promise<ListeningSummary> {
  const artists = new Map<string, Tally>()
  const albums = new Map<string, Tally>()
  let first = ''
  let last = ''
  const count = (tallies: Map<string, Tally>, name: string, title: string, stream: NonNullable<ReturnType<typeof readStream>>) => {
    const key = `${name}\n${title}`.toLowerCase()
    const tally = tallies.get(key) ?? { name, title, ms: 0, plays: 0, skips: 0, last: '' }
    tally.ms += stream.ms
    if (stream.skipped) tally.skips += 1
    else {
      tally.plays += 1
      if (stream.day > tally.last) tally.last = stream.day
    }
    tallies.set(key, tally)
  }
  // One file at a time, so a long history doesn't have to fit in memory at once.
  for (const file of files) {
    if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is too large to read here.`)
    let contents: unknown
    try {
      contents = JSON.parse((await file.text()).replace(/^\uFEFF/, ''))
    } catch {
      throw new Error('Unzip the download first, then choose the JSON files inside.')
    }
    if (!Array.isArray(contents)) continue
    for (const value of contents) {
      const stream = readStream(value)
      if (!stream) continue
      count(artists, stream.artist, '', stream)
      if (stream.album) count(albums, stream.artist, stream.album, stream)
      if (stream.day && (!first || stream.day < first)) first = stream.day
      if (stream.day > last) last = stream.day
    }
  }
  const top = (tallies: Map<string, Tally>, most: number) => [...tallies.values()]
    .filter((tally) => tally.plays > 0).sort((left, right) => right.ms - left.ms).slice(0, most)
  const numbers = (tally: Tally) => ({
    plays: tally.plays, skips: tally.skips, minutes: Math.round(tally.ms / 60_000), last_played: tally.last || null,
  })
  const summary = {
    artists: top(artists, MAX_ARTISTS).map((tally) => ({ artist: tally.name, ...numbers(tally) })),
    albums: top(albums, MAX_ALBUMS).map((tally) => ({ artist: tally.name, title: tally.title, ...numbers(tally) })),
    first_day: first || null,
    last_day: last || null,
  }
  if (!summary.artists.length) throw new Error('No music history found. Choose the files named Streaming_History_Audio or StreamingHistory_music.')
  return summary
}
