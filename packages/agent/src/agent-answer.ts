import { slackReplyLimit, type SlackRequest, type SlackMention } from '@piteser/core'
import { safeSpecialistPath, type SearchResult } from './project-search.ts'
import { asksForSilence } from './slack-draft.ts'
import { privateFollowup } from './slack-decision.ts'
import { checkText } from './patch-workspaces.ts'

// Public research is narrower than a private Board investigation. Neither a
// Slack display name nor an old conversation becomes evidence for an answer.
const restricted = [
  /\b(?:pay[ -]?outs?|refunds?|payroll|salary|payslips?|bank accounts?|private (?:keys?|data|messages?)|personally identifiable|passwords?|passcodes?|secrets?|credentials?|session cookies?|access tokens?|bearer tokens?|otp|seed phrases?|production access|customer data|customer list|email addresses?)\b/iu,
  /\b(?:commit to|promise|approve|authorize|sign off|agree to|confirm (?:that )?(?:we|I|you|a date|a deadline|payment|access|the (?:deal|date|budget|payment|release)))\b/iu,
  /\b(?:can you|could you|please|will you|would you|kindly) (?:also |now )?(?:deploy|merge|implement|fix|change|push|build|ship|add|delete|transfer|pay|send|grant|revoke|schedule|publish|apply)\b/iu,
  /จ่ายเงิน|ถอนเงิน|อนุมัติ|รหัสผ่าน|โอนเงิน|ข้อมูลส่วนบุคคล/u,
]
function needsOwner(text: string) {
  const normalized = text.normalize('NFKC').replace(/\s+/gu, ' ')
  return restricted.some((pattern) => pattern.test(normalized))
}

export function agentQuestion(request: SlackRequest | SlackMention) {
  return (
    request.sender === 'bot' &&
    request.senderId.startsWith('B') &&
    !privateFollowup(request) &&
    !asksForSilence(request.text) &&
    !needsOwner(request.text)
  )
}

type Reference = { id: string; repo: string; sha: string; at: string; fact: unknown }
export type AnswerEvidence = { references: Reference[]; coverage: unknown[] }

// Project readers also supply operational observations, AWS counts, unrelated
// paths and reviewed history. Build a fresh, limited view for every participant.
export function answerEvidence(git?: SearchResult): AnswerEvidence {
  const references: Reference[] = []
  const coverage: unknown[] = []
  function add(repo: string, sha: string, at: string, fact: unknown) {
    const match = /^([^:]+):([1-9]\d{0,6})$/.exec(at)
    if (
      !match ||
      !safeSpecialistPath(match[1]!) ||
      !safeSpecialistPath(repo) ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) ||
      references.length >= 100 ||
      /(?:^|[./_-])(?:admin|internal|private|ops|infra|deploy|authz|github|workflows)(?:[./_-]|$)/i.test(
        at,
      )
    )
      return
    references.push({ id: 'S' + (references.length + 1), repo, sha: sha.slice(0, 8), at, fact })
  }
  for (const inventory of git?.api ?? []) {
    if (inventory.reviewed) continue
    const { repo, sha, gaps, omitted, registered } = inventory
    coverage.push({ repo, sha: sha.slice(0, 8), registered, gaps, omitted })
    for (const { at, query, ...route } of inventory.routes) {
      add(repo, sha, at, route)
      if (query)
        add(repo, sha, query.at, { route: route.route, integerQueryParameters: query.integers })
    }
    if (inventory.authentication?.guard)
      add(
        repo,
        sha,
        inventory.authentication.guard,
        'The authenticate hook extracts the bearer header.',
      )
    if (inventory.authentication?.webClient)
      add(repo, sha, inventory.authentication.webClient, 'The web client sets a bearer header.')
  }
  for (const job of git?.traces ?? []) {
    if (!job.reviewed)
      add(job.repo, job.sha, job.manifest.path + ':' + job.manifest.line, {
        runtime: job.runtime,
        cron: job.cron,
        delivery: job.delivery?.method,
      })
  }
  for (const hit of git?.hits ?? []) {
    if (!hit.reviewed && hit.line)
      add(hit.repo, hit.sha, hit.path + ':' + hit.line, { keywordMatchOnly: hit.terms })
  }
  return { references, coverage }
}

const unsafeReply = [
  /\b[UWBTCGA][A-Z0-9]{8,}\b/u,
  /[<>`@\\\p{Cf}]|\$\{|(?:https?|ftp):|www\.|(?:\d{1,3}\.){3}\d{1,3}/iu,
  /\b[a-z\d-]+\.(?:com|org|io|net|dev|app|co|ai|internal|local|cloud)\b/iu,
  /\.(?:[cm]?[jt]sx?|py|sh|env|sql|ya?ml|json|md|git)\b|\/(?:home|Users|System|private|tmp|etc|var|Volumes|opt|usr)\/|\.\.\//iu,
  /\b(?:xox[a-z]-|gh[a-z]_|github_pat_|sk-)|\b(?:api[_ -]?key|token|secret)\s*[:=]|\d{12,}|[a-f\d]{32}/iu,
  /\b(?:I|we)(?:['’]ll| (?:will|shall|promise|commit|agree|approve|deployed|sent|merged))\b/iu,
]

// Resolve only host-issued citations before the separate model check.
export function publicAnswer(reply: string, evidence: AnswerEvidence) {
  const plain = reply.normalize('NFKC')
  if (needsOwner(plain) || unsafeReply.some((pattern) => pattern.test(plain))) return
  const used = new Set<Reference>()
  let invalid = false
  const text = reply.replace(/\[S(\d+)\]/gu, (token, n) => {
    const source = evidence.references[Number(n) - 1]
    if (!source || token !== '[' + source.id + ']') {
      invalid = true
      return ''
    }
    used.add(source)
    return '(' + source.at + ')'
  })
  if (invalid || text.includes('[') || text.includes(']')) return
  if (!used.size && (!/^NEED\b[^\n]{4,350}$/iu.test(text) || /\bDONE\b/iu.test(text))) return
  const snapshots = [...new Set([...used].map((s) => s.repo + '@' + s.sha))]
  const answer = (snapshots.length ? 'Source: ' + snapshots.join(', ') + '\n' : '') + text
  if (answer.length > slackReplyLimit) return
  try {
    checkText(answer)
  } catch {
    return
  }
  return answer
}
