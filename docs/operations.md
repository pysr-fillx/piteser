# Operations

From the sidebar, open **Work** to follow an outcome or **Automations** to see what triggered it. The same app handles chat, approvals, work and inspection. Use **Tools → Connections** to review access and **Timeline → Event log** for execution and delivery history. The [system map](factory-map.html) and [design proposal](architecture.md) describe the longer term design, including additional adapters and execution modes.

## Try a conversation

```sh
npm ci
npm run demo:operations
```

Use the local address and one-time code printed by this process. Press Enter in the terminal for a new code. **Demo** means that messages, tool checks, model output and delivery results are simulated. **Live** means that the browser has an open revision stream to this process. Ctrl+C closes the listener and removes the temporary database. This command needs no Slack app, external account or model login.

1. In **Work**, search for `A4`. The card represents both the original question and its follow-up. Switching from Kanban to Timeline preserves the filters.
2. Open **Intake** from the card. Compare the selected message with the thread starter, then expand **Raw source**. The original mention and the display text are separate. Follow an assigned agent to its other work and recorded model calls.
3. Clear filters in Work. Open the unconfirmed **#fillx-ops** reply in **Outgoing replies**. Its trace contains one accepted reply and one uncertain attempt. Neither the agent finishing nor an earlier successful send establishes the result of the second attempt.
4. Open **Tools → Connections**. Compare simulated Slack verification, Telegram rejection and public GitHub reachability. Select Notion and choose **Check now** to exercise the demo probe.
5. In **Automations**, select a row in **Next seven days**. **Weekly delivery review** has a ready brief and a completed earlier run. **FillX incident review** responds to the simulated sample-collection failure. Follow **Triggering task** to the original failure or **Work** to the new investigation. An event rule has no calendar slot.
6. In Work, open **Verify the FillX export timestamps** or **Review the Coinbase settlement window**. Follow **Intake** and expand **Command receipt**. The two tasks came from a Slack DM and a Telegram DM.
7. Find the **Slack DM** under **Outgoing replies**. Its first reply is unconfirmed and the later reply succeeded. Open **Review delivery** to exercise a simulated owner check.

The [nine example conversations](../demo/operations/requests.ts) use invented names, messages and outcomes. The opening message in **#team-ai** reads

> Why didn’t the agent answer the A4 request in #team-ai? Read the full thread, trace which specialist handled it, and show where the reply stopped. Draft the answer we should have sent.

The remaining examples cover Coinbase payback readiness and reconciliation, Toobit OAuth, Bybit permissions, quiet NEP2 workers, missing NEP2 prices, FillX swap fees and a FillX 5xx alarm. Each includes a follow-up. The [demo factory](../demo/operations/factory.ts) passes the events through the Slack router, decision path and private research coordinator with scripted external services.

## How the running service fits together

```mermaid
flowchart LR
  subgraph Adapter["Source adapters"]
    M[Slack mention or history]
    D[Owner DM or web chat]
    C[Authenticated task command]
    S[Clock or journal event]
  end
  M --> R{Coordinator}
  R -->|Save work ID, scope and context| J[(SQLite store and journal)]
  R -->|Eligible requests| K[Private classifier]
  K -->|Verdict and usage| J
  K -->|Investigate| B[Board and specialists]
  K -->|Reply or review| G[Delivery policy]
  D --> A[Personal agent]
  A -->|Turn and handoff| J
  A --> G
  C -->|Task and source receipt| J
  S --> T{One rule and occurrence}
  T -->|Pinned private plan| B
  T -->|Input or review needed| Q[Private brief]
  Q -->|Approved start| B
  G --> P[Messaging adapter]
  P -->|Attempt and provider result| J
  B -->|Assignment and results| J
  T -->|Cursor or retry| J
  Q -->|Original cause| J
  J --> W[Work and source indexes]
  W --> API[Paired read API]
  H[Request metrics and tool probes] --> API
  API --> U[Work and Automations]
  API --> I[Intake, Agents, Connections and Event log]
  U -->|Open a specific review| O[Paired owner panels]
  O -->|Recheck scope and version| J
```

Commands remain in the owning domain. The dashboards read the existing SQLite journal, saved entities and execution records. A check in **Tools → Connections** is the only dashboard request that can contact a provider. Reopening a card, switching views and reconnecting the live stream do not dispatch work.

The workspace loads each view the first time you visit it. Following a link creates a browser history entry. Selecting a row or updating a filter edits the current entry so Back returns to the previous link. Free-text searches stay out of the URL. Revoking a device clears the shared in-memory cache and hides the views, including when you go back. If a release replaces a bundle while the app is open, **Reload view** reopens the current URL with the latest build.

| Area        | URL                     | What to inspect                                                                                                                                                                                           |
| ----------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Work        | `/console`              | Kanban lanes, private Board discussions, delegation, chronological updates and outgoing replies. Charts describe up to 60 visible items. Outgoing replies cover all filtered work and page independently. |
| Automations | `/console/automations/` | Rules, pinned workflows, upcoming checks, recent results, pending drafts, X release history and Slack monitoring. Calendar columns use the viewer’s timezone. Rule details show the trigger’s timezone.   |
| Intake      | `/console/intake/`      | Authorized arrivals, the selected original fields and a window of adjacent messages. Earlier, Later and Thread starter move through retained context.                                                     |
| Agents      | `/console/agents/`      | Assignments, coordinator and specialist roles, available capabilities, model calls, duration and reported token usage.                                                                                    |
| Connections | `/console/tools/`       | Configured access, agents, provider checks and past executions. A configured client can still have expired authorization.                                                                                 |
| Event log   | `/console/activity/`    | Intake, routing, execution and delivery events, run details and HTTP health. Stage and source filters narrow the timeline.                                                                                |

## How a message becomes work

The service keeps the decision that produced each assignment. Opening a dashboard never runs the coordinator again.

| Path                    | Owner                                                                                                    | What the next stage receives                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Slack live or recovered | [Coordinator](../packages/agent/src/slack-context.ts)                                                    | A work ID, create/continue/split/hold decision, reason, project evidence and the references used for this request |
| Private message         | [Turn ownership](../packages/agent/src/turn-ownership.ts)                                                | The original run receipt and exact task, Board draft or workflow handoff                                          |
| `task` and `delegate`   | [Command handler](../apps/bot/src/channels/handler.ts)                                                   | A task and a normalized origin committed together under the authenticated account                                 |
| Time or journal event   | [Scheduler](../packages/agent/src/schedules.ts)                                                          | The approved plan, occurrence, event revision when applicable, and independent retry state                        |
| Reply                   | [Direct delivery](../packages/agent/src/delivery.ts) or [Slack inbox](../packages/agent/src/mentions.ts) | An attempt for the original destination, its provider result and any separate owner observation                   |
| Review                  | [Paired host](../apps/web/src/work-review.tsx)                                                           | A checked reference to an existing panel. The owning command revalidates the requested action.                    |

### Production releases

With [X announcements](x-announcements.md) enabled, the [GitHub reader](../packages/agent/src/releases/github.ts) verifies the latest production deployment. The [announcement worker](../packages/agent/src/announcements.ts) screens release notes, requests a draft and a separate review, then rechecks the release. The [X adapter](../packages/x/src/index.ts) owns the authorized account, the claim and the provider response. A paired dashboard cannot publish a post.

**Automations** lists each product with recorded outcomes. Open **Work** or **Activity** from a row to follow that release. The product and native release ID identify the same outcome across views and restarts. An unconfirmed attempt remains blocked, outside the chat reply queue.

### Slack routing

Match the active installation and owner, then the team, app, channel and native thread timestamp. Preserve fractional precision. A thread can contain several goals. A leading `New work:` or `Separate question`, or a change of known project, can split the work. For example, a CashMine request followed by “New work: investigate FillX quotes, Piteser” changes the project for “Any update?” in that segment.

Live and recovered mentions share the coordinator. For a follow-up it considers screened contributions from the same sender in the current segment. It keeps intervening corrections such as “Only December.” A history-only contribution can supply context without becoming a fabricated Inbox receipt. The stored reference locates its screened excerpt and lets a subsequent history read check whether it changed. Combined context is limited to 32 references and 4,000 characters. Missing, changed, ambiguous or oversized context holds the request for review. Prior context grants no permission to post a reply or perform a live check.

Intake displays a thread in native order. **Routing decision** explains why the selected message started or continued work, split from a prior request or went to review. **Context used** opens an earlier admitted message directly, even outside the current page. A history-only observation has no Intake link. The paired Slack panel can show the screened excerpt used for review. Internal fingerprints and offsets stay server-side. A late arrival can correct an unassigned request. Once a decision or handoff has started, the original work ID and brief remain attached to its recorded assignment. Legacy requests without a trustworthy route appear separately. Similar titles across conversations never join work.

### Private turns and commands

A task or Board handoff owns the exact turn that proposed it. Other turns in the same DM retain their owners and unresolved deliveries. A replacement search follows the explicit Inbox replacement record and needs its own approval. The first database upgrade backfills only unambiguous retained turns with matching run receipts. Deleting an entity invalidates its relationships even if an ID is reused.

For authenticated task commands, Intake reconstructs the command from the task title and original delegate. It stores hashed conversation and request identifiers and omits the raw envelope. The command history lists work-creating commands in that conversation. A changed or missing binding hides its scoped tasks. Existing tasks without a verified receipt keep their task label.

The [workspace scope](../packages/agent/src/workspace-scope.ts) checks the current account before exposing a private turn, task, approval, learned memory or Slack Board handoff. This includes direct URLs, Timeline, attachments, task dependencies, model inputs and actions. A hidden prerequisite still blocks execution and cannot be removed by saving the visible subset. Switching back restores the original records. The account check runs again between an execution claim and a model or connector call, and between Board participants.

[Account ownership](../packages/agent/src/direct-owners.ts) stores only the provider and a hash of the verified account on each affected record. A task or note kept after its original chat is deleted retains its account association without a conversation link. An Inbox search retry inherits the original lookup’s scope. The local single-owner app keeps DM history readable while disconnected. A different bound account hides that provider’s prior conversations. Old conversations without a verified account keep their original local behavior until a matching authenticated message establishes the association. Automatic schedule triggers require a matching binding for attributed private work, including when recovering from an outage.

### Scheduled work

A [private schedule](workflows.md#schedule-private-runs-or-reminders) can run input-free research automatically. The [private run adapter](../packages/agent/src/private-schedules.ts) checks its approved plan at each start. The trigger receipt, cursor and draft or assignment commit together. A pending draft records the original occurrence and copies it to the run on approval. The last twelve checks are a display window. Earlier source revisions still connect the triggering task or discussion to the result, including Board work owned by a Slack request. Deletion stops that connection from resolving.

A failed rule retains its cursor and retries after 15 seconds, then 30 seconds, then every 60 seconds. Other rules keep running. Automations shows the failure category, next retry and overdue time. A time zone missing on a new host affects only that rule. If the retry journal itself is unavailable, the process keeps backoff in memory until recovery. A restart during that outage can retry sooner. A failure reading the whole store schedules a new scan in 60 seconds.

Use the [channel setup](../README.md#run-the-channels-together) for real input. Automatic Slack research requires the combined Slack and web service and `PITESER_SLACK_AUTO_BOARD=1`. The configured decision mode and sender grants still apply. Telegram currently accepts owner DMs. GitHub search can be checked in Tools. GitHub issue webhooks and Telegram group or topic routing are design extensions. In that design an issue is scoped by installation, repository and issue, and a Telegram reply by account, chat, topic and native reply chain.

A delivery marked **confirmed** means the provider accepted the send. It says nothing about whether a person read it. **Unconfirmed** requires checking the original destination before another attempt. **Without receipt** covers older generated replies lacking delivery evidence. DM receipts cover owner model turns. Administrative commands and static acknowledgements have no such receipt. Background infrastructure actions stay out of the reply queue.

**Kanban** puts **Attention** first. On the current page, unconfirmed deliveries come first, then failures, other blocked work and reviews. On a phone, tap a lane count to jump to it. Use **Outgoing replies** to check delivery receipts.

**Work → Board** opens private discussions. Start a post, invite agents or delegate a brief. Use **Inspect work** on a discussion to see its tracked outcome. The Board project filter is independent of the Kanban and Timeline filters. Switching views keeps those filters and the search text. Bookmark `/console?view=board` to open Board directly.

**Work → Timeline** shows the latest journal entries in revision order. Each stripe is one event. The query reads a bounded window of up to 1,800 candidate records for the current page and shows up to 30 per item. Hover a stripe for its time and event, or open the row’s trace to page through history. Open **Work details** from Kanban or Timeline to see counts for the same recent events. Select a stage to open the filtered event log. Expand **Record IDs** for the original identifiers and aliases.

### Resolving a review

**Work details** links to the exact outstanding Slack message, approval, assignment report, workflow brief or proposed team. The paired host checks the current record before opening the panel. An expired or resolved link cannot select a replacement. Opening the review never approves, delegates or sends. Viewing a completed Board result can mark it read.

**Outgoing replies** lists individual direct attempts, newest first within each priority, six rows per page. Its counts cover all matching work even when the owning card sits on another page. A DM’s **Trace** link filters the event log to that exact attempt. **All deliveries for this work** restores the full delivery history.

For an unconfirmed DM, check the original destination, then choose **Review delivery** in Work, Intake or the trace. Choose what you observed and select **Record check**. This closes only that attempt. The original unknown provider result stays in the event log alongside the owner observation. The command cannot retry delivery. Slack channel checks stay in the existing Slack review panel.

## Observe the system

**Timeline → Event log** exposes a per-endpoint count, last HTTP response, 4xx and 5xx counts and p95 duration. Each endpoint keeps its most recent 200 requests in memory. The window starts when the listener starts. It covers requests reaching a domain handler, including input validation and checks that lose their session mid-flight. It excludes requests rejected before dispatch and the health query itself. A successful HTTP response can carry a rejected credential check.

A Slack classifier call has a separate start and outcome. The event log counts the call once at its start, including its model, elapsed time, outcome and any reported token totals. A deliberate review, malformed output, provider error, timeout or interruption remain distinguishable. A classification is separate from a Board run. Connections and Agents show evidence for the same call. Classification telemetry excludes prompts, replies and grants.

A failed result write stops automatic routing. The service retries only the metadata and review writes. It can stage a known outcome locally if the terminal journal event fails. If the whole store rejects writes and the process stops before recovery, only the durable start remains and the next process reports an interruption.

**Tools → Connections** separates configuration, check results and execution history. **Check now** performs a read-only installation check for Slack, an identity check for Telegram, Notion or authenticated GitHub, a Gmail profile check or a Codeo catalog request. Anonymous GitHub access checks public reachability only. Identity checks cannot establish channel membership, access to a given repository or successful delivery. Local model clients without a probe show configuration and past calls. Concurrent requests share an attempt. The timeout is eight seconds, the cooldown is 15 seconds and a result becomes stale after five minutes. The running service keeps up to six observations per active adapter.

Set `PITESER_OPERATIONS_LOG=1` in the service environment and restart to emit JSON lines on standard output. A collector can forward those lines to an existing Loki instance. No remote log service is required. Filter for `service=piteser`. Useful low-cardinality labels include `event` and `domain`. Keep timestamps and revisions as fields.

| Event                  | Additional fields                                         |
| ---------------------- | --------------------------------------------------------- |
| `operations.request`   | `domain`, HTTP `code`, elapsed `ms`                       |
| `tool.checked`         | `tool`, `method`, `outcome`, elapsed `ms`                 |
| `schedule.unavailable` | A schedule scan or retry state could not be saved or read |
| Journal event type     | Committed `revision`                                      |

These records include a millisecond timestamp in `at`. They omit bodies, raw message text, model prompts, search strings, credentials and exception details. Historical work evidence stays in SQLite across restarts. A logging failure cannot retry an action.

### Read performance

Work and Intake reuse projections for one journal revision and account scope. A write, a change of bound account, an expiring question or a backwards clock change invalidates them. The paired request is still authorized each time. Live tool state and provider calls stay outside this cache.

Use `npm run bench:operations` for an isolated measurement against 100 and 3,000 synthetic Slack roots. The local target for 3,000 roots is under 100 ms to build the shared projection and under 10 ms at p95 for a repeated exact lookup. Work builds first and Intake shares that snapshot. The benchmark measures projection code in memory, excluding HTTP, browser rendering and model time. It reports measurements separately from deterministic replay.

## Extend a domain

1. Define request and response shapes under [core operations](../packages/core/src/operations). Preserve the pair `{kind, id}` for work links. An ID on its own is ambiguous. Give each provider its own native identity, replay key, visibility check and destination.
2. Project authorized data in [agent operations](../packages/agent/src/operations). Use [projectWork](../packages/agent/src/operations/work.ts) and the [ownership index](../packages/agent/src/operations/ownership.ts) for handoff aliases, agent calls and traces. Avoid joins on titles, user names or adjacent timestamps.
3. Register the reader in the [HTTP dispatcher](../apps/bot/src/http/operations.ts). It validates input and output. The [web listener](../apps/bot/src/http/web.ts) enforces pairing and same-origin requests. Provider connections are constructed on the server. A new check belongs in the [probe adapters](../apps/bot/src/operations/tools.ts).
4. Export the page component and register it in the [paired app](../apps/web/src/dashboard.tsx). Add its key to [domains](../packages/core/src/operations/index.ts), its navigation and health icon, and its [Tailwind sources](../apps/web/src/styles.css). Use [dashboard components and queries](../packages/dashboard) inside the existing React root. The app owns pairing, navigation, appearance, the query cache and the revision stream.
5. Add a scenario through the public path. Verify positive attribution, a deliberately unrelated record, redelivery, timeouts and restart behavior where relevant. Exercise deep links and narrow screens in [browser journeys](../e2e/operations.spec.ts).

Each page uses same-origin POST queries under `/api/operations/`. Search text stays out of links. The revision stream invalidates in-memory reads. Pairing loss clears the query cache and private content. The service worker caches the public shell and its static assets. Private responses and URLs under `/console` stay out of Cache Storage.

## Reproduce a run

The [briefing-board scenario](../simulation/scenarios/briefing-board.ts) replays the same decision links and lane ordering as the UI. It checks that a follow-up and its Board discussion lead to the same record across a restart, even when newer work arrives. Inspecting the record must leave the outbound message count unchanged.

```sh
npm test
npm test -- segmentation history intake-routing confirmation deadlines classification classification-recovery
npm test -- command-intake handoffs replies assessment review-links briefing-board read-scope
npm test -- direct-accounts task-scope scope-changes lookup-scope memory-scope
npm test -- schedule-recovery trigger-links event-runs private-runs
PITESER_SIM_SEED=7 PITESER_SIM_REPLAYS=3 npm test
npm run check
npm run build
npm run test:browser -- e2e/operations.spec.ts e2e/work-review.spec.ts e2e/replies.spec.ts
node --test e2e/combined.ts
```

The [simulation harness](../simulation/harness.ts) uses a virtual clock, seeded choices, isolated SQLite, a paired local HTTP listener and scripted external adapters. It rejects unexpected fetch destinations. The virtual clock also controls provider deadlines. A real 30-second watchdog catches a stalled simulation independently. Each scenario runs at least twice. The runner compares event types, revisions, relative times, HTTP outcomes and explicit scenario observations. Assertions inside each scenario check the actual domain result. Reproduce a failure with its scenario name and 32-bit seed. The default seed is 42.

`npm run check` adds type, lint, formatting and integration checks. The integration suite covers process, storage, channel, HTTP and runtime boundaries. It runs up to four test files at once to avoid starving local container processes. Set `PITESER_TEST_DOCKER=1` to include isolated container checks with the required image available. Install the Playwright browsers using the [development instructions](../README.md#development-and-release) for the browser journeys.
