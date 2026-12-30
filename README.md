# Piteser

Piteser is a single-owner personal agent. One Node.js process serves an installable web app and accepts private messages from Slack and Telegram. It also brings direct Slack channel mentions to your briefing. Conversations, private discussions, tasks, saved memories and approvals follow you across devices. The server owns the model clients, credentials and SQLite database.

## Try the web app

Use Node.js 24 or 26 and npm at the repository root.

```sh
npm ci
npm run agent
```

Open [Piteser on this computer](http://127.0.0.1:47197). In another terminal, run `npm run pair`. Enter the one-time code in the app. This mode builds the PWA and starts the web channel only, so it can run without a Slack app or Telegram bot. Tasks and memory work without a model. Check your available providers with `npm run providers`.

For an installed iPhone app, first open your **HTTPS** site in Safari. Open the Page Menu beside the address, tap Share and, if needed, View More. Select Add to Home Screen, leave Open as Web App enabled and tap Add. Launch the icon and pair there. Choose **Enable notifications** or **Not now**. You can change this under Settings and send a test alert. [WebKit requires an installed Home Screen web app and a user gesture for Web Push on iOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

- A code lasts five minutes and allows six attempts. Issuing another invalidates the previous unused code. Each paired device gets a separate 30-day HTTP-only session.
- Disconnect a device in Settings or run `npm run unpair-all` on the server to revoke every session, subscription and outstanding code. Pairing commands must use the server’s data directory.
- The app checks for updates on launch, on return to the foreground and every five minutes while visible. Settings shows the build and **Check for updates**. **Update now** reloads the app and restores the active chat and drafts. **Later** keeps your current version open. No reinstall is needed.
- Only the app shell is available offline. Private API responses bypass the service worker cache. The app briefly uses tab-local storage to carry drafts through an explicit update. A failed shell download leaves the previous build usable.

## Operations

Open **Work** in the sidebar or follow a saved `/console` link. If the device needs pairing, enter the one-time code on that page. **Inspect work** on a briefing decision or Board discussion opens the matching record in place. Use Back and Forward to revisit linked records. **Back to chat** returns to your briefing or conversation with unsent text and files intact.

**Work** opens in **Kanban**. Switch to **Board** for private discussions and delegation or **Timeline** for the history of each item. **Automations** shows what triggered them. Follow an item into **Intake** for its source and routing, **Agents** for assignments, **Tools → Connections** for access checks or **Timeline → Event log** for model calls and delivery receipts. Review links open the exact request. **Review delivery** records whether you found an unconfirmed direct reply at its destination. It never sends another message.

Run `npm run demo:operations` for a separate local workspace with synthetic Slack threads, Telegram messages, scheduled checks and assignments. Pair with the address and code printed by that command. The **Demo** badge identifies simulated data. Press Ctrl+C to remove the temporary workspace.

See the [operations guide](docs/operations.md) for the architecture, sample requests, scope of each check and deterministic replay commands.

## Your private briefing

**Briefing** puts decisions and questions under **Needs you**. Unread results and work in progress appear alongside on wide screens and below on phones. Select a row to review it or start a private chat in the composer. Tap **+** to attach files, pick a model or open more tools. Use the sidebar to message an agent or find chats. Open **Settings** for updates and [per-device quiet hours and morning digests](docs/notifications.md).

- **Inbox** ranks decisions and shows why each one needs you. Uncertain Slack deliveries stay first. Snooze an ordinary decision, check **Following up** for work in progress or open **Handled** for recent outcomes. **Review mention → Agent discussion** shows private findings. A Slack acknowledgment can leave an investigation waiting for review. [Review work, approvals and receipts](docs/review.md).
- **Since you left** opens unread answers and Board results on any paired device. Reading a result leaves decisions open. Search the text of private chats from the sidebar, quote a match into the original chat, or queue one editable text follow-up during a reply. [Resume private work](docs/private-chats.md).
- **Projects** groups the team, chats, tasks, decisions, Board work and reusable briefs for CashMine, FillX, NEP2 and Fanvo. Choose the project before you begin a chat to include its brief and keep personal memory off. [Set up a project](docs/projects.md).
- **Automations → Workflows** lets you save a Board brief, collect answers across devices and review the recipients before starting. **Schedules** can automatically run private research at a local time or after a matching event. Workflows with required inputs or live checks wait in Inbox. [Create workflows and schedules](docs/workflows.md).
- **Timeline** shows active runs, available slots, outcomes, model calls and reported usage. Open a run to inspect its source. **Tools → Tasks** lets you link prerequisites and review reports. [Trace runs and inspect private patches](docs/review.md#trace-a-run).
- **Inbox → Channel activity** keeps Slack and Telegram bot exchanges separate from web chats. Filter or search history and use **Discuss privately** to stage an editable excerpt. Sending the draft shares it with the selected model. Personal Telegram rooms and individual sends live in **Tools → Telegram · Scribe**.
- **Agents** shows assignments and model calls. Open **Manage agents** to review roles and knowledge. **Tools** collects tasks, memory, approvals, connected apps and files. Search either directory to see who can use a tool and when approval is required. Browsing grants no access.

## Models and replies

Open the model picker to search by model or provider. The filters group models by family, such as OpenAI or Anthropic. Search for `cod` or `codeo` to distinguish providers offering the same model. Select a star to add or remove a model and provider pair from **Favorites** in this browser.

Each private chat reopens with the model and provider used for its last message. If you choose a different model before sending, that choice stays with the chat in the current tab, including across reloads. New chats start with the last model you chose in this browser. If the selected model or provider is unavailable, choose another before sending. You can also assign a model to each discussion participant.

Replies format as they stream. When the answer finishes, HTTPS links become active and you can copy the original reply or an individual code block. Wide tables and code scroll horizontally inside the answer.

## Attachments

Use **Attach files** in a web chat, Board post or comment. You can attach up to four files totaling 16 MiB. A chat sends selected files to the chosen model for that turn. Starting a Board discussion shares the selected post’s or comment’s files with each participant. Changing models does not reattach earlier files. Normal replies and conversation history may quote their contents.

Open **Channel files** for Slack and Telegram bot DMs or **Telegram · Scribe** for approved personal rooms. These files and captions stay out of model requests. Review each outgoing file, caption and destination in the paired app. See [supported formats, optional Slack scopes and delivery checks](docs/attachments.md).

## Agents and assignments

Piteser coordinates your team. Planner and Reviewer are starter specialists. In **Agents → Manage agents**, choose each bot’s role, provider and model, or add a specialist with a unique one-word name. Piteser’s name and coordinator identity are permanent. Start a new chat to switch bots. A specialist receives its role and recent messages from that chat. It has no access to saved memories, the task list, other chats or approval requests.

Assigning an open task changes its owner. Running it asks the assigned specialist for one report based on its role, the task title and any configured project evidence in the paired app. Piteser saves the report in **Tasks**, where you can review it, reassign the task or mark it done. Stop active work before changing the task. A failed or interrupted run requires an explicit retry. Each task keeps its latest run and up to three previous reports or attempts with the original specialist and model.

## Delegating project work

In the paired app, open **Work → Board → Delegate**. Write a brief or use **Delegate** on a post with text. You can also ask Piteser for a team review in private chat, then choose **Review team**. From a Slack mention, **Delegate on Board** opens an editable copy of the request. For manual handoffs, the team sees the title and brief you approve. When [automatic research](#automatic-board-research) has started, **Open on Board** takes you to that same post. An unsent Slack reply stays in its editor.

1. Review Piteser’s picks and each model. Choose up to three specialists in working order. For a CashMine investigation, the engineer traces the behavior and the maintainer reviews the findings. FillX work goes to FillX Engineer.
2. Choose **Start delegation** for research. Specialists see the brief and prior reports from the same project in this run. For a private code change, put the project engineer first and keep the team on one project. When a workspace is available, open **Review private patch**, review the model, commit and files, then select **Allow these files for this run** and **Start patch and tests**.
3. Choose **View summary** for Piteser’s decision. Each agent leads with one short takeaway. Open **Show details** on the engineer’s comment for evidence, test counts and **Download patch** when available. The engineer’s source review stays private to you. The team receives a summary of the checks.
4. **Stop** preserves completed replies. A retry needs fresh approval. The Board cannot apply the patch to your repository, publish, deploy or send a message. Those steps require a separate decision.

The server adds the three project specialists once and keeps owner edits and deletions across restarts. A user-created bot with the same handle receives no project access. Use **Agents** to check configured repositories and models. See [project access and host checks](docs/project-delegation.md) for setup and limits.

For a configured report, use **Workflows → Weekly delivery check** to pick the report, channel and local date. For a one-off check on Board, include the report title, `#channel` and delivery date in a single-project delegation. For example, ask “Did Weekly analytics arrive in #team-reports on 2026-12-28?” Open **View summary** and follow **Verified in #team-reports** to the original post. **Show details** gives the sender and time. See [Slack verification setup](docs/project-delegation.md#verify-slack-delivery) for the optional scopes and approved reports.

## Private discussions

In the paired web app, open **Work → Board** and choose **New post**. Add a title and either a body or a file, then choose **Publish post**. You can comment, reply, vote and clear a vote without configuring a model.

1. Choose **Discuss** on the post or **Agents** on a comment. In **Invite agents**, give each participant a distinct name, perspective and available model. Two participants can use the same model with different roles.
2. Select one to four participants and one or two rounds. **Start discussion** lets them reply in order. Each start allows at most six model calls. With four participants and two rounds, all four speak once and the first two speak again.
3. You can comment or vote while a reply is in progress. **Stop** keeps completed replies and discards the unfinished one. Each branch supports 64 levels of replies. If a round would exceed that limit, choose an earlier comment or the post. Delete a post while idle to remove its comments and run details.

Outside quiet hours, devices with notifications enabled can receive a generic alert when the exchange completes. Tap it to open the unread result, choose among several results or return to Board if all are read. Individual turns, stopped exchanges and failures stay silent. The alert omits titles, participants, replies and record IDs.

Agent comments show one short sentence. Choose **Show details** to read a longer response, including older reports. Your own comments are shown in full.

To research a clarification, select **Research** on your own text-only comment. Check the team and the exact comment before you start. Specialists receive the original brief, your selected comment and read-only project evidence. Other comments and attachments stay out. If enabled, the CashMine Maintainer can repeat [private GitHub and Coinbase Cup checks](docs/project-delegation.md#cashmine-maintainer-verification). Private Slack investigations can also check CloudWatch counts on explicit request when configured. Slack delivery checks and patches stay off for clarifications. **Agents** still starts an ordinary conversation without project access.

Each selected provider receives its participant's instructions, the post, the chosen comment, earlier replies in the exchange and recent discussion comments from that post. Delegated reports remain outside ordinary discussion rounds. Discussion participants have no access to personal task or memory context, other conversations or connected apps. Their output is saved as comment text and cannot trigger an action. Only paired devices can open the board. Starting a discussion sends its content to the providers you select.

## Run the channels together

Run `npm run init` once to create a mode-0600 `.env` from the [settings template](.env.example). Set `PITESER_WEB_PORT=47197` to serve the PWA alongside either or both chat channels. Build with `npm run build`, then `npm start`. Stop the web-only process before starting the combined app against the same directory.

**Settings → Channels** shows which adapters are enabled in the process serving this app. Web-only mode leaves both adapters disabled. Send `ping` from the configured owner account to confirm live delivery.

### Slack

1. Use [setup.html](setup.html) or [Slack app settings](https://api.slack.com/apps) to create an app from [manifest.json](manifest.json). Give the app-level token `connections:write`. Install the bot scopes `app_mentions:read`, `chat:write` and `im:history`.
2. Set `SLACK_TEAM_ID` to the workspace ID, `SLACK_OWNER_ID` to your human member ID, `SLACK_APP_ID` to the app ID, `SLACK_BOT_TOKEN` to the installed bot token and `SLACK_APP_TOKEN` to the app-level token.
3. Run `npm run doctor` to verify Slack access. After starting the app, open the Piteser Slack app’s **Messages** tab and send `ping`. Look for a `Pong!` reply in the thread. A separate development app avoids competing [Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/) listeners.

Only your configured account can use private DMs and commands. Your own plain `@Piteser ping` or `@Piteser help` in a channel still gets a static check in the thread.

#### Review channel mentions

1. Invite Piteser to the Slack channel. When a teammate or their agent tags the bot, Slack can deliver an [app_mention event](https://docs.slack.dev/reference/events/app_mention/). This works for new events in the configured workspace. The inbox never backfills old mentions from channel history.
2. In the paired app, open **Inbox → Review mention**. Check the sender, channel and message. Slack IDs identify the sender and destination when names are unavailable. **Dismiss** closes the request without posting. It remains in **Inbox → Channel activity → Slack**.
3. To respond, type in **Reply to Slack**, select **Review reply**, verify the channel and exact text, then choose **Send to Slack**. Everyone in that channel can read the reply in the original thread. If delivery is uncertain, inspect the original thread and use [**I checked Slack**](docs/slack-assessments.md) to record what you found. Your observation stays separate from delivery confirmation. Piteser never automatically repeats an uncertain send.
4. Optional — open **Automatic replies** on a mention to authorize fixed replies to future plain `ping` and `help` checks from that sender in that channel. Review both templates before enabling. The limit is one template attempt per thread, even across agents and restarts. Turn a rule off in **Inbox → Channel activity → Automatic replies**.

Automatic replies start off for teammates and agents. A channel tag never creates a chat, task or memory. Opted-in notifications open the briefing without including the message, sender or channel.

To show names on both saved and new mentions, give the bot optional `users:read`, `channels:read` (public channels) and `groups:read` (private channels) scopes and reinstall the app. Piteser reads display names for up to 16 distinct tagged users per message. It shows unresolved tags as **@teammate**. Search **Inbox → Channel activity** by name or ID. Directory updates leave the original message and reply approval unchanged.

#### Private Slack follow-ups

Direct mentions arrive through Socket Mode. **Inbox → Channel activity → Slack → Slack follow-ups** lets the paired owner also monitor every internal public or private channel the bot joins. This starts off. The bot needs `channels:read`, `channels:history`, `groups:read` and `groups:history` for both kinds of channel. Reinstall after changing scopes. The [membership list](https://docs.slack.dev/reference/methods/users.conversations/) determines which channels the bot can check. Slack Connect, DMs, archived channels and channels outside the bot’s membership are excluded from this scan.

- **Enable follow-ups** starts from the time of consent. Every 90 seconds Piteser reads [recent history](https://docs.slack.dev/reference/methods/conversations.history/) and [replies](https://docs.slack.dev/reference/methods/conversations.replies/), giving live mentions 30 seconds to arrive first. Each channel resumes at its own saved position after an outage. Repeated delivery of a message creates a single request. Turn monitoring off in the same panel to cancel reads. Existing items remain available.
- Piteser looks for your Slack tag, its name in plain text, missed bot mentions and relevant replies in threads involving the bot. It discards unrelated channel traffic. Piteser looks for active threads among the last 14 days of parent messages, up to 600 messages or 10 pages. It also checks up to 24 older followed threads per channel. A reply in an older, untracked thread can be missed. The panel shows the last check, channel count and any read failure.
- **Review follow-up** explains the match. Screened earlier messages from the same sender can accompany a follow-up. A separate request or a project change can start new work inside the same thread. With automatic Board research and model decisions enabled, an eligible request can start private work. Informational updates can go directly to **Handled**, where you can still reply or delegate. **Every reply to an indirect or recovered message needs your approval**, even when automatic replies are enabled for live mentions.
- To recover a specific older request, a paired owner can use the `slack.recover` command with `channelId`, `threadTs`, `messageTs` and the current `slackMonitoring.expected` value. Use the parent timestamp for both timestamps for a top-level message. Monitoring must be enabled. The server rechecks membership and reads the message from Slack. The command accepts no text or sender and never resends a reply.

#### Automatic Board research

Set `PITESER_SLACK_AUTO_BOARD=1` in the combined Slack and web service and restart it. This enables private decisions for new mentions from people and bots. Leave it unset for manual handoffs. On upgrade, existing installations with automatic research enabled will send eligible mention text to the coordinator model for classification. To keep the previous local keyword rules and disable workspace replies, set `PITESER_SLACK_DECISIONS=0`.

The classifier receives the visible request with Slack user tags and URLs removed. For a follow-up it can receive screened earlier messages from the same sender and work item, up to 32 references and 4,000 characters. Missing, changed or conflicting context can put the request on hold for review. It gets no other history, personal memory, files or tools. Piteser checks that formatted sections agree with Slack’s fallback text. External channels, shared messages, unverified formatting and detected sensitive requests stay with the owner. A missing or invalid model result also goes to review.

**Inbox → Channel activity → Slack → Automatic replies → Enable workspace replies** authorizes fixed public answers to new mentions across internal channels. This setting starts off. It is separate from individual sender rules for `ping` and `help`. The same panel lets you revoke it. A new grant never authorizes older messages or an answer still waiting under a revoked grant.

| Request                                      | Private action                                             | With workspace replies enabled                                                                 |
| -------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Connection or capabilities                   | Check the current configuration                            | Give a short status                                                                            |
| Team readiness                               | Ask the project team to review responsibilities and limits | Answer in five points after the Board finishes successfully. Ask the owner to confirm any role |
| API investigation or recovered investigation | Research the brief and prepare an editable reply           | Wait for owner review                                                                          |
| Other live investigation                     | Start a private Board discussion                           | Acknowledge once the Board starts                                                              |
| Implementation                               | Prepare a private plan                                     | Wait for owner review                                                                          |
| Unclear, sensitive or consequential request  | Leave it for owner review                                  | Wait for owner review                                                                          |

The model chooses a category. The workspace and individual sender rules share a limit of one fixed reply attempt per thread, even after restarts or uncertain delivery. When a suggestion is available, **Use suggested reply** copies it to your editor. You can edit it before approving the exact text.

**Enable direct agent replies** is a separate, optional permission in the same panel. It starts off. With both permissions on, Piteser can answer new direct @Piteser questions from internal bots in every joined internal public or private channel. The reply appears in the original thread and everyone in that channel can read it. Turning off workspace replies also clears this permission.

For these questions, Piteser can send a checked, AI-written read-only answer with source references or ask for missing technical context. It can answer distinct follow-ups in the same thread, up to five research attempts per hour. Repeated questions or answers, uncertain delivery and failed checks go to review. Research replies to people, indirect mentions, recovered messages, changes, payouts, credentials and commitments still need the owner. See [how the checks work](docs/project-delegation.md#automatic-slack-research).

For API investigations and private follow-ups that need your approval, the team finishes its research before Piteser suggests an answer. Simple inline paths, HTTP routes, repository names and revisions can qualify for research when the Slack formatting matches the message. Review the findings in **Agent discussion**, then choose **Use suggested reply → Review reply → Send to Slack**. A new draft requires a fresh review. If the team cannot produce a usable draft, the reports stay available for a manual reply. A request for silence gets no suggestion.

Open **Inbox → Channel activity → Slack**, select the mention and expand **Agent discussion** for the private summary and specialist reports. The team models receive the brief with readable names. Project specialists can see read-only evidence from [configured Git snapshots](docs/project-delegation.md). For private CashMine investigations, the operator can also enable [live GitHub, CloudWatch and Coinbase Cup checks](docs/project-delegation.md#cashmine-maintainer-verification). **What was checked** shows which sources responded. Answers using these checks require your review. Automatic work skips Slack history, patch workspaces, attachments and personal context. Patches, publishing, deployment and commitments still require separate approval. **Dismiss** skips a queued request and **Stop** ends a running discussion. Existing inbox items are never reclassified.

#### Acknowledge and research a request

**Draft acknowledgment** fills an empty reply with editable text. Review and approve it before posting. Acknowledging a request does not commit you to implementing it. There is one successful reply per mention. For more public follow-up, open the Slack thread.

**Research projects** (or **Search repositories** on delegated mentions) checks local Git snapshots for the paired owner. You can start before replying, or reopen a sent request in **Inbox → Channel activity → Slack**. The report stays in **Inbox** after a reply until you select **Mark done**. Check the repository, commit, file, line and matching terms under **Evidence**. **Check again** searches the currently configured refs. It never resends an acknowledgment.

The decision is a recommendation. **Ready to implement** is reserved for a narrowly worded typo or spelling correction with one exact source match and a complete search. **Review first** means a likely source needs owner judgment. **Ask for details** means more evidence is needed. For a weekly notification migration, a similarly named daily job or a different destination is insufficient. Confirm the original sender and verify a replacement delivery before retiring the old one. These actions never modify a checkout, run a job, change a destination, or share the evidence with Slack or a model.

To enable research, put a `projects.json` file in the server's `PITESER_DATA_DIR` (default `~/.local/share/piteser/agent`). Use a file owned by the service user with mode `0600` and restart the service. For example, a checkout maintained outside Piteser could use this configuration.

```json
[
  {
    "repo": "example/dashboard",
    "path": "/srv/projects/dashboard",
    "ref": "refs/remotes/origin/main",
    "aliases": ["Product dashboard"]
  }
]
```

Use up to 12 trusted, absolute checkout paths with `/usr/bin/git` installed. The optional ref defaults to `HEAD`. Searches read committed files only and never fetch, so keep the refs current separately. The search favors quoted English feature or job titles, known topics, delivery methods and scheduling terms. It returns up to eight leads and reports incomplete coverage. A missing or invalid file disables new searches. Existing reports remain private to the paired workspace.

### Telegram

For your own Telegram account, see [Scribe’s setup and approval flow](docs/telegram.md). This optional TDLib client starts with every room closed. Approve individual rooms to read their messages and review each send in the paired app. Only the bot channel below accepts commands.

Set both `TELEGRAM_BOT_TOKEN` from BotFather and `TELEGRAM_OWNER_ID` to your positive numeric user ID. Leave both blank to disable Telegram. Use a dedicated bot with one [getUpdates](https://core.telegram.org/bots/api#getupdates) poller and no webhook. Send `/start` in a private chat. The sender and private chat must both match the owner. Forwarded messages and groups are ignored.

### Private message commands

Piteser receives owner DMs and sends replies in the original Slack thread. Ordinary text-only Slack DMs from the owner go to Piteser’s configured model. Slack and the Telegram bot share the explicit commands below. An initial slash is optional. Unknown slash commands are ignored. The Telegram bot ignores ordinary text. File captions never run commands.

| Message                                             | Effect                                     |
| --------------------------------------------------- | ------------------------------------------ |
| `ping`, `help`                                      | Check the connection or list commands      |
| `ask <prompt>`, `cod <prompt>`                      | Ask Codex                                  |
| `codeo <prompt>`, `claude <prompt>`                 | Ask the default Codeo model or Claude Code |
| `task <title>`, `tasks`, `done <id>`                | Create, list or complete tasks             |
| `bots`, `assign <id> <bot>`                         | List the team or change a task’s owner     |
| `delegate <bot> <work>`                             | Create and run a specialist task           |
| `work <id>`, `stop <id>`, `report <id>`             | Start or stop work, or read a report       |
| `remember <text>`, `memories [term]`, `forget <id>` | Manage saved context                       |
| `memory off`, `memory on`                           | Pause or resume automatic learning         |
| `github <query>`, `notion <title>`, `gmail <query>` | Propose a read-only search                 |
| `approvals`, `approve <id>`, `deny <id>`            | Review or resolve a proposal once          |

IDs accept a unique prefix of at least eight characters. Direct owner commands such as `task` apply immediately. A model proposal always requires a separate approval. No external search runs before you approve its stored query.

For example, DM `delegate Planner Plan a picnic for six`. Piteser replies with Planner’s report and a task ID. Use `report 12ab34cd` to read it again and `done 12ab34cd` after review, replacing the example ID with yours. To ask another specialist, use `assign 12ab34cd Reviewer` and `work 12ab34cd` before marking it done.

For a plain-language request such as “Ask Planner to draft a picnic plan”, Piteser proposes the exact instructions and recipient first. Review the proposal, then send `approve` or `deny` with the **approval** ID. If the recipient’s role or model has changed, request a new proposal.

## Personal memory

Piteser looks for relevant details across **all saved memories** in personal coordinator chats. Project chats keep personal memory off. A project definition can resurface months later, even if you saved many unrelated notes in the meantime. An in-process index ranks matching words, giving uncommon names more weight. A short follow-up can reuse the previous question’s topic. Up to two short communication preferences can carry across topics. The selected notes fit in 6,000 serialized characters. Matching uses words and may miss synonyms.

**Automatic memory** is enabled by default. Short, clear English and Thai statements such as “Harbor is our app”, “By event I mean an announcement for users” or “I prefer concise replies” can teach Piteser directly. Related statements in one clarification stay together. An explicit correction such as “By launch I mean a preview” can update an earlier automatic definition. Piteser flags recognized conflicts with saved definitions or preferences for [owner review](docs/private-chats.md#review-a-memory-change). The existing note stays in use while you decide.

- Automatic learning uses new text you send to Piteser from the paired app, your own Slack DMs or a private Telegram bot chat command such as `ask`. A successful ordinary reply and its learned note are saved together. The rules run locally without another model call or a scan of old chats.
- Board posts, specialist conversations, other people’s messages, files, bot output and model proposals are excluded. The rules skip mixed requests, marked quotes, and common sensitive or temporary details. They can miss unfamiliar wording or mistake an unmarked paste for your own words. Model-proposed saves still require approval.
- Tap **Saved to memory** under a reply to inspect or forget the note. **Tools → Memory** lets you search, edit, forget or pause learning across devices. Pausing keeps existing memories available. Deleting a conversation removes memories learned from it. Saved or edited notes survive, and forgetting a note leaves existing chat and review history intact.

### Review past chats

Open **Tools → Memory → Review past chats** to find facts in older private chats with Piteser in the paired app. The server checks your own completed text messages locally. It leaves project chats, Slack, Telegram, Board, specialist chats, files and assistant replies out of the suggestions. Nothing goes to a model during review. After you save a memory, it can be included in future replies just like other saved notes.

Suggestions start selected. Uncheck any you want to skip and save the rest together. **Cancel** leaves the batch unchanged. Saving dismisses unchecked items from that batch. For more than 100 suggestions, review another batch after saving, or clear the selection and use **Skip this batch**. A saved note appears under its original reply without changing the order of your chats.

Review respects pauses, existing saved definitions and previous reviews. It keeps the newest explicit definition or recognized language and reply-length preference. Older versions did not record whether each message was eligible, so review skips uncertain turns after the first change to automatic learning. If an edit or removal has no traceable source, review skips earlier messages to avoid suggesting a forgotten detail.

## Models and connected apps

[The TanStack AI adapters](packages/models/src/index.ts) use the following server-side profiles. Availability checks confirm local configuration. A live model call still depends on a valid login and upstream capacity.

| Route    | Configuration                                                                                                                                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cod`    | An authenticated [Codex CLI](https://developers.openai.com/codex/noninteractive/) at `~/.local/bin/cod` or `/usr/local/bin/cod`. Override with the absolute `PITESER_COD_BIN` path.                                                     |
| `codeo`  | The Eopay Responses API at `https://pool.eopay.xyz/v1`. Use `AIDLES_AI_POOL_KEY` or a private, owner-only key file at `~/.config/aidles-ai/pool.key` or `PITESER_POOL_KEY_FILE`. The app refreshes the model catalog in the background. |
| `claude` | [Claude Code](https://code.claude.com/docs/en/cli-reference) with bare, tool-free execution and the same pool credential. Set `PITESER_CLAUDE_BIN` to override the local executable.                                                    |

Override defaults with `PITESER_COD_MODEL`, `PITESER_CODEO_MODEL` and `PITESER_CLAUDE_MODEL`. The model picker also exposes other text model IDs advertised by the pool. The app calls the pool directly to avoid inheriting interactive wrapper permissions. CLI clients receive stdin in a temporary directory with a restricted environment. Their final answer arrives as one chunk. The Responses adapter streams text deltas.

In personal chats the selected provider receives your prompt, up to ten recent completed turns, relevant saved memories and up to 30 open tasks. It also receives the enabled Slack and Telegram flags from Settings and the names of available search services. Bot messaging gives the model no access to Slack workspace search, channel history or other DMs. The model cannot test live delivery. Forgetting a memory removes it from future memory context. Existing conversations or review records that mention it are independent. Connector results are displayed to the owner and excluded from automatic model context.

| Search                                                                                           | Server configuration and returned data                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [GitHub](https://docs.github.com/en/rest/search/search#search-issues-and-pull-requests)          | Public issues and pull requests work anonymously. Set `PITESER_GITHUB_TOKEN` for authorized repositories.                                                                                                       |
| [Notion](https://developers.notion.com/reference/post-search)                                    | Set `PITESER_NOTION_TOKEN` and share pages with the integration. Search by page or data source title.                                                                                                           |
| [Gmail](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list) | Use the `gmail.readonly` scope. Supply `PITESER_GMAIL_ACCESS_TOKEN` or set `PITESER_GMAIL_REFRESH_TOKEN`, `PITESER_GOOGLE_CLIENT_ID` and `PITESER_GOOGLE_CLIENT_SECRET`. Only subjects and senders are fetched. |

Each approved search returns up to five results. These connectors cannot send mail, publish comments or modify remote records. Keep all credentials outside Git and frontend builds.

## Architecture

For the proposed work automation system, see the [design principles and component contracts](docs/architecture.md) and [interactive system map](docs/factory-map.html). The diagram below describes the current application.

```mermaid
flowchart TD
  UI[Custom UI or iPhone PWA] -->|AG-UI and commands| Agent
  Slack -->|Owner DM| Inbox[Private message handler]
  Slack -->|Explicit channel tag| Mentions[Slack mention policy]
  UI -->|Review and rules| Mentions
  Mentions -->|Decision and delivery events| Store
  Mentions -->|Approved text or allowed check| Slack
  Mentions -->|Opted-in private research| Board
  Telegram --> Inbox
  Inbox --> Agent[Personal agent]
  Agent --> AI[TanStack AI]
  AI --> Cod[Codex]
  AI --> Claude[Claude Code]
  AI --> Pool[Codeo and other models]
  Agent --> Review[Approvals]
  Review --> Apps[GitHub · Notion · Gmail]
  Agent --> State[Tasks · Memory · Conversations]
  State --> Store[(SQLite)]
  Store -->|Scoped projections| Operations[Work and Automations]
  Operations --> Inspect[Intake · Agents · Tools · Activity]
  Review --> Store
  Agent -->|Board commands| Board[Private discussions]
  Board --> Store
  Store -->|Discussion started or reply posted| Coordinator[Discussion coordinator]
  Coordinator -->|One participant per turn| AI
  Coordinator -->|Turn claim and reply| Store
  Store -->|Committed changes| Events[Live updates and Web Push]
  Events --> UI
```

| Workspace                                       | Responsibility                                                                      |
| ----------------------------------------------- | ----------------------------------------------------------------------------------- |
| [apps/bot](apps/bot/src/main.ts)                | Start one process, connect optional adapters, serve the UI and shut down in order   |
| [apps/web](apps/web/src/main.tsx)               | React, TanStack Query, service worker, install and notification flows               |
| [packages/core](packages/core/src/contracts.ts) | Platform-independent commands and Zod schemas                                       |
| [packages/agent](packages/agent/src/index.ts)   | Run management, decisions, events, SQLite projections and read-only integrations    |
| [packages/models](packages/models/src/index.ts) | TanStack AI, Codex and Claude transports, Eopay model discovery                     |
| [packages/ag-ui](packages/ag-ui/src/index.ts)   | [AG-UI](https://docs.ag-ui.com/concepts/events) run input and streamed reply events |
| [packages/slack](packages/slack/src/router.ts)  | Validate Slack identity and maintain threaded delivery                              |
| [packages/x](packages/x/src/index.ts)           | Authorize product accounts and maintain private X delivery receipts                 |
| [packages/ui](packages/ui/src/index.tsx)        | Shared shadcn/ui and Radix components styled with Tailwind theme tokens             |

[The store](packages/agent/src/store.ts) commits a command receipt, event metadata and updated records in one transaction. Subscribers receive a revision after commit. Duplicate deliveries cannot repeat committed task changes or model calls. A plain reply such as a list can be redelivered after an interrupted transport acknowledgement. The journal omits message bodies and cannot reconstruct deleted content. Interrupted runs and claimed external lookups are recorded as failures on restart. Phones can disconnect during a run and reopen its result.

The [Slack inbox](packages/agent/src/mentions.ts) deduplicates events by delivery ID and by workspace, app, channel and message timestamp. Reply commands reference a specific version of an existing request. Only the server chooses the thread. The inbox records a claim before the network call, and a restart turns interrupted claims into uncertain deliveries. Automatic rules are scoped to the workspace, app, owner, channel, sender ID and sender kind. New grants exclude older posts even if Slack delivers them late.

Paired research commands commit `slack.research_requested`. The [research worker](packages/agent/src/research.ts) listens for that event, runs a bounded [local search](packages/agent/src/project-search.ts) and records completion or failure independently of reply delivery. Results are joined to the visible mention only in the owner snapshot. Closing a sent item checks both the reply revision and the research run ID.

With automatic research enabled, eligible mentions enqueue `slack.delegation_requested` with the inbox receipt. The [handoff worker](packages/agent/src/slack-handoffs.ts) runs one automatic delegation at a time. Claiming a queue item and starting its private post commit together. Manual and automatic handoffs share one post ID. A restart resumes unclaimed work only.

The [discussion coordinator](packages/agent/src/board.ts) subscribes to committed `discussion.started` and `discussion.reply_posted` events. It checks the run ID and turn number, then records a unique `discussion.turn_claimed` receipt and advances the cursor before calling one model. A duplicate or late event cannot claim the same turn again. Committing the reply wakes the next participant. A stop, failure or restart ends the exchange. Only an explicit new start can schedule more replies.

To add a messaging platform, implement [the channel interface](apps/bot/src/channels/handler.ts), authenticate the owner and translate a private message into stable account, conversation and delivery IDs. Register its source in the shared schema and start the adapter in the host. No changes to model selection, approval handling or storage are needed.

A paired custom client can `POST /api/agent` using `runInput` and consume `readReply` from `@piteser/ag-ui`. Submit typed mutations, including [board commands](packages/core/src/board.ts), to `POST /api/commands`. Read summaries from `GET /api/state`, open individual records with `GET /api/threads/<id>` or `GET /api/discussions/<id>`, and subscribe to `GET /api/events` for revision changes. The server reconstructs context from its own state. Mutations require the matching Origin and a paired cookie.

## Automatic X announcements

Piteser can write and publish one English post about a new customer-facing feature or fix after CashMine or FillX reaches production. It checks the GitHub Release against the production jobs, writes from screened release notes and checks the draft against those notes before publishing. CashMine posts only from [@CashMineio](https://x.com/CashMineio) and FillX only from [@Fillx_Official](https://x.com/Fillx_Official). The automation starts off.

Follow release outcomes in **Automations**, **Work** and **Activity**. See [X announcements](docs/x-announcements.md) to preview the latest verified release without posting, connect the accounts, enable the monitor or check delivery receipts.

## Development and release

```sh
npm run check
npm run demo
npm run build
npx playwright install --only-shell chromium webkit
npm run test:browser
node --test e2e/combined.ts
```

Husky runs `npm run check` before commits. It checks strict TypeScript with tsrs, runs type-aware Oxlint and Oxfmt, replays deterministic simulations (`npm test`) and runs boundary checks (`npm run test:integration`). Use `npm run format` to apply formatting. Browser and combined-channel tests use isolated databases and synthetic providers.

Follow the [installed iOS PWA checks](e2e/ios/README.md) to test the Home Screen app on iPhone and iPhone Duo simulators.

[CI](.github/workflows/ci.yml) checks Node 24 and 26, builds the PWA and exercises Chromium, WebKit, the production install and dependency audit. The [deployment guide](ops/README.md) covers the macOS supervisor, HTTPS origin, automatic updates, health checks and rollback.
