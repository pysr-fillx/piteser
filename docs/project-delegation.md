# Project access for specialists

The paired app can include read-only evidence in a specialist chat, a task report or a Board delegation. This evidence goes to the selected model. The specialist can cite it in a report that Piteser and the owner can read. Regular Board invitations and tasks started in messaging channels receive no project evidence.

| Specialist          | Git scope                           | Optional AWS reads                      |
| ------------------- | ----------------------------------- | --------------------------------------- |
| CashMine Engineer   | Configured Cashmine-ai repositories | Regional CloudWatch metric alarm counts |
| CashMine Maintainer | Configured Cashmine-ai repositories | None                                    |
| FillX Engineer      | Configured FillX-io repositories    | Regional CloudWatch metric alarm counts |

## Repository snapshots

Put `specialist-projects.json` in `PITESER_DATA_DIR` with mode `0600`, owned by the service user. The default directory is `~/.local/share/piteser/agent`. Restart the service when changing settings. The separate `projects.json` list for local Slack research does not grant specialist access.

```json
[
  {
    "repo": "Cashmine-ai/example",
    "path": "/srv/projects/example",
    "ref": "refs/remotes/origin/main"
  }
]
```

Use up to twelve trusted local Git checkouts with their own `.git` directory. Check each remote against its configured repository name. Keep the selected refs current outside the service. The reader resolves a commit for each run and skips local changes. It performs no checkout, network fetch or repository write.

The model receives a limited map of repository names, revisions, conventional directories, workflow paths and up to eight keyword hits with paths and line numbers. The reader omits source lines. Broad queries rank candidate filenames and inspect a sample of up to 64 files per repository. A sample or an empty result cannot prove a running service is absent.

## AWS

For an engineer that needs CloudWatch information, install the AWS CLI and configure a service-user profile. Store `specialist-aws.json` beside the repository settings with mode `0600`. Replace the example account, exact assumed role name and region with verified values. For a second engineer, use a separate `fillx-engineer` entry and its own profile.

```json
{
  "cashmine-engineer": {
    "profile": "cashmine-agent",
    "region": "ap-southeast-1",
    "accountId": "000000000000",
    "role": "ExampleReadOnlyRole"
  }
}
```

The host checks identity with `sts get-caller-identity` for an explicit AWS or CloudWatch request. A matching account and role allow a fixed `cloudwatch describe-alarms` query. Only regional metric alarm counts by state go to the model. Unverified identity, expired sign-in or missing permissions produce an unavailable result. Mixed-project delegations skip AWS reads. Models cannot choose a profile, issue CLI commands or change infrastructure.

For an authorized CashMine host check, the engineer should use AWS Systems Manager **StartSession**. Prefer its own live session if the account, role, region and target still match. Otherwise request a new session. This is guidance for the handoff. The current connector does not launch or attach to interactive shells. A report must identify any host checks still outstanding.

## Delivery and recovery

Board creation and the start of a delegated run commit together. Each turn consumes a journal receipt. Piteser verifies each bot snapshot before the run and again before that turn. If a specialist changes, a model fails or the service restarts, completed comments remain available and the owner can review the team before retrying. Reopening a handoff from chat or Slack returns to the same post. Deleting the post removes its private Board history separately from the original conversation.
