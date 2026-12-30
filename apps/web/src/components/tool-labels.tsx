import { Send } from 'lucide-react'
import type { Integration } from '@piteser/core/tools'
import github from '@lobehub/icons-static-svg/icons/github.svg'
import aws from '@lobehub/icons-static-svg/icons/aws-color.svg'
import slack from '../slack.png'

const marks = { slack, github, aws }
export const platforms = {
  slack: 'Slack',
  telegram: 'Telegram Bot',
  'telegram-personal': 'Telegram Personal',
  github: 'GitHub',
  aws: 'AWS',
}
export const titles = new Map([
  ['slack_read_thread', 'Read thread'],
  ['slack_search', 'Search messages'],
  ['telegram_read_thread', 'Read thread'],
  ['telegram_personal_read', 'Read selected messages'],
  ['telegram_search', 'Search messages'],
  ['github_runs', 'Workflow runs'],
  ['github_failed_jobs', 'Failed jobs'],
  ['github_checks', 'Commit checks'],
  ['github_retry_failed', 'Retry failed jobs'],
  ['aws_service_events', 'Service events'],
  ['aws_logs', 'CloudWatch logs'],
])

export function Mark({ source }: { source: Integration }) {
  return source === 'telegram' || source === 'telegram-personal' ? (
    <Send size={17} className="text-sky-500" />
  ) : (
    <img
      className="size-[18px] shrink-0 object-contain"
      data-mark={source}
      src={marks[source]}
      alt=""
    />
  )
}
