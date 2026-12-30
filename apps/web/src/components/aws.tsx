import { Bell, Cloud, Container, ScanSearch, Terminal } from 'lucide-react'
import { awsKind, awsStreams, type AwsKind } from '@piteser/core/aws'
import type { Receipt, Snapshot } from '../../contract.ts'
import { relative } from './message-parts.tsx'

const types = {
  aws_api: { label: 'API activity', icon: Cloud },
  aws_insight: { label: 'Insights', icon: ScanSearch },
  aws_session: { label: 'Sessions', icon: Terminal },
  aws_alarm: { label: 'Alarms', icon: Bell },
  aws_ecs: { label: 'ECS services', icon: Container },
}

export const awsFilters = awsKind.options.map((value) => ({ value, label: types[value].label }))

export function awsSummary(row: Receipt) {
  return [
    row.channelId,
    row.text,
    row.aws?.errorCode ?? row.aws?.status,
    row.aws?.resources.join(', '),
  ]
    .filter(Boolean)
    .join(' · ')
}

export function describeAws(row: Receipt) {
  const data = row.aws
  const { icon, label } = types[row.kind as AwsKind]
  const service = data?.service.replace(/\.amazonaws\.com$/, '')
  return {
    icon,
    title: row.text,
    action: data?.errorCode || data?.status === 'ALARM' ? 'error' : undefined,
    badge: data?.errorCode ?? data?.status ?? label,
    context: [
      service,
      row.channelId,
      row.accountId,
      data?.resources.filter((r) => r !== row.text).join(', '),
      row.senderId !== data?.service ? row.senderId : undefined,
    ],
  }
}

export function AwsCoverage({ data, target }: { data: Snapshot; target: string | undefined }) {
  const feeds = data.awsFeeds?.filter((feed) => !target || feed.target === target)
  if (!feeds?.length) return null
  const denied = feeds.filter((feed) => feed.status === 'denied').length
  const failed = feeds.filter((feed) => feed.status === 'failed').length
  return (
    <details className="aws-coverage">
      <summary>
        Last reported checks · {feeds.length} {feeds.length === 1 ? 'stream' : 'streams'}
        {denied > 0 && <strong> · {denied} denied</strong>}
        {failed > 0 && <strong> · {failed} failed</strong>}
      </summary>
      <ul>
        {feeds.map((feed) => (
          <li key={[feed.target, feed.profile, feed.stream].join('/')}>
            <span>
              {awsStreams[feed.stream]} · {feed.profile} · {feed.target}
            </span>
            <span title={new Date(feed.checked).toLocaleString()}>
              {feed.status} · {relative(data.now, feed.checked)}
            </span>
          </li>
        ))}
      </ul>
    </details>
  )
}

export function awsFields(row: Receipt) {
  const data = row.aws
  return [
    ['Account', row.accountId],
    ['Region', row.channelId],
    ['Actor', row.senderId],
    ['Service', data?.service],
    ['Action', data?.action],
    ['Status', data?.status],
    ['Error', data?.errorCode],
    ['Read only', data?.readOnly === undefined ? undefined : data.readOnly ? 'Yes' : 'No'],
    ['Resources', data?.resources.join(', ')],
  ].filter(([, value]) => value)
}
