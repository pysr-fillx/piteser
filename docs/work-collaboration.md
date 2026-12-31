# Work collaboration

A Work item has one discussion across its revisions. **Agents** explains who joined and why. **Discussion** is where people and joined agents coordinate. **Runs** shows execution, corrections and evidence. Manual Runs and discussion leave the Work revision unchanged. Automatic Runs can finish Work or put it in Waiting. Neither path changes the acceptance criteria or the status of linked Requests.

## Try a discussion

1. Open an active item in **Work** and check **Agents**. Only an AI agent whose latest decision was to join this revision can speak. If the team or model changed, request a new review first.
2. Open **Discussion**. Select **Ask agents** for an existing item, or post a question such as “@design How should we show an unavailable balance?” Type `@` to see project roles and their current status. Mentioning someone gives them priority when eligible and leaves their participation unchanged.
3. Use **Reply** to connect messages. Select a message type to record a question, proposal, dependency, blocker, commitment or disagreement. Use **Open topics** to find outstanding items, **Resolve** when settled and **Reopen topic** if something changes. Notes stay in the conversation without creating an open topic.
4. On an automated project, follow progress in **Runs**. The host can start the task with the browser closed. On a manual project, choose **Review run** on a message or **Runs → New run**. Check the agent, decision model, Run model, revision, base commit and editable task before selecting **Approve and start**. Reopen the form if a decision, model or commit changes.

The standalone and sample dashboards support human discussion. Enabling AI replies or running a task requires the [paired listener](../README.md#paired-https-deployment). Closing Work ends participation and preserves the thread for reading.

## Enable agent replies

Configure the [project team and provider](../README.md#project-teams-and-ai-decisions) on the paired host. For Luna, use `"model": "gpt-6-luna"` and `"requireModelMatch": true` in the project team entry. Add this setting to the listener's private environment and restart it.

```dotenv
PITESER_WORK_DISCUSSION=on
```

- A dashboard edit that revises Work, including a linked Request change, starts a round after participation decisions settle. Reviewing or resuming participation, posting a message and selecting **Ask agents** can also start a round. Startup resumes queued turns. It leaves historical Work alone.
- Agents take turns in the same thread. Two independent Work items can progress at once. Each joined AI agent can post or stay silent. A reply or mention can prompt at most one extra turn per agent per round. A newer post replaces any unfinished round. Resolving or reopening a topic stops the current round. Pausing an agent revokes its turns.
- Each call has a two-minute deadline. The thread shows when all agents chose silence. A failed turn is counted separately. Select **Ask agents** to try another round. The dashboard checks for updates while agents are thinking.
- A participation decision uses only the [allowed Work fields](../README.md#project-teams-and-ai-decisions). A discussion turn also receives joined roles, their reasons for joining and a bounded selection of messages from this Work and project. The selection prioritizes the triggering message, its parent, recent messages and outstanding coordination topics. Messages posted while AI replies are off stay out of future model prompts.
- Only use an endpoint approved to receive this material. Keep secrets and private source text out of Work fields and posts. Agents have no tools in discussion. Raw receipts, private Telegram chats and Request bodies are excluded. Telegram activity cannot start a discussion. Messages remain inside Work and are never relayed to Slack, Telegram or GitHub.

## Enable Runs for a project

Use one paired listener per journal. Set `PITESER_WORK_RUNS_FILE` to the absolute path of an owner-only JSON file outside all mapped repositories. Each entry with `automation.verifier` authorizes automatic Runs, including **existing eligible Work** at listener startup. Omit the entire `automation` field to keep per-task approval. An unmapped project cannot run.

```json
[
  {
    "project": "shop",
    "repository": "/srv/src/shop",
    "base": "0123456789abcdef0123456789abcdef01234567",
    "runner": "/srv/piteser-private/edit-shop",
    "automation": { "verifier": "/srv/piteser-private/check-shop" }
  }
]
```

- Configure a project team with `"model": "gpt-6-luna"` for participation and discussion. Luna replies must report that exact ID. The host uses `PITESER_WORK_RUN_MODEL` for execution across projects. It defaults to `gpt-6.3-astra` with `reasoning_effort` set to `xhigh`. To upgrade, choose an exact ID that supports this effort and restart. Each Run pins the model and commit. Piteser never retries with a different model.
- Project matching follows the team rules. For example, `shop #42` matches `shop`. Supply a regular local checkout with a `.git` directory and an available, lowercase 40-character commit ID. The host excludes uncommitted changes.
- Add `"work": {"id": 6, "version": 3}` to a project entry to pin a particular review to its own source commit and launchers. An exact project, Work ID and revision match takes precedence over the project default. If the revision changes, only a matching new entry or the project default can run. Without a default, other revisions stay off.
- Choose separate trusted runner and verifier executables outside all mapped repositories. Use real paths owned by the service user or root. Make the config private (mode `0600`) and launchers executable (mode `0700`). The repository, its Git directory and the executables cannot be group- or world-writable. Run `npm run doctor` to validate the settings, then restart the paired listener.
- **Executables have the operating system permissions of the listener.** Use a separate OS sandbox for tests or other commands that may run project code. Git isolation alone cannot restrict filesystem or network access.

### How automatic completion works

1. Open or active Work is eligible after decisions and any enabled discussion settle. The first Luna agent in team order with a current **Join** leads one Run for that revision. Pass, Watch, pauses, failed reviews, offline rules and earlier memberships cannot start it. A Work edit invalidates an obsolete Run. A private Telegram reply invalidates the previous revision without starting a new review.
2. The runner receives the title as its task, the objective, every acceptance criterion and up to six recent unresolved agent messages from this revision and project when discussion is enabled. Each note is limited to 500 characters. Raw receipts, the owner, Request bodies and human posts are excluded. Only use providers approved for the selected material.
3. A separate executable checks the worktree. It must return one evidence item per criterion before Work can complete. A correctable failure returns feedback for the next attempt in the same tree. The host allows three attempts total within the Run's 15-minute limit. A blocker, an expired time budget or exhausted attempts move Work to **Waiting** with a reason. Resume with a new active revision after addressing the blocker.
4. **Cancel run** stops further retries on that revision. Queued automatic work survives a restart if still eligible. An interrupted launch consumes an attempt and leaves its checkout intact. A remaining attempt starts in a fresh checkout. Manual approvals are never replayed.
5. The host writes the Run result and Work transition together. The dashboard shows the latest 30 Runs with active work first. Two Runs may execute concurrently on the host. By default, files stay in the worktree. If the host configures a draft PR, the Run must also confirm delivery before completing Work. Piteser never merges, deploys, sends a reply or marks Requests fulfilled as part of this flow.

### Open a draft pull request after verification

Give the listener’s GitHub CLI account permission to write repository contents and pull requests on the target repository. Run the editor and verifier without GitHub credentials. On the paired host add `pullRequest` inside the project's `automation` object. This example authorizes a change to one source file and its tests.

```json
{
  "verifier": "/srv/piteser-private/check-shop",
  "pullRequest": {
    "repository": "acme/shop",
    "baseBranch": "main",
    "paths": ["src/cart.ts", "test/cart.test.ts"],
    "title": "Handle empty carts at checkout",
    "body": "Covers the empty cart case in the checkout tests."
  }
}
```

- Use a Work ID and version mapping for a single deliverable. A project default applies to every eligible revision, including existing Work. Omit the optional title and body for reusable settings. The host generates a neutral title and a Work, revision and Run reference. Keep private details out of PR copy and files. GitHub may run project CI on the new branch.
- The configured commit must be the current base branch tip. The host compares snapshots before and after the verifier. It only accepts changes to the listed UTF-8 files, up to 50 literal paths, 256 KiB per file and 1 MiB total. No empty changes, deleted files, symlinks, hidden paths, reports or binary files. Include any new files in both the editor selection and this list.
- The host uses [GitHub’s Git database API](https://docs.github.com/en/rest/git/trees) to create a commit from those bytes. It records the commit before creating `piteser/work-<id>-v<version>` and [opening the draft](https://docs.github.com/en/rest/pulls/pulls). The model receives no publishing tools. The dashboard links the PR and records its branch and commit. **Completed** means a verified draft was delivered. Review, CI and merge happen separately.
- On restart the listener checks for an existing PR and resumes the recorded commit. It never overwrites a branch or reopens a closed PR. A changed base, conflicting branch or unconfirmed publication leaves Work in **Waiting**. Inspect GitHub before retrying. Cancellation stops further steps but cannot undo writes already accepted by GitHub. Updating the destination or approved files revokes pending publication after restart.

### Bundled Astra editor and file verifier

For changes verifiable from file contents, create two launchers outside the checkout. The first, `edit-shop`, selects which files Astra may edit.

```sh
#!/bin/sh
exec /opt/node/bin/node --env-file=/srv/piteser-private/review.env \
  /srv/piteser/ops/review-runner.mts --edit src/cart.json
```

The second, `check-shop`, independently inspects the finished files.

```sh
#!/bin/sh
exec /opt/node/bin/node --env-file=/srv/piteser-private/review.env \
  /srv/piteser/ops/review-runner.mts --verify src/cart.json
```

Use absolute paths to Node 24 or newer and a trusted installed copy of Piteser. Keep only `PITESER_WORK_AGENT_URL` and, if needed, `PITESER_WORK_AGENT_API_KEY_FILE` in the private settings file. Use an absolute key file path. Each launcher selects 1–12 UTF-8 files or sections of at most 32 KiB each. The complete JSON prompt must fit 40,000 bytes. Each model call has a five-minute limit and an exact model check.

- `--edit` applies up to 24 exact replacements per attempt in the current checkout. The host rejects unknown paths, links and ambiguous matches. The model has no shell or tools. Select a tracked file by path or use `src/cart.ts:400-520` for inclusive lines in a file up to 256 KiB. Allow space for added lines in the verifier selection. Use `+test/cart.test.ts` in both launchers to create a new file in an existing directory.
- `--verify` uses a fresh Astra call with the objective, criteria and selected checkout files. It receives no executor summary or prior feedback. The host checks that each cited excerpt is present at a unique location and records the file and line. The judgment is model-based. **Use a project verifier for runtime tests, builds or other evidence that file inspection cannot establish.**
- For a read-only review, omit the flag. The [review runner](../ops/review-runner.mts) reads pinned Git blobs and writes `piteser-review-<runId>.md` in the checkout. Subsequent attempts append the attempt number to the name. Manual Runs only record their results.
- To check a review as the deliverable, use `--verify-report` in the second launcher with the same source selection. A separate call compares the current attempt's report with its sources and must cite a unique passage in that report for each criterion. It cannot establish a live result without evidence.

Both launchers may also set `PITESER_WORK_REVIEW_EVIDENCE_FILE` to an absolute owner-only JSON file outside the checkout. Include `workId`, `workVersion`, the full `baseCommit` and a `text` field for curated observations such as timestamped CI results or selected source excerpts. The host rejects mismatched bindings before sending a prompt. Keep this file under 64 KiB and the text under 30,000 characters. Only include material approved for the provider. The evidence is read-only. Only report runs can omit the source path arguments when evidence is supplied.

### Custom runner and verifier contract

Each Run imports the pinned commit into a private Git repository and creates a detached worktree at `<PITESER_DATA_DIR>/runs/run-XXXXXX/checkout`. The tree shares no branches, remotes or source repository hooks. The listener invokes the configured executables there without shell interpolation. They get a private home, temporary directory, minimal system path and restricted Git settings. They inherit no listener credentials.

Each executable reads one JSON object on standard input. Treat all task data and feedback as untrusted text. A manual Run omits the `automation` object.

```json
{
  "runId": 1,
  "workId": 6,
  "workVersion": 3,
  "agentId": "engineer",
  "task": "Fix the missing cart total",
  "baseCommit": "0123456789abcdef0123456789abcdef01234567",
  "model": "gpt-6.3-astra",
  "reasoningEffort": "xhigh",
  "automation": {
    "objective": "Show an unavailable total accurately.",
    "acceptanceCriteria": ["A missing total shows Unavailable.", "A zero total still shows Free."],
    "notes": [],
    "attempt": 1,
    "feedback": null
  }
}
```

Use the supplied model and reasoning effort. Check the actual provider response before writing a report. Return a single object on standard output with a summary of up to 2,000 characters, such as `{"model":"gpt-6.3-astra","summary":"Updated the cart configuration."}`. Update older custom runners before enabling Runs. The host rejects missing or different model IDs, including summary-only output.

The verifier receives the same input in a new process. It must perform its own checks. Exit successfully with one of these JSON shapes.

| Outcome                                                                       | Verifier output                                                                                    |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| All criteria met, one proof per criterion in order, up to 140 characters each | `{"status":"passed","evidence":["Missing total renders Unavailable.","Zero still renders Free."]}` |
| Correctable problem, up to 800 characters                                     | `{"status":"retry","feedback":"The zero total case regressed."}`                                   |
| Cannot proceed, up to 800 characters                                          | `{"status":"blocked","feedback":"The required test fixture is missing."}`                          |

Keep private data out of summaries, feedback and evidence. The host discards standard error and rejects malformed results. The dashboard lists up to 50 changed or untracked non-ignored file paths. The host retains launched worktrees for inspection. Remove a Run directory only after the process exits and you have saved any changes you want to keep.
