import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answerEvidence, publicAnswer } from '../packages/agent/src/agent-answer.ts'

const source = { repo: 'team/app', sha: 'a1'.repeat(20) }
const match = { ...source, line: 9, terms: ['topic'], exact: false }

test('automatic answer evidence excludes private and historical results and resolves only host references', () => {
  const evidence = answerEvidence({
    checked: 1,
    unavailable: 0,
    hits: [
      { ...match, path: 'src/list.ts' },
      { ...match, path: 'src/other.ts', reviewed: true },
      { ...match, path: 'src/secrets.ts' },
      { ...match, path: 'src/admin/member.ts' },
      { ...match, path: 'ops/service.sh' },
      { ...match, path: '/home/operator/src/list.ts' },
      { ...match, path: 'src/index.ts', sha: 'invalid' },
    ],
    overview: [{ ...source, roots: ['unrelated'], workflows: ['deploy.yml'] }],
  })
  assert.deepEqual(evidence, {
    coverage: [],
    references: [
      {
        id: 'S1',
        repo: 'team/app',
        sha: 'a1a1a1a1',
        at: 'src/list.ts:9',
        fact: { keywordMatchOnly: ['topic'] },
      },
    ],
  })
  assert.equal(
    publicAnswer('Found a keyword match [S1].', evidence),
    'Source: team/app@a1a1a1a1\nFound a keyword match (src/list.ts:9).',
  )
  for (const text of [
    'Unsupported [S01]',
    'A [S1] B [S2]',
    'A [S1] B [file:3]',
    'Omitted citations',
    'Private address x@example.com [S1]',
    'U123456789 [S1]',
    'Check file (/home/operator/data) [S1]',
    'Call 192.0.2.1 [S1]',
    'We’ll apply it now [S1]',
    'Token=abc [S1]',
    'Customer credentials [S1]',
    'x'.repeat(2980) + ' [S1]',
  ])
    assert.equal(publicAnswer(text, evidence), undefined, text.slice(0, 50))
})

test('without references only a short NEED can go to the independent content check', () => {
  const empty = answerEvidence()
  const clarification = 'NEED Which project and endpoint should I check?'
  assert.equal(publicAnswer(clarification, empty), clarification)
  for (const reply of [
    'NEED',
    'NEED ' + 'x'.repeat(360),
    'NEED a snapshot.\nSeveral findings.',
    'NEED DONE',
    'NEED email addresses',
    'NEED a reference [S1]',
  ])
    assert.equal(publicAnswer(reply, empty), undefined)
})
