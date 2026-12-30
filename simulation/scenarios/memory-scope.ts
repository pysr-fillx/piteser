import assert from 'node:assert/strict'
import type { Command } from '@piteser/core'
import { createChannelHandler } from '../../apps/bot/src/channels/handler.ts'
import { scenario } from '../harness.ts'

export default scenario('memory-scope', async (sim) => {
  for (const source of ['slack', 'telegram'] as const) {
    const contexts: string[][] = []
    const app = await sim.boot({
      channels: { slack: true, telegram: true },
      models: {
        providers: () => [
          { id: 'cod', label: 'Local', available: true, models: ['test'], defaultModel: 'test' },
        ],
        async *generate(input) {
          contexts.push(input.memories)
          if (input.prompt === 'By reef I mean a shoal.') bind('1001')
          if (input.prompt === 'Propose a note')
            yield '{"piteser":{"kind":"memory","text":"Canary approved"}}'
          else yield 'Saved response'
        },
      },
    })
    let sequence = 0
    let owner = '1001'
    const account = () =>
      source === 'slack' ? (['TTEST', 'ATEST', owner] as const) : (['7001', owner] as const)
    const bind = (next: string) => {
      owner = next
      createChannelHandler(app.agent).bindAccount!(source, account())
    }
    const dm = (text: string) =>
      createChannelHandler(app.agent)({
        source,
        account: account(),
        conversation: ['main'],
        deliveryId: 'message-' + ++sequence,
        text,
      })
    const command = (command: Command, status = 200) =>
      app.send('/api/commands', { requestId: 'memory-' + ++sequence, command }, status)
    const web = (prompt: string) =>
      app.agent.run(
        { threadId: 'web', runId: 'web-' + ++sequence, provider: 'cod', model: 'test', prompt },
        'web',
        () => {},
        undefined,
        'paired',
      )
    const saved = (text: string) => {
      const note = app.agent.snapshot().memories.find((m) => m.text === text)
      assert.ok(note, text)
      return note
    }
    const overview = 'What do you remember about me?'
    async function recall(expected: string[]) {
      await dm('ask ' + overview)
      assert.deepEqual(contexts.at(-1)?.toSorted(), expected.toSorted())
      await web(overview)
      assert.deepEqual(contexts.at(-1)?.toSorted(), expected.toSorted())
    }

    const shared = 'Shared web annotation'
    await command({ type: 'memory.save', text: shared })
    await command({ type: 'memory.save', text: 'Launch means a release.' })
    await web('Dock means a landing.')
    bind('1001')
    assert.equal(await dm('remember Canary manual'), 'Saved to memory.')
    await dm('remember Event means a festival.')
    await dm('ask Propose a note')
    const approval = app.agent.snapshot().approvals[0]!
    const threadId = approval.threadId!
    await command({ type: 'approval.decide', id: approval.id, approve: true })
    assert.equal(saved('Canary approved').learned, undefined)
    await dm('ask Harbor is our app.')
    await dm('ask Lighthouse is our app.')
    await dm('ask By dock I mean a depot.')
    const corrected = saved('By dock I mean a depot.')
    assert.equal(corrected.learned?.threadId, threadId)
    await command({
      type: 'memory.update',
      id: corrected.id,
      expected: corrected.text,
      text: 'Canary edited',
    })
    await dm('ask Launch means a celebration.')
    const replacement = app.agent.snapshot().memoryConflicts![0]!
    await command({
      type: 'memory.resolve',
      id: replacement.id,
      revision: replacement.revision,
      choice: 'replace',
    })
    await web('Event means a signal.')
    const review = app.agent.snapshot().memoryConflicts![0]!
    assert.equal(review.id, saved('Event means a festival.').id)
    await web('I like short answers.')
    await dm('remember I prefer detailed replies.')
    assert.deepEqual(app.agent.memoryHistory().candidates, [])
    const originals = app.agent.snapshot().memories.filter((m) => m.text !== shared)
    assert.equal(originals.length, 8)
    const retained = originals.filter((m) => !m.learned)
    const manual = saved('Canary manual')
    await recall([shared, ...originals.map((m) => m.text)])
    assert.match((await dm('memories')) ?? '', /Canary approved/)
    sim.step(
      'Direct commands, approved notes and corrections are recalled by the original owner',
      source,
    )

    const before = app.store.revision
    bind('1002')
    const state = app.agent.snapshot()
    assert.deepEqual(
      state.memories.map((m) => m.text),
      [shared],
    )
    assert.deepEqual(state.memoryConflicts, [])
    assert.doesNotMatch(JSON.stringify(state), /Canary|accountKey/)
    assert.ok(
      app.store
        .read('thread', 'web')!
        .turns.some((turn) => turn.learnedMemoryIds?.includes(corrected.id)),
    )
    assert.ok(!JSON.stringify(app.agent.readThread('web')).includes(corrected.id))
    assert.equal(await dm('memories Canary'), 'No matching memories.')
    for (const { id, text } of originals) {
      assert.match((await dm('forget ' + id)) ?? '', /No matching ID/)
      await command({ type: 'memory.update', id, expected: text, text: 'Wrong account' }, 404)
      await command({ type: 'memory.forget', id }, 404)
    }
    await command(
      { type: 'memory.resolve', id: review.id, revision: review.revision, choice: 'replace' },
      409,
    )
    const preview = app.agent.memoryHistory()
    assert.deepEqual(
      preview.candidates.map((m) => m.text),
      ['I like short answers.'],
    )
    bind('1001')
    await command(
      {
        type: 'memory.import',
        ids: preview.candidates.map((item) => item.id),
        revision: preview.revision,
      },
      409,
    )
    assert.equal(app.store.revision, before)
    bind('1002')
    await recall([shared])
    await dm('ask Event means a phenomenon.')
    await dm('ask Lighthouse is our app.')
    const other = saved('Lighthouse is our app.')
    assert.ok(!originals.some((m) => m.id === other.id))
    await recall([shared, 'Event means a phenomenon.', other.text])
    sim.step(
      'A rebind removes hidden definitions, conflicts, duplicates and recall before the next write',
      source,
    )

    await app.restart()
    assert.equal(saved(manual.text).id, manual.id)
    assert.ok(app.agent.snapshot().memories.some((item) => item.id === other.id))
    bind('1002')
    await recall([shared, 'Event means a phenomenon.', other.text])
    bind('1001')
    await recall([shared, ...originals.map((m) => m.text)])
    await command({ type: 'thread.delete', id: threadId })
    await recall([shared, ...retained.map((m) => m.text)])
    await app.restart()
    bind('1002')
    await recall([shared, 'Event means a phenomenon.', other.text])
    assert.doesNotMatch((await dm('memories')) ?? '', /Canary|celebration/)
    bind('1001')
    await recall([shared, ...retained.map((m) => m.text)])
    assert.equal(await dm('forget ' + manual.id), 'Memory removed.')
    await app.restart()
    bind('1001')
    await recall([shared, ...retained.filter((m) => m.id !== manual.id).map((m) => m.text)])
    sim.step(
      'Standalone history stays available and retained notes keep their owner after thread deletion',
      source,
    )

    await dm('ask Reef means a coral shelf.')
    const reef = saved('Reef means a coral shelf.')
    bind('1002')
    const slow = await web('By reef I mean a shoal.')
    assert.equal(slow.learnedMemoryIds, undefined)
    assert.equal(saved(reef.text).id, reef.id)
    sim.step('A slow correction cannot overwrite a note hidden when the prompt was sent', source)
  }
})
