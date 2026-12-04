#!/usr/bin/env bash
# Thin wrapper — prefer: npm run build:kart (from dashboard root)
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
node "$ROOT/app/build.mjs"
