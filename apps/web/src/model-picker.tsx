import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  Asterisk,
  Boxes,
  Check,
  CircleSlash,
  Layers,
  LayoutGrid,
  LoaderCircle,
  MoonStar,
  MousePointer2,
  Orbit,
  Search,
  SearchX,
  Shapes,
  Sparkle,
  Star,
  Unplug,
  Waves,
  X,
} from 'lucide-react'
import { model, type Model, type Workspace } from '@piteser/core'
import { Button, cn } from '@piteser/ui'
import './model-picker.css'

// A pool model can be prefixed by a route, e.g. local/deepseek-… or cursor-sdk-grok-….
const families = [
  {
    label: 'OpenAI',
    match: /(?:^|[-/])(gpt|codex|o[1-9])\b/i,
    icon: Orbit,
    color: 'text-emerald-600 dark:text-emerald-400',
  },
  {
    label: 'Anthropic',
    match: /(?:^|[-/])claude\b/i,
    icon: Asterisk,
    color: 'text-orange-600 dark:text-orange-400',
  },
  {
    label: 'Google',
    match: /(?:^|[-/])(gemini|gemma)\b/i,
    icon: Sparkle,
    color: 'text-blue-500 dark:text-blue-400',
  },
  {
    label: 'DeepSeek',
    match: /(?:^|[-/])deepseek\b/i,
    icon: Waves,
    color: 'text-indigo-600 dark:text-indigo-400',
  },
  { label: 'xAI', match: /(?:^|[-/])grok\b/i, icon: CircleSlash, color: 'text-foreground' },
  {
    label: 'Moonshot',
    match: /(?:^|[-/])kimi\b/i,
    icon: MoonStar,
    color: 'text-sky-600 dark:text-sky-400',
  },
  {
    label: 'Qwen',
    match: /(?:^|[-/])qwen/i,
    icon: Boxes,
    color: 'text-violet-600 dark:text-violet-400',
  },
  {
    label: 'Z.ai',
    match: /(?:^|[-/])glm\b/i,
    icon: Layers,
    color: 'text-cyan-700 dark:text-cyan-400',
  },
  {
    label: 'Cursor',
    match: /(?:^|[-/])(composer|cursor)\b/i,
    icon: MousePointer2,
    color: 'text-foreground',
  },
  { label: 'Other', match: /.*/, icon: Shapes, color: 'text-muted-foreground' },
]
const favoritesKey = 'piteser:model-favorites'
const keyOf = (item: Model) => item.provider + ':' + item.model
function savedFavorites() {
  try {
    const data = model.array().safeParse(JSON.parse(localStorage.getItem(favoritesKey) ?? 'null'))
    if (data.success) return data.data
  } catch {
    // Private browsing can disable persistent storage.
  }
}

type Props = { state: Workspace; selection: Model | undefined; choose: (next: Model) => void }

export function ModelPicker({ state, selection, choose }: Props) {
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [saved, setSaved] = useState(savedFavorites)
  const available = state.providers.filter((p) => p.available)
  const entries = available.flatMap((p) =>
    [...new Set(p.models)].map((id) => ({
      value: { provider: p.id, model: id },
      route: p.id === 'codeo' ? 'Codeo · eopay.xyz' : p.label + ' · ' + p.id,
      types: p.attachmentTypes?.[id] ?? [],
      family: families.find((f) => f.match.test(id))!,
      preferred: id === p.defaultModel,
    })),
  )
  const favorites = saved ?? entries.filter((entry) => entry.preferred).map((entry) => entry.value)
  const starred = new Set(favorites.map(keyOf))
  const active = selection && keyOf(selection)
  const [filter, setFilter] = useState(() =>
    entries.length > 8 && active && starred.has(active) ? 'Favorites' : 'All',
  )
  const terms = query.toLowerCase().trim().split(/\s+/)
  const counts = new Map<string, number>()
  for (const { value } of entries) counts.set(value.model, (counts.get(value.model) ?? 0) + 1)
  const groups = families.map((family) => ({
    ...family,
    items: entries.filter((entry) => {
      if (entry.family !== family) return false
      const { value, route } = entry
      const text = [value.model, value.provider, route, family.label].join(' ').toLowerCase()
      return terms.every((term) =>
        term === 'cod' || term === 'codeo' ? value.provider === term : text.includes(term),
      )
    }),
  }))
  const filters = [
    { label: 'Favorites', icon: Star, color: 'text-amber-500' },
    { label: 'All', icon: LayoutGrid, color: 'text-foreground' },
    ...groups.filter((group) => entries.some((entry) => entry.family.label === group.label)),
  ]
  const visible = groups
    .filter((group) => filter === 'All' || filter === 'Favorites' || filter === group.label)
    .map((group) => ({
      ...group,
      items: group.items
        .filter((entry) => filter !== 'Favorites' || starred.has(keyOf(entry.value)))
        .toSorted((a, b) => Number(b.preferred) - Number(a.preferred)),
    }))
    .filter((group) => group.items.length)

  function toggle(value: Model) {
    const next = starred.has(keyOf(value))
      ? favorites.filter((item) => keyOf(item) !== keyOf(value))
      : [...favorites, value]
    setSaved(next)
    try {
      localStorage.setItem(favoritesKey, JSON.stringify(next))
    } catch {
      /* Keep favorites available in this panel when storage is unavailable. */
    }
  }

  useEffect(() => {
    // Opening a bottom sheet must not also bring up the software keyboard.
    if (navigator.maxTouchPoints || !matchMedia('(pointer: fine)').matches) return
    const frame = requestAnimationFrame(() => search.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [])
  useEffect(() => {
    list.current?.scrollTo(0, 0)
  }, [filter, query])

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (event.key === '/' && target !== search.current) {
      event.preventDefault()
      search.current?.focus()
      return
    }
    if (event.key === 'Enter' && target === search.current && query.trim()) {
      const first = visible[0]?.items[0]
      if (first) choose(first.value)
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const rail = target.hasAttribute('data-filter')
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
        rail ? '[data-filter]' : '[data-model]',
      ),
    ]
    if (!buttons.length) return
    event.preventDefault()
    const index = buttons.findIndex((button) => button === target)
    const down = event.key === 'ArrowDown'
    if (!rail && index === 0 && !down) search.current?.focus()
    else
      buttons[
        index < 0
          ? down
            ? 0
            : buttons.length - 1
          : (index + (down ? 1 : -1) + buttons.length) % buttons.length
      ]?.focus()
  }

  const loading = !state.providers.length || (available.length > 0 && !entries.length)
  if (!entries.length)
    return (
      <div
        role="status"
        className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground"
      >
        {loading ? (
          <>
            <LoaderCircle className="size-6 animate-spin" />
            Loading models…
          </>
        ) : (
          <>
            <Unplug className="size-6" />
            <p className="font-medium text-foreground">No models connected</p>Connect a provider on
            your server to start chatting.
          </>
        )}
      </div>
    )

  return (
    <div className="model-picker flex min-h-0 flex-col gap-3" onKeyDown={navigate}>
      <div className="relative shrink-0">
        <Search className="pointer-events-none absolute top-3.5 left-3.5 size-4 text-muted-foreground" />
        <input
          ref={search}
          type="search"
          aria-label="Find a model or provider"
          placeholder="Find a model or provider"
          className="field h-11 pr-11 pl-10"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="search"
          value={query}
          onChange={(event) => {
            if (!query.trim() && event.target.value.trim()) setFilter('All')
            setQuery(event.target.value)
          }}
        />
        {query && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute top-0 right-0 text-muted-foreground"
            aria-label="Clear search"
            onClick={() => {
              setQuery('')
              search.current?.focus()
            }}
          >
            <X />
          </Button>
        )}
      </div>
      <div className="flex min-h-0 flex-1 gap-2">
        <nav
          aria-label="Model families"
          className="model-rail flex w-[70px] shrink-0 flex-col gap-1 overflow-y-auto overscroll-contain border-r pr-2"
        >
          {filters.map(({ label, icon: Icon, color }) => (
            <button
              type="button"
              data-filter
              key={label}
              aria-pressed={filter === label}
              className="flex min-h-14 shrink-0 flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-medium text-muted-foreground outline-offset-[-2px] hover:bg-secondary aria-pressed:bg-accent aria-pressed:text-foreground"
              onClick={() => setFilter(label)}
            >
              <Icon className={cn('size-5', color)} aria-hidden />
              {label}
            </button>
          ))}
        </nav>
        <div ref={list} className="min-w-0 flex-1 overflow-y-auto overscroll-contain">
          {visible.map((group) => (
            <section key={group.label} className="mb-2">
              <h3 className="section-label flex items-center justify-between px-2 py-1.5">
                {group.label}
                <span className="text-xs tabular-nums">{group.items.length}</span>
              </h3>
              {group.items.map(({ value, route, types }) => {
                const key = keyOf(value)
                const selected = key === active
                const favorite = starred.has(key)
                const label = value.model + ' via ' + value.provider
                return (
                  <div
                    className={cn(
                      'flex items-center rounded-xl hover:bg-secondary',
                      selected &&
                        'bg-indigo-50 hover:bg-indigo-50 dark:bg-indigo-400/15 dark:hover:bg-indigo-400/15',
                    )}
                    key={key}
                  >
                    <button
                      data-model
                      type="button"
                      aria-pressed={selected}
                      title={label}
                      aria-label={counts.get(value.model)! > 1 ? label : value.model}
                      className="flex min-h-14 min-w-0 flex-1 flex-col items-start justify-center gap-0.5 rounded-xl py-2 pl-2 text-left outline-offset-[-2px]"
                      onClick={() => choose(value)}
                    >
                      <span className="w-full text-sm font-medium tracking-[-.015em]">
                        {value.model}
                      </span>
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        {selected && (
                          <Check
                            className="size-3.5 shrink-0 text-indigo-600 dark:text-indigo-300"
                            aria-hidden
                          />
                        )}
                        {route}
                      </span>
                      {types.length > 0 && (
                        <span className="text-[11px] text-muted-foreground">
                          {[
                            types.some((type) => type.startsWith('image/')) ? 'Images' : '',
                            types.some((type) => type.startsWith('text/')) ? 'Text files' : '',
                            types.includes('application/pdf') ? 'PDF' : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-pressed={favorite}
                      aria-label={
                        favorite
                          ? 'Remove ' + label + ' from favorites'
                          : 'Add ' + label + ' to favorites'
                      }
                      onClick={() => toggle(value)}
                    >
                      <Star
                        className={cn(
                          'size-[17px]',
                          favorite
                            ? 'fill-amber-400 text-amber-500 dark:text-amber-400'
                            : 'text-muted-foreground/70',
                        )}
                      />
                    </Button>
                  </div>
                )
              })}
            </section>
          ))}
          {!visible.length && (
            <div
              role="status"
              className="flex flex-col items-center gap-2 px-2 py-8 text-center text-sm text-muted-foreground"
            >
              {!query.trim() && filter === 'Favorites' ? (
                <>
                  <Star className="size-6" />
                  <p>No favorites yet</p>
                  <p className="text-xs">Use the star next to a model to save it here.</p>
                </>
              ) : (
                <>
                  <SearchX className="size-6" />
                  <p>No matching models.</p>
                </>
              )}
              <Button
                type="button"
                variant="outline"
                className="mt-1 h-11"
                onClick={() => {
                  setQuery('')
                  setFilter('All')
                }}
              >
                Show all models
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
