import { performance } from 'node:perf_hooks'
import { Agent, Store } from '@piteser/agent'
import { readIntake } from '@piteser/agent/operations/intake'
import { readWork } from '@piteser/agent/operations/work'
import { identity } from '../fixture.ts'

// Manual measurement, kept outside deterministic replay. No live adapter,
// network listener or device data. Both projections share one admitted set.
const store = new Store(':memory:')
const offline = (): never => {
  throw new Error('The benchmark has no external adapters.')
}
const agent = new Agent(
  store,
  { providers: () => [], generate: offline },
  { connections: [], lookup: offline },
)

function measure(query: string, read: () => string | undefined, expected: string) {
  const durations: number[] = []
  for (let i = 0; i <= 100; i++) {
    const start = performance.now()
    const id = read()
    durations.push(performance.now() - start)
    if (id !== expected) throw new Error('The requested receipt was not found.')
  }
  const first = durations.shift()!
  durations.sort((a, b) => a - b)
  console.log(
    query +
      ' (ms) · first ' +
      first.toFixed(2) +
      ' · warm median ' +
      durations[49]!.toFixed(3) +
      ' · warm p95 ' +
      durations[94]!.toFixed(3),
  )
}

try {
  agent.slackInbox.bind({ ...identity, send: offline }, false, false)
  await agent.slackInbox.receive({
    teamId: identity.teamId,
    appId: identity.appId,
    channelId: 'CSAMPLE',
    sender: 'human',
    senderId: 'UMAYA',
    threadTs: '1700012345.000001',
    messageTs: '1700012345.000001',
    eventId: 'E1',
    text: 'Where did the report stop?',
  })
  const sample = store.list('slackRequest')[0]!
  const ref = { kind: 'slack', id: sample.id } as const
  let existing = 1
  for (const size of [100, 3000]) {
    // Insert distinct admitted thread roots without benchmarking admission.
    const rows = Array.from({ length: size - existing }, (_, i) => {
      const n = existing + i
      const id = 'message:synthetic-' + n
      const ts = String(1700012345 + n) + '.000001'
      return {
        type: 'slack.mention_received' as const,
        slackRequest: {
          ...sample,
          id,
          eventId: 'E' + (n + 1),
          threadTs: ts,
          messageTs: ts,
          routing: { ...sample.routing!, workId: id },
        },
      }
    })
    store.commit(null, ...rows)
    existing = size
    console.log(size + ' synthetic Slack threads')
    measure(
      'Work',
      () => {
        const result = readWork(agent, { lookup: ref })
        if (result.total !== size) throw new Error('Incorrect number of outcomes.')
        return result.items[0]?.id
      },
      ref.id,
    )
    measure(
      'Intake',
      () => {
        const result = readIntake(agent, { focus: ref })
        return result.view === 'source' ? result.detail?.item.ref.id : undefined
      },
      ref.id,
    )
  }
} finally {
  await agent.close()
}
