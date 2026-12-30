// Synthetic messages inspired by completed work. No real IDs, accounts,
// transcripts, provider results or production links belong in this corpus.
export type Investigation = {
  key: string
  channel: string
  author: string
  title: string
  opener: string
  reply: string
  lead: 'planner' | 'cashmine-engineer' | 'fillx-engineer'
  outcome: string
}

export const investigations: Investigation[] = [
  {
    key: 'a4',
    channel: 'team-ai',
    author: 'Maya',
    title: 'Trace the missing A4 reply',
    opener:
      'Why didn’t the agent answer the A4 request in #team-ai? Read the full thread, trace which specialist handled it, and show where the reply stopped. Draft the answer we should have sent.',
    reply: 'Did the specialist finish, or did the reply get held after the investigation?',
    lead: 'planner',
    outcome:
      'The private review finished. The channel has no delivery receipt. A draft is ready for review.',
  },
  {
    key: 'payback',
    channel: 'cashmine-release',
    author: 'Kai',
    title: 'Check Coinbase payback readiness',
    opener: 'Is Coinbase payback ready in CashMine if a connected account still shows Pending?',
    reply:
      'Separate referral confirmation from the first eligible payback in the release checklist.',
    lead: 'cashmine-engineer',
    outcome:
      'Connection, referral confirmation and the first eligible payback need separate receipts.',
  },
  {
    key: 'reconcile',
    channel: 'cashmine-reports',
    author: 'Noor',
    title: 'Reconcile the Coinbase payback total',
    opener:
      'Why does CashMine’s Coinbase payback total differ from the affiliate report for last week?',
    reply: 'Which reporting dates overlap? Keep the fee volume and commission columns separate.',
    lead: 'cashmine-engineer',
    outcome:
      'Only compare the overlapping dates. Volume and affiliate commission use different bases.',
  },
  {
    key: 'toobit',
    channel: 'cashmine-connect',
    author: 'Mina',
    title: 'Trace a Toobit OAuth return',
    opener: 'Where does the Toobit OAuth return to CashMine fail after sign-in?',
    reply:
      'Does the return include the original state? Keep the connection unconfirmed if it is missing.',
    lead: 'cashmine-engineer',
    outcome: 'The sample return lacks a matching state. The account remains unconnected.',
  },
  {
    key: 'bybit',
    channel: 'cashmine-connect',
    author: 'Lee',
    title: 'Explain the Bybit permissions warning',
    opener: 'Why does a connected Bybit member still see a permissions warning in CashMine?',
    reply:
      'What should the member see if the account is linked but the required read scope is missing?',
    lead: 'cashmine-engineer',
    outcome:
      'The account is linked. The sample scope check failed. Explain which read access is missing.',
  },
  {
    key: 'workers',
    channel: 'nep2-ops',
    author: 'Ava',
    title: 'Diagnose three quiet NEP2 workers',
    opener: 'Three NEP2 workers have gone quiet. Are they idle or stuck?',
    reply: 'Compare their last heartbeats with the queue depth before suggesting a restart.',
    lead: 'planner',
    outcome:
      'Two sample workers are idle with empty queues. One has a stale heartbeat and queued work.',
  },
  {
    key: 'prices',
    channel: 'nep2-markets',
    author: 'Dan',
    title: 'Find gaps in NEP2 price coverage',
    opener: 'Which assets listed in NEP2 have no fresh market price?',
    reply: 'Separate symbols with no provider mapping from pairs with delayed quotes.',
    lead: 'planner',
    outcome:
      'The sample inventory has one unmapped symbol and two stale quotes. Listing a symbol proves no price freshness.',
  },
  {
    key: 'fees',
    channel: 'fillx-product',
    author: 'Jules',
    title: 'Compare FillX swap fee destinations',
    opener: 'Where do FillX swap fees go on web and mobile?',
    reply: 'Check the normal exchange path and the separate WOOFi broker path for each client.',
    lead: 'fillx-engineer',
    outcome:
      'The sample clients have distinct exchange and broker paths. No destination was changed.',
  },
  {
    key: 'alarm',
    channel: 'fillx-ops',
    author: 'Sam',
    title: 'Identify the source of the FillX 5xx spike',
    opener:
      'The FillX 5xx alarm just fired. Did the load balancer or the backend return the errors?',
    reply:
      'Compare the target and load balancer counts in the same five-minute window. Is it still happening?',
    lead: 'fillx-engineer',
    outcome:
      'The sample errors came from targets. The next window is clear. Keep the request trace with the incident.',
  },
]
