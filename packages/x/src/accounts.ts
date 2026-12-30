import type { ReleaseProject } from '@piteser/core/releases'

export const accounts = {
  cashmine: 'CashMineio',
  fillx: 'Fillx_Official',
} as const satisfies Record<ReleaseProject, string>

export function matchesAccount(key: ReleaseProject, username: string) {
  return accounts[key].toLowerCase() === username.toLowerCase()
}
