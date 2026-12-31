# Project intake

Open **Work → Intake** to see why an event needs attention, inspect its sources and review a suggestion. On a phone, open the Work view picker first. The count beside Work includes proposals, suggested links, notifications, escalations and failures awaiting review.

## Try it offline

1. Run `npm run demo:web` and open [sample intake](http://127.0.0.1:4174/work?view=intake).
2. Choose **Policies → New policy**. Enter a project and describe what matters. Choose **Manual** and select **Share event text with the intake model**.
3. Choose **Save paused**, then **Enable** and **Enable policy**.
4. In **Ingestion → Manual**, submit a note such as “Can someone check the mobile checkout flow?” Return to Intake and open the proposed Request.

The sample uses a scripted model. It proposes a Request when text is available and watches metadata-only events. It makes no network calls to a provider.

## Enable the paired host

Intake is off by default. Use a [paired listener](../README.md#paired-https-deployment) and an approved Chat Completions endpoint. Set `PITESER_INTAKE_MODEL` to its exact model ID. Intake shares `PITESER_WORK_AGENT_URL` and the optional `PITESER_WORK_AGENT_API_KEY` or `PITESER_WORK_AGENT_API_KEY_FILE`. The response must identify the configured model. Restart the listener. The standalone local dashboard cannot configure live intake.

In **Work → Intake → Policies**, add one policy per project. Choose the same project name as the Work team, add one or more source scopes, select event types, and specify an hourly model budget. Use a policy such as this one for a release team.

> Watch staging failures for a retry. Flag production outages for immediate review. Propose a Request when someone asks for release help. Suggest linking failed checks as evidence when the deployment is already tracked.

A policy can use events that Piteser already receives. It grants no service access and never changes ingestion or mandatory alerts.

| Source           | Scope examples                              | Eligible events                                                                                        |
| ---------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| GitHub           | `Cashmine-ai/*`, `FillX-io/*`, `owner/repo` | An entire organization or one repository, optionally restricted to a kind such as workflow or issue    |
| AWS              | `123456789012@*`, `123456789012@us-east-1`  | One account across all or one region. Choose `aws session` for session activity including StartSession |
| Slack Bot        | `workspace:app/channel`                     | Human messages delivered to the bot in that conversation                                               |
| Telegram Bot     | `bot/chat`                                  | Owner messages in that bot conversation                                                                |
| Manual and Timer | Local                                       | Standalone notes submitted on a paired device and firings of timers scheduled there                    |

Select **Share event text** separately for each source that may send message or event text to the provider. Metadata alone usually cannot express a chat request. If overlapping scopes match, all must permit text. Check the project, provider, scopes and budget before enabling. Each project independently evaluates events in its scope.

## What reaches the model

- Project instructions, event identifiers, target, sender type, timing, kind and selected normalized fields such as service, outcome and commit. With text enabled, up to 1,000 characters per event.
- Up to four earlier eligible events from the same thread under the current policy revision, their decisions and feedback. AWS events use individual message identifiers to keep unrelated activity separate.
- Up to eight matching Request references and statuses, and up to twenty open project Work titles, IDs, versions and statuses. Existing links take priority. Slack threads and GitHub conversations can match records that predate activation by identifier. Earlier message text stays out of the prompt.

Raw provider payloads, attachments, Request bodies, Work owners, Notion snapshots, Slack Personal history and Telegram Personal messages stay out of intake. The [Telegram Personal rules](telegram-personal.md#create-work-from-telegram-personal) still operate separately. Internal Work receipts cannot trigger intake.

## Review a decision

| Decision | Effect                                                                                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ignore   | Kept in history. A later message can change the assessment.                                                                                                       |
| Watch    | Wait for fresh information in the conversation.                                                                                                                   |
| Propose  | Creates a shared, unassigned, proposed Request from the original event. Reuses an existing Request for the same event or an open one in a Slack or GitHub thread. |
| Link     | Suggests an open Work item in this project and a role of context or evidence.                                                                                     |
| Notify   | Adds an in-app notification to Needs review.                                                                                                                      |
| Escalate | Flags the event for urgent human review in the app.                                                                                                               |

Open **Original event** or **Sources** to inspect what happened. Use **Propose request** to correct a missed ask. **Useful** and **Dismiss** record feedback and clear the review entry. Request status stays independent. Use the Request itself to edit, accept, decline or assign it. When you create Work from an intake proposal, check the suggested project before saving. Feedback never trains a model automatically.

**Review link → Apply link** is an explicit Work change. It requires a current suggestion and matching open Work revision. It can restart participation reviews and [automatic Runs](work-collaboration.md#how-automatic-completion-works) on enabled projects. Intake itself has no tools, cannot start a Run, and never sends an external message.

## Pausing and recovery

Each activation starts after the current journal position and skips events dated before activation. Pending decisions survive restarts. The hourly budget counts attempts, including failures. Excess events wait in the queue. Invalid responses, timeouts and unavailable Work matches appear under **Failed**. Inspect them or choose **Retry**.

**Pause** cancels pending decisions and discards late answers. Already submitted provider requests cannot be recalled. Pause before editing or removing a policy. If the configured model changes, pause and re-enable to authorize the new model. Previous decisions, Requests and approved links remain available.
