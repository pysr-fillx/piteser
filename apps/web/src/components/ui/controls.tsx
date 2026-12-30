import { Menu } from '@base-ui/react/menu'
import { Dialog } from '@base-ui/react/dialog'
import { Check, ChevronDown, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from './button.tsx'

export function Choice<T extends string>({
  label,
  value,
  choices,
  icon,
  onChange,
  quiet = false,
  children,
}: {
  label: string
  value: T
  choices: readonly { value: T; label: string }[]
  icon?: ReactNode
  onChange: (value: T) => void
  quiet?: boolean
  children?: ReactNode
}) {
  const current = choices.find((c) => c.value === value)?.label
  return (
    <Menu.Root>
      <Menu.Trigger
        render={<Button variant={quiet ? 'ghost' : 'outline'} />}
        aria-label={label + ', ' + current}
        title={label}
      >
        {icon}
        {children ?? current}
        <ChevronDown className="chevron" size={15} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={6} align="end" className="z-50">
          <Menu.Popup className="popover">
            <Menu.RadioGroup value={value} onValueChange={onChange}>
              {choices.map((c) => (
                <Menu.RadioItem closeOnClick key={c.value} value={c.value} className="menu-item">
                  {c.label}
                  <Menu.RadioItemIndicator>
                    <Check size={15} />
                  </Menu.RadioItemIndicator>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}

export function Panel({
  title,
  onClose,
  children,
  drawer = false,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  drawer?: boolean
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-slate-950/30" />
        <Dialog.Popup className={drawer ? 'panel drawer' : 'panel modal'}>
          <div className="flex items-center justify-between gap-4">
            <Dialog.Title className="text-lg font-semibold tracking-tight">{title}</Dialog.Title>
            <Dialog.Close render={<Button size="icon" variant="ghost" />} aria-label="Close">
              <X size={18} />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
