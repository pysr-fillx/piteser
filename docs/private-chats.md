# Pick up a private chat on another device

Open Piteser on a device paired with the same server. **Inbox → Since you left** lists the latest unread reply or failure in each private chat and Board discussion. Select a result to jump to that answer. Opening an older message leaves a newer reply unread until you scroll to it. Once you view the result in the foreground, the server clears it across your paired devices. Existing conversations start caught up after an upgrade.

## Find an earlier message

1. Open the sidebar and enter a phrase in **Search chats**. Select **Search messages** to search the text of completed private chats, including specialist chats.
2. Choose a match to open the original prompt or reply. **Show more matches** loads another page.
3. To continue the conversation, select **Quote in this chat**. This adds the matching excerpt to the draft in the original room. Edit the draft before sending it.

The search is literal and ignores case. It runs on the paired server without sending the query to a model. It skips unsent drafts, queued text, failed or interrupted turns, approval requests, delegation drafts, clarification requests, attachment contents, Board, Slack and Telegram. Deleting a conversation removes it from future searches.

## Queue one follow-up

While a private reply is running, type another message without attachments and select **Queue follow-up**. Piteser saves it on the server for this chat. Expand **Queued** on any paired device to edit or remove it. A change takes effect when you save it. If the first reply finishes before you save, the previously queued text can already have started.

A normal, successful reply starts the next turn with the same agent, model and project. You can close the app and return later. An action proposed by either reply still requires approval.

If the first reply stops, fails or asks you to review something, the queued message stays **On hold**. A server restart, a revoked pairing, changed project or agent settings, or an unavailable model can also put it on hold. Expand the message and check the reason. Choose **Send now** when ready, or **Remove** to discard it. If the original agent or model is unavailable, you can copy the text into a new draft and choose where to send it. Deleting the chat also deletes its queued message.

## Review a memory change

With automatic memory enabled, Piteser can flag a change to a known term, preferred language or answer length after a successful reply. For example, a saved preference for concise answers and a new preference for detailed answers require a choice. A direct correction such as “By launch I mean a preview” can still update a definition that Piteser learned automatically. An owner-written note always needs your review.

Open **Memory → Review memory changes** or review the change in **Inbox**. Expand a saved note to compare it with the new statement and its source. **Keep saved** dismisses that suggestion. **Replace** makes the new statement your own saved note, which stays if you later delete the chat. Until you choose, the existing memory remains in use. Deleting the source chat, editing the saved memory or forgetting it removes that pending review.

The comparison uses a small set of English and Thai patterns. It can miss paraphrases. Project chats neither use nor update personal memory. You can always edit a note directly or pause automatic learning in **Memory**.
