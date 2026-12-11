#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
ESBUILD=${ESBUILD:-esbuild}
"$ESBUILD" "$here/harness/benchOne.mjs" --bundle --format=esm --platform=node --target=node26 \
  --outfile="$here/harness/benchOne.bundle.mjs" >/dev/null
SMARTROUTER_ROOT="$here" MOONBIT_DIR="$here/moonbit" BENCH_ONE="$here/harness/benchOne.bundle.mjs" \
  node "$here/harness/driver.mjs"
