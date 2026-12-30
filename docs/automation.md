# Private workflow and alarm investigations

The operator command accepts a single verified delivery from standard input. It reads up to 1 MiB of UTF-8 JSON. Use a trusted local file or an upstream receiver that authenticates the sender and verifies the delivery before piping the body here. The command does not verify webhook signatures, subscribe to providers or expose an HTTP endpoint. Anyone able to feed the command can initiate allowed investigations. Keep the command and its input private.

## Record an event

Follow [Private agent tools](tools.md) to set `PITESER_TOOLS=on` and configure `tools.json` in the private data directory. For GitHub, configure the repository. For AWS, also set `alarmName` on the AWS entry alongside `target`. Leave `automate` off to store receipts without invoking a model.

The GitHub input is a completed `workflow_run` failure for the configured repository. The run ID and attempt identify a failure. Missing attempt numbers default to 1. This example uses synthetic data.

```json
{
  "action": "completed",
  "repository": { "full_name": "example/api" },
  "workflow_run": { "id": 42, "run_attempt": 1, "status": "completed", "conclusion": "failure" }
}
```

CloudWatch input is an EventBridge alarm transition to `ALARM`. The account, region and alarm name must match the configured target. If a resource ARN is present it must identify the same alarm. The EventBridge ID identifies the delivery.

```json
{
  "source": "aws.cloudwatch",
  "detail-type": "CloudWatch Alarm State Change",
  "id": "11111111-2222-4333-8444-555555555555",
  "account": "123456789012",
  "region": "us-east-1",
  "detail": { "alarmName": "api-errors", "state": { "value": "ALARM" } }
}
```

Save one event to a local file and run the command in the Piteser checkout.

```sh
npm run automate < delivery.json
```

A matching delivery records only its source, target, stable ID, receipt time and processing metadata. Titles, alarm reasons and raw payloads are discarded. A repeated delivery keeps the original decision. Enabling automation later leaves previous passive receipts unchanged.

## Enable private investigation

Configure a trusted Chat Completions provider as described in [Private agent tools](tools.md). Set `automate` to `true` on each desired source in `tools.json`. The following example allows both triggers to read GitHub checks and ECS events while keeping CloudWatch log contents unavailable.

```json
{
  "github": {
    "repository": "example/api",
    "automate": true,
    "read": { "private": ["monitor", "investigator"] }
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
    "alarmName": "api-errors",
    "automate": true,
    "service": { "private": ["monitor", "investigator"] },
    "logs": { "private": [] }
  }
}
```

The `monitor` service and `investigator` agent each need private read access on the triggering source. They can also use other GitHub and AWS reads that both identities hold. The host CLI identity still needs provider permissions. Slack, Telegram, external replies and write operations are unavailable to these runs. The model receives a fixed question containing validated event identifiers and may receive permitted tool results.

With a model configured, the command attempts only the newly stored eligible delivery. If no model is configured, the receipt stays queued. After configuring the model, process up to 20 queued deliveries matching the current targets and enabled rules with the following command.

```sh
npm run automate -- drain
```

The command prints the delivery outcome and counts of attempted and failed investigations. Invalid command input, setup errors or failed investigations produce a nonzero exit. Unrelated or out-of-scope JSON events return `ignored`.

Private reports and status stay in `automation.sqlite` under the data directory. Treat these as sensitive records. Redaction is best effort. A failure records no provider exception. Each investigation is claimed before contacting the model, so an interrupted worker can leave a `running` record. Neither a restart nor a duplicate delivery retries a claimed run. Review the run ID against the tool audit and investigate manually if needed.
