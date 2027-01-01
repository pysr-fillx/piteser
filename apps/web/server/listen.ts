import { openScribe, type ScribeService } from '@piteser/telegram/personal'
import type { SlackPersonal } from '@piteser/slack/personal'
import type { SlackDm } from '@piteser/slack/direct'
import { SlackArchive, type SlackWorkspace } from '@piteser/slack/archive'
import { serve } from '@hono/node-server'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { decisionWorker } from './decisions.ts'
import { configuredIntake, sampleIntake } from './intake-worker.ts'
import { runWorker } from './runs.ts'
import { messagesApp } from './app.ts'
import { startTimers } from './local.ts'
import { Pairing, pairingSettings } from './pairing.ts'
import { slackTranslator, type SlackTranslator } from './slack-translation.ts'

// Construction validates the private host settings during --doctor. Workers
// only start once the paired listener has successfully bound its port.
export function workServices(directory: string, env = process.env, transport = globalThis.fetch) {
  const reviews = decisionWorker(directory, env, transport, () => runs.refresh())
  const intake = configuredIntake(directory, env, transport)
  const runs = runWorker(directory, env, reviews.models)
  return {
    ...reviews,
    ...(intake && { intake }),
    runs,
    start: () => {
      intake?.start()
      runs.refresh()
      void reviews.refresh()
    },
    stop: () => {
      intake?.stop()
      reviews.stop()
      runs.stop()
    },
  }
}

export function listen(
  directory: string,
  sample: Record<string, string> | null = null,
  pairing?: Pairing,
  personal?: ScribeService,
  services?: ReturnType<typeof workServices>,
  slackPersonal?: SlackWorkspace,
  translations?: SlackTranslator,
) {
  const reviews = pairing && !sample ? (services ?? workServices(directory)) : undefined
  const port = Number(
    process.env.PITESER_WEB_PORT || process.env.PITESER_DASHBOARD_PORT || (sample ? 4174 : 4173),
  )
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Choose a valid PITESER_WEB_PORT.')
  const timers = startTimers(directory)
  const demoIntake = sample ? sampleIntake(directory) : undefined
  const app = messagesApp(
    directory,
    sample,
    timers.refresh,
    pairing,
    personal,
    reviews,
    slackPersonal,
    translations,
  )
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, () => {
    console.log('Piteser ' + (sample ? 'sample ' : '') + 'messages at http://127.0.0.1:' + port)
  })
  if (reviews) {
    server.once('listening', reviews.start)
    server.once('close', reviews.stop)
    server.once('error', reviews.stop)
  }
  if (demoIntake) {
    server.once('listening', demoIntake.start)
    server.once('close', demoIntake.stop)
    server.once('error', demoIntake.stop)
  }
  server.once('close', timers.stop)
  server.once('error', timers.stop)
  return server
}

// The supervisor may switch releases only after the paired server can bind and
// the listener is connected. The ordinary local server stays a separate command.
export function pairedWeb(directory: string, slackPersonal?: SlackPersonal, dm?: SlackDm) {
  const settings = pairingSettings(directory, process.env)
  if (!existsSync(new URL('../dist/index.html', import.meta.url)))
    throw new Error('Missing web build.')
  const reviews = workServices(directory)
  const translations = slackTranslator(process.env)
  return async () => {
    const pairing = new Pairing(settings)
    const personal = await openScribe(process.env, directory)
    let archive: SlackArchive | undefined
    async function close() {
      try {
        archive?.close()
        if (typeof personal === 'object') await personal.close()
      } finally {
        pairing.close()
      }
    }
    try {
      if (slackPersonal) archive = new SlackArchive(directory, slackPersonal)
      const workspace =
        slackPersonal && archive ? { ...slackPersonal, archive, ...(dm && { dm }) } : undefined
      const server = listen(directory, null, pairing, personal, reviews, workspace, translations)
      await once(server, 'listening')
      archive?.startWorker()
      return async () => {
        await Promise.all([new Promise<void>((resolve) => server.close(() => resolve())), close()])
      }
    } catch (error) {
      await close()
      throw error
    }
  }
}
