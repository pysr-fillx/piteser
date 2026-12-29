# Installed iOS PWA checks

Use dedicated iPhone 18 Pro and iPhone Duo simulators with Xcode 27.3 and iOS 27.3.
These steps exercise the Home Screen app. Safari has different viewport and safe-area behavior.

## Start an isolated fixture

From the repository root, run the following in one terminal. Keep this shell open.

```sh
fixture=$(mktemp -d "${TMPDIR:-/tmp}/piteser-ios.XXXXXXXX")
npm run build -w @piteser/web -- --outDir "${fixture:?}/web"
PITESER_TEST_DIR="$fixture" PITESER_TEST_BUILD="$fixture/web" PITESER_TEST_PORT=0 \
  PITESER_TEST_PAST_CHATS=sample \
  PITESER_TEST_CHANNEL_FILES=1 PITESER_TEST_SCRIBE=1 PITESER_TEST_CODEO=1 node e2e/server.ts &
fixture_pid=$!
```

The server prints its loopback URL. All models are mocks. The flags load two private chats,
Slack and Telegram exchanges with files, personal Telegram (Scribe) and Codeo.
No credentials or external services are needed.
Open that URL in simulator Safari. Tap Page Menu, Share, View More if needed, then Add to Home Screen.
Keep **Open as Web App** enabled. Tap the new Piteser icon. Confirm Safari’s tab and address bars are absent.

Pair from the installed app using a fresh code from the same terminal.

```sh
PITESER_DATA_DIR="${fixture:?}" node src/main.js --pair
```

Enter the code locally, then choose **Not now**. Finish pairing one device before generating
the next code. Keep pairing screens and codes out of test captures and logs.

## Exercise the app

1. Open the sidebar and verify that **Chats** lists the two private chats.
   Open **Inbox → Channel activity** and switch between **Slack** and **Telegram**. Open **Slack check-in**,
   verify there is no reply field and tap **Discuss privately**. Edit the quoted draft, then send
   it to Piteser. Verify it appears in Chats and the original Slack exchange stays unchanged.
2. Tap **Piteser** in the sidebar to return home. From **Quick actions**, choose a model. Send
   `Ask Planner to draft a plan` from the private composer. Open **Inbox**, then
   **Review request**. Check the recipient and task before approving. Verify Planner’s report
   appears when the mock work finishes. Open the report and check that it can be reviewed.
3. In **Tools → Tasks**, create several tasks with long names. Open **New chat** and ask three short
   questions. The fixture replies with the task list. Ensure it scrolls.
4. In dark mode, inspect the header, both message edges and the composer. Type with the software
   keyboard, dismiss it, then send another message with one tap. Verify a reply appears.
5. On Duo, fold and reopen without leaving the app. Rotate the open device in both directions.
   The same conversation must remain selected. Check that the composer stays above the keyboard
   and returns just above the home indicator after dismissal. Open the model picker in each layout.
   Repeat on the briefing with a private draft. Leave the cover keyboard open and unfold
   directly into landscape, then rotate to portrait. Check that the keyboard closes, the draft
   survives and **Quick actions** still opens at the bottom of the screen.
6. In Board, publish a post and tap Discuss. Both default agents and the full Start discussion
   button should fit. Tap it once. Verify the counter reaches **2 of 2 replies** and read both
   nested comments. Fold and reopen with that post selected.
7. If testing an update, build the next version into the same served directory. In the installed
   app, open **Settings → Check for updates**, apply it, confirm the build identifier
   and repeat the checks without pairing again.

| Display            | CSS width × height | Full-screen safe area, top / right / bottom / left |
| ------------------ | ------------------ | -------------------------------------------------- |
| iPhone 18 Pro      | 402 × 874          | 62 / 0 / 34 / 0                                    |
| Duo cover          | 466 × 678          | 0 / 84 / 34 / 0                                    |
| Duo open landscape | 951 × 669          | 0 / 84 / 34 / 0                                    |
| Duo open portrait  | 669 × 951          | 82 / 0 / 34 / 0                                    |

For automated rotation checks, add `InstalledPwaTests.swift` to an iOS UI test target
in a temporary Xcode project. Leave the paired fixture foregrounded on the briefing with
a short synthetic draft and the keyboard closed. Run that test on the same simulator with
parallel testing disabled. Repeat in a populated private chat with Piteser.
The test checks that the active view and draft survive and that the input and Send button fit
the screen. It attaches each display to the test result. Only run it with synthetic data.

## Check Slack mentions from the Home Screen

Use a fresh fixture. Add `PITESER_TEST_MENTIONS=1` to the server command above. This enables
a simulated Slack transport and a separate loopback test endpoint. All sends stay local.
Pair the installed app as above. To simulate a mention, run this in the fixture terminal.

```sh
mention_url=$(cat "${fixture:?}/mention-url")
curl --fail --json '{"sender":"bot","text":"ping"}' "$mention_url"
```

1. The briefing starts with Maya’s request in **#release**. Enter a private draft, then
   simulate the Atlas mention above. Verify it appears without reloading. Check that the
   draft survives and that Chats has no new conversation.
2. Open **Inbox** and tap **Review mention** for Maya. Type a reply and check that **Dismiss** and **Review reply**
   sit fully above the software keyboard. Tap **Review reply** once, then fold and reopen Duo.
   Check the channel, thread and exact text in portrait and landscape. Use **Edit reply**,
   change the text, review again and tap **Send to Slack**. Check the sent text in **Inbox → Channel activity**.
3. On Atlas’s pending mention, open **Automatic replies**. Check the fixed replies and the
   sender and channel before enabling. Dismiss the original request. Run the command again.
   Check for **Auto-replied** in **Inbox → Channel activity**. Change `ping` to `help me deploy` and verify this
   request still needs review. Turn off the rule from **Inbox → Channel activity → Automatic replies**.
4. Reply to that last mention with exactly `Uncertain delivery`. Verify **Check Slack** appears.
   Reopen the app. Confirm the reply cannot be sent again and dismiss the item.

### Test Slack follow-ups

Start the local fixture with `PITESER_TEST_MENTIONS=1`, `PITESER_TEST_MONITORING=1`,
`PITESER_TEST_SPECIALISTS=1`, `PITESER_TEST_AUTO_BOARD=1` and `PITESER_TEST_DECISIONS=1`.
Pair the Home Screen app. Open **Inbox → Channel activity → Slack → Slack follow-ups**.
Enable monitoring, check for one synthetic channel and close the panel.

```sh
mention_url=$(cat "${fixture:?}/mention-url")
curl --fail --json '{"sender":"bot","channelId":"CTEAM","observed":"owner","recovered":true,"text":"<@UOWNER> Please investigate the CashMine backend with Piteser.","followupContext":"Please check the backend inventory."}' "$mention_url"
```

Search for `Tagged you`, open the recovered message and expand **Earlier in this thread**.
Check the private Board discussion and the empty Slack reply field. Draft a reply, fold
and rotate Duo, then use **Review reply**. Check that the preview contains only your draft.
Close without sending. Turn off follow-ups and verify that direct reply settings did not change.

### Test private Board research

Start a fresh fixture with `PITESER_TEST_MENTIONS=1`, `PITESER_TEST_SPECIALISTS=1` and
`PITESER_TEST_AUTO_BOARD=1`. Pair the Home Screen app, then run these synthetic requests.

```sh
mention_url=$(cat "${fixture:?}/mention-url")
curl --fail --json '{"sender":"bot","channelId":"CTEAM","text":"<@UJULES> <@WLEE> <@UMINA> <@UDOM> Connection check, no task attached. Please reply to <@UMAIL>."}' "$mention_url"
curl --fail --json '{"sender":"bot","channelId":"CTEAM","text":"Please investigate the CashMine weekly analytics job."}' "$mention_url"
```

1. Search **Inbox → Channel activity → Slack** for `Jules`. Open the check-in. Confirm the four names wrap
   on the Duo cover and @Mika Chen appears inline. Type a draft, unfold and rotate. The
   draft should stay intact. Leave without sending.
2. Clear the search. Open the investigation and tap **Open on Board**. Confirm one private
   post labelled **Slack mention** and a summary. The check-in should have no post and
   neither mention should have a reply.

## Smoke-test attachments from the Home Screen

Copy the test image to each dedicated simulator using its UDID from `xcrun simctl list devices booted`.

```sh
xcrun simctl addmedia "<simulator UDID>" "$PWD/apps/web/public/icon-512.png"
shasum -a 256 apps/web/public/icon-512.png
```

Use the paperclip, **Choose photos → Photo Library**, select the icon and tap **Add** if shown.
For a synthetic text document, use **Choose files → Choose Files**, select it and tap **Open** if shown.

1. **New chat**. Select **Codex** (`cod`) and `gpt-6.3-astra`. Attach the icon, preview it
   and tap **Send message**. Expect `Piteser received icon-512.png (123151 bytes).` on iOS 27.3.
   On both devices, tap **Download**. Expect **Save file** first. Only **Save or share…** should
   open the share sheet. Dismiss it to cancel and check the chat stays open.
   Repeat **Download → Save or share… → Save to Files** and check the saved icon. If unsupported,
   expect guidance to download in a paired browser.
2. **Board → New post**. Enter a title, attach the icon and **Publish post**. Check the image, then
   **Comment**, attach the icon without text and **Post comment**. Tap **Agents** on that comment.
   Check that only its file is listed. **Start discussion** and verify the replies report the file.
3. **Tools → Channel files**. Open **Slack owner UOWNER · TTEST** and check that `slack-notes.txt` is listed.
   Attach the icon, add a caption and tap **Review file**. Check recipient, caption and preview.
   Expand **Verify file · SHA-256** and compare with the terminal. Tap **Edit**, check the draft
   survived, review again and tap **Send to Slack**. Expect **File sent to Slack.**
   Use **All channels** and repeat for **Telegram owner 123 · bot 777**,
   `telegram-checklist.txt` and **Send to Telegram bot**.
4. **Tools → Telegram · Scribe → Mali**. Tap **Allow and open** if prompted. Check `walk.txt`.
   Reply to “Can we meet by the river at noon?” with the icon and a caption. Tap **Review**.
   Verify **Ari Demo · 701**, **Mali · 202**, quoted text, caption and file before **Send to Telegram**.
   Tap **Refresh messages** and check the sent file.

### Check the update guard

In a new chat, type a draft and attach the icon without sending. Publish a different build ID
only in the temporary fixture, using the original terminal on macOS.

```sh
current=$(sed -n 's/.*name="piteser-version" content="\([a-f0-9]*\)".*/\1/p' "${fixture:?}/web/index.html")
next=$(node -p "require('node:crypto').randomBytes(6).toString('hex')")
sed -i '' "s/${current:?}/$next/" "$fixture/web/index.html" "$fixture/web/sw.js"
echo "$next"
```

Use **Settings → Check for updates**, close Settings and tap **Update now**. Expect **Send or remove
selected files before updating** and the intact draft. Remove the icon, tap **Update now** again and
verify the printed build ID in Settings, the text draft and the existing pairing.

## Stop the fixture

Stop the fixture from the original terminal when done.

```sh
kill "$fixture_pid"
wait "$fixture_pid"
```

The database remains under the temporary directory for inspection.

For a limited-scope run, repeat setup and pairing with `PITESER_TEST_CHANNEL_FILES=limited`.
In **Tools → Channel files**, Slack should list `files:read` and `files:write` as missing and hide
download and attach controls. Send the icon to the Telegram bot with caption `Uncertain delivery`.
Expect **Delivery is uncertain.** Confirm there is no immediate retry. Stop this fixture as above.
