# Telegram Personal

Telegram Personal is an optional [TDLib](https://core.telegram.org/tdlib) client for your existing Telegram account. Open **Integrations → Telegram Personal** in the paired workspace or choose **Ingestion → Telegram Personal** in the sidebar. **Access → Telegram Personal** opens the same chat permissions. You can try the whole flow with the sample account in `npm run demo:web` at `/telegram-personal`.

## Sign in on the host

1. Use the operating system account that runs the listener. Use an existing [Telegram application](https://my.telegram.org/apps) or follow [Telegram’s setup guide](https://core.telegram.org/api/obtaining_api_id) to obtain your API ID and hash. Keep those values private.
2. Use the same private data directory for login and the listener. The default is `~/.local/share/piteser/ingest`. If a personal client already uses this directory, disable `PITESER_TDLIB` and restart the listener before signing in again. The bot and Slack can continue running.
3. From a private terminal in an installed release, run `npm run telegram:login`. Follow the hidden prompts for the application credentials, phone number, verification code and any additional Telegram verification. Leave passwords and codes out of chat, command arguments and the web UI.
4. In the listener’s private environment, enable [paired HTTPS](../README.md#paired-https-deployment) and set `PITESER_TDLIB=1`. The managed macOS listener reads `~/.config/piteser/slack.env`. Follow the [host runbook](../ops/README.md#check-and-recover) to run the diagnostic and restart the listener. The diagnostic loads the native library without opening another account client. Reading chats and manually reviewing sends work independently of `PITESER_TOOLS`, bot tokens and Slack.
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

## Ingestion

**All** mixes recent text previews from approved chats into the paired timeline. Search by sender, chat name or preview text. Select a preview to open the matching conversation. The original `/telegram-personal` link still works.

The view looks at the first 500 entries in Telegram’s main list and includes up to 20 approved chats. It previews up to 240 characters from each of their ten most recent supported messages with text. Use the chat view for older messages and files. Loading previews does not mark messages as read. Changes to access invalidate the feed even when ordinary auto-refresh is paused.

### All messages

In **Telegram Personal**, select **All messages** above the chat list. It includes approved chats across the main list, including those beyond the first page. Choose **Day**, **Content**, or **Conversation** just as in Slack. Conversation shows the latest matching message per chat. Search matches the loaded text, people, chats and filenames. Use the chat type and time filters together or choose **Load earlier messages** to extend the search. After loading older pages, refresh to return to the latest messages.

Browsing the feed or inspecting a private source leaves read receipts alone. **Open chat** can mark visible messages as read.

## Create work from Telegram Personal

Select a message in **All messages**, or use the **Create work** icon beside a message in an approved chat. Confirm **Create and open work**. This creates an accepted request and an open item on the shared **Work** dashboard. If the message already has a request, Piteser opens that request or its assigned work. You can edit the title, assign an owner and set completion criteria in Work.

For automatic triggers, open a chat and choose **Permissions → New work**.

- **Off** is the default for new and existing chats. Manual creation stays available.
- **Propose requests** puts matches in **Work → All requests → Proposed**. Open **Original event** to inspect the message, then accept or decline. Use **Create work** or **Assign to work** to track the outcome.
- **Auto-assign** creates work immediately and records the chosen Work owner. Choose this only for a trusted chat. Assigning an owner never launches a provider or a send.
- In **Saved Messages**, use **Create work** to turn your own new `/work` commands into unassigned work, or use **Auto-assign** to set an owner.

Choose which events to use and select **Save permissions**. The host listens without a browser open. It evaluates only newly delivered, supported human text in approved chats. It ignores historical reads, edits, forwards, bots and outgoing messages outside Saved Messages.

- Mentions match Telegram entities addressed to your account.
- Direct requests match a limited set of English and Thai phrases such as “Could you check the deployment?” or “ช่วยตรวจสอบสถานะให้หน่อย”. In groups, the message must mention you. Other wording can be missed.
- A command starts with `/work` followed by a task. In a chat set to propose, other people's commands also need acceptance.
- Telegram replies to a tracked message or a previous follow-up update the same open request and its work history. They do not reopen closed work. The private source shows the original and up to five recent replies.

The shared journal stores a generic receipt with the trigger type and an opaque reference. Only a paired device with current chat access can resolve it. The original message is read from Telegram on demand and may change or disappear. The private permission database holds the rules and encrypted source pointers. Revoking a chat removes those rules and pointers permanently, including on reapproval. The shared work, history and anything you type into Work remain visible in the workspace. Keep sensitive details out of shared fields.

**Ask agents** and **Allow sending** are independent chat permissions. Saving changes cancels pending reviews for all devices. Agents still need a deliberate request and permission for each selection. Every send requires approval.

## Ask an agent or draft a reply

Enable this only if you trust both launchers, their remote providers and every paired device. The host must have working `cod` and `claudeo` commands under the listener account. Set `PITESER_TOOLS=on` and `PITESER_TELEGRAM_AGENTS=on` in the listener environment. If necessary, set `PITESER_PROVIDER_PATH` to trusted absolute executable directories. Restart the listener. This feature uses the CLI sign-ins and needs no model API key in Piteser.

1. Open an approved chat and choose **Ask agent**. Choose **cod** for Codex or **claudeo** for the configured company pool. Each request goes to only the selected provider.
2. Enter instructions. With no messages selected, the provider receives only your instructions and the task. Keep Telegram content out of the instructions.
3. [Telegram’s API terms](https://core.telegram.org/api/terms) restrict use of Telegram content with AI. Only include messages if a [licensing exception](https://telegram.org/tos/content-licensing) applies and everyone involved has individually given explicit, informed, ongoing consent for the specific content, chat and use. The checkbox records your confirmation for that request. It cannot grant an exception or collect consent on anyone’s behalf.
4. When authorized, select up to ten eligible text messages and confirm the scope. The agent receives the text and whether each message was outgoing. Names, account IDs, chat IDs and files are omitted from the metadata. Text may itself identify people or contain sensitive information. Provider retention policies apply.
5. **Ask privately** displays an answer on this device. **Create draft** opens a five-minute review. Check the sender, recipient and exact message. Use **Back to draft** to edit or **Confirm send** to send once. The agent cannot approve its own draft.

The private investigator receives a temporary read permission for the selection. The server checks the pairing, account, chat grant and exact message versions. Revoking the chat cancels outstanding reviews and interrupts active requests. Revocation cannot retrieve information already sent to a provider. Background jobs, channel replies and other investigations have no access to this selection.

## Data handling

The host keeps the application credentials and a generated database key in an owner-only file at `~/.config/piteser/telegram.json`. TDLib keeps its own state under `scribe/` inside the data directory. The separate permission database records keyed references, approvals and delivery outcomes. It excludes chat names, message bodies, drafts and uploaded bytes. Protect the entire directory and its backups. TDLib processes account updates as a Telegram client, including updates outside the chats you choose to display.

The web client keeps personal content in memory and clears it when hidden. Personal messages stay out of the event journal and automation reports. The tool audit records the run, actor, permission and outcome without the selected chat, text, prompt or response. The CLI runs in an empty temporary directory with a limited environment. Commands receive the request through standard input and disable session persistence. The regular chat client keeps working when `PITESER_TELEGRAM_AGENTS` is off.
