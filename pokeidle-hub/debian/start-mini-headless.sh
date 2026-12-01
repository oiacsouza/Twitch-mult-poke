#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

ELECTRON_BIN="$ROOT_DIR/node_modules/.bin/electron"
if [ ! -x "$ELECTRON_BIN" ]; then
  echo "Electron nao encontrado. Rode primeiro: bash pokeidle-hub/debian/instalar-debian.sh"
  exit 1
fi

if ! command -v xvfb-run >/dev/null 2>&1; then
  echo "xvfb-run nao encontrado. Instale com: sudo apt-get install -y xvfb"
  exit 1
fi

export POKEIDLE_MINI=1
export POKEIDLE_NO_GPU=1

echo "[PokeIdle Mini] Iniciando em modo servidor virtual Xvfb (--mini --no-gpu)..."
echo "Conecte pelo PokeIdle Hub no PC Principal usando a aba Mini-PC (porta padrao 4789)."
exec xvfb-run -a -s "-screen 0 1024x640x16" "$ELECTRON_BIN" "$ROOT_DIR/pokeidle-hub/main.js" --mini --no-gpu "$@"
