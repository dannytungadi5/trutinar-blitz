#!/usr/bin/env bash
# The judge's path: take a copy of this tree that carries no build leftovers, build it from
# there, and check the pages it produces. If the build only works inside the directory it was
# built in, this fails before anything is deployed.
set -euo pipefail
cd "$(dirname "$0")/.."
SRC="$(pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# A clean copy: no node_modules, no caches, no editor or OS files. Everything the build needs
# must be in the tree itself.
mkdir -p "$TMP/tree"
tar -C "$SRC" \
  --exclude=node_modules --exclude=.git --exclude=.cache --exclude='*.log' \
  --exclude=.DS_Store --exclude='./.*' \
  -cf - . | tar -C "$TMP/tree" -xf -

cd "$TMP/tree"
node scripts/prerender.mjs > "$TMP/prerender.log" 2>&1 || { echo "clean-build-check: prerender failed in a clean copy"; tail -20 "$TMP/prerender.log"; exit 1; }
node scripts/verify-build.mjs > "$TMP/verify.log" 2>&1 || { echo "clean-build-check: verify-build failed in a clean copy"; tail -20 "$TMP/verify.log"; exit 1; }
echo "clean-build-check: a clean copy of the tree builds and verifies"
