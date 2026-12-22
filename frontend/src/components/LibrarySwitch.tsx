import type { MouseEvent } from 'react'

/** Concerts and albums are the two halves of one page. */
export function LibrarySwitch({ current, onNavigate }: {
  current: 'concerts' | 'albums'
  onNavigate: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  return (
    <nav className="library-switch" aria-label="Library">
      <a href="/" aria-current={current === 'concerts' ? 'page' : undefined} onClick={onNavigate}>Concerts</a>
      <a href="/?view=albums" aria-current={current === 'albums' ? 'page' : undefined} onClick={onNavigate}>Albums</a>
    </nav>
  )
}
