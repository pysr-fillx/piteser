import * as Dialog from '@radix-ui/react-dialog'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from './button.tsx'
import { cn } from './utils.ts'

export { Button, cn }

// The same accessible dialog becomes a bottom sheet on compact screens.
export function Panel({
  title,
  description,
  drawer = false,
  children,
  close,
}: {
  title: string
  description?: string
  drawer?: boolean
  children: ReactNode
  close: () => void
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Dialog.Portal>
        {/* Use portal order so a nested sheet's backdrop also covers its parent. */}
        <Dialog.Overlay className="overlay fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content
          className={cn(
            'panel fixed z-50 flex flex-col overflow-hidden bg-background shadow-2xl outline-none',
            drawer && 'drawer',
          )}
          onOpenAutoFocus={(event) => {
            // Keep the keyboard down until the user selects a field.
            event.preventDefault()
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
          }}
          aria-describedby={description ? 'panel-description' : undefined}
        >
          <div
            className={cn(
              'flex shrink-0 items-center justify-between gap-2 px-5 pt-4 pb-3',
              drawer && 'sr-only',
            )}
          >
            <Dialog.Title className="text-xl font-semibold tracking-tight">{title}</Dialog.Title>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="Close">
                <X className="size-5" />
              </Button>
            </Dialog.Close>
          </div>
          {description && (
            <Dialog.Description
              id="panel-description"
              className="px-5 pb-4 text-sm leading-relaxed text-muted-foreground"
            >
              {description}
            </Dialog.Description>
          )}
          <div
            className={cn(
              'min-h-0 overflow-y-auto overscroll-contain px-5 pb-5',
              drawer && 'h-full p-0',
            )}
          >
            {children}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function Menu({
  trigger,
  items,
}: {
  trigger: ReactNode
  items: { label: string; icon: ReactNode; onSelect: () => void; danger?: boolean }[]
}) {
  return (
    <Dropdown.Root modal={false}>
      <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          className="menu z-[60] min-w-48 rounded-2xl border bg-background p-1.5 shadow-lg"
          align="start"
          sideOffset={6}
          collisionPadding={12}
        >
          {items.map((item) => (
            <Dropdown.Item
              key={item.label}
              onSelect={item.onSelect}
              className={cn(
                'flex min-h-11 cursor-default items-center gap-3 rounded-xl px-3 text-sm font-medium outline-none select-none data-highlighted:bg-accent [&_svg]:size-[18px]',
                item.danger && 'text-destructive',
              )}
            >
              {item.icon}
              {item.label}
            </Dropdown.Item>
          ))}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  )
}

export { Wordmark, useMedia, useTheme } from './workspace.tsx'
export { AgentAvatar, Orb } from './agent-avatar.tsx'
