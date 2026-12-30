import { useEffect, useLayoutEffect, useState } from 'react'

export function Wordmark() {
  return (
    <span className="wordmark">
      <svg viewBox="0 0 32 32" aria-hidden="true" fill="none">
        <path fill="currentColor" d="M2 8.5 15 1l14 7.5-13 7.6z" />
        <path fill="currentColor" opacity=".67" d="m2 12 14 7.6 13-7.5v6.4l-13 7.6L2 18.5z" />
        <path fill="currentColor" d="m2 22 9.5 5.2L5 31 2 29.3z" />
      </svg>
      Piteser
    </span>
  )
}

export function useMedia(query: string) {
  const [value, set] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const media = matchMedia(query)
    const update = () => set(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return value
}

function preference() {
  try {
    const value = localStorage.getItem('appearance')
    return value === 'dark' || value === 'light' ? value : 'system'
  } catch {
    return 'system'
  }
}

export function useTheme() {
  const [theme, set] = useState<string>(preference)
  const systemDark = useMedia('(prefers-color-scheme: dark)')
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === 'appearance' || !event.key) set(preference())
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', theme === 'dark' || (theme === 'system' && systemDark))
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', getComputedStyle(root).getPropertyValue('--background').trim())
  }, [theme, systemDark])
  function setTheme(value: string) {
    set(value)
    try {
      localStorage.setItem('appearance', value)
    } catch {
      // When storage is unavailable the choice still applies in this tab.
    }
  }
  return { theme, setTheme }
}
