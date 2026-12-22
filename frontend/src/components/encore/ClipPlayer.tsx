import { useEffect, useRef, useState } from 'react'
import { Play } from 'lucide-react'

/** A saved clip. Its link comes from storage and expires, so a new one is fetched when it does. */
export function ClipPlayer({ caption, getUrl }: { caption: string; getUrl: (signal?: AbortSignal) => Promise<string> }) {
  const frame = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const fetcher = useRef(getUrl)
  const fetchedAt = useRef(0)
  const resume = useRef<number>(null)
  const [visible, setVisible] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [url, setUrl] = useState('')
  const [started, setStarted] = useState(false)
  const [problem, setProblem] = useState('')
  useEffect(() => { fetcher.current = getUrl })
  useEffect(() => {
    if (visible || !frame.current) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setVisible(true)
    })
    observer.observe(frame.current)
    return () => observer.disconnect()
  }, [visible])
  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    fetcher.current(controller.signal).then((next) => {
      if (controller.signal.aborted) return
      fetchedAt.current = Date.now()
      setUrl(next)
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setProblem(reason instanceof Error ? reason.message : 'This video could not be loaded.')
    })
    return () => controller.abort()
  }, [visible, attempt])

  const retry = () => {
    setProblem('')
    setAttempt((current) => current + 1)
  }
  return (
    <div className="clip-player" ref={frame}>
      {url && !problem ? (
        <video ref={video} src={resume.current === null ? `${url}#t=0.1` : url} playsInline preload="metadata" controls={started} aria-label={caption || 'Concert video'}
          onPlay={() => setStarted(true)}
          onLoadedMetadata={({ currentTarget }) => {
            if (resume.current === null) return
            currentTarget.currentTime = resume.current
            resume.current = null
            void currentTarget.play().catch(() => undefined)
          }}
          onError={({ currentTarget }) => {
            if (Date.now() - fetchedAt.current < 60_000) {
              setProblem('This video could not be played.')
              return
            }
            resume.current = currentTarget.currentTime
            retry()
          }} />
      ) : null}
      {url && !started && !problem ? (
        <button type="button" className="clip-play" aria-label={caption ? `Play video: ${caption}` : 'Play video'}
          onClick={() => {
            if (video.current) {
              video.current.currentTime = 0
              void video.current.play().catch(() => undefined)
            }
          }}>
          <Play size={26} fill="currentColor" aria-hidden="true" />
        </button>
      ) : null}
      {problem ? <div className="clip-problem"><p role="alert">{problem}</p><button type="button" onClick={retry}>Retry</button></div> : null}
    </div>
  )
}
