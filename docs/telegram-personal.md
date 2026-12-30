# Telegram Personal

Telegram Personal is an optional [TDLib](https://core.telegram.org/tdlib) client for your existing Telegram account. Open **Integrations → Telegram Personal** in the paired workspace or choose **Telegram Personal** in the sidebar. **Access → Telegram Personal** opens the same chat permissions. You can try the whole flow with the sample account in `npm run demo:web` at `/telegram-personal`.

## Sign in on the host

1. Use the operating system account that runs the listener. Use an existing [Telegram application](https://my.telegram.org/apps) or follow [Telegram’s setup guide](https://core.telegram.org/api/obtaining_api_id) to obtain your API ID and hash. Keep those values private.
2. Use the same private data directory for login and the listener. The default is `~/.local/share/piteser/ingest`. If a personal client already uses this directory, disable `PITESER_TDLIB` and restart the listener before signing in again. The bot and Slack can continue running.
3. From a private terminal in an installed release, run `npm run telegram:login`. Follow the hidden prompts for the application credentials, phone number, verification code and any additional Telegram verification. Leave passwords and codes out of chat, command arguments and the web UI.
4. In the listener’s private environment, enable [paired HTTPS](../README.md#paired-https-deployment) and set `PITESER_TDLIB=1`. The managed macOS listener reads `~/.config/piteser/slack.env`. Follow the [host runbook](../ops/README.md#check-and-recover) to run the diagnostic and restart the listener. The diagnostic loads the native library without opening another account client. Telegram Personal works independently of `PITESER_TOOLS`, bot tokens and Slack.
5. In the paired app, open **Telegram Personal** and verify your account name. Chats start closed. Use **Saved Messages** to test access privately. Choose **Approve chat**, check the history, then choose **Revoke access**. Opening a chat can mark visible messages as read.

The two optional path overrides are `PITESER_DATA_DIR` and `PITESER_TDLIB_CONFIG`. Set them consistently for login and the listener. A managed installation can run the following commands from the active release to load the same settings. Do not run a second listener.

```sh
cd "$HOME/.local/share/piteser"
cd "releases/$(node -p 'require("./current.json").sha')"
node --env-file="$HOME/.config/piteser/slack.env" apps/bot/src/telegram-login.ts
```

## Access and review

- All paired devices share owner privileges. They can see the supported chat names and grant or revoke access. Pair only devices trusted to use the personal account. Permissions apply to one account and one chat at a time.
- The list covers Saved Messages, direct messages with regular users and supported groups in the main chat list. Secret chats, channels, bots, forums, protected content and ephemeral messages are excluded. Search filters loaded chat names.
- **Review** displays the sender, destination, exact text, reply target and any attachment. **Confirm send** sends as your account. Each review belongs to a single device and expires after five minutes. An edit, sign-out, room revocation or account change invalidates the review. Check Telegram before composing another message when delivery is uncertain.
- The client supports one JPEG, PNG, WebP, PDF, plain text, Markdown or CSV attachment per message, up to 8 MiB or 128 KiB for text. Downloads require an explicit click. Other devices can revoke permission while you work. The server enforces each change immediately. An open page checks for changes every ten seconds.
- **Revoke all access** closes every chat, including chats outside the loaded list. To disconnect the account, end the Piteser session in Telegram’s **Settings → Devices**, disable `PITESER_TDLIB` and restart the listener. Signing out of the paired workspace disconnects only that device.

## Data handling

The host keeps the application credentials and a generated database key in an owner-only file at `~/.config/piteser/telegram.json`. TDLib keeps its own state under `scribe/` inside the data directory. The separate permission database records keyed references, approvals and delivery outcomes. It excludes chat names, message bodies, drafts and uploaded bytes. Protect the entire directory and its backups. TDLib processes account updates as a Telegram client, including updates outside the chats you choose to display.

The web client keeps personal content in memory and clears the chat view when hidden. Personal messages do not enter the bot journal, agent tool registry, prompts or automation reports. Room approval only controls access in this private client. See [Telegram’s API terms](https://core.telegram.org/api/terms) and [content licensing terms](https://telegram.org/tos/content-licensing) for restrictions on AI use.
