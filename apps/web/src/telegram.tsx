import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ChevronRight,
  CircleCheck,
  LockKeyhole,
  MessagesSquare,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react'
import { Button, Panel } from '@piteser/ui'
import { telegram, type Account, type Directory, type Room } from './telegram-api.ts'
import { TelegramRoom } from './telegram-room.tsx'
import './telegram.css'

const roomType = { private: 'Private chat', saved: 'Saved Messages', group: 'Group' }

function Header({
  title,
  subtitle,
  back,
  close,
  children,
}: {
  title: string
  subtitle?: string | undefined
  back?: (() => void) | undefined
  close: () => void
  children?: ReactNode
}) {
  return (
    <header className="flex min-h-14 shrink-0 items-center gap-1 border-b px-2 py-1">
      {back ? (
        <Button size="icon" variant="ghost" aria-label="Back to Telegram rooms" onClick={back}>
          <ArrowLeft className="size-5" />
        </Button>
      ) : (
        <span className="mx-2 grid size-8 shrink-0 place-items-center rounded-full bg-sky-500 text-white">
          <Send className="size-4" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <h2 className="truncate font-semibold tracking-tight">{title}</h2>
        {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
      </div>
      {children}
      <Button variant="ghost" size="icon" aria-label="Close Scribe" onClick={close}>
        <X className="size-5" />
      </Button>
    </header>
  )
}

function Setup({ status, retry }: { status: 'off' | 'login' | 'unavailable'; retry: () => void }) {
  return (
    <section className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-sm leading-relaxed">
      <div className="inline-flex items-center gap-2 rounded-full bg-secondary px-3 py-1 text-xs font-medium">
        <LockKeyhole className="size-3.5" />
        Personal Telegram
      </div>
      <h3 className="text-xl font-semibold tracking-tight">
        {status === 'login'
          ? 'Sign in on your server'
          : status === 'off'
            ? 'Set up Scribe'
            : 'Telegram is unavailable'}
      </h3>
      <p>
        Scribe is the private client for your Telegram account. Choose which rooms it can open and
        review every message before sending.
      </p>
      <ol className="list-decimal space-y-3 pl-5">
        <li>Use your own Telegram API ID and hash on the computer running Piteser.</li>
        <li>
          Run <code className="rounded-md bg-secondary px-1.5 py-1">npm run telegram:login</code> in
          its terminal. Complete sign-in there.
        </li>
        <li>
          Set <code className="rounded-md bg-secondary px-1.5 py-1">PITESER_TDLIB=1</code> and
          restart Piteser with web and messaging enabled.
        </li>
      </ol>
      <p className="text-muted-foreground">
        Keep sign-in codes and credentials in the local terminal. Team bots and the Telegram bot
        channel cannot access these rooms.
      </p>
      <Button className="h-11 w-full" onClick={retry}>
        <RefreshCw />
        Check connection
      </Button>
    </section>
  )
}

type Props = { close: () => void; reset: (reason?: string) => void }

function Rooms({ close, reset }: Props) {
  const [directory, set] = useState<Directory>()
  const [offset, page] = useState(0)
  const [pages, track] = useState<number[]>([])
  const [choice, select] = useState<(Room & { revoke?: true }) | 'all' | null>(null)
  const [query, search] = useState('')
  const [saving, save] = useState(false)
  const [checking, check] = useState(false)
  const [disconnected, disconnect] = useState(false)
  const [pulse, ping] = useState(0)
  const [activity, notify] = useState(false)
  const ready = directory?.status === 'ready'
  const [lifetime] = useState(() => new AbortController())
  const fail = useCallback(
    (error: unknown) => {
      if (!lifetime.signal.aborted)
        reset(error instanceof Error ? error.message : 'Reopen Scribe to continue.')
    },
    [lifetime, reset],
  )

  useEffect(() => () => lifetime.abort(), [lifetime])
  useEffect(() => {
    const controller = new AbortController()
    void telegram
      .rooms(controller.signal, offset)
      .then(set)
      .catch((error) => {
        if (!controller.signal.aborted) fail(error)
      })
    return () => controller.abort()
  }, [offset, fail])

  useEffect(() => {
    if (!ready) return
    const stream = new EventSource('/api/telegram/events')
    const validate = () => {
      check(true)
      ping((n) => n + 1)
    }
    stream.addEventListener('access', validate)
    stream.addEventListener('activity', () => notify(true))
    stream.onopen = () => {
      disconnect(false)
      validate()
    }
    stream.onerror = () => disconnect(true)
    return () => stream.close()
  }, [ready])

  // Recheck only the current page of room metadata. History always requires
  // the owner's explicit open, refresh or pagination action.
  useEffect(() => {
    if (directory?.status !== 'ready' || saving || disconnected) return
    const controller = new AbortController()
    const timer = setTimeout(
      async () => {
        try {
          const next = await telegram.rooms(controller.signal, offset)
          if (
            next.status !== 'ready' ||
            next.profileScope !== directory.profileScope ||
            next.account.id !== directory.account.id ||
            next.account.name !== directory.account.name
          ) {
            reset('Your Telegram account changed. Reopen Scribe to continue.')
            return
          }
          if (
            choice &&
            choice !== 'all' &&
            !next.rooms.some(
              (room) =>
                room.id === choice.id &&
                room.name === choice.name &&
                room.type === choice.type &&
                room.approved === choice.approved &&
                room.accessVersion === choice.accessVersion,
            )
          ) {
            reset('Room access changed. Reopen Scribe to continue.')
            return
          }
          check(false)
          set(next)
        } catch (error) {
          if (!controller.signal.aborted) fail(error)
        }
      },
      checking ? 0 : 45000,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [choice, directory, offset, reset, fail, checking, disconnected, pulse, saving])

  const title = 'Telegram · Scribe'
  if (!directory || directory.status !== 'ready')
    return (
      <>
        <Header title={title} close={close} />
        {directory ? (
          <Setup status={directory.status} retry={() => reset()} />
        ) : (
          <p role="status" className="m-auto p-5 text-sm text-muted-foreground">
            Opening Scribe…
          </p>
        )}
      </>
    )
  const { account, rooms, more, nextOffset, profileScope } = directory
  function changePage(next: number) {
    set(undefined)
    search('')
    page(next)
  }
  function leave() {
    select(null)
    search('')
  }
  async function access(account: Account, room: Room | 'all', approve: boolean) {
    if (saving) return
    save(true)
    try {
      if (room === 'all') {
        await telegram.revokeAll(lifetime.signal, account.id)
        reset()
      } else {
        const result = await telegram.access(
          lifetime.signal,
          { accountId: account.id, roomId: room.id },
          approve,
        )
        set((current) =>
          current?.status === 'ready'
            ? {
                ...current,
                rooms: current.rooms.map((item) => (item.id === room.id ? result.room : item)),
              }
            : current,
        )
        select(approve ? result.room : null)
      }
    } catch (error) {
      fail(error)
    } finally {
      save(false)
    }
  }
  const hidden = checking || disconnected
  const notice = (
    <div className="m-auto p-4 text-center">
      <p role="status" className="text-sm text-muted-foreground">
        {disconnected ? 'Reconnecting to Scribe…' : 'Checking Telegram access…'}
      </p>
      {disconnected && (
        <Button className="mt-4 h-11" variant="outline" onClick={close}>
          Close Scribe
        </Button>
      )}
    </div>
  )
  if (choice && choice !== 'all' && choice.approved && !choice.revoke)
    return (
      <>
        {hidden && notice}
        <div className={hidden ? 'hidden' : 'flex min-h-0 flex-1 flex-col'} inert={hidden}>
          <TelegramRoom
            key={choice.id}
            visible={!hidden}
            account={account}
            room={choice}
            profileScope={profileScope}
            back={leave}
            close={close}
            revoke={() => void access(account, choice, false)}
            revoking={saving}
            reset={reset}
            activity={activity}
            refreshed={() => notify(false)}
          />
        </div>
      </>
    )
  if (hidden) return notice
  if (choice)
    return (
      <>
        <Header title={title} subtitle={account.name} back={leave} close={close} />
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-sm leading-relaxed">
          <LockKeyhole className="size-7 text-muted-foreground" />
          <h3 className="text-xl font-semibold tracking-tight">
            {choice === 'all'
              ? 'Revoke all room access?'
              : choice.revoke
                ? 'Revoke room access?'
                : 'Allow access to this room?'}
          </h3>
          <p>
            Account <strong>{account.name}</strong> · {account.id}
          </p>
          {choice === 'all' ? (
            <p>
              This removes Scribe’s access to every approved room for this account, including rooms
              outside this list. Pending reviews will be cancelled.
            </p>
          ) : (
            <>
              <p className="rounded-xl bg-secondary p-3">
                <strong>{choice.name}</strong>
                <br />
                {roomType[choice.type]} · {choice.id}
              </p>
              {choice.revoke ? (
                <p>This closes the room on all paired devices and cancels pending reviews.</p>
              ) : (
                <>
                  <p>
                    Opening this room displays messages and sends normal read receipts for messages
                    you see. Access stays active until you revoke it.
                  </p>
                  <p className="text-muted-foreground">
                    Scribe asks again before sending each message. Room content stays out of AI
                    requests, other bots and the Board.
                  </p>
                </>
              )}
            </>
          )}
          <Button
            className="h-12 w-full"
            variant={choice === 'all' || choice.revoke ? 'destructive' : 'default'}
            disabled={saving}
            onClick={() => void access(account, choice, choice !== 'all' && !choice.revoke)}
          >
            {choice === 'all'
              ? 'Revoke all access'
              : choice.revoke
                ? 'Revoke room access'
                : 'Allow and open'}
          </Button>
          <Button className="h-11 w-full" variant="ghost" disabled={saving} onClick={leave}>
            Cancel
          </Button>
        </div>
      </>
    )
  const visible = rooms.filter((room) =>
    room.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  )
  return (
    <>
      <Header title={title} subtitle={account.name + ' · ' + account.id} close={close}>
        <Button
          size="icon"
          variant="ghost"
          aria-label="Refresh Telegram rooms"
          onClick={() => reset()}
        >
          <RefreshCw />
        </Button>
      </Header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
        {activity && (
          <p role="status" className="mt-3 text-sm font-medium">
            New Telegram activity. Open a room to refresh its messages.
          </p>
        )}
        <p className="py-4 text-sm leading-relaxed text-muted-foreground">
          Only Scribe can open these Telegram rooms. Reading messages sends read receipts. Every
          send needs your approval.
        </p>
        {!!rooms.length && (
          <label className="relative mb-3 block">
            <Search className="absolute top-3.5 left-3.5 size-4 text-muted-foreground" />
            <input
              type="search"
              placeholder="Find a room on this page"
              aria-label="Filter Telegram rooms"
              className="field h-11 bg-secondary pl-10"
              value={query}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => search(e.target.value)}
            />
          </label>
        )}
        {visible.map((room) => (
          <div className="flex items-center gap-1 border-b" key={room.id}>
            <button
              type="button"
              className="flex min-h-16 min-w-0 flex-1 items-center gap-3 px-1 py-2 text-left hover:bg-secondary"
              aria-label={(room.approved ? 'Open ' : 'Review access to ') + room.name}
              onClick={() => select(room)}
            >
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-sky-500/10 text-sky-700 dark:text-sky-300">
                {room.approved ? (
                  <MessagesSquare className="size-5" />
                ) : (
                  <LockKeyhole className="size-5" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{room.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {roomType[room.type]} · {room.approved ? 'Approved' : 'Locked'}
                </span>
              </span>
              {room.approved ? (
                <CircleCheck className="size-4 shrink-0 text-emerald-600" />
              ) : (
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              )}
            </button>
            {room.approved && (
              <Button
                variant="ghost"
                className="h-11 text-sm text-muted-foreground"
                aria-label={'Revoke access to ' + room.name}
                onClick={() => select({ ...room, revoke: true })}
              >
                Revoke
              </Button>
            )}
          </div>
        ))}
        {!visible.length && (
          <p role="status" className="py-6 text-center text-sm text-muted-foreground">
            {query ? 'No matching rooms on this page.' : 'No supported rooms on this page.'}
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          {!!pages.length && (
            <Button
              variant="outline"
              className="h-11"
              onClick={() => {
                changePage(pages.at(-1)!)
                track(pages.slice(0, -1))
              }}
            >
              Previous rooms
            </Button>
          )}
          {more && (
            <Button
              variant="outline"
              className="ml-auto h-11"
              onClick={() => {
                track([...pages, offset])
                changePage(nextOffset ?? offset + 100)
              }}
            >
              More rooms
            </Button>
          )}
        </div>
        <Button
          variant="ghost"
          className="mt-2 h-11 w-full text-muted-foreground"
          onClick={() => select('all')}
        >
          <ShieldCheck />
          Revoke all room access
        </Button>
      </div>
    </>
  )
}

export function Telegram({ close }: { close: () => void }) {
  const [key, renew] = useState(0)
  const [reason, setReason] = useState('')
  const reset = useCallback((message = '') => {
    setReason(message)
    renew((old) => old + 1)
  }, [])
  useEffect(() => {
    const hide = () => reset('Scribe was closed for privacy. Reopen it when you’re ready.')
    const visibility = () => {
      if (document.hidden) hide()
    }
    const offline = () =>
      reset('Scribe needs a connection. Check Telegram before retrying any unconfirmed sends.')
    window.addEventListener('pagehide', hide)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [reset])
  return (
    <Panel title="Telegram · Scribe" drawer close={close}>
      <div className="scribe flex h-full min-h-0 min-w-0 flex-col">
        {reason ? (
          <>
            <Header title="Telegram · Scribe" close={close} />
            <div className="m-auto space-y-4 overflow-y-auto p-5 text-center">
              <p role="alert" className="text-sm">
                {reason}
              </p>
              <Button className="h-11" onClick={() => reset()}>
                Reopen Scribe
              </Button>
            </div>
          </>
        ) : (
          <Rooms key={key} close={close} reset={reset} />
        )}
      </div>
    </Panel>
  )
}
