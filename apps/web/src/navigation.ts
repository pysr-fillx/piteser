import { useCallback, useEffect, useState } from 'react'
import { domainForPath, domainPath } from '@piteser/core/operations'
import type { WorkView } from '@piteser/work'
import { sections, type Section } from './sidebar.tsx'

type View = Section | 'chat'
type Initial = { view: View; privateView: 'brief' | 'chat' }

export const boardPath = domainPath('work') + '?view=board'

function currentPage() {
  const domain = domainForPath(location.pathname)
  const view = domain === 'work' && new URLSearchParams(location.search).get('view')
  const workView: WorkView = view === 'board' || view === 'timeline' ? view : 'kanban'
  return { domain, workView }
}

// Dashboard URLs can be bookmarked. Ordinary clicks and history traversal
// keep the same editor state in Desk, even when the link is in a portal.
export function useNavigation(initial: Initial, closePanels: () => void) {
  const [page, setPage] = useState(() => ({ ...currentPage(), key: 0 }))
  const [view, setView] = useState(initial.view)
  const [privateView, setPrivateView] = useState(initial.privateView)
  const select = useCallback((next: View) => {
    setView(next)
    sessionStorage.setItem('view', next)
    if (next === 'brief' || next === 'chat') {
      setPrivateView(next)
      sessionStorage.setItem('private-view', next)
    }
    if (next !== 'activity') sessionStorage.removeItem('inbox-history')
  }, [])
  const visit = useCallback(() => {
    const saved: unknown = history.state?.view
    const route = currentPage()
    if (!route.domain) {
      const target = saved === 'chat' ? saved : sections.find((item) => item === saved)
      if (target) select(target)
    }
    // A new visit can point into the same page with different filters.
    setPage((last) => ({ ...route, key: last.key + 1 }))
    closePanels()
  }, [closePanels, select])

  const followLink = useCallback(
    (href: string, replace = false) => {
      if (replace) history.replaceState(null, '', href)
      else {
        if (!domainForPath(location.pathname)) history.replaceState({ view }, '')
        history.pushState(null, '', href)
      }
      visit()
    },
    [view, visit],
  )

  const navigate = useCallback(
    (next: View | 'board', replace = false) => {
      if (next === 'board') {
        followLink(boardPath, replace || location.pathname + location.search === boardPath)
      } else if (domainForPath(location.pathname)) {
        history.pushState({ view: next }, '', '/')
        visit()
      } else {
        select(next)
        closePanels()
      }
    },
    [closePanels, followLink, select, visit],
  )

  useEffect(() => {
    const follow = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      )
        return
      const link = event.target.closest('a')
      if (
        !(link instanceof HTMLAnchorElement) ||
        link.target ||
        link.hasAttribute('download') ||
        link.origin !== location.origin
      )
        return
      const href = link.getAttribute('href')
      // Fragment navigation can fire popstate and remount the board. Keep
      // local jumps within the current search, filters and scroll container.
      if (href?.startsWith('#') && domainForPath(location.pathname)) {
        const target = document.getElementById(link.hash.slice(1))
        if (target) {
          event.preventDefault()
          target.focus({ preventScroll: true })
          target.scrollIntoView()
        }
        return
      }
      if (!href?.startsWith('/')) return
      const review = link.pathname === '/' && link.hash.startsWith('#review/')
      if (!domainForPath(link.pathname) && !review) return
      event.preventDefault()
      followLink(link.href)
    }
    document.addEventListener('click', follow)
    window.addEventListener('popstate', visit)
    return () => {
      document.removeEventListener('click', follow)
      window.removeEventListener('popstate', visit)
    }
  }, [followLink, visit])

  // Record the tab before its lazy content loads, including for an immediate
  // refresh. Keep the same Work instance so its in-memory search survives.
  function changeWorkView(workView: WorkView) {
    const url = new URL(location.href)
    if (workView === 'kanban') url.searchParams.delete('view')
    else url.searchParams.set('view', workView)
    history.replaceState(history.state, '', url)
    setPage((last) => ({ ...last, workView }))
  }

  return {
    page,
    view: page.domain ? ('dashboard' as const) : view,
    privateView,
    navigate,
    changeWorkView,
  }
}
