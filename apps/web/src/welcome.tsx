import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowRight,
  Bell,
  BellOff,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  Ellipsis,
  LoaderCircle,
  Monitor,
  Moon,
  Share,
  Smartphone,
  SquarePlus,
  Sun,
  WifiOff,
} from 'lucide-react'
import { Button, Panel, Wordmark, Orb, cn } from '@piteser/ui'
import { api, queries, setPaired } from './api.ts'
import { Landscape } from './landscape.tsx'
import { NotificationOptions } from './notification-preferences.tsx'
import { enablePush, disablePush, ios, pushStatus, standalone, useTheme } from './device.ts'

export type Appearance = ReturnType<typeof useTheme>

export function Alert({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-xl bg-destructive/7 p-3 text-sm text-destructive"
    >
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      <span>{message}</span>
    </div>
  )
}

export function Loading({ retry }: { retry?: () => void }) {
  return (
    <div className="m-auto flex flex-col items-center gap-4 p-6 text-center">
      {retry ? (
        <>
          <WifiOff className="size-8 text-muted-foreground" />
          <h2 className="text-xl font-semibold">Can’t reach Piteser</h2>
          <p className="max-w-72 text-sm text-muted-foreground">
            Check your network and make sure your personal agent is running.
          </p>
          <Button onClick={retry}>Try again</Button>
        </>
      ) : (
        <>
          <Orb className="size-14 animate-pulse" />
          <span className="sr-only">Connecting</span>
        </>
      )}
    </div>
  )
}

export function Welcome({ children }: { children: ReactNode }) {
  return (
    <main className="welcome flex h-full w-full overflow-y-auto">
      <section className="mx-auto my-auto w-full max-w-[432px] px-7 py-8 text-center">
        {children}
      </section>
    </main>
  )
}

export function AppearanceSwitch({ theme, setTheme }: Appearance) {
  return (
    <div role="group" aria-label="Appearance" className="flex gap-1 rounded-xl bg-secondary p-1">
      {(
        [
          ['system', 'System', Monitor],
          ['light', 'Light', Sun],
          ['dark', 'Dark', Moon],
        ] as const
      ).map(([key, label, Icon]) => (
        <button
          type="button"
          key={key}
          aria-pressed={key === theme}
          onClick={() => setTheme(key)}
          className={cn(
            'flex h-10 flex-1 items-center justify-center gap-2 rounded-lg text-sm font-medium text-muted-foreground',
            key === theme && 'bg-background text-foreground shadow-xs',
          )}
        >
          <Icon className="size-4" />
          {label}
        </button>
      ))}
    </div>
  )
}

export function InstallGuide({ close }: { close: () => void }) {
  return (
    <Panel close={close} title="Add to Home Screen">
      <div className="mb-5 flex items-center gap-3 rounded-2xl bg-secondary p-4">
        <img src="/apple-touch-icon.png" alt="" className="size-14 rounded-[14px] shadow-sm" />
        <div>
          <p className="font-semibold">Piteser</p>
          <p className="text-sm text-muted-foreground">Open as an app to get notifications.</p>
        </div>
      </div>
      <ol className="space-y-5 pb-6 text-[15px] leading-relaxed">
        <li className="flex gap-3">
          <Share className="size-6 shrink-0" />
          <span>
            In Safari, tap <strong>Share</strong>. If it’s hidden, open the{' '}
            <strong>Page Menu</strong> beside the address or tap{' '}
            <Ellipsis className="inline size-4" /> <strong>More</strong> first.
          </span>
        </li>
        <li className="flex gap-3">
          <SquarePlus className="size-6 shrink-0" />
          <span>
            In the share sheet, tap <strong>View More</strong> if needed, then{' '}
            <strong>Add to Home Screen</strong>. Keep <strong>Open as Web App</strong> on, then tap{' '}
            <strong>Add</strong>.
          </span>
        </li>
        <li className="flex gap-3">
          <Smartphone className="size-6 shrink-0" />
          <span>Open Piteser from your Home Screen. Pair it with a new code if prompted.</span>
        </li>
      </ol>
      <Button size="lg" className="w-full" onClick={close}>
        Got it
      </Button>
    </Panel>
  )
}

export function Pair({ onPaired }: { onPaired: () => void }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [install, setInstall] = useState(false)
  async function submit() {
    setBusy(true)
    setError('')
    try {
      await api.pair(code)
      onPaired()
      setPaired(true)
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Welcome>
      <div className="welcome-scene">
        <Landscape />
        <Wordmark />
      </div>
      <h1>Welcome to Piteser</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Pair this device with your personal agent.
      </p>
      <form
        className="mt-5 space-y-3 text-left"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <div className="space-y-2">
          <label htmlFor="code" className="block text-sm font-medium">
            One-time code
          </label>
          <input
            id="code"
            className="field h-12 text-center font-mono text-xl tracking-wider uppercase placeholder:text-muted-foreground/60"
            autoComplete="one-time-code"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            required
            maxLength={30}
            placeholder="XXXX-XXXX-XXXX"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </div>
        {error && <Alert message={error} />}
        <Button size="lg" disabled={busy || !code.trim()} className="w-full text-[15px]">
          {busy ? (
            <LoaderCircle className="animate-spin" />
          ) : (
            <>
              Connect device <ArrowRight />
            </>
          )}
        </Button>
      </form>
      <div className="my-4 border-t pt-3 text-left text-sm">
        <p className="mb-2 text-muted-foreground">In the Piteser folder on your computer, run</p>
        <div className="flex items-center justify-between rounded-lg bg-secondary pl-3">
          <code>npm run pair</code>
          <Button
            size="icon"
            variant="ghost"
            aria-label={copied ? 'Copied' : 'Copy command'}
            onClick={() => {
              void navigator.clipboard
                .writeText('npm run pair')
                .then(() => setCopied(true))
                .catch(() => setError('Select and copy the command manually.'))
            }}
          >
            {copied ? <Check /> : <Copy />}
          </Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">The code expires in 5 minutes.</p>
      </div>
      {ios && !standalone() && (
        <Button variant="ghost" onClick={() => setInstall(true)}>
          <SquarePlus />
          Add to Home Screen
          <ChevronRight />
        </Button>
      )}
      {install && <InstallGuide close={() => setInstall(false)} />}
    </Welcome>
  )
}

export function Notifications({ done }: { done?: () => void }) {
  const [install, setInstall] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [status, setStatus] = useState(pushStatus)
  const { data, isError } = useQuery({ queryKey: ['push'], queryFn: api.push })
  const subscribed = data?.subscribed && status === 'granted'

  async function act(what: 'enable' | 'disable' | 'test') {
    if (!data) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      if (what === 'enable') {
        if (await enablePush(data)) done?.()
      } else if (what === 'disable') await disablePush()
      else if ((await api.test()).accepted) setMessage('Test sent. Check your notifications.')
      else setError('Subscription expired. Enable notifications again.')
    } catch (error) {
      setError(
        error instanceof DOMException
          ? 'Could not update notifications. Check this device’s permissions.'
          : (error as Error).message,
      )
    } finally {
      setStatus(pushStatus())
      await Promise.all([
        queries.invalidateQueries({ queryKey: ['push'] }),
        queries.invalidateQueries({ queryKey: ['notification-preferences'] }),
      ])
      setBusy(false)
    }
  }
  const text =
    status === 'install'
      ? 'Open Piteser from your Home Screen to receive alerts on iPhone.'
      : status === 'denied'
        ? 'Notifications are blocked. Allow them in Settings for Piteser, then reopen the app.'
        : status === 'unsupported'
          ? 'Push is unavailable here. You can still review every request and reply in Piteser.'
          : 'Get alerts for new replies, completed discussions and approval requests. Message contents stay off the lock screen.'
  const content = (
    <div className="space-y-4">
      <p className="text-sm leading-relaxed text-muted-foreground">{text}</p>
      {(error || isError) && <Alert message={error || 'Unable to load notification settings.'} />}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {status === 'install' ? (
        <Button className="w-full" size="lg" onClick={() => setInstall(true)}>
          <SquarePlus />
          How to install
        </Button>
      ) : (
        status !== 'unsupported' &&
        status !== 'denied' && (
          <div className="flex flex-wrap gap-2">
            {subscribed && (
              <Button
                variant="outline"
                className="grow"
                disabled={busy}
                onClick={() => void act('test')}
              >
                Send test
              </Button>
            )}
            <Button
              size={done ? 'lg' : 'default'}
              variant={subscribed ? 'outline' : 'default'}
              className="grow"
              disabled={busy || !data}
              onClick={() => void act(subscribed ? 'disable' : 'enable')}
            >
              {busy ? (
                <LoaderCircle className="animate-spin" />
              ) : subscribed ? (
                <BellOff />
              ) : (
                <Bell />
              )}
              {subscribed ? 'Turn off' : 'Enable notifications'}
            </Button>
          </div>
        )
      )}
      {!done && <NotificationOptions />}
      {done && (
        <Button variant="ghost" className="w-full" onClick={done}>
          {subscribed || status === 'denied' || status === 'unsupported' ? 'Continue' : 'Not now'}
        </Button>
      )}
      {install && <InstallGuide close={() => setInstall(false)} />}
    </div>
  )
  if (!done) return content
  return (
    <Welcome>
      <div className="relative mx-auto mb-7 size-20">
        <Orb className="hero-orb size-20" />
        <Bell className="absolute inset-0 m-auto size-9 fill-white/30 text-white drop-shadow-sm" />
      </div>
      <h1 className="mb-4">Stay in the loop</h1>
      {content}
    </Welcome>
  )
}
