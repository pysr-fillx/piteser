# Piteser

Piteser records Slack, Telegram Bot, GitHub, AWS, Notion, Timer and Manual events in a private SQLite journal. Both bot connectors receive messages by default. You can [enable timed agent replies in Slack](#enable-timed-agent-replies-in-slack) separately.

## Ingestion

With Node.js 24 or newer, run `npm ci` and `npm run web`, then open [Piteser](http://127.0.0.1:4173). Expand **Ingestion** in the [shadcn Base UI sidebar](https://ui.shadcn.com/docs/components/base/sidebar) to choose a source. Toggle the sidebar with ⌘B or Ctrl+B. On a phone, use the button beside the title.

- [**All**](http://127.0.0.1:4173/?source=all) combines Slack, Telegram, GitHub, AWS and Notion activity, completed timers and manual entries, newest receipt first. Search or filter by event type and time range. Pending timers stay in **Timer**.
- **Slack** shows owner direct messages and app mentions. Use the message-type menu to filter these or find messages with files.
- [**Slack Personal**](docs/slack-personal.md) lets paired devices read public channels, private channels, DMs, group DMs and threads with a separate read-only user grant. Choose [**Saved history → Start backfill**](docs/slack-personal.md#backfill-and-search) to import available history. You can separately enable [reviewed replies as yourself](docs/slack-personal.md#reply-in-an-existing-dm) in one-to-one DMs.
- **Telegram Bot** shows private messages, documents and photos sent to the bot by its owner.
- [**GitHub**](http://127.0.0.1:4173/?source=github) shows activity across selected repositories. The sidebar and phone picker group repositories by organization. Expand or collapse an organization, choose a repository, or select **All repositories**. The **Timeline** menu filters pull requests, issues, reviews, comments, commits, CI/CD runs, deployments, releases, branches and tags. Select a row for details and a link to GitHub when available.
- [**AWS**](http://127.0.0.1:4173/?source=aws) shows account and region timelines. Filter by API activity, Insights, sessions, alarms or ECS services. Expand **Last reported checks** to see the most recent result and time for each profile and stream.
- [**Notion**](http://127.0.0.1:4173/?source=notion) shows saved versions of [selected pages and database entries](#connect-notion). Choose a page or database to see its timeline and the last reported check. Select a version to read or copy its text, open the original in Notion, or link it to Work.
- **Timer** schedules local events. In **All timers** or **Scheduled**, enter text, choose a delay in seconds, minutes or hours, then select **Start timer**. Select a reminder under **Up next** to see its full text and deadline or cancel it. **Completed** shows the searchable history. The web server handles deadlines while the tab is closed. On restart, it records any overdue events with their original scheduled time.
- **Manual** records typed text immediately. Press Enter or select **Submit event**. Use Shift+Enter for a new line.

### Telegram Personal

Use [Telegram Personal](docs/telegram-personal.md) to sign in to your own account with TDLib, approve individual chats and review each send. Under **Ingestion**, the paired workspace includes recent previews from approved chats in **All**. Use **Ask agent** in a chat to choose context for a single private question or draft. The host can enable the signed-in `cod` and `claudeo` launchers with `PITESER_TELEGRAM_AGENTS=on` and `PITESER_TOOLS=on`. Try the sample account at [/telegram-personal](http://127.0.0.1:4174/telegram-personal) with `npm run demo:web`.

### Browse Slack and Telegram

Both sources have three views. Switch views above the feed. Search, message type and time range narrow the results across the journal.

- **Day** groups receipts by local calendar day, newest first.
- **Content** separates text messages, photos and documents. Captions stay with their attachments. A message with both images and other files appears in both categories and once in **All**.
- **Conversation** uses the platform’s own identifiers. Slack groups channels and direct messages by installation. Select a reply count to read the captured thread. Telegram separates private chats and topics by bot and chat ID. Each timeline uses the original message time when available. Select a message to see its details.

In the secondary sidebar, expand **Channels** or **Direct messages** in Slack, or choose a Telegram chat or topic. Your selection carries across the three views. In an open conversation, search and filters apply to that chat. **All Slack** and **All Telegram** return to the full feed for that source. On phones, use the picker above the feed or open a conversation from the list.

**Telegram Personal → All messages** brings approved chats together with the same grouping controls. Use **Create work** on a message or enable [per-chat work triggers](docs/telegram-personal.md#create-work-from-telegram-personal) in **Permissions**. Proposals go to **Work → All requests**. Only trusted chats should use automatic assignment. Triggers start off, and sending always requires review.

Slack groups consecutive messages from the same sender in five-minute intervals. Telegram shows topic names alongside their parent chat. The bot views show only received messages. The bot connectors never fetch conversation history or file contents.

Message details render [Slack mrkdwn](https://docs.slack.dev/messaging/formatting-message-text/) and [Telegram message and caption entities](https://core.telegram.org/bots/api#messageentity). Slack and Slack Personal display standard emoji using the device’s emoji font. Unknown custom emoji and shortcodes inside code stay as typed. Open a message to follow links or reveal spoilers. **Copy text** copies the original text or caption, including Slack markup. Older Telegram receipts without formatting ranges stay plain.

Sender names and @usernames come from accepted deliveries and the existing bot identity checks. Piteser reuses the latest known name for that ID within the same installation, including on older receipts and Slack mentions. Unknown senders keep their IDs. Original sender IDs remain in **Ingestion details**. No directory access is required.

### Automatic English translation for Slack

On paired devices, Piteser can show **English** below non-English messages in **Slack**, **Slack Personal** and Slack entries in **All**. This includes message details, live conversations, threads and saved history. The original stays visible. Search and **Copy text** still use the original. Short or ambiguous messages in Latin script can go undetected.

Run a trusted, local Chat Completions model on the Piteser host. Choose one that can translate your languages and that keeps prompts on the host. It will receive message prose, including text from private channels and DMs. Keep the model server private and disable prompt logging and upstream forwarding. In the paired listener’s private environment, set the endpoint and the model ID it serves. For example, a local Qwen server could use these values.

```dotenv
PITESER_SLACK_TRANSLATION_URL=http://127.0.0.1:8080/v1/chat/completions
PITESER_SLACK_TRANSLATION_MODEL=mlx-community/Qwen3-4B-Instruct-2507-4bit
```

Use a numeric loopback address (`127.0.0.1` or `[::1]`). If the model requires a bearer token, set `PITESER_SLACK_TRANSLATION_API_KEY`. On Apple silicon, see the [offline MLX service setup](ops/README.md#optional-slack-translation-on-apple-silicon) for its specific port and credentials. Run `npm run doctor` and restart the listener. The diagnostic validates the settings without calling the model. Clear all three settings and restart to turn translation off. The local viewer and demo keep translations off.

The browser requests a translation when the message comes into view. Backfill alone never triggers one. Piteser masks Slack mentions, code and link destinations, and excludes files, sender profiles and surrounding messages. The model has no tools. Translations stay in browser memory and never change Slack, the journal or the search index. If translation fails, you can still read the original.

### Local events and demo

Manual and Timer work without external credentials. They write local events only and cannot start an agent or send messages. To receive external events, [start the listener](#start-the-listener) separately. Both processes must see the same `PITESER_DATA_DIR`. The web app reads that setting from the environment or the root `.env`. Set `PITESER_WEB_PORT` in the shell for a different port.

Search each source by text, sender name, @username, sender ID, channel ID or filename. GitHub also searches numbers such as `#42`, branches, commit SHAs, labels and environments. AWS also searches account, region, service, operation, error and resource names. Notion searches titles, saved text, page IDs, database names and data source names. These three activity timelines and their time filters use provider timestamps when available. Other feeds use receipt time for the range filter. Open a row for details. Auto-refresh reads the journal every five seconds by default and cannot check the external connection.

For a disposable journal, run `npm run demo:web` and open [the sample inbox](http://127.0.0.1:4174). It opens on **All** with synthetic Slack conversations, Telegram messages and file metadata, activity from two GitHub repositories, AWS activity, Notion pages and tasks, manual entries and completed timers. **Timer** also has a pending reminder you can cancel. Ctrl+C stops the demo and removes its data, including any entries you added.

The journal views read Slack, Telegram Bot, GitHub, AWS and Notion history without modifying it. File downloads and reviewed sends are available in the paired Telegram Personal chat view. The [Slack mark](https://slack.com/media-kit) and fonts are served locally. Both `npm run web` and `npm run demo:web` listen on IPv4 loopback without sign-in. Keep these commands private to a trusted machine.

### Paired HTTPS deployment

For access from other devices, set `PITESER_PAIRED_WEB=on`, `PITESER_PUBLIC_ORIGIN=https://your-host.example` and a dedicated `PITESER_WEB_PORT` in the listener's private configuration. Run `npm run build` and [start the listener](#start-the-listener). The listener serves the built workspace on IPv4 loopback and requires a paired device for all journal and provider requests. Route only this port through a trusted HTTPS proxy that preserves the public Host and overwrites `X-Forwarded-Proto` with `https`.

Run `npm run pair` on the host with the same configuration. Enter the one-time code on the device within five minutes. A new code replaces the previous code. Each device stays paired for up to 30 days or until you choose **Sign out**. The [macOS supervisor](ops/README.md) uses a separate private environment file.

## Work and requests

A **request** captures what someone asked for. **Work** tracks one outcome and how to verify it. A request can exist on its own, or belong to one Work item at a time. Several requests can share an outcome, including requests from the same message.

Open **Work → All requests** in the secondary sidebar, or [go straight to Requests](http://127.0.0.1:4173/work?view=requests). On a phone, tap the current view name to switch views and filter by status.

- Choose **New request** on a recorded event in **Ingestion**. Describe the ask and optionally record the expected response. The original event identifies the requester. Starting from the dashboard instead records a manual event.
- Standalone requests start **Proposed** and **Unassigned**. Accept or decline a proposal, mark an accepted request fulfilled, or withdraw an open request. To correct a decision, return a declined or withdrawn request to Proposed, or a fulfilled request to Accepted.
- Use **Assign to work** to group a request with an existing outcome or **Create work** to start an outcome from it. Move or unassign the request later. Its ID, status and original event stay the same. Expand any entry in **Request history** to see the details at that point.
- From an event, **Create work** and **Link to work → Request** create a new accepted request directly. Use **Context** or **Evidence** to link an event without adding a request. Unlinking that source leaves its requests intact.
- Completing work requires a result and evidence. Cancelling it requires a reason. Reopen either kind of closed item to revise the outcome. **Follow-up** lists closed items with accepted requests still pending. Closing work leaves request statuses unchanged.

Run `npm run demo:web` to try the [sample Requests dashboard](http://127.0.0.1:4174/work?view=requests). Accept R-12, assign it to the onboarding review, mark it fulfilled, then move it to another item and inspect its history.

### Project intake

[Work → Intake](docs/intake.md) evaluates new events against a per-project policy. It can watch a thread, propose an unassigned Request, suggest a link to open Work or flag something for review. Review links before applying them, especially on projects with automatic Runs. Intake is off by default. Try it offline with `npm run demo:web`.

### Agent participation

Open **Agents** in the main sidebar to see all six Work roles, including roles marked **Unassigned**. Select a profile to see its projects, decision models, permissions and recent Work decisions. The Deployment investigator also shows private investigation tools when available. The directory works with tools off. Opening it never starts a review or grants access.

Open **Work → Agents** on any item to see its project team. The tab and sidebar count agents who joined. Select a row to inspect its decision model, explanation and recent decisions. **View in Agents** opens the full profile. **Pause participation** applies to this agent on this item across edits. **Resume participation** asks the agent to decide again. Existing items without decisions can request their first review here or wait for a change.

Each [agent](packages/core/src/participation.ts) chooses independently when someone updates open Work in the dashboard. Automatic Telegram Personal triggers never start reviews. A private reply cancels pending decisions for the previous revision. **Join** records an intent to contribute. **Watch** follows changes while waiting for a condition. **Pass** leaves the agent out. Completing or cancelling work ends participation. Reopening it prompts fresh decisions. A decision grants no tools, ownership or messaging rights. Projects with automatic Runs can start a task once the current reviews and discussion have settled.

The sample and standalone local dashboard use offline rules. In the [sample onboarding review](http://127.0.0.1:4174/work?id=9&section=agents), Design joins, QA watches and Deployment passes. Choose **Link evidence**, search for **updated screenshots**, select the message and save. QA joins. Unlink it under **Sources** and QA returns to watching.

#### Project teams and AI decisions

On the paired web server, set `PITESER_WORK_AGENT_URL` to a trusted HTTPS or loopback Chat Completions endpoint. If it requires authentication, use `PITESER_WORK_AGENT_API_KEY` or point `PITESER_WORK_AGENT_API_KEY_FILE` to a private file containing only the key. Set `PITESER_WORK_AGENT_MODEL` in the listener's private configuration to give each project a software engineer, design reviewer, QA reviewer and deployment investigator. They make separate calls with role-specific instructions. Restart the listener after changing settings.

To tailor the team, point `PITESER_WORK_PROJECTS_FILE` at a private JSON file like this one. Replace model names with IDs served by your endpoint.

```json
[
  {
    "project": "shop",
    "focus": "Checkout and account linking",
    "agents": ["engineer", "exchange", "design", "qa", "investigator"],
    "models": { "qa": "review-model" }
  },
  {
    "project": "shop-ios",
    "focus": "Native checkout and device behavior",
    "agents": ["mobile", "design", "qa", "investigator"],
    "model": "gpt-6-luna",
    "requireModelMatch": true
  }
]
```

Matching ignores case and a trailing PR number such as ` #42`. Repository namespaces stay distinct. The dashboard shows the project's focus. The agent uses its role instructions and the current Work to decide. Moving Work to another team retires the old memberships and pending reviews.

Model selection checks the project's role override, its team model, the host's `PITESER_WORK_<ROLE>_MODEL` setting and finally the shared model, in that order. Every member of an explicit team needs a model. With no shared model, unlisted projects keep the three offline roles, each of which can opt into AI separately. See [.env.example](.env.example) for all role settings.

Luna always requires the exact response model ID. Set `requireModelMatch` to `true` to enforce this for other models. The team rejects replies with a different or missing `model` field. This also applies to per-role overrides. After changing models, select **Review with new model** in an agent's details to request a new decision on the same Work revision. The earlier decision keeps its original model in history. Paused agents stay paused.

Only enable a provider allowed to receive the Work title, objective, criteria, project, priority, status, counts of evidence and accepted requests, evidence types and recognized outcomes of linked GitHub workflows. Participation reviews exclude raw receipts, owner, request bodies, discussion and other agents' decisions. Each review has a two-minute deadline and no tools. Failed reviews keep previous participation and can be retried from the agent's details. AI failures never fall back to rules. Pending reviews survive a restart. A newer revision or a pause invalidates older answers.

### Discussion and Runs

Open **Work → Discussion** to post, reply, mention a teammate with `@`, or track an open topic. On a paired host, `PITESER_WORK_DISCUSSION=on` lets joined AI agents read eligible messages and decide when to contribute. Choose **Ask agents** on previously reviewed Work to start a round.

For hands-free execution, configure [automatic Runs](docs/work-collaboration.md#enable-runs-for-a-project) on the paired host. Luna chooses whether to join and can discuss the Work. After the team settles, GPT-6.3 Astra uses `xhigh` reasoning in a private Git worktree. A separate verifier checks every completion criterion. Piteser sends feedback to Astra for corrections and records the evidence when Work completes. The host can [open a draft pull request](docs/work-collaboration.md#open-a-draft-pull-request-after-verification) with verified file changes and link it in Runs. Unresolved blockers go to **Waiting**.

Both AI discussion and Runs start disabled. Set `PITESER_WORK_RUN_MODEL` to change the execution model independently. Projects configured without a verifier keep **Review run** and **Runs → New run** for manual approvals.

## Providers

Open [Providers](http://127.0.0.1:4173/providers) at the bottom of the sidebar. Choose Codex or pool.eopay.xyz in the secondary sidebar to see its status and setup instructions. Use the up and down arrow keys to move between providers. The URL keeps your selection when you refresh the page. The [provider icons](https://github.com/lobehub/lobe-icons) are bundled locally.

The server checks both local sign-ins when you open the page or select **Refresh provider status**. Run the server from a shell that can find the launchers on `PATH`.

- **Codex** uses `codex login status`. Sign in with `codex login` under the same operating system account as the web server.
- **pool.eopay.xyz** uses `claudeo auth status --json`. The local `claudeo` launcher manages the pool endpoint and credential.

**Available** means the local tool reports a sign-in. The check does not test remote service health or model access. Only the statuses and check time go to the browser. Selecting a provider changes the details you see and leaves agent routing and Slack replies unchanged. The [demo](http://127.0.0.1:4174/providers) simulates both statuses without running commands.

## Start the listener

Use Node.js 24 or newer and npm. Run these commands in the repository.

```sh
npm ci
npm run init
```

Choose the ingestion sources in the private `.env` file, or set up [Telegram Personal](docs/telegram-personal.md) on its own. [The template](.env.example) lists the settings. Keep unused groups blank. A partially configured source fails startup.

- **Slack** uses Socket Mode. Install the app with [the manifest](manifest.json) and create an app-level token with `connections:write`. Set the workspace, app and human owner IDs, bot token and app token. Ingestion needs only `im:history` and `app_mentions:read`. Invite it to channels where it should receive mentions.
- **Slack Personal** works alongside the bot or on its own. Follow the [user authorization instructions](docs/slack-personal.md) for the paired HTTPS workspace. Leave the bot's event subscriptions unchanged.
- **Telegram Bot** uses the Bot API. Set `TELEGRAM_BOT_TOKEN` and the numeric `TELEGRAM_OWNER_ID`. Use a single long poller per token with no active webhook.
- **GitHub** uses the [signed-in GitHub CLI](#connect-github) to read selected organizations and repositories.
- **AWS** uses the [AWS CLI](#connect-aws) to read activity for selected profiles and regions.
- **Notion** uses a [read-only internal connection](#connect-notion) for specific pages and databases.

```sh
npm run doctor
npm start
```

For configured sources, the diagnostic checks Slack `auth.test`, Telegram `getMe`, GitHub repository discovery, AWS caller identity and wildcard region discovery, and Notion connection and target access. Per-stream permissions are checked during polling. It does not start receiving events or test delivery. The bot connectors open Socket Mode or poll `getUpdates` when configured. Stop the running listener with Ctrl+C or SIGTERM.

The two CLI connectors run under the listener’s OS account. They launch installed commands without a shell and disable interactive prompts. If needed, set `PITESER_CLI_PATH` to a list of trusted absolute directories, such as `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`. They use the CLI’s existing sign-in and configuration files. Environment token overrides, access keys and Slack credentials are excluded from child processes. Only enable sources whose private activity may be read by everyone with access to this journal and its paired devices.

## Connect GitHub

Sign in with `gh auth login --hostname github.com` as the listener user and check `gh auth status`. Set either or both lists in the private `.env` file. For example, the following setting follows two organizations.

```sh
PITESER_GITHUB_ORGANIZATIONS=Studio-Labs,Example-io
```

Use `PITESER_GITHUB_REPOSITORIES=studio/web,studio/services` for individual repositories. Every cycle Piteser lists all pages of each organization, including private and archived repositories visible to the signed-in account. It combines the results with individual entries and removes duplicates. New repositories join automatically. If an organization listing fails, that list is skipped until the next successful discovery. Removing an organization leaves explicitly named repositories and existing history intact.

The connector uses [gh api](https://cli.github.com/manual/gh_api) with GET requests to GitHub.com. It never creates a token or requests write access. The current CLI account may have wider privileges. Run `npm run doctor` to check the visible repository count, restart the listener and open **Ingestion → GitHub**. Clear both settings and restart to stop GitHub polling.

The first poll looks back 24 hours for recent activity and default-branch commits. Existing branches and tags form a baseline. Subsequent polls start 90 seconds after the previous cycle finishes and follow changed branch heads, including new branches. A commit can appear once per branch. Branch and tag changes use the observation time. GitHub activity never starts an agent or posts a reply. The journal includes plain text (up to 65,536 characters per event) and selected metadata. It excludes API envelopes, file patches, workflow logs, release assets and deployment payloads.

The listener reads paginated resource APIs, overlaps time windows by two minutes and tracks unfinished workflow runs and deployments by ID. Each repository and stream has a separate SQLite checkpoint. It advances only after all pages and writes succeed. Failed streams retry with backoff. Provider rate limits pause the connector. Refreshing the web app only rereads SQLite.

Polling records observed states. Intermediate changes between polls and short-lived branches or tags can be missed. To avoid importing old history after a force push, the listener stops after 100 backdated commits without finding the previous tip. For workflows, deployments and releases it scans at least the newest 100 entries when available and continues into older pages while the entries are recent. Later changes outside this window can be missed. A merge, a successful workflow and a successful production deployment are separate records.

## Connect AWS

Use AWS CLI v2 with an existing named profile. For SSO, sign in separately with `aws sso login --profile team`. Keep `PITESER_AWS_TARGETS` blank to leave AWS polling off. To enable it, list one or more profile and region pairs in your private `.env` file.

```sh
PITESER_AWS_TARGETS=team@us-east-1,team@eu-west-1
```

Set `PITESER_AWS_TARGETS=*@*` to follow every local AWS CLI profile, including `default`, in all its enabled regions. This explicitly includes profiles added later. Each cycle reads `aws configure list-profiles`, skips profiles that cannot authenticate or discover regions and retries them on the next pass. Removed profiles stop polling. Another option is `*@us-east-1` for all profiles in one region. Wildcard discovery reports partial availability when some profiles work.

Use `team@*` to discover all enabled regions with [DescribeRegions](https://docs.aws.amazon.com/cli/latest/reference/ec2/describe-regions.html). The profile needs a default region and `ec2:DescribeRegions` for discovery. Explicit regions work without that permission. Run `npm run doctor` and restart the listener. It resolves account IDs through STS and reads these activity sources independently.

- [CloudTrail LookupEvents](https://docs.aws.amazon.com/cli/latest/reference/cloudtrail/lookup-events.html) reads all visible management events across services and checks Insights separately. This includes read and write operations and failed calls. Event history has a 90-day regional window and excludes data events such as individual S3 object reads.
- **Sessions** includes CloudTrail `StartSession`, `ResumeSession` and `TerminateSession` calls, including denied attempts. [Session Manager](https://docs.aws.amazon.com/cli/latest/reference/ssm/describe-sessions.html) also supplies active and historical session states when `ssm:DescribeSessions` is allowed. API calls and status observations are separate records. The listener never opens a session or reads its transcript.
- [CloudWatch](https://docs.aws.amazon.com/cli/latest/reference/cloudwatch/describe-alarm-history.html) supplies alarm history. [ECS](https://docs.aws.amazon.com/cli/latest/reference/ecs/describe-services.html) supplies recent service events using `ListClusters`, `ListServices` and `DescribeServices`.

The first cycle looks back one hour and includes active sessions. Polls start 90 seconds after the previous cycle finishes and overlap by 15 minutes. Each profile, account, region and stream has a separate checkpoint. A failed read or write keeps the previous cursor. A denied stream retries after 15 minutes while the others continue. Long delays or short service histories can leave gaps. The scope is activity available through these read APIs. Piteser limits CLI calls to the listed operations and does not download logs.

The journal retains selected event metadata, including actor, service, resource names, errors and ECS event messages. It excludes raw CloudTrail payloads, request bodies, credentials and session output. The AWS view shows the last recorded checks, including historical targets. Clear the setting and restart to stop collection. Local history is retained.

## Connect Notion

1. Create an [internal connection](https://developers.notion.com/guides/connections-and-tokens/internal-connections) in the workspace you want to read. Choose **API token** and enable only **Read content**. Under **Content access**, share the pages or databases you want to follow.
2. Set `PITESER_NOTION_TOKEN` in the listener’s private `.env`. Set one or both lists below. Use the page or database ID from its link, with or without hyphens. Omit the view ID after `?v=`. Use the original database ID for database entries.
3. Run `npm run doctor` to verify the connection and selected objects without saving content. Start or restart the listener and open **Ingestion → Notion**. The sidebar shows the last check for each selection. A failed check leaves saved versions available.

```sh
PITESER_NOTION_TOKEN=replace-with-the-private-connection-token
PITESER_NOTION_PAGES=1645235d93f14d5bb056ad6d04926e3f
PITESER_NOTION_DATABASES=57b81342-6720-42bb-8b3a-1dc6c573e11f
```

**Scope and retention.** The first sync saves each listed page and the active rows of every [data source](https://developers.notion.com/reference/query-a-data-source) in each listed database, including rows outside a filtered view. To follow just one row, list its page ID alone. The connector never searches the workspace or follows nested pages, child databases, relations or synced copies. It skips comments and files. Everyone with journal access can read saved versions in **All** and **Notion**. Removing a selection or revoking access stops future collection and leaves local history intact. Clear all three settings and restart to disable the connector.

**What gets saved.** Each snapshot has the page title, last edit time, editor ID, supported text blocks and simple properties such as status, tags, dates, numbers and checkboxes. Text is limited to 65,536 characters, 64 block-list requests and 16 nested levels. Shortened snapshots are marked. Piteser excludes provider payloads, file download URLs and connection credentials. Ingestion never writes to Notion or starts an agent.

**Sync timing.** The next poll starts two minutes after a cycle finishes. Large databases can take time on the first sync. Each data source has a separate checkpoint with a two-minute overlap. Failed reads or writes are retried and matching versions are deduplicated. The timeline contains versions observed during polling. Edits between polls and deletions may be absent.

## Enable timed agent replies in Slack

Only enable replies if the chosen agent may receive the text of owner DMs and human app mentions. By default, the listener sends the current message text without the leading bot tag and excludes files, journal history and Slack credentials. [Private owner investigations](docs/slack-tools.md) can separately grant scoped tools in owner DMs. Channel mentions stay text-only. Telegram, GitHub, AWS, Notion and local events never trigger Slack replies.

1. Add the [`chat:write` bot scope](https://docs.slack.dev/reference/scopes/chat.write/) to the existing installation alongside the two read scopes and reinstall the Slack app. The repository manifest keeps its read-only defaults.
2. In the listener's private `.env`, set `PITESER_SLACK_REPLIES=on`, set `PITESER_SLACK_AGENT_URL` to the complete Chat Completions endpoint, and set `PITESER_SLACK_AGENT_MODEL` to a model it serves. Set `PITESER_SLACK_AGENT_API_KEY` if the endpoint needs a bearer token. Use HTTPS or an HTTP loopback URL such as `http://127.0.0.1:8080/v1/chat/completions`.
3. Run `npm run doctor` and restart the listener. The diagnostic checks the bot scopes and configuration without sending a prompt or posting a message. To disable replies, set `PITESER_SLACK_TOOLS=off` and `PITESER_SLACK_REPLIES=off` and restart.

After storing a new message and attempting to acknowledge delivery, the listener [posts](https://docs.slack.dev/reference/methods/chat.postMessage/) **Thinking…** in the DM or originating thread. Channel mentions start a thread if needed. The listener times the agent request and [edits that same reply](https://docs.slack.dev/reference/methods/chat.update/) with the answer and a [context footer](https://docs.slack.dev/reference/block-kit/blocks/context-block/) such as **Took 1m 2s**. Bot messages, duplicates, bare mentions and file-only messages never start the agent.

An agent error or a five-minute timeout replaces the placeholder with a short failure message. Replies are best effort. A restart does not replay stored prompts, and a crash or failed Slack edit can leave a placeholder behind. The journal records the original inbound event only.

## What is recorded

| Source   | Accepted events                                                                                                    | Delivery key                                             |
| -------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| Slack    | Human owner's direct messages and explicit app mentions from the configured workspace, including threaded mentions | Workspace, app and event ID                              |
| Telegram | Owner's private bot messages including text, supported documents and photos                                        | Bot ID and update ID                                     |
| GitHub   | Repository activity from configured organizations and repositories                                                 | Host, repository ID, kind and normalized event version   |
| AWS      | CloudTrail management and Insights events, session status, alarm history and ECS service events                    | Account, region, kind and event ID or status fingerprint |
| Notion   | Selected pages and database entries with their observed edits                                                      | Connection ID, page ID, edit time and text digest        |
| Timer    | Local text when the delay expires                                                                                  | Local timer ID                                           |
| Manual   | Text submitted in the web app                                                                                      | Local submission ID                                      |

The adapters check the installation, sender and channel before writing. The Slack bot rejects self-events, wrong workspaces, unrelated channel messages and edits. The Telegram bot rejects groups, forwards, protected messages, bot senders and messages from other users. Neither bot backfills history. Slack Personal reads and saved history stay outside the journal, **All**, Work and agent tools.

The listener saves references to Slack files hosted for the sender and to Telegram documents and photos. It never downloads files. The attachment JSON always has `ref`. Missing `name`, `type` and `size` fields are omitted. A reported zero-byte size stays zero. Telegram photos use the highest available resolution, with byte size as a fallback. The listener labels that variant `photo.jpg` and `image/jpeg`.

### Delivery outcomes

On shutdown the listener prints counts for each source since startup. Only stored events create rows.

| Outcome     | Meaning                                                                         |
| ----------- | ------------------------------------------------------------------------------- |
| `stored`    | SQLite committed a new event.                                                   |
| `duplicate` | This delivery key already exists. The original row stays unchanged.             |
| `ignored`   | The delivery falls outside the configured scope or has no supported content.    |
| `invalid`   | The connector could not validate a delivery or identify the updates in a batch. |

Slack acknowledgments carry an empty payload. Telegram processes each batch in update ID order and confirms earlier deliveries with the next polling offset. Invalid messages with a known delivery ID are skipped. If any Telegram update lacks a usable ID, the listener retries the batch at the same offset.

A write failure leaves the affected delivery unacknowledged and uncounted. A redelivery after a restart or lost acknowledgment cannot create a second row. Providers can stop retrying, so investigate storage errors promptly.

### Adding a source

Implement the [connector interface](packages/core/src/index.ts) and register the configured connector in the [CLI](apps/bot/src/main.ts). Validate incoming data inside the connector and call `ingest` with a normalized event, `ignored` or `invalid`. Keep provider JSON in `raw` and exclude transport credentials. Confirm delivery only after that call returns. On `stop()`, finish or cancel outstanding reads before the listener closes SQLite. The [listener](apps/bot/src/listener.ts) handles storage and counts for every connector.

### Storage

The default file is `~/.local/share/piteser/ingest/events.sqlite`. Set `PITESER_DATA_DIR` to choose a private directory. The journal is separate from any legacy `piteser.sqlite`. Device pairing defaults to `pairing.sqlite` in the same directory. To retain paired devices during an upgrade, set `PITESER_PAIRING_DB` to the absolute path of the previous database. Only the pairing and sessions tables are used. Old tasks and messages stay in the old database.

The listener adds a nullable activity metadata column and a separate checkpoints table to existing journals on startup. The [events table](apps/bot/src/store.ts) records source, account, provider event ID, message and thread IDs, sender, original text, attachment metadata and timestamps in Unix milliseconds. `seq` is local insertion order. Pending timers live in the same database. Recording a timer event and removing it from the queue share one transaction. Treat the database and its journals as private message data. Rows are retained until you remove them. Use SQLite-aware backups.

The first Work or Request write adds tables for [work, sources and work history](apps/bot/src/work.ts), [requests and request history](apps/bot/src/requests.ts) and [agent participation and decisions](apps/bot/src/participation.ts) in the same journal. Each request references its receipt by source, account and provider event ID. Moving a request updates it and both Work histories in a single transaction. Retrying an identical command ID returns its original ID. A stale edit requires a refresh. Older linked requests retain their IDs and recorded status changes during upgrade. Previously unlinked requests appear under Unassigned.

For each accepted Slack or Telegram delivery, `events.raw` stores the Slack event callback or individual Telegram update as JSON. Slack token fields, response URLs and private file URLs are omitted. This JSON can include profiles, blocks, attachment details and other fields beyond those shown in the app. The web API, logs and reply prompts exclude `raw`. Retries preserve the first stored payload.

The writer upgrades the journal on open. Older rows and local events have `NULL` in `raw`. Telegram formatting ranges live in `events.entities`, and `profiles` stores display names and usernames by source, account and user ID. Names never determine who can send a message.

To check counts without printing message text, use the following query with the path adjusted for any custom directory.

```sh
sqlite3 -readonly "$HOME/.local/share/piteser/ingest/events.sqlite" \
  'SELECT source, kind, count(*) FROM events GROUP BY source, kind'
```

### Moving from a previous release

Stop the old listener before switching. Remove unused credentials and retire any public route unless you enable paired HTTPS access. Updating the manifest in this repository does not change an installed Slack app. Reinstall with the scopes needed for your chosen reply setting. See the [macOS supervisor instructions](ops/README.md) for the release staging change.

## Offline verification

The web app uses deterministic simulation testing. Install Chromium once with `npx playwright install --only-shell chromium`. After installation, the following replays run offline.

```sh
npm test -- messages grouping ingestion github github-organizations aws aws-profiles notion local-ingestion providers slack-replies pairing
npm run simulate:web
```

The first command replays deliveries through SQLite and the local API. It checks duplicate submissions, timer cancellation, deadlines and restart recovery. The GitHub and AWS scenarios exercise organization and region discovery, pagination, conditional requests, rate limiting, access denial, write failures and recovery using scripted CLI responses. The Notion simulation covers nested text, pagination, rate limits, failed writes and recovery with synthetic API responses. Scripted launcher results cover setup, sign-in, timeouts and concurrent refreshes. Simulated Slack and agent responses exercise in-place replies, timing, rate limits, redelivery and cancellation. The second builds the web app and runs Chromium with a virtual page clock. Browser requests go directly to the local Hono application inside the simulation. The runner compares observations from at least two replays of each seed. Set `PITESER_SIM_CAPTURE` to a directory to save screenshots from the synthetic browser run.

### Other repository checks

```sh
npm run demo
npm test
npm run check
```

The demo uses a loopback Socket Mode connection and a temporary database. The deterministic simulations replay Slack redelivery, Telegram rate limits and write failures, and release transitions on a virtual clock. The ingestion scenario uses fast-check to generate 32 schedules per seed with missing file fields, shuffled batches, disconnects, retries and lost acknowledgments. It checks both sources against the expected rows in SQLite. All fixtures are synthetic.

To reproduce a generated run, use the seed printed by the simulator.

```sh
PITESER_SIM_SEED=42 PITESER_SIM_REPLAYS=3 npm test -- ingestion
```

The runner compares observations across replays. The full check also runs type checking, lint, formatting and integration tests.

## Agent tools

[Configure scoped read tools and run a private investigation](docs/tools.md). Tool access is opt-in and independent of Slack replies. Use `npm run tools -- list` to inspect the configured grants without contacting any provider.

[Receive GitHub failures and CloudWatch alarms](docs/automation.md) from a trusted delivery process. Recording an event and starting an investigation are separate settings.

In the [offline workspace demo](http://127.0.0.1:4174/operations?tab=agents), run the example investigation, inspect the tool catalog and access simulator, and review a simulated retry. [Workspace guide](docs/tools.md#explore-the-workspace).
