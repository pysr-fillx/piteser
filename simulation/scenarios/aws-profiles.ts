import assert from 'node:assert/strict'
import { createAwsConnector, readAwsSettings } from '@piteser/aws'
import { createIngestor } from '@piteser/core'
import type { RunCli } from '@piteser/core/cli'
import { EventStore } from '../../apps/bot/src/store.ts'
import { scenario } from '../harness.ts'

export default scenario('aws-profiles', async (sim) => {
  const settings = readAwsSettings({ PITESER_AWS_TARGETS: '*@*,default@us-east-1' })!
  const store = new EventStore(sim.directory)
  let cycle = 0
  const checked: string[] = []
  const reads: string[] = []
  const warnings: string[] = []
  const run: RunCli = async (command, args) => {
    sim.step(command, args)
    const option = (name: string) => args[args.indexOf(name) + 1]
    const reply = (value: unknown) => ({ stdout: JSON.stringify(value) })
    if (args[0] === 'configure' && args[1] === 'list-profiles') {
      if (cycle === 2) return { failed: true, stdout: 'never-log' }
      const names =
        cycle === 0 ? 'default\r\nexpired\r\nretired\r\ndefault\r\n' : 'default\nexpired\nnew\n'
      return { stdout: names }
    }
    const profile = option('--profile')
    switch (args[1]) {
      case 'get-caller-identity':
        checked.push(profile!)
        if (profile === 'expired' && cycle === 0) return { failed: true, stdout: 'never-log' }
        return reply(
          profile === 'default'
            ? '111111111111'
            : profile === 'expired'
              ? '222222222222'
              : '333333333333',
        )
      case 'describe-regions':
        return reply(
          profile === 'default' && cycle === 1 ? ['us-east-1', 'eu-west-1'] : ['us-east-1'],
        )
      case 'describe-sessions':
        if (option('--state') === 'Active') reads.push(profile + '@' + option('--region'))
        return reply({ Sessions: [] })
      case 'describe-alarm-history':
        return reply({ AlarmHistoryItems: [] })
      case 'list-clusters':
        return reply({ clusterArns: [] })
      case 'lookup-events':
        return reply({ Events: [] })
      default:
        throw new Error('Unexpected AWS command')
    }
  }
  const connector = createAwsConnector(settings, { run, report: (line) => warnings.push(line) })
  try {
    await connector.start(createIngestor(store.append).ingest, store.checkpoints('aws'))
    async function completeCycle() {
      await sim.advance(cycle ? 90_000 : 0)
      for (let i = 0; i < 4; i++) await sim.advance(550)
      return reads.splice(0).sort()
    }
    assert.deepEqual(await completeCycle(), ['default@us-east-1', 'retired@us-east-1'])
    assert.equal(warnings.length, 1)
    cycle++
    assert.deepEqual(await completeCycle(), [
      'default@eu-west-1',
      'default@us-east-1',
      'expired@us-east-1',
      'new@us-east-1',
    ])
    assert.equal(warnings.length, 1)
    cycle++
    assert.deepEqual(await completeCycle(), ['default@us-east-1'])
    assert.equal(warnings.length, 2)
    assert.ok(!checked.includes('*'))
    assert.doesNotMatch(warnings.join(' '), /never-log/)
  } finally {
    await connector.stop()
    store.close()
  }
})
