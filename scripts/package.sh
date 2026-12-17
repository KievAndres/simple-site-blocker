#!/usr/bin/env bash
# Builds a clean Chrome Web Store ZIP containing only runtime files.
set -euo pipefail

cd "$(dirname "$0")/.."

VERSION="$(node -e "console.log(JSON.parse(require('fs').readFileSync('manifest.json', 'utf8')).version)")"
OUTPUT="dist/simple-site-blocker-v${VERSION}.zip"

mkdir -p dist
rm -f "${OUTPUT}"

zip -r -q "${OUTPUT}" \
  manifest.json \
  background.js \
  lib \
  popup \
  blocked \
  icons \
  fonts \
  vendor \
  -x "*.map" "*.DS_Store" "Thumbs.db"

echo "Packaged ${OUTPUT} ($(du -h "${OUTPUT}" | cut -f1))"
unzip -l "${OUTPUT}" | tail -n +4 | head -n -2
