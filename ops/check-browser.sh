#!/bin/bash
# Run on Ubuntu 24.04. Both paths use the Playwright CLI from the lockfile.
set -euo pipefail
browser=${1:?Specify a browser project}
shard=${2:?Specify a shard such as 1/12}
cli=node_modules/@playwright/test/cli.js
tests=(test --project="$browser" --fully-parallel --workers=4 --shard="$shard" --reporter=list)
install_project_dependencies() {
  npm ci --prefer-offline --ignore-scripts --no-audit --no-fund
}

if [[ "$browser" = chromium ]]; then
  # The runner already has Chromium's system libraries. Fetch only the
  # matching headless shell while building the paired app.
  install_project_dependencies
  node "$cli" install --only-shell chromium &
  download=$!
  trap 'kill "$download" 2>/dev/null || true' EXIT
  npm run build
  wait "$download"
  trap - EXIT
  scratch=$(mktemp -d /dev/shm/piteser-chromium.XXXXXXXX)
  trap 'rm -rf "$scratch"' EXIT
  CI=true TMPDIR="$scratch" NODE_COMPILE_CACHE="$scratch/compiled" \
    node "$cli" "${tests[@]}" --output="$scratch/results"
  exit
fi

[[ "$browser" = webkit ]] || { echo "Unknown browser: $browser" >&2; exit 1; }
# WebKit needs additional libraries. Avoid apt updates on every shard.
image='mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199'
version=$(node -p "require('./package-lock.json').packages['node_modules/@playwright/test'].version")
if [[ "$image" != *":v${version}-noble@"* ]]; then
  echo "Update the browser image and digest for Playwright $version" >&2
  exit 1
fi

# Overlap the image transfer with setup. A failed pull or build fails the job.
docker pull --quiet "$image" &
pull=$!
trap 'kill "$pull" 2>/dev/null || true' EXIT
install_project_dependencies
npm run build
wait "$pull"
trap - EXIT

# Use Docker's default bridge. WebKit needs a default route to report an
# online browser. Fixtures bind to loopback and use synthetic providers.
# SQLite commits hundreds of events while seeding the console. Keep disposable
# databases on tmpfs, still in separate directories across fixture restarts.
docker run --rm --init --shm-size=1g \
  --tmpfs /tmp:rw,nosuid,nodev,size=1g,mode=1777 \
  --volume "$PWD:/workspace:ro" --workdir /workspace \
  --volume "$(command -v node):/usr/local/bin/node:ro" \
  --env CI=true --env NODE_COMPILE_CACHE=/tmp/node-compile-cache \
  "$image" node "$cli" "${tests[@]}" --output=/tmp/test-results
