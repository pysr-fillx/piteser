# Piteser

Piteser receives new Slack and Telegram events and saves them in a private SQLite database. There is no web server, device pairing, message composer, agent, model, automation, or publisher. Text such as `ping`, `approve`, or `ask` is stored verbatim. It cannot trigger an action or a reply.

## Start the listener

Use Node.js 24 or newer and npm. Run these commands in the repository.

```sh
npm ci
npm run init
```

Fill in one or both groups in the private `.env` file. [The template](.env.example) lists the settings. Keep unused groups blank. A partially configured source fails startup.

- **Slack** uses Socket Mode. Install the app with [the manifest](manifest.json) and create an app-level token with `connections:write`. Set the workspace, app and human owner IDs, bot token and app token. The bot needs only `im:history` and `app_mentions:read`. Invite it to channels where it should receive mentions.
- **Telegram** uses the Bot API. Set `TELEGRAM_BOT_TOKEN` and the numeric `TELEGRAM_OWNER_ID`. Use a single long poller per token with no active webhook.

```sh
npm run doctor
npm start
```

The diagnostic command verifies the configured bot identities with Slack `auth.test` and Telegram `getMe`. It does not start receiving events or test delivery. The listener opens Socket Mode and/or polls `getUpdates`. Stop it with Ctrl+C or SIGTERM.

## What is recorded

| Source   | Accepted events                                                                                                    | Delivery key                |
| -------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| Slack    | Human owner's direct messages and explicit app mentions from the configured workspace, including threaded mentions | Workspace, app and event ID |
| Telegram | Owner's private bot messages including text, supported documents and photos                                        | Bot ID and update ID        |

The adapters check the installation, sender and channel before writing. Slack rejects self-events, wrong workspaces, unrelated channel messages and edits. Telegram rejects groups, forwards, protected messages, bot senders and messages from other users. There is no history scan or backfill.

The listener saves references to Slack files hosted for the sender and to Telegram documents and photos. It never downloads files. The attachment JSON always has `ref`. Missing `name`, `type` and `size` fields are omitted. A reported zero-byte size stays zero. Telegram photos use the highest available resolution, with byte size as a fallback. The listener labels that variant `photo.jpg` and `image/jpeg`.

### Delivery outcomes

On shutdown the listener prints counts for each source since startup. Only stored events create rows.

| Outcome     | Meaning                                                                         |
| ----------- | ------------------------------------------------------------------------------- |
| `stored`    | SQLite committed a new event.                                                   |
| `duplicate` | This delivery key already exists. The original row stays unchanged.             |
| `ignored`   | The delivery falls outside the configured scope or has no supported content.    |
| `invalid`   | The connector could not validate a delivery or identify the updates in a batch. |

Slack acknowledgments carry an empty payload. Telegram processes each batch in update ID order and confirms earlier deliveries with the next polling offset. Invalid messages with a known delivery ID are skipped. If any Telegram update lacks a usable ID, the listener retries the batch at the same offset.

A write failure leaves the affected delivery unacknowledged and uncounted. A redelivery after a restart or lost acknowledgment cannot create a second row. Providers can stop retrying, so investigate storage errors promptly.

### Adding a source

Implement the [connector interface](packages/core/src/index.ts) and register the configured connector in the [CLI](apps/bot/src/main.ts). Validate incoming data inside the connector and call `ingest` with an allowlisted event, `ignored` or `invalid`. Confirm delivery only after that call returns. On `stop()`, finish or cancel outstanding reads before the listener closes SQLite. The [listener](apps/bot/src/listener.ts) handles storage and counts for every connector.

### Storage

The default file is `~/.local/share/piteser/ingest/events.sqlite`. Set `PITESER_DATA_DIR` to choose a private directory. The listener opens a separate file even if the directory also contains a legacy `piteser.sqlite`. It never reads or migrates old tasks, sessions or conversations.

The [events table](apps/bot/src/store.ts) records source, account, provider event ID, message and thread IDs, sender, original text, attachment metadata and timestamps in Unix milliseconds. `seq` is local insertion order. Treat the database and its journals as private message data. Rows are retained until you remove them. Use SQLite-aware backups.

To check counts without printing message text, use the following query with the path adjusted for any custom directory.

```sh
sqlite3 -readonly "$HOME/.local/share/piteser/ingest/events.sqlite" \
  'SELECT source, kind, count(*) FROM events GROUP BY source, kind'
```

### Moving from a previous release

Stop the old listener before switching. Remove unused credentials and any public route to the old web server. Updating the manifest in this repository does not change an installed Slack app. Apply the read-only bot scopes to the installation and reinstall as needed. See the [macOS supervisor instructions](ops/README.md) for the release staging change.

## Offline verification

```sh
npm run demo
npm test
npm run check
```

The demo uses a loopback Socket Mode connection and a temporary database. The deterministic simulations replay Slack redelivery, Telegram rate limits and write failures, and release transitions on a virtual clock. The ingestion scenario uses fast-check to generate 32 schedules per seed with missing file fields, shuffled batches, disconnects, retries and lost acknowledgments. It checks both sources against the expected rows in SQLite. All fixtures are synthetic.

To reproduce a generated run, use the seed printed by the simulator.

```sh
PITESER_SIM_SEED=42 PITESER_SIM_REPLAYS=3 npm test -- ingestion
```

The runner compares observations across replays. The full check also runs type checking, lint, formatting and integration tests.
