# Review work in Piteser

Start in **Inbox** for decisions. Use **Timeline** to trace what ran, and **Tools → Tasks** to change the order of work. These views use the same server as your paired devices.

## Decide what needs attention

Inbox puts uncertain Slack deliveries first. Failures and pending approvals come next, then completed reports and other requests. Each group shows its newest item first. Use **How it’s sorted** to check this order. Questions, reminders and [unread results](private-chats.md) have their own controls.

- **Following up** holds work still in progress and open tasks. **Handled** includes finished tasks, reviewed investigations and completed searches.
- **Snooze** moves a decision out of the count for an hour, until tomorrow at 9 AM or until next Monday at 9 AM. The app uses your device’s local time when you choose. Open **Snoozed → Restore** to bring it back early. A new outcome can bring it back sooner.
- If Slack delivery is uncertain, [check the original thread](slack-assessments.md) and record what you saw. Unreviewed delivery checks stay visible and cannot be snoozed or dismissed. Piteser does not automatically repeat a message it may already have sent.

A Slack acknowledgment and a private investigation have separate outcomes. Open the mention, expand **Agent discussion** and read the reports. **Mark Board run reviewed** records your review of the current run without sending anything to Slack. A later run needs its own review. If a reply is still pending, decide separately whether to send or dismiss it.

When a readiness check finishes and Slack confirms the automatic final answer, the request moves to **Handled** unless other work remains. Completed investigations already handled before this upgrade stay in history. Running work, failures and unconfirmed delivery still merit attention.

## Check an approval and its receipt

Open a request to check the exact query, task, proposed memory or specialist. For a delegation, verify the recipient, model, role and any matching project access. **Delegate once** starts that assignment. **Create task** only adds the task to the list. **Deny** declines the proposal. For personal requests, **Discuss** stages a private question for you to edit before sending.

**Tools → Approvals** keeps the decision and outcome together. A receipt shows the recorded decision channel and time, the result or error, and the task reference when applicable. Older records may lack these details.

If a search failed or the server restarted before saving its result, open the failed search. **Close follow-up** clears it from your decisions. **Prepare new request** keeps the original query and project and asks for fresh approval. The old failure remains in the history. No search runs until you approve the new request.

## Put tasks in order

Suppose **Write the launch plan** needs **Check the dates** first.

1. Add **Check the dates**. When creating the plan in Tasks, open **New task dependencies** and select the dates task. For an existing task, open **Dependencies**, select the prerequisites and choose **Save dependencies**.
2. The plan appears under **Blocked**. Select a task under **Waiting for** to open it. Mark the dates task complete after reviewing any report.
3. The plan now appears under **Ready**. Select an available specialist and choose **Run** when you want work to begin. You can also finish a task yourself. A report alone does not mark it done.

Tasks can depend on up to 32 distinct tasks in the same project, or on other personal tasks if they have no project. A task cannot depend on itself or form a cycle. A project label inferred from a past specialist does not change the task’s scope. Dependency changes stay on the paired app. The specialist receives no prerequisite titles or reports from these links.

Stop active work or reopen a completed task before editing its links. Changing prerequisites moves the current report to **Previous runs**. If another device changes the links, reload and review them before saving. To reopen a prerequisite, first stop or reopen any active or completed dependents. To delete it, remove its links from the tasks listed under **Needed by**.

## Trace a run

Open **Timeline** and filter by **Chats**, **Board** or **Tasks**. Expand a run for its recorded start, outcome, model calls and context. Use the link to open the conversation, Board post or task report. Previous task reports may have aged out of the three-report history.

The totals cover the loaded, filtered runs. **Load older runs** fetches another page. Token totals include only calls with provider-reported counts. A dash means usage was unavailable. If a restart interrupted a model call, its finish time can also be unknown.

The server records run metadata going forward. It does not reconstruct earlier activity or copy prompts, answers, files, patches or memory contents into the timeline. Titles come from the original items. Deleting a chat, Board post or task also removes its timeline records.

## Check a Board summary

Expand **What was checked** below a delegation summary. It lists the participating agents, their models and host records from that run. A later run does not replace earlier evidence. Older reports and providers that supply no details show an unavailable result.

- A local repository snapshot identifies the revision and the number of returned code locations. A sample covers only the files inspected. Saved operator observations are historical. A CloudWatch read covers regional metric alarm counts.
- Offline tests compare a pinned baseline with a proposed change. A skipped check never counts as a pass.
- For a verified Slack result, **Open delivery receipt** links to the original post. That receipt confirms the post. Deployment and the scheduler still need separate verification.

## Inspect a private patch

The host must first grant a [private patch workspace](project-delegation.md#private-patches). Review the pinned source, team and brief before choosing **Start patch and tests**.

On the Board, open the engineer’s **Show details**. Compare the host’s baseline and draft test counts and check which attempt produced the displayed patch. **Unavailable** means the host could not verify the tests. Fewer tests can indicate lost coverage even when the remaining tests passed.

Inspect additions and removals, switching between files for a multi-file change. **Download patch** always saves the complete private diff, including files hidden by the filter. Keep that file private. Piteser does not apply or publish the patch.

On the Board, select an added or removed line, write a comment and choose **Save privately**. The comment belongs to that exact draft, file, side and line number. It stays out of Board replies, model requests, Slack and the downloaded diff. When a new draft replaces the old one, earlier comments remain readable there as **Outdated**. You can remove a comment from either version.

For a current draft with a recorded engineer and source, choose **Draft follow-up** beside a comment. This copies the selected comment and its draft and file reference into a new editable brief. Check the text and team before starting the delegation. No source files or other comments are copied. If the source draft or comment changes during review, reopen the current draft. To share files again, review and approve a new private patch workspace.
