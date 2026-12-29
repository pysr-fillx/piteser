import { execFile } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import {
  cupFacts,
  projectCheck,
  type ChatContext,
  type ProjectCheck,
  type Workspace,
} from '@piteser/core'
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
import {
  awsAccount,
  awsEnv,
  cupSession,
  verifiedOptions,
  verifyCup,
  type Account,
  type AwsCommand,
} from './maintainer-aws.ts'
import { maintainerGithub, isCupQuestion } from './maintainer-github.ts'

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
    access?: ChatContext['maintainerAccess'],
  ) => Promise<string>
}

const maintainerSettings = z.strictObject({
  github: z.boolean().optional(),
  privateResearch: z.boolean().optional(),
  aws: awsAccount
    .extend({
      cupInstanceId: z
        .string()
        .regex(/^i-[a-f0-9]{17}$/)
        .optional(),
    })
    .optional(),
})
const awsSettings = z.strictObject({
  'cashmine-engineer': awsAccount.optional(),
  'fillx-engineer': awsAccount.optional(),
})

function readSettings<T extends z.ZodType>(file: string, schema: T): z.infer<T> | undefined {
  try {
    const info = lstatSync(file)
    if (!info.isFile() || info.size > 4096 || info.mode & 0o077 || info.uid !== process.getuid?.())
      throw new Error()
    return schema.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn('Specialist checks disabled. Check ' + basename(file) + ' and its permissions.')
  }
}

const run = promisify(execFile)
const cli: AwsCommand = async (args, signal) => {
  const command = run('aws', args, {
    signal,
    timeout: 8000,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024,
    cwd: awsEnv.HOME,
    env: awsEnv,
  })
  command.child.stdin?.end()
  return (await command).stdout
}

const states = z.array(z.enum(['OK', 'ALARM', 'INSUFFICIENT_DATA']))

// The CLI is a fixed read-only probe. It receives no request text and the model
// receives only regional totals, never the caller identity, alarm names or errors.
async function alarms(target: Account, aws: AwsCommand, signal: AbortSignal) {
  try {
    const options = await verifiedOptions(target, aws, signal)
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
    return { region: target.region, metricAlarms }
  } catch {
    signal.throwIfAborted()
    return 'Unavailable. Cannot verify identity or read CloudWatch metric alarms.'
  }
}

type Scope = { projects: Project[]; aws?: Account | undefined }

// Use only server-defined bot IDs. Neither names nor role descriptions grant
// access. The review screen gets relative file names, never host paths or AWS identifiers.
export function specialistContext(
  directory: string,
  aws: AwsCommand = (args, signal) =>
    args[0] === 'ssm' ? cupSession(directory, args, signal) : cli(args, signal),
  github: typeof maintainerGithub = maintainerGithub,
): SpecialistContext {
  const projects =
    readProjects(join(directory, 'specialist-projects.json'), true)?.filter((p) =>
      safeSpecialistPath(p.repo),
    ) ?? []
  const profiles = readSettings(join(directory, 'specialist-aws.json'), awsSettings) ?? {}
  const maintainer = projects.some((p) => p.repo.toLowerCase() === 'cashmine-ai/cashmine')
    ? readSettings(join(directory, 'cashmine-maintainer.json'), maintainerSettings)
    : undefined
  const workspaces = loadWorkspaces(join(directory, 'specialist-workspaces.json'), projects)
  const cashmine = projects.filter((item) => /^Cashmine-ai\//i.test(item.repo))
  const fillx = projects.filter((item) => /^FillX-io\//i.test(item.repo))
  const access = new Map<string, Scope>([
    ['cashmine-engineer', { projects: cashmine, aws: profiles['cashmine-engineer'] }],
    ['cashmine-maintainer', { projects: cashmine, aws: maintainer?.aws }],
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
          ...(id === 'cashmine-maintainer' && maintainer
            ? {
                github: !!maintainer.github,
                cup: !!maintainer.aws?.cupInstanceId,
                privateResearch: !!maintainer.privateResearch,
              }
            : {}),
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
    async read(botId, text, signal, allowAws = true, record, mode) {
      signal.throwIfAborted()
      const scope = access.get(botId)
      if (!scope) return ''
      const live =
        botId === 'cashmine-maintainer' &&
        (mode === 'paired' || (mode === 'privateSlack' && maintainer?.privateResearch))
          ? maintainer
          : undefined
      const cloudWatch =
        allowAws && (botId !== 'cashmine-maintainer' || live) ? scope.aws : undefined
      const [git, cloud, remote, cup] = await Promise.all([
        scope.projects.length
          ? searchProjects(text, scope.projects, signal, 'specialist')
          : 'No local repositories configured for this specialist.',
        /\b(?:aws|cloudwatch)\b/i.test(text)
          ? cloudWatch
            ? alarms(cloudWatch, aws, signal)
            : 'AWS unavailable for CloudWatch alarm counts.'
          : undefined,
        live?.github ? github(text, signal) : undefined,
        live?.aws?.cupInstanceId && isCupQuestion(text)
          ? verifyCup(live.aws, live.aws.cupInstanceId, aws, signal)
          : undefined,
      ])
      signal.throwIfAborted()
      const observations = typeof git === 'string' ? undefined : workspaces.observations(git)
      if (record) {
        const result = typeof git === 'string' ? undefined : git
        const proof = projectCheck.safeParse({
          ...(remote
            ? {
                github: {
                  status: remote.status,
                  checkedAt: remote.checkedAt,
                  numbers: remote.items.map((item) => item.number),
                  ...(remote.policy?.example
                    ? {
                        example: {
                          commissionSharePercent: remote.policy.example.commissionSharePercent,
                          totalSavingsPercent: remote.policy.example.totalSavingsPercent,
                        },
                      }
                    : {}),
                  ...(remote.searchUnavailable ? { searchUnavailable: true } : {}),
                  ...(remote.policyUnavailable ? { policyUnavailable: true } : {}),
                },
              }
            : {}),
          ...(cup
            ? {
                cup: {
                  status: cup.status,
                  checkedAt: cup.checkedAt,
                  ...(cup.status === 'ok' ? { verified: cupFacts.parse(cup) } : {}),
                  ...(cup.status === 'unavailable' ? { stage: cup.stage } : {}),
                },
              }
            : {}),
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
            typeof cloud === 'object' ? cloud : !cloudWatch || !cloud ? 'skipped' : 'unavailable',
        })
        if (proof.success) record(proof.data)
      }
      return JSON.stringify({ git, observations, aws: cloud, github: remote, cup })
    },
  }
}
