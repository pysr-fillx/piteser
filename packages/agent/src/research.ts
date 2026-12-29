import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import {
  movingFromChatToSlack,
  slackCheckClosed,
  type SlackRequest,
  type SlackResearch,
} from '@piteser/core'
import { searchProjects, type SearchResult } from './project-search.ts'
import { AgentError, type Store } from './store.ts'

export type ResearchSource = (text: string, signal: AbortSignal) => Promise<SearchResult>

const project = z.strictObject({
  repo: z
    .string()
    .max(160)
    .regex(/^[\w.-]+\/[\w.-]+$/),
  path: z
    .string()
    .max(1024)
    .refine((p) => isAbsolute(p) && !p.includes('\0')),
  aliases: z.array(z.string().trim().min(2).max(64)).max(12).default([]),
  ref: z
    .string()
    .max(200)
    .regex(/^(?:HEAD|refs\/(?:heads|remotes)\/[\w./-]+|[a-f0-9]{40}|[a-f0-9]{64})$/)
    .optional(),
})
const projects = z.array(project).min(1).max(12)
const specialistProjects = z
  .array(
    project.extend({
      reviewed: z
        .array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/))
        .max(4)
        .optional(),
    }),
  )
  .min(1)
  .max(12)
  .refine((entries) => entries.reduce((n, entry) => n + (entry.reviewed?.length ?? 0), 0) <= 4)

// Operators choose the local checkouts. No channel or PWA command can add a path.
export function readProjects(file: string, specialist = false) {
  try {
    const info = lstatSync(file)
    if (
      !info.isFile() ||
      info.size > 32768 ||
      info.mode & 0o022 ||
      (process.getuid && info.uid !== process.getuid())
    )
      throw new Error()
    const settings: unknown = JSON.parse(readFileSync(file, 'utf8'))
    const entries = specialist ? specialistProjects.parse(settings) : projects.parse(settings)
    const primary = entries.map(({ repo, path, aliases, ref }) => ({
      repo,
      path,
      aliases,
      ref: ref ?? 'HEAD',
    }))
    // Only the operator may include a second revision. It must reside in the
    // same approved checkout and cannot name an arbitrary Git expression.
    const extra = entries.flatMap(
      ({ repo, path, aliases, reviewed = [] }: z.infer<typeof specialistProjects>[number]) =>
        [...new Set(reviewed)].map((name) => ({
          repo,
          path,
          aliases,
          ref: 'refs/piteser/reviewed/' + name,
        })),
    )
    return [...extra, ...primary]
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn(
        file.endsWith('specialist-projects.json')
          ? 'Specialist project research disabled. Check specialist-projects.json and its permissions.'
          : 'Project research disabled. Check projects.json and its permissions.',
      )
    return undefined
  }
}

export function projectResearch(file: string): ResearchSource | undefined {
  const entries = readProjects(file)
  if (entries) return (text, signal) => searchProjects(text, entries, signal)
}

type Decision = {
  decision: NonNullable<SlackResearch['decision']>
  summary: string
  nextStep: string
}

// Advice for the owner. No recommendation grants a write or authorizes delivery.
export function recommend(text: string, result: SearchResult): Decision {
  if (!result.checked && !result.unavailable)
    return {
      decision: 'clarify',
      summary: 'There was too little detail to start a project search.',
      nextStep: 'Ask for the project name and the exact title of the feature or job.',
    }
  const exact = result.hits.filter((hit) => hit.exact)
  const scheduled = /\b(?:weekly|monday|every week)\b/i.test(text)
  if (movingFromChatToSlack(text)) {
    // A matching report title in an unrelated transport is not enough.
    const sources = exact.filter(
      (hit) =>
        hit.terms.includes('google chat') &&
        (!scheduled || hit.terms.some((term) => term === 'weekly' || term === 'monday')),
    )
    if (sources.length !== 1 || result.unavailable) {
      const daily =
        scheduled &&
        !sources.length &&
        result.hits.find(
          (hit) =>
            hit.terms.includes('daily') &&
            hit.terms.includes('telegram') &&
            !hit.terms.includes('google chat'),
        )
      return {
        decision: 'clarify',
        summary: daily
          ? 'Hold the migration. The lead in ' +
            daily.repo +
            ' points to daily Telegram delivery. The weekly Google Chat sender is still unconfirmed.'
          : 'Hold the migration. The search could not identify a unique Google Chat sender' +
            (scheduled ? ' for the weekly post.' : '.'),
        nextStep:
          'Ask for a link to the last Google Chat post and the name of the sending app. Keep delivery active until a Slack post is verified.',
      }
    }
    return {
      decision: 'review',
      summary:
        'A possible sender was found in ' +
        sources[0]!.repo +
        '. Changing destinations affects a shared channel.',
      nextStep:
        'Confirm the running job and get approval for the Slack destination. Verify a delivery there before retiring the Google Chat post.',
    }
  }
  if (exact.length !== 1 || result.unavailable)
    return {
      decision: 'clarify',
      summary: result.unavailable
        ? 'Some projects could not be checked. The search is incomplete.'
        : exact.length
          ? 'Several source files match. The target is ambiguous.'
          : 'No exact source match. Related files are leads only.',
      nextStep:
        'Confirm the repository and ask for a link to the specific file, job or example before making changes.',
    }
  const match = exact[0]!
  // Only a narrowly described, reversible wording fix can get a start-now recommendation.
  const wording =
    /^(?:please\s+)?(?:fix|correct) (?:the |a )?(?:typo|spelling) (?:in|on) ["“][\p{L}\p{N} '’-]{4,64}["”][.!]?$/iu
  if (
    wording.test(text.trim()) &&
    !/\b(?:deploy|production|secret|token|permission|auth|billing|payment|delete|send|publish|slack|webhook)\b/i.test(
      text,
    )
  )
    return {
      decision: 'implement',
      summary: 'One exact match in ' + match.repo + ' for a small wording fix.',
      nextStep:
        'Prepare a minimal patch and run the relevant tests. Review the diff before merging.',
    }
  return {
    decision: 'review',
    summary: 'One source match in ' + match.repo + '. The requested change needs review.',
    nextStep: 'Check the evidence and agree on scope, testing and rollback before making changes.',
  }
}

// Research has its own projection, so an acknowledgement and a background scan
// can finish in either order without overwriting a reply claim or its version.
export class MentionResearch {
  private readonly store: Store
  private readonly source: ResearchSource | undefined
  private readonly shutdown: AbortSignal
  private readonly jobs = new Set<Promise<void>>()
  private readonly detach: () => void

  constructor(store: Store, shutdown: AbortSignal, source?: ResearchSource) {
    this.store = store
    this.shutdown = shutdown
    this.source = source
    for (const study of store.list('slackResearch')) {
      if (study.status === 'running') this.fail(study)
    }
    this.detach = store.subscribe(({ type, id }) => {
      if (type !== 'slack.research_requested') return
      const work = Promise.resolve().then(() => this.run(id))
      this.jobs.add(work)
      void work.then(
        () => this.jobs.delete(work),
        () => {
          this.jobs.delete(work)
          console.error('Could not persist mention research.')
        },
      )
    })
  }

  get enabled() {
    return !!this.source && !this.shutdown.aborted
  }

  request(key: string, request: SlackRequest) {
    if (!this.enabled) throw new AgentError('Project research is unavailable.', 503)
    const study = this.store.read('slackResearch', request.id)
    if (
      study?.resolved ||
      study?.status === 'running' ||
      (request.status !== 'pending' && request.status !== 'failed' && !slackCheckClosed(request))
    )
      throw new AgentError('Check the current mention before starting research.', 409)
    if (!request.text.trim()) throw new AgentError('This mention has no text to research.')
    if (this.jobs.size >= 2) throw new AgentError('Research is busy. Try again shortly.', 429)
    this.store.commit(key, {
      type: 'slack.research_requested',
      slackResearch: {
        id: request.id,
        runId: randomUUID(),
        status: 'running',
        startedAt: Date.now(),
      },
    })
    return 'Research started.'
  }

  resolve(key: string, request: SlackRequest, runId: string) {
    const study = this.store.read('slackResearch', request.id)
    if (
      !slackCheckClosed(request) ||
      !study ||
      study.runId !== runId ||
      study.resolved ||
      study.status === 'running'
    )
      throw new AgentError('Check the current mention before marking it done.', 409)
    this.store.commit(key, { type: 'slack.resolved', slackResearch: { ...study, resolved: true } })
    return 'Marked done.'
  }

  private fail(study: SlackResearch) {
    this.store.commit(null, {
      type: 'slack.research_failed',
      slackResearch: {
        id: study.id,
        runId: study.runId,
        startedAt: study.startedAt,
        status: 'failed',
        finishedAt: Date.now(),
        summary:
          'The project search could not finish. Check the configured checkouts and try again.',
      },
    })
  }

  private async run(id: string) {
    const study = this.store.read('slackResearch', id)
    if (study?.status !== 'running') return
    const request = this.store.read('slackRequest', id)
    if (!request || !this.source || this.shutdown.aborted) return this.fail(study)
    try {
      const result = await this.source(request.text, this.shutdown)
      if (this.shutdown.aborted || (!result.checked && result.unavailable)) return this.fail(study)
      this.store.commit(null, {
        type: 'slack.research_completed',
        slackResearch: {
          ...study,
          status: 'completed',
          finishedAt: Date.now(),
          checked: result.checked,
          unavailable: result.unavailable,
          evidence: result.hits,
          ...recommend(request.text, result),
        },
      })
    } catch {
      this.fail(study)
    }
  }

  close() {
    this.detach()
    return Promise.allSettled(this.jobs)
  }
}
