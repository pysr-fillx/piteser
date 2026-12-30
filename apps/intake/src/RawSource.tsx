import type { IntakeDetail } from '@piteser/core/operations/intake'
import {
  Bot,
  Boxes,
  Building2,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  CircleUserRound,
  Clock3,
  Cpu,
  FileJson,
  Fingerprint,
  GitBranch,
  Hash,
  Inbox,
  MessageSquareText,
  MessagesSquare,
  Paperclip,
  Reply,
  Route,
  SquareTerminal,
  TextSearch,
  Workflow,
  type LucideIcon,
} from 'lucide-react'

const glyphs: Record<string, LucideIcon> = {
  teamId: Building2,
  channelId: Hash,
  threadTs: GitBranch,
  messageTs: Reply,
  appId: Bot,
  senderId: CircleUserRound,
  sender: CircleUserRound,
  eventId: Fingerprint,
  kind: Boxes,
  observed: TextSearch,
  recovered: Inbox,
  threadId: MessagesSquare,
  turnId: MessageSquareText,
  requestId: Fingerprint,
  command: SquareTerminal,
  botId: Bot,
  botName: Bot,
  attachmentCount: Paperclip,
  model: Cpu,
  provider: Bot,
  scheduleId: CalendarClock,
  workflowId: Workflow,
  dueAt: Clock3,
  at: Clock3,
  reason: Route,
  outcome: Inbox,
}

type Origin = IntakeDetail['origin']
const commandLabels: Record<string, string> = {
  threadId: 'Conversation ID',
  requestId: 'Message ID',
  kind: 'Source type',
  command: 'Command',
  botId: 'Bot ID',
  botName: 'Original assignee',
}
function sourceKeys(source: Origin) {
  if (source.kind === 'slack') return ['teamId', 'channelId', 'threadTs', 'messageTs']
  if (source.kind === 'schedule') return ['scheduleId', 'workflowId', 'outcome']
  if (source.kind === 'command') return ['threadId', 'requestId']
  return ['threadId', 'turnId']
}

function RawText({ text }: { text: string }) {
  // Keep the original string selectable, including the native mention.
  const parts = text.split(/(<@[A-Z0-9]{2,64}>)/gu)
  return (
    <>
      {parts.map((part, index) =>
        index % 2 ? (
          <mark
            key={index}
            className="rounded-sm bg-violet-500/10 font-medium text-violet-800 dark:text-violet-200"
          >
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  )
}

function SourceText({ field, text }: { field: string; text: string }) {
  return (
    <div className="rounded-md border bg-card p-2">
      <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <MessageSquareText className="size-3.5 text-primary" aria-hidden />
        {field}
      </div>
      <pre className="max-h-48 overflow-auto text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {field === 'originalText' ? <RawText text={text} /> : text}
      </pre>
    </div>
  )
}

export function RawSource({ origin }: Pick<IntakeDetail, 'origin'>) {
  const label = origin.kind === 'command' ? 'Command receipt' : 'Raw source'
  const fieldLabel = (key: string) =>
    origin.kind === 'command' ? (commandLabels[key] ?? key) : key
  const fields = Object.entries(origin).filter(([, value]) => value !== undefined)
  const keys = sourceKeys(origin)
  const path = keys.flatMap((key) => fields.filter(([name]) => name === key))
  const metadata = fields.filter(
    ([key]) => !['originalText', 'text', 'prompt', ...keys].includes(key),
  )
  const description =
    origin.kind === 'slack'
      ? origin.originalText !== undefined
        ? 'Original Slack text and retained event fields.'
        : 'The original Slack text was not retained. The saved text may omit a leading mention.'
      : origin.kind === 'thread'
        ? 'Saved prompt and local identifiers. Commands, credentials and attachment contents are omitted.'
        : origin.kind === 'command'
          ? 'The command shows the saved task title and, for delegations, the original bot name. Conversation and message IDs are hashed.'
          : 'This receipt reflects the schedule at the time of the check.'

  return (
    <details className="group rounded-lg border bg-muted/30">
      <summary
        aria-label={label}
        className="flex min-h-9 list-none items-center gap-2 px-2.5 text-[13px] font-medium [&::-webkit-details-marker]:hidden"
      >
        <FileJson className="size-4 text-primary" aria-hidden />
        <span>{label}</span>
        <span className="ml-auto text-xs font-normal text-muted-foreground tabular-nums">
          {fields.length} fields
        </span>
        <ChevronDown className="size-4 text-muted-foreground group-open:rotate-180" aria-hidden />
      </summary>
      <div className="space-y-2 border-t p-2.5">
        <p className="text-xs leading-4 text-muted-foreground">{description}</p>
        <dl
          aria-label="Source path"
          className="flex min-w-0 flex-col gap-1 text-xs xl:flex-row xl:gap-4"
        >
          {path.map(([key, value], index) => {
            const Icon = glyphs[key] ?? Fingerprint
            return (
              <div
                key={key}
                className="relative flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md border bg-card px-2 py-1.5 xl:grid"
              >
                <dt className="inline-flex items-center gap-1 text-muted-foreground">
                  <Icon aria-hidden className="size-3.5 text-primary" />
                  {fieldLabel(key)}
                </dt>
                <dd className="min-w-0 font-mono text-[11px] [overflow-wrap:anywhere]">
                  {String(value)}
                  {index < path.length - 1 && (
                    <ChevronRight
                      aria-hidden
                      className="absolute top-1/2 -right-4 hidden size-3.5 -translate-y-1/2 text-muted-foreground xl:block"
                    />
                  )}
                </dd>
              </div>
            )
          })}
        </dl>
        {origin.kind === 'slack' && (
          <>
            {origin.originalText !== undefined && (
              <SourceText field="originalText" text={origin.originalText} />
            )}
            <SourceText field="text" text={origin.text} />
          </>
        )}
        {origin.kind === 'thread' && <SourceText field="prompt" text={origin.prompt} />}
        <dl className="grid min-w-0 gap-px overflow-hidden rounded-md border bg-border text-xs xl:grid-cols-2">
          {metadata.map(([key, value]) => {
            const Icon = glyphs[key] ?? Fingerprint
            return (
              <div
                className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 bg-card px-2.5 py-1.5 xl:last:odd:col-span-2"
                key={key}
              >
                <dt className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <Icon aria-hidden className="size-3.5 text-primary" />
                  {fieldLabel(key)}
                </dt>
                <dd className="min-w-0 font-mono whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {String(value)}
                </dd>
              </div>
            )
          })}
        </dl>
      </div>
    </details>
  )
}
