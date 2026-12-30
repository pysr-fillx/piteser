import { specialistProject } from '../specialists.ts'
import type { Bot, Service, Workspace } from '../contracts.ts'

export const apps = { github: 'GitHub', notion: 'Notion', gmail: 'Gmail' } satisfies Record<
  Service,
  string
>

export function projectScope(state: Workspace, bot: Bot) {
  return !bot.coordinator && specialistProject(bot.id)
    ? state.specialistScopes?.[bot.id]
    : undefined
}

export type ProjectScope = NonNullable<Workspace['specialistScopes']>[string]

const maintainerTools = [
  {
    key: 'github',
    label: 'CashMine on GitHub',
    detail:
      'The Maintainer can check related issues, pull requests and the Coinbase settlement policy in Cashmine-ai/cashmine.',
  },
  {
    key: 'cup',
    label: 'Coinbase Cup on AWS',
    detail:
      'The Maintainer can check the November 2026 Champions Cup rate, approvals, credits and claims in production. Only aggregate results reach the model.',
  },
] as const

export function liveChecks(scope: ProjectScope) {
  return maintainerTools
    .filter(({ key }) => scope[key])
    .map(({ label }) => label)
    .join(' and ')
}

function slackAccess(state: Workspace) {
  if (!state.slack) return 'The Slack bot is off on this server.'
  if (!state.slackReplies) return 'Owner messages only. Channel mentions are off.'
  const replies = state.slackAgentReplies
    ? 'Fixed replies and checked read-only answers to direct bot questions are on in joined internal channels.'
    : state.slackWorkspaceReplies
      ? 'Fixed workspace replies are on. Other channel replies require review.'
      : 'Channel replies require review unless a sender rule applies.'
  const monitoring = state.slackMonitoring?.enabled
    ? ' Monitors joined internal channels. Indirect and recovered mentions always require reply approval.'
    : ''
  return 'Owner messages and mentions. ' + replies + monitoring + ' No workspace search.'
}

// One projection for both directions of the directory. These relationships
// describe configured workflows. The host authorizes each use independently.
export function toolAccess(state: Workspace) {
  const coordinator = state.bots.filter((bot) => bot.coordinator && bot.id === 'piteser')
  const specialists = state.bots.filter((bot) => !bot.coordinator)
  const maintainer = specialists.find((bot) => bot.id === 'cashmine-maintainer')
  const scope = maintainer && projectScope(state, maintainer)
  const privateAccess = scope?.privateResearch
    ? ' Also available for private Slack investigations. Replies using these checks require your approval.'
    : ' Off for Slack investigations.'
  const search = state.connections.map((app) => ({
    id: app.id,
    label: apps[app.id],
    detail: app.available
      ? app.description +
        '. Piteser can propose a search. You approve each query. Results stay out of model requests.'
      : app.description + '. This app is not connected.',
    agents: app.available ? coordinator : [],
    mode: 'Approval',
  }))
  return [
    {
      id: 'git',
      label: 'Project snapshots',
      mode: 'Read only',
      agents: specialists.filter((bot) => projectScope(state, bot)?.repos.length),
      detail:
        'Matching paths, revisions and terms in configured Git snapshots. Available in the paired app for private chats, tasks and Board delegations.',
    },
    {
      id: 'aws',
      label: 'AWS CloudWatch',
      mode: 'On request',
      agents: specialists.filter((bot) => projectScope(state, bot)?.aws),
      detail:
        'Regional alarm counts on explicit AWS or CloudWatch requests. Off for mixed teams.' +
        (scope?.aws && scope.privateResearch
          ? ' The CashMine Maintainer can also check counts during private Slack investigations.'
          : ' Paired app only.'),
    },
    ...maintainerTools.flatMap(({ key, label, detail }) =>
      maintainer && scope?.[key]
        ? [
            {
              id: 'cashmine-' + key,
              label,
              mode: 'Read only',
              agents: [maintainer],
              detail: detail + privateAccess,
            },
          ]
        : [],
    ),
    {
      id: 'patch',
      label: 'Private patches',
      mode: 'Approval',
      agents: specialists.filter(
        (bot) => bot.id.endsWith('-engineer') && projectScope(state, bot)?.workspaces?.length,
      ),
      detail:
        'On a single-project Board run, you approve the files for the lead engineer. The host checks the draft offline. Nothing is published.',
    },
    {
      id: 'slack',
      label: 'Slack',
      mode: state.slackMonitoring?.enabled
        ? 'DMs, mentions and follow-ups'
        : state.slackReplies
          ? 'DMs and mentions'
          : 'DMs',
      agents: state.slack ? coordinator : [],
      detail: slackAccess(state),
    },
    {
      id: 'telegram',
      label: 'Telegram bot',
      mode: 'DMs',
      agents: state.telegram ? coordinator : [],
      detail: state.telegram
        ? 'Owner commands in private bot chats. Your personal Scribe rooms stay separate.'
        : 'The Telegram bot is off on this server. Your personal Scribe rooms stay separate.',
    },
    {
      id: 'memory',
      label: 'Personal memory',
      mode: 'Chat',
      agents: coordinator,
      detail:
        'Relevant saved memories in personal chats with Piteser. Project chats keep memory off.' +
        (state.automaticMemory === undefined
          ? ''
          : state.automaticMemory
            ? ' Automatic learning is on.'
            : ' Automatic learning is off.'),
    },
    ...search,
    {
      id: 'board',
      label: 'Board discussions',
      mode: 'Invited or assigned',
      agents: state.bots,
      detail:
        'Agents see the shared post and relevant replies. On delegation, each specialist receives reports from its project. Piteser summarizes the team.' +
        (state.slackAutoBoard ? ' Actionable Slack mentions can start private research.' : '') +
        (state.slackVerificationEnabled
          ? ' For approved single-project assignments the server can verify specific Slack deliveries and share the result with the team.'
          : ''),
    },
    {
      id: 'tasks',
      label: 'Task assignments',
      mode: 'Assigned',
      agents: state.bots,
      detail:
        'Piteser sees up to 30 open tasks in the current project or personal list and can propose assignments for approval. Specialists receive their assigned task title.',
    },
    {
      id: 'attachments',
      label: 'File input',
      mode: 'Selected files',
      agents: state.bots.filter((bot) =>
        state.providers.some(
          (provider) =>
            provider.id === bot.provider &&
            provider.available &&
            provider.models.includes(bot.model) &&
            provider.attachmentTypes?.[bot.model]?.length,
        ),
      ),
      detail:
        'Default models that can read at least one file type in chat or an invitation. You choose the files. Supported formats vary by model.',
    },
  ]
}

export type ToolAccess = ReturnType<typeof toolAccess>[number]
