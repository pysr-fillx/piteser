import { useMemo, useState } from 'react'
import { BookOpen, ChevronDown, Trash2, X } from 'lucide-react'
import { z } from 'zod'
import { Button } from '@piteser/ui'
import { ownerExamples } from './owner-examples.ts'
import { writingStats } from '@piteser/core'
import type { Counts } from './telegram-api.ts'
import { ownerGuideKey } from './api.ts'

const preferences = z.object({
  guidance: z.array(z.string().max(200)).max(12),
  words: z.number().nonnegative(),
  greeting: z.boolean(),
  lineBreak: z.boolean(),
  emoji: z.enum(['often', 'rare', 'mixed']),
})
type Preferences = z.infer<typeof preferences>
const stored = z.object({ scope: z.string(), guide: preferences })

function fromExamples(examples: string[]): Preferences {
  const { guidance, stats } = ownerExamples(examples)
  return {
    guidance,
    words: Math.round(stats.averageWords),
    greeting: stats.withGreeting * 2 >= stats.messages,
    lineBreak: stats.withLineBreak * 2 >= stats.messages,
    emoji: !stats.withEmoji ? 'rare' : stats.withEmoji * 2 >= stats.messages ? 'often' : 'mixed',
  }
}

function remembered(scope: string) {
  try {
    const result = stored.safeParse(JSON.parse(localStorage.getItem(ownerGuideKey) ?? 'null'))
    if (result.success && result.data.scope === scope) return result.data.guide
  } catch {
    /* Device storage can be disabled. */
  }
  return undefined
}

// The editor has no Telegram data as an input. A saved guide contains only
// deterministic advice derived from the owner's independently written examples.
export function useOwnerGuide(scope: string) {
  const [saved, save] = useState(() => remembered(scope))
  const [examples, change] = useState<string[]>([])
  const [notice, setNotice] = useState('')
  const guide = useMemo(() => (examples.length ? fromExamples(examples) : saved), [examples, saved])
  function persist(keep: boolean) {
    try {
      if (keep && guide) localStorage.setItem(ownerGuideKey, JSON.stringify({ scope, guide }))
      else localStorage.removeItem(ownerGuideKey)
      save(keep ? guide : undefined)
      setNotice(keep ? 'Guide saved on this device.' : 'Saved guide deleted.')
    } catch {
      setNotice('Device storage is unavailable.')
    }
  }
  return { guide, examples, change, saved, persist, notice }
}

export function GuideTips({ tips }: { tips: string[] }) {
  if (!tips.length) return null
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed">
      {tips.map((tip) => (
        <li key={tip}>{tip}</li>
      ))}
    </ul>
  )
}

export function GuideSummary({ guide, text }: { guide: Preferences | undefined; text: string }) {
  if (!guide) return null
  // Inspect only what is currently typed into the owner's composer. Incoming
  // messages, reply targets and room counts are never inputs to this helper.
  const current = writingStats([text])
  const hints: string[] = []
  if (current.messages) {
    if (guide.greeting && !current.withGreeting) hints.push('You usually start with a greeting.')
    if (guide.lineBreak && !current.withLineBreak) hints.push('Try a line break between ideas.')
    if (guide.emoji === 'often' && !current.withEmoji) hints.push('You often include an emoji.')
    if (guide.emoji === 'rare' && current.withEmoji) hints.push('Your examples use text only.')
    if (guide.words && current.averageWords > guide.words * 1.5)
      hints.push('This is longer than usual. Try shortening one sentence.')
  }
  return (
    <details className="mb-1 max-h-32 overflow-y-auto rounded-xl bg-secondary px-3 text-sm">
      <summary className="flex min-h-10 cursor-pointer items-center gap-2 font-medium">
        <BookOpen className="size-4" />
        {current.messages
          ? current.averageWords + ' words · usually ' + guide.words
          : 'My writing guide'}
        <ChevronDown className="ml-auto size-4" />
      </summary>
      <div className="pb-2">
        <GuideTips tips={hints.length ? hints : guide.guidance} />
      </div>
    </details>
  )
}

export function GuideEditor({
  guide,
  done,
}: {
  guide: ReturnType<typeof useOwnerGuide>
  done: () => void
}) {
  const [value, setValue] = useState('')
  const { examples, change, saved, notice, persist } = guide
  const guidance = guide.guide?.guidance ?? []
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 pb-4">
      <p className="text-sm leading-relaxed text-muted-foreground">
        Write original examples here, independently of Telegram. Your examples stay in this screen
        and disappear when you leave the room.
      </p>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (!value.trim() || examples.length >= 10) return
          change([...examples, value.trim()])
          setValue('')
        }}
      >
        <textarea
          aria-label="Original writing example"
          className="field block resize-y p-3"
          placeholder="Write a new example in your usual voice"
          rows={3}
          required
          value={value}
          maxLength={1000}
          onChange={(event) => setValue(event.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={!value.trim() || examples.length >= 10}
          className="h-11 w-full"
          onPointerDown={(event) => event.preventDefault()}
        >
          Add example
        </Button>
      </form>
      {examples.map((text, index) => (
        <div key={index} className="flex items-center gap-2 rounded-xl bg-secondary py-1 pr-1 pl-3">
          <p className="min-w-0 flex-1 py-1 text-sm whitespace-pre-wrap">{text}</p>
          <Button
            size="icon"
            variant="ghost"
            aria-label={'Remove example ' + (index + 1)}
            onClick={() => change(examples.filter((_, i) => i !== index))}
          >
            <X />
          </Button>
        </div>
      ))}
      {examples.length > 0 && (
        <Button variant="ghost" onClick={() => change([])}>
          Clear examples
        </Button>
      )}
      {!!guidance.length && (
        <section className="space-y-2 border-t pt-3">
          <h3 className="font-semibold">
            {examples.length ? 'Your writing guide' : 'Saved guide'}
          </h3>
          <GuideTips tips={guidance} />
          <p className="text-xs leading-relaxed text-muted-foreground">
            You can save these tips and style targets on this device for your paired Telegram
            account. Scribe never saves your examples here.
          </p>
          {examples.length > 0 && (
            <Button
              className="min-h-11 w-full whitespace-normal"
              variant="outline"
              onClick={() => persist(true)}
            >
              Remember guide on this device
            </Button>
          )}
        </section>
      )}
      {!!saved && (
        <Button variant="ghost" className="h-11 text-destructive" onClick={() => persist(false)}>
          <Trash2 />
          Delete saved guide
        </Button>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      <Button className="h-11 w-full" onClick={done}>
        Back to composer
      </Button>
    </div>
  )
}

export function RoomCounts({ counts }: { counts: Counts }) {
  return (
    <section className="space-y-3">
      <h3 className="font-semibold">Writing counts</h3>
      <p className="text-sm text-muted-foreground">
        Based on {counts.messages} selected {counts.messages === 1 ? 'message' : 'messages'}. These
        counts stay separate from your writing guide and disappear when you close this view.
      </p>
      <dl className="text-sm">
        {[
          ['Average words', counts.averageWords],
          ['Average characters', counts.averageCharacters],
          ['With a greeting', counts.withGreeting],
          ['With emoji', counts.withEmoji],
          ['With a line break', counts.withLineBreak],
          ['With a question mark', counts.withQuestion],
          ['With an exclamation mark', counts.withExclamation],
        ].map(([label, value]) => (
          <div key={label} className="flex justify-between border-t py-2">
            <dt>{label}</dt>
            <dd className="font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
