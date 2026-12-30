import { setTimeout as waitForReport } from 'node:timers/promises'
import { Agent, Store } from '@piteser/agent'
import { recordAnnouncement } from '@piteser/agent/announcements'
import { brief, inboxKey, inboxTarget, type Command } from '@piteser/core'
import { readTools, type ToolProbes } from '@piteser/agent/operations/tools'
import { factory } from './factory.ts'
import { incidentTask, seedDeliveryReviews, seedDirectMessages } from './history.ts'
import { investigations } from './requests.ts'

// Only the demo and browser journey use this host. Each process starts with
// a new, private directory. Never load app configuration or real adapters.
export async function syntheticOperations(directory: string) {
  const replay = factory()
  const { config } = replay
  const assignment = 'Compare this week’s delivery times'
  const agent = new Agent(
    new Store(directory),
    {
      ...config.models,
      async *generate(input, signal, usage) {
        if (input.assignment && input.prompt === incidentTask)
          throw new Error('Simulated sample collection failure')
        if (input.assignment && input.prompt === assignment) {
          // Let the dashboard show both the active job and the review that follows.
          await waitForReport(60_000, undefined, { signal, ref: false })
          yield 'Four digests arrived on time. Friday arrived 20 minutes late.'
          return
        }
        yield* config.models.generate(input, signal, usage)
      },
    },
    config.services,
    config.channels,
  )
  agent.slackInbox.bind(config.slack, true, true)
  const deliver = replay.connect(agent)
  try {
    let sequence = 0
    const command = (cmd: Command) => agent.dispatch('demo-' + ++sequence, cmd, 'web', 'device')
    for (const [title, botId, done] of [
      ['Review the release checklist', 'reviewer', false],
      ['Outline next week’s support rota', 'planner', false],
      ['Verify the new export format', 'reviewer', true],
      ['Prepare the incident recap', 'planner', true],
    ] as const) {
      await command({ type: 'task.create', title, botId })
      const task = agent.store.list('task').find((t) => t.title === title)!
      if (done) await command({ type: 'task.set', id: task.id, done: true })
      if (title.startsWith('Review'))
        await command({
          type: 'task.create',
          title: 'Draft release notes',
          botId: 'planner',
          dependsOn: [task.id],
        })
    }
    // Synthetic, completed checks. The demo never opens an X account.
    recordAnnouncement(agent.store, {
      project: 'cashmine',
      releaseId: 7,
      tag: 'v2026.12.20.1',
      attemptedAt: Date.now() - 120000,
      status: 'posted',
    })
    recordAnnouncement(agent.store, {
      project: 'fillx',
      releaseId: 7,
      tag: 'v0.4.70',
      attemptedAt: Date.now() - 60000,
      status: 'unknown',
    })
    await seedDeliveryReviews(agent, command)
    await seedDirectMessages(agent)

    for (const sample of [...investigations].reverse()) {
      for (const part of ['opener', 'reply'] as const) {
        const id = await deliver(sample, part)
        if (!['workers', 'prices', 'fees', 'bybit', 'alarm', 'toobit'].includes(sample.key))
          continue
        const request = agent.store.read('slackRequest', id)!
        replay.delivery(
          part === 'reply' && sample.key === 'alarm'
            ? 'unknown'
            : part === 'reply' && sample.key === 'toobit'
              ? 'failed'
              : 'sent',
        )
        await command({ type: 'slack.reply', id, version: request.version, text: sample.outcome })
        const inbox = brief(agent.snapshot(), Date.now())
        const item = inbox.decisions.find(
          (entry) => entry.kind === 'mention' && entry.value.id === id,
        )
        if (item?.kind === 'mention' && item.assignment) {
          const { expected } = inboxTarget(item, inbox.records.get(inboxKey(item)))
          await command({
            type: 'inbox.review',
            kind: 'mention',
            id,
            runId: item.assignment.id,
            expected,
          })
        }
      }
    }
    await command({ type: 'task.create', title: assignment, botId: 'reviewer' })
    const active = agent.store.list('task').find((task) => task.title === assignment)!
    await command({ type: 'task.run', id: active.id })
    const toolProbes: ToolProbes = {
      notion: {
        method: 'notion-identity',
        async run() {
          return 'verified'
        },
      },
      slack: {
        method: 'slack-installation',
        async run() {
          return 'verified'
        },
      },
      github: {
        method: 'github-public',
        async run() {
          return 'reachable'
        },
      },
      telegram: {
        method: 'telegram-identity',
        async run() {
          return 'unauthorized'
        },
      },
    }
    for (const check of ['slack', 'github', 'telegram'] as const)
      await readTools(agent, { check }, toolProbes)

    return {
      agent,
      options: { toolProbes, simulated: true },
      async close() {
        await agent.close()
      },
    }
  } catch (error) {
    await agent.close()
    throw error
  }
}
