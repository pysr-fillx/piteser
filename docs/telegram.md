# Scribe and personal Telegram rooms

Scribe is the one local manager for an optional Telegram account. The paired owner chooses one room at a time, can read it until access is revoked and reviews every outgoing message. The existing Telegram Bot API channel keeps its own credentials and command handler. It cannot grant room access, read this account, approve a draft or send on the owner’s behalf.

## Boundaries

- The application uses [Telegram’s TDLib](https://core.telegram.org/tdlib/docs/) with the owner’s own API ID. Scribe runs in the existing server process. Only a local terminal can start account login. The web app never accepts a phone number, login code, password or API credential.
- Scribe has its own private storage and paired HTTP routes. TDLib receives account updates as part of operating a client. Scribe does not mirror these into the workspace. Room names, message text and drafts stay out of model inputs, the agent store, Board, Slack, Telegram bot commands, Web Push, event feeds and logs. The PWA must keep room data in memory, outside persisted queries, service worker caches and browser storage.
- Room approval is permission to display content in the private client. It is insufficient permission to use that content with AI. The [Telegram API terms](https://core.telegram.org/api/terms) and [content licensing terms](https://telegram.org/tos/content-licensing) restrict AI uses. This integration makes no exception for a room approved by the account owner.
- Writing insights are opt-in, local descriptive counts for a single approved room. Only selected messages that the owner confirms they wrote can qualify. Scribe independently checks outgoing text, sender identity and provenance. Forwarded, imported, quoted, copied, bot-authored, anonymous and channel material is excluded. Telegram cannot reliably identify manually pasted text, so the owner must also confirm original authorship. No room samples, statistics or inferred preferences are sent to a model. A separate writing helper can work from the owner’s original instructions and examples entered independently in Piteser.

## Local setup

1. Obtain your own [Telegram application credentials](https://core.telegram.org/api/obtaining_api_id). Use an existing personal account. Install the repository dependencies with `npm ci --ignore-scripts`. The server package pins the TDLib binding and the matching prebuilt native library.
2. Stop any existing Scribe client using this data directory. In a private interactive terminal on the server, run `npm run telegram:login`. Supply the application ID and hash at first setup, then complete Telegram’s prompts. The terminal hides input. Never put phone numbers, login codes or passwords in the web app, command line or logs.
3. Run the combined app with `PITESER_TDLIB=1` and `PITESER_WEB_PORT` set. Use the same OS account, `PITESER_DATA_DIR` and configuration path as the login terminal. Build the PWA with `npm run build`, then use `npm start`. The web-only development command keeps Scribe disabled. Neither the Telegram bot token nor a Slack installation is required.
4. Pair a device and open Scribe. Review the displayed account and approve a single room. Open it to read messages. Choose a reply target if needed, then review the exact message before sending. To disable the account client, remove `PITESER_TDLIB` and restart the process. To end authorization itself, terminate the Scribe session in Telegram’s device settings.

The owner-only file `~/.config/piteser/telegram.json` holds the API credentials and generated TDLib database key. Override its path with `PITESER_TDLIB_CONFIG`. Keep this file private, outside the data directory and source control. TDLib authentication state lives in the encrypted database under `scribe/` in the application data directory. The native client disables its message, chat-info and file databases. A separate owner-only permissions database contains keyed references, grant generations and delivery outcomes. It contains no message text or readable room names. Disabling TDLib leaves the rest of the application usable.

### Existing supervised installation on macOS

Use the [installed release and supervisor](../ops/README.md#https-pairing-and-ota). Leave TDLib disabled during first login. As the service account, run only the login command from a private terminal. Loading the existing service environment uses the same `PITESER_DATA_DIR` (default `~/.local/share/piteser/agent`) and configuration path. Scribe keeps its state in `$PITESER_DATA_DIR/scribe`.

```sh
cd "$HOME/.local/share/piteser"
cd "releases/$(node -p 'require("./current.json").sha')"
node --env-file="$HOME/.config/piteser/slack.env" src/main.js --telegram-login
```

After login succeeds, set `PITESER_TDLIB=1` in the existing private `~/.config/piteser/slack.env` alongside the web settings. Have an administrator restart the supervised app with `sudo launchctl kickstart -k system/io.github.piteser.bot`. Avoid `npm start` here because a second app would compete for the same Slack connection. Open **Telegram · Scribe** on a paired device. A ready client shows the account and room list. A setup or sign-in prompt means the service is disabled or needs local login. If unavailable, check the service account, paths and file permissions.

Use **Revoke room access** or **Revoke all room access** to clear grants across paired devices. To disconnect the client, remove `PITESER_TDLIB` and restart the supervisor before any new login. A disconnected client can still appear in Telegram **Settings → Devices**. Terminate the Piteser session there to revoke Telegram authorization.

## Delivery plan

1. Keep TDLib off by default. Load the native client only after explicit setup. Authenticate locally, keep the database encrypted and separate from the owner-only key file, and check the active account before granting access or sending. A missing or expired session leaves the rest of Piteser usable.
2. Discover names and types only. Support ordinary personal chats, Saved Messages and non-forum groups. Exclude bots, secret chats, broadcast channels and unsupported topics. Bind each grant to the verified account and chat ID. New rooms start closed. Room approval never implies send permission.
3. Load one bounded page at a time on request. Show incoming and outgoing messages. Offer on-demand downloads of supported documents and photos only for messages on a page the owner has opened. Preserve normal read receipts by reporting the specific messages the owner actually views. No background history scans, automatic mark-all or bulk approvals. Check access again after asynchronous reads. Revocation invalidates open previews, pending reads and room access.
4. Show a review screen with the exact account, room, reply target, outgoing text and any file. Verify the selected file against the name, size, MIME type and SHA-256 digest in the preview. Every review gets a random, one-use revision valid for five minutes. Editing or cancelling invalidates the old revision. A changed account, changed reply target, denied or revoked room, expired revision or missing paired session blocks sending.
5. Claim a confirmed revision durably before TDLib I/O. Handle success and failure updates for the matching temporary message. A timeout, process crash or uncertain outcome must instruct the owner to check Telegram and must never trigger a blind resend. Stop the client and clear outstanding previews on shutdown.

## Private event flow

The workspace and Scribe use the same typed event bus implementation with separate instances and separate SQLite journals. Only a successful commit publishes an event. Scribe notices contain the event type, a revision and an opaque keyed reference. The workspace, models, channels and push notification service never subscribe to this bus.

- A room decision commits `room.approved` or `room.revoked`. Removing access invalidates the previous permission generation. A later approval issues a fresh generation. An account change clears previous grants and emits `account.reset`. The owner can also clear every grant, including a room that has since disappeared from discovery.
- TDLib announces new messages. Scribe checks the active account and room grant before committing `inbox.changed`. While Scribe is open, its paired event stream emits only `access` or `activity`, each with the fixed data value `1`. It never replays old events. An activity hint does not fetch history or mark anything read.
- The exact draft and any selected file stay in process memory for up to five minutes. No file is uploaded to Telegram during review. Its revision is bound to a single paired session, account, room and preview. A review commits `send.requested`, followed by `send.declined` or `send.approved`. Editing or closing the review invalidates the old revision.
- One subscriber handles `send.approved`. It rechecks the paired session, account, permission generation, destination, text, file, expiry and any reply target. A conditional database update commits `send.claimed` before the one TDLib send. The subscriber matches the temporary message and room to [TDLib’s delivery updates](https://github.com/tdlib/td/blob/master/td/generate/scheme/td_api.tl). The final event is `send.sent`, `send.failed` or `send.unknown`. For an approved attachment, the client supplies the exact bytes to TDLib as a generated document. It never opens a path or a URL from a generation update. A lost response or interrupted claim never causes automatic redelivery. Check Telegram before composing another message.

## Private PWA interface

Use the paired session and the same-origin checks as the rest of the app. All responses are `no-store`. IDs are strings. Times are Unix milliseconds. Only the following typed operations are exposed. The PWA cannot submit arbitrary TDLib requests.

| Request                         | Input                                                                       | Result                                                                                                                                 |
| ------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/telegram`             | Optional `?offset=0&limit=100`                                              | `{status:'off'\|'login'\|'unavailable'\|'ready',account?:{id,name},rooms:Room[],more:boolean,nextOffset?:number,profileScope?:string}` |
| `GET /api/telegram/events`      | Open only on the private screen                                             | Paired access and activity hints                                                                                                       |
| `POST /api/telegram/access`     | `{accountId,roomId,approve:boolean}`                                        | `{room:Room}`                                                                                                                          |
| `POST /api/telegram/revoke-all` | `{accountId,confirm:true}`                                                  | `{ok:true}`                                                                                                                            |
| `POST /api/telegram/messages`   | `{accountId,roomId,before?:string}`                                         | `{messages:Message[],next?:string}` in chronological order                                                                             |
| `POST /api/telegram/file`       | `{accountId,roomId,messageId}`                                              | Private binary download after the displayed message and grant are rechecked                                                            |
| `POST /api/telegram/file-draft` | Multipart `file` and JSON-encoded `target:{accountId,roomId,text,replyTo?}` | Draft preview with file metadata and digest                                                                                            |
| `POST /api/telegram/view`       | `{accountId,roomId,messageIds:string[]}`                                    | `{ok:true}`                                                                                                                            |
| `POST /api/telegram/draft`      | `{accountId,roomId,text,replyTo?:string}`                                   | `{revision,expiresAt,account,room,text,replyTo?:Message}`                                                                              |
| `POST /api/telegram/decide`     | `{accountId,roomId,revision,approve:boolean}`                               | `{status:'sent'\|'denied'\|'failed'\|'unknown',messageId?:string}`                                                                     |
| `POST /api/telegram/style`      | `{accountId,roomId,messageIds:string[],original:true}`                      | Local counts for the selected eligible messages                                                                                        |

A `Room` has `{id,name,type:'private'|'saved'|'group',approved:boolean,accessVersion?:string}`. Approved rooms include an opaque `accessVersion` in the directory, permission result and draft preview. It changes on reapproval after revocation. On reconnect or refresh, discard the open history and draft if the version changes or disappears, even if the room still appears approved. The version cannot authorize a request.

A `Message` has `{id,text,sender,outgoing:boolean,createdAt:number,eligible:boolean,editedAt?:number,attachment?:{name,type,size}}`. Use the returned `nextOffset` and `next` cursors even when filtering leaves an empty page. Scribe accepts up to 50 previously displayed message IDs per view or statistics request. The optional `profileScope` is an opaque key unique to the paired session and account. Use it only for preferences from separately authored examples.

Text messages can use up to 4,096 UTF-16 code units. A [file upload](attachments.md) takes one local file and an optional caption of up to 1,024 code units. Each file preview includes `file:{name,type,size,sha256}` and uses the same one-time decision as a text message. Cancel the pending revision with `approve:false` before editing. Discard all room data when leaving the screen, losing pairing, changing account or revoking access. Never queue a send offline.

## Verification

Exercise discovery, room grants, account changes, revocation during reads, viewed-message receipts, exact draft confirmation, duplicate decisions, send-result races, timeouts, restart and authorship filters with an injected transport. Verify native loading with an offline version query only. A real account login, room read or outgoing delivery requires a separate owner decision.
