# Piteser · Architecture for an automated work system

**Design proposal** · [Interactive system map](factory-map.html) · [Work and Automations prototype](architecture.html) · [Execution mode examples](action-designs.html)

For the implemented dashboards, routing rules and delivery guarantees, see the [operations guide](operations.md). New input-free research schedules support automatic private runs. Broader autonomous execution remains a design target. The running service still applies sender grants, private handoff rules and review for required inputs and live checks.

## Implemented boundaries

A Slack thread can produce several work items. The [coordinator](../packages/agent/src/slack-context.ts) records where a request belongs and which earlier messages were eligible. The [classifier](../packages/agent/src/slack-routing.ts) can propose the next step. The delivery adapter checks the destination and the applicable authorization. A [per-turn record](../packages/agent/src/turn-ownership.ts) keeps each direct message with its own handoff and reply attempts.

The [scheduler](../packages/agent/src/schedules.ts) owns the clock, event cursor and retries. It asks the [workspace scope](../packages/agent/src/workspace-scope.ts) which sources are eligible. The same scope applies to the paired workspace, task commands and operations views. The [Work projection](../packages/agent/src/operations/work.ts) gives the six views a shared identity for the result. Each view reads its own detail and links back to the domain that owns a decision.

The [console](../apps/console/src/main.tsx) is a single-page application. It loads each domain workspace on demand. The [dashboard shell](../packages/dashboard/src/shell.tsx) keeps navigation, the revision stream and status mounted between views. The web server and browser use the same [route allowlist](../packages/core/src/operations/index.ts) for direct links and browser history. The chat PWA owns pairing and review actions and has its own offline cache.

For [production announcements](x-announcements.md), the [host](../apps/bot/src/announcements/host.ts) binds a read-only [release verifier](../packages/agent/src/releases/github.ts), isolated [writing and review](../packages/agent/src/announcements/writing.ts) and an [X adapter](../packages/x/src/index.ts). The [worker](../packages/agent/src/announcements.ts) coordinates checks and retries. Only the adapter handles credentials and claims a send. Work, Automations and Activity read a shared, limited receipt from the journal.

The [running system diagram](operations.md#how-the-running-service-fits-together) covers the implemented sources. GitHub issues and Telegram groups below describe extension points. The current bot receives private Telegram messages.

## Start with what the owner expects

> “Find out why the weekly report was late. Also, alert us if it happens again.”

The owner needs an explanation and a way to catch future delays. An engineer can finish the explanation while the alert still lacks a threshold or recipient. Those outcomes need separate owners, evidence and decisions even if one message requested both.

**One work item represents one independently verifiable outcome.** A message is evidence that someone asked. A workflow is one possible way to deliver. An agent is a replaceable worker. These distinctions determine the architecture.

**Autonomous is the default.** Delegate the outcome once. The coordinator finds the work, chooses a worker or direct action, follows up on gaps and verifies delivery without asking for routine confirmations. The owner can inspect the exact actions and stop future steps. **Review** is an explicit exception for selected operations or runs.

| Question                               | Design consequence                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| What would count as finished?          | Write the success condition and acceptable evidence before assigning work. Resolve gaps from authorized context first.   |
| Is this already being handled?         | Search authorized outcomes before opening a new item or starting a run. A thread narrows the search.                     |
| What is the smallest useful next step? | Prefer a verified result, a running assignment or a known operation. Spend model calls and specialist time only on gaps. |
| Who can commit the owner to an action? | Use the standing scope for this task. A requester, model or specialist cannot expand it.                                 |
| How will we know it worked?            | Record observations, attempts and verified results separately. A successful tool call may leave the outcome open.        |

### Decide whether work exists

Every admitted event gets a durable disposition. Only an outstanding obligation needs a `WorkItem`.

| Incoming signal                                 | What the coordinator does                                         | What persists                                                                                      |
| ----------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| A duplicate delivery or an echo of our own post | Return the prior receipt or reconcile the matching attempt        | No new work or execution                                                                           |
| “Thanks” or unrelated chatter                   | Ignore                                                            | Minimal deduplication receipt                                                                      |
| “It also failed on Monday”                      | Attach to the specific investigation as an unverified observation | Evidence with author and source                                                                    |
| “Did the saved brief finish?”                   | Use the existing receipt when it answers the question             | A read in Work needs no item. A message back uses the original item and its own delivery decision. |
| “Any update?” with two plausible matches        | Hold and ask the owner privately                                  | A pending routing decision in Work. No guessed link or assignment.                                 |
| A new request that only needs a reply           | Send directly when authorized and supported by evidence           | One short-lived item if an outbound obligation has no parent. No team or workflow required.        |
| A multi-part request                            | Decide separately for each independent outcome                    | One event can update one item and create another in the same commit.                               |

## Two views, one record of work

**Work** groups by outcome. Show the native source, match reason, next step, worker, evidence and a timeline of intended actions, actual deliveries and receipts. **Needs you** contains only unresolved decisions and opted-in reviews. Background waits and delivery checks stay in progress. The owner can correct a link, split, reassign or stop work. Stopping cancels unclaimed steps and reconciles anything already in flight. Tool details live in expandable run history.

**Automations** groups the same items by rule version. Define triggers, outcomes, scope and optional review exceptions here. Simulate, publish or pause a rule and open the original work ID from a run. A new version applies to future runs. One-off work uses owner defaults and appears in Work. Both views read the same state.

## Separate the decisions

**Before any messages arrive**, the owner can publish an automation that defines the outcome, the evidence that would prove it and the maximum authority a worker can request. Validate that contract against registered capabilities. At runtime, narrow the available context and possible actions to the intersection of that contract, live grants and source permissions. A one-off request starts with the owner's baseline limits.

```mermaid
flowchart TD
  Author["Define outcome, scope and budget"] --> Test["Validate and simulate"]
  Test -->|publish| Rules["Automation versions"]
  Sources["Slack · GitHub · Telegram · timer"] --> Intake["Source adapters · verify and normalize"]
  Intake --> Inputs["Record delivery · suppress duplicates"]
  Rules --> Filter["Limit context and eligible capabilities"]
  Inputs --> Filter
  Filter --> Route["Coordinator · separate goals and find candidates"]
  Route -->|ignore or hold| Decision["Routing receipt or private question"]
  Route -->|create, continue or link| Work["Work item · outcome and success condition"]
  Work --> Choose["Coordinator · choose the next step"]
  Choose -->|enough evidence| Verify["Check the success condition"]
  Choose -->|specific missing fact| Assign["Scoped assignment"]
  Choose -->|visible change| Draft["Exact action proposal"]
  Assign --> Gate["Policy · check scope and current authority"]
  Draft --> Gate
  Gate -->|eligible by default| Run["Claim once · run the registered capability"]
  Gate -->|explicit review rule| Review["Owner checks this revision"]
  Review -->|confirmed · recheck scope| Gate
  Gate -->|missing prerequisite| Wait["Wait for evidence or reconcile delivery"]
  Wait -->|new fact| Choose
  Gate -->|outside scope| Block["Record reason · skip operation"]
  Run --> Result["Evidence or delivery receipt"]
  Result --> Verify
  Verify -->|gap remains within budget| Choose
  Verify -->|satisfied| Done["Complete with evidence"]
```

The arrows show decisions and data flow. Start with one transactional owner of work state and separately invoked workers. That keeps competing decisions consistent and lets slow or privileged operations run outside the transaction. The interfaces do not depend on a queue vendor, database, model provider or UI framework.

### Code boundaries

Organize code by what can change independently. The following are logical modules. Only the host knows which providers, persistence engine and registered capabilities are installed.

```text
domain/         Outcomes, evidence requirements, transitions and invariants
application/    Intake, routing, next steps, execution and completion use cases
ports/          Contracts for state, interpretation, time, policy and execution
adapters/       Sources, models, persistence, evidence checks and delivery handlers
presentation/   Work and Automations queries, source cards and owner commands
host/           Bind contracts to trusted implementations and run workers
```

Dependencies point inward. The domain imports no other module. Ports reference domain values. Application code calls those ports. Adapters implement them. Presentation depends on the public query and command contracts. Adapters never call one another to bypass a decision. Enforce these import rules in CI.

| Boundary                 | Owns                                                                                                                                                   | Must never do                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Source adapter           | Authenticate the installation and sender, normalize native identity, identify revisions and self-echoes, supply a permitted excerpt and display fields | Pick the project from a display name, create work, assign people or authorize a reply               |
| Intake                   | Deduplicate, record origin and enqueue classification atomically                                                                                       | Treat a conversation as a unique work ID                                                            |
| Coordinator              | Interpret requests, rank eligible candidates, propose a disposition per goal and select the next useful capability                                     | Write state, read arbitrary rooms, grant permissions or call external tools                         |
| Work domain              | Validate decisions, enforce versions, own outcomes, links, dependencies, assignment state and completion                                               | Import provider SDKs or depend on model prompts                                                     |
| Automation catalog       | Validate, simulate and publish immutable rule versions and trigger bindings                                                                            | Store credentials, inherit approvals or directly send anything                                      |
| Policy                   | Decide eligibility from scope and current facts, then apply the owner’s review preferences                                                             | Treat execution mode or model confidence as permission                                              |
| Execution                | Claim an authorized revision, invoke the registered worker, record attempts and clean up resources                                                     | Choose a wider target, substitute an ineligible specialist or declare the business outcome complete |
| Evidence and completion  | Check provenance, freshness and the success condition. Identify remaining gaps.                                                                        | Treat an agent’s assertion or a tool exit code as proof of delivery                                 |
| Queries and presentation | Project permitted source cards, decisions and run history for both views                                                                               | Expose raw credentials, private cross-channel context or a second write path                        |

The coordinator is **one accountable role** with two replaceable decisions, `route` and `chooseNext`. A deterministic rule can handle an exact schedule tick or reply reference. A model can interpret compound language and propose a plan. Both return the same bounded data. The application validates it against the current state and commits it. Retry transient failures within budget. Record an unresolved gap if there is no eligible way forward.

## Identity and the work model

Keep three questions separate. **Have we seen this event? Which work does it concern? Where would a response go?** Use stable provider IDs scoped by owner, connection and account. Human-readable names belong to presentation.

| Source         | Context for finding candidates                                                     | Separate event and action semantics                                                                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Slack          | Workspace, channel, root message, exact reply and authorized links                 | Deduplicate deliveries and native message revisions. Reply under the root. Broadcasting and creating a channel post are distinct operations.                                                                |
| GitHub         | Installation, repository ID, issue ID and comment reference                        | Distinguish issues from pull requests. Comments, edits and reopening are observations. Commenting, labeling and closing need separate proposals. Closing an issue alone need not complete an investigation. |
| Telegram group | Bot, allowed chat, optional forum topic and known reply chain                      | A topic can contain many requests. A group reply targets the exact message and topic. If the target vanishes, stop. A private bot grant cannot authorize a group reply.                                     |
| Owner DM       | Bot, verified owner, private chat and referenced message or work ID                | A new topic in a long-running chat can create new work. An owner command requires an authenticated command path. Quoted text is data. Personal Telegram rooms are outside intake.                           |
| Timer          | Schedule identity and intended occurrence in UTC, with configured zone for display | Replaying a tick returns the original decision. The next period normally creates a new outcome. A timer implies no recipient or permission to publish.                                                      |

```mermaid
erDiagram
  Observation ||--o{ IntentDecision : produces
  IntentDecision ||--o{ SourceLink : justifies
  WorkItem ||--o{ SourceLink : has
  WorkItem ||--o{ Assignment : delegates
  WorkItem ||--o{ Evidence : cites
  WorkItem ||--o{ ProposedAction : proposes
  ProposedAction ||--|{ ActionRevision : versions
  ActionRevision ||--o{ Attempt : records
  AutomationVersion o|--o{ WorkItem : originates
```

- **Observation** stores native identity, revision, actor, origin, visibility and a content reference. Retain original content only where permitted. The presentation adapter renders a scoped snapshot. The model receives the smallest allowed excerpt. Retain a minimal receipt if content is deleted.
- **IntentDecision** records the interpreted goal, candidate IDs and versions, evidence for and against the match, disposition, reason, decision method and superseded decision if corrected. Store an explanation suitable for review, never private model reasoning.
- **SourceLink** is a many-to-many association with a role such as request, context or evidence. Two Slack threads can link to one item. A single Slack reply can have two goal decisions. An explicit cross-source link never copies audience permissions or publishes text.
- **WorkItem** has a stable ID, scope, subject, relevant period, desired outcome, success criteria, state, version and optional automation origin. Typed relations distinguish related work from prerequisites. Only prerequisites block progress. Reject prerequisite cycles.
- **Assignment** names an evidence gap, responsible worker, bounded input, expected output, due time, budget and cancellation state. **Evidence** carries a source reference, time, scope, revision, visibility and verification status. Evidence from one period cannot silently satisfy another.
- **ProposedAction** identifies a desired effect. Each immutable revision contains the exact operation, acting identity, destination, audience, payload, supporting evidence versions and policy context. An **Attempt** records the dispatch claim and observed outcome. Grants, decisions and receipts are separate records.
- **AutomationVersion** defines which future events qualify, the intended outcome, eligible capabilities, limits, success checks, execution mode and optional review exceptions. Jobs pin a version. A grant is separately revocable even when a job is pinned.

## How the coordinator earns trust

1. **Screen first.** Verify the source, deduplicate delivery and native revision, drop self-echoes and limit the data available to this purpose. Never let input text select credentials or change permissions.
2. **Separate goals.** Ask what would satisfy each request. “Explain the delay and alert us next time” yields two goals. “Check the scheduler and logs to explain the delay” is one goal with two possible steps.
3. **Retrieve candidates.** Use exact authorized references, reply chains, known links and bound automation occurrences first. Search within the permitted project and time window for the same subject and desired outcome. Similar words, a shared author or recency can rank candidates but cannot authorize a merge.
4. **Apply the completion test.** If completing one existing item would satisfy this request, continue it. If its verified result already answers the question, reuse it. An independent deliverable or a different reporting period creates related work. If references conflict or several plausible items remain, show the owner the competing goals and ask one discriminating question. Never reveal private candidate names in a shared room.
5. **Choose the smallest sufficient step.** Use fresh evidence first. Update a matching active assignment instead of duplicating it. Prefer a deterministic check for a known question. Delegate a bounded gap when judgment is necessary. Propose an externally visible action only when it advances the outcome. Stop when the success criteria are satisfied, the budget expires or further progress needs the owner.
6. **Verify and revise.** A result re-enters the same decision loop with its assignment ID and expected item version. Do not create a fresh intake request from an agent result. Record stale results as historical evidence. Re-evaluate affected decisions when evidence changes.

Filter workers by project, data scope, capability, availability and required level of independence. Rank the survivors by relevant experience, existing work, latency and remaining cost. Assign one accountable worker per gap. Parallelize independent gaps. A second reviewer is useful when a distinct verification step is required. An empty eligible set produces a visible block.

**Example handoff** · CashMine Engineer receives the report ID, reporting week and permitted scheduler evidence. Return the configured schedule, observed run time, supporting references and gaps. Stop after one bounded check. The planner resolves the alert threshold and recipient from team defaults. Separate handlers post the verified finding and activate the requested rule automatically when each is ready.

Corrections are explicit commands. A split or merge preserves original IDs, history and provenance. Invalidate affected pending plans and approvals, cancel unclaimed jobs and reconcile in-flight attempts before reissuing work. A correction never silently widens a future rule.

## Decide once, execute by default

Keep **authority** and **interruption** independent. Authority defines what this installation can do for this requester, outcome and audience. The execution mode determines when an eligible effect needs human confirmation. A model can choose a useful step without choosing its own permissions.

1. **At publication**, validate the trigger, outcome, completion check, capabilities, data audience, time, cost and retry limits. Simulate representative, conflicting, replayed and out-of-scope events without live effects. Show the owner what will happen, where results will go and which cases will interrupt them.
2. **At intake**, select the most specific compatible rule per goal. Use the owner’s baseline for one-off work. Pin the mode and exceptions for this run. Resolve competing interpretations from permitted context before asking a private question. Other independent goals can proceed.
3. **At dispatch**, check the intended operation, current grant, account, audience, evidence, source revisions, budget and cancellation state. Only eligible operations reach the mode check. On any change to the target or content, evaluate a fresh revision. In Autonomous this can proceed immediately. In Review a prior confirmation covers only its exact revision.

| Decision | Behavior                                                                                                                                              |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Execute  | Default for eligible actions. Record the scope, exact request and result. Internal reads, delegation and private checks proceed in both modes.        |
| Wait     | A prerequisite is pending. Resume on evidence or deadline. For an uncertain delivery, reconcile in the background before considering another attempt. |
| Block    | The requested operation lacks scope, a handler or access. Record the gap and continue independent steps. Confirmation cannot supply missing access.   |
| Review   | Only for an eligible external effect covered by an explicit review preference. Show identity, target, payload and reason. Recheck before dispatch.    |

**Example** · The owner asks for the finding in a Slack thread and a Telegram DM, plus a new post in #ops only if the report is still missing at 10:00. Send both requested replies as soon as the finding is verified. Linked GitHub and Telegram group conversations provide context only. At 10:00 check the report again. If still missing, post once. An optional exception for new #ops posts would hold only that post. A delivery timeout starts reconciliation. Ask privately only if the remaining uncertainty requires an owner decision.

**Agent implementation details stay internal.** An authorized job-status check can acquire a matching AWS SSM session, run a configured check, sanitize the result and release resources. The UI shows the finding and any unresolved gap. Technical details belong in restricted run history. Missing authority blocks the check. There is no generic shell capability or standalone session approval.

## Extension contracts

Keep a small domain vocabulary. Use versioned, namespaced operations for integrations. The following TypeScript sketches show dependency direction. Each interface belongs to its consumer. The host supplies implementations and validates registered input and output schemas at the boundary.

```ts
interface SourceAdapter<Native> {
  admit(input: Native, binding: TrustedBinding): Promise<Observation | Rejection>
}

interface Coordinator {
  route(input: PermittedObservation, candidates: readonly WorkSummary[]): Promise<IntentDecision[]>
  chooseNext(work: WorkSnapshot, eligible: readonly CapabilitySummary[]): Promise<NextStep>
}

type NextStep =
  | { kind: 'record'; evidence: EvidenceRef[] }
  | { kind: 'wait'; for: DependencyRef; until: Instant }
  | { kind: 'clarify'; question: string }
  | { kind: 'assign'; gap: EvidenceGap; capability: CapabilityKey }
  | { kind: 'propose'; action: ProposedAction }
  | { kind: 'verify'; criteria: CriterionRef[] }

type ExecutionMode = 'autonomous' | 'review'

type PolicyDecision =
  | { kind: 'execute'; scope: ScopeRef }
  | { kind: 'wait'; for: DependencyRef; until: Instant }
  | { kind: 'block'; reason: string }
  | { kind: 'review'; revision: ActionRevisionRef; reason: string }

interface Policy {
  evaluate(request: ScopedOperation, facts: CurrentFacts, mode: ExecutionMode): PolicyDecision
}

interface Capability<Input, Output> {
  validate(input: unknown): Input
  execute(claim: AuthorizedClaim<Input>, signal: AbortSignal): Promise<Output>
}

interface DeliveryHandler<Target, Payload> extends Capability<Effect<Target, Payload>, Receipt> {
  preview(effect: Effect<Target, Payload>): ReviewCard
  reconcile(attempt: AttemptRef): Promise<Receipt | 'unknown'>
}
```

A host registry binds each key and version to a schema, purpose, required grants, permitted data classes, limits and implementation. A source can be read-only. A renderer consumes only a permitted DTO and has no execution rights. A worker sees the capabilities applicable to its assignment. The coordinator can select a capability key and proposed arguments. Only the host can issue a claim. Unknown versions fail closed.

| Extension                | Add or configure                                                                                        | Keep unchanged                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| A new issue tracker      | Inbound adapter, source identity rules, optional visual card and fixtures                               | Work lifecycle, coordinator contract and outgoing permission set |
| Posting an issue comment | Separately registered target validation, preview, effect handler, grant and reconciliation tests        | Intake and all other effects                                     |
| A new specialist         | Capability manifest, project scope, evidence schema, bounded worker and test cases                      | Source code for messaging platforms and both views               |
| A different model        | Interpreter implementation and evaluation cases behind the coordinator contract                         | Decision invariants, grants, persistence and delivery            |
| Another recurring report | Published automation version using existing capabilities, timezone, catch-up rule and success condition | Runtime code and database schema                                 |

Generalize only when at least two integrations need the same invariant. Preserve native actions such as `slack.reply.v1`, `slack.post.v1` and `github.issue.comment.v1`. A handler must never quietly substitute one for another.

## State and recovery

- **Admission.** Commit the observation receipt and pending routing job before acknowledging intake. Deduplicate by account-scoped delivery ID and native revision. Recovery imports are context-only unless explicitly authorized. Ignore outgoing echoes as new requests.
- **Decision.** Compute proposals outside the transaction. Commit all goal decisions, links, changes and next jobs for a delivery together against expected versions. Serialize conflicting decisions for the same scope and subject or re-read and re-evaluate candidates. Coalesce duplicate assignments by work, gap and input version. A duplicate receipt returns the original decision set.
- **Execution.** Persist the exact authorized claim before I/O. Reject a second claim for the same effect revision. Pass a stable idempotency key where supported. Record the attempt and provider reference. A lost acknowledgment is **unknown**, never implicit success or permission to resend. Reconcile before any further dispatch. One local transaction cannot guarantee a single remote effect.
- **Recovery.** Resume pending jobs from durable state. Retry bounded reads only when safe. Interruptions after a write claim require reconciliation. Late results cannot overwrite a newer revision. The work history records policy decisions, evidence references and corrections without storing credentials or unrestricted tool output.
- **Completion.** Work progresses through open, active, waiting, satisfied or cancelled. A failed attempt can leave work open. Track decisions, execution and delivery independently. A draft can satisfy “prepare an update.” Only a confirmed delivery can satisfy “send the update.”

## How to test the architecture

| Replay or fault                                                                  | Required result                                                                 |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| One Slack reply asks for a cause and a future alert, then arrives twice          | One continuation, one related item, two goal decisions, no repeated assignment  |
| A GitHub comment names the same report, then a second Slack thread references it | One outcome with several source links. No automatic copying between audiences   |
| Two open requests share a Telegram topic and someone asks “Any update?”          | One private clarification, no guessed merge or group send                       |
| The engineer is already checking the job, then a verified result arrives         | No second worker. Reuse the result and propose only the remaining action        |
| A finding is ready for the requested Slack thread and Telegram DM                | Both replies go automatically. No prompts or posts to linked conversations      |
| A new #ops post requires review and the report is still missing at 10:00         | Only this post waits for confirmation. A late recovery cancels the pending post |
| The audience changes after approval or two devices approve simultaneously        | Stale authorization fails. At most one claim for the current revision           |
| An agent loses access halfway through the investigation                          | No wider fallback. Keep the missing evidence explicit                           |
| A sender crashes after a remote write                                            | Mark uncertain, reconcile and suppress automatic repeats                        |
| A timer fires twice, then again the next week                                    | One item per intended occurrence. No default public destination                 |

Replay owner-labeled cases by source and consequence. Measure wrong merges, duplicate work, unnecessary delegation and unintended effects separately from avoidable prompts. Track the share of outcomes verified without intervention. A low prompt count only helps if the right work finishes.
