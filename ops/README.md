# Piteser on macOS

A system LaunchDaemon runs the supervisor as a non-admin service user, even when nobody is logged in. That account owns the app, configuration and release state. The supervisor checks GitHub and npm over HTTPS. The agent connects to the configured messaging and model providers. Its optional HTTP listener binds only to loopback.

## How a change reaches the agent and PWA

1. Open a pull request. GitHub Actions runs the offline test suite on macOS and Linux and checks production dependencies. A PR, a manual workflow run or a failed build cannot promote code.
2. Merge into `main`. The resulting push gets its own CI run. Anyone allowed to change `main` is trusted to run application code under the service account, including access to its bot credentials. Restrict write access accordingly.
3. The supervisor checks the tip of `main` over Git HTTPS every 45 seconds while idle. For a new commit it checks the successful [workflow run](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow) against the repository ID, workflow ID, event, branch and SHA. The IDs in [releases.mts](releases.mts) pin this repository and workflow. A fork or recreated workflow requires an explicit host-side configuration update.
4. A short-lived `--prepare` worker uses macOS application scheduling. After the main push passes CI, it verifies the checkout SHA and makes a disposable build copy. It installs the bot’s production dependencies in the clean checkout while the copy installs development dependencies. Both use the lockfile with lifecycle scripts disabled and a build home without Slack variables. [Native staging](check-macos.sh) builds the paired PWA, replays simulations and runs integrations before validating launchd. The worker moves just `apps/web/dist` into the runtime after both paths pass. It checks Slack’s `auth.test` and verifies the branch tip again before the supervisor switches listeners.
5. The supervisor stops the old listener before starting the new one. It writes `current.json` atomically after the Slack Socket Mode handshake and a short stability check. If startup fails, it restores the old release and skips the failed SHA until the next push or supervisor restart. It retains the current and previous releases after a successful switch.

Expect a brief interruption during a switch. Committed commands survive the switch. In-flight model requests stop on shutdown. The next startup marks incomplete work as failed. A GitHub Actions success means a commit is eligible. Check the host to confirm an actual deployment. The runtime supervisor and launchd configuration are managed separately from app releases.

Existing supervisors can still launch and check releases through [src/main.js](../src/main.js). The TypeScript migration needs no host change to deploy the app. When upgrading the supervisor itself from `service.mjs` to `service.mts`, copy both new files and regenerate the plist. After verifying the new supervisor with `--prepare`, unload the old job, install the updated plist and bootstrap it as described below.

The [CLI](../apps/bot/src/main.ts) loads only the selected command. The supervisor's `--doctor` process uses the same [Slack installation check](../packages/slack/src/installation.ts) as the listener and Tools dashboard. It can verify the workspace without loading Socket Mode, SQLite, model providers or Telegram. The [listener](../apps/bot/src/listener.ts) still has to connect and report readiness before promotion.

## Release timing

The target is one to two minutes. Measure CI from workflow creation through the last completed job, including runner queues. Measure deployment from the push to `main` through `connectedAt` for its SHA in `current.json`. Check the public build and Work link after that. Runner capacity, dependency downloads and retries can extend either interval.

- [CI](../.github/workflows/ci.yml) always runs two Linux Node jobs. PRs and manual runs also run three [macOS 26 Intel jobs](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) and all 15 [Playwright shards](https://playwright.dev/docs/test-sharding). Twelve WebKit shards and three Chromium shards each use four workers. Every journey gets a separate listener, database and copy of the web build. Keeping the build and simulations on separate runners from the integration checks avoids contention while the CLI and listener start.
- On the first push run for a squash merge, [Verify browser results for main](browser-results.mts) looks up the merged PR and its latest CI run. Each browser step records the [PR merge commit](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request) it checked out. The verifier requires a successful first attempt in this repository within six hours, all 15 successful steps on one commit, the same base and PR head, and the exact Git tree now on `main`. It reads GitHub metadata only. The job summary links to the reused run or explains why all shards will run again.
- Direct pushes, forks, changed trees, missing results, API errors and full workflow reruns run all shards. Use **Re-run all jobs** on the main push to force a fresh run. Keep the matrix and browser step name in sync with [the verifier](browser-results.mts) when changing the workflow. Run `npm test -- browser-results release` to replay verification, fallback, promotion and rollback. The supervisor still requires successful push CI and runs its own native checks before every switch.
- [Browser setup](check-browser.sh) uses the locked Playwright CLI on Ubuntu 24.04. Chromium downloads its headless shell during the build and uses the runner’s system libraries. WebKit pulls the pinned [Playwright image](https://playwright.dev/docs/docker) during dependency installation and the build. Keep the image version and digest in sync with the lockfile. WebKit needs Docker’s default bridge to report an online connection. Both paths keep temporary profiles and SQLite fixtures in memory and use synthetic providers on loopback.
- To reproduce a shard on Ubuntu with Node 24, use `bash ops/check-browser.sh chromium 1/3` or `bash ops/check-browser.sh webkit 1/12`. WebKit requires Docker. With local browsers installed, build once and run `npm run test:browser -- --project=webkit --fully-parallel --workers=4 --shard=1/12`. Substitute the project and shard number from the failed job. A five-minute timeout fails a hung job.
- Both Linux Node jobs run `npm run check:source` for types, lint and formatting. Both Linux runners and the arm64 deployment host run [all groups](check-app.sh) together with three simulation shards.
- Hosted Macs split four simulation shards across two jobs. To reproduce the build job, install both the web and bot workspaces with development dependencies and run `bash ops/check-macos.sh ci-build` for the build and shards 3/4 and 4/4. With the bot’s production dependencies, run `bash ops/check-macos.sh ci-simulations` for shards 1/4 and 2/4 or `bash ops/check-macos.sh ci-integrations` for the isolated integration job. All three validate the launchd configuration. The integration job finishes the parallel tests before starting each listener in its own process. Each listener reuses the job’s compile cache and still has six seconds to connect to the loopback Slack fixture.
- Each simulation group owns its clock and repeats each scenario with the same seed. Simulation databases and the compile cache use a per-run directory under `/dev/shm` when available. Integrations keep the system temporary directory. Reproduce a group with `npm test -- --shard=1/3` or run the complete suite with `npm test`.
- The supervisor rechecks a new candidate every 10 seconds for two minutes. Longer waits and errors back off to two minutes. The running supervisor limits itself to 50 Actions API checks per rolling hour. Idle branch checks use Git and consume none of that budget.
- **Install both supervisor modules separately** to enable the worker and parallel installs. Follow the [upgrade instructions](#check-and-recover). Look in `service.log` for the build install, runtime install and native check durations or the stage that failed. A failed build, simulation shard or integration run also records its group name. The installs overlap, so use the timestamps around preparation to measure elapsed time.

## Set up the host

Use an unprivileged account with an absolute Node.js 24 installation, npm beside Node, Git and Python 3. Review the deployment files before copying them. Run the commands below from the repository as that account.

```sh
umask 077
mkdir -p "$HOME/.config/piteser" "$HOME/.local/lib/piteser" "$HOME/.local/share/piteser"
cp ops/releases.mts ops/service.mts "$HOME/.local/lib/piteser/"
python3 ops/launchd.py > "$HOME/.local/lib/piteser/io.github.piteser.bot.plist"
plutil -lint "$HOME/.local/lib/piteser/io.github.piteser.bot.plist"
```

Provision the five required settings from [.env.example](../.env.example) in `~/.config/piteser/slack.env` using a private channel. Make the file owned by the service user with permissions `0600`. Keep it outside the release directories. Verify the latest successful build and credentials before stopping any existing listener.

```sh
node "$HOME/.local/lib/piteser/service.mts" --prepare
```

As an administrator, verify the generated plist, including the unprivileged `UserName`, absolute program arguments, working directory and log paths. Install the reviewed plist as `root:wheel` with permissions `0644` at `/Library/LaunchDaemons/io.github.piteser.bot.plist`. Stop any other copy using this app token. Start the service once.

```sh
sudo launchctl bootstrap system /Library/LaunchDaemons/io.github.piteser.bot.plist
sudo launchctl print system/io.github.piteser.bot
```

The job starts at boot. After an unexpected listener exit, launchd restarts the supervisor, which first loads the saved working release from disk. The host never needs to fetch the application from GitHub to resume a saved release.

## HTTPS, pairing and OTA

Set the following in the service user’s private environment file alongside the Slack settings. Use the HTTPS origin of the intended deployment.

```dotenv
PITESER_WEB_PORT=47197
PITESER_PUBLIC_ORIGIN=https://piteser.example.com
PITESER_PUSH_SUBJECT=https://piteser.example.com
```

For a [Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/concepts/routing/), add a published application route on the existing connector. Use the public host above, no path filter, HTTP origin `127.0.0.1:47197` and no Host override. Cloudflare creates the proxied DNS record. Keep caching disabled for the HTML shell, `/sw.js` and `/api/*`. Preserve event streams and avoid response buffering. Never expose the loopback port directly.

The supervisor publishes `apps/web/dist` from the verified build copy. Each build has a content-based ID in the HTML and service worker. HTTPS clients can install a waiting version in Settings or defer it. Keep the app open across a release to exercise this path. A failed asset download leaves the existing worker active. Check the local and HTTPS build IDs after the switch.

The listener serves the same PWA at `/`, `/console` and the other [dashboard paths](../docs/operations.md). Forward each path unchanged. Cache only fingerprinted files under `/assets/`. Check that the root and Work both report the same build ID.

```sh
curl -fsS http://127.0.0.1:47197/ | grep piteser-version
curl -fsS https://piteser.example.com/ | grep piteser-version
curl -fsS https://piteser.example.com/console | grep piteser-version
curl -fsS https://piteser.example.com/api/session
```

An unpaired request should return `{"paired":false}`. Never paste a session cookie into a URL or log. Generate a code on the host from the active release as the service user.

```sh
cd "$HOME/.local/share/piteser"
cd "releases/$(node -p 'require("./current.json").sha')"
node --env-file="$HOME/.config/piteser/slack.env" src/main.js --pair
```

Use `--unpair-all` to revoke all sessions and push subscriptions. Default durable storage is `~/.local/share/piteser/agent`, outside releases. Set `PITESER_DATA_DIR` to change it. Keep the directory private and backed up. It holds conversations, tasks, memory, approval history, session digests and the push signing key. Protect it as private data. A second process cannot run the same workspace. Keep a separate data directory for development.

## Check and recover

Run these checks as the service user.

```sh
cd "$HOME/.local/share/piteser"
cat current.json
tail -n 15 service.log
ps -p "$(node -p 'require("./current.json").pid')" -o user,pid,ppid,etime,comm
```

Compare `sha` with the commit in GitHub. `connectedAt` describes the last successful startup. DM `ping` as the configured owner for an end-to-end check.

- For a regression after startup, revert the offending commit on `main` and let CI test the revert. A failed build or a failed preflight leaves the running release in place.
- For a credential change, update the private file, run the current release's `node --env-file="$HOME/.config/piteser/slack.env" src/main.js --doctor` in its directory and then restart the service.
- To upgrade the supervisor, review and copy both `.mts` files into `~/.local/lib/piteser/`. Restart it as an administrator with `sudo launchctl kickstart -k system/io.github.piteser.bot`. A new Node installation path requires regenerating and reinstalling the plist.
- To take the bot offline, run `sudo launchctl bootout system/io.github.piteser.bot`. For a permanent move, also retire its plist before the next boot. Confirm the listener has exited before using the credentials on another machine.
