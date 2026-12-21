import { useState } from 'react'
import type { ChangeEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  readSpotifyReleaseFiles,
  saveSpotifyReleaseImport,
  spotifyReleaseArtists,
  spotifyReleaseImportKey,
  useSpotifyReleaseImport,
} from './spotifyReleaseImport'

export function SpotifyReleaseImportControls({ scope }: { scope: string }) {
  const client = useQueryClient()
  const snapshot = useSpotifyReleaseImport(scope)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function onFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''
    if (!files.length) return

    setBusy(true)
    setError('')
    try {
      const imported = await readSpotifyReleaseFiles(files, snapshot)
      saveSpotifyReleaseImport(scope, imported)
      client.setQueryData(spotifyReleaseImportKey(scope), imported)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not import Spotify artists.')
    } finally {
      setBusy(false)
    }
  }

  function removeImport() {
    setError('')
    try {
      saveSpotifyReleaseImport(scope, null)
      client.setQueryData(spotifyReleaseImportKey(scope), null)
    } catch {
      setError('Could not clear the Spotify import in this browser.')
    }
  }

  const count = spotifyReleaseArtists(snapshot).length
  return (
    <details className="discover-filter-panel">
      <summary>{snapshot ? 'Spotify release artists' : 'Import Spotify artists'}</summary>
      <p>
        Get your <a href="https://www.spotify.com/account/privacy/" target="_blank" rel="noopener noreferrer">Spotify data export</a>,
        unzip it, and choose YourLibrary.json and your music listening history JSON files.
      </p>
      <p>Encore reads the files in this browser and sends only artist names when checking for releases. Import a fresh export to update the list.</p>
      <label>
        Spotify export files
        <input type="file" accept=".json,application/json" multiple disabled={busy} onChange={onFiles} />
      </label>
      {busy && <p role="status">Reading Spotify files…</p>}
      {!busy && snapshot && (
        <>
          <p role="status">{count} Spotify {count === 1 ? 'artist' : 'artists'} available for release matching on this browser.</p>
          <button type="button" className="button button-secondary" onClick={removeImport}>
            Clear Spotify import
          </button>
        </>
      )}
      {error && <p className="encore-error" role="alert">{error}</p>}
    </details>
  )
}
