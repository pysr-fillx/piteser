import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { delimiter, isAbsolute } from 'node:path'
import { deadlineSignal } from './deadlines.ts'

export type CliResult = { stdout: string; failed?: boolean; denied?: boolean }
export type RunCli = (
  command: 'gh' | 'aws',
  args: string[],
  signal: AbortSignal,
  input?: string,
) => Promise<CliResult>

// Let the installed CLI manage its own sign-in. No shell, inherited stdin, working
// checkout, listener secrets, token overrides or interactive sign-in prompts.
export const runCli: RunCli = (command, args, signal, input) => {
  const { PATH, XDG_CONFIG_HOME, GH_CONFIG_DIR, AWS_CONFIG_FILE, AWS_SHARED_CREDENTIALS_FILE } =
    process.env
  // Release checks use an isolated build home. Only these CLI processes
  // need the service user's existing profile and sign-in configuration.
  const home = process.env.PITESER_CLI_HOME?.trim() || homedir()
  if (!isAbsolute(home)) return Promise.reject(new Error('Use an absolute CLI home directory.'))
  const path = (process.env.PITESER_CLI_PATH?.trim() || PATH || '')
    .split(delimiter)
    .filter((dir) => isAbsolute(dir) && !dir.endsWith('/node_modules/.bin'))
    .join(delimiter)
  if (!path) return Promise.reject(new Error('No absolute CLI search directories.'))
  const env =
    command === 'gh'
      ? {
          GH_CONFIG_DIR,
          XDG_CONFIG_HOME,
          GH_PROMPT_DISABLED: '1',
          GH_NO_UPDATE_NOTIFIER: '1',
          GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
          NO_COLOR: '1',
        }
      : {
          AWS_CONFIG_FILE,
          AWS_SHARED_CREDENTIALS_FILE,
          AWS_EC2_METADATA_DISABLED: 'true',
          AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
          AWS_PAGER: '',
          AWS_CLI_AUTO_PROMPT: 'off',
          AWS_RETRY_MODE: 'standard',
          AWS_MAX_ATTEMPTS: '3',
        }
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        cwd: home,
        env: { PATH: path, HOME: home, ...env },
        signal: AbortSignal.any([signal, deadlineSignal(30_000)]),
        maxBuffer: 32 * 1024 * 1024,
        encoding: 'utf8',
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        // gh includes HTTP headers even for 304 and HTTP errors. Ignore partial
        // output on cancellation, missing executables and output overflows.
        if (!error) return resolve({ stdout })
        if (typeof error.code !== 'number' || error.killed || error.signal)
          return reject(new Error('Could not run the configured CLI.'))
        resolve({
          stdout: command === 'gh' ? stdout : '',
          failed: true,
          denied: /AccessDenied|UnauthorizedOperation|not authorized to perform/i.test(stderr),
        })
      },
    )
    // Keep request bodies (including source code) out of the process list.
    child.stdin?.on('error', () => child.kill())
    child.stdin?.end(input)
  })
}
