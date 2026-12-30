// These keys are shared by the route allowlist, build entry points and navigation.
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
