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
    const installed = ios && standalone()
    const root = document.documentElement
    root.toggleAttribute('data-home-screen', installed)
    const editor = () => {
      const active = document.activeElement
      return active instanceof HTMLElement &&
        active.matches('textarea, input:not([type]), input[type=text], input[type=search]')
        ? active
        : null
    }
    let width = root.clientWidth
    // An orientation event can precede both layout and visual resizes.
    // Release the native keyboard before it gets pinned to the old display.
    const dismiss = () => {
      if (!installed) return
      editor()?.blur()
      if (viewport.scale === 1 && (window.scrollY || root.scrollTop)) window.scrollTo(0, 0)
    }
    const fold = () => {
      if (!installed || root.clientWidth <= 0) return
      if (Math.abs(root.clientWidth - width) > 120) dismiss()
      width = root.clientWidth
    }
    let restingWidth = width
    let restingHeight = root.clientHeight
    const update = () => {
      fold()
      // WebKit can publish a negative height and then zero as the Duo
      // folds, while the document and CSS viewport still fit the cover.
      const valid = viewport.height > 0 && Number.isFinite(viewport.height)
      if (valid && viewport.scale !== 1) return
      // Unfolding the Duo with its keyboard open can leave visualViewport
      // reporting the keyboard's height reduction even after a rotation.
      // Trust the resting window only when both layout measurements agree.
      // The physical screen may still describe the cover or include a status bar.
      const resting =
        installed &&
        !editor() &&
        viewport.offsetTop === 0 &&
        viewport.width === root.clientWidth &&
        window.innerHeight === root.clientHeight
      const height =
        !valid || (resting && viewport.height < root.clientHeight)
          ? root.clientHeight
          : viewport.height
      const top =
        valid && (!installed || editor()) && Number.isFinite(viewport.offsetTop)
          ? Math.max(0, viewport.offsetTop)
          : 0
      // Do not change this layout on blur. Safari may dismiss the keyboard
      // between pointerdown and click, and can shrink both heights together.
      const short = valid && height < 350
      const occluded = valid && Math.max(window.innerHeight, root.clientHeight) - height > 120
      // Installed iOS can shrink both viewports together and overlay a 58px
      // keyboard toolbar. Screen dimensions can stay stale after unfolding,
      // so compare to this window's resting height at the current width.
      if (
        !valid ||
        restingWidth !== root.clientWidth ||
        !document.activeElement?.matches('textarea, input')
      ) {
        restingWidth = root.clientWidth
        restingHeight = height
      }
      const accessory = installed && !occluded && restingHeight - height > 120
      root.toggleAttribute('data-low-height', short)
      root.toggleAttribute('data-keyboard', accessory || occluded)
      // 100lvh can extend beyond an installed WebKit window's hit-test area.
      root.style.setProperty('--viewport-height', valid ? height + 'px' : '100dvh')
      root.style.setProperty('--viewport-top', top + 'px')
      root.style.setProperty('--keyboard-inset', accessory ? '60px' : occluded ? '0px' : '')
    }
    // A pinch can temporarily suppress visual updates while layout width
    // changes. Keep observing the document independently of visual scale.
    const layout = installed ? new ResizeObserver(update) : undefined
    layout?.observe(root)
    const visibility = () => {
      if (document.hidden) dismiss()
      else update()
    }
    update()
    window.addEventListener('orientationchange', fold)
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    window.addEventListener('pageshow', update)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      layout?.disconnect()
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      window.removeEventListener('pageshow', update)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('orientationchange', fold)
    }
  }, [])
}
