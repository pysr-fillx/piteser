# Piteser on macOS

A system LaunchDaemon runs the supervisor as an unprivileged service user. The supervisor checks GitHub and npm over HTTPS. The listener receives events and writes them to SQLite.

## Upgrade from a web release

The supervisor modules live outside the repository checkout. Replace both `service.mts` and `releases.mts` using the host instructions below. The staging worker builds the web app in a disposable checkout and installs the listener and web runtime dependencies in the release. An older listener can still send replies while running or if restored by rollback. Stop that listener before switching if silence is required throughout the transition.

The listener only binds an HTTP port when [paired HTTPS access](../README.md#paired-https-deployment) is enabled. Use the private `~/.config/piteser/slack.env` file for those settings and any [Slack reply settings](../README.md#enable-timed-agent-replies-in-slack). To retain existing device sessions, set `PITESER_PAIRING_DB` to the absolute path of the old agent database. To find provider launchers outside the service's minimal PATH, set `PITESER_PROVIDER_PATH` to a colon-separated list of trusted absolute directories including Node and the system tools. This setting applies to provider status checks and, when explicitly enabled, [Telegram agent requests](../docs/telegram-personal.md#ask-an-agent-or-draft-a-reply).

To pair a new device, run the following in a private terminal on the host. The code is single use and expires after five minutes.

```sh
cd "$HOME/.local/share/piteser"
cd "releases/$(node -p 'require("./current.json").sha')"
node --env-file="$HOME/.config/piteser/slack.env" apps/web/server/pair.ts
```

## How a change reaches the listener

1. CI runs offline simulations, integration tests, source checks and a production-only install. The macOS job also validates the launchd configuration.
2. The supervisor checks the tip of main and verifies a successful push run for that exact commit, repository and workflow. A pull request or manual run cannot promote code. Only trusted maintainers should be able to change main.
3. A separate staging worker installs the listener's production dependencies and checks a disposable copy of the same checkout. The two installs run in parallel. Both must succeed and the native tests must pass. The worker verifies the configured identities without consuming events and checks the branch tip again.
4. The supervisor stops the previous process before starting the candidate. It saves the commit and process ID after the listener signals readiness and stays alive. If startup fails, the supervisor restores the previous release.

A successful CI run makes a release eligible. Check the host to confirm which commit is running. Run `bash ops/check-macos.sh` from a development install to reproduce the host checks.

## Set up the host

Use an unprivileged account with an absolute Node.js 24 installation, npm beside Node, Git and Python 3. Review the deployment files before copying them. Run the commands below from the repository as that account.

```sh
umask 077
mkdir -p "$HOME/.config/piteser" "$HOME/.local/lib/piteser" "$HOME/.local/share/piteser"
cp ops/releases.mts ops/service.mts "$HOME/.local/lib/piteser/"
python3 ops/launchd.py > "$HOME/.local/lib/piteser/io.github.piteser.bot.plist"
plutil -lint "$HOME/.local/lib/piteser/io.github.piteser.bot.plist"
```

Provision the selected Slack, Telegram, [GitHub CLI](../README.md#connect-github), [AWS CLI](../README.md#connect-aws) and [Notion](../README.md#connect-notion) settings from [.env.example](../.env.example) in `~/.config/piteser/slack.env` using a private channel. Make the file owned by the service user with permissions `0600`. Keep it outside the release directories. For CLI sources, install and sign in to the selected CLIs under the service account. Release checks run with a minimal PATH and an isolated build home. Set `PITESER_CLI_PATH` to trusted absolute executable directories and `PITESER_CLI_HOME` to the absolute home directory of the service user. These settings apply only to the ingestion CLI processes. Keep credentials out of the checkout and build home. Verify that sign-ins work without an interactive terminal under launchd. A login keychain may be unavailable to a daemon, and an expired SSO session needs renewal. Verify the latest successful build and credentials before stopping any existing listener.

```sh
node "$HOME/.local/lib/piteser/service.mts" --prepare
```

As an administrator, verify the generated plist, including the unprivileged `UserName`, absolute program arguments, working directory and log paths. Install the reviewed plist as `root:wheel` with permissions `0644` at `/Library/LaunchDaemons/io.github.piteser.bot.plist`. Stop any other copy using this app token. Start the service once.

```sh
sudo launchctl bootstrap system /Library/LaunchDaemons/io.github.piteser.bot.plist
sudo launchctl print system/io.github.piteser.bot
```

The job starts at boot. After an unexpected listener exit, launchd restarts the supervisor, which first loads the saved working release from disk. The host never needs to fetch the application from GitHub to resume a saved release.

## Check and recover

Run these checks as the service user.

```sh
cd "$HOME/.local/share/piteser"
cat current.json
tail -n 15 service.log
ps -p "$(node -p 'require("./current.json").pid')" -o user,pid,ppid,etime,comm
```

Compare `sha` with the commit in GitHub. `connectedAt` describes the last successful startup. Check the [event counts](../README.md#storage) after an authorized test delivery. Slack sends timed answers only when the listener has replies enabled.

- For a regression after startup, revert the offending commit on `main` and let CI test the revert. A failed build or a failed preflight leaves the running release in place.
- For a credential change, update the private file, run the current release's `node --env-file="$HOME/.config/piteser/slack.env" src/main.js --doctor` in its directory and then restart the service.
- To upgrade the supervisor, review and copy both `.mts` files into `~/.local/lib/piteser/`. Restart it as an administrator with `sudo launchctl kickstart -k system/io.github.piteser.bot`. A new Node installation path requires regenerating and reinstalling the plist.
- To take the bot offline, run `sudo launchctl bootout system/io.github.piteser.bot`. For a permanent move, also retire its plist before the next boot. Confirm the listener has exited before using the credentials on another machine.
