// Adapted from shadcn/ui's Base UI sidebar (base-nova). Piteser uses the
// left icon rail and a Base UI dialog for the mobile sheet.
import * as React from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { Tooltip } from '@base-ui/react/tooltip'
import { useRender } from '@base-ui/react/use-render'
import { mergeProps } from '@base-ui/react/merge-props'
import { PanelLeft, X } from 'lucide-react'
import { Button, cn } from './button.tsx'

type SidebarContextProps = {
  state: 'expanded' | 'collapsed'
  isMobile: boolean
  openMobile: boolean
  setOpenMobile: (open: boolean) => void
  toggleSidebar: () => void
}

const SidebarContext = React.createContext<SidebarContextProps | null>(null)

export function useSidebar() {
  const context = React.useContext(SidebarContext)
  if (!context) throw new Error('useSidebar must be used within a SidebarProvider.')
  return context
}

const mobile = window.matchMedia('(width < 48rem)')

export function SidebarProvider({ children }: React.PropsWithChildren) {
  const [isMobile, setMobile] = React.useState(mobile.matches)
  const [openMobile, setOpenMobile] = React.useState(false)
  const [open, setOpen] = React.useState(() => localStorage.getItem('sidebar_state') !== 'false')
  const toggleSidebar = React.useCallback(() => {
    if (isMobile) setOpenMobile((value) => !value)
    else setOpen((value) => !value)
  }, [isMobile])

  React.useEffect(() => {
    localStorage.setItem('sidebar_state', String(open))
  }, [open])
  React.useEffect(() => {
    function resize() {
      setMobile(mobile.matches)
      setOpenMobile(false)
    }
    function keydown(event: KeyboardEvent) {
      if (event.key === 'b' && (event.metaKey || event.ctrlKey) && !event.repeat) {
        event.preventDefault()
        toggleSidebar()
      }
    }
    mobile.addEventListener('change', resize)
    window.addEventListener('keydown', keydown)
    return () => {
      mobile.removeEventListener('change', resize)
      window.removeEventListener('keydown', keydown)
    }
  }, [toggleSidebar])

  return (
    <SidebarContext.Provider
      value={{
        state: open || isMobile ? 'expanded' : 'collapsed',
        isMobile,
        openMobile,
        setOpenMobile,
        toggleSidebar,
      }}
    >
      <div data-slot="sidebar-wrapper" className="flex min-h-svh w-full">
        {children}
      </div>
    </SidebarContext.Provider>
  )
}

export function Sidebar({ children }: React.PropsWithChildren) {
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar()
  if (isMobile) {
    return (
      <Dialog.Root open={openMobile} onOpenChange={setOpenMobile}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-slate-950/30" />
          <Dialog.Popup
            data-slot="sidebar"
            data-mobile="true"
            className="sidebar fixed inset-y-0 left-0 z-50 w-64 max-w-[88vw] outline-none"
          >
            <Dialog.Title className="sr-only">Workspace navigation</Dialog.Title>
            {children}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    )
  }
  return (
    <aside
      data-slot="sidebar"
      data-state={state}
      data-collapsible={state === 'collapsed' ? 'icon' : ''}
      className="sidebar sticky top-0 h-svh w-56 shrink-0 transition-[width] duration-200 data-[state=collapsed]:w-12"
    >
      {children}
    </aside>
  )
}

export function SidebarTrigger() {
  const { toggleSidebar, isMobile, openMobile, state } = useSidebar()
  const expanded = isMobile ? openMobile : state === 'expanded'
  return (
    <Button
      data-slot="sidebar-trigger"
      variant="ghost"
      size="icon"
      className="size-8 rounded-md aria-expanded:bg-transparent"
      aria-label="Toggle sidebar"
      aria-expanded={expanded}
      title="Toggle sidebar (⌘/Ctrl+B)"
      onClick={toggleSidebar}
    >
      {isMobile && openMobile ? <X size={16} /> : <PanelLeft size={16} />}
    </Button>
  )
}

export function SidebarInset(props: React.ComponentProps<'main'>) {
  return <main data-slot="sidebar-inset" className="min-w-0 flex-1" {...props} />
}

export function SidebarHeader(props: React.ComponentProps<'div'>) {
  return <div data-sidebar="header" className="flex items-center justify-between" {...props} />
}

export function SidebarContent(props: React.ComponentProps<'div'>) {
  return <div data-sidebar="content" className="min-h-0 flex-1 overflow-y-auto" {...props} />
}

export function SidebarFooter(props: React.ComponentProps<'div'>) {
  return <div data-sidebar="footer" className="mt-auto" {...props} />
}

export function SidebarMenu(props: React.ComponentProps<'ul'>) {
  return <ul data-sidebar="menu" className="flex flex-col" {...props} />
}

export function SidebarMenuItem(props: React.ComponentProps<'li'>) {
  return <li data-sidebar="menu-item" {...props} />
}

export function SidebarMenuButton({
  render,
  isActive = false,
  tooltip,
  className,
  ...props
}: useRender.ComponentProps<'button'> & {
  isActive?: boolean
  tooltip: string
}) {
  const { state } = useSidebar()
  const button = useRender({
    defaultTagName: 'button',
    props: mergeProps<'button'>(
      {
        'aria-label': tooltip,
        className: cn(
          'flex w-full items-center gap-2 overflow-hidden rounded-md px-2 text-sm whitespace-nowrap',
          className,
        ),
      },
      props,
    ),
    render,
    state: { slot: 'sidebar-menu-button', sidebar: 'menu-button', active: isActive },
  })
  if (state === 'expanded') return button
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={button} />
      <Tooltip.Portal>
        <Tooltip.Positioner side="right" sideOffset={10} className="z-50">
          <Tooltip.Popup className="rounded-md bg-ink px-2.5 py-1.5 text-xs text-panel">
            {tooltip}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}

export function SidebarMenuSub(props: React.ComponentProps<'ul'>) {
  return (
    <ul
      data-slot="sidebar-menu-sub"
      data-sidebar="menu-sub"
      className="mx-3.5 flex min-w-0 flex-col gap-1 border-l border-line py-0.5 pl-2.5"
      {...props}
    />
  )
}

export function SidebarMenuSubItem(props: React.ComponentProps<'li'>) {
  return <li data-slot="sidebar-menu-sub-item" data-sidebar="menu-sub-item" {...props} />
}

export function SidebarMenuSubButton({
  render,
  isActive,
  ...props
}: useRender.ComponentProps<'a'> & { isActive: boolean }) {
  return useRender({
    defaultTagName: 'a',
    props: mergeProps<'a'>(
      { className: 'flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-sm' },
      props,
    ),
    render,
    state: { slot: 'sidebar-menu-sub-button', sidebar: 'menu-sub-button', active: isActive },
  })
}
