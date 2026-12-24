import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { BaseTextAdapter } from '@tanstack/ai/adapters'
import {
  EventType,
  type AdapterYieldChunk,
  type DefaultMessageMetadataByModality,
  type TextOptions,
} from '@tanstack/ai'

type Client = 'cod' | 'claude'
export type Launch = { binary: string; args: string[]; env: NodeJS.ProcessEnv }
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

// Children get an empty working directory and input over stdin. No shell,
// tool output, terminal status or raw upstream errors are returned to a client.
export const execute: Execute = async (launch, prompt, signal) => {
  signal.throwIfAborted()
  const cwd = await mkdtemp(join(tmpdir(), 'piteser-model-'))
  try {
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(launch.binary, launch.args, {
        cwd,
        env: launch.env,
        stdio: ['pipe', 'pipe', 'ignore'],
        detached: true,
      })
      let output = ''
      let oversize = false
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
        if (output.length + chunk.length > 64000) {
          oversize = true
          stop()
          return
        }
        output += chunk
      })
      child.once('error', () => reject(new Error('Could not launch the configured client.')))
      child.once('close', (code) => {
        signal.removeEventListener('abort', stop)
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
  constructor(name: Client, model: string, launch: Launch, run: Execute) {
    super({}, model)
    this.name = name
    this.launch = launch
    this.execute = run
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
      options.request?.signal ?? options.abortController?.signal ?? AbortSignal.timeout(120000)
    const text = await this.execute(this.launch, prompt, signal)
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
