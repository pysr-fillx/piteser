import {
  BookOpenText,
  Brain,
  Cable,
  ChartNoAxesCombined,
  CircleDollarSign,
  ClipboardList,
  FileDiff,
  GitBranch,
  GitPullRequest,
  Hash,
  Mail,
  MessagesSquare,
  Paperclip,
  Send,
  Sparkles,
  SquareTerminal,
  Waypoints,
  type LucideIcon,
} from 'lucide-react'
import { cn } from '@piteser/ui'

const tools: Record<string, LucideIcon> = {
  slack: Hash,
  telegram: Send,
  notion: BookOpenText,
  github: GitPullRequest,
  gmail: Mail,
  cod: SquareTerminal,
  codeo: Waypoints,
  claude: Sparkles,
  git: GitBranch,
  aws: ChartNoAxesCombined,
  'cashmine-github': GitPullRequest,
  'cashmine-cup': CircleDollarSign,
  patch: FileDiff,
  memory: Brain,
  board: MessagesSquare,
  tasks: ClipboardList,
  attachments: Paperclip,
}

export function ToolIcon({
  id,
  large = false,
  compact = false,
}: {
  id: string
  large?: boolean
  compact?: boolean
}) {
  const Icon = Object.hasOwn(tools, id) ? tools[id]! : Cable
  if (compact) return <Icon className="size-3.5 shrink-0" aria-hidden />
  return (
    <span
      className={cn(
        'grid shrink-0 place-items-center rounded-lg',
        large ? 'size-9' : 'size-7',
        id === 'slack'
          ? 'bg-violet-500/10 text-violet-700 dark:text-violet-300'
          : id === 'telegram'
            ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
            : large
              ? 'bg-primary/10 text-primary'
              : 'bg-secondary text-muted-foreground',
      )}
    >
      <Icon className={large ? 'size-5' : 'size-4'} aria-hidden />
    </span>
  )
}
