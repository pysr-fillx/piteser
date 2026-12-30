#!/bin/bash
# Shared by hosted PR checks and the staging directory on the macOS deployment host.
set -euo pipefail
umask 077
test "$(uname -s)" = Darwin
scratch="$(mktemp -d "${TMPDIR:-/tmp}/piteser-check.XXXXXXXX")"
trap 'rm -rf "$scratch"' EXIT
# Reuse compiled dependencies only among processes checking this release.
export NODE_COMPILE_CACHE="$scratch/compiled"
# Only the build writes dist. Simulations and integrations use isolated
# temporary workspaces. Reap every job, including when an earlier job fails.
npm run build &
build=$!
simulations=()
for shard in 1 2 3; do
  npm test -- "--shard=$shard/3" &
  simulations+=("$!")
done
npm run test:integration &
integrations=$!
failed=0
for job in "$build" "${simulations[@]}" "$integrations"; do
  wait "$job" || failed=1
done
if (( failed )); then exit 1; fi
plist="$scratch/launchd.plist"
python3 -I ops/launchd.py > "$plist"
plutil -lint "$plist"
test "$(plutil -extract UserName raw -o - "$plist")" = "$(id -un)"
test "$(plutil -extract ProgramArguments.0 raw -o - "$plist")" = "$(command -v node)"
test "$(basename "$(plutil -extract ProgramArguments.1 raw -o - "$plist")")" = 'service.mts'
test -f ops/service.mts
test "$(plutil -extract Label raw -o - "$plist")" = 'io.github.piteser.bot'
