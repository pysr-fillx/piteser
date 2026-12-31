#!/bin/bash
# Shared by hosted PR checks and the staging directory on the macOS deployment host.
set -euo pipefail
umask 077
test "$(uname -s)" = Darwin
bash ops/check-app.sh "$@"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/piteser-check.XXXXXXXX")"
trap 'rm -rf "$scratch"' EXIT
plist="$scratch/launchd.plist"
python3 -I ops/launchd.py > "$plist"
plutil -lint "$plist"
test "$(plutil -extract UserName raw -o - "$plist")" = "$(id -un)"
test "$(plutil -extract ProgramArguments.0 raw -o - "$plist")" = "$(command -v node)"
test "$(basename "$(plutil -extract ProgramArguments.1 raw -o - "$plist")")" = 'service.mts'
test -f ops/service.mts
test "$(plutil -extract Label raw -o - "$plist")" = 'io.github.piteser.bot'
python3 -I ops/slack-translation.py --plist > "$scratch/translation.plist"
plutil -lint "$scratch/translation.plist"
test "$(plutil -extract Label raw -o - "$scratch/translation.plist")" = 'io.github.piteser.translation'
test "$(plutil -extract LimitLoadToSessionType raw -o - "$scratch/translation.plist")" = 'Background'
