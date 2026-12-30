import {
  botLabel,
  inboxLane,
  readyForReview,
  slackDisplayText,
  taskGraph,
  workflowDiscussionId,
  type Approval,
  type DiscussionRun,
  type DiscussionSummary,
  type InboxRecord,
  type SlackRequest,
} from '@piteser/core'
import { assignedProject } from '@piteser/core/operations/routing'
import { reviewInbox, type ReviewTarget } from '@piteser/core/operations/review'
import { scheduleEntry } from '@piteser/core/operations/intake'
import {
  workPageSize,
  type WorkAgent,
  type WorkItem,
  type WorkQuery,
  type WorkResult,
} from '@piteser/core/operations/work'
import type { Agent } from '../index.ts'
import type { Store } from '../store.ts'
import { connectTriggeredWork } from './triggers.ts'
import { atRevision, visibleCommands, visibleSources } from './projection.ts'
import { commandIntake } from '../task-commands.ts'
import { scopeKey } from './ownership.ts'
import { addRecentEvents } from './events.ts'
import { approvalTrail, turnIntake, type TurnReference } from './turn.ts'
import { groupSlack, type SlackReceipt } from './work/slack.ts'
import { currentRuns, taskUpdates, turnReferences } from './work/records.ts'
import { chatState, discussionState, slackState, taskState } from './work/status.ts'
import { projectAnnouncements } from './work/announcements.ts'
import { describeDeliveries, replyPage } from './work/delivery.ts'

function team(run: DiscussionRun | undefined): WorkAgent[] {
  if (!run?.delegation) return []
  const { coordinator, specialists } = run.delegation
  return [
    { id: coordinator.id, name: botLabel(coordinator), role: 'coordinator' },
    ...specialists.map((bot) => ({ id: bot.id, name: botLabel(bot), role: 'specialist' as const })),
  ]
}

function boardFacts(post: DiscussionSummary | undefined, run: DiscussionRun | undefined) {
  const facts: WorkItem['facts'] = []
  if (!post) return facts
  if (run)
    facts.push({
      name: 'Board run',
      value: run.status + ' · ' + run.completed + ' of ' + run.total + ' responses',
    })
  if (post.scheduleOrigin)
    facts.push({
      name: 'Trigger mode',
      value: post.scheduleOrigin.automatic ? 'Automatic private run' : 'Reviewed schedule brief',
    })
  if (post.workflowVersion) facts.push({ name: 'Workflow version', value: post.workflowVersion })
  if (post.lastDelivery)
    facts.push({ name: 'Verified delivery', value: 'Slack · ' + post.lastDelivery.date })
  return facts
}

function slackFacts(item: SlackRequest) {
  const facts = [
    { name: 'Slack channel', value: item.channelLabel ? '#' + item.channelLabel : item.channelId },
    { name: 'Delivery', value: item.status === 'sent' ? 'Confirmed by Slack' : item.status },
    { name: 'Decision', value: item.reason.slice(0, 300).toWellFormed() },
  ]
  if (item.assessment)
    facts.push({
      name: 'Owner check',
      value: item.assessment.observation === 'found' ? 'Observed in thread' : 'Not found in thread',
    })
  if (item.research) facts.push({ name: 'Private research', value: item.research.status })
  return facts
}

function actionFact(approval: Approval) {
  return { name: 'Action', value: approval.action.kind + ' · ' + approval.status }
}

type Context = {
  store: Store
  hiddenThreads: ReadonlySet<string>
  inbox: Map<string, InboxRecord>
  bots: Map<string, string>
  approvals: Approval[]
}

function projectTasks(agent: Agent, { store, bots, approvals, inbox }: Context) {
  const commands = visibleCommands(agent)
  const tasks = agent.scope.visibleTasks(commands)
  const graph = taskGraph(tasks)
  const updates = taskUpdates(store)
  const taskAction = new Map(approvals.map((action) => [action.taskId, action]))
  const taskItems = new Map<string, WorkItem>()
  for (const task of tasks) {
    const prerequisites = graph
      .dependencies(task)
      .map((dependency) =>
        dependency
          ? { id: dependency.id, title: dependency.title, done: dependency.done }
          : { title: 'Unavailable prerequisite', done: false },
      )
    const action = taskAction.get(task.id)
    const command = commands.byTask.get(task.id)
    const facts = action ? [actionFact(action)] : []
    if (command)
      facts.push({
        name: 'Owner command',
        value: command.recipient ? 'Delegate to ' + command.recipient.name : 'Create task',
      })
    if (task.work) facts.push({ name: 'Assignment', value: task.work.status })
    taskItems.set(task.id, {
      kind: 'task',
      id: task.id,
      aliases: [],
      title: task.title,
      source: command?.source ?? 'task',
      intake: command && commandIntake(command),
      review: reviewInbox({ kind: 'task', value: task }, inbox.get('task:' + task.id)),
      project: task.project,
      createdAt: task.createdAt,
      updatedAt: updates.get(task.id) ?? task.createdAt,
      ...taskState(task, prerequisites),
      agents: task.botId
        ? [
            {
              id: task.botId,
              name: botLabel({
                id: task.botId,
                name: task.botName ?? bots.get(task.botId) ?? 'Former assignee',
              }),
              role: 'assignee',
            },
          ]
        : [],
      prerequisites,
      facts,
    })
  }

  return taskItems
}

function projectBoards(agent: Agent, { inbox }: Context) {
  const { store } = agent
  const scheduled = new Map<string, { id: string; entry: string }>()
  const schedules = store.list('schedule')
  const workflowByRule = new Map(schedules.map((rule) => [rule.id, rule.workflowId]))
  for (const { id, history } of schedules) {
    history.forEach((entry, index) => {
      if (entry.questionId && (entry.outcome === 'prepared' || entry.outcome === 'started'))
        scheduled.set(workflowDiscussionId(entry.questionId), {
          id,
          entry: scheduleEntry(history, index),
        })
    })
  }
  const { posts, requests } = visibleSources(agent)
  const runs = currentRuns(store)
  const discussions = new Map<string, WorkItem>()
  const byId = new Map(posts.map((post) => [post.id, post]))
  const receipts: SlackReceipt[] = []
  // SlackInbox enforces the current installation, workspace and owner. Manual
  // and automatic Board handoffs share the brief ID used by the paired inbox.
  for (const request of requests) {
    const post = byId.get('brief-' + request.id)
    if (post) byId.delete(post.id)
    const run = post && runs.get(post.id)
    const record = inbox.get('mention:' + request.id)
    const title = slackDisplayText(request.text, request.userLabels).trim().replace(/\s+/g, ' ')
    receipts.push({
      request,
      item: {
        kind: 'slack',
        id: request.id,
        aliases: post ? [{ kind: 'discussion', id: post.id }] : [],
        title:
          (post && !post.fromSlack
            ? post.title
            : title
                .split(/(?<=\?)\s/u, 1)[0]
                ?.slice(0, 160)
                .toWellFormed()) || 'Slack request',
        source: 'slack',
        project: assignedProject(post),
        intake: { kind: 'slack', id: request.id },
        review: reviewInbox(
          { kind: 'mention', value: request, assignment: post?.assignment },
          record,
        ),
        createdAt: request.createdAt,
        updatedAt: Math.max(request.updatedAt, post?.updatedAt ?? 0, record?.reviewed?.at ?? 0),
        ...slackState(request, post, record),
        agents: team(run),
        prerequisites: [],
        facts: [...slackFacts(request), ...boardFacts(post, run)],
      },
    })
  }
  for (const post of byId.values()) {
    // WorkspaceScope has excluded other installations' handoffs. A
    // Slack-only post without its original receipt cannot become local work.
    if (post.fromSlack) continue
    const run = runs.get(post.id)
    const schedule = post.workflowId ? scheduled.get(post.id) : undefined
    const origin = post.scheduleOrigin
    const rule =
      schedule?.id ??
      (origin && workflowByRule.get(origin.id) === post.workflowId ? origin.id : undefined)
    discussions.set(post.id, {
      kind: 'discussion',
      id: post.id,
      aliases:
        post.workflowId && post.id.startsWith('workflow-')
          ? [{ kind: 'question', id: post.id.slice('workflow-'.length) }]
          : [],
      title: post.title,
      review: post.assignment
        ? { kind: 'discussion', id: post.id, run: post.assignment.id }
        : undefined,
      source: schedule || origin ? 'schedule' : post.workflowId ? 'workflow' : 'board',
      project: assignedProject(post),
      ...(rule
        ? {
            intake: schedule ? { kind: 'schedule', ...schedule } : undefined,
            automation: { kind: 'schedule', id: rule },
          }
        : post.workflowId
          ? { automation: { kind: 'workflow', id: post.workflowId } }
          : {}),
      createdAt: post.createdAt,
      updatedAt: post.updatedAt,
      ...discussionState(run),
      agents: team(run),
      prerequisites: [],
      facts: boardFacts(post, run),
    })
  }
  // A check can prepare a private brief before any agent is assigned. Its
  // link remains valid after workflow.start replaces the draft with a run.
  // A brief created inside chat already has a visible parent.
  const drafts: WorkItem[] = []
  const updated = new Map(
    store.db
      .prepare(`
    SELECT id,created FROM entities JOIN events ON version=revision WHERE kind='question'
  `)
      .all()
      .map((row) => [String(row.id), Number(row.created)]),
  )
  for (const question of store.list('question')) {
    if (question.threadId || question.expiresAt <= Date.now()) continue
    const { id, workflow, createdAt, scheduleId } = question
    const arrival = scheduled.get(workflowDiscussionId(id))
    const rule =
      scheduleId && workflowByRule.get(scheduleId) === workflow.id ? scheduleId : undefined
    drafts.push({
      kind: 'question',
      id,
      aliases: [],
      title: workflow.title,
      status: 'review',
      detail: readyForReview(question) ? 'Brief ready for review' : 'Waiting for workflow input',
      review: { kind: 'question', id, version: question.version },
      source: scheduleId ? 'schedule' : 'workflow',
      project: workflow.project,
      intake: arrival ? { kind: 'schedule', ...arrival } : undefined,
      automation: rule ? { kind: 'schedule', id: rule } : { kind: 'workflow', id: workflow.id },
      createdAt,
      updatedAt: updated.get(id) ?? createdAt,
      agents: [],
      prerequisites: [],
      facts: [
        { name: 'Stage', value: 'Private brief · No agent run yet' },
        { name: 'Workflow version', value: workflow.version },
      ],
    })
  }
  return { discussions, drafts, mentions: groupSlack(receipts) }
}

function projectChats(
  { store, bots, approvals, inbox, hiddenThreads }: Context,
  taskItems: Map<string, WorkItem>,
  discussions: Map<string, WorkItem>,
) {
  const items: WorkItem[] = []
  const threads = turnReferences(store)
  const actions = new Map(approvals.map((action) => [action.id, action]))
  const followUps = new Map(store.list('followUp').map((item) => [item.id, item]))
  const questions = new Map(
    store
      .list('question')
      .filter((q) => q.expiresAt > Date.now())
      .map((q) => [q.id, q]),
  )
  function approval(turn: TurnReference) {
    const action = turn.approval && actions.get(turn.approval)
    return action && action.threadId === turn.thread && action.source === turn.source
      ? approvalTrail(action, actions, inbox).at(-1)
      : undefined
  }
  for (const thread of store.summaries()) {
    if (hiddenThreads.has(thread.id)) continue
    const { latest, turns } = threads.get(thread.id)!
    const ref = { kind: 'thread', id: thread.id } as const
    const followUp = followUps.get(thread.id)
    const chat: TurnReference[] = []
    let current: WorkItem | undefined
    for (const turn of turns) {
      if (!turn.owner_kind || !turn.owner_id) {
        chat.push(turn)
        continue
      }
      const target = (turn.owner_kind === 'task' ? taskItems : discussions).get(turn.owner_id)
      if (!target) continue
      target.intake = turnIntake(turn)
      target.source = turn.source
      // Clarifying a private chat creates a one-off brief, without a saved template.
      if (turn.question) delete target.automation
      if (turn.entry === latest) current = target
    }

    // Preserve the native chat link when every turn has been handed off.
    // A previous independent message still needs its own Work and trace.
    if (current && !chat.length && !thread.running && !followUp) {
      current.aliases.push(ref)
      continue
    }
    const pending = chat.findLast((turn) => {
      const action = approval(turn)
      return (
        action &&
        (action.status === 'running' ||
          inboxLane({ kind: 'approval', value: action }, inbox.get('approval:' + action.id)) ===
            'decisions')
      )
    })
    const question = chat.findLast(
      (turn) => turn.question && questions.get(turn.question)?.threadId === thread.id,
    )
    const draft = chat.findLast((turn) => !!turn.draft)
    const last = chat.at(-1)
    const focus = pending ?? question ?? draft ?? last
    const action = focus && approval(focus)
    const brief = question?.question && questions.get(question.question)
    let review: ReviewTarget | undefined
    if (action)
      review = reviewInbox({ kind: 'approval', value: action }, inbox.get('approval:' + action.id))
    else if (brief) review = { kind: 'question', id: brief.id, version: brief.version }
    else if (draft?.draft)
      review = { kind: 'draft', id: draft.draft, thread: thread.id, entry: draft.entry }
    const intake =
      focus && (current || focus.entry === latest || pending || question || draft)
        ? turnIntake(focus)
        : undefined
    items.push({
      ...ref,
      aliases: question?.question ? [{ kind: 'question', id: question.question }] : [],
      title: thread.title.trim().slice(0, 300).toWellFormed() || 'Conversation',
      source: thread.source,
      project: thread.project,
      intake,
      review,
      createdAt: chat[0]?.created ?? thread.updatedAt,
      updatedAt: Math.max(thread.updatedAt, action?.finishedAt ?? action?.decidedAt ?? 0),
      ...chatState(last?.status ?? null, action, followUp, !!question, !!draft),
      agents: thread.botId
        ? [
            {
              id: thread.botId,
              name: botLabel({
                id: thread.botId,
                name: thread.botName ?? bots.get(thread.botId) ?? 'Former agent',
              }),
              role: 'responder',
            },
          ]
        : [],
      prerequisites: [],
      facts: action ? [actionFact(action)] : [],
    })
  }
  return items
}

// One read model underlies Work and Agents. Preserve the native identities
// for drilldowns without treating every comment, approval or execution as work.
const workSnapshot = atRevision((agent) => {
  const { store } = agent
  const hiddenThreads = agent.scope.hiddenThreads()
  const context: Context = {
    store,
    hiddenThreads,
    inbox: new Map(store.list('inbox').map((item) => [item.id, item])),
    bots: new Map(store.list('bot').map((bot) => [bot.id, bot.name])),
    approvals: agent.scope.visibleApprovals(hiddenThreads, visibleCommands(agent).hidden),
  }
  const tasks = projectTasks(agent, context)
  const { mentions, discussions, drafts } = projectBoards(agent, context)
  const chats = projectChats(context, tasks, discussions)
  const items = [
    ...tasks.values(),
    ...discussions.values(),
    ...mentions,
    ...chats,
    ...drafts,
    ...projectAnnouncements(store),
  ]
  const deliveries = describeDeliveries(store, items)
  items.sort(
    (a, b) => b.updatedAt - a.updatedAt || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id),
  )
  const names = new Map<string, string>()
  const byReference = new Map<string, WorkItem>()
  for (const item of items) {
    for (const ref of [item, ...item.aliases]) byReference.set(scopeKey(ref.kind, ref.id), item)
    for (const person of item.agents) if (!names.has(person.id)) names.set(person.id, person.name)
  }
  // A completed Board assignment can belong to Slack work. Resolve both
  // directions of a trigger with the same typed aliases as an exact lookup.
  connectTriggeredWork(store, byReference)
  const people = Array.from(names, ([id, name]) => ({ id, name })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )
  return { items, people, byReference, deliveries }
})

export function projectWork(agent: Agent): WorkItem[] {
  return workSnapshot(agent).items
}

export function workReferences(agent: Agent): ReadonlyMap<string, WorkItem> {
  return workSnapshot(agent).byReference
}

export function readWork(agent: Agent, input: WorkQuery): WorkResult {
  const { items: all, people, byReference, deliveries } = workSnapshot(agent)
  const search = input.search?.toLowerCase()
  const target = input.lookup && byReference.get(scopeKey(input.lookup.kind, input.lookup.id))
  const candidates = input.lookup ? (target ? [target] : []) : all
  const matches = candidates.filter((item) => {
    if (input.status && item.status !== input.status) return false
    if (input.source && item.source !== input.source) return false
    if (input.agent && !item.agents.some((person) => person.id === input.agent)) return false
    return (
      !search ||
      // Avoid matches against arbitrary UUID fragments for short terms like A4.
      [item, ...item.aliases].some(
        ({ id }) =>
          id.toLowerCase() === search || (search.length >= 4 && id.toLowerCase().includes(search)),
      ) ||
      [item.title, item.project, ...item.agents.map((person) => person.name)].some((value) =>
        value?.toLowerCase().includes(search),
      )
    )
  })
  const offset = input.offset ?? 0
  const page = matches.slice(offset, offset + workPageSize)
  return {
    revision: agent.store.revision,
    total: all.length,
    matching: matches.length,
    replies:
      input.replyOffset === undefined
        ? undefined
        : replyPage(deliveries, matches, input.replyOffset),
    items: input.timeline && page.length ? addRecentEvents(agent, all, page) : page,
    people,
  }
}
