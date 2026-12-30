# Piteser on macOS

A system LaunchDaemon runs the supervisor as a non-admin service user, even when nobody is logged in. That account owns the app, configuration and release state. The supervisor checks GitHub and npm over HTTPS. The agent connects to the configured messaging and model providers. Its optional HTTP listener binds only to loopback.

## How a change reaches the agent and PWA

1. Open a pull request. GitHub Actions runs the offline test suite on macOS and Linux and checks production dependencies. A PR, a manual workflow run or a failed build cannot promote code.
2. Merge into `main`. The resulting push gets its own CI run. Anyone allowed to change `main` is trusted to run application code under the service account, including access to its bot credentials. Restrict write access accordingly.
3. The supervisor checks the tip of `main` over Git HTTPS every 45 seconds while idle. For a new commit it checks the successful [workflow run](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow) against the repository ID, workflow ID, event, branch and SHA. The IDs in [releases.mts](releases.mts) pin this repository and workflow. A fork or recreated workflow requires an explicit host-side configuration update.
4. It stages a clean checkout and verifies the SHA. The host builds chat and the console, replays simulations and runs integrations in parallel with a separate build home and no Slack variables. [Native staging](check-macos.sh) waits for all three to pass before validating launchd. Both UIs now ship as static files. The host reinstalls just the bot workspace's production dependencies from the lockfile with lifecycle scripts disabled, checks the credentials with Slack's `auth.test` and rechecks the branch tip. The live process keeps running during those checks.
5. The supervisor stops the old listener before starting the new one. It writes `current.json` atomically after the Slack Socket Mode handshake and a short stability check. If startup fails, it restores the old release and skips the failed SHA until the next push or supervisor restart. It retains the current and previous releases after a successful switch.

Expect a brief interruption during a switch. Committed commands survive the switch. In-flight model requests stop on shutdown. The next startup marks incomplete work as failed. A GitHub Actions success means a commit is eligible. Check the host to confirm an actual deployment. The runtime supervisor and launchd configuration are managed separately from app releases.

Existing supervisors can still launch and check releases through [src/main.js](../src/main.js). The TypeScript migration needs no host change to deploy the app. When upgrading the supervisor itself from `service.mjs` to `service.mts`, copy both new files and regenerate the plist. After verifying the new supervisor with `--prepare`, unload the old job, install the updated plist and bootstrap it as described below.

## Release timing

The target is one to two minutes. Measure CI from workflow creation through the last completed job, including runner queues. Measure deployment from the push to `main` through `connectedAt` for its SHA in `current.json`. Check the public build and console after that. Runner capacity, dependency downloads and retries can extend either interval.

- [CI](../.github/workflows/ci.yml) starts two Node jobs and 17 [Playwright shards](https://playwright.dev/docs/test-sharding) independently. PRs also run the native job on the [macOS 15 arm64 image](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). The deployment host repeats those checks on its own OS before every release. Ten WebKit shards and seven Chromium shards each run four workers. Every journey gets its own listener, database and copy of the web build.
- [Browser setup](check-browser.sh) pulls the pinned [Playwright image](https://playwright.dev/docs/docker) while the runner installs dependencies and builds the apps. Both browsers and their system libraries ship in the image. The container uses the runner's Node binary and a read-only checkout. Keep Docker's default bridge so both browsers report an online connection. Fixtures use synthetic providers on loopback and publish no ports. A 1 GiB tmpfs holds temporary browser profiles, SQLite fixtures and the compile cache for that job. Keep the image version and digest in sync with `@playwright/test` in the lockfile.
- Reproduce a job from a clean Linux checkout with Docker and Node 24 using `bash ops/check-browser.sh webkit 1/10`. With local browsers installed, build once and run `npm run test:browser -- --project=webkit --fully-parallel --workers=4 --shard=1/10`. Use the project and shard number from the failed job. A five-minute timeout fails a hung job.
- Both Linux Node jobs run `npm run check:source` for types, lint and formatting. Then Linux and macOS use [the same checks](check-app.sh) to run the build, integrations and three groups of simulations concurrently. Each group owns its clock and repeats each scenario with the same seed. Simulation databases and the compile cache use a per-run directory under `/dev/shm` when available. Integrations keep the system temporary directory. Reproduce a group with `npm test -- --shard=1/3` or run the complete suite with `npm test`.
- The supervisor rechecks a new candidate every 10 seconds for two minutes. Longer waits and errors back off to two minutes. The running supervisor limits itself to 50 Actions API checks per rolling hour. Idle branch checks use Git and consume none of that budget.
- The workflow and staging script ship with a merge. **Polling changes and the bot-only runtime install require a separate supervisor upgrade** as described above. An older host keeps its previous polling interval and install command.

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

The supervisor builds `apps/web/dist` before it removes development dependencies. Each build has a content-based ID in the HTML and service worker. HTTPS clients can install a waiting version in Settings or defer it. Keep the app open across a release to exercise this path. A failed asset download leaves the existing worker active. Check the local and HTTPS build IDs after the switch.

The same listener serves the single-page [operations console](../docs/operations.md) at `/console` and its named routes. Forward the path unchanged. Cache only fingerprinted files under `/console/assets/`. Missing bundles and unknown routes must return 404. Every supported deep link loads the same HTML without workspace data. The paired API and revision stream share the existing chat session.

```sh
curl -fsS http://127.0.0.1:47197/ | grep piteser-version
curl -fsS https://piteser.example.com/ | grep piteser-version
curl -fsS https://piteser.example.com/console | grep '<title>Operations'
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
