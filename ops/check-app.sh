#!/bin/bash
# Use the same build and test groups on Linux and the native release host.
set -euo pipefail
scratch="$(mktemp -d "${TMPDIR:-/tmp}/piteser-app.XXXXXXXX")"
trap 'rm -rf "$scratch"' EXIT
export NODE_COMPILE_CACHE="$scratch/compiled"

# Only the build writes dist. Every simulation process owns its clock and
# runs all repeats of its scenarios. Integrations use temporary workspaces.
npm run build &
jobs=("$!")
for shard in 1 2 3; do
  npm test -- "--shard=$shard/3" &
  jobs+=("$!")
done
npm run test:integration &
jobs+=("$!")

# Always reap every job before the runtime install replaces node_modules.
failed=0
for job in "${jobs[@]}"; do
  wait "$job" || failed=1
done
exit "$failed"
