#!/usr/bin/env bash
# Hourly: measure the 24 hour outcome for any closed room whose point has passed, rebuild the
# pages that print it, verify, and deploy to staging only. No payload refresh here: the price
# refresh stays on its own slower cycle, so the CoinGecko key is not spent twice an hour.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -n "${TRUTINAR_ENV:-}" ] && [ -f "$TRUTINAR_ENV" ]; then set -a; . "$TRUTINAR_ENV"; set +a; fi
node scripts/outcomes.mjs
# The worked example of the two rules, on a room whose point has not arrived. Never a measurement.
node scripts/rule-example.mjs
node scripts/prerender.mjs
node scripts/verify-build.mjs
if [ "${SKIP_DEPLOY:-0}" = "1" ]; then echo "SKIP_DEPLOY=1, stopped before deploy"; exit 0; fi
: "${DEPLOY_CMD:?set DEPLOY_CMD to the upload command your host uses, before deploying}"
# Uploading is the operator's own step: set DEPLOY_CMD to their host's command.
if [ -n "${DEPLOY_CMD:-}" ]; then sh -c "$DEPLOY_CMD"; else echo "no DEPLOY_CMD set, stopped before upload"; fi
