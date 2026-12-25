#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

ELECTRON_BIN="$ROOT_DIR/node_modules/.bin/electron"
if [ ! -x "$ELECTRON_BIN" ]; then
  echo "Electron nao encontrado. Rode primeiro: npm install"
  exit 1
fi

if ! command -v xvfb-run >/dev/null 2>&1; then
  echo "xvfb-run nao encontrado. Instale com: sudo apt-get install -y xvfb"
  exit 1
fi

export TWITCH_NO_GPU=1
export TWITCH_PERFIL="${TWITCH_PERFIL:-rot-1}"

echo "[Twitch Mod] Iniciando em modo headless Xvfb (perfil=${TWITCH_PERFIL}, --no-gpu)..."
if command -v nice >/dev/null 2>&1 && command -v ionice >/dev/null 2>&1; then
  exec nice -n 6 ionice -c 2 -n 6 xvfb-run -a -s "-screen 0 1024x640x16" "$ELECTRON_BIN" "$ROOT_DIR/main.js" --no-gpu --perfil="$TWITCH_PERFIL" "$@"
elif command -v nice >/dev/null 2>&1; then
  exec nice -n 6 xvfb-run -a -s "-screen 0 1024x640x16" "$ELECTRON_BIN" "$ROOT_DIR/main.js" --no-gpu --perfil="$TWITCH_PERFIL" "$@"
else
  exec xvfb-run -a -s "-screen 0 1024x640x16" "$ELECTRON_BIN" "$ROOT_DIR/main.js" --no-gpu --perfil="$TWITCH_PERFIL" "$@"
fi
