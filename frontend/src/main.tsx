import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { domAnimation, LazyMotion, MotionConfig } from 'motion/react'
import './index.css'
import RootApp from './session/RootApp'
import { CinematicMotionProvider } from './components/cinematic/CinematicMotion'
import { AppErrorBoundary } from './components/AppErrorBoundary.tsx'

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
        <LazyMotion features={domAnimation} strict>
          <CinematicMotionProvider><AppErrorBoundary><RootApp /></AppErrorBoundary></CinematicMotionProvider>
        </LazyMotion>
      </MotionConfig>
    </QueryClientProvider>
  </StrictMode>,
)

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js')
    // The first files load before the worker is in charge, and some screens load on demand.
    // Fetch the ones needed without signal, then hand the worker the list.
    void navigator.serviceWorker.ready.then((registration) => window.setTimeout(async () => {
      await Promise.allSettled([
        import('./components/stage/StageConcerts'),
        import('./components/AddConcertDialog'),
        import('./components/ConcertDetail'),
      ])
      registration.active?.postMessage({
        type: 'encore-cache',
        urls: performance.getEntriesByType('resource').map((entry) => entry.name)
          .filter((url) => url.startsWith(`${window.location.origin}/assets/`)),
      })
    }, 3_000))
  })
}
