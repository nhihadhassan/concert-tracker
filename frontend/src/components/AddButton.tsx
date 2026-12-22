import { useEffect, useId, useRef, useState } from 'react'
import { Disc3, Plus, Ticket } from 'lucide-react'

/** The one way to add something, in the same bottom-centre spot on every screen. */
export function AddButton({ onAddConcert, onAddAlbum }: { onAddConcert: () => void; onAddAlbum: () => void }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  const choose = (action: () => void) => {
    setOpen(false)
    trigger.current?.focus()
    action()
  }

  return (
    <div ref={root} className="encore-add" data-open={open}>
      <div id={id} className="encore-add-choices" role="group" aria-label="What to add" hidden={!open}>
        <button type="button" onClick={() => choose(onAddConcert)}><Ticket size={26} aria-hidden="true" />Concert</button>
        <button type="button" onClick={() => choose(onAddAlbum)}><Disc3 size={26} aria-hidden="true" />Album</button>
      </div>
      <button ref={trigger} type="button" className="encore-add-trigger" aria-label="Add" aria-expanded={open} aria-controls={id} onClick={() => setOpen((value) => !value)}>
        <Plus size={30} strokeWidth={2.6} aria-hidden="true" />
      </button>
    </div>
  )
}
