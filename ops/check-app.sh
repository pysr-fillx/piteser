#!/bin/bash
# Linux CI and the release host exercise the same listener and event journal.
set -euo pipefail
if ! npm test; then
  echo 'Failed group: simulations' >&2
  exit 1
fi
if ! npm run test:integration; then
  echo 'Failed group: integrations' >&2
  exit 1
fi
