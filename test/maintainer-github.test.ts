import assert from 'node:assert/strict'
import { test } from 'node:test'
import { maintainerGithub } from '../packages/agent/src/maintainer-github.ts'

const signal = new AbortController().signal
const repo = 'Cashmine-ai/cashmine'
const web = 'https://github.com/' + repo
const base = 'repos/' + repo
const sha = 'a'.repeat(40)
const path = 'docs/adr/0239-coinbase-report-settlement.md'
const commit = { object: { type: 'commit', sha } }
const policy = {
  path,
  encoding: 'base64',
  content: Buffer.from(
    [
      'Internal text that must stay private',
      'For example, if the approved share is 80%, a 4 USD fee with 2.50 USD',
      'of commission earns 2 USDC. At a 5 USD reference fee that example saves 60%.',
      'Keep the executed-root claim path and 15 USDC minimum per exchange.',
      'Coinbase credit accumulates below the minimum.',
    ].join('\n'),
  ).toString('base64'),
}
const pull = {
  number: 42,
  title: 'Explain historical Cup credit',
  html_url: web.toLowerCase() + '/pull/42',
  state: 'closed',
  updated_at: '2026-12-29T08:03:02Z',
  pull_request: { merged_at: '2026-12-29T08:03:00Z' },
  body: 'Private PR body',
  author: 'Private participant',
}

test('a Coinbase payout question checks GitHub and distinguishes a pinned policy example from live status', async () => {
  const calls: string[] = []
  const result = await maintainerGithub(
    'Was the Coinbase payout paid at that rate? Who needs to approve? repo:elsewhere/private private-member',
    signal,
    async (endpoint) => {
      calls.push(endpoint)
      if (endpoint.startsWith('search/')) return { incomplete_results: false, items: [pull] }
      if (endpoint.endsWith('/heads/main')) return commit
      return policy
    },
  )
  assert.equal(result.status, 'ok')
  const request = new URL(calls[0]!, 'https://api.github.com')
  assert.equal(request.pathname, '/search/issues')
  assert.equal(request.searchParams.get('per_page'), '5')
  assert.equal(
    request.searchParams.get('q'),
    'repo:' + repo + ' is:pr is:merged in:title,body coinbase "Champions Cup"',
  )
  assert.deepEqual(calls.slice(1), [
    base + '/git/ref/heads/main',
    base + '/contents/' + path + '?ref=' + sha,
  ])
  assert.equal(result.repo, repo)
  assert.ok(Date.parse(result.checkedAt))
  assert.deepEqual(result.items, [
    {
      kind: 'pull',
      number: 42,
      title: pull.title,
      state: 'merged',
      url: web + '/pull/42',
      mergedAt: pull.pull_request.merged_at,
      updatedAt: pull.updated_at,
    },
  ])
  assert.deepEqual(result.policy, {
    url: web + '/blob/' + sha + '/' + path,
    minimumUsdcPerExchange: '15',
    example: {
      commissionSharePercent: '80',
      chargedFeeUsd: '4',
      eligibleCommissionUsd: '2.50',
      paybackUsdc: '2',
      standardFeeUsd: '5',
      totalSavingsPercent: '60',
    },
  })
  assert.doesNotMatch(
    JSON.stringify([calls, result]),
    /private|elsewhere|internal text|participant|approve/i,
  )
})

test('explicit references are deduplicated, bounded and restricted to the CashMine repository', async () => {
  const calls: string[] = []
  const result = await maintainerGithub(
    'PR #42, #42, issue 13, https://github.com/Cashmine-ai/cashmine/issues/7 and #5',
    signal,
    async (endpoint) => {
      calls.push(endpoint)
      if (endpoint.endsWith('/42')) return pull
      const number = Number(endpoint.split('/').at(-1))
      return {
        number,
        title: number === 13 ? 'token: private' : 'Revision scope',
        state: 'open',
        html_url: web + '/issues/' + number,
        updated_at: pull.updated_at,
      }
    },
  )
  assert.deepEqual(
    calls,
    [42, 13, 7].map((n) => base + '/issues/' + n),
  )
  assert.equal(result.items[1]?.state, 'open')
  assert.equal(result.items[1]?.kind, 'issue')
  assert.equal(result.items[2]?.title, 'Revision scope')
  assert.doesNotMatch(JSON.stringify(result), /private/i)
})

test('unsupported requests do not make calls and no matches differ from failed searches', async () => {
  const calls: string[] = []
  const read = async (endpoint: string) => {
    calls.push(endpoint)
    return { incomplete_results: false, items: [] }
  }
  for (const brief of [
    'help',
    'https://github.com/elsewhere/private/pull/123',
    '#12345678',
    'org/project#32',
  ])
    assert.equal((await maintainerGithub(brief, signal, read)).status, 'unsupported')
  assert.deepEqual(calls, [])
  assert.equal((await maintainerGithub('Verify payback', signal, read)).status, 'no_match')
  assert.equal(calls.length, 1)
})

test('GitHub results fail closed on oversized, incomplete, malformed or mismatched evidence', async () => {
  for (const data of [
    { incomplete_results: true, items: [pull] },
    { incomplete_results: false, items: Array(6).fill(pull) },
    {
      incomplete_results: false,
      items: [{ ...pull, html_url: 'https://github.com/other/private/pull/42' }],
    },
    { incomplete_results: false, items: [{ ...pull, updated_at: 'private' }] },
    { incomplete_results: false, items: [{ ...pull, state: 'open' }] },
  ]) {
    const result = await maintainerGithub('GitHub', signal, async () => data)
    assert.equal(result.status, 'unavailable')
    assert.doesNotMatch(JSON.stringify(result), /private/i)
  }
  assert.equal((await maintainerGithub('issue #7', signal, async () => pull)).status, 'unavailable')
})

test('one failed source preserves usable results without exposing provider errors or policy contents', async () => {
  const first = await maintainerGithub('Coinbase rate', signal, async (endpoint) => {
    if (endpoint.startsWith('search/')) throw new Error('private provider error')
    return endpoint.endsWith('/heads/main') ? commit : policy
  })
  assert.equal(first.searchUnavailable, true)
  assert.equal(first.policy?.minimumUsdcPerExchange, '15')
  for (const missing of [
    { ...policy, path: 'another.md' },
    ...['saves 61%.', 'saves 160%.'].map((invalid) => ({
      ...policy,
      content: Buffer.from(
        Buffer.from(policy.content, 'base64').toString('utf8').replace('saves 60%.', invalid),
      ).toString('base64'),
    })),
    { ...policy, content: Buffer.from('private').toString('base64') },
  ]) {
    const second = await maintainerGithub('Coinbase payout', signal, async (endpoint) => {
      if (endpoint.startsWith('search/')) return { incomplete_results: false, items: [pull] }
      return endpoint.endsWith('/heads/main') ? commit : missing
    })
    assert.equal(second.policyUnavailable, true)
    assert.equal(second.items[0]?.state, 'merged')
    assert.doesNotMatch(JSON.stringify([first, second]), /private/i)
  }
})

test('abort cancels the lookup without reporting a missing policy or no matches', async () => {
  let calls = 0
  const controller = new AbortController()
  const read = async (_endpoint: string, attempted: AbortSignal) => {
    calls++
    controller.abort()
    attempted.throwIfAborted()
  }
  await assert.rejects(maintainerGithub('Wallet', controller.signal, read), { name: 'AbortError' })
  await assert.rejects(maintainerGithub('Wallet', controller.signal, read), { name: 'AbortError' })
  assert.equal(calls, 1)
})
