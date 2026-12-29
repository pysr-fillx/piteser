import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, Sunrise } from 'lucide-react'
import {
  digestLabels,
  notificationTiming,
  type DigestCategory,
  type NotificationTiming,
} from '@piteser/core'
import { Button } from '@piteser/ui'
import { api, queries } from './api.ts'

const key = ['notification-preferences']
function usePreferences() {
  return useQuery({
    queryKey: key,
    queryFn: api.notificationPreferences,
    refetchOnMount: 'always',
    refetchInterval: (query) => (query.state.data?.settings?.digestAt ? 30_000 : false),
  })
}

function stamp(at: number, timeZone?: string) {
  return new Date(at).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  })
}

const delivery = {
  app: 'Available in the app. Push is off.',
  quiet: 'Quiet hours were active. No alert sent.',
  pending: 'Waiting for push confirmation.',
  accepted: 'Push service accepted the alert.',
  failed: 'Alert delivery failed. Your digest is available here.',
}
export function MorningDigest() {
  const { data } = usePreferences()
  if (data?.last?.outcome === 'failed')
    return (
      <p role="alert" className="my-3 text-sm text-destructive">
        The morning digest failed. Piteser will retry at the next check.
      </p>
    )
  if (!data?.summary || !data.settings?.digestAt) return null
  const { from, at, counts, delivery: outcome } = data.summary
  const zone = data.settings.timeZone
  return (
    <details className="group my-3 rounded-2xl border bg-[var(--surface)] p-3 text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-3">
        <Sunrise className="size-5 shrink-0 text-[var(--brand)]" />
        <span className="grow font-semibold">
          Morning digest
          <span className="block text-xs font-normal text-muted-foreground">
            {stamp(at, zone)} · {zone}
          </span>
        </span>
        <ChevronDown className="size-4 shrink-0 group-open:rotate-180" />
      </summary>
      <p className="mt-3 text-muted-foreground">
        Changes across your workspace since {stamp(from, zone)}
      </p>
      <dl className="my-2 divide-y">
        {(Object.keys(digestLabels) as DigestCategory[]).map((kind) =>
          counts[kind] ? (
            <div key={kind} className="flex justify-between gap-2 py-1.5">
              <dt>{digestLabels[kind]}</dt>
              <dd className="font-medium tabular-nums">{counts[kind]}</dd>
            </div>
          ) : null,
        )}
      </dl>
      <p className={outcome === 'failed' ? 'text-destructive' : 'text-muted-foreground'}>
        {delivery[outcome]}
      </p>
    </details>
  )
}

const field = 'field mt-1 h-11 min-w-0'
const checks = {
  ready: 'Digest ready in Inbox',
  unchanged: 'No new changes',
  failed: 'Check failed. Will retry at the next check.',
}

function TimingForm({ saved }: { saved: NotificationTiming | null }) {
  const [zone, setZone] = useState(
    saved?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  )
  const [quiet, setQuiet] = useState(Boolean(saved?.quiet))
  const [start, setStart] = useState(saved?.quiet?.start ?? '22:00')
  const [end, setEnd] = useState(saved?.quiet?.end ?? '07:00')
  const [digest, setDigest] = useState(Boolean(saved?.digestAt))
  const [at, setAt] = useState(saved?.digestAt ?? '08:00')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const zones = useId()
  const next = notificationTiming.safeParse({
    timeZone: digest || quiet ? zone.trim() : (saved?.timeZone ?? 'UTC'),
    quiet: quiet ? { start, end } : null,
    digestAt: digest ? at : null,
  }).data
  const changed = saved ? JSON.stringify(next) !== JSON.stringify(saved) : digest || quiet
  async function apply() {
    if (!next) return
    setError('')
    setBusy(true)
    try {
      const result = await api.saveNotificationPreferences(next)
      await queries.cancelQueries({ queryKey: key })
      queries.setQueryData(key, result)
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="mt-3 grid gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        void apply()
      }}
    >
      <label className="flex items-center gap-2 font-medium">
        <input
          type="checkbox"
          className="size-4 accent-[var(--brand)]"
          checked={quiet}
          onChange={(event) => setQuiet(event.target.checked)}
        />
        Quiet hours
      </label>
      {quiet && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <label className="min-w-0">
              Quiet from
              <input
                className={field}
                required
                type="time"
                value={start}
                onChange={(event) => setStart(event.target.value)}
              />
            </label>
            <label className="min-w-0">
              Resume at
              <input
                className={field}
                required
                type="time"
                value={end}
                onChange={(event) => setEnd(event.target.value)}
              />
            </label>
          </div>
          <p className="text-muted-foreground">
            Mute all push alerts on this device, including approvals. Missed alerts stay in the app
            and won’t be sent later.
          </p>
        </>
      )}
      <label className="flex items-center gap-2 font-medium">
        <input
          type="checkbox"
          className="size-4 accent-[var(--brand)]"
          checked={digest}
          onChange={(event) => setDigest(event.target.checked)}
        />
        Morning digest
      </label>
      {digest && (
        <>
          <label>
            Daily check
            <input
              className={field}
              required
              type="time"
              value={at}
              onChange={(event) => setAt(event.target.value)}
            />
          </label>
          <p className="text-muted-foreground">
            Count new replies, reports, reviews and failures in your private Inbox. Unchanged days
            stay quiet. Push, if enabled, only says the digest is ready.
          </p>
        </>
      )}
      {(digest || quiet) && (
        <label>
          Time zone
          <input
            required
            className={field}
            list={zones}
            autoComplete="off"
            value={zone}
            onChange={(event) => setZone(event.target.value)}
          />
          <datalist id={zones}>
            <option value="UTC" />
            {Intl.supportedValuesOf?.('timeZone').map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
        </label>
      )}
      {!next && (
        <p role="alert" className="text-destructive">
          {quiet && start === end
            ? 'Choose different start and end times.'
            : 'Check your times and use a time zone such as Asia/Bangkok.'}
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <Button disabled={!next || busy || !changed}>Save notification preferences</Button>
    </form>
  )
}

export function NotificationOptions() {
  const { data, isError, refetch } = usePreferences()
  if (!data && !isError) return null
  const zone = data?.settings?.timeZone
  const quiet = data?.settings?.quiet
  const digest = data?.settings?.digestAt
  return (
    <div className="space-y-2 text-sm">
      {isError && (
        <p role="alert">
          Can’t load notification preferences.{' '}
          <button className="underline" onClick={() => void refetch()}>
            Retry
          </button>
        </p>
      )}
      {data?.failedPushAt && (
        <p role="alert" className="text-destructive">
          A push alert failed at {stamp(data.failedPushAt, zone)}. Check this device’s subscription
          and try a test.
        </p>
      )}
      {data && (
        <details className="rounded-xl border p-3">
          <summary className="cursor-pointer font-medium">
            Quiet hours and morning digest
            <span role="status" className="mt-1 block text-xs font-normal text-muted-foreground">
              {quiet ? 'Quiet ' + quiet.start + '–' + quiet.end : 'Quiet hours off'} ·{' '}
              {digest ? 'Digest at ' + digest : 'Digest off'}
              {(quiet || digest) && ' · ' + zone}
            </span>
          </summary>
          <p className="mt-3 text-muted-foreground">These settings apply to this paired device.</p>
          {data.last && (
            <p className="mt-2">
              Last check · {stamp(data.last.at, zone)} · {checks[data.last.outcome]}
            </p>
          )}
          {data.nextAt && <p>Next check · {stamp(data.nextAt, zone)}</p>}
          <TimingForm key={JSON.stringify(data.settings)} saved={data.settings} />
        </details>
      )}
    </div>
  )
}
