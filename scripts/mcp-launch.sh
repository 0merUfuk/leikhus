#!/usr/bin/env bash
# Self-bootstrapping launcher for the Leikhus MCP server.
# - In a local dev clone (node_modules and .tools already present): runs directly with zero overhead.
# - In a fresh plugin install (no .tools / node_modules): installs once into LEIKHUS_RUNTIME_DIR
#   (default: ~/.local/share/leikhus/runtime) so plugin upgrades reuse the same Python venv.
set -euo pipefail

SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "$SELF/.." && pwd)"

if ! command -v bun >/dev/null 2>&1; then
  echo "leikhus: Bun is required (https://bun.sh — macOS: brew install oven-sh/bun/bun)" >&2
  exit 1
fi

# 1. Dev clone fast-path: use repo-local node_modules and .tools directly.
if [ -d "$PLUGIN_ROOT/node_modules" ] && [ -x "$PLUGIN_ROOT/.tools/bin/game-context" ]; then
  export PATH="$PLUGIN_ROOT/.tools/bin:$PATH"
  exec bun "$PLUGIN_ROOT/server/mcp.ts"
fi

# 2. Installed plugin path: bootstrap a reusable runtime outside the plugin cache.
RUNTIME="${LEIKHUS_RUNTIME_DIR:-$HOME/.local/share/leikhus/runtime}"
STAMP="$RUNTIME/.wheels-sha"
WHEELS_SHA="$(cat "$PLUGIN_ROOT"/docker/wheels/*.whl 2>/dev/null | shasum -a 256 | awk '{print $1}')"

if [ ! -x "$RUNTIME/.tools/bin/game-context" ] || [ "$(cat "$STAMP" 2>/dev/null || true)" != "$WHEELS_SHA" ]; then
  PY=""
  for c in python3.13 python3.12 python3.11 python3; do
    if command -v "$c" >/dev/null 2>&1 && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then
      PY="$c"
      break
    fi
  done
  if [ -z "$PY" ]; then
    echo "leikhus: Python 3.11+ is required (macOS: brew install python@3.13)" >&2
    exit 1
  fi
  echo "leikhus: bootstrapping game tools into $RUNTIME (one-time)..." >&2
  mkdir -p "$RUNTIME"
  "$PY" -m venv "$RUNTIME/.tools"
  "$RUNTIME/.tools/bin/pip" install --quiet --disable-pip-version-check "$PLUGIN_ROOT"/docker/wheels/*.whl >&2
  printf '%s\n' "$WHEELS_SHA" > "$STAMP"
fi

if [ ! -d "$PLUGIN_ROOT/node_modules" ]; then
  echo "leikhus: installing MCP server dependencies (one-time)..." >&2
  (cd "$PLUGIN_ROOT" && bun install --frozen-lockfile --production >&2)
fi

export PATH="$RUNTIME/.tools/bin:$PATH"
exec bun "$PLUGIN_ROOT/server/mcp.ts"
