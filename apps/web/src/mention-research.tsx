import { useState } from 'react'
import {
  Check,
  ChevronDown,
  FolderSearch,
  LoaderCircle,
  LockKeyhole,
  RefreshCw,
} from 'lucide-react'
import { slackCheckClosed, type SlackRequest, type SlackResearch } from '@piteser/core'
import { Button } from '@piteser/ui'
import { researchTitle } from './mention.ts'
import type { Dispatch } from './tools.tsx'

function Evidence({ report }: { report: SlackResearch }) {
  const { checked, unavailable, evidence } = report
  return (
    <>
      {checked !== undefined && (
        <p className="text-xs text-muted-foreground">
          {checked} {checked === 1 ? 'project' : 'projects'} checked
          {!!unavailable && ' · ' + unavailable + ' unavailable'}
        </p>
      )}
      {!!evidence?.length && (
        <details className="group border-t">
          <summary className="flex min-h-11 cursor-pointer items-center justify-between font-medium">
            Evidence ({evidence.length})
            <ChevronDown className="size-4 text-muted-foreground group-open:rotate-180" />
          </summary>
          <ul className="space-y-3 pb-2 text-xs">
            {evidence.map(({ repo, sha, path, line, exact, terms }) => (
              <li key={[repo, sha, path, line].join(':')}>
                <p className="font-medium">
                  <bdi>{repo}</bdi> · <code title={sha}>{sha.slice(0, 8)}</code>
                </p>
                <code dir="ltr">
                  {path}
                  {line && ':' + line}
                </code>
                <p className="text-muted-foreground">
                  {exact ? 'Exact match' : 'Related'}
                  {!!terms.length && (
                    <>
                      {' '}
                      · <bdi>{terms.join(', ')}</bdi>
                    </>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  )
}

type Props = { request: SlackRequest; enabled: boolean; dispatch: Dispatch }

export function MentionResearch({ request, enabled, dispatch }: Props) {
  const { id, version, status, research, resolved } = request
  const [busy, setBusy] = useState(false)
  const running = research?.status === 'running'
  const searchable =
    enabled &&
    !resolved &&
    !!request.text.trim() &&
    (status === 'pending' || status === 'failed' || slackCheckClosed(request))
  async function act(type: 'slack.research' | 'slack.resolve') {
    setBusy(true)
    try {
      if (type === 'slack.research') await dispatch({ type, id, version })
      else if (research) await dispatch({ type, id, version, runId: research.runId })
    } finally {
      setBusy(false)
    }
  }
  if (!research) {
    if (!searchable) return null
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          variant="secondary"
          className="h-11 rounded-full"
          disabled={busy}
          onClick={() => act('slack.research')}
        >
          <FolderSearch />
          {request.delegated || request.boardQueued ? 'Search repositories' : 'Research projects'}
        </Button>
        <span className="text-xs text-muted-foreground">Private · Read only</span>
      </div>
    )
  }
  return (
    <section
      aria-label="Private project research"
      className="rounded-xl border px-3 pb-2 wrap-anywhere"
    >
      <div className="flex min-h-11 items-center gap-1.5 text-xs text-muted-foreground">
        <LockKeyhole className="size-3.5" /> Private research
        {running ? (
          <LoaderCircle className="ml-auto size-4 motion-safe:animate-spin" />
        ) : (
          searchable && (
            <Button
              variant="ghost"
              className="ml-auto h-11 rounded-full text-xs has-[>svg]:px-1.5"
              disabled={busy}
              onClick={() => act('slack.research')}
            >
              <RefreshCw /> Check again
            </Button>
          )
        )}
      </div>
      <div className="space-y-1 pb-1" aria-live="polite">
        <h3 className="font-semibold">{researchTitle(research)}</h3>
        {research.summary && <p>{research.summary}</p>}
        {research.nextStep && (
          <p>
            <span className="block pt-1 text-xs font-medium text-muted-foreground">Next step</span>
            {research.nextStep}
          </p>
        )}
      </div>
      {!running && (
        <div className="space-y-2">
          <Evidence report={research} />
          {slackCheckClosed(request) && !resolved && (
            <Button
              disabled={busy}
              className="h-11 w-full rounded-full"
              onClick={() => act('slack.resolve')}
            >
              <Check /> {status === 'unknown' ? 'Mark research done' : 'Mark done'}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
