#!/bin/bash
# Use the same build and test groups on Linux and the native release host.
set -euo pipefail
group=${1:-all}
case "$group" in
  all|build|simulations|integrations) ;;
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
groups=()
if [[ "$group" = all || "$group" = build ]]; then
  npm run build &
  jobs+=("$!")
  groups+=(build)
fi
if [[ "$group" = all || "$group" = simulations ]]; then
  for shard in 1 2 3; do
    TMPDIR="$scratch" npm test -- "--shard=$shard/3" &
    jobs+=("$!")
    groups+=("simulation $shard/3")
  done
fi
if [[ "$group" = all || "$group" = integrations ]]; then
  run_integrations &
  jobs+=("$!")
  groups+=(integrations)
fi

# Wait for every group before the caller can clean up the build directory.
failed=0
for i in "${!jobs[@]}"; do
  if ! wait "${jobs[$i]}"; then
    echo "Failed group: ${groups[$i]}" >&2
    failed=1
  fi
done
exit "$failed"
