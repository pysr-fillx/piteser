import { execFile } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { projectCheck, type ProjectCheck, type Workspace } from '@piteser/core'
import { loadWorkspaces } from './patch-workspaces.ts'
import { isolatedCheck } from './isolated-check.ts'
import type { PatchTools } from './prepare-patch.ts'
import {
  safeSpecialistPath,
  searchProjects,
  type Project,
  type SearchResult,
} from './project-search.ts'
import { readProjects } from './research.ts'

export type SpecialistContext = {
  scopes: NonNullable<Workspace['specialistScopes']>
  patch?: PatchTools
  forReply?: (botId: string, text: string, signal: AbortSignal) => Promise<SearchResult | undefined>
  read: (
    botId: string,
    text: string,
    signal: AbortSignal,
    allowAws?: boolean,
    record?: (check: ProjectCheck) => void,
  ) => Promise<string>
}

const account = z.strictObject({
  profile: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/),
  region: z.string().regex(/^[a-z]{2}-[a-z]{2,12}-\d{1,2}$/),
  accountId: z.string().regex(/^\d{12}$/),
  role: z.string().regex(/^[\w+=,.@-]{1,64}$/),
})
type Account = z.infer<typeof account>
const awsSettings = z.strictObject({
  'cashmine-engineer': account.optional(),
  'fillx-engineer': account.optional(),
})

function readProfiles(file: string): z.infer<typeof awsSettings> {
  try {
    const info = lstatSync(file)
    if (!info.isFile() || info.size > 4096 || info.mode & 0o077 || info.uid !== process.getuid?.())
      throw new Error()
    return awsSettings.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn('Specialist AWS access disabled. Check specialist-aws.json and its permissions.')
    return {}
  }
}

type AwsCommand = (args: string[], signal: AbortSignal) => Promise<string>
const run = promisify(execFile)
const cli: AwsCommand = async (args, signal) => {
  const command = run('aws', args, {
    signal,
    timeout: 8000,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024,
    cwd: homedir(),
    env: {
      HOME: homedir(),
      PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin',
      AWS_EC2_METADATA_DISABLED: 'true',
      AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
      AWS_MAX_ATTEMPTS: '1',
    },
  })
  command.child.stdin?.end()
  return (await command).stdout
}

const identity = z.object({ Account: z.string(), Arn: z.string() })
const states = z.array(z.enum(['OK', 'ALARM', 'INSUFFICIENT_DATA']))

// The CLI is a fixed read-only probe. It receives no request text and the model
// receives only regional totals, never the caller identity, alarm names or errors.
async function alarms(target: Account, aws: AwsCommand, signal: AbortSignal) {
  const { accountId, profile, role, region } = target
  const options = [
    '--profile',
    profile,
    '--region',
    region,
    '--output',
    'json',
    '--no-cli-pager',
    '--no-cli-auto-prompt',
  ]
  try {
    const caller = identity.parse(
      JSON.parse(await aws(['sts', 'get-caller-identity', ...options], signal)),
    )
    signal.throwIfAborted()
    const prefix = 'arn:aws:sts::' + accountId + ':assumed-role/' + role + '/'
    if (
      caller.Account !== accountId ||
      !caller.Arn.startsWith(prefix) ||
      !/^[\w+=,.@-]+$/.test(caller.Arn.slice(prefix.length))
    )
      throw new Error()
    const values = states.parse(
      JSON.parse(
        await aws(
          [
            'cloudwatch',
            'describe-alarms',
            '--alarm-types',
            'MetricAlarm',
            '--query',
            'MetricAlarms[].StateValue',
            ...options,
          ],
          signal,
        ),
      ),
    )
    const metricAlarms = { OK: 0, ALARM: 0, INSUFFICIENT_DATA: 0 }
    for (const state of values) metricAlarms[state]++
    return { region, metricAlarms }
  } catch {
    signal.throwIfAborted()
    return 'Unavailable. Cannot verify identity or read CloudWatch metric alarms.'
  }
}

type Scope = { projects: Project[]; aws?: Account | undefined }

// Use only server-defined bot IDs. Neither names nor role descriptions grant
// access. The review screen gets relative file names, never host paths or AWS identifiers.
export function specialistContext(directory: string, aws: AwsCommand = cli): SpecialistContext {
  const projects =
    readProjects(join(directory, 'specialist-projects.json'), true)?.filter((p) =>
      safeSpecialistPath(p.repo),
    ) ?? []
  const profiles = readProfiles(join(directory, 'specialist-aws.json'))
  const workspaces = loadWorkspaces(join(directory, 'specialist-workspaces.json'), projects)
  const cashmine = projects.filter((item) => /^Cashmine-ai\//i.test(item.repo))
  const fillx = projects.filter((item) => /^FillX-io\//i.test(item.repo))
  const access = new Map<string, Scope>([
    ['cashmine-engineer', { projects: cashmine, aws: profiles['cashmine-engineer'] }],
    ['cashmine-maintainer', { projects: cashmine }],
    ['fillx-engineer', { projects: fillx, aws: profiles['fillx-engineer'] }],
  ])
  return {
    patch: { load: workspaces.load, check: isolatedCheck },
    scopes: Object.fromEntries(
      Array.from(access, ([id, scope]) => [
        id,
        {
          repos: [...new Set(scope.projects.map((project) => project.repo))],
          aws: !!scope.aws,
          ...(workspaces.scopes.has(id) ? { workspaces: workspaces.scopes.get(id)! } : {}),
        },
      ]),
    ),
    async forReply(botId, text, signal) {
      const primary = access
        .get(botId)
        ?.projects.filter((p) => !p.ref?.startsWith('refs/piteser/reviewed/'))
      if (!primary?.length) return
      return searchProjects(text, primary, signal, 'specialist')
    },
    async read(botId, text, signal, allowAws = true, record) {
      signal.throwIfAborted()
      const scope = access.get(botId)
      if (!scope) return ''
      const git = scope.projects.length
        ? await searchProjects(text, scope.projects, signal, 'specialist')
        : 'No local repositories configured for this specialist.'
      const cloud = /\b(?:aws|cloudwatch)\b/i.test(text)
        ? allowAws && scope.aws
          ? await alarms(scope.aws, aws, signal)
          : 'AWS unavailable for this assignment.'
        : undefined
      signal.throwIfAborted()
      const observations = typeof git === 'string' ? undefined : workspaces.observations(git)
      if (record) {
        const result = typeof git === 'string' ? undefined : git
        const proof = projectCheck.safeParse({
          checked: result?.checked ?? 0,
          unavailable: result?.unavailable ?? 0,
          snapshots:
            result?.overview?.map(({ repo, sha, reviewed, sample }) => ({
              repo,
              sha,
              reviewed,
              sample,
              matches: result.hits.filter((hit) => hit.repo === repo && hit.sha === sha).length,
            })) ?? [],
          observations: observations?.length ?? 0,
          cloud:
            typeof cloud === 'object'
              ? cloud
              : !allowAws || !scope.aws || !cloud
                ? 'skipped'
                : 'unavailable',
        })
        if (proof.success) record(proof.data)
      }
      return JSON.stringify({ git, observations, aws: cloud })
    },
  }
}
