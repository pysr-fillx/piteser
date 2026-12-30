import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import type { Availability, ProviderSnapshot } from '../contract.ts'

const execute = promisify(execFile)
export type StatusCommand = (
  command: 'codex' | 'claudeo',
  args: readonly string[],
) => Promise<{ stdout: string }>

// Only the launchers handle sign-in. Don't pass the listener's environment or
// a project directory to a CLI, and never log or return command output.
const localStatus: StatusCommand = (command, args) => {
  const { PATH, HOME, CODEX_HOME, CLAUDE_CONFIG_DIR, XDG_CONFIG_HOME } = process.env
  return execute(command, args, {
    cwd: homedir(),
    env: {
      PATH: process.env.PITESER_PROVIDER_PATH?.trim() || PATH,
      HOME,
      CODEX_HOME,
      CLAUDE_CONFIG_DIR,
      XDG_CONFIG_HOME,
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    },
    timeout: 5000,
    maxBuffer: 16_384,
    encoding: 'utf8',
  })
}

async function check(run: StatusCommand, command: 'codex' | 'claudeo'): Promise<Availability> {
  try {
    if (command === 'codex') {
      await run(command, ['login', 'status'])
      return 'available'
    }
    const { stdout } = await run(command, ['auth', 'status', '--json'])
    const { loggedIn } = JSON.parse(stdout)
    if (typeof loggedIn !== 'boolean') return 'unknown'
    return loggedIn ? 'available' : 'setup'
  } catch (error) {
    if (error instanceof Error && 'killed' in error && error.killed) return 'timeout'
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'ENOENT') return 'missing'
      if (error.code === 1) return 'setup'
    }
    return 'unknown'
  }
}

export function providerReader(sample: boolean, run: StatusCommand = localStatus) {
  let pending: Promise<ProviderSnapshot> | undefined
  return async (): Promise<ProviderSnapshot> => {
    if (sample) return { sample, checkedAt: Date.now(), codex: 'available', eopay: 'available' }
    // Share concurrent refreshes across tabs without caching an old login.
    pending ??= Promise.all([check(run, 'codex'), check(run, 'claudeo')])
      .then(([codex, eopay]) => ({ sample, checkedAt: Date.now(), codex, eopay }))
      .finally(() => {
        pending = undefined
      })
    return pending
  }
}
