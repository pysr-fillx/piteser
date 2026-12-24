# Piteser

Piteser is a personal Slack bot for one owner in one workspace. It uses the Slack Bolt SDK with an outbound Socket Mode connection. It needs no inbound web server.

| Your message | Threaded reply                          |
| ------------ | --------------------------------------- |
| `ping`       | Pong! Slack is connected.               |
| `help`       | Send ping to test the Slack connection. |

Send the bot a DM or mention it at the start of a message in a channel it has joined. Other members can see and message the app. Only the configured owner can trigger replies. Channel replies are visible to the channel.

## Develop offline

Use Node.js 24 with npm. Node runs the TypeScript source directly without a build step. The demo runs the real Bolt client against a local WebSocket and a simulated Slack API. Neither the demo nor the tests need Slack credentials.

```sh
npm ci
npm run check
npm run demo
```

`npm ci` installs a Husky pre-commit hook that runs `npm run check`. The same command runs in CI. It checks strict TypeScript with tsrs, runs type-aware Oxlint and Oxfmt in check mode, then runs the offline tests. Use `npm run format` to apply formatting or `npm test` to run just the tests. CI and deployment use `npm ci --ignore-scripts` to skip hook installation.

## Workspaces

Run npm commands at the repository root. One lockfile covers all workspaces. The Slack connector now exports its API from `@piteser/slack`. Zod validates the environment and incoming event envelopes.

| Workspace                                     | Responsibility                                                          |
| --------------------------------------------- | ----------------------------------------------------------------------- |
| [@piteser/bot](apps/bot/src/main.ts)          | Start the listener, check the installation and handle shutdown.         |
| [@piteser/core](packages/core/src/index.ts)   | Handle commands using plain text, independent of Slack and Node.js.     |
| [@piteser/slack](packages/slack/src/index.ts) | Authenticate with Slack, normalize events and deliver threaded replies. |

The core workspace gets a second type check without Node.js or browser globals so future clients can reuse the same command logic. The planned TanStack app belongs in `apps/web`, the AG-UI adapter in `packages/ag-ui` and shared components in `packages/ui`. Keep the Slack SDK and tokens on the server.

[The router](packages/slack/src/router.ts) checks the workspace, app, bot identity, owner, event type and original reply destination. It ignores edits and bot messages. It suppresses active events and the last 1,000 completed event IDs in memory. A restart clears this cache. Use durable deduplication before adding commands with external side effects.

## Connect a separate development app

Use a dedicated Slack app for development. Two processes listening with the same app token can split events between them.

1. Open [setup.html](setup.html) locally or use [Slack app settings](https://api.slack.com/apps) to create an app from [manifest.json](manifest.json). Choose the intended workspace.
2. Create an app-level token with only `connections:write`. Install the app to the workspace. Its bot scopes are `app_mentions:read`, `chat:write` and `im:history`. Reinstall after changing scopes.
3. Run `npm run init` to create a private `.env`. Fill in the five values from the table. Keep this file out of Git, logs, screenshots and chat.
4. Run `npm run doctor` to verify the workspace and bot. Run `npm start`, DM the bot `ping` and open the thread. Stop it with Ctrl+C.

| Setting           | Source                                                       |
| ----------------- | ------------------------------------------------------------ |
| `SLACK_TEAM_ID`   | The workspace ID starting with T in the Slack web client URL |
| `SLACK_OWNER_ID`  | Your Slack profile → More → Copy member ID                   |
| `SLACK_APP_ID`    | Slack app settings → Basic Information                       |
| `SLACK_BOT_TOKEN` | Bot User OAuth Token from OAuth & Permissions                |
| `SLACK_APP_TOKEN` | App-level token from Basic Information                       |

## Continuous integration

[GitHub Actions](.github/workflows/ci.yml) tests pull requests and pushes to `main` on Linux with Node.js 24 and 26. Node.js 24 also runs the CLI tests after a production-only install and checks production dependencies for high-severity advisories. Pull requests and manual runs include macOS 27 on arm64. The workflow uses read-only repository permissions and synthetic Slack events. Runtime credentials stay on the deployment host.

## Continuous deployment

Merge a change into `main` to release it. The deployment host checks the exact commit against the successful push workflow every two minutes. Before switching, it runs the full offline suite on macOS, validates the launchd configuration, installs production dependencies and checks Slack access. A failed Socket Mode startup restores the preceding release.

See the [deployment guide](ops/README.md) for setup, health checks, rollback and supervisor upgrades. The deployment host runs the bot with its own private configuration. Keep the development checkout free of production tokens.
