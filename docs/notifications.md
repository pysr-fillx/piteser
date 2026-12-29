# Quiet hours and morning digest

Open **Tools → Settings → Notifications → Quiet hours and morning digest**. Both options start off. Choose either or both, check the time zone and select **Save notification preferences**. Each paired device has its own settings. Disconnecting the device removes its schedule and private digest.

## Quiet hours

Set the local start and end time. A window from 22:00 to 07:00 includes 22:00 and ends when the clock reaches 07:00 the next day. The selected zone stays fixed when you travel. Edit it if you want to follow a different local clock.

During quiet hours Piteser skips sending all web push alerts to this device, including approvals, digest alerts and tests. A notification already accepted by the browser’s push service may still arrive. Piteser keeps the underlying work in the app and never queues skipped alerts for later. Other devices keep their own schedules.

## Morning digest

Choose a daily check time. The first check covers changes since you enabled the digest. Open **Inbox** with all projects visible and expand **Morning digest** for the most recent check with changes. Settings shows the last result and next check.

- The digest counts chat replies, task reports, Board summaries, approval requests, questions and briefs, Slack reviews, completed actions and failed or uncertain outcomes. These are event counts. Work you already reviewed can appear in the totals.
- The host reads only its local event journal. It makes no model calls, searches or channel requests. The private summary contains counts and times. No message content is copied.
- With push off, the summary stays in the app. If push is enabled and quiet hours are inactive, a generic alert says the digest is ready. Open the alert to go to Inbox. No counts, titles, names or links to individual items appear on the lock screen.
- A check with no new events clears the previous summary and sends no alert. A failed check keeps the last successful position for the next attempt. A failed push leaves the summary available in Inbox and a warning in Settings. Push acceptance does not guarantee display on the device.

If the host was offline for several days, it combines changes into one check when it returns. Before the chosen local time it waits until that time. It runs at most once per local date. When daylight saving skips the chosen time, Piteser waits for the next eligible day. A repeated time runs once.

To stop a feature, clear its checkbox and save. Turning off the digest removes its summary. If you enable it again, counting starts at that point. Turning off push separately keeps the in-app digest active.
