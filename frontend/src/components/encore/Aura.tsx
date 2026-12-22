import { useQuery } from '@tanstack/react-query'
import { encoreKey, previewRequest } from './api'

interface AuraSummary {
  total: number
  breakdown: { kind: string; count: number; each: number }[]
}

const labels: Record<string, string> = {
  invites: 'Invites', reviews: 'Reviews', likes: 'Likes', comments: 'Comments', shares: 'Shares',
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
        <h2 id="encore-aura-heading">Aura</h2>
        <strong>{aura.data.total.toLocaleString('en-CA')}</strong>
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
      {aura.data.total.toLocaleString('en-CA')} Aura
    </a>
  ) : null
}
