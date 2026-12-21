#!/usr/bin/env bash
# One step for the whole build, in one order, every time:
#   1. refresh the payload (guard refuses to write on a failed fetch or a partial read)
#   2. measure the 24 hour outcome for any closed room whose point has passed
#   3. regenerate every prerendered page from that payload and one chain read
#   4. verify the pages against the payload that was just written
#   5. build a clean copy of the tree, with no build leftovers, and verify that too
#   6. deploy to staging only if 1-5 passed
# Nothing is deployed when a step fails, so a page cannot keep numbers from an older payload.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== 1/5 payload refresh"
# One attempt. A throttled refresh is a wait for the next cycle, not a reason to hammer the key:
# the old loop could turn one 429 into 45 requests. The guard inside the refresh already refuses
# to write a partial or unfetched payload, so stopping here costs a build, never a wrong number.
REFRESH_LOG="${TMPDIR:-/tmp}/trutinar-refresh.log"
if ! ./scripts/generate-tokens.sh 2>&1 | tee "$REFRESH_LOG"; then
  reason="$(grep -Ei "refusing|429|401|403|failed|error" "$REFRESH_LOG" | tail -1)"
  echo "refresh stopped after one attempt; nothing was written and nothing is deployed."
  echo "the call that stopped it: ${reason:-see the lines above}"
  exit 1
fi

echo "== 2/7 outcome record (24 h after each closed room, once, never overwritten)"
if [ -n "${TRUTINAR_ENV:-}" ] && [ -f "$TRUTINAR_ENV" ]; then set -a; . "$TRUTINAR_ENV"; set +a; fi
node scripts/outcomes.mjs
# The worked example of the outcome rules, written before prerender so the proof page prints
# data rather than a typed example.
node scripts/rule-example.mjs

echo "== 3/7 prerender"
# The frozen case list names mints this build must have a payload for; a list that points at a
# mint the build cannot serve would open a round with no card, so it stops the build here.
node scripts/check-cases.mjs
node scripts/prerender.mjs
# After prerender, not before: prerender writes the per-mint check pages from the template, so
# the nav has to be the last writer of every page's <nav> for the current item to be right.
echo "== 3b/7 nav (one navigation, every page)"
node scripts/nav.mjs

echo "== 5/7 verify"
node scripts/verify-build.mjs
# The pin last, so it lists the tree exactly as it will be deployed.
node scripts/pin.mjs

echo "== 6/7 clean copy build"
# The judge's path: a copy of this tree with no build leftovers has to build and verify on its
# own, so nothing here depends on a stale artifact that only exists in this directory.
./scripts/clean-build-check.sh

echo "== 7/7 deploy (staging)"
if [ "${SKIP_DEPLOY:-0}" = "1" ]; then
  echo "SKIP_DEPLOY=1, stopped before deploy"
  exit 0
fi
: "${DEPLOY_CMD:?set DEPLOY_CMD to the upload command your host uses, before deploying}"
# Uploading is the operator's own step, with their own host's command. Set DEPLOY_CMD to that
# command and this script will run it; with none set it stops here rather than guessing.
if [ -n "${DEPLOY_CMD:-}" ]; then
  sh -c "$DEPLOY_CMD"
else
  echo "no DEPLOY_CMD set, stopped before upload"
fi
