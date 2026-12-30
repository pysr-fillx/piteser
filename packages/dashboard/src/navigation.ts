import { domainForPath } from '@piteser/core/operations'
import { useLayoutEffect, useState } from 'react'

// A filter change edits the current entry in place. It must not remount the
// page, discard a search in progress, or make Back step through every filter.
const address = () => location.pathname + location.search
let displayed = ''

export function replaceSearch(fields: Record<string, string | undefined>) {
  const url = new URL(location.href)
  url.search = ''
  for (const [key, value] of Object.entries(fields)) {
    if (value) url.searchParams.set(key, value)
  }
  if (url.href !== location.href) history.replaceState(history.state, '', url)
  displayed = address()
}

function readRoute(key: number) {
  const domain = domainForPath(location.pathname)
  if (!domain) throw new Error('Unknown console route.')
  return { domain, key }
}

export function useConsoleRoute() {
  const [route, setRoute] = useState(() => readRoute(0))
  useLayoutEffect(() => {
    let key = 0
    displayed = address()
    const restore = () => {
      // The browser also fires popstate for fragment jumps within a board.
      if (address() === displayed) return
      displayed = address()
      setRoute(readRoute(++key))
    }
    const follow = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      )
        return
      const link = event.target.closest('a[href]')
      if (
        !(link instanceof HTMLAnchorElement) ||
        link.hasAttribute('download') ||
        (link.target && link.target !== '_self') ||
        link.origin !== location.origin ||
        !domainForPath(link.pathname) ||
        link.hash
      )
        return
      event.preventDefault()
      if (link.href !== location.href) history.pushState(null, '', link.href)
      restore()
      window.scrollTo(0, 0)
    }
    // Document delegation also covers links rendered through a dialog portal.
    document.addEventListener('click', follow)
    window.addEventListener('popstate', restore)
    return () => {
      document.removeEventListener('click', follow)
      window.removeEventListener('popstate', restore)
    }
  }, [])
  return route
}
