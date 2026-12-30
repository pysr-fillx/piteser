import { useState } from 'react'
import { Tabs } from '@base-ui/react/tabs'
import { createAuthorizer } from '@piteser/core/authorization'
import type { Audience, Policy, Resource, ToolDefinition } from '@piteser/core/tools'
import {
  Bot,
  Check,
  CircleSlash,
  Clock3,
  Hash,
  KeyRound,
  LockKeyhole,
  Radio,
  Send,
  ShieldCheck,
  UserRound,
} from 'lucide-react'
import github from '@lobehub/icons-static-svg/icons/github.svg'
import aws from '@lobehub/icons-static-svg/icons/aws-color.svg'
import slack from '../slack.png'
import { agents, type Agent } from '../../agents.ts'
import './permissions.css'

type Props = { agentId: Agent; policy: Policy; definitions: readonly ToolDefinition[] }
const actors = new Map([
  ['owner', { title: 'Owner', icon: UserRound }],
  ['monitor', { title: 'Monitor', icon: Radio }],
  ['investigator', { title: 'Investigator', icon: Bot }],
  ['workflow', { title: agents.workflow.name, icon: Bot }],
  ['thread', { title: agents.thread.name, icon: Bot }],
])
const systems = {
  slack: 'Slack',
  github: 'GitHub',
  telegram: 'Telegram',
  'telegram-personal': 'Telegram Personal',
  aws: 'AWS',
}
const marks = { slack, github, aws }
const outcomes = {
  allowed: { label: 'Allowed', icon: Check },
  approval: { label: 'Approval required', icon: Clock3 },
  denied: { label: 'Denied', icon: CircleSlash },
}

function ResourceCell({ resource }: { resource: Resource }) {
  const { integration, id } = resource.connection
  return (
    <td className="iam-target">
      <div className="flex items-center gap-2">
        {integration === 'telegram' || integration === 'telegram-personal' ? (
          <Send size={15} className="text-sky-500" />
        ) : (
          <img
            src={marks[integration]}
            data-service={integration}
            className="size-4 shrink-0 object-contain"
            alt=""
          />
        )}
        <span>
          {systems[integration]} <span className="text-muted">· {id}</span>
        </span>
      </div>
      <code>{resource.id}</code>
    </td>
  )
}

function Simulator({ policy, definitions, agentId }: Props) {
  const [actorId, setActor] = useState<'owner' | 'monitor'>('owner')
  const [audience, setAudience] = useState<Audience>('private')
  const authorize = createAuthorizer(policy)
  const context = { actorId, audience, agentId, runId: 'simulation' }
  const totals = { allowed: 0, approval: 0, denied: 0 }
  const decisions = definitions.map((tool) => {
    const decision = authorize(context, tool)
    const status = !decision.allowed ? 'denied' : tool.effect === 'write' ? 'approval' : 'allowed'
    totals[status]++
    const reason = status === 'approval' ? 'The owner must approve this action.' : decision.reason
    return { tool, status, reason } as const
  })

  return (
    <>
      <div className="iam-controls">
        <div>
          <span>Caller</span>
          <div role="group" aria-label="Caller" className="group-picker">
            <button aria-pressed={actorId === 'owner'} onClick={() => setActor('owner')}>
              <UserRound size={14} />
              Owner
            </button>
            <button aria-pressed={actorId === 'monitor'} onClick={() => setActor('monitor')}>
              <Radio size={14} />
              Monitor
            </button>
          </div>
        </div>
        <div>
          <span>Audience</span>
          <div role="group" aria-label="Audience" className="group-picker">
            <button aria-pressed={audience === 'private'} onClick={() => setAudience('private')}>
              <LockKeyhole size={14} />
              Private
            </button>
            <button aria-pressed={audience === 'channel'} onClick={() => setAudience('channel')}>
              <Hash size={14} />
              Channel
            </button>
          </div>
        </div>
        <div className="iam-summary" role="status">
          <div className="flex items-center gap-1.5">
            <Bot size={15} />
            {agents[agentId].name}
          </div>
          <div className="flex flex-wrap gap-x-3 tabular-nums">
            <span>{totals.allowed} allowed</span>
            <span>
              {totals.approval} {totals.approval === 1 ? 'needs' : 'need'} approval
            </span>
            <span>{totals.denied} denied</span>
          </div>
          <div className="iam-meter" aria-hidden="true">
            {decisions.map(({ tool, status }) => (
              <span key={tool.name} data-decision={status} />
            ))}
          </div>
        </div>
      </div>
      {definitions.length ? (
        <div className="messages-panel">
          <table className="iam-table" aria-label="Tool decisions">
            <thead>
              <tr>
                <th>Tool</th>
                <th>Resource</th>
                <th>Decision</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {decisions.map(({ tool, status, reason }) => {
                const { label, icon: Icon } = outcomes[status]
                return (
                  <tr key={tool.name}>
                    <th scope="row" title={tool.description}>
                      {tool.name}
                      <code>{tool.permission}</code>
                    </th>
                    <ResourceCell resource={tool.resource} />
                    <td className="iam-decision">
                      <span data-decision={status}>
                        <Icon size={13} />
                        {label}
                      </span>
                    </td>
                    <td className="iam-reason">{reason}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-muted">No tools are configured.</p>
      )}
    </>
  )
}

// A role can apply to more than one resource. Group only grants that refer
// to the same installation and target, even when their display names match.
function roleGrants(policy: Policy, role: string) {
  const groups = new Map<string, { resource: Resource } & Record<Audience, Set<string>>>()
  for (const { roleId, principalId, resource, audiences } of policy.bindings) {
    if (roleId !== role) continue
    const key = JSON.stringify([
      resource.connection.integration,
      resource.connection.id,
      resource.id,
    ])
    const group = groups.get(key) ?? {
      resource,
      private: new Set<string>(),
      channel: new Set<string>(),
    }
    for (const audience of audiences) group[audience].add(principalId)
    groups.set(key, group)
  }
  return groups
}

function Grantees({ ids }: { ids: Set<string> }) {
  if (!ids.size) return <span className="text-muted">None</span>
  return Array.from(ids, (id) => {
    const actor = actors.get(id)
    return (
      <div key={id} className="flex items-center gap-1.5">
        {actor && <actor.icon className="text-muted" size={13} />}
        {actor?.title ?? id}
      </div>
    )
  })
}

function Grants({ policy }: { policy: Policy }) {
  if (!policy.roles.length) return <p className="mt-4 text-muted">No roles are configured.</p>
  return (
    <>
      <p className="my-4 text-[13px] text-muted">
        Both the caller and agent need a grant for the same permission, resource and audience.
      </p>
      <div className="messages-panel">
        <table className="iam-table iam-grants" aria-label="Role grants">
          <thead>
            <tr>
              <th>Role</th>
              <th>Resource</th>
              <th>Private</th>
              <th>Channel</th>
            </tr>
          </thead>
          <tbody>
            {policy.roles.map((role) => {
              const groups = roleGrants(policy, role.id)
              const title = (
                <th scope="row">
                  {role.id}
                  {role.permissions.map((permission) => (
                    <code key={permission}>{permission}</code>
                  ))}
                </th>
              )
              if (!groups.size)
                return (
                  <tr key={role.id}>
                    {title}
                    <td colSpan={3} className="text-muted">
                      No grants
                    </td>
                  </tr>
                )
              return Array.from(groups, ([key, group]) => (
                <tr key={role.id + key}>
                  {title}
                  <ResourceCell resource={group.resource} />
                  {(['private', 'channel'] as const).map((audience) => (
                    <td key={audience} className="iam-grantees">
                      <span className="capitalize">{audience}</span>
                      <Grantees ids={group[audience]} />
                    </td>
                  ))}
                </tr>
              ))
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}

export function Permissions({ policy, definitions, agentId }: Props) {
  return (
    <Tabs.Root defaultValue="simulator" className="iam">
      <div className="iam-tabs">
        <Tabs.List aria-label="Permissions" activateOnFocus className="flex gap-5">
          <Tabs.Tab value="simulator">
            <ShieldCheck size={15} />
            Simulator
          </Tabs.Tab>
          <Tabs.Tab value="grants">
            <KeyRound size={15} />
            Grants
          </Tabs.Tab>
        </Tabs.List>
        <span className="text-xs text-muted">No tools run</span>
      </div>
      <Tabs.Panel value="simulator" keepMounted>
        <Simulator agentId={agentId} policy={policy} definitions={definitions} />
      </Tabs.Panel>
      <Tabs.Panel value="grants">
        <Grants policy={policy} />
      </Tabs.Panel>
    </Tabs.Root>
  )
}
