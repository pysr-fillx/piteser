// Only command text is needed here. Adapters own credentials and delivery.
export function onMessage({ text }: { readonly text: string }): string | null {
  switch (text.toLowerCase()) {
    case 'ping':
      return 'Pong! Slack is connected.'
    case 'help':
      return 'Send ping to test the Slack connection.'
    default:
      return null
  }
}

export * from './contracts.ts'
export { SetupError } from './errors.ts'
