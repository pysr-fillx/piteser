import { useEffect, useState } from 'react'
import { api, type PushSettings } from './api.ts'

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

export const ios =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
export function standalone() {
  return (
    matchMedia('(display-mode: standalone)').matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone)
  )
}

export function pushStatus() {
  if (ios && !standalone()) return 'install'
  if (
    !window.isSecureContext ||
    !('serviceWorker' in navigator) ||
    !('Notification' in window) ||
    !('PushManager' in window)
  )
    return 'unsupported'
  return Notification.permission
}

export async function enablePush(settings: PushSettings) {
  // iOS requires requestPermission within a gesture. No network await before it.
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return false
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Piteser is still installing. Please try again.')), 10000),
    ),
  ])
  const key = Uint8Array.from(atob(settings.publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
    c.charCodeAt(0),
  )
  const old = await registration.pushManager.getSubscription()
  if (
    old &&
    old.options.applicationServerKey &&
    String(new Uint8Array(old.options.applicationServerKey)) !== String(key)
  )
    await old.unsubscribe()
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  })
  await api.subscribe(subscription)
  return true
}

export async function disablePush() {
  await api.unsubscribe()
  const registration = await navigator.serviceWorker.getRegistration()
  await (await registration?.pushManager.getSubscription())?.unsubscribe()
}

export function useTheme() {
  const [theme, setTheme] = useState(() => localStorage.getItem('appearance') ?? 'system')
  const systemDark = useMedia('(prefers-color-scheme: dark)')
  useEffect(() => {
    localStorage.setItem('appearance', theme)
    const dark = theme === 'dark' || (theme === 'system' && systemDark)
    document.documentElement.classList.toggle('dark', dark)
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', dark ? '#141416' : '#ffffff')
  }, [theme, systemDark])
  return { theme, setTheme }
}

// The visual viewport can move when the keyboard opens or the Duo unfolds.
// Keep the fixed application and its portaled sheets inside the visible area.
export function useViewport() {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const update = () => {
      if (viewport.scale !== 1) return
      // Keep the layout stable across a touch that blurs the input before
      // iOS delivers its click. Only restore it as the keyboard retracts.
      // Safari may shrink innerHeight along with the visual viewport.
      document.documentElement.toggleAttribute('data-low-height', viewport.height < 350)
      const style = document.documentElement.style
      style.setProperty('--viewport-height', viewport.height + 'px')
      style.setProperty('--viewport-top', viewport.offsetTop + 'px')
      style.setProperty(
        '--keyboard-inset',
        window.innerHeight - viewport.height > 120 ? '0px' : 'env(safe-area-inset-bottom, 0px)',
      )
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [])
}
