import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { CalendarPlus, FileJson, FileUp, History, LayoutList, LogOut, Menu, Moon, ShieldCheck, Star, Sun, Table2, Upload, X } from 'lucide-react'
import { MotionToggle } from './cinematic/CinematicMotion'
import { AuraBadge } from './encore/Aura'

interface AppMenuProps {
  darkMode: boolean
  hasPreview?: boolean
  memberName?: string
  onExportCalendar?: () => void
  onExportCsv?: () => void
  onExportJson?: () => void
  onRestoreBackup?: () => void
  onSignOut?: () => void
  onThemeToggle?: () => void
  onViewNavigate?: (event: MouseEvent<HTMLAnchorElement>) => void
  previewScope?: string
}

/** Everything that is about the app, not about a show: one button, one side panel. */
export function AppMenu(props: AppMenuProps) {
  const [open, setOpen] = useState(false)
  const panel = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const dialog = panel.current
    if (!open || !dialog || dialog.open) return
    if (typeof dialog.showModal === 'function') dialog.showModal()
    else dialog.setAttribute('open', '')
  }, [open])

  const close = () => {
    panel.current?.close?.()
    setOpen(false)
    trigger.current?.focus()
  }
  const run = (action?: () => void) => {
    close()
    action?.()
  }
  const row = (icon: ReactNode, label: string, action: () => void) => (
    <button type="button" onClick={() => run(action)}>{icon}<span>{label}</span></button>
  )
  const link = (icon: ReactNode, label: string, href: string, inApp = true) => (
    <a href={href} onClick={(event) => {
      close()
      if (inApp) props.onViewNavigate?.(event)
    }}>{icon}<span>{label}</span></a>
  )

  return (
    <>
      <button ref={trigger} type="button" className="encore-menu-trigger" aria-label="Menu" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <Menu size={24} aria-hidden="true" />
      </button>
      {open ? (
        <dialog ref={panel} className="encore-menu" aria-label="Menu"
          onCancel={(event) => { event.preventDefault(); close() }}
          onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); close() } }}
          onClick={(event) => { if (event.target === event.currentTarget) close() }}>
          <div className="encore-menu-sheet">
            <header>
              <strong>{props.memberName || 'Menu'}</strong>
              <button type="button" aria-label="Close menu" onClick={close}><X size={22} aria-hidden="true" /></button>
            </header>
            {props.previewScope ? <AuraBadge scope={props.previewScope} onClick={(event) => { close(); props.onViewNavigate?.(event) }} /> : null}
            <section aria-label="Appearance">
              <h2>Appearance</h2>
              {row(props.darkMode ? <Sun size={19} aria-hidden="true" /> : <Moon size={19} aria-hidden="true" />, props.darkMode ? 'Light theme' : 'Dark theme', () => props.onThemeToggle?.())}
              <MotionToggle />
              {link(<Star size={19} aria-hidden="true" />, 'Rating scale', '/?view=settings')}
              {link(<LayoutList size={19} aria-hidden="true" />, 'Classic view', '/?view=classic')}
            </section>
            <section aria-label="Your data">
              <h2>Your data</h2>
              {props.hasPreview ? link(<History size={19} aria-hidden="true" />, 'Import history', '/?view=diary&import=1#import-history') : null}
              {row(<Table2 size={19} aria-hidden="true" />, 'Export spreadsheet (CSV)', () => props.onExportCsv?.())}
              {row(<FileJson size={19} aria-hidden="true" />, 'Download backup (JSON)', () => props.onExportJson?.())}
              {row(<CalendarPlus size={19} aria-hidden="true" />, 'Upcoming calendar (ICS)', () => props.onExportCalendar?.())}
              {props.onRestoreBackup ? row(<Upload size={19} aria-hidden="true" />, 'Restore backup', props.onRestoreBackup) : null}
            </section>
            <section aria-label="Account">
              <h2>Account</h2>
              {link(<ShieldCheck size={19} aria-hidden="true" />, 'Privacy & support', '/privacy.html', false)}
              {link(<FileUp size={19} aria-hidden="true" />, 'Terms', '/terms.html', false)}
              {props.onSignOut ? row(<LogOut size={19} aria-hidden="true" />, 'Sign out', props.onSignOut) : null}
            </section>
          </div>
        </dialog>
      ) : null}
    </>
  )
}
