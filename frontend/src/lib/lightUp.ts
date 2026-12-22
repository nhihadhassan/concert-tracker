let observer: IntersectionObserver | undefined

const watch = () => observer ??= new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue
    observer?.unobserve(target)
    target.setAttribute('data-lit', 'on')
  }
}, { threshold: 0.4 })

/** Ref for a score that lights the first time it is seen. The animation lives in ConcertRatingBadge.css. */
export function lightUp(element: HTMLElement | null) {
  if (!element || typeof IntersectionObserver === 'undefined') return
  element.setAttribute('data-lit', 'waiting')
  watch().observe(element)
  return () => observer?.unobserve(element)
}
