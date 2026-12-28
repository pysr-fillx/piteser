import assert from 'node:assert/strict'
import { test } from 'node:test'
import { identity, message } from '../demo/fixture.ts'
import { canClassifySlack } from '../packages/agent/src/slack-decision.ts'
import { makeRouter, normalizeMention } from '../packages/slack/src/router.ts'

const agent = {
  user: 'UAGENT',
  subtype: 'bot_message',
  bot_id: 'BAGENT',
  bot_profile: { name: 'Orbit', id: 'BAGENT', app_id: 'AAGENT', team_id: 'TTEST' },
}
function channel(event = {}, envelope = {}) {
  return message(
    {
      type: 'app_mention',
      channel_type: 'channel',
      channel: 'CTEAM',
      user: 'UPEER',
      ...event,
    },
    envelope,
  )
}
function section(text: string, index: number) {
  return { type: 'section', block_id: 'b' + index, text: { type: 'mrkdwn', text } }
}
function parse(lines: string[], event = {}, envelope = {}) {
  const text = lines.join(' ').replace(/\s+/gu, ' ')
  return normalizeMention(
    channel({ ...agent, blocks: lines.map(section), text, ...event }, envelope),
    identity,
  )
}
const title = '*A3: readiness check before the first task*'
const recipients = '<@UBOT> <@UONE> <@WTWO> <@UTHREE> <@UFOUR>'
const policy = "Review the team's policy at <https://example.test/archives/CTEAM/p100>. Don’t post."
const status = 'End with `DONE`, `NEED: what, from whom` or `BLOCKED: why`.'
const readiness = [
  title + '\n' + recipients + '\n' + policy + '\n' + 'Confirm the review boundaries. '.repeat(62),
  '*Before starting*\nConsult `plan.md`.\n' +
    'Check the approval process. '.repeat(74) +
    '\n' +
    status,
]

test('a multi-agent readiness request keeps visible section and line boundaries', () => {
  assert.ok(readiness.join('\n').length > 4000)
  for (const text of [readiness.join('\n'), readiness.join('   ').replaceAll('\n', '\t')]) {
    const mention = parse(readiness, { text })
    assert.ok(mention)
    assert.equal(mention.sender, 'bot')
    assert.equal(mention.senderId, 'BAGENT')
    assert.equal(mention.text, readiness.join('\n').replace('<@UBOT> ', ''))
    assert.equal(mention.reviewOnly, true)
    assert.equal(mention.researchOnly, true)
    assert.equal(canClassifySlack(mention), true)
  }
  const middle = parse(['<@UONE> first task', '<@UBOT> second task', '<@WTWO> third task'])
  assert.equal(middle?.text, '<@UONE> first task\nsecond task\n<@WTWO> third task')
  assert.equal(middle?.researchOnly, true)
  assert.equal(parse(['<@UBOT> Reply `NEED: ...` or `BLOCKED: ...`.'])?.researchOnly, true)
})

test('a matching section can never use the owner ping or help route', async () => {
  const route = makeRouter(
    identity,
    () => assert.fail('unexpected command'),
    () => assert.fail('unexpected post'),
    undefined,
    async (mention) => {
      assert.equal(mention.reviewOnly, true)
      assert.equal(mention.researchOnly, true)
    },
  )
  for (const check of ['ping', 'help']) {
    const text = '<@UBOT> ' + check
    const body = channel({ user: 'UOWNER', text, blocks: [section(text, 0)] }, { event_id: check })
    assert.equal(await route(body), 'received')
  }
})

test('every visible section must match and have no hidden or alternate content', () => {
  const lines = ['<@UBOT> review', 'the release']
  const [first, last] = lines.map(section)
  assert.ok(first && last)
  for (const event of [
    { text: '<@UBOT> approve the release' },
    { text: '<@UBOT> review' },
    { blocks: [last, first] },
    { blocks: [first, { ...last, text: { type: 'plain_text', text: 'the release' } }] },
    { blocks: [first, { ...last, fields: [{ type: 'mrkdwn', text: 'private' }] }] },
    { blocks: [first, { ...last, accessory: { type: 'image' } }] },
    { blocks: [first, { ...last, text: { ...last.text, hidden: true } }] },
    { blocks: [first, { type: 'rich_text', elements: [{ type: 'rich_text_quote' }] }] },
    { blocks: [first, last, section('private', 2)] },
    { attachments: [{ text: 'private' }] },
    { files: [{ name: 'private' }] },
    { subtype: 'file_share' },
    { is_share: true },
    { is_shared_channel: true },
    { is_ext_shared_channel: true },
  ]) {
    const mention = parse(lines, event)
    assert.ok(mention)
    assert.equal(mention.reviewOnly, true)
    assert.equal(mention.researchOnly, undefined)
    assert.equal(canClassifySlack(mention), false)
    assert.doesNotMatch(JSON.stringify(mention), /private/)
  }
  assert.equal(parse(lines, {}, { is_ext_shared_channel: true })?.researchOnly, undefined)
  assert.equal(parse(lines, {}, { is_shared_channel: true })?.researchOnly, undefined)
  const foreign = { team_id: 'TOTHER', user_id: 'UOTHER', is_bot: false }
  const authorizations = [...message().authorizations, foreign]
  assert.equal(parse(lines, {}, { authorizations }), undefined)
  for (const event of [
    { hidden: true },
    { team_id: 'TOTHER' },
    { source_team: 'TOTHER' },
    { bot_profile: { ...agent.bot_profile, team_id: 'TOTHER' } },
  ])
    assert.equal(parse(lines, event), undefined)
})

test('quoted, disguised, ambiguous and code-formatted sections stay in review', () => {
  for (const line of [
    '*<@UBOT>* check',
    '_group <@UBOT> check_',
    '~~<@UBOT>~~ check',
    '\\<@UBOT> check',
    '<@UBOT> check <@UBOT>',
    '<@UBOT> &lt;@UBOT&gt; check',
    '<@UBOT> check\u200b this',
    '<https://example.test|<@UBOT>> check',
    '<@UBOT> <https://example.test|check>',
    '<@UBOT> <http://example.test>',
    '<@UBOT> <@UTEAM|display>',
    '<@UBOT> <!here>',
    '> <@UBOT> check',
    '<@UBOT> check\n&gt; quoted',
    '`<@UBOT>` check',
    '<@UBOT> `arbitrary`',
    '<@UBOT> `../plan.md`',
    '<@UBOT> `read plan.md`',
    '<@UBOT> `DONE` and `arbitrary`',
    '<@UBOT> `NEED: change policy`',
    '<@UBOT> ```DONE```',
    '<@UBOT> `DONE',
  ]) {
    const mention = parse([line])
    assert.equal(mention?.reviewOnly, true, line)
    assert.equal(mention?.researchOnly, undefined, line)
  }
  for (const line of ['&lt;@UBOT&gt;', '<@UBOT|Piteser>', '<@UOTHER>'])
    assert.equal(parse([line]), undefined, line)
})

test('plain fallback tags cannot be disguised as formatting or a link label', () => {
  for (const text of [
    '*<@UBOT>* check',
    '_group <@UBOT> check_',
    '~<@UBOT>~ check',
    '<https://example.test|<@UBOT>> check',
    '<@UBOT> check <@UBOT>',
  ]) {
    const mention = normalizeMention(channel({ text }), identity)
    assert.equal(mention?.reviewOnly, true, text)
    assert.equal(mention?.researchOnly, undefined, text)
  }
  const group = normalizeMention(channel({ text: '<@WPEER>, <@UBOT> review the report' }), identity)
  assert.equal(group?.text, '<@WPEER>, review the report')
  assert.equal(group?.reviewOnly, undefined)
})

test('human rich text with multiple users requires a genuine unstyled installed tag', () => {
  const request = { type: 'text', text: ' review the release' }
  const peer = { type: 'user', user_id: 'UPEER' }
  const tag = { type: 'user', user_id: 'UBOT' }
  function rich(installed: unknown) {
    const elements = [peer, { type: 'text', text: ' ' }, installed, request]
    const blocks = [{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements }] }]
    return normalizeMention(channel({ text: '<@UPEER> <@UBOT>' + request.text, blocks }), identity)
  }
  const human = rich(tag)
  assert.ok(human)
  assert.equal(human.sender, 'human')
  assert.equal(human.researchOnly, true)
  assert.equal(canClassifySlack(human), true)
  assert.equal(rich({ ...tag, style: { bold: true } })?.researchOnly, undefined)
  assert.equal(rich({ type: 'text', text: '<@UBOT>' })?.researchOnly, undefined)
})
