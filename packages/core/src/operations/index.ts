// The HTTP server and browser accept the same set of console paths.
// The domain DTOs have separate subpaths so clients import only their own schemas.
export const domains = ['work', 'intake', 'agents', 'tools', 'automations', 'activity'] as const
export type Domain = (typeof domains)[number]
export const consoleRoot = '/console'

export function isDomain(key: string): key is Domain {
  return domains.some((name) => name === key)
}

export function domainPath(domain: Domain) {
  return domain === 'work' ? consoleRoot : consoleRoot + '/' + domain + '/'
}

export function domainForPath(pathname: string): Domain | undefined {
  if (pathname === consoleRoot || pathname === consoleRoot + '/') return 'work'
  if (!pathname.startsWith(consoleRoot + '/')) return
  const page = /^\/([a-z]+)\/?$/.exec(pathname.slice(consoleRoot.length))?.[1]
  return page && isDomain(page) ? page : undefined
}
