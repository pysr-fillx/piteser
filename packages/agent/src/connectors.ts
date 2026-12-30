import { deadlineSignal } from '@piteser/core/deadlines'
import { z } from 'zod'
import type { Service, Connection, ResultItem, SlackVerifier } from '@piteser/core'
import type { SlackTargetSelector } from './slack-targets.ts'
import { AgentError } from './store.ts'
import type { ResearchSource } from './research.ts'
import type { SpecialistContext } from './specialist-context.ts'

export type Lookup = (service: Service, query: string, signal: AbortSignal) => Promise<ResultItem[]>
export type Connectors = {
  connections: Connection[]
  lookup: Lookup
  research?: ResearchSource
  specialists?: SpecialistContext
  slackVerification?: { select: SlackTargetSelector; verify: SlackVerifier<AbortSignal> }
}

const githubResponse = z.object({
  items: z.array(
    z.object({
      title: z.string(),
      html_url: z.url({ protocol: /^https$/, hostname: /^github\.com$/ }),
      state: z.string(),
    }),
  ),
})
const richTitle = z.array(z.object({ plain_text: z.string() }))
const notionResponse = z.object({
  results: z.array(
    z.object({
      object: z.string(),
      url: z.url({ protocol: /^https$/, hostname: /^(?:[a-z0-9-]+\.)*notion\.(?:so|site)$/ }),
      title: richTitle.optional(),
      properties: z.record(z.string(), z.object({ title: richTitle.optional() })).optional(),
    }),
  ),
})
const gmailList = z.object({
  messages: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]+$/) })).default([]),
})
const gmailMessage = z.object({
  payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })) }),
})

const notionVersion = '2026-12-01'

// Keep both reads on the same credential and refresh path. Only the fixed
// HTTP requests below can consume the selected credential.
function accounts(env: NodeJS.ProcessEnv, transport: typeof fetch) {
  const github = env.PITESER_GITHUB_TOKEN?.trim()
  const notion = env.PITESER_NOTION_TOKEN?.trim()
  const gmail = env.PITESER_GMAIL_ACCESS_TOKEN?.trim()
  const refresh = env.PITESER_GMAIL_REFRESH_TOKEN?.trim()
  const clientId = env.PITESER_GOOGLE_CLIENT_ID?.trim()
  const secret = env.PITESER_GOOGLE_CLIENT_SECRET?.trim()
  async function gmailToken(signal: AbortSignal) {
    let credential = gmail
    if (!credential && refresh && clientId && secret) {
      const token = await transport('https://oauth2.googleapis.com/token', {
        method: 'POST',
        redirect: 'error',
        signal,
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: secret,
          refresh_token: refresh,
          grant_type: 'refresh_token',
        }),
      })
      if (!token.ok) throw new AgentError('Gmail authorization failed.')
      credential = z
        .object({ access_token: z.string().min(1) })
        .parse(await token.json()).access_token
    }
    if (!credential) throw new AgentError('Gmail is not connected.')
    return credential
  }
  return { github, notion, gmailToken, hasGmail: Boolean(gmail || (refresh && clientId && secret)) }
}

// Package-internal. No browser input controls these endpoints. In particular,
// a Gmail check never lists or reads messages, even when a refresh is needed.
export function accountRequests(env: NodeJS.ProcessEnv, transport: typeof fetch) {
  const { github, notion, gmailToken, hasGmail } = accounts(env, transport)
  const get = (url: string, signal: AbortSignal, token?: string, version?: string) =>
    transport(url, {
      signal,
      redirect: 'error',
      headers: {
        accept: 'application/json',
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(version ? { 'Notion-Version': version } : {}),
      },
    })
  return {
    publicGitHub: !github,
    github: (signal: AbortSignal) =>
      get('https://api.github.com/' + (github ? 'user' : 'rate_limit'), signal, github),
    notion: notion
      ? (signal: AbortSignal) =>
          get('https://api.notion.com/v1/users/me', signal, notion, notionVersion)
      : undefined,
    gmail: hasGmail
      ? async (signal: AbortSignal) =>
          get(
            'https://gmail.googleapis.com/gmail/v1/users/me/profile',
            signal,
            await gmailToken(signal),
          )
      : undefined,
  }
}

// Scope the transports to a small set of read operations. Query text is data,
// never a hostname, method, credential, or arbitrary provider request.
export function connectors(env: NodeJS.ProcessEnv, transport: typeof fetch = fetch): Connectors {
  const { github, notion, hasGmail, gmailToken } = accounts(env, transport)
  const connections: Connection[] = [
    {
      id: 'github',
      available: true,
      description: github ? 'Issues and pull requests' : 'Public issues and pull requests',
    },
    { id: 'notion', available: Boolean(notion), description: 'Shared pages by title' },
    {
      id: 'gmail',
      available: hasGmail,
      description: 'Message subjects and senders',
    },
  ]

  async function lookup(
    service: Service,
    query: string,
    signal: AbortSignal,
  ): Promise<ResultItem[]> {
    const timeout = AbortSignal.any([signal, deadlineSignal(20000)])
    async function read(url: string, token?: string, body?: object) {
      const response = await transport(url, {
        headers: {
          accept: 'application/json',
          ...(token ? { authorization: 'Bearer ' + token } : {}),
          ...(body ? { 'content-type': 'application/json', 'Notion-Version': notionVersion } : {}),
        },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        signal: timeout,
        redirect: 'error',
      })
      if (!response.ok) throw new AgentError('Lookup failed. Check access and try again.')
      return response.json()
    }
    if (service === 'github') {
      const params = new URLSearchParams({ q: query, per_page: '5' })
      const response = githubResponse.parse(
        await read('https://api.github.com/search/issues?' + params, github),
      )
      return response.items
        .slice(0, 5)
        .map((item) => ({ title: item.title, url: item.html_url, detail: item.state }))
    }
    if (service === 'notion') {
      if (!notion) throw new AgentError('Notion is not connected.')
      const response = notionResponse.parse(
        await read('https://api.notion.com/v1/search', notion, { query, page_size: 5 }),
      )
      return response.results.slice(0, 5).map((item) => {
        const title = item.title ?? Object.values(item.properties ?? {}).find((p) => p.title)?.title
        return {
          title: title?.map((part) => part.plain_text).join('') || 'Untitled',
          url: item.url,
          detail: item.object,
        }
      })
    }

    const credential = await gmailToken(timeout)
    const base = 'https://gmail.googleapis.com/gmail/v1/users/me/messages'
    const response = gmailList.parse(
      await read(base + '?' + new URLSearchParams({ q: query, maxResults: '5' }), credential),
    )
    return Promise.all(
      response.messages.slice(0, 5).map(async ({ id }) => {
        const { payload } = gmailMessage.parse(
          await read(
            base + '/' + id + '?format=metadata&metadataHeaders=Subject&metadataHeaders=From',
            credential,
          ),
        )
        const header = (name: string) =>
          payload.headers.find((h) => h.name.toLowerCase() === name)?.value
        return {
          title: header('subject') || '(No subject)',
          detail: header('from') || '',
          url: 'https://mail.google.com/mail/u/0/#all/' + id,
        }
      }),
    )
  }
  return { connections, lookup }
}
