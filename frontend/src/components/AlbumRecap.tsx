import { useMemo, useState } from 'react'
import { buildAlbumRecaps } from '../lib/albumRecap'
import type { Album } from '../types'

const formatEntry = ({ artist, title, score }: { artist: string; title: string; score: number }) =>
  `${artist} — ${title} · ${score}/10`

export function AlbumRecap({ albums, memberId }: { albums: Album[]; memberId: string }) {
  const recaps = useMemo(() => buildAlbumRecaps(albums, memberId), [albums, memberId])
  const [selectedYear, setSelectedYear] = useState<number>()
  const [copyStatus, setCopyStatus] = useState('')
  const recap = recaps.find(({ year }) => year === selectedYear) ?? recaps[0]
  if (!recap) return null

  const heading = `${recap.year} album recap`
  const total = `${recap.count} ${recap.count === 1 ? 'album rated' : 'albums rated'}`
  const copyRecap = async () => {
    try {
      await navigator.clipboard.writeText([heading, total, '', ...recap.top.map(formatEntry)].join('\n'))
      setCopyStatus('Recap copied.')
    } catch {
      setCopyStatus('Could not copy. You can select and copy the recap text.')
    }
  }

  return (
    <details className="album-recap">
      <summary>Album recap</summary>
      <div className="album-recap-controls">
        <h2>{heading}</h2>
        {recaps.length > 1 ? (
          <label>
            Year
            <select value={recap.year} onChange={(event) => {
              setSelectedYear(Number(event.target.value))
              setCopyStatus('')
            }}>
              {recaps.map(({ year }) => <option key={year} value={year}>{year}</option>)}
            </select>
          </label>
        ) : null}
      </div>
      <p>{total}</p>
      <ol>
        {recap.top.map((entry) => <li key={entry.id}>{formatEntry(entry)}</li>)}
      </ol>
      <button className="button button-secondary" type="button" onClick={() => void copyRecap()}>Copy recap</button>
      {copyStatus ? <p role="status">{copyStatus}</p> : null}
    </details>
  )
}
