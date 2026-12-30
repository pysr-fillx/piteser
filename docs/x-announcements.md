# Announce production releases on X

Piteser can automatically write and publish one English post for each new customer-facing release of CashMine or the FillX web terminal. CashMine posts only from [@CashMineio](https://x.com/CashMineio) and FillX only from [@Fillx_Official](https://x.com/Fillx_Official). Each product needs its own authorization. Publishing starts off. The preview command shows the intended account without connecting to X.

## Preview a release

1. In the private service environment, set `PITESER_X_CASHMINE_GITHUB_TOKEN` and/or `PITESER_X_FILLX_GITHUB_TOKEN` for the repositories below. Give each token read access to **Actions** and **Contents** for its repository. Alternatively, set `PITESER_X_GH_BIN` to the absolute path of a GitHub CLI already authenticated as the service user. The monitor runs fixed `gh api` GET requests. A project token takes precedence. The chat search connector is separate.
2. The writer and reviewer use the default model of `PITESER_X_PROVIDER`. It defaults to `cod`. Choose `codeo` or `claude` to use another [configured provider](../README.md#models-and-replies). The provider will receive screened excerpts from private release notes. Choose a provider authorized to process them.
3. From the Piteser checkout with these settings in the environment or private `.env`, run the previews. They read GitHub and use the model. They never call X, save a draft or mark a release delivered.

```sh
npm run x:preview -- cashmine
npm run x:preview -- fillx
```

For the [macOS service](../ops/README.md), run the commands as the service account from the active Piteser release. Use the same private environment and `PITESER_DATA_DIR` as the running listener. For example, to preview CashMine using the installed configuration, run

```sh
cd "$HOME/.local/share/piteser"
cd "releases/$(node -p 'require("./current.json").sha')"
node --env-file="$HOME/.config/piteser/slack.env" apps/bot/src/announcements/cli.ts preview cashmine
```

The direct command also accepts `connect`, `status` and `disconnect` in place of `preview`.

## Connect and enable

1. In the [X Developer Console](https://console.x.com/), configure a public OAuth 2.0 client with read and write access and the exact callback `http://127.0.0.1:47207/x/callback`. Check the app's API access and credits. The [authorization flow](https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token) uses PKCE and requests `tweet.read`, `tweet.write`, `users.read` and `offline.access`.
2. Replace `CLIENT_ID` with the public OAuth client ID. Run one command at a time and open its short-lived authorization link on the same computer. Sign in as `@CashMineio` for `cashmine` and `@Fillx_Official` for `fillx`. Each connection authorizes future automatic public posts about that product. A different handle cannot replace a saved connection. Piteser checks both the account ID and the required handle again before posting. Never enter a password, token, client secret or callback URL in chat.

```sh
npm run x:connect -- cashmine CLIENT_ID
npm run x:connect -- fillx CLIENT_ID
npm run x:status
```

3. Set `PITESER_X_ANNOUNCEMENTS=1` in the service environment and restart the combined app (`npm start`). On the managed host, follow the [service restart instructions](../ops/README.md#check-and-recover). No supervisor upgrade or changes to either product's release workflow are needed. The web-only app, pairing, doctor and preview never start the publisher.

Use a single service instance for these accounts. Keep the service data directory private. Its mode-0600 `x-announcements.sqlite` holds the account grants, rotating refresh tokens and delivery receipts outside the chat database. Include it in protected backups and preserve it when moving the service.

## Which releases qualify

Piteser checks GitHub every two minutes. It considers only the newest production release run per product, with publication after that account was connected. It never catches up an older release behind a newer run. Both the release and its tag must match the successful production run. Drafts, prereleases, staging, manual builds, ordinary pushes and checks from a different repository cannot trigger a post.

| Product                                                              | Required production evidence                                                                                                                            |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [CashMine](https://github.com/Cashmine-ai/cashmine/releases)         | The dashboard deployed to Cloudflare Pages and the backend's `verify-rollout` job reached `Published release API is ready` for the same tag and commit. |
| [FillX](https://github.com/FillX-io/fillx-trading-terminal/releases) | The production workflow's `verify-production` job completed `Record verified deploy baseline`. A no-op run skips this job.                              |

The reader checks [workflow runs](https://docs.github.com/en/rest/actions/workflow-runs), [jobs for that attempt](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt), the [published release](https://docs.github.com/en/rest/releases/releases#get-a-release-by-tag-name) and the [tag](https://docs.github.com/en/rest/git/refs#get-a-reference). A renamed job or recreated workflow can stop announcements until the identifiers in [the production verifier](../packages/agent/src/releases/github.ts) are updated.

Write three to six short bullets under `## Highlights` in the existing GitHub Release. Describe what customers can do and keep necessary limits with each change. Put operational details under separate headings. Older releases can use `## Changes`, `## What's Changed` or opening prose. Keep every eligible sentence suitable for publication. Automated screening and model review can miss sensitive details or misinterpret a change.

The model gets only the product name and selected notes. A separate request checks the proposed text for accuracy and suitability. Chat history, Board work, Slack notices, commit titles and credentials stay out. Posts with links, mentions, unsupported numbers or excessive [weighted length](https://docs.x.com/fundamentals/counting-characters) are rejected. A release with no suitable post is marked skipped. Piteser rechecks the release and authorization before calling [Create Post](https://docs.x.com/x-api/posts/create-post).

## Follow announcements in Operations

After the first receipt, open **Automations** on a paired device and select **CashMine releases on X** or **FillX releases on X**. Each row opens the same outcome in **Work** and **Activity**. Filter either view by **Production release**. A confirmed post is completed, a rejection is failed and an uncertain send stays blocked. Skips and duplicate copy appear as cancelled with a reason. These views show history only. They cannot start the monitor, authorize an account or retry a send.

The Operations journal keeps the product, release ID, tag, attempt time and outcome. Release notes, drafted text, account credentials, post links and private provider responses stay out of those views. The [announcement worker](../packages/agent/src/announcements.ts) reads the private receipts again on restart to recover missing history without publishing again.

## Check delivery or turn it off

```sh
npm run x:status
npm run x:disconnect -- cashmine
npm run x:disconnect -- fillx
```

Status shows the local configuration, last check per account and the 20 most recent receipts, including links for confirmed posts. Piteser records the release ID, tag, commit and a fingerprint of the post before publishing. This prevents duplicate sends after a restart or rerun. A rejected request records the HTTP status. A timeout, interrupted send or unreadable success stays **unknown**. Check the timeline before any manual action. Piteser never automatically repeats a claimed send. A failure here cannot interrupt either product's deployment.

Before a send is claimed, temporary failures are retried with increasing delays up to one hour. A rejected OAuth grant or a different account pauses just that product. Reconnect the intended account to enable future releases.

Disconnecting removes the local grant for future posts and keeps delivery history. A request already sent to X may finish. Revoke app access in [X settings](https://x.com/settings/connected_apps) to remove the remote grant. To stop both monitors, clear `PITESER_X_ANNOUNCEMENTS` and restart the service.
