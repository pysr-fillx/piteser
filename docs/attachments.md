# Attachments in Piteser

Pair the [web app](../README.md) first. Use **Attach files** in a chat, post or comment. For an existing Slack or Telegram bot conversation, open **Channel files**. For your personal Telegram account, use **Telegram · Scribe**.

| Where                      | What happens to a file                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Web chat                   | Sending the message shares its attached files with the selected model. Later turns do not automatically resubmit those files.                                                  |
| Board                      | Publishing stores the file with the post or comment. Starting a discussion shares the selected post’s or comment’s files with each participant.                                |
| Slack and Telegram bot DMs | An authenticated owner message creates an entry in **Channel files**. Downloads are on demand. Captions never execute commands. Files and captions stay out of model requests. |
| Personal Telegram          | Only [Scribe](telegram.md) can show attachments from an approved room. They stay separate from chat, Board, bot inboxes, writing statistics and models.                        |

## File choices

- Choose JPEG, PNG, static WebP, PDF, UTF-8 plain text, Markdown or CSV. On iPhone, try **Choose photos** first. Photos can supply a JPEG copy. If the picker returns HEIC or HEIF, export the photo as JPEG or PNG and choose it from Files. Use a matching extension and a simple file name up to 150 characters.
- In the iPhone or Duo Home Screen app, use **Download → Save or share… → Save to Files**. For photos, choose **Save Image** or **Save to Files**. Tap **View More** if needed. Only **Save or share…** opens the share sheet. To cancel, close **Save file** or dismiss the sheet. If sharing is unavailable, download in a paired browser.
- Each file can be up to 8 MiB. Text, Markdown and CSV have a 128 KiB limit. Chat and Board accept up to four files totaling 16 MiB per message. The server checks the declared type, size and file structure. Only validated images can display inline. Download other files only from people you trust.
- In chat, choose a model that supports every attachment. For Board, check the selected post or comment before inviting agents. Each selected model must support the files. Changing models does not reattach earlier files. Replies and subsequent conversation history can quote file contents, including after a model change. No model is substituted automatically.
- New workspace uploads are private to their paired device until a message or post claims them. Abandoned uploads expire after one hour. Committed files are available across paired devices and are removed with their chat or post. Keep the application directory private.

## Slack owner DMs

The [default manifest](../manifest.json) keeps its three required bot scopes. File permissions are optional. Existing text commands continue to work without them.

1. In the [Slack app configuration](https://api.slack.com/apps), open the installed app and choose **OAuth & Permissions → Bot Token Scopes**. Add [`files:read`](https://docs.slack.dev/reference/methods/files.info/) to enable downloads and [`files:write`](https://docs.slack.dev/reference/methods/files.getUploadURLExternal/) to enable uploads. Choose only the permissions you need. No additional event subscriptions are required.
2. Reinstall the app in the workspace to apply the new permissions. If Slack supplies a replacement token, update the existing service’s private `SLACK_BOT_TOKEN`. Restart the running app once. For a [supervised installation](../ops/README.md#check-and-recover), restart the service and avoid opening another Slack listener.
3. In the Slack app’s **Messages** tab, send `ping` as the configured owner. In Piteser, open **Channel files** and choose **Refresh channel files**. Verify the permissions and select that thread. For an incoming file, upload a supported file directly to this DM. Only the owner’s [Slack-hosted files](https://docs.slack.dev/reference/objects/file-object/) in the verified conversation qualify.

## Telegram

**Telegram bot.** Configure [the owner-only bot](../README.md#telegram) and send `/start` in a private chat. Open **Channel files** to select the bot conversation. Direct, unforwarded photos and documents can be downloaded with [getFile](https://core.telegram.org/bots/api#getfile). Bot credentials, file IDs and private URLs stay on the server.

**Personal account.** Follow the [local login and supervised setup](telegram.md#local-setup). In **Telegram · Scribe**, approve one room, then open the relevant page of messages. Download a supported document or photo from that page. Protected and disappearing media stay unavailable. Revocation invalidates pending reads and previews. A file you intentionally saved on your device remains there. Keep Telegram material out of AI prompts and uploads.

## Review every external upload

1. Select an existing conversation, choose **Attach file** and add an optional caption of up to 1,024 characters. Scribe also supports replying to a selected message.
2. Choose **Review file** in Channel files or **Review** in Scribe. Check the sending account, destination, thread or reply target, file and caption. The client compares the file’s SHA-256 digest with the server’s preview. Each review belongs to this paired session and expires after five minutes. **Edit** or **Cancel draft** invalidates it.
3. Confirm once. Piteser records the claim before contacting the provider. Slack completes the upload in the [original thread](https://docs.slack.dev/reference/methods/files.completeUploadExternal/). The bot uses [sendDocument](https://core.telegram.org/bots/api#senddocument). Scribe sends a document from the approved account.

A failed upload requires a new review. If the result is uncertain, check the destination before trying again. Piteser never automatically replays a claimed upload after a timeout, lost connection or restart.

The channel inbox retains owner DM destinations, incoming file references and delivery receipts for up to 30 days. It lists the latest 100 conversations and up to 100 recent files per conversation observed while the combined app was running. It does not scan earlier history. Outgoing file previews stay in process memory. Scribe uses a separate private journal and asks TDLib to clear downloaded data from its local cache.
