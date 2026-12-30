#!/bin/bash
# Run on the Linux CI host. The image provides both browsers and their
# system libraries. The checkout supplies the locked CLI and the Node binary.
set -euo pipefail
browser=${1:?Specify a browser project}
shard=${2:?Specify a shard such as 1/10}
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
npm ci --prefer-offline --ignore-scripts --no-audit --no-fund
npm run build
wait "$pull"
trap - EXIT

# Keep the browser online for journeys such as Scribe without a route to
# external providers. With only loopback, Chromium reports navigator.onLine=false.
network=$(docker network create --internal "piteser-browser-$$")
trap 'docker network rm "$network" >/dev/null' EXIT
# SQLite commits hundreds of events while seeding the console. Keep disposable
# databases on tmpfs, still in separate directories across fixture restarts.
docker run --rm --init --shm-size=1g --network="$network" \
  --tmpfs /tmp:rw,nosuid,nodev,size=1g,mode=1777 \
  --volume "$PWD:/workspace:ro" --workdir /workspace \
  --volume "$(command -v node):/usr/local/bin/node:ro" \
  --env CI=true --env NODE_COMPILE_CACHE=/tmp/node-compile-cache \
  "$image" node node_modules/@playwright/test/cli.js test \
  --project="$browser" --fully-parallel --workers=4 --shard="$shard" \
  --output=/tmp/test-results --reporter=list
