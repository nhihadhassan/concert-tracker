import { HistoryImport } from './HistoryImport'
import { StagePageHero } from './StageArtwork'

/** Past shows are brought in here. The diary itself is the Concerts page. */
export function Diary({ scope }: { scope: string }) {
  return (
    <main className="encore-preview encore-diary">
      <StagePageHero label="Import" />
      <section id="import-history">
        <HistoryImport scope={scope} />
      </section>
    </main>
  )
}
