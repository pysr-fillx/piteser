# Reusable Board workflows

Use a workflow for investigations you repeat. A workflow saves the brief, the questions to ask each time, the order of up to three specialists, and what a complete answer should cover. Piteser summarizes their reports on a new private Board post.

## Save a workflow

1. Open **Automations → Workflows → New workflow**. To start from a completed delegation, open its Board post and select **Save as workflow**. Remove one-time details and sensitive text from the draft before saving it.
2. Name the workflow and choose an optional project. Project membership limits which specialists you can select. A project label grants no new access.
3. Write the brief. For details that change between runs, enter up to six input names on separate lines. For example, a release review can ask for the version and affected service. Every input you define is required before the team starts.
4. Describe the finish condition under **Done when**. Select the specialists in working order. Deselect and reselect someone to move them to the end.
5. Choose **Save workflow**. The template contains no approvals, files, patch permissions or prior reports.

## Answer now or later

Choose **Use workflow** and fill in the inputs. If you need more information, leave one or more blank and choose **Save for later in Inbox**. The same brief is available from **Continue brief** and **Inbox** on any paired device. Piteser can also ask one question about a proposed team investigation in private chat. That question appears in Inbox and the original chat. Deleting that chat removes its pending question.

**Review brief and team** saves the answers. Review the brief, each recipient and model, and any read-only project repositories. Expand a recipient to check the role. Choose **Edit answers**, **Withdraw brief** or **Start private delegation**. Starting consumes the draft once, even if another device still has it open. A changed team, brief or repository list requires another review. Unavailable agents cannot be silently replaced.

One draft can wait per workflow. Drafts expire seven days after creation. Editing or deleting a workflow withdraws its pending brief. Completed Board reports remain available. Custom workflows cannot send messages, access AWS, read Slack history or prepare patches. Any separate Board action uses its own review.

## Check a weekly Slack report

The host offers a delivery workflow for each configured project with an eligible specialist and an unambiguous [Slack verification rule](project-delegation.md#verify-slack-delivery). Choose the report, its approved channel and the delivery date in the channel’s configured time zone. The review shows the UTC offset and whether the report must cover the previous week.

**Check Slack and start review** authorizes one check. The server rechecks the rule and team before starting. A unique matching bot post produces a link in the private Board summary. Missing posts, ambiguous matches, incomplete history and unavailable access have separate outcomes. A delivery receipt confirms a post on that date. It cannot establish that a scheduler ran. A check never posts or resends the report.

## Schedule private runs or reminders

1. In **Automations → Schedules → New schedule**, select a saved workflow.
2. Set a daily, weekday or weekly time and timezone, or select a local event. Task reports, failed tasks and completed manual Board discussions must match the workflow’s project. Workflows without a project match only work without a project. An event contributes its identity. The source report stays out of the brief. Results from other workflows and automatic Slack research cannot recursively trigger a schedule.
3. For new research schedules without inputs, **Run privately on each trigger** starts selected. Check the brief, team, models and repository snapshots, then choose **Authorize private runs**. Turn off the checkbox and choose **Enable schedule** to prepare Inbox drafts instead. Existing schedules keep their prior mode. Workflows with required inputs and live verification always use drafts.
4. Open **Automations → Overview** to check the next run, inspect recent outcomes and follow the links into Intake, Work and Activity. An event check can link to the triggering work as well as the resulting investigation.

### What a trigger can do

- **Automatic private runs** start a private Board investigation using the authorized workflow version. Piteser checks team membership, agent roles and models, the project version and the selected repositories again on each trigger. A changed plan pauses the schedule. An automatic run can read the selected local project snapshots. It cannot publish, check Slack delivery, access live project services or prepare a patch.
- **Inbox drafts** wait for review before any model runs. **Prepare now** always follows this path and preserves the next scheduled time. An existing draft keeps its answers and prevents a duplicate start, including on an automatic schedule.
- **Overlapping runs** are skipped while the workflow is already running. If the model is unavailable or all run slots are occupied, the trigger leaves a draft for review. A failure after the team starts remains visible on the Board. It does not repeat the original trigger.
- **Missed triggers** combine into one check when the server returns. A skipped daylight-saving time waits for the next eligible day. A repeated time runs only at its first occurrence.

If a check cannot finish, its rule retries after 15 seconds, then 30 seconds, then every minute. Other rules continue. **Automations** shows the cause and the next attempt. A missing timezone on the current host can delay that calendar rule. If the entire schedule list cannot be read, the service tries again in one minute. Automatic event checks require a visible trigger, including a matching account for a Slack brief or authenticated channel task.

Each schedule shows its next time or event and up to twelve recent checks. A draft keeps the original trigger, its time and its source event when applicable. Starting it after the oldest check has left the list preserves that link on the resulting Board assignment. **Pause** stops future triggers. **Resume** starts from the current time, skipping paused events. After a workflow or team change, use **Edit** to review the schedule before resuming. **Delete** removes the schedule and its history. An existing draft remains in Inbox until it starts, expires or is withdrawn. Completed Board work keeps the original trigger mode.
