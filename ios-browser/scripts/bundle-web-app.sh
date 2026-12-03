#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
OUT_DIR="${REPO_ROOT}/ios-browser/SinkBrowser/EmbeddedServer/SinkWebApp"

cd "${REPO_ROOT}"
npx tsc -b
npx vite build

rm -rf "${OUT_DIR}"
mkdir -p "${OUT_DIR}"
cp -R "${REPO_ROOT}/dist/." "${OUT_DIR}/"

echo "Bundled Sink SPA assets into ${OUT_DIR}:"
ls -la "${OUT_DIR}"
