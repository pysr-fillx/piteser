import { deadlineSignal } from '@piteser/core/deadlines'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, fstatSync, readFileSync, openSync, closeSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { z } from 'zod'
import { cupFacts } from '@piteser/core'

export const awsAccount = z.strictObject({
  profile: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/),
  region: z.string().regex(/^[a-z]{2}-[a-z]{2,12}-\d{1,2}$/),
  accountId: z.string().regex(/^\d{12}$/),
  role: z.string().regex(/^[\w+=,.@-]{1,64}$/),
})
export type Account = z.infer<typeof awsAccount>
export type AwsCommand = (args: string[], signal: AbortSignal) => Promise<string>
export const awsEnv = {
  HOME: homedir(),
  PATH: '/usr/local/bin:/opt/homebrew/bin:/opt/agentic/bin:/usr/bin:/bin',
  AWS_EC2_METADATA_DISABLED: 'true',
  AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true',
  AWS_MAX_ATTEMPTS: '1',
}
const identity = z.object({ Account: z.string(), Arn: z.string() })

export async function verifiedOptions(target: Account, aws: AwsCommand, signal: AbortSignal) {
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
    throw new Error('AWS identity mismatch')
  return options
}

// The CashMine schema and production command stay on the operator's host.
// Only the exact reviewed bytes may run. Configuration, Slack and the model
// cannot provide shell text, a digest, a filename or SQL parameters.
const cupDigest = 'cb7eee7df856cae66470531856aaa10cf029c4a72ffcb7a5735d8834ba8e307c'
function readCupCheck(directory: string) {
  const fd = openSync(
    join(directory, 'cashmine-cup-check.sh'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const info = fstatSync(fd)
    if (
      !info.isFile() ||
      info.size > 8192 ||
      (info.mode & 0o777) !== 0o600 ||
      info.uid !== process.getuid?.()
    )
      throw new Error('Unsafe check file')
    const script = readFileSync(fd)
    if (createHash('sha256').update(script).digest('hex') !== cupDigest)
      throw new Error('Unexpected check version')
    return script
  } finally {
    closeSync(fd)
  }
}

// Keep stdin open until the remote exec exits. On cancellation terminate the
// local CLI and its session-manager-plugin together.
export async function cupSession(
  directory: string,
  args: string[],
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted()
  const checkCup = readCupCheck(directory)
  return new Promise((resolve, reject) => {
    const child = spawn('aws', args, {
      cwd: homedir(),
      env: awsEnv,
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    let output = ''
    const stop = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          child.kill('SIGKILL')
        }
      }
      reject(new Error('Session stopped'))
    }
    signal.addEventListener('abort', stop, { once: true })
    child.on('error', reject)
    child.stdout.setEncoding('utf8').on('data', (part: string) => {
      output += part
      if (output.length > 32768) stop()
    })
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop)
      if (code === 0) resolve(output)
      else reject(new Error('Session failed'))
    })
    child.stdin.on('error', stop)
    child.stdin.write(checkCup)
  })
}

const receipt = z.strictObject({
  readOnly: z.literal(true),
  approved: z.boolean(),
  ...cupFacts.shape,
})

export async function verifyCup(
  target: Account,
  instance: string,
  aws: AwsCommand,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const deadline = AbortSignal.any([signal, deadlineSignal(25000)])
  const base = { campaign: 'Coinbase Champions Cup', settlementMonth: '2026-11' }
  let stage = 'identity'
  try {
    const options = await verifiedOptions(target, aws, deadline)
    stage = 'target'
    const hosts = await aws(
      [
        'ec2',
        'describe-instances',
        '--filters',
        'Name=instance-state-name,Values=running',
        'Name=instance-id,Values=' + instance,
        '--query',
        'Reservations[].Instances[].InstanceId',
        ...options,
      ],
      deadline,
    )
    z.tuple([z.literal(instance)]).parse(JSON.parse(hosts))
    deadline.throwIfAborted()
    stage = 'session'
    const output = await aws(
      [
        'ssm',
        'start-session',
        '--target',
        instance,
        '--reason',
        'Piteser read-only Coinbase Cup verification',
        ...options,
      ],
      deadline,
    )
    deadline.throwIfAborted()
    stage = 'receipt'
    // Reject echoed SQL, additional receipts and arbitrary session output.
    const rows = output.split(/[\r\n]/).filter((line) => line.includes('PITESER_CUP='))
    const row = rows.length === 1 && /^[ >$]*PITESER_CUP=(\{.{1,1024}\})$/.exec(rows[0]!)
    if (!row) throw new Error('No unique result')
    const result = receipt.parse(JSON.parse(row[1]!))
    const checkedAt = new Date().toISOString()
    if (
      !result.approved ||
      result.settlements !== result.matching ||
      (!result.settlements && result.creditRecorded) ||
      (!result.creditRecorded && result.deliveredCupClaim)
    )
      return { ...base, checkedAt, status: 'inconsistent' as const }
    return { ...base, checkedAt, status: 'ok' as const, ...result }
  } catch {
    signal.throwIfAborted()
    return { ...base, checkedAt: new Date().toISOString(), status: 'unavailable' as const, stage }
  }
}
