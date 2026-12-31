import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ChevronRight,
  CircleHelp,
  ListChecks,
  Inbox,
  Layers,
  Moon,
  Plug,
  Send,
  SquarePen,
  Sun,
  Timer,
} from 'lucide-react'
import { section, sections, isSection, type Section } from '../sections.ts'
import { view, viewNames, type View } from '../../contract.ts'
import brand from '../mark.svg'
import slack from '../slack.png'
import aws from '@lobehub/icons-static-svg/icons/aws-color.svg'
import github from '@lobehub/icons-static-svg/icons/github.svg'
import notion from '@lobehub/icons-static-svg/icons/notion.svg'
import { useIntakeCount } from '../work/intake-data.ts'
import { DisconnectDevice } from './device-pairing.tsx'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarTrigger,
  useSidebar,
} from './ui/sidebar.tsx'

export type IngestionView = View | 'personal' | 'slack-personal'
const ingestion = view.options.flatMap<IngestionView>((item) =>
  item === 'telegram' ? [item, 'personal'] : item === 'slack' ? [item, 'slack-personal'] : [item],
)
export function SourceIcon({ value }: { value: IngestionView }) {
  switch (value) {
    case 'all':
      return <Layers size={15} />
    case 'slack':
    case 'slack-personal':
      return <img src={slack} width="15" height="15" alt="" />
    case 'personal':
    case 'telegram':
      return <Send size={15} className="text-sky-500" />
    case 'aws':
      return <img src={aws} width="15" height="15" alt="" />
    case 'github':
    case 'notion':
      return (
        <img
          className="mono-mark"
          src={value === 'github' ? github : notion}
          width="15"
          height="15"
          alt=""
        />
      )
    case 'timer':
      return <Timer size={15} />
    case 'manual':
      return <SquarePen size={15} />
  }
}

export function WorkspaceSidebar({
  active,
  onHelp,
}: {
  active: IngestionView | 'work' | 'providers' | Section
  onHelp: () => void
}) {
  const { state, toggleSidebar, setOpenMobile } = useSidebar()
  const [open, setOpen] = useState(true)
  const intake = useIntakeCount()
  const expanded = open && state === 'expanded'
  const [dark, setDark] = useState(() => localStorage.getItem('theme') === 'dark')
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    localStorage.setItem('theme', dark ? 'dark' : 'light')
  }, [dark])

  return (
    <Sidebar>
      <SidebarHeader>
        <div className="brand">
          <img src={brand} width="24" height="24" alt="" />
          Piteser
        </div>
        <SidebarTrigger />
      </SidebarHeader>
      <nav aria-label="Workspace" className="flex min-h-0 flex-1 flex-col">
        <SidebarContent>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Ingestion"
                isActive={
                  !expanded && active !== 'work' && active !== 'providers' && !isSection(active)
                }
                aria-expanded={expanded}
                aria-controls={expanded ? 'ingestion-sources' : undefined}
                onClick={() => {
                  if (state === 'collapsed') toggleSidebar()
                  setOpen(!expanded)
                }}
              >
                <Inbox size={16} />
                <span>Ingestion</span>
                <ChevronRight size={14} className="menu-chevron ml-auto" />
              </SidebarMenuButton>
              {expanded && (
                <SidebarMenuSub id="ingestion-sources" aria-label="Ingestion sources">
                  {ingestion.map((value) => (
                    <SidebarMenuSubItem key={value}>
                      <SidebarMenuSubButton
                        isActive={value === active}
                        render={
                          <Link
                            to="/"
                            search={{ source: value }}
                            aria-current={value === active ? 'page' : undefined}
                            activeOptions={{ explicitUndefined: true }}
                          />
                        }
                        onClick={() => setOpenMobile(false)}
                      >
                        <SourceIcon value={value} />
                        <span>
                          {value === 'telegram'
                            ? 'Telegram Bot'
                            : value === 'personal'
                              ? 'Telegram Personal'
                              : value === 'slack-personal'
                                ? 'Slack Personal'
                                : viewNames[value]}
                        </span>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  ))}
                </SidebarMenuSub>
              )}
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Work"
                isActive={active === 'work'}
                render={
                  <Link
                    to="/work"
                    search={{}}
                    aria-current={active === 'work' ? 'page' : undefined}
                  />
                }
                onClick={() => setOpenMobile(false)}
              >
                <ListChecks size={16} />
                <span>Work</span>
                {!!intake.data?.review && (
                  <span className="intake-count ml-auto" title="Intake decisions awaiting review">
                    {intake.data.review}
                  </span>
                )}
              </SidebarMenuButton>
            </SidebarMenuItem>
            {section.options.map((tab) => {
              const { title, icon: Icon } = sections[tab]
              return (
                <SidebarMenuItem
                  key={tab}
                  className={tab === 'connections' ? 'mt-3 border-t border-line pt-3' : ''}
                >
                  <SidebarMenuButton
                    tooltip={title}
                    isActive={active === tab}
                    render={
                      <Link
                        to="/operations"
                        search={{ tab }}
                        aria-current={active === tab ? 'page' : undefined}
                        activeOptions={{ exact: true }}
                      />
                    }
                    onClick={() => setOpenMobile(false)}
                  >
                    <Icon size={16} />
                    <span>{title}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )
            })}
          </SidebarMenu>
        </SidebarContent>
        <SidebarFooter>
          <SidebarMenu>
            <DisconnectDevice />
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Help"
                onClick={() => {
                  setOpenMobile(false)
                  onHelp()
                }}
              >
                <CircleHelp size={16} />
                <span>Help</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip={dark ? 'Use light theme' : 'Use dark theme'}
                onClick={() => setDark(!dark)}
              >
                {dark ? <Sun size={16} /> : <Moon size={16} />}
                <span>{dark ? 'Light theme' : 'Dark theme'}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                tooltip="Providers"
                render={<Link to="/providers" />}
                isActive={active === 'providers'}
                onClick={() => setOpenMobile(false)}
              >
                <Plug size={16} />
                <span>Providers</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </nav>
    </Sidebar>
  )
}
