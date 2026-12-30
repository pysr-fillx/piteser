# Project access for specialists

The paired app can include read-only evidence in a specialist chat, a task report or a Board delegation. This evidence goes to the selected model. The specialist can cite it in a report that Piteser and the owner can read. Regular Board invitations and tasks started in messaging channels receive no project evidence.

| Specialist          | Git scope                                                     | Optional AWS reads                               |
| ------------------- | ------------------------------------------------------------- | ------------------------------------------------ |
| CashMine Engineer   | Configured Cashmine-ai repositories                           | Regional CloudWatch metric alarm counts          |
| CashMine Maintainer | Configured Cashmine-ai repositories and scoped GitHub lookups | Regional alarm counts and the Coinbase Cup check |
| FillX Engineer      | Configured FillX-io repositories                              | Regional CloudWatch metric alarm counts          |

## Automatic Slack research

When [automatic Board research](../README.md#automatic-board-research) is enabled, the request text determines whether CashMine or FillX specialists should investigate. If no project is named, Piteser checks the source channel name. A general request goes to Planner and Reviewer when available. Display names cannot select a project or grant access. Piteser reads the reports and posts a short private conclusion.

The configured models see the Slack brief including resolved mentions. Project specialists can receive their own project’s read-only snapshot evidence. By default automatic research uses snapshots only. A separate [CashMine Maintainer setting](#cashmine-maintainer-verification) can enable live checks for private investigations. Automatic Board runs cannot fetch Slack report history, load a patch workspace, send a message or publish changes. With a current workspace reply grant the Slack inbox can acknowledge a general live investigation when it starts or answer a readiness check after it finishes.

For endpoint investigations and investigations from private Slack follow-ups, Piteser keeps the mention available for the actual answer. The coordinator returns a private Board conclusion and a separate reply for the owner to review by default. Only a completed run on the same pending request can update that suggestion. Sending, dismissing or replacing a draft invalidates earlier approvals. To include new information in an existing investigation, choose **Research** on your own text-only comment and review the team. The new run uses the brief and that comment. The Maintainer can repeat enabled live checks while the investigation is pending.

With **Direct replies to agents** enabled, a live, direct bot question can receive a research answer in its original Slack thread. The grant belongs to the paired owner, workspace and app. It covers only messages posted after opt-in. The Slack app needs permission to list joined channels and read the original thread. Shared channels, messages from people, indirect mentions and history recovery are outside this grant.

The automatic team gets the screened question and a limited set of facts from a single project's configured primary snapshots. These can include registered routes, response shapes, numeric query limits and source locations. Keyword hits alone cannot establish behavior. The host expands citations and a separate model call checks the proposed public text against the question and evidence. The inbox then rereads the original message, channel membership and permission before claiming one send. A failed check leaves the item for the owner. Repeated questions or answers and a sixth research attempt in the same thread within an hour also require review. A restart, revoked permission or manual rerun cannot resume an automatic send.

## Repository snapshots

Put `specialist-projects.json` in `PITESER_DATA_DIR` with mode `0600`, owned by the service user. The default directory is `~/.local/share/piteser/agent`. Restart the service when changing settings. The separate `projects.json` list for local Slack research does not grant specialist access.

```json
[
  {
    "repo": "Cashmine-ai/example",
    "path": "/srv/projects/example",
    "ref": "refs/remotes/origin/main"
  }
]
```

Use up to twelve trusted local Git checkouts with their own `.git` directory. Check each remote against its configured repository name. Keep the selected refs current outside the service. The reader resolves a commit for each run and skips local changes. It performs no checkout, network fetch or repository write.

The research model receives repository names, revisions, conventional directories, workflow paths and up to eight keyword hits with paths and line numbers. The reader omits source lines. Broad queries prioritize exact titles and schedules before sampling up to 64 files per revision. For scheduled jobs it can connect a single default Wrangler cron to a JavaScript or TypeScript Worker handler and a directly called local named export. Evidence shows the service, schedule, locations and recognizable delivery API. This static check cannot establish deployment or delivery.

For API questions the specialist can trace Fastify registrations, mounted prefixes, hooks, response schemas and inferred handler fields in committed TypeScript and JavaScript. It can also report evidence of a bearer header in the web client and authentication hook. The local parser never executes the project. The model sees structured facts, locations and coverage limits. Dynamic registrations, external plugins, withheld files and unresolved code can leave gaps. A missing match applies only to the routes inspected. A matching header does not establish live access or account eligibility.

An operator can add up to four reviewed snapshots across the twelve checkouts. For example, place an approved commit at `refs/piteser/reviewed/weekly` in the private local checkout and add `"reviewed": ["weekly"]` to its specialist project entry. Piteser labels the extra revision and keeps the primary one. An API investigation compares a named revision only when its hash matches a configured snapshot. The server never passes a sender’s revision to Git. Local Slack keyword research uses the primary snapshots only.

## Verify Slack delivery

In the combined Slack and web app, a paired owner can start a single-project Board delegation to check delivery of an approved report. An incoming mention, a chat, **Research projects**, a task or an ordinary discussion cannot trigger the lookup. Mixed teams skip it.

1. In **OAuth & Permissions → Bot Token Scopes**, add `channels:read` and `channels:history` for public channels, or `groups:read` and `groups:history` for private channels. Reinstall the app and invite Piteser to the channel. Use the existing bot settings. No user token or new event subscription is required. See [Slack channel history](https://docs.slack.dev/reference/methods/conversations.history/).
2. Create `slack-verification.json` in `PITESER_DATA_DIR`, owned by the service account with mode `0600`. Use the channel ID and the posting app's Slack bot ID from a known report. The example IDs below are placeholders. The fixed UTC offset is in minutes, so Bangkok uses 420. Restart the service after changing the file.

```json
[
  {
    "project": "cashmine",
    "channelId": "C123",
    "channel": "team-reports",
    "botId": "B456",
    "title": "Weekly analytics",
    "period": "previous_week",
    "offsetMinutes": 420
  }
]
```

3. In **Work → Board → Delegate**, choose specialists from the approved project (`cashmine` or `fillx`). Include the exact report title, one channel such as `#team-reports`, and one delivery day such as `2026-12-28` or `Mon Dec 28`. A date without a year uses the nearest occurrence to the original Board post. Missing or conflicting dates, channels or matching rules skip the check. Start a fresh delegation to check again.

With `previous_week`, the report's Slack fallback text must start with the title and the preceding Monday–Sunday dates, for example `Weekly analytics Mon 2026-12-21 to Sun 2026-12-27`. Omit `period` for a report identified by an exact first line or header. Use up to 32 rules in a 16 KiB file. Remove a rule and restart to revoke future checks.

Piteser checks channel membership and reads up to three pages of 100 messages for that local day. Only a unique matching original bot post with a validated Slack permalink gets a verified link. Replies, edited posts, forwards and file shares are excluded. A missing match, multiple matches, incomplete history, lost access and an unavailable API have separate outcomes. A post proves delivery on that day. It cannot establish that a scheduler ran.

The team receives the result, report identity and timing. The Board summary stores the receipt and link. Raw history, tokens and unrelated messages stay out of model input and Board storage. The check performs no sends and schedules no retries.

## Private patches

To enable a private Node project, put `specialist-workspaces.json` beside the project settings, owned by the service user with mode `0600`. Review every file for permission to share its contents with the selected model. Pin the exact commit of a configured primary or reviewed revision. This example uses a placeholder revision.

```json
[
  {
    "repo": "Cashmine-ai/example",
    "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "root": "jobs/digest",
    "files": ["schedule.mjs", "schedule.test.mjs"],
    "observations": [
      {
        "service": "example-digest",
        "date": "2026-01-05",
        "event": "manual delivery verified",
        "channel": "Slack"
      }
    ]
  }
]
```

Optional observations record prior operator confirmations. Only a matching service trace at the same repository and revision receives them. A manual receipt cannot prove that the scheduler ran. Use `deployment verified`, `schedule verified`, `manual delivery verified`, `scheduled delivery verified` or `scheduled delivery disabled`. A known next run can be recorded with `nextRun` in UTC.

The paired owner must approve the brief, team, model and files on each run. Only the first engineer on a single-project team can receive source. A change of revision fails closed. Choose 2–32 regular files under the root, at most 128 KiB each and 192 KiB total. Include a self-contained Node test named `*.test.*` or `*.spec.*`. JavaScript, TypeScript, JSON and `wrangler.jsonc` are supported. Common credential markers block sharing. Test files with those markers stay in the offline runner. This check cannot replace source review.

The service runs the original tests, asks for exact edits to the approved source, and checks the resulting copy. Original tests are append-only and configuration is read-only. A failed check or reduced test count allows one repair attempt. The private diff and engineer’s full report stay on the paired Board. Other agents receive the source location and host-computed results. A failed or untested patch still needs review. No file is written to the repository.

The runner needs a local Docker daemon at `/var/run/docker.sock` and a preloaded `node:24-slim` image. It uses temporary storage, no network or host mounts, and a fixed Node test command with a 20-second timeout. It cannot install dependencies, access service credentials or run deployment commands. If checks cannot run, the Board reports them as unavailable. Run `PITESER_TEST_DOCKER=1 node --test integration/isolated-check.ts` to verify a host.

## AWS

For an engineer that needs CloudWatch information, install the AWS CLI and configure a service-user profile. Store `specialist-aws.json` beside the repository settings with mode `0600`. Replace the example account, exact assumed role name and region with verified values. For a second engineer, use a separate `fillx-engineer` entry and its own profile.

```json
{
  "cashmine-engineer": {
    "profile": "cashmine-agent",
    "region": "ap-southeast-1",
    "accountId": "000000000000",
    "role": "ExampleReadOnlyRole"
  }
}
```

The host checks identity with `sts get-caller-identity` for an explicit AWS or CloudWatch request. A matching account and role allow a fixed `cloudwatch describe-alarms` query. Only regional metric alarm counts by state go to the model. Unverified identity, expired sign-in or missing permissions produce an unavailable result. Mixed-project delegations skip AWS reads. Models cannot choose a profile, issue CLI commands or change infrastructure.

For an authorized CashMine host check, the engineer should use AWS Systems Manager **StartSession**. Prefer its own live session if the account, role, region and target still match. Otherwise request a new session. This is guidance for the engineer’s handoff. The engineer connector never opens a shell. A report must identify any host checks still outstanding.

## CashMine Maintainer verification

To give the built-in CashMine Maintainer additional evidence, first configure a trusted `Cashmine-ai/cashmine` checkout in `specialist-projects.json`. Put `cashmine-maintainer.json` beside that file, owned by the service user with mode `0600`. Replace these example settings with verified values. Each source is optional.

```json
{
  "github": true,
  "privateResearch": false,
  "aws": {
    "profile": "cashmine-reader",
    "region": "ap-southeast-1",
    "accountId": "123456789012",
    "role": "ExampleReader",
    "cupInstanceId": "i-00000000000000000"
  }
}
```

- For GitHub, install `gh` for the service account. Use a read-only `PITESER_GITHUB_TOKEN` or that account’s existing GitHub CLI sign-in. The host checks up to three issue or pull request numbers, or searches up to five merged pull requests using known topics. It sends no free-form question to GitHub. For Coinbase payback questions it also checks the settlement policy at a specific commit on `main`. The model gets selected metadata, links and recognized policy facts. A policy example can explain total savings against standard fees, including the upfront discount and payback. The approved share applies to eligible commission received by CashMine.
- For regional metric alarm counts, configure the AWS CLI profile as above and explicitly request AWS or CloudWatch in a paired chat, task or delegation. Omit `cupInstanceId` to keep production settlement checks off.
- For the November 2026 Coinbase Champions Cup check, install the Session Manager plugin and provision the separately reviewed `cashmine-cup-check.sh` alongside the settings with mode `0600`. Keep it outside the repository. The host checks the account, assumed role, region and exact running instance before opening a new Session Manager session. Only the service user’s regular file matching the [reviewed digest](../packages/agent/src/maintainer-aws.ts) can run. The fixed, time-limited read-only transaction takes no request parameters. It returns aggregate approval, settlement, credit and claim information. No shell, host identifiers, raw output or member records go to the model. A recorded credit alone cannot establish delivery.

Restart the service after changing settings. Review the configured sources under **Agents**. Use a paired specialist chat, task or CashMine-only research delegation. Set `privateResearch` to `true` to also allow GitHub, requested CloudWatch counts and Cup checks in screened, pending private Slack investigations. Only the screened question, eligible earlier context and a selected owner clarification can select a check. Mixed teams, patch runs, delivery workflows and direct automatic Slack answers cannot use those checks. Review the suggested reply before sending.

Open **What was checked** to see timestamps, GitHub references and any partial or unavailable results. If credentials expire, the private check changes or the results disagree, treat that verification as unresolved. Other sources can still answer their part. Remove the settings file and restart to disable the Maintainer’s live access.

## Delivery and recovery

Board creation and the start of a delegated run commit together. Each turn consumes a journal receipt. Piteser verifies each bot snapshot before the run and again before that turn. If a specialist changes, a model fails or the service restarts, completed comments remain available and the owner can review the team before retrying. Reopening a handoff from chat or Slack returns to the same post. Deleting the post removes its private Board history separately from the original conversation.
