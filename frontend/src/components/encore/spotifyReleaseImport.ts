import { useQuery } from '@tanstack/react-query'

const maxArtists = 5000
const maxFileBytes = 32 * 1024 * 1024
const maxBatchBytes = 96 * 1024 * 1024

type SpotifyReleaseImport = {
  revision: string
  followed: string[]
  listened: string[]
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

const artistName = (value: unknown) => {
  if (typeof value !== 'string') return ''
  const name = value.normalize('NFKC').trim().replace(/\s+/g, ' ')
  return name.length <= 200 ? name : ''
}

function uniqueArtists(names: string[]) {
  return [...new Map(names.filter(Boolean).map((name) => [name.toLowerCase(), name])).values()]
}

export function parseSpotifyReleaseArtists(contents: unknown) {
  if (Array.isArray(contents)) {
    return {
      followed: null,
      listened: uniqueArtists(contents.map((value) => {
        const stream = object(value)
        if (typeof stream.ms_played === 'number' && stream.ms_played <= 0) return ''
        if (typeof stream.msPlayed === 'number' && stream.msPlayed <= 0) return ''
        if (typeof stream.master_metadata_track_name === 'string') {
          return artistName(stream.master_metadata_album_artist_name)
        }
        return typeof stream.trackName === 'string' ? artistName(stream.artistName) : ''
      })),
    }
  }
  const { artists } = object(contents)
  if (!Array.isArray(artists)) return { followed: null, listened: [] }
  return {
    followed: uniqueArtists(artists.map((value) => {
      const artist = object(value)
      return artistName(artist.name ?? artist.artist ?? artist.artistName)
    })),
    listened: [],
  }
}

export async function readSpotifyReleaseFiles(files: File[], previous: SpotifyReleaseImport | null) {
  if (files.some((file) => file.size > maxFileBytes) ||
    files.reduce((total, file) => total + file.size, 0) > maxBatchBytes) {
    throw new Error('These files are too large to read together. Select fewer files at a time.')
  }
  let followed = previous?.followed ?? []
  const listened = [...(previous?.listened ?? [])]
  let recognized = false
  for (const file of files) {
    let contents: unknown
    try {
      contents = JSON.parse((await file.text()).replace(/^\uFEFF/, ''))
    } catch {
      throw new Error('Select the extracted Spotify JSON files.')
    }
    const artists = parseSpotifyReleaseArtists(contents)
    if (artists.followed !== null) {
      followed = artists.followed
      recognized = true
    }
    if (artists.listened.length) {
      listened.push(...artists.listened)
      recognized = true
    }
  }
  if (!recognized) throw new Error('No supported Spotify library or music history was found.')
  const combined = uniqueArtists(listened)
  if (uniqueArtists([...followed, ...combined]).length > maxArtists) {
    throw new Error('This import exceeds 5,000 artists. Choose fewer listening history files.')
  }
  return { revision: crypto.randomUUID(), followed, listened: combined }
}

export function spotifyReleaseArtists(snapshot: SpotifyReleaseImport | null) {
  return snapshot ? uniqueArtists([...snapshot.followed, ...snapshot.listened]) : []
}

const storageKey = (scope: string) => `encore:spotify-release-import:${scope}`

export function loadSpotifyReleaseImport(scope: string): SpotifyReleaseImport | null {
  try {
    const stored = object(JSON.parse(localStorage.getItem(storageKey(scope)) ?? 'null'))
    if (typeof stored.revision === 'string' && Array.isArray(stored.followed) && Array.isArray(stored.listened)) {
      const followed = uniqueArtists(stored.followed.map(artistName))
      const listened = uniqueArtists(stored.listened.map(artistName))
      if (uniqueArtists([...followed, ...listened]).length <= maxArtists) {
        return { revision: stored.revision, followed, listened }
      }
    }
  } catch {
    // This browser may have disabled storage.
  }
  return null
}

export function saveSpotifyReleaseImport(scope: string, snapshot: SpotifyReleaseImport | null) {
  if (snapshot) localStorage.setItem(storageKey(scope), JSON.stringify(snapshot))
  else localStorage.removeItem(storageKey(scope))
}


export const spotifyReleaseImportKey = (scope: string) => ['encore-spotify-release-import', scope]

export function useSpotifyReleaseImport(scope: string) {
  return useQuery({
    queryKey: spotifyReleaseImportKey(scope),
    queryFn: () => loadSpotifyReleaseImport(scope),
    initialData: () => loadSpotifyReleaseImport(scope),
    staleTime: Infinity,
  }).data
}
