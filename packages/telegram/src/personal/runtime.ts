import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { stdin, stderr } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import debug from 'debug'
import type { Client } from 'tdl'
import { z } from 'zod'
import { SetupError } from '@piteser/core'
import { bounded, NativeAccount } from './native.ts'
import { Scribe } from './scribe.ts'

const credentials = z.strictObject({
  apiId: z.int32().positive(),
  apiHash: z.string().regex(/^[a-f0-9]{32}$/i),
  key: z.string().base64().length(44),
})
type Credentials = z.infer<typeof credentials>
export type ScribeService = Scribe | 'login' | 'unavailable'

function config(env: NodeJS.ProcessEnv) {
  return env.PITESER_TDLIB_CONFIG?.trim() || join(homedir(), '.config/piteser/telegram.json')
}

function read(file: string) {
  let fd
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.mode & 0o077 || stat.size > 4096)
      throw new SetupError('Use a private, owner-only Scribe configuration file.')
    return credentials.parse(JSON.parse(readFileSync(fd, 'utf8')))
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return
    throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

let binding: Promise<typeof import('tdl')> | undefined
async function load() {
  if (
    ['tdl', 'tdl:client', 'tdl:client:request', 'tdl:client:receive'].some((ns) =>
      debug.enabled(ns),
    )
  )
    throw new SetupError('Disable TDLib debug logging before using Scribe.')
  const [tdl, { getTdjson }] = await Promise.all([import('tdl'), import('prebuilt-tdlib')])
  tdl.configure({ tdjson: getTdjson(), verbosityLevel: 0 })
  tdl.execute({ _: 'setLogStream', log_stream: { _: 'logStreamEmpty' } })
  return tdl
}

// Synchronous getOption(version) loads the binding without creating a client.
export async function nativeVersion() {
  const tdl = await (binding ??= load())
  const option = tdl.execute({ _: 'getOption', name: 'version' })
  if (option._ !== 'optionValueString') throw new Error('No TDLib version.')
  return option.value
}

async function connect(directory: string, info: Credentials) {
  const tdl = await (binding ??= load())
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)
  const client = tdl.createClient({
    apiId: info.apiId,
    apiHash: info.apiHash,
    databaseDirectory: join(directory, 'db'),
    filesDirectory: join(directory, 'files'),
    databaseEncryptionKey: info.key,
    tdlibParameters: {
      use_file_database: false,
      use_chat_info_database: false,
      use_message_database: false,
      use_secret_chats: false,
      application_version: 'Piteser Scribe 1',
      device_model: 'Piteser',
      system_language_code: 'en',
    },
  })
  // Connection errors may carry private text. Surface only the generic status.
  client.on('error', () => {})
  return client
}

export async function openScribe(
  env: NodeJS.ProcessEnv,
  data: string,
): Promise<ScribeService | undefined> {
  if (env.PITESER_TDLIB !== '1') return
  let client: Client | undefined
  try {
    const info = read(config(env))
    if (!info) return 'login'
    const directory = join(data, 'scribe')
    client = await connect(directory, info)
    return new Scribe(new NativeAccount(client), { directory, key: info.key })
  } catch {
    if (client) await bounded(client.close(), 5000).catch(() => {})
    return 'unavailable'
  }
}

// No credentials are passed in arguments or environment variables. Disable
// echo, completion and input history even for the phone number and API ID.
export async function loginScribe(env: NodeJS.ProcessEnv, data: string) {
  if (!stdin.isTTY || !stderr.isTTY)
    throw new SetupError('Telegram Personal login requires an interactive local terminal.')
  const hidden = new Writable({
    write(_chunk, _encoding, done) {
      done()
    },
  })
  const input = createInterface({ input: stdin, output: hidden, terminal: true, historySize: 0 })
  const cancelled = new AbortController()
  input.on('SIGINT', () => cancelled.abort())
  const ask = async (label: string) => {
    stderr.write(label + ' (hidden) ')
    try {
      return await input.question('', { signal: cancelled.signal })
    } finally {
      stderr.write('\n')
    }
  }
  let client: Client | undefined
  try {
    const file = config(env)
    let info = read(file)
    if (!info) {
      info = credentials.parse({
        apiId: Number(await ask('Telegram API ID')),
        apiHash: (await ask('Telegram API hash')).trim(),
        key: randomBytes(32).toString('base64'),
      })
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      writeFileSync(file, JSON.stringify(info), { mode: 0o600, flag: 'wx' })
    }
    client = await connect(join(data, 'scribe'), info)
    await client.login({
      type: 'user',
      getPhoneNumber: () => ask('Phone with country code'),
      getAuthCode: () => ask('Telegram login code'),
      getPassword: () => ask('Two-step verification password'),
      getEmailAddress: () => ask('Login email'),
      getEmailCode: () => ask('Email code'),
      getName: () => Promise.reject(new Error('Existing accounts only.')),
      confirmOnAnotherDevice: () => {
        stderr.write('Confirm this login in Telegram on your other device.\n')
      },
    })
    const me = await bounded(client.invoke({ _: 'getMe' }))
    if (me.type._ !== 'userTypeRegular') throw new Error('Personal account required.')
  } catch {
    throw new SetupError(
      'Telegram Personal login did not complete. Check your local configuration and try again.',
    )
  } finally {
    input.close()
    if (client) await bounded(client.close(), 5000).catch(() => {})
  }
}
