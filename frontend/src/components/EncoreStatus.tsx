import type { ReactNode } from 'react'
import { StagePageHero } from './encore/StageArtwork'
import './encore/status.css'

export function EncoreStatus({ code, title, message, children, alert = false }: {
  code?: string
  title: string
  message: string
  children: ReactNode
  alert?: boolean
}) {
  return (
    <main className="encore-preview encore-status" role={alert ? 'alert' : undefined}>
      <StagePageHero label={title} portrait={code ? <span className="encore-status-code">{code}</span> : null}>
        <p>{message}</p>
        <div className="encore-actions">{children}</div>
      </StagePageHero>
    </main>
  )
}
