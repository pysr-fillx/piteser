import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ArrowUpCircle, LoaderCircle, RefreshCw } from 'lucide-react'
import { Button } from '@piteser/ui'
import { z } from 'zod'

const version = document.querySelector<HTMLMetaElement>('meta[name="piteser-version"]')?.content
const draftKey = 'piteser:update-drafts'
const saved = z.object({
  expires: z.number(),
  drafts: z.record(z.string(), z.string()),
  versions: z.record(z.string(), z.string()).optional(),
})
const messages = {
  idle: '',
  checking: 'Checking for updates…',
  ready: 'An update is ready.',
  applying: 'Updating…',
  current: 'You’re up to date.',
  failed: 'Couldn’t check for updates. Try again when connected.',
  unavailable: 'Automatic updates require a secure connection and service workers.',
  storage: 'Couldn’t preserve your draft. Save it before updating.',
  files: 'Send or remove selected files before updating. Files stay in this window.',
}
type Phase = keyof typeof messages
type Updates = {
  phase: Phase
  check: () => void
  apply: () => void
  hidden: boolean
  hide: () => void
}
const UpdateContext = createContext<Updates | null>(null)

// Persist unsent input only for an explicit update, never for normal browsing.
export function useDrafts() {
  const [initial] = useState(() => {
    try {
      const stored = saved.safeParse(JSON.parse(sessionStorage.getItem(draftKey) ?? 'null'))
      sessionStorage.removeItem(draftKey)
      if (stored.success && stored.data.expires > Date.now()) return stored.data
    } catch {
      /* Session storage may be disabled. */
    }
    return undefined
  })
  const [drafts, setDrafts] = useState<Record<string, string>>(initial?.drafts ?? {})
  const [versions, setVersions] = useState<Record<string, string>>(initial?.versions ?? {})
  useEffect(() => {
    const save = (event: Event) => {
      const active = Object.fromEntries(Object.entries(drafts).filter(([, text]) => text))
      if (!Object.keys(active).length) return
      try {
        sessionStorage.setItem(
          draftKey,
          JSON.stringify({
            drafts: active,
            versions: Object.fromEntries(Object.entries(versions).filter(([id]) => active[id])),
            expires: Date.now() + 60000,
          }),
        )
      } catch {
        event.preventDefault()
      }
    }
    window.addEventListener('piteser:reload', save)
    return () => window.removeEventListener('piteser:reload', save)
  }, [drafts, versions])
  return [drafts, setDrafts, versions, setVersions] as const
}

export function UpdateProvider({ children }: { children: ReactNode }) {
  const reg = useRef<ServiceWorkerRegistration | null>(null)
  const [phase, set] = useState<Phase>('idle')
  const [hidden, hide] = useState(false)
  const applying = useRef(false)
  const activated = useRef(false)
  const lastCheck = useRef(0)
  const check = useCallback(async (manual = false) => {
    const registration = reg.current
    if (!registration || applying.current) return
    if (registration.waiting || activated.current) {
      if (manual) hide(false)
      set('ready')
      return
    }
    if (!manual && (document.hidden || Date.now() - lastCheck.current < 30000)) return
    lastCheck.current = Date.now()
    if (manual) set('checking')
    try {
      await registration.update()
      if (!registration.installing && !registration.waiting && !activated.current && manual)
        set('current')
    } catch {
      if (manual) set('failed')
    }
  }, [])
  useEffect(() => {
    if (!('serviceWorker' in navigator)) {
      set('unavailable')
      return
    }
    let disposed = false
    const service = navigator.serviceWorker
    let controlled = Boolean(service.controller)
    const active = () => {
      // The first install also claims the current page.
      if (!controlled) {
        controlled = true
        return
      }
      const worker = service.controller
      if (!worker) return
      // WebKit can fire controllerchange before the activate event finishes.
      // A navigation mid-activation can leave the new page stuck in that state.
      const finished = () => {
        if (disposed || worker.state !== 'activated') return
        worker.removeEventListener('statechange', finished)
        if (applying.current) location.reload()
        else {
          activated.current = true
          set('ready')
          hide(false)
        }
      }
      worker.addEventListener('statechange', finished)
      finished()
    }
    const found = () => {
      const installing = reg.current?.installing
      if (!installing) return
      const changed = () => {
        if (disposed) return
        if (installing.state === 'installed' && controlled) {
          hide(false)
          set('ready')
        }
        if (installing.state === 'redundant' && controlled && !applying.current) set('failed')
      }
      installing.addEventListener('statechange', changed)
      changed()
    }
    service.addEventListener('controllerchange', active)
    void service
      .register('/sw.js', { updateViaCache: 'none' })
      .then((registration) => {
        if (disposed) return
        reg.current = registration
        registration.addEventListener('updatefound', found)
        if (registration.waiting && controlled) set('ready')
        if (registration.installing) found()
        else if (controlled) void check()
      })
      .catch(() => set('unavailable'))
    const resume = () => void check()
    window.addEventListener('online', resume)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)
    const timer = setInterval(resume, 300000)
    return () => {
      disposed = true
      clearInterval(timer)
      reg.current?.removeEventListener('updatefound', found)
      service.removeEventListener('controllerchange', active)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
      window.removeEventListener('pageshow', resume)
    }
  }, [check])

  const apply = () => {
    if (applying.current) return
    if (!window.dispatchEvent(new Event('piteser:before-update', { cancelable: true }))) {
      set('files')
      return
    }
    if (!window.dispatchEvent(new Event('piteser:reload', { cancelable: true }))) {
      set('storage')
      return
    }
    if (activated.current) {
      location.reload()
      return
    }
    const worker = reg.current?.waiting
    if (!worker) {
      void check(true)
      return
    }
    applying.current = true
    set('applying')
    worker.postMessage({ type: 'APPLY_UPDATE' })
    setTimeout(() => {
      applying.current = false
      sessionStorage.removeItem(draftKey)
      set('failed')
    }, 10000)
  }
  return (
    <UpdateContext.Provider
      value={{ phase, check: () => void check(true), apply, hidden, hide: () => hide(true) }}
    >
      {children}
    </UpdateContext.Provider>
  )
}

export function UpdateSettings() {
  const updates = useContext(UpdateContext)!
  const { phase, check, apply } = updates
  const busy = phase === 'checking' || phase === 'applying'
  const ready = phase === 'ready' || phase === 'storage' || phase === 'files'
  return (
    <section>
      <h3 className="section-label mb-2">App updates</h3>
      <p className="mb-3 text-sm text-muted-foreground" role="status">
        {messages[phase] || 'Piteser checks for updates automatically.'}
      </p>
      {/* Another tab can finish installing while Check is pressed. A new
          element prevents that same press from activating the update. */}
      {phase !== 'unavailable' && (
        <Button
          key={ready ? 'apply' : 'check'}
          variant={ready ? 'default' : 'outline'}
          className="w-full"
          disabled={busy}
          onClick={ready ? apply : check}
        >
          {busy ? (
            <LoaderCircle className="animate-spin" />
          ) : ready ? (
            <ArrowUpCircle />
          ) : (
            <RefreshCw />
          )}
          {ready ? 'Update now' : 'Check for updates'}
        </Button>
      )}
      <p className="mt-2 text-xs text-muted-foreground">Build {version}</p>
    </section>
  )
}

export function UpdateBanner() {
  const { phase, apply, hidden, hide } = useContext(UpdateContext)!
  if (hidden || !['ready', 'storage', 'files', 'applying'].includes(phase)) return null
  return (
    <div
      className="mx-3 mb-2 flex shrink-0 flex-wrap items-center gap-2 rounded-2xl border bg-secondary p-2 text-sm"
      role="status"
    >
      <span className="ml-1 min-w-24 flex-1">{messages[phase]}</span>
      {phase !== 'applying' && (
        <>
          <Button size="sm" variant="ghost" onClick={hide}>
            Later
          </Button>
          <Button size="sm" onClick={apply}>
            Update now
          </Button>
        </>
      )}
    </div>
  )
}
