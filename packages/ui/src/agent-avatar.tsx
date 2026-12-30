import { useId } from 'react'
import { cn } from './utils.ts'

export function Orb({ className }: { className?: string }) {
  return (
    <img
      className={cn('size-8 shrink-0 select-none', className)}
      src="/orb.svg"
      draggable={false}
      alt=""
    />
  )
}

const portraits = {
  planner: { hue: 263, mark: 'antenna' },
  reviewer: { hue: 167, mark: 'glasses' },
  'cashmine-engineer': { hue: 34, mark: 'helmet' },
  'cashmine-maintainer': { hue: 210, mark: 'headset' },
  'fillx-engineer': { hue: 347, mark: 'bolt' },
} as const

// Generate a persistent portrait for a custom agent. A Board guest can
// have only a name, while saved agents keep the same face after a rename.
function portrait(key: string) {
  if (Object.hasOwn(portraits, key)) return portraits[key as keyof typeof portraits]
  let hash = 0
  for (const ch of key) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0
  return { hue: hash % 360, mark: ['ears', 'antenna', 'headset', 'glasses'][(hash >>> 12) & 3] }
}

export function AgentAvatar({
  id,
  name,
  className,
}: {
  id?: string | undefined
  name: string
  className?: string | undefined
}) {
  const gradient = useId()
  const key = id ?? 'guest:' + name.toLowerCase()
  const size = cn('size-11 shrink-0 select-none rounded-full', className)
  if (key === 'piteser') return <Orb className={size} />
  const { hue, mark } = portrait(key)
  const light = 'hsl(' + hue + ' 98% 81%)'
  const trim = 'hsl(' + hue + ' 88% 54%)'
  const shadow = 'hsl(' + hue + ' 68% 29%)'
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className={size} focusable="false">
      <defs>
        <linearGradient id={gradient} x2=".35" y2="1">
          <stop stopColor={light} />
          <stop offset="1" stopColor={trim} />
        </linearGradient>
      </defs>
      <circle cx="24" cy="24" r="24" fill={'url(#' + gradient + ')'} />
      <path d="M9 48c0-14 30-14 30 0" fill={shadow} />
      <path d="M18 40q6 8 12 0" fill={light} />
      {mark === 'antenna' && <path d="M24 14V7" stroke={shadow} strokeWidth="3" />}
      {mark === 'antenna' && <circle cx="24" cy="7" r="3.5" fill="white" />}
      {mark === 'ears' && <path d="M9 24L9 6L22 16H26L39 6V24" fill={shadow} />}
      <rect x="8" y="12" width="32" height="27" rx="12" fill={shadow} />
      <rect x="8" y="10" width="32" height="27" rx="12" fill="white" />
      <rect x="11" y="16" width="26" height="17" rx="8" fill="#202434" />
      {mark === 'helmet' && (
        <>
          <path d="M10 15a14 11 0 0 1 28 0" fill={trim} stroke={shadow} strokeWidth="1.5" />
          <path d="M21 13V5h6v8" fill={light} />
          <path d="M8 15.5h32" stroke={shadow} strokeLinecap="round" strokeWidth="4" />
        </>
      )}
      {mark === 'headset' && (
        <>
          <path
            d="M7 25C7 0 41 0 41 25V29Q41 37 30 37"
            fill="none"
            stroke={shadow}
            strokeWidth="3"
          />
          <rect x="4" y="20" width="6" height="11" rx="3" fill="#202434" />
          <rect x="38" y="20" width="6" height="11" rx="3" fill="#202434" />
          <rect x="26" y="35" width="7" height="4" rx="2" fill="#202434" />
        </>
      )}
      {mark === 'bolt' && <path d="M27 2 16 13h7l-1 6L33 8h-7Z" fill={shadow} />}
      {mark === 'glasses' && (
        <g stroke={light} strokeWidth="1.7" fill="none">
          <circle cx="18.5" cy="24.5" r="5.5" />
          <circle cx="29.5" cy="24.5" r="5.5" />
        </g>
      )}
      <path
        d="M18.5 23v3m11-3v3"
        stroke={mark === 'glasses' ? 'white' : light}
        strokeWidth="3.4"
        strokeLinecap="round"
      />
    </svg>
  )
}
