import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { promisify } from 'node:util'

export type Command = (
  program: 'gh' | 'aws',
  args: readonly string[],
  signal: AbortSignal,
) => Promise<unknown>
const execute = promisify(execFile)

// Only adapters construct argv. Use the host CLI's configured sign-in, never
// the bot's secrets, ambient cloud credentials or a repository-local config.
export const runCommand: Command = async (program, args, signal) => {
  signal.throwIfAborted()
  const home = homedir()
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    ...(program === 'gh'
      ? { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }
      : {
          AWS_EC2_METADATA_DISABLED: 'true',
          AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
          AWS_CLI_AUTO_PROMPT: 'off',
          AWS_PAGER: '',
          AWS_MAX_ATTEMPTS: '1',
        }),
  }
  try {
    const { stdout } = await execute(program, args, {
      signal,
      cwd: home,
      env,
      encoding: 'utf8',
      timeout: 8_000,
      maxBuffer: 1_048_576,
    })
    // A successful rerun can return an empty response.
    if (program === 'gh' && args.includes('POST') && !stdout.trim()) return null
    return JSON.parse(stdout)
  } catch {
    signal.throwIfAborted()
    // Neither stderr nor parse errors are safe to pass to the caller.
    throw new Error(program + ' did not return a usable response.')
  }
}
