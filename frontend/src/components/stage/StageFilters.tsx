import { useState } from 'react'
import { Grid3x3, List, Search, SlidersHorizontal, Square, X } from 'lucide-react'
import type { ConcertStatus } from '../../types'
import { Dropdown } from '../Dropdown'
import type { TileSize } from './tileSize'
import './stage-filters.css'

export interface StageYear {
  value: string
  options: string[]
  onChange: (value: string) => void
}

const statuses: ConcertStatus[] = ['Attended', 'Want to Go', 'Cancelled']
const DEFAULT_SORT = 'date-desc'
const sorts = [
  { value: DEFAULT_SORT, label: 'Newest first' },
  { value: 'date-asc', label: 'Oldest first' },
  { value: 'rating-desc', label: 'Highest score' },
  { value: 'price-desc', label: 'Highest price' },
  { value: 'artist-asc', label: 'Artist A–Z' },
]

/** One quiet line above the posters. On phones everything but search waits behind the filter button. */
export function StageFilters({ year, count, size, genres, genre, search, sort, status, onGenreChange, onSearchChange, onSortChange, onStatusChange }: {
  year: StageYear
  count: number
  size: TileSize
  genres: string[]
  genre: string
  search: string
  sort: string
  status: string
  onGenreChange: (value: string) => void
  onSearchChange: (value: string) => void
  onSortChange: (value: string) => void
  onStatusChange: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const menus = [
    { label: 'Year', value: year.value, unset: 'all', onChange: year.onChange, options: [{ value: 'all', label: 'All years' }, ...year.options.map((value) => ({ value, label: value }))] },
    { label: 'Status', value: status, unset: '', onChange: onStatusChange, options: [{ value: '', label: 'All statuses' }, ...statuses.map((value) => ({ value, label: value }))] },
    { label: 'Genre', value: genre, unset: '', onChange: onGenreChange, options: [{ value: '', label: 'All genres' }, ...genres.map((value) => ({ value, label: value }))] },
    { label: 'Sort by', value: sort, unset: DEFAULT_SORT, onChange: onSortChange, options: sorts },
  ]
  const changed = menus.filter((menu) => menu.value !== menu.unset)

  return (
    <section className="stage-filters" aria-label="Concert filters">
      <label className="stage-filter-search">
        <Search size={17} aria-hidden="true" />
        <input type="search" aria-label="Search artist or venue" placeholder="Artist or venue" value={search}
          onChange={(event) => onSearchChange(event.target.value)} />
      </label>
      <button type="button" className="stage-filter-toggle" aria-expanded={open} aria-controls="stage-filter-menus" onClick={() => setOpen(!open)}>
        <SlidersHorizontal size={17} aria-hidden="true" />Filters{changed.length ? ` (${changed.length})` : ''}
      </button>
      <div id="stage-filter-menus" className="stage-filter-menus" data-open={open}>
        {menus.map((menu) => (
          <Dropdown key={menu.label} label={menu.label} value={menu.value} onChange={menu.onChange} options={menu.options}
            className={menu.value === menu.unset ? undefined : 'stage-filter-changed'} />
        ))}
        {changed.length ? (
          <button type="button" className="stage-filter-clear" onClick={() => changed.forEach((menu) => menu.onChange(menu.unset))}>
            <X size={15} aria-hidden="true" />Clear
          </button>
        ) : null}
      </div>
      <p className="stage-result-count" role="status">{count} {count === 1 ? 'show' : 'shows'}</p>
      <div className="stage-layout">
        {size.list ? null : (
          <label className="stage-tile-size" title="Tile size">
            <Grid3x3 size={15} aria-hidden="true" />
            <input type="range" aria-label="Tile size" min={size.min} max={size.max} step={1}
              value={size.min + size.max - size.columns} aria-valuetext={`${size.columns} across`}
              onChange={(event) => size.onChange(size.min + size.max - Number(event.target.value))} />
            <Square size={17} aria-hidden="true" />
          </label>
        )}
        <button type="button" className="stage-list-toggle" aria-label="List view" title="List view" aria-pressed={size.list} onClick={() => size.onListChange(!size.list)}>
          <List size={19} aria-hidden="true" />
        </button>
      </div>
    </section>
  )
}
