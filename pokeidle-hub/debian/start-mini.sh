#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

ELECTRON_BIN="$ROOT_DIR/node_modules/.bin/electron"
if [ ! -x "$ELECTRON_BIN" ]; then
  echo "Electron nao encontrado. Rode primeiro: bash pokeidle-hub/debian/instalar-debian.sh"
  exit 1
fi

export POKEIDLE_MINI=1
exec "$ELECTRON_BIN" "$ROOT_DIR/pokeidle-hub/main.js" --mini "$@"
