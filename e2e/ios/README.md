# Installed iOS PWA checks

Use dedicated iPhone 18 Pro and iPhone Duo simulators with Xcode 27.3 and iOS 27.3.
These steps exercise the Home Screen app. Safari has different viewport and safe-area behavior.

## Start an isolated fixture

From the repository root, run the following in one terminal. Keep this shell open.

```sh
npm run build
fixture=$(mktemp -d "${TMPDIR:-/tmp}/piteser-ios.XXXXXXXX")
PITESER_TEST_DIR="$fixture" PITESER_TEST_PORT=0 node e2e/server.ts &
fixture_pid=$!
```

The server prints its loopback URL. It uses synthetic models and a temporary database.
Open that URL in simulator Safari. Tap Page Menu, Share, View More if needed, then Add to Home Screen.
Keep **Open as Web App** enabled. Tap the new Piteser icon. Confirm Safari’s tab and address bars are absent.

Pair from the installed app using a fresh code from the same terminal.

```sh
PITESER_DATA_DIR="${fixture:?}" node src/main.js --pair
```

Enter the code locally, then choose **Not now**. Finish pairing one device before generating
the next code. Keep pairing screens and codes out of test captures and logs.

## Exercise the app

1. In Tools, create several tasks with long names. In Rooms, open a new chat, choose a model
   and ask three short questions. The fixture replies with the task list. Ensure it scrolls.
2. In dark mode, inspect the header, both message edges and the composer. Type with the software
   keyboard, dismiss it, then send another message with one tap. Verify a reply appears.
3. On Duo, fold and reopen without leaving the app. Rotate the open device in both directions.
   The same conversation must remain selected. Check that the composer stays above the keyboard
   and returns just above the home indicator after dismissal. Open the model picker in each layout.
4. In Board, publish a post and tap Discuss. Both default agents and the full Start discussion
   button should fit. Tap it once. Verify the counter reaches **2 of 2 replies** and read both
   nested comments. Fold and reopen with that post selected.
5. If testing an update, build the next version into the same served directory. In the installed
   app, check for updates in Settings, apply it, confirm the build identifier, and repeat the
   checks without pairing again.

| Display            | CSS width × height | Full-screen safe area, top / right / bottom / left |
| ------------------ | ------------------ | -------------------------------------------------- |
| iPhone 18 Pro      | 402 × 874          | 62 / 0 / 34 / 0                                    |
| Duo cover          | 466 × 678          | 0 / 84 / 34 / 0                                    |
| Duo open landscape | 951 × 669          | 0 / 84 / 34 / 0                                    |
| Duo open portrait  | 669 × 951          | 82 / 0 / 34 / 0                                    |

For automated rotation checks, add `InstalledPwaTests.swift` to an iOS UI test target
in a temporary Xcode project. Leave the paired fixture foregrounded on the populated chat
with the keyboard closed. Run that test on the same simulator with parallel testing disabled.
It checks the Send control against the physical screen and attaches the views to the test result.
Only run it with synthetic data.

Stop the fixture from the original terminal when done.

```sh
kill "$fixture_pid"
wait "$fixture_pid"
```

The database remains under the temporary directory for inspection.
