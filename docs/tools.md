# Private agent tools

Piteser can run a bounded investigation against specifically configured resources. It uses the existing journal for Slack and Telegram. A GitHub or AWS target is independent of chat ingestion. Nothing is enabled by default.

## Configuration

Place `tools.json` inside the private Piteser data directory (default `~/.local/share/piteser/ingest`). Keep directory access restricted to the host operator. Omit any unneeded integration. The example identifiers below are fictional. Replace the conversation IDs with exact stored IDs from a trusted receipt.

```json
{
  "github": {
    "repository": "example/api",
    "read": { "private": ["owner", "investigator"] }
  },
  "aws": {
    "target": {
      "profile": "staging-read",
      "accountId": "123456789012",
      "region": "us-east-1",
      "cluster": "staging",
      "service": "api",
      "logGroup": "/ecs/staging/api"
    },
    "service": { "private": ["owner", "investigator"] },
    "logs": { "private": [] }
  },
  "slack": {
    "accountId": "TTEST:ATEST",
    "channelId": "CENGINEERING",
    "threadId": "1798422300.000000",
    "read": { "private": ["owner", "investigator"] }
  },
  "telegram": {
    "accountId": "12",
    "channelId": "42",
    "threadId": "main",
    "read": { "private": ["owner"] }
  }
}
```

Set `PITESER_TOOLS=on` in the host environment or the private root `.env`. Run `npm run tools -- list` to inspect owner access without executing tools. The host account needs the GitHub CLI signed into github.com for the selected repository (Actions and Checks read), or the AWS CLI with the specified profile and read access to the configured ECS service or CloudWatch log group. Use dedicated identities with the minimum provider access. The adapter checks the selected AWS account on each request.

To ask a question, set `PITESER_AGENT_URL` to a complete HTTPS or HTTP loopback Chat Completions endpoint, `PITESER_AGENT_MODEL` to a model supporting function calls and optionally `PITESER_AGENT_API_KEY`. Only configure a provider trusted to process the prompt and all permitted tool results. Redaction is best effort. Keep secrets out of command arguments, which can appear in shell history.

```sh
npm run tools -- ask "What failed in the latest staging build?"
```

## Access model

Each configuration describes one fixed target per integration. A reader role is bound to that resource for each named principal and audience. Both the caller and investigator need a grant. The example leaves logs unavailable and illustrates why granting the owner alone cannot expose Telegram messages to the model. An optional `channel` array alongside `private` represents a separate audience. It never enables channel delivery.

The owner command uses private output. Tool calls can request a search term, workflow run number or commit SHA where appropriate. They cannot set identity, connection, profile, repository or output audience. The host filters tool discovery and checks each invocation. SQLite records bounded decision metadata in `tool-audit.sqlite` alongside the journal. Prompts, arguments, tool results and model answers are excluded from this audit table.

Journal tools return up to ten recent matching excerpts in one thread. GitHub returns bounded pages of runs, failed jobs or checks. AWS returns service events and one page of recent log messages. Results may be truncated. Missing permissions, an unavailable CLI or failed provider reads produce tool failures. Model answers are advisory.

## Review a GitHub retry

The paired workspace can optionally retry the failed jobs of one GitHub Actions run. Only enable this on a private owner installation where every paired device is trusted to approve changes. Set `retry` to `true` inside the specific `github` configuration. The host GitHub CLI needs Actions write access to that repository. This creates an owner-only review path. Models and automation cannot submit or approve retries. The ordinary unpaired web server cannot use live tools. Demo mode simulates the provider.

A proposal pins the repository, workflow run ID and attempt for ten minutes. Approval reloads the configuration, checks the grant, consumes the proposal and verifies the current failed attempt immediately before requesting the retry. A concurrent external retry can still race this check because GitHub accepts only the run ID. A submitted request does not establish that a build passed. Failed or interrupted submissions may have reached GitHub. Check the run there before taking further action. Piteser never automatically repeats a claimed action. Rejected, failed and expired proposals for the same attempt cannot be reopened. Approval history stays in the private `approvals.sqlite` database.
