import { ChannelFiles, type ChannelTransfer } from '../apps/bot/src/channels/files.ts'

// Standalone paired-PWA fixture. No provider SDK, credentials or network I/O.
export function syntheticChannels(mode?: string) {
  const channels = new ChannelFiles(':memory:')
  const upload: ChannelTransfer['upload'] = async (_destination, _file, text) => {
    if (text === 'Uncertain delivery') return 'unknown'
    if (text === 'Failed delivery') return 'failed'
    return 'sent'
  }
  const slack = Buffer.from('Synthetic Slack meeting notes.')
  const telegram = Buffer.from('Synthetic Telegram checklist.')
  channels.bind({
    source: 'telegram',
    account: ['777', '123'],
    read: true,
    send: true,
    async download() {
      return telegram
    },
    upload,
  })
  channels.observe('telegram', ['123', 'main'], '1', [
    {
      ref: 'test-document',
      name: 'telegram-checklist.txt',
      size: telegram.length,
      type: 'text/plain',
    },
  ])
  channels.bind({
    source: 'slack',
    account: ['TTEST', 'ATEST', 'UOWNER'],
    read: mode !== 'limited',
    send: mode !== 'limited',
    async download() {
      return slack
    },
    upload,
  })
  channels.observe('slack', ['DDM', '1731000000.001000'], 'Ev1', [
    {
      ref: 'FTEST',
      name: 'slack-notes.txt',
      type: 'text/plain',
      size: slack.length,
    },
  ])
  return channels
}
