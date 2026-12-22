import { useState, useSyncExternalStore } from 'react'

export interface TileSize {
  columns: number
  min: number
  max: number
  onChange: (columns: number) => void
  list: boolean
  onListChange: (list: boolean) => void
}

const LIST_KEY = 'encore-shows-list'
const PHONE = '(max-width: 700px)'
const layouts = {
  phone: { key: 'encore-tiles-phone', min: 1, max: 3, initial: 2 },
  wide: { key: 'encore-tiles-wide', min: 2, max: 6, initial: 3 },
}

function saved({ key, min, max, initial }: typeof layouts.wide) {
  try {
    const value = Number(localStorage.getItem(key))
    return Number.isInteger(value) && value >= min && value <= max ? value : initial
  } catch {
    return initial
  }
}

function savedList() {
  try { return localStorage.getItem(LIST_KEY) === '1' } catch { return false }
}

/** Storage can be blocked; the choice then lasts for this visit. */
function save(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* Kept in memory only. */ }
}

function subscribe(onChange: () => void) {
  const query = window.matchMedia?.(PHONE)
  query?.addEventListener?.('change', onChange)
  return () => query?.removeEventListener?.('change', onChange)
}

/** List or posters, and how many posters sit side by side. Phones and wider screens each remember their own choice on the device. */
export function useTileSize(): TileSize {
  const phone = useSyncExternalStore(subscribe, () => Boolean(window.matchMedia?.(PHONE)?.matches))
  const [columns, setColumns] = useState(() => ({ phone: saved(layouts.phone), wide: saved(layouts.wide) }))
  const [list, setList] = useState(savedList)
  const name = phone ? 'phone' : 'wide'
  const { key, min, max } = layouts[name]
  return {
    columns: columns[name],
    min,
    max,
    onChange: (value) => {
      setColumns((current) => ({ ...current, [name]: value }))
      save(key, String(value))
    },
    list,
    onListChange: (value) => {
      setList(value)
      save(LIST_KEY, value ? '1' : '0')
    },
  }
}
