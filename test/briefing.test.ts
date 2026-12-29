import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Approval, Bot, SlackRequest, Task, TaskWork, ThreadSummary } from '@piteser/core'
import { brief } from '../apps/web/src/brief.ts'
import {
  channelName,
  displayBrief,
  mentionStatus,
  mentionSubject,
  mentionText,
  senderName,
} from '../apps/web/src/mention.ts'

const bot: Bot = {
  id: 'reviewer',
  name: 'Reviewer',
  role: 'Check the plan.',
  provider: 'cod',
  model: 'test',
  coordinator: false,
}
const task: Task = { id: 'plan', title: 'Check the milestones', createdAt: 1, done: false }
const work: TaskWork = { id: 'work', bot, startedAt: 2, approvalId: 'ask', status: 'running' }
const approval: Approval = {
  id: 'ask',
  action: { kind: 'delegate', title: task.title, bot },
  createdAt: 1,
  status: 'pending',
  source: 'slack',
}

test('the brief follows one delegation through approval, review and sign-off without counting it twice', () => {
  const project = (status: Approval['status'], active?: Task) =>
    brief({
      approvals: [{ ...approval, status, taskId: active?.id }],
      tasks: active ? [active] : [],
      threads: [],
    })
  assert.equal(project('pending').decisions[0]?.value.id, approval.id)
  const started = project('running', { ...task, work })
  assert.deepEqual(
    started.following.map((item) => item.value.id),
    [task.id],
  )
  assert.equal(started.decisions.length, 0)
  const reported: Task = {
    ...task,
    work: { ...work, status: 'completed', finishedAt: 3, report: 'Ready to review' },
  }
  const ready = project('completed', reported)
  assert.deepEqual(
    ready.decisions.map((item) => item.value.id),
    [task.id],
  )
  assert.equal(ready.handled.length + ready.following.length, 0)
  const finished = project('completed', { ...reported, done: true })
  assert.equal(finished.decisions.length + finished.following.length, 0)
  assert.deepEqual(
    finished.handled.map((item) => item.value.id),
    [task.id],
  )
  assert.deepEqual(project('completed', reported), ready)
})

test('failures need a decision, stopped work remains open and old reports stay archived', () => {
  const { decisions, following, handled } = brief({
    tasks: [
      { ...task, work: { ...work, status: 'failed', finishedAt: 20 } },
      { ...task, id: 'stopped', work: { ...work, status: 'cancelled', finishedAt: 3 } },
      { ...task, id: 'reassigned', workHistory: [{ ...work, status: 'completed', report: 'Old' }] },
    ],
    approvals: [
      { ...approval, id: 'new', createdAt: 10 },
      { ...approval, taskId: task.id, status: 'failed' },
      { ...approval, id: 'denied', status: 'denied' },
    ],
    threads: [],
  })
  assert.deepEqual(
    decisions.map((item) => item.value.id),
    [task.id, 'new'],
  )
  assert.deepEqual(
    following.map((item) => item.value.id),
    ['stopped', 'reassigned'],
  )
  assert.deepEqual(handled, [])
})

test('personal actions count only once and a failed search never appears as handled', () => {
  const search = { kind: 'search', service: 'github', query: 'issues' } as const
  const { following, handled } = brief({
    tasks: [task],
    approvals: [
      { ...approval, status: 'completed', action: { kind: 'task', title: task.title } },
      { ...approval, action: search, status: 'running', id: 'busy', createdAt: 3 },
      { ...approval, action: search, status: 'completed', id: 'searched' },
      { ...approval, action: search, status: 'failed', id: 'failed' },
      {
        ...approval,
        action: { kind: 'memory', text: 'Note' },
        status: 'completed',
        id: 'note',
        createdAt: 2,
      },
    ],
    threads: [],
  })
  assert.deepEqual(
    following.map((item) => item.value.id),
    ['busy', task.id],
  )
  assert.deepEqual(
    handled.map((item) => item.value.id),
    ['note', 'searched'],
  )
})

test('the activity shortcut follows channel timestamps independently of pins and private activity', () => {
  const state = { tasks: [], approvals: [] }
  const thread: ThreadSummary = {
    id: 'mine',
    source: 'web',
    updatedAt: 10,
    title: 'Plan',
    running: false,
  }
  assert.equal(brief({ ...state, threads: [thread] }).latest, undefined)
  const threads: ThreadSummary[] = [
    thread,
    { ...thread, id: 'pinned', source: 'telegram', updatedAt: 2, pinned: true },
    { ...thread, id: 'new', source: 'slack', updatedAt: 7 },
  ]
  assert.equal(brief({ ...state, threads }).latest?.id, 'new')
  assert.deepEqual(
    threads.map((item) => item.id),
    ['mine', 'pinned', 'new'],
  )
})

test('Slack mentions stay separate from chats and move through the briefing by last update', () => {
  const mention = (status: SlackRequest['status'], updatedAt: number): SlackRequest => ({
    id: status,
    version: 1,
    teamId: 'TTEAM',
    appId: 'AAPP',
    channelId: 'CRELEASES',
    sender: 'bot',
    senderId: 'BATLAS',
    messageTs: '1781000000.000001',
    threadTs: '1781000000.000001',
    text: 'ping',
    reason: 'Agent mention',
    createdAt: 1,
    updatedAt,
    status,
    automatic: status === 'sent',
  })
  const sent = mention('sent', 9)
  const requests = [
    mention('pending', 2),
    mention('sending', 3),
    sent,
    mention('failed', 5),
    mention('unknown', 7),
    mention('dismissed', 8),
  ]
  const state = {
    tasks: [],
    approvals: [{ ...approval, createdAt: 6 }],
    threads: [
      { id: 'dm', title: 'Slack DM', source: 'slack' as const, running: false, updatedAt: 4 },
    ],
    slackRequests: requests,
  }
  const { decisions, following, handled, latest } = brief(state)
  assert.deepEqual(
    decisions.map((item) => item.value.id),
    ['unknown', approval.id, 'failed', 'pending'],
  )
  assert.deepEqual(
    following.map((item) => item.value.id),
    ['sending'],
  )
  assert.deepEqual(
    handled.map((item) => item.value.id),
    ['sent', 'dismissed'],
  )
  assert.equal(latest, sent)
  assert.equal(brief({ ...state, slackRequests: requests.slice(0, 2) }).latest?.id, 'dm')
  assert.equal(state.threads.length, 1)
  assert.equal(senderName(sent), 'BATLAS')
  assert.equal(channelName(sent), '#CRELEASES')
  assert.equal(mentionStatus(sent), 'Auto-replied')
  assert.equal(mentionStatus(mention('unknown', 7)), 'Check Slack')
  const update: SlackRequest = {
    ...mention('pending', 10),
    observed: 'thread',
    intent: 'ignore',
  }
  const filed = brief({ ...state, approvals: [], slackRequests: [update] })
  assert.equal(filed.handled[0]?.value, update)
  assert.equal(filed.decisions.length, 0)
  assert.equal(mentionStatus(update), 'Handled')
  const direct: SlackRequest = { ...mention('pending', 15), intent: 'ignore' }
  const investigating: SlackRequest = {
    ...update,
    research: { id: update.id, runId: 'run', startedAt: 11, status: 'running' },
  }
  const active = brief({ ...state, approvals: [], slackRequests: [direct, investigating] })
  assert.deepEqual(
    active.decisions.map((item) => item.value),
    [direct, investigating],
  )
  assert.equal(mentionStatus(direct), 'Needs review')
  assert.equal(mentionStatus(investigating), 'Needs review')
  assert.equal(mentionText({ ...sent, text: '' }), 'Mention without text')
  const tagged = {
    ...sent,
    text: '<@U1> <@W2>\nAsk <@U3> to review.',
    userLabels: { U1: 'Jules', W2: 'Lee' },
  }
  assert.equal(mentionText(tagged), '@Jules @Lee\nAsk @teammate to review.')
  assert.equal(mentionSubject(tagged), 'Ask @teammate to review.')
  assert.equal(mentionSubject({ ...tagged, text: '<@U1> <@W2>' }), '@Jules @Lee')
  assert.equal(mentionSubject({ ...tagged, text: '<@U1> owns this.' }), '@Jules owns this.')

  const legacy = {
    id: 'brief-' + tagged.id,
    title: tagged.text.replace('\n', ' '),
    preview: tagged.text.replace('\n', ' '),
    body: tagged.text,
  }
  const display = displayBrief(legacy, [tagged])
  assert.equal(display.title, 'Ask @teammate to review.')
  assert.equal(display.preview, '@Jules @Lee Ask @teammate to review.')
  assert.equal(display.body, '@Jules @Lee\nAsk @teammate to review.')
  assert.equal(legacy.body, tagged.text)
  const edited = { ...legacy, title: 'My title', preview: 'My notes', body: 'My notes' }
  assert.deepEqual(displayBrief(edited, [tagged]), edited)
  const automatic = { ...legacy, fromSlack: true as const }
  assert.equal(displayBrief(automatic, [tagged]), automatic)
  assert.equal(displayBrief(legacy, []), legacy)
  const long = { ...tagged, text: '<@U1> '.repeat(31) + 'Check-in' }
  const clipped = {
    ...legacy,
    title: long.text.slice(0, 80),
    preview: long.text.slice(0, 180),
    body: long.text,
  }
  const rendered = displayBrief(clipped, [long])
  assert.equal(rendered.title, 'Check-in')
  assert.doesNotMatch(rendered.preview, /<@/)
})
