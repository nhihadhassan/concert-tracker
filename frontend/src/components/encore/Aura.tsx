import { useQuery } from '@tanstack/react-query'
import { encoreKey, previewRequest } from './api'

interface AuraSummary {
  total: number
  breakdown: { kind: string; count: number; each: number }[]
}

const labels: Record<string, string> = {
  invites: 'Invites', reviews: 'Reviews', likes: 'Likes', comments: 'Comments', shares: 'Shares',
}

/** The Encore spark: the ticker-tape star inside a broken halo. It stands in for a name. */
export function Spark({ size = 18 }: { size?: number }) {
  return (
    <svg className="encore-spark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M16 6c1.2 6.2 3.8 8.8 10 10-6.2 1.2-8.8 3.8-10 10-1.2-6.2-3.8-8.8-10-10 6.2-1.2 8.8-3.8 10-10Z" />
      <path fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" d="M5.5 9.5a13 13 0 0 1 4-4M26.5 22.5a13 13 0 0 1-4 4" />
    </svg>
  )
}

/** A points total as the spark and a number; screen readers hear "164 points". */
export function Points({ total, size }: { total: number; size?: number }) {
  const shown = total.toLocaleString('en-CA')
  return (
    <span className="encore-points">
      <Spark size={size} />
      <span aria-hidden="true">{shown}</span>
      <span className="sr-only">{`${shown} points`}</span>
    </span>
  )
}

function useAura(scope: string) {
  return useQuery({
    queryKey: [...encoreKey(scope), 'aura'],
    queryFn: ({ signal }) => previewRequest<AuraSummary>(scope, '/aura', { signal }),
  })
}

export function AuraCard({ scope }: { scope: string }) {
  const aura = useAura(scope)
  if (!aura.data) return aura.error ? <p role="alert">{aura.error.message}</p> : null
  return (
    <section className="encore-aura" aria-labelledby="encore-aura-heading">
      <div className="encore-aura-total">
        <h2 id="encore-aura-heading" className="sr-only">Points</h2>
        <strong><Points total={aura.data.total} size={64} /></strong>
      </div>
      <dl>
        {aura.data.breakdown.map(({ kind, count, each }) => (
          <div key={kind}>
            <dt>{labels[kind] ?? kind}</dt>
            <dd>{(count * each).toLocaleString('en-CA')}</dd>
            <small>{each} each</small>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function AuraBadge({ scope, onClick }: { scope: string; onClick: (event: React.MouseEvent<HTMLAnchorElement>) => void }) {
  const aura = useAura(scope)
  return aura.data ? (
    <a className="encore-aura-badge" href="/?view=profile" onClick={onClick}>
      <Points total={aura.data.total} />
    </a>
  ) : null
}
