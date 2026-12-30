import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Bookmark,
  Check,
  ChevronRight,
  LockKeyhole,
  MessagesSquare,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
} from 'lucide-react'
import type { Room } from '@piteser/telegram/personal'
import { PageTitle } from '../components/page-title.tsx'
import { Button } from '../components/ui/button.tsx'
import { Panel } from '../components/ui/controls.tsx'
import { personal, errorText, type Rooms, type Status } from './api.ts'
import { PersonalSetup } from './connection.tsx'
import { AllMessages } from './all-messages.tsx'
import { ChatSettings } from './work.tsx'
import { useSidebar } from '../components/ui/sidebar.tsx'
import { Conversation } from './conversation.tsx'

function Avatar({ room }: { room: Room }) {
  return (
    <span aria-hidden className="personal-avatar" data-type={room.type}>
      {room.type === 'saved' ? (
        <Bookmark size={17} />
      ) : room.type === 'group' ? (
        <Users size={17} />
      ) : (
        Array.from(room.name)[0]
      )}
    </span>
  )
}

const kind = { private: 'Direct message', group: 'Group', saved: 'Private notes' }

function Chats({
  connection,
  refresh,
  focus,
}: {
  connection: Status
  refresh: () => void
  focus: string | undefined
}) {
  const initial = useRef(focus)
  const { isMobile } = useSidebar()
  const [snapshot, setData] = useState<Rooms & { revision?: string | undefined }>()
  const data = snapshot?.revision === connection.revision ? snapshot : undefined
  const [selected, select] = useState('')
  const [query, setQuery] = useState('')
  const [approvedOnly, setApprovedOnly] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [page, setPage] = useState(0)
  const [reload, setReload] = useState(0)
  const account = data?.account
  const room = data?.rooms.find((item) => item.id === selected)
  const rooms = data?.rooms.filter(
    (item) =>
      (!approvedOnly || item.approved) &&
      item.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const refreshRooms = () => {
    setReload((n) => n + 1)
    refresh()
  }

  // Names and messages live only in component state, never in the router or query cache.
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    async function read() {
      const pages = new Map<string, Room>()
      const approved = new Set<string>()
      let offset: number | undefined = 0
      let result: Rooms | undefined

      for (
        let i = 0;
        (i <= page || (result && approved.size < result.approvedCount)) && offset !== undefined;
        i++
      ) {
        const next: Rooms = await personal(
          '?offset=' + offset + (i > page ? '&approved=1' : ''),
          undefined,
          signal,
        )
        if (next.status !== 'ready' || (result && next.account.id !== result.account.id))
          throw new Error('Account changed. Refresh Telegram Personal.')
        if (next.nextOffset !== undefined && next.nextOffset <= offset) break
        if (i <= page) result = next
        for (const item of next.rooms) {
          pages.set(item.id, item)
          if (item.approved) approved.add(item.id)
          else approved.delete(item.id)
        }
        offset = next.nextOffset
      }
      if (!result || signal.aborted) return
      setData({ ...result, revision: connection.revision, rooms: [...pages.values()] })
      setError('')
      if (initial.current) {
        const target = [...pages.values()].find(
          (item) => item.approved && item.accessVersion === initial.current,
        )
        initial.current = undefined
        if (target) {
          select(target.id)
        } else setError('Access changed. Choose a chat again.')
      }
    }
    void read().catch((err) => {
      if (!signal.aborted) {
        setError(errorText(err))
        setData(undefined)
        select('')
      }
    })
    return () => controller.abort()
  }, [connection.revision, page, reload])

  async function access(target?: Room) {
    if (!account || busy) return
    setBusy(true)
    setError('')
    try {
      if (target) {
        const { room: updated } = await personal<{ room: Room }>('/access', {
          accountId: account.id,
          roomId: target.id,
          approve: !target.approved,
        })
        setData((current) =>
          current?.account.id === account.id
            ? {
                ...current,
                rooms: current.rooms.map((item) => (item.id === updated.id ? updated : item)),
              }
            : current,
        )
        if (!updated.approved) select('')
      } else {
        await personal('/revoke-all', { accountId: account.id, confirm: true })
        select('')
        setConfirm(false)
        setData(undefined)
        setPage(0)
      }
      refreshRooms()
    } catch (err) {
      setError(errorText(err))
      setConfirm(false)
      select('')
      refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="directory personal" data-open={!!room || selected === 'all'}>
      <aside className="directory-sidebar" aria-label="Telegram chats">
        <div className="page-head">
          <PageTitle title="Telegram Personal" sample={connection.sample} />
        </div>
        <div className="personal-account">
          <span className="personal-online" />
          <bdi>{account?.name ?? 'Loading chats…'}</bdi>
          <Button
            size="small"
            variant="ghost"
            disabled={busy}
            aria-label="Refresh chats"
            onClick={refreshRooms}
          >
            <RefreshCw size={14} />
          </Button>
        </div>
        <button
          className="directory-option personal-all"
          aria-pressed={!room}
          onClick={() => select('all')}
        >
          <MessagesSquare size={17} />
          All messages
        </button>
        <label className="personal-search">
          <Search size={14} />
          <input
            type="search"
            placeholder="Search chats"
            aria-label="Search chats"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="personal-filter">
          {[false, true].map((allowed) => (
            <button
              key={String(allowed)}
              aria-pressed={allowed === approvedOnly}
              onClick={() => setApprovedOnly(allowed)}
            >
              {allowed ? 'Approved' : 'All chats'}
            </button>
          ))}
        </div>
        <div className="directory-list">
          {rooms?.map((item) => (
            <button
              type="button"
              disabled={busy}
              className="directory-option"
              aria-pressed={room?.id === item.id}
              key={item.id}
              onClick={() => {
                select(item.id)
                setError('')
              }}
            >
              <Avatar room={item} />
              <span className="min-w-0 flex-1">
                <bdi className="block truncate font-medium">{item.name}</bdi>
                <small>{kind[item.type]}</small>
              </span>
              {item.approved ? (
                <Check size={15} className="personal-allowed" aria-label="Approved" />
              ) : (
                <LockKeyhole size={13} aria-label="Closed" />
              )}
            </button>
          ))}
          {rooms?.length === 0 && <p className="text-muted p-3 text-sm">No matching chats.</p>}
          {data?.nextOffset !== undefined && (
            <Button size="small" variant="ghost" onClick={() => setPage((n) => n + 1)}>
              Load more chats
            </Button>
          )}
        </div>
        {error && (
          <p className="op-error" role="alert">
            {error}
          </p>
        )}
        <div className="personal-foot">
          <Button
            size="small"
            variant="ghost"
            disabled={busy || !account}
            onClick={() => setConfirm(true)}
          >
            <ShieldCheck size={15} />
            Revoke all access
          </Button>
        </div>
      </aside>
      <section className="personal-main" aria-label="Telegram conversation">
        {room && account ? (
          <>
            <header className="personal-header">
              <Button
                size="icon"
                variant="ghost"
                aria-label="Back to chats"
                onClick={() => select('')}
              >
                <ArrowLeft size={17} />
              </Button>
              <Avatar room={room} />
              <div className="min-w-0 flex-1">
                <h2 className="truncate" dir="auto">
                  {room.name}
                </h2>
                <small>
                  {kind[room.type]} ·{' '}
                  {room.approved
                    ? room.rules.mode === 'assign'
                      ? 'Auto-assign'
                      : room.rules.mode === 'propose'
                        ? 'Proposals on'
                        : 'Approved'
                    : 'Closed'}
                </small>
              </div>
              {room.approved && (
                <ChatSettings
                  key={room.accessVersion}
                  accountId={account.id}
                  room={room}
                  onSaved={(updated) => {
                    setData(
                      (current) =>
                        current && {
                          ...current,
                          rooms: current.rooms.map((r) => (r.id === updated.id ? updated : r)),
                        },
                    )
                    refreshRooms()
                  }}
                />
              )}
              {room.approved && (
                <Button size="small" disabled={busy} onClick={() => void access(room)}>
                  Revoke access
                </Button>
              )}
            </header>
            {room.approved ? (
              <Conversation
                key={JSON.stringify([account.id, room.id, room.accessVersion])}
                account={account}
                room={room}
                sample={connection.sample}
                agents={!!connection.agents}
                activity={connection.activity}
                reload={reload}
              />
            ) : (
              <div className="personal-center">
                <LockKeyhole size={23} />
                <h2>
                  Open <bdi>{room.name}</bdi>?
                </h2>
                <p>
                  Paired devices can read this chat and see recent messages in All. Opening the chat
                  may mark messages as read. Agent context and every send require separate review.
                </p>
                <Button variant="solid" disabled={busy} onClick={() => void access(room)}>
                  Approve chat <ChevronRight size={15} />
                </Button>
              </div>
            )}
          </>
        ) : data && (!isMobile || selected === 'all') ? (
          <AllMessages
            key={data.account.id + connection.revision}
            accountId={data.account.id}
            rooms={data.rooms}
            activity={connection.activity}
            approvedCount={data.approvedCount}
            select={select}
          />
        ) : null}
      </section>
      {confirm && (
        <Panel title="Revoke all chat access?" onClose={() => setConfirm(false)}>
          <p className="my-4">
            This closes every chat on all paired devices and cancels drafts awaiting review. Your
            Telegram account stays connected.
          </p>
          <Button disabled={busy} onClick={() => void access()}>
            Revoke all chats
          </Button>
        </Panel>
      )}
    </div>
  )
}

export function TelegramPersonal({ focus }: { focus: string | undefined }) {
  const [initialFocus, setInitialFocus] = useState(focus)
  const [connection, setConnection] = useState<Status>()
  const [retry, setRetry] = useState(0)
  const refresh = useCallback(() => setRetry((n) => n + 1), [])
  useEffect(() => {
    let pending: AbortController | undefined
    function poll() {
      if (pending && !document.hidden) return
      pending?.abort()
      pending = undefined
      if (document.hidden) {
        setInitialFocus(undefined)
        setConnection(undefined)
        return
      }
      const controller = new AbortController()
      pending = controller
      void personal<Status>('/status', undefined, controller.signal)
        .then(
          (status) => {
            if (!controller.signal.aborted) setConnection(status)
          },
          () => {
            if (!controller.signal.aborted) setConnection({ status: 'unavailable', sample: false })
          },
        )
        .finally(() => {
          if (pending === controller) pending = undefined
        })
    }
    poll()
    const interval = window.setInterval(poll, 10000)
    document.addEventListener('visibilitychange', poll)
    return () => {
      pending?.abort()
      clearInterval(interval)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [retry])
  return connection?.status === 'ready' ? (
    <Chats focus={initialFocus} connection={connection} refresh={refresh} />
  ) : (
    <PersonalSetup status={connection?.status} refresh={refresh} />
  )
}
