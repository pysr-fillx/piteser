import type { ReactNode } from 'react'
import { Briefing, type ReviewProps } from './briefing.tsx'

export function Home({
  composer,
  split,
  ...props
}: ReviewProps & { composer: ReactNode; split?: boolean }) {
  return (
    <section aria-label="Private briefing" className="reading-column brief-stage">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <Briefing {...props} mode="home" split={!!split} />
      </div>
      <div className="composer-wrap min-h-0 overflow-y-auto overscroll-contain">{composer}</div>
    </section>
  )
}
