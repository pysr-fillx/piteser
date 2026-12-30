import { replyPageSize, type ReplyPage } from '@piteser/core/operations/work'
import { Card, deliveryStates, href, SourceIcon } from '@piteser/dashboard'
import { Button, cn } from '@piteser/ui'
import { ArrowUpRight, ChevronLeft, ChevronRight, MessageSquareReply } from 'lucide-react'

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })

function Reply({ row }: { row: ReplyPage['rows'][number] }) {
  const { intake, work, title, channel, destination, count, status, at, revision } = row
  const { label, color, Icon } = deliveryStates.find((state) => state.key === status)!
  const source = destination === 'telegram-dm' ? 'telegram' : 'slack'
  const trace = href('activity', {
    ...work,
    ...(status === 'pending' || status === 'untracked' ? {} : { stage: 'delivery' }),
    ...(intake.kind === 'thread' && revision ? { attempt: intake.entry } : {}),
  })
  const dm = intake.kind === 'thread'
  return (
    <div className="@container flex min-w-0 items-center border-t text-xs">
      <a
        href={dm ? href('intake', intake) : trace}
        title={dm && revision ? 'Open message for reply #' + revision : title}
        className="group flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 py-1.5 hover:bg-muted"
      >
        <SourceIcon source={source} />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate font-medium">
            {channel ?? (source === 'slack' ? 'Slack DM' : 'Telegram DM')}
          </span>
          <span className="truncate text-muted-foreground">
            {dm && revision ? (
              <span title={when.format(at)}>
                #{revision}
                <time className="hidden @min-[23rem]:inline" dateTime={new Date(at).toISOString()}>
                  {' '}
                  · {when.format(at)}
                </time>
              </span>
            ) : (
              title
            )}
          </span>
        </span>
        <span className={cn('inline-flex shrink-0 items-center gap-1 font-medium', color)}>
          <Icon aria-hidden className="size-3.5" />
          {count} {label}
        </span>
        {!dm && (
          <ChevronRight
            aria-hidden
            className="size-3.5 shrink-0 text-muted-foreground group-hover:text-primary"
          />
        )}
      </a>
      {dm && (
        <a
          href={trace}
          className="inline-flex min-h-10 items-center gap-1 border-l px-2 font-medium text-primary hover:underline"
        >
          Trace
          <ArrowUpRight aria-hidden className="size-3.5" />
        </a>
      )}
    </div>
  )
}

export type ReplyProps = { page: ReplyPage | undefined; changePage: (offset: number) => void }

// The queue follows the Work filters but pages independently of the board.
export function Replies({ page, changePage }: ReplyProps) {
  if (!page) return null
  const counts = deliveryStates
    .map((state) => ({ ...state, count: page.counts[state.key] }))
    .filter((row) => row.count)
  if (!counts.length) return null
  const { rows, offset, total } = page
  return (
    <Card
      id="outgoing-replies"
      tabIndex={-1}
      role="region"
      aria-label="Outgoing replies"
      className="order-last min-w-0 scroll-mt-3 self-start @min-[30rem]/dashboard:col-span-2 @min-[56rem]/dashboard:order-none"
    >
      <header className="flex flex-wrap items-center gap-2 px-3 pt-2.5">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          <MessageSquareReply aria-hidden className="size-4 text-primary" />
          Outgoing replies
        </h2>
        <a
          href={href('activity', { stage: 'delivery' })}
          className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
        >
          All deliveries
          <ArrowUpRight aria-hidden className="size-3.5" />
        </a>
      </header>
      <div className="px-3 pt-2.5 pb-2">
        <div aria-hidden className="flex h-2 gap-0.5 overflow-hidden rounded-full">
          {counts.map(({ key, count, color }) => (
            <span key={key} className={cn('bg-current', color)} style={{ flex: count }} />
          ))}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-medium tabular-nums">
          {counts.map(({ key, count, label, color, Icon }) => (
            <span key={key} className={cn('inline-flex items-center gap-1', color)}>
              <Icon aria-hidden className="size-3.5" />
              {count} {label}
            </span>
          ))}
        </div>
      </div>
      {rows.map((row) => (
        <Reply
          key={row.intake.kind + (row.intake.kind === 'thread' ? row.intake.entry : row.intake.id)}
          row={row}
        />
      ))}
      {total > replyPageSize && (
        <nav
          aria-label="Reply pages"
          className="flex flex-wrap items-center justify-between gap-1 border-t p-1 text-xs tabular-nums"
        >
          <Button
            variant="ghost"
            size="sm"
            aria-label="Previous replies"
            disabled={!offset}
            onClick={() => changePage(Math.max(0, offset - replyPageSize))}
          >
            <ChevronLeft aria-hidden />
            Previous
          </Button>
          <span>
            {offset + 1}–{offset + rows.length} of {total}
          </span>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Next replies"
            disabled={offset + rows.length >= total}
            onClick={() => changePage(offset + replyPageSize)}
          >
            Next
            <ChevronRight aria-hidden />
          </Button>
        </nav>
      )}
    </Card>
  )
}
