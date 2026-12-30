import { homedir } from 'node:os'
import { join } from 'node:path'
import { createAuthorizer } from '@piteser/core/authorization'
import { investigate } from '../investigate.ts'
import { loadPlatform, type Platform } from '../platform.ts'
import { parseEvent, type EventScope } from './events.ts'
import { AutomationQueue, type AutomationRule } from './queue.ts'

type Request = { mode: 'receive'; payload: unknown } | { mode: 'drain' }

export async function automate(platform: Platform, request: Request) {
  const {
    settings: { github, aws },
    model,
    directory,
    policy,
  } = platform
  const scope: EventScope = {
    ...(github && { repository: github.repository }),
    ...(aws?.alarmName && {
      accountId: aws.target.accountId,
      region: aws.target.region,
      alarmName: aws.alarmName,
    }),
  }
  const rules: AutomationRule[] = []
  const identity = { serviceId: 'monitor', agentId: 'investigator' }
  if (github?.automate) rules.push({ source: 'github', ...identity })
  if (aws?.automate) rules.push({ source: 'aws', ...identity })

  const parsed = request.mode === 'receive' ? parseEvent(request.payload, scope) : undefined
  if (parsed === null) return { outcome: 'ignored', attempted: 0, failed: 0 }
  if (request.mode === 'drain' && !model) throw new Error('Configure a model before draining.')

  const queue = new AutomationQueue(directory)
  try {
    const outcome = parsed ? queue.record(parsed, rules) : 'drain'
    if (
      outcome === 'duplicate' ||
      (parsed && !rules.some(({ source }) => source === parsed.source))
    )
      return { outcome, attempted: 0, failed: 0 }
    if (!model) return { outcome: 'queued', attempted: 0, failed: 0 }

    // Service runs may correlate deployments and service health. Never inherit
    // the operator's private messages or make a write available to the model.
    const tools = platform.tools.filter(({ definition }) => {
      const source = definition.resource.connection.integration
      return definition.effect === 'read' && (source === 'github' || source === 'aws')
    })
    const authorize = createAuthorizer(policy)
    let failed = 0
    const attempted = await queue.process(
      scope,
      rules,
      async ({ context, event, prompt }) => {
        try {
          if (
            !tools.some(
              ({ definition }) =>
                definition.resource.connection.integration === event.source &&
                authorize(context, definition).allowed,
            )
          )
            throw new Error('No access to triggering source.')
          const result = await investigate(
            { directory, policy, tools, model },
            context,
            prompt,
            new AbortController().signal,
          )
          return result.answer
        } catch (error) {
          failed++
          throw error
        }
      },
      parsed,
    )
    return { outcome, attempted, failed }
  } finally {
    queue.close()
  }
}

async function input(): Promise<Request> {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === 'drain') return { mode: 'drain' }
  if (args.length || process.stdin.isTTY) throw new Error('Invalid automation command.')
  const parts: Buffer[] = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > 1_048_576) throw new Error('Delivery too large.')
    parts.push(chunk)
  }
  return {
    mode: 'receive',
    payload: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts))),
  }
}

if (import.meta.main) {
  try {
    const directory =
      process.env.PITESER_DATA_DIR?.trim() || join(homedir(), '.local/share/piteser/ingest')
    const result = await automate(loadPlatform(directory), await input())
    console.log(JSON.stringify(result))
    if (result.failed) process.exitCode = 1
  } catch {
    console.error(
      'Check the tool configuration and provide one JSON delivery on stdin, or use drain with a model.',
    )
    process.exitCode = 1
  }
}
