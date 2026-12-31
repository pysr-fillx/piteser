# Slack Personal

Use **Ingestion → Slack Personal** to read messages you sent and received in one Slack workspace. Slack provides [public channel history and private conversations you belong to](https://docs.slack.dev/reference/methods/conversations.history/), subject to workspace policy and retention. Piteser can read these conversations without inviting the bot. The existing **Slack** view continues to show messages sent to Piteser and app mentions.

**Every device paired with this Piteser host can read your Slack conversations.** Enable this only on a trusted personal host. The local viewer and demo cannot use the connection.

## Connect

1. Configure the [paired HTTPS workspace](../README.md#paired-https-deployment). Keep the existing Slack bot credentials and subscriptions unchanged.
2. In [Slack apps](https://api.slack.com/apps), select **Create New App → From a manifest** and choose your workspace. Paste [the Slack Personal manifest](../manifest.slack-personal.json). You can also copy it from the setup screen in Piteser. Create the app and install it while signed in as the configured owner. Your workspace may require admin approval.
3. In **OAuth & Permissions**, find the **User OAuth Token** (`xoxp-`). Store it as `SLACK_USER_TOKEN` in the listener’s private environment, alongside the settings below. Use the same workspace and member IDs as the bot. Keep the token out of chat, command arguments, Git and the browser configuration.

   ```dotenv
   PITESER_SLACK_PERSONAL=on
   SLACK_TEAM_ID=T…
   SLACK_OWNER_ID=U…
   ```

4. For a local listener, run `npm run build`, then `npm run doctor`. Restart the listener after verification. On a [supervised host](../ops/README.md), use the private `~/.config/piteser/slack.env` file with mode `0600` and run the following command from the release directory before restarting the service.

   ```sh
   node --env-file="$HOME/.config/piteser/slack.env" src/main.js --doctor
   ```

The doctor uses [auth.test](https://docs.slack.dev/reference/methods/auth.test/) to verify the human owner, workspace and user scopes without fetching conversations. The connection requires `channels:read`, `channels:history`, `groups:read`, `groups:history`, `im:read`, `im:history`, `mpim:read` and `mpim:history`. The manifest also requests `users:read` for names. You can remove that scope before installation to display IDs instead. Slack may automatically include [`identify`](https://docs.slack.dev/reference/scopes/identify/) with a user grant. Piteser accepts that implicit scope and rejects other extra permissions.

## Read messages

- **All messages** shows the latest page of messages from each included conversation, sorted by message time. Select **Include more conversations** to add up to four at a time. Slack applies [per-method rate limits](https://docs.slack.dev/apis/web-api/rate-limits/). If a request is limited, wait for the indicated delay before retrying.
- Find a conversation in the sidebar or phone picker. **More conversations** and **Load more names** continue through Slack’s directory. Expand **Archived** to see archived conversations when available.
- Open a conversation to read its history. Select **Load older messages** to go back further or a reply count to [read the thread](https://docs.slack.dev/reference/methods/conversations.replies/). A single open page refreshes every minute. Loading additional history pauses that refresh. Search filters the messages already loaded in the current view.
- With [automatic English translation](../README.md#automatic-english-translation-for-slack) enabled, the host’s local model translates non-English messages as you view them, including private DMs, threads and saved results. The English text appears below the original. Search still matches the original.
- Personal reads never post, mark messages as read, download file contents, create Work or start agent tasks. Piteser displays message text and available file metadata. It keeps these results out of the event journal and the global **All** view. Messages independently delivered to the bot still follow the existing bot rules.

## Backfill and search

On a paired device, open **Ingestion → Slack Personal → Saved history → Start backfill**. Connecting the account alone leaves backfill off. Starting it saves history for the whole connected workspace, including private conversations and archived channels available to your account. Slack permissions and retention determine how far back Piteser can go. It cannot recover messages Slack no longer returns.

- The listener reads pages of conversations, messages and thread replies in the background. You can close the tab. Progress shows the saved message count, how many conversations have finished their first history pass and how many threads are waiting. A `+` means Slack still has more conversations to list.
- **Search saved history** searches message text and filenames across the archive, including replies. Results are available during import. Select a conversation name on a result to narrow the search, or open its thread to see the replies in order. **Live messages** returns to direct Slack reads.
- **Pause** stops the import and keeps the current results searchable. **Resume** continues from the saved position. Restarting the listener preserves both the position and the running or paused state. Repeated pages update the same messages. Slack [rate limits](https://docs.slack.dev/apis/web-api/rate-limits/) can delay large imports. Piteser waits before retrying a limited method.
- While running, Piteser schedules checks for new conversations and recent messages every five minutes. It schedules another full pass a day after each conversation finishes to catch edits, deletions and replies to older messages. Actual timing depends on the queue and Slack limits. A complete directory refresh removes conversations that disappeared. A denied conversation is removed when Slack reports the loss of access. Saved results can be stale between checks or while paused.

## Storage and removal

Each workspace and owner has a separate SQLite database under `$PITESER_DATA_DIR/slack-personal/` (default `~/.local/share/piteser/ingest/slack-personal/`). Files are restricted to the host user with mode `0600`. They contain readable message text, file metadata, names when permitted, a search index and sync progress. Protect the host and its backups. Piteser does not store the user token, raw Slack responses or file downloads in this database.

To remove the local copy, choose **Pause → Remove saved history → Delete from host**. This clears messages, names, the search index and progress for this account across paired devices. It leaves Slack and the bot journal unchanged. You can start again later.

To disconnect, set `PITESER_SLACK_PERSONAL=off`, remove `SLACK_USER_TOKEN` and restart the listener. Revoke the personal grant in Slack to invalidate the token. Disconnecting preserves saved history on disk, so clear it first if you want it removed. If using Slack Personal alone, remove the shared workspace and owner IDs when you disable it.
