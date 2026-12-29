# Reusable Board workflows

Use a workflow for investigations you repeat. A workflow saves the brief, the questions to ask each time, the order of up to three specialists, and what a complete answer should cover. Piteser summarizes their reports on a new private Board post.

## Save a workflow

1. Open **Workflows → New workflow**. To start from a completed delegation, open its Board post and select **Save as workflow**. Remove one-time details and sensitive text from the draft before saving it.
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

## Prepare reminders

1. In **Schedules → New schedule**, select a saved workflow.
2. Choose a daily, weekday or weekly time and time zone, or select a local event. Events can match task reports, failed tasks or completed manual Board discussions in the workflow’s project. Workflows without a project match only work without a project. Automatic Slack research and workflow results are excluded.
3. Check the trigger and choose **Enable schedule**. **Prepare now** creates a reminder immediately and keeps the next scheduled time.

A reminder places a blank brief in Inbox for owner review. It never copies a report, calls a model, runs a lookup, sends a message or approves work. An existing draft keeps its answers. If several runs were missed while the server was offline, it prepares at most one draft on return. A skipped daylight-saving time waits for the next eligible day. A repeated time runs only at its first occurrence.

Each schedule shows the next time or event, the last outcome and up to twelve recent checks. **Pause** stops new reminders. **Resume** starts from the current time, skipping paused events. After a workflow or team becomes unavailable, review the schedule with **Edit** before resuming. **Delete** removes the schedule and its history. A brief already in Inbox stays until you withdraw it, start it or it expires.
