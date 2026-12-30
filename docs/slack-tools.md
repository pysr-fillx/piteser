# Investigate from a private Slack DM

The owner can ask Piteser to investigate a deployment or find a message using [configured read tools](tools.md). This mode is off by default. When enabled, **every eligible direct message from the configured Slack owner** uses the investigator. Channel mentions, including the owner's, continue to use the text-only Slack agent.

## Enable

1. Configure [Slack replies](../README.md#enable-timed-agent-replies-in-slack), including the ordinary `PITESER_SLACK_AGENT_*` settings for mentions.
2. Configure [private agent tools](tools.md), including `PITESER_AGENT_URL`, `PITESER_AGENT_MODEL` and an optional `PITESER_AGENT_API_KEY`. The private model receives the prompt and any permitted results it requests, which may contain sensitive data. Choose a provider trusted for those sources.
3. Grant both `owner` and `investigator` private read access to at least one resource in `tools.json`. If you configure a Slack journal thread, its `accountId` must match this listener's `SLACK_TEAM_ID:SLACK_APP_ID`. The DM does not expand access to any other thread.
4. Set all three switches in the listener's private environment, run `npm run doctor` and restart the listener.

```dotenv
PITESER_SLACK_REPLIES=on
PITESER_TOOLS=on
PITESER_SLACK_TOOLS=on
```

The doctor checks the tool configuration and grants locally alongside the normal Slack identity and scope checks. It sends no prompt, executes no tools and posts no messages. Use `npm run tools -- list` to inspect the owner's access.

## Delivery and shutdown

Piteser reloads the private configuration file for each investigation. It checks grants for the private audience before retrieving data, records tool decisions in the local audit log and edits the placeholder in the originating DM. The investigator has a 90-second budget within the existing Slack reply deadline. It cannot approve writes. If configuration, access or the model fails, the DM gets a generic failure message. The listener never retries a private investigation through the text-only agent.

Set `PITESER_SLACK_TOOLS=off` and restart to restore ordinary text-only DM replies. To stop Slack replies altogether, turn off both `PITESER_SLACK_TOOLS` and `PITESER_SLACK_REPLIES` and restart.
