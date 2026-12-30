#!/bin/bash
# Use the same build and test groups on Linux and the native release host.
set -euo pipefail
group=${1:-all}
# Linux and the release host run the whole suite on one machine. The hosted
# build runner takes the two lighter shards to leave room for Vite.
replays=(1/3 2/3 3/3)
case "$group" in
  all) tasks=(build "${replays[@]}" integrations) ;;
  ci-build) tasks=(build 3/4 4/4) ;;
  ci-simulations) tasks=(1/4 2/4) ;;
  ci-integrations|integrations) tasks=(integrations) ;;
  build) tasks=(build) ;;
  simulations) tasks=("${replays[@]}") ;;
  *) echo "Unknown check group: $group" >&2; exit 1 ;;
esac
# Simulation journals are discarded after each replay. On Linux keep them
# off the runner's disk. Integrations still use the normal temporary directory.
base=${TMPDIR:-/tmp}
if [[ -d /dev/shm && -w /dev/shm ]]; then base=/dev/shm; fi
scratch="$(mktemp -d "$base/piteser-app.XXXXXXXX")"
trap 'rm -rf "$scratch"' EXIT
export NODE_COMPILE_CACHE="$scratch/compiled"

run_integrations() {
  if [[ "$group" = all ]]; then
    npm run test:integration
    return
  fi
  # On the Intel integration runner, let the other processes finish before
  # timing a fresh listener process. Keep both six-second readiness checks.
  local file
  local others=()
  for file in integration/*.ts; do
    if [[ "$file" != integration/lifecycle.ts ]]; then others+=("$file"); fi
  done
  node --test --test-concurrency=4 "${others[@]}" || return 1
  node --test integration/lifecycle.ts
}

# Only the build writes dist. Every simulation process owns its clock and
# runs all repeats of its scenarios. Integrations use temporary workspaces.
jobs=()
for task in "${tasks[@]}"; do
  case "$task" in
    build) npm run build & ;;
    integrations) run_integrations & ;;
    *) TMPDIR="$scratch" npm test -- "--shard=$task" & ;;
  esac
  jobs+=("$!")
done

# Wait for every group before the caller can clean up the build directory.
failed=0
for i in "${!jobs[@]}"; do
  if ! wait "${jobs[$i]}"; then
    task=${tasks[$i]}
    if [[ "$task" = */* ]]; then task="simulation $task"; fi
    echo "Failed group: $task" >&2
    failed=1
  fi
done
exit "$failed"
