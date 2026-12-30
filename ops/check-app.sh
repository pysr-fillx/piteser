#!/bin/bash
# Use the same build and test groups on Linux and the native release host.
set -euo pipefail
# Simulation journals are discarded after each replay. On Linux keep them
# off the runner's disk. Integrations still use the normal temporary directory.
base=${TMPDIR:-/tmp}
if [[ -d /dev/shm && -w /dev/shm ]]; then base=/dev/shm; fi
scratch="$(mktemp -d "$base/piteser-app.XXXXXXXX")"
trap 'rm -rf "$scratch"' EXIT
export NODE_COMPILE_CACHE="$scratch/compiled"

# Only the build writes dist. Every simulation process owns its clock and
# runs all repeats of its scenarios. Integrations use temporary workspaces.
npm run build &
jobs=("$!")
for shard in 1 2 3; do
  TMPDIR="$scratch" npm test -- "--shard=$shard/3" &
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
