import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { AnimatePresence, m } from 'motion/react'

export interface DropdownOption {
  value: string
  label: string
  disabled?: boolean
}

interface DropdownProps {
  options: DropdownOption[]
  /** Controlled value (e.g. FiltersBar). Omit and use defaultValue for uncontrolled use (e.g. the
   * add-concert form, which reads everything via FormData and never tracks Status in React state). */
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  label: string
  /** When set, renders a visually-hidden native <select> mirror with this name so
   * uncontrolled forms (FormData) and direct-DOM writes (form.elements.namedItem)
   * keep working unchanged. */
  name?: string
  className?: string
}

export function Dropdown({ options, value, defaultValue, onChange, label, name, className }: DropdownProps) {
  const isControlled = value !== undefined
  const initialValue = useRef(defaultValue ?? options[0]?.value ?? '')
  const [internalValue, setInternalValue] = useState(initialValue.current)
  const current = isControlled ? value : internalValue
  const [open, setOpen] = useState(false)
  const [openAbove, setOpenAbove] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLUListElement>(null)
  const listId = useId()
  const selectRef = useRef<HTMLSelectElement>(null)

  useEffect(() => {
    if (selectRef.current) selectRef.current.value = current
  }, [current])

  // applySuggestion writes to the hidden mirror's .value directly (bypassing React) when a
  // Ticketmaster/setlist.fm suggestion is applied; setField also dispatches an 'input' event so
  // this stays in sync with what's displayed, mirroring the same pattern in DatePicker.
  useEffect(() => {
    if (isControlled) return
    const field = selectRef.current
    if (!field) return
    const sync = () => setInternalValue(field.value)
    const form = field.form
    const reset = (event: Event) => queueMicrotask(() => {
      if (event.defaultPrevented || !field.isConnected) return
      field.value = initialValue.current
      setInternalValue(initialValue.current)
      setOpen(false)
    })
    field.addEventListener('input', sync)
    form?.addEventListener('reset', reset)
    return () => {
      field.removeEventListener('input', sync)
      form?.removeEventListener('reset', reset)
    }
  }, [isControlled])

  useEffect(() => {
    if (!open) return
    const index = options.findIndex((option) => !option.disabled && option.value === current)
    setHighlight(index >= 0 ? index : options.findIndex((option) => !option.disabled))
  }, [open, options, current])

  useLayoutEffect(() => {
    if (!open) {
      setOpenAbove(false)
      return
    }

    const trigger = triggerRef.current?.getBoundingClientRect()
    const popover = popoverRef.current?.getBoundingClientRect()
    if (!trigger || !popover) return

    const spaceBelow = window.innerHeight - trigger.bottom
    const spaceAbove = trigger.top
    setOpenAbove(
      spaceBelow < popover.height + 8 && spaceAbove >= popover.height + 8,
    )
  }, [open])

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    const closeWithKeyboard = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeWithKeyboard)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeWithKeyboard)
    }
  }, [open])

  const commit = (index: number) => {
    const option = options[index]
    if (!option || option.disabled) return
    if (!isControlled) setInternalValue(option.value)
    onChange?.(option.value)
    setOpen(false)
    triggerRef.current?.focus()
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!open && (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      setOpen(true)
      return
    }
    if (!open) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      const next = options.findIndex((option, index) => index > highlight && !option.disabled)
      if (next >= 0) setHighlight(next)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      const previous = options.findLastIndex((option, index) => index < highlight && !option.disabled)
      if (previous >= 0) setHighlight(previous)
    } else if (event.key === 'Home') {
      event.preventDefault()
      setHighlight(options.findIndex((option) => !option.disabled))
    } else if (event.key === 'End') {
      event.preventDefault()
      setHighlight(options.findLastIndex((option) => !option.disabled))
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      commit(highlight)
    }
  }

  const currentOption = options.find((option) => option.value === current)

  return (
    <div className={`dropdown${className ? ` ${className}` : ''}`} ref={rootRef}>
      {name ? (
        <select ref={selectRef} name={name} defaultValue={current} className="sr-only" tabIndex={-1} aria-hidden="true">
          {options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
        </select>
      ) : null}
      <button
        type="button"
        ref={triggerRef}
        className="dropdown-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        aria-activedescendant={open && highlight >= 0 ? `${listId}-${highlight}` : undefined}
        onClick={() => setOpen((isOpen) => !isOpen)}
        onKeyDown={handleKeyDown}
      >
        <span>{currentOption?.label ?? label}</span>
        <ChevronDown size={16} aria-hidden="true" className={open ? 'dropdown-chevron dropdown-chevron-open' : 'dropdown-chevron'} />
      </button>
      <AnimatePresence>
        {open ? (
          <m.ul
            ref={popoverRef}
            className={`dropdown-popover${openAbove ? ' dropdown-popover-above' : ''}`}
            role="listbox"
            aria-label={label}
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          >
            {options.map((option, index) => (
              <li
                key={option.value}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={option.value === current}
                aria-disabled={option.disabled || undefined}
                className={`dropdown-option${index === highlight ? ' dropdown-option-highlight' : ''}`}
                onMouseEnter={() => { if (!option.disabled) setHighlight(index) }}
                onClick={() => commit(index)}
              >
                <span>{option.label}</span>
                {option.value === current ? <Check size={15} aria-hidden="true" /> : null}
              </li>
            ))}
          </m.ul>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
