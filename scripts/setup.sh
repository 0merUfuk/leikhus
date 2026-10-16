#!/usr/bin/env bash
# One-time local setup: installs the three game tools into ./.tools and the dashboard dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."

command -v bun >/dev/null || { echo "Bun is required: https://bun.sh (macOS: brew install oven-sh/bun/bun)"; exit 1; }

PY=""
for c in python3.13 python3.12 python3.11 python3; do
  if command -v "$c" >/dev/null && "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then PY="$c"; break; fi
done
[ -n "$PY" ] || { echo "Python 3.11 or newer is required (macOS: brew install python@3.13)"; exit 1; }

echo "Installing the game tools with $($PY --version)..."
"$PY" -m venv .tools
.tools/bin/pip install --quiet --disable-pip-version-check docker/wheels/*.whl

echo "Installing dashboard dependencies..."
bun install --frozen-lockfile

echo
for t in game-context game-harness gisbrain; do
  [ -x ".tools/bin/$t" ] || { echo "Tool missing after install: $t"; exit 1; }
done
.tools/bin/game-context --version
.tools/bin/game-harness --version
.tools/bin/gisbrain capabilities >/dev/null && echo "gisbrain ok"
echo
echo "Done. Start Leikhus with:  bun run start"
