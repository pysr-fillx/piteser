import { homedir } from 'node:os'
import { join } from 'node:path'
import { createModels, settings } from '@piteser/models'
import { projectNames } from '@piteser/core'
import { releaseProject } from '@piteser/core/releases'
import { accounts, connectX, matchesAccount, openXStore, WrongAccountError } from '@piteser/x'
import { source, writer } from './host.ts'

const env = process.env
const directory = env.PITESER_DATA_DIR?.trim() || join(homedir(), '.local/share/piteser/agent')
const [action, target, clientId, handle] = process.argv.slice(2)

async function main() {
  if (action === 'status') {
    const store = openXStore(directory)
    try {
      console.log(
        'Automatic posts in this configuration are ' +
          (env.PITESER_X_ANNOUNCEMENTS === '1' ? 'enabled.' : 'disabled.'),
      )
      if (!store) return console.log('No connected accounts.')
      const { connections, receipts } = store.status()
      console.table(connections)
      console.table(receipts)
    } finally {
      store?.close()
    }
    return
  }

  const key = releaseProject.parse(target)
  const product = projectNames[key]
  const username = accounts[key]
  if (action === 'preview') {
    const signal = AbortSignal.timeout(240000)
    const release = await source(env, signal)(key, 0, () => false)
    if (!release) return console.log('No verified production release. Nothing sent.')
    console.log(product, '@' + username, release.tag, release.sha)
    const write = writer(createModels(settings(env)), env, signal)
    console.log((await write(key, release.body)) ?? 'No suitable public announcement.')
    console.log('Preview only. Nothing sent to X.')
    return
  }

  if (action === 'connect' && handle && !matchesAccount(key, handle.replace(/^@/, '')))
    throw new WrongAccountError(product + ' can only post from @' + username + '.')
  const store = openXStore(directory, action === 'connect')
  try {
    if (action === 'disconnect') {
      store?.disconnect(key)
      console.log(product + ' automatic posts disconnected. Delivery receipts retained.')
      return
    }
    if (action !== 'connect' || !store || !clientId) throw new Error()
    await connectX(store, key, clientId, (url) => {
      console.log(
        'Authorize automatic public posts about future ' +
          product +
          ' releases from @' +
          username +
          '.',
      )
      console.log('Open this link in a browser on this computer within five minutes.')
      console.log(url)
    })
    console.log(
      'Connected @' + username + ' for ' + product + '. No historical releases will be posted.',
    )
  } finally {
    store?.close()
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof WrongAccountError
      ? error.message
      : 'X setup or preview failed. Check project, account, access and configuration in the X announcements guide.',
  )
  process.exitCode = 1
})
