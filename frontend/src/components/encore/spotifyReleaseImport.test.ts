import { describe, expect, it } from 'vitest'
import {
  loadSpotifyReleaseImport,
  readSpotifyReleaseFiles,
  saveSpotifyReleaseImport,
  spotifyReleaseArtists,
} from './spotifyReleaseImport'

function jsonFile(name: string, contents: unknown) {
  const text = JSON.stringify(contents)
  return Object.assign(new File([text], name), { text: async () => text })
}

describe('Spotify release artist import', () => {
  it('matches followed artists and both music history formats while ignoring podcasts and zero plays', async () => {
    const imported = await readSpotifyReleaseFiles([
      jsonFile('YourLibrary.json', { artists: [{ name: 'Followed Artist' }] }),
      jsonFile('StreamingHistory_music_0.json', [
        { artistName: 'Previously Played', trackName: 'Song', msPlayed: 60_000 },
        { artistName: 'Skipped', trackName: 'Song', msPlayed: 0 },
        { artistName: 'Podcast Host', episodeName: 'Episode' },
      ]),
      jsonFile('Streaming_History_Audio_2026.json', [
        { master_metadata_album_artist_name: 'New Artist', master_metadata_track_name: 'Single', ms_played: 50_000 },
        { master_metadata_album_artist_name: 'previously played', master_metadata_track_name: 'Song' },
      ]),
    ], null)

    expect(spotifyReleaseArtists(imported)).toEqual(['Followed Artist', 'previously played', 'New Artist'])
  })

  it('keeps imports account scoped in this browser and clears them independently', async () => {
    const imported = await readSpotifyReleaseFiles([
      jsonFile('YourLibrary.json', { artists: [{ artist: 'First Artist' }] }),
    ], null)
    const updated = await readSpotifyReleaseFiles([
      jsonFile('YourLibrary.json', { artists: [{ artistName: 'New Follow' }] }),
    ], imported)

    saveSpotifyReleaseImport('account-one:library', updated)
    expect(spotifyReleaseArtists(loadSpotifyReleaseImport('account-one:library'))).toEqual(['New Follow'])
    expect(loadSpotifyReleaseImport('account-two:library')).toBeNull()
    saveSpotifyReleaseImport('account-one:library', null)
    expect(loadSpotifyReleaseImport('account-one:library')).toBeNull()
  })

  it('rejects unrelated export files', async () => {
    await expect(readSpotifyReleaseFiles([
      jsonFile('Follow.json', { followerCount: 7 }),
    ], null)).rejects.toThrow('No supported Spotify library or music history')
  })
})
