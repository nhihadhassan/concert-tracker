import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { LazyMotion, MotionConfig } from 'motion/react'
import './index.css'
import RootApp from './session/RootApp'
import { CinematicMotionProvider } from './components/cinematic/CinematicMotion'
import { AppErrorBoundary } from './components/AppErrorBoundary.tsx'

const motionFeatures = () => import('./motionFeatures').then((module) => module.default)

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user" transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}>
        <LazyMotion features={motionFeatures} strict>
          <CinematicMotionProvider><AppErrorBoundary><RootApp /></AppErrorBoundary></CinematicMotionProvider>
        </LazyMotion>
      </MotionConfig>
    </QueryClientProvider>
  </StrictMode>,
)

// After a new release, an open tab may ask for files that are gone. One reload fetches the new ones.
window.addEventListener('vite:preloadError', (event) => {
  if (!navigator.onLine || Date.now() - Number(sessionStorage.getItem('encore-reloaded')) < 60_000) return
  sessionStorage.setItem('encore-reloaded', String(Date.now()))
  event.preventDefault()
  window.location.reload()
})

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js')
    // Screens load on demand, so hand the worker this release's files to keep for use without signal.
    void navigator.serviceWorker.ready.then((registration) => window.setTimeout(async () => {
      const response = await fetch('/assets/list.json', { cache: 'no-store' }).catch(() => null)
      if (!response?.ok) return
      registration.active?.postMessage({ type: 'encore-cache', files: await response.json() })
    }, 3_000))
  })
}
