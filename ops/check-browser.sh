#!/bin/bash
# Run on Ubuntu 24.04 with the Playwright CLI from the lockfile.
set -euo pipefail
browser=${1:?Specify a browser project}
shard=${2:?Specify a shard such as 1/12}
cli=node_modules/@playwright/test/cli.js

# Hosted runners have Chromium's libraries. WebKit needs additional system
# packages. Ask Playwright for just the selected engine and its dependencies.
case "$browser" in
  chromium) install=(--only-shell chromium) ;;
  webkit) install=(--with-deps webkit) ;;
  *) echo "Unknown browser: $browser" >&2; exit 1 ;;
esac

npm ci --prefer-offline --ignore-scripts --no-audit --no-fund
node "$cli" install "${install[@]}" &
download=$!
trap 'kill "$download" 2>/dev/null || true' EXIT
npm run build
wait "$download"
trap - EXIT

# Keep disposable profiles and SQLite journals in memory. Each test owns
# its listener and keeps its own fixture directory across restarts.
scratch=$(mktemp -d /dev/shm/piteser-"$browser".XXXXXXXX)
trap 'rm -rf "$scratch"' EXIT
CI=true TMPDIR="$scratch" NODE_COMPILE_CACHE="$scratch/compiled" \
  node "$cli" test --project="$browser" --fully-parallel --workers=4 \
    --shard="$shard" --reporter=list --output="$scratch/results"
