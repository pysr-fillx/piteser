# Work collaboration

A Work item has one discussion across its revisions. **Agents** explains who joined and why. **Discussion** is where people and joined agents coordinate. **Runs** records approved tasks and their results. Each feature works independently. Posting, resolving a topic, or running a task leaves the Work revision and its acceptance criteria unchanged.

## Try a discussion

1. Open an active item in **Work** and check **Agents**. Only an AI agent whose latest decision was to join this revision can speak. If the team or model changed, request a new review first.
2. Open **Discussion**. Select **Ask agents** for an existing item, or post a question such as “@design How should we show an unavailable balance?” Type `@` to see project roles and their current status. Mentioning someone gives them priority when eligible and leaves their participation unchanged.
3. Use **Reply** to connect messages. Select a message type to record a question, proposal, dependency, blocker, commitment or disagreement. Use **Open topics** to find outstanding items, **Resolve** when settled and **Reopen topic** if something changes. Notes stay in the conversation without creating an open topic.
4. To follow up with an approved task, choose **Review run** on a message or **Runs → New run**. Check the agent, Work revision, base commit and task text before selecting **Approve and start**. The task is editable. If the decision or base commit changes while you review, reopen the form to confirm the new details. Only the approved text and Run identifiers go to the runner.

The standalone and sample dashboards support human discussion. Enabling AI replies or running a task requires the [paired listener](../README.md#paired-https-deployment). Closing Work ends participation and preserves the thread for reading.

## Enable agent replies

Configure the [project team and provider](../README.md#project-teams-and-ai-decisions) on the paired host. For Luna, use `"model": "gpt-6-luna"` and `"requireModelMatch": true` in the project team entry. Add this setting to the listener's private environment and restart it.

```dotenv
PITESER_WORK_DISCUSSION=on
```

- A dashboard edit that revises Work, including a linked Request change, starts a round after participation decisions settle. Reviewing or resuming participation, posting a message and selecting **Ask agents** can also start a round. Startup resumes queued turns. It leaves historical Work alone.
- Agents take turns in the same thread. Two independent Work items can progress at once. Each joined AI agent can post or stay silent. A reply or mention can prompt at most one extra turn per agent per round. A newer post replaces any unfinished round. Resolving or reopening a topic stops the current round. Pausing an agent revokes its turns.
- Each call has a 50-second deadline. The thread shows when all agents chose silence. A failed turn is counted separately. Select **Ask agents** to try another round. The dashboard checks for updates while agents are thinking.
- A participation decision uses only the [allowed Work fields](../README.md#project-teams-and-ai-decisions). A discussion turn also receives joined roles, their reasons for joining and a bounded selection of messages from this Work and project. The selection prioritizes the triggering message, its parent, recent messages and outstanding coordination topics. Messages posted while AI replies are off stay out of future model prompts.
- Only use an endpoint approved to receive this material. Keep secrets and private source text out of Work fields and posts. Agents have no tools in discussion. Raw receipts, private Telegram chats and Request bodies are excluded. Telegram activity cannot start a discussion. Messages remain inside Work and are never relayed to Slack, Telegram or GitHub.

## Enable Runs for a project

Runs are optional. They work independently of the discussion setting. Use one paired listener per journal. Set `PITESER_WORK_RUNS_FILE` to the absolute path of an owner-only JSON file outside all target repositories. Replace the example paths and commit with values from the host.

```json
[
  {
    "project": "shop",
    "repository": "/srv/src/shop",
    "base": "0123456789abcdef0123456789abcdef01234567",
    "runner": "/srv/piteser-private/review-shop"
  }
]
```

- Project matching follows the team rules. For example, `shop #42` matches `shop`. Supply a regular local checkout with a `.git` directory and an exact, available, lowercase 40-character commit ID. Pending changes in the source checkout are excluded.
- Keep the trusted executable outside all mapped repositories. Use real paths owned by the service user or root. Make the config private (mode `0600`) and the launcher executable (mode `0700`). The repository, its Git directory and the executable cannot be group- or world-writable. Run `npm run doctor` to validate host settings and restart the paired listener after changing them.
- Git isolation protects the source checkout from ordinary edits. **The runner executes with the operating system permissions of the listener.** Use a trusted launcher and add an OS sandbox if a runner may execute untrusted project code. Git isolation alone cannot restrict filesystem or network access.

Each approved Run imports the pinned commit into a private Git repository and creates a detached worktree at `<PITESER_DATA_DIR>/runs/run-XXXXXX/checkout`. It has no shared branches, remotes or source repository hooks. The listener invokes the configured executable in that directory without shell interpolation. It supplies a private home and temporary directory, a minimal system path and restricted Git settings. It does not forward listener credentials.

The executable reads one JSON object from standard input. Treat the task as untrusted text.

```json
{
  "runId": 1,
  "workId": 6,
  "workVersion": 3,
  "agentId": "engineer",
  "task": "Review keyboard focus and describe the missing checks.",
  "baseCommit": "0123456789abcdef0123456789abcdef01234567"
}
```

Exit successfully with a single JSON object on standard output, such as `{"summary":"The dialog needs a visible focus indicator."}`. Keep the summary within 2,000 characters and omit private data. The server discards standard error and rejects invalid results. Put deliverables in the checkout. The dashboard shows the summary, base commit, relative worktree path and up to 50 changed or untracked non-ignored file paths on success.

A maximum of two Runs can execute concurrently, with one active Run per agent per Work. Each Run has a 15-minute limit. Cancel it in **Runs**. Revising Work or revoking participation cancels obsolete tasks. After a listener restart, unfinished Runs are marked failed and require fresh approval. The dashboard shows the latest 30 Runs with active work first. The host retains launched worktrees for inspection. Remove a Run's directory only after the process has exited and you have saved any changes you want to keep. Piteser never automatically pushes, merges, deploys or marks Work complete.

### Example Luna reviewer

The included [review runner](../ops/review-runner.mts) is a tool-free example for text reviews. Place a launcher like this outside your source repository. Use absolute paths to Node 24 or newer, a private settings file and a trusted installed copy of Piteser.

```sh
#!/bin/sh
exec /opt/node/bin/node --env-file=/srv/piteser-private/review.env \
  /srv/piteser/ops/review-runner.mts src/dialog.ts README.md
```

Keep only `PITESER_WORK_AGENT_URL` and, if needed, `PITESER_WORK_AGENT_API_KEY_FILE` in the private review environment. Use an absolute key file path. Choose only files that the endpoint may receive. The launcher selects 1–12 tracked UTF-8 text files, each at most 32 KiB. The complete JSON prompt, including the task, must fit 40,000 bytes. The reviewer reads committed blobs, ignores local changes and never follows checkout symlinks. It requires the provider to return `gpt-6-luna`, writes `piteser-review-<runId>.md` and returns the same text to the dashboard. It does not edit application files or run project tests.
