import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, History, Pause, Play, RefreshCw, Search, Trash2, X } from 'lucide-react'
import type { ArchiveStatus } from '@piteser/slack/archive'
import type { SlackRoom } from '@piteser/slack/personal'
import { PageTitle } from '../components/page-title.tsx'
import { Button } from '../components/ui/button.tsx'
import { Panel } from '../components/ui/controls.tsx'
import { useArchiveControl, useArchiveSearch, type ReplyAccount } from './api.ts'
import { List, type Entry } from './messages.tsx'

type Props = { account: ReplyAccount; status: ArchiveStatus }

export function SavedHistory({ account, status, live }: Props & { live: () => void }) {
  const cache = useQueryClient()
  const command = useArchiveControl(account)
  const [confirm, setConfirm] = useState(false)
  const { mode, rooms, complete, threads, messages, listed, failures, retryAt, updated } = status
  const running = mode === 'running'
  const blocked = mode === 'blocked'
  const pending = !listed || rooms !== complete || threads > 0
  const refresh = () => {
    void cache.invalidateQueries({ queryKey: ['slack-personal', 'status'] })
    void cache.resetQueries({ queryKey: ['slack-personal', account.id, 'archive'] })
  }
  return (
    <div className="workspace chat-workspace slack">
      <div className="page-head">
        <PageTitle title="Saved history" sample={false} />
        <div className="flex items-center gap-1">
          <Button size="small" onClick={live}>
            <ArrowLeft size={14} />
            Live messages
          </Button>
          {mode !== 'off' && (
            <Button size="icon" aria-label="Refresh saved history" onClick={refresh}>
              <RefreshCw size={15} />
            </Button>
          )}
        </div>
      </div>
      {command.error && (
        <div role="alert" className="notice">
          {command.error.message}
        </div>
      )}
      {mode === 'off' ? (
        <section className="personal-setup">
          <History size={30} />
          <h2>
            Save history from <bdi>{account.workspace}</bdi>
          </h2>
          <p>
            Backfill all available channels, DMs, group DMs and threads from your Slack account.
            Piteser saves messages and file details on this host and keeps them in sync while the
            listener runs.
          </p>
          <p className="mt-3">
            Every paired device can search this history. Saved messages stay out of Work, agent
            tools and automatic replies.
          </p>
          <Button
            className="mt-5"
            variant="solid"
            disabled={command.isPending}
            onClick={() => command.mutate('start')}
          >
            Start backfill
          </Button>
        </section>
      ) : (
        <>
          <section
            aria-label="Backfill progress"
            className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-line py-3"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 text-sm">
                <strong>
                  {blocked
                    ? 'Reconnect Slack Personal'
                    : !running
                      ? 'Paused'
                      : pending
                        ? 'Backfilling'
                        : 'Syncing'}
                </strong>
                <span className="text-muted" dir="auto">
                  {account.workspace}
                </span>
              </div>
              <p className="mt-1 text-xs text-muted" role="status">
                {messages.toLocaleString()} messages · {complete} of {rooms}
                {!listed && '+'} conversations
                {threads > 0 &&
                  ' · ' + threads + (threads === 1 ? ' thread left' : ' threads left')}
              </p>
              {!!updated && (
                <p className="mt-1 text-xs text-muted">
                  Last sync at {new Date(updated).toLocaleTimeString()}.{' '}
                  {running && !pending && 'Older threads refresh on a daily pass.'}
                </p>
              )}
              {running && retryAt > 0 && (
                <p className="mt-1 text-xs">
                  Slack limited some requests. Retrying at {new Date(retryAt).toLocaleTimeString()}.
                </p>
              )}
              {running && failures > 0 && (
                <p role="alert">Some history is incomplete. Piteser will retry automatically.</p>
              )}
              {blocked && (
                <p role="alert">Check the user grant on the host and restart the listener.</p>
              )}
            </div>
            <div className="flex items-center gap-1">
              {!blocked && (
                <Button
                  size="small"
                  disabled={command.isPending}
                  onClick={() => command.mutate(running ? 'pause' : 'resume')}
                >
                  {running ? (
                    <>
                      <Pause size={14} />
                      Pause
                    </>
                  ) : (
                    <>
                      <Play size={14} />
                      Resume
                    </>
                  )}
                </Button>
              )}
              {!running && (
                <Button size="small" variant="ghost" onClick={() => setConfirm(true)}>
                  <Trash2 size={14} />
                  Remove saved history
                </Button>
              )}
            </div>
          </section>
          {confirm && !running && (
            <Panel title="Remove saved history?" onClose={() => setConfirm(false)}>
              <p className="my-4">
                Delete the saved Slack messages and backfill progress for {account.workspace} from
                this host for all paired devices. Messages in Slack stay unchanged.
              </p>
              <div className="flex justify-end gap-2">
                <Button onClick={() => setConfirm(false)}>Cancel</Button>
                <Button
                  disabled={command.isPending}
                  onClick={() => {
                    setConfirm(false)
                    command.mutate('clear')
                  }}
                >
                  Delete from host
                </Button>
              </div>
            </Panel>
          )}
          {!blocked && <ArchiveResults account={account} running={running} />}
        </>
      )}
    </div>
  )
}

function ArchiveResults({ account, running }: { account: ReplyAccount; running: boolean }) {
  const [value, setValue] = useState('')
  const [search, setSearch] = useState('')
  const [room, setRoom] = useState<SlackRoom>()
  const [thread, setThread] = useState<Entry>()
  useEffect(() => {
    const timer = setTimeout(() => setSearch(value.trim()), 200)
    return () => clearTimeout(timer)
  }, [value])
  return (
    <section aria-label="Saved Slack messages">
      <div className="log-controls">
        <label className="search">
          <Search size={15} />
          <input
            type="search"
            aria-label="Search saved history"
            placeholder="Search messages and filenames"
            autoComplete="off"
            maxLength={200}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
          {value && (
            <button onClick={() => setValue('')} aria-label="Clear search">
              <X size={15} />
            </button>
          )}
        </label>
      </div>
      {room && (
        <Button size="small" className="mb-2 max-w-full" onClick={() => setRoom(undefined)}>
          <span className="truncate" dir="auto">
            {room.name}
          </span>
          <X size={14} />
        </Button>
      )}
      <SavedList
        account={account}
        running={running}
        search={search}
        room={room}
        open={setThread}
        choose={setRoom}
      />
      {thread && (
        <Panel title={'Thread · ' + thread.room.name} drawer onClose={() => setThread(undefined)}>
          <SavedList
            account={account}
            running={running}
            search=""
            room={thread.room}
            thread={thread.message.threadId}
          />
        </Panel>
      )}
    </section>
  )
}

function SavedList({
  account,
  running,
  search,
  room,
  thread,
  open,
  choose,
}: {
  account: ReplyAccount
  running: boolean
  search: string
  room: SlackRoom | undefined
  thread?: string
  open?: (entry: Entry) => void
  choose?: (room: SlackRoom) => void
}) {
  const result = useArchiveSearch(account, { search, channel: room?.id, thread }, running)
  const rows =
    result.isError && !result.isFetchNextPageError
      ? []
      : (result.data?.pages.flatMap((page) => page.items) ?? [])
  const names: Record<string, string> = Object.create(null)
  for (const { room, message } of rows) {
    names[room.id] = room.name
    if (message.senderLabel) names[message.senderId] = message.senderLabel
  }
  names[account.ownerId] = 'You'
  return (
    <List
      account={account}
      archived
      names={names}
      rows={rows}
      overview={!room}
      thread={!!thread}
      choose={(room) => choose?.(room)}
      {...(open && { open })}
      loading={result.isFetching}
      failed={result.isError}
      more={result.hasNextPage ? () => void result.fetchNextPage() : undefined}
    >
      {result.isError && (
        <div role="alert" className="notice">
          {result.error.message}
          <Button
            size="small"
            onClick={() =>
              void (result.isFetchNextPageError ? result.fetchNextPage() : result.refetch())
            }
          >
            Try again
          </Button>
        </div>
      )}
    </List>
  )
}
