import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Blocks,
  ChevronDown,
  ChevronRight,
  LayoutList,
  ListPlus,
  MessageCircle,
  Moon,
  Notebook,
  Pencil,
  Pin,
  SquarePen,
  Sun,
  Sunrise,
} from 'lucide-react'
import type { Workspace } from '@piteser/core'
import { Button } from '@piteser/ui'
import { BotAvatar, botDraft, coordinator } from './bots.tsx'
import { Briefing } from './briefing.tsx'
import { Orb } from './welcome.tsx'
import type { Dispatch, Tool } from './tools.tsx'
import type { Section } from './sidebar.tsx'

type HomeProps = {
  state: Workspace
  drafts: Record<string, string>
  open: (tool: Tool) => void
  dispatch: Dispatch
  begin: (bot: string) => void
  select: (id: string) => void
  navigate: (view: Section) => void
  discuss: (text: string) => void
  composer: ReactNode
}

function Resume({
  state,
  drafts,
  select,
  begin,
  navigate,
  open,
}: Pick<HomeProps, 'state' | 'drafts' | 'select' | 'begin' | 'navigate' | 'open'>) {
  // A channel event is never a shortcut to private work, even if it was
  // pinned in an older app. Keep unsent specialist drafts easy to find.
  const chats = state.threads
    .filter((thread) => thread.source === 'web')
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.updatedAt - a.updatedAt)
  const specialists = state.bots.filter(
    (bot) => !bot.coordinator && drafts[botDraft(bot.id)]?.trim(),
  )
  const recent = [
    ...specialists.map((bot) => ({
      id: botDraft(bot.id),
      botId: bot.id,
      name: bot.name,
      title: drafts[botDraft(bot.id)]!,
      pinned: false,
      unsent: true,
      resume: () => begin(bot.id),
    })),
    ...chats.slice(0, 3).map((chat) => {
      const botId = chat.botId ?? coordinator
      const name = state.bots.find((bot) => bot.id === botId)?.name ?? chat.botName ?? 'Removed bot'
      return {
        id: chat.id,
        name,
        botId,
        title: chat.title,
        pinned: chat.pinned,
        unsent: !!drafts[chat.id]?.trim(),
        resume: () => select(chat.id),
      }
    }),
  ].slice(0, 3)
  if (!recent.length) {
    return (
      <div className="flex flex-wrap gap-2 py-2">
        <Button
          className="min-h-11 max-w-full rounded-full whitespace-normal"
          variant="outline"
          onClick={() => open('tasks')}
        >
          <ListPlus /> New task
        </Button>
        <Button
          className="min-h-11 max-w-full rounded-full whitespace-normal"
          variant="outline"
          onClick={() => open('memory')}
        >
          <Notebook /> Review memory
        </Button>
      </div>
    )
  }
  return (
    <section aria-label="Recent private chats" className="mt-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[13px] font-medium text-muted-foreground">
          Pick up where you left off
        </h2>
        <Button
          variant="ghost"
          className="-mr-2 h-11 gap-0.5 rounded-full px-2 text-[13px]"
          onClick={() => navigate('chats')}
        >
          All chats <ChevronRight className="size-3.5" />
        </Button>
      </div>
      {recent.map(({ id, botId, name, title, pinned, unsent, resume }) => (
        <button
          className="group flex min-h-12 w-full items-center gap-2.5 rounded-xl py-1 text-left hover:bg-secondary"
          key={id}
          type="button"
          onClick={resume}
        >
          {botId === coordinator ? (
            <MessageCircle className="ml-0.5 size-[17px] shrink-0 text-muted-foreground" />
          ) : (
            <BotAvatar id={botId} name={name} className="size-6 text-xs" />
          )}
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
          {unsent && (
            <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
              <Pencil className="size-3" /> Draft
            </span>
          )}
          {pinned && (
            <Pin aria-label="Pinned" className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          {botId !== coordinator && (
            <span className="max-w-[28%] truncate text-xs text-muted-foreground">{name}</span>
          )}
          <ArrowUpRight className="mr-1 size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
        </button>
      ))}
    </section>
  )
}

export function Home(props: HomeProps) {
  const { state, dispatch, open, select, discuss, composer, navigate, begin } = props
  const [now, tick] = useState(() => new Date())
  useEffect(() => {
    const update = () => tick(new Date())
    const timer = setInterval(update, 60000)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  const hours = now.getHours()
  const Light = hours < 5 || hours >= 18 ? Moon : hours < 12 ? Sunrise : Sun
  return (
    <>
      <header className="brief-header">
        <Button
          aria-label="Switch work"
          title="Switch work"
          className="-ml-[8px] h-[44px] min-w-0 gap-[6px] rounded-full px-[8px] text-[18px] font-semibold tracking-[-0.04em] has-[>svg]:px-[8px]"
          variant="ghost"
          onClick={() => navigate('chats')}
        >
          <Orb className="size-[25px] shrink-0" />
          <span className="truncate">Piteser</span>
          <ChevronDown className="size-[14px] text-muted-foreground" />
        </Button>
        <time
          className="ml-auto min-w-0 items-center gap-2 pr-1 text-[13px] whitespace-nowrap text-muted-foreground"
          dateTime={now.toISOString()}
        >
          <Light className="size-[17px] text-amber-600 dark:text-amber-300" />
          <span className="truncate">
            {now.toLocaleDateString(undefined, {
              weekday: 'short',
              month: 'short',
              day: 'numeric',
            })}
          </span>
        </time>
        <Button
          title="Board"
          aria-label="Board"
          size="icon"
          className="size-[44px]"
          variant="ghost"
          onClick={() => navigate('board')}
        >
          <LayoutList className="size-[19px]" />
        </Button>
        <Button
          title="Tools"
          aria-label="Tools"
          size="icon"
          className="size-[44px]"
          variant="ghost"
          onClick={() => navigate('tools')}
        >
          <Blocks className="size-[19px]" />
        </Button>
        <Button
          title="New chat"
          aria-label="New chat"
          size="icon"
          className="-mr-[8px] size-[44px]"
          variant="ghost"
          onClick={() => begin(coordinator)}
        >
          <SquarePen className="size-[20px]" />
        </Button>
      </header>
      <Briefing
        now={now}
        state={state}
        dispatch={dispatch}
        open={open}
        select={select}
        discuss={discuss}
        composer={composer}
        recent={<Resume {...props} />}
        activity={() => navigate('activity')}
      />
    </>
  )
}
