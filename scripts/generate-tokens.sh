#!/usr/bin/env bash
# Step 1 of the two-step deploy. Generate the payload, then check it, then deploy.
# Any failure here stops before anything is uploaded.
#
#   ./scripts/generate-tokens.shmit-dirty=true
#
# Needs network to CoinGecko, DexScreener, RugCheck and RPC mainnet, and a node_modules
# directory that has @solana/web3.js (the fragility generator imports it).
set -euo pipefail
cd "$(dirname "$0")/.."
# An untracked env file outside the tree holds the CoinGecko key. Never in
# this file, never in the repo: the key ships nowhere, and a clean clone without it still
# builds and still refuses to invent numbers.
if [ -n "${TRUTINAR_ENV:-}" ] && [ -f "$TRUTINAR_ENV" ]; then set -a; . "$TRUTINAR_ENV"; set +a; fi
MINTS="JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3 EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE"
# The generator resolves @solana/web3.js from its own location, so it runs from a directory
# that has node_modules. The tree itself must not carry node_modules into the deploy.
RUNDIR="${TRUTINAR_RUNDIR:?set TRUTINAR_RUNDIR to a directory that has node_modules with @solana/web3.js}"
mkdir -p "$RUNDIR"
cp scripts/fragility.mjs "$RUNDIR/"
( cd "$RUNDIR" && node fragility.mjs $MINTS )
node scripts/build-tokens.mjs
