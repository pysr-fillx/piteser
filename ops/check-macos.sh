#!/bin/bash
# Shared by hosted PR checks and the staging directory on the macOS deployment host.
set -euo pipefail
umask 077
test "$(uname -s)" = Darwin
npm run build
npm test
npm run test:integration
plist="$(mktemp "${TMPDIR:-/tmp}/piteser-launchd.XXXXXXXX")"
trap 'rm -f "$plist"' EXIT
python3 -I ops/launchd.py > "$plist"
plutil -lint "$plist"
test "$(plutil -extract UserName raw -o - "$plist")" = "$(id -un)"
test "$(plutil -extract ProgramArguments.0 raw -o - "$plist")" = "$(command -v node)"
test "$(basename "$(plutil -extract ProgramArguments.1 raw -o - "$plist")")" = 'service.mts'
test -f ops/service.mts
test "$(plutil -extract Label raw -o - "$plist")" = 'io.github.piteser.bot'
