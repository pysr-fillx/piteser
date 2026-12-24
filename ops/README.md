# Piteser on macOS

A system LaunchDaemon runs the supervisor as a non-admin service user, even when nobody is logged in. That account owns the app, configuration and release state. The supervisor makes outbound connections to GitHub, npm and Slack. No webhook, GitHub runner, SSH deploy key or GitHub access token is needed.

## How a change reaches Slack

1. Open a pull request. GitHub Actions runs the offline test suite on macOS and Linux and checks production dependencies. A PR, a manual workflow run or a failed build cannot promote code.
2. Merge into `main`. The resulting push gets its own CI run. Anyone allowed to change `main` is trusted to run application code under the service account, including access to its bot credentials. Restrict write access accordingly.
3. Every two minutes the supervisor checks the current `main` commit over public HTTPS. For a new commit it checks the successful [workflow run](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow) against the repository ID, workflow ID, event, branch and SHA. The IDs in [releases.mts](releases.mts) pin this repository and workflow. A fork or recreated workflow requires an explicit host-side configuration update.
4. It stages a clean checkout and verifies the SHA. The host runs [the native test suite and launchd checks](check-macos.sh) in staging with a separate build home and no Slack variables. These checks run on the deployment Mac for each new release, independent of hosted Mac runner availability. It then installs only production dependencies with lifecycle scripts disabled, checks the credentials with Slack's `auth.test` and rechecks the branch tip. The live process keeps running during those checks.
5. The supervisor stops the old listener before starting the new one. It writes `current.json` atomically after the Slack Socket Mode handshake and a short stability check. If startup fails, it restores the old release and skips the failed SHA until the next push or supervisor restart. It retains the current and previous releases after a successful switch.

Expect a brief interruption during a switch. The bot has no durable event queue. A GitHub Actions success means a commit is eligible. Check the host to confirm an actual deployment. The runtime supervisor and launchd configuration are managed separately from app releases.

Existing supervisors can still launch and check releases through [src/main.js](../src/main.js). The TypeScript migration needs no host change to deploy the app. When upgrading the supervisor itself from `service.mjs` to `service.mts`, copy both new files and regenerate the plist. After verifying the new supervisor with `--prepare`, unload the old job, install the updated plist and bootstrap it as described below.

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
