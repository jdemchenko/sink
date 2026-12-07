#!/usr/bin/env bash
set -euo pipefail

# Builds the Sink React/Vite SPA from the repository root and copies it into
# macos-browser/SinkBrowserMac/EmbeddedServer/SinkWebApp/ so the macOS app runs
# 100% locally via its embedded Swift HTTP server (http://127.0.0.1:<port>)
# with zero runtime dependency on external cloud hosts.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TARGET_DIR="$REPO_ROOT/macos-browser/SinkBrowserMac/EmbeddedServer/SinkWebApp"

echo "[bundle-web-app] Building Sink SPA in $REPO_ROOT..."
cd "$REPO_ROOT"
npm run build

echo "[bundle-web-app] Refreshing $TARGET_DIR..."
rm -rf "$TARGET_DIR"
mkdir -p "$TARGET_DIR"
cp -R "$REPO_ROOT/dist/." "$TARGET_DIR/"

echo "[bundle-web-app] Done. Bundled files:"
find "$TARGET_DIR" -maxdepth 3 -type f | sort
