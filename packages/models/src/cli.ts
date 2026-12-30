import { deadlineSignal } from '@piteser/core/deadlines'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AttachmentContent } from '@piteser/core'
import { claudeInput } from './files.ts'
import { BaseTextAdapter } from '@tanstack/ai/adapters'
import {
  EventType,
  type AdapterYieldChunk,
  type DefaultMessageMetadataByModality,
  type TextOptions,
} from '@tanstack/ai'

type Client = 'cod' | 'claude'
export type Launch = {
  binary: string
  args: string[]
  env: NodeJS.ProcessEnv
  images?: AttachmentContent[]
}
export type Execute = (launch: Launch, prompt: string, signal: AbortSignal) => Promise<string>

export function invocation(
  client: Client,
  binary: string,
  model: string,
  poolKey?: string,
): Launch {
  // Never forward the Slack token, browser sessions or integration credentials.
  const env: NodeJS.ProcessEnv = {
    HOME: homedir(),
    PATH: [
      dirname(process.execPath),
      dirname(binary),
      '/usr/local/bin',
      '/opt/homebrew/bin',
      '/usr/bin',
      '/bin',
    ].join(':'),
    LANG: 'en_US.UTF-8',
  }
  if (client === 'cod') {
    const args = [
      '--ask-for-approval',
      'never',
      'exec',
      '--sandbox',
      'read-only',
      '--ephemeral',
      '--skip-git-repo-check',
      '--ignore-user-config',
      '--no-read-memories',
      '--no-subagents',
      '--web-search',
      'disabled',
      '--disable',
      'apps',
      '--disable',
      'hooks',
      '--disable',
      'shell_tool',
      '--disable',
      'memories',
      '--model',
      model,
      '-',
    ]
    return { binary, args, env }
  }
  const args = [
    '--bare',
    '--print',
    '--output-format',
    'text',
    '--tools',
    '',
    '--strict-mcp-config',
    '--permission-mode',
    'dontAsk',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--model',
    model,
  ]
  if (poolKey) {
    env.ANTHROPIC_BASE_URL = 'https://pool.eopay.xyz'
    env.ANTHROPIC_AUTH_TOKEN = poolKey
  }
  return { binary, args, env }
}

// Children get a private working directory and input over stdin. Codex also
// reads the selected images there. No shell, tool output, terminal status or
// raw upstream errors are returned to a client.
export const execute: Execute = async (launch, prompt, signal) => {
  signal.throwIfAborted()
  const cwd = await mkdtemp(join(tmpdir(), 'piteser-model-'))
  try {
    const args = [...launch.args]
    for (const [index, file] of (launch.images ?? []).entries()) {
      const extension = file.attachment.type.split('/')[1]
      if (!extension || !['png', 'jpeg', 'webp'].includes(extension))
        throw new Error('Unsupported image.')
      const path = join(cwd, `image-${index}.${extension}`)
      await writeFile(path, file.bytes, { mode: 0o600, flag: 'wx', signal })
      args.splice(args.indexOf('--model'), 0, '--image', path)
    }
    signal.throwIfAborted()
    const json = args.includes('--input-format')
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(launch.binary, args, {
        cwd,
        env: launch.env,
        stdio: ['pipe', 'pipe', 'ignore'],
        detached: true,
      })
      let output = ''
      let oversize = false
      let received = 0
      let line = ''
      let discard = false
      function readLine() {
        // Claude may echo the whole request (including media) and send
        // progress/error records. Only a final successful result is a reply.
        if (!discard && line) {
          try {
            const record = JSON.parse(line)
            if (record?.type === 'result') {
              output =
                record.subtype === 'success' &&
                !record.is_error &&
                typeof record.result === 'string' &&
                record.result.length <= 64000
                  ? record.result
                  : ''
            }
          } catch {
            // A diagnostic line is never returned to the caller.
          }
        }
        line = ''
        discard = false
      }
      const stop = () => {
        if (child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {
            child.kill('SIGKILL')
          }
        }
      }
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        received += chunk.length
        if (received > (json ? 32 * 1024 ** 2 : 64000)) {
          oversize = true
          stop()
          return
        }
        if (!json) {
          output += chunk
          return
        }
        const parts = chunk.split('\n')
        for (const [index, part] of parts.entries()) {
          if (index) readLine()
          if (line.length + part.length > 512 * 1024) discard = true
          if (!discard) line += part
        }
      })
      child.once('error', () => reject(new Error('Could not launch the configured client.')))
      child.once('close', (code) => {
        signal.removeEventListener('abort', stop)
        if (json) readLine()
        if (code !== 0 || signal.aborted || oversize || !output.trim())
          reject(new Error('Client returned no usable answer.'))
        else resolve(output.trim())
      })
      child.stdin.on('error', stop)
      signal.addEventListener('abort', stop, { once: true })
      if (signal.aborted) stop()
      else child.stdin.end(prompt)
    })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

export class CliAdapter extends BaseTextAdapter<
  string,
  Record<string, unknown>,
  readonly ['text'],
  DefaultMessageMetadataByModality
> {
  readonly name: Client
  readonly launch: Launch
  private readonly execute: Execute
  private readonly files: AttachmentContent[]
  constructor(
    name: Client,
    model: string,
    launch: Launch,
    run: Execute,
    files: AttachmentContent[] = [],
  ) {
    super({}, model)
    this.name = name
    this.launch = launch
    this.execute = run
    this.files = files
    if (files.length && name === 'cod') this.launch.images = files
    if (files.length && name === 'claude') {
      const args = this.launch.args
      args.splice(
        args.indexOf('--output-format') + 1,
        1,
        'stream-json',
        '--input-format',
        'stream-json',
        '--verbose',
      )
    }
  }

  async *chatStream(options: TextOptions): AsyncIterable<AdapterYieldChunk> {
    const runId = options.runId ?? this.generateId()
    const threadId = options.threadId
    const messageId = this.generateId()
    yield { type: EventType.RUN_STARTED, threadId, runId, timestamp: Date.now() }
    const system =
      options.systemPrompts?.map((p) => (typeof p === 'string' ? p : p.content)).join('\n') ?? ''
    const prompt =
      system +
      '\nConversation (JSON):\n' +
      JSON.stringify(options.messages.map(({ role, content }) => ({ role, content })))
    const signal =
      options.request?.signal ?? options.abortController?.signal ?? deadlineSignal(120000)
    const input =
      this.name === 'claude' && this.files.length ? claudeInput(prompt, this.files) : prompt
    const text = await this.execute(this.launch, input, signal)
    yield {
      type: EventType.TEXT_MESSAGE_START,
      messageId,
      role: 'assistant',
      timestamp: Date.now(),
    }
    yield { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: text, timestamp: Date.now() }
    yield { type: EventType.TEXT_MESSAGE_END, messageId, timestamp: Date.now() }
    yield {
      type: EventType.RUN_FINISHED,
      threadId,
      runId,
      finishReason: 'stop',
      timestamp: Date.now(),
    }
  }

  structuredOutput(): Promise<never> {
    return Promise.reject(new Error('The CLI transport supports text replies only.'))
  }
}
