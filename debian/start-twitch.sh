#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

ELECTRON_BIN="$ROOT_DIR/node_modules/.bin/electron"
if [ ! -x "$ELECTRON_BIN" ]; then
  echo "Electron nao encontrado. Rode primeiro: npm install"
  exit 1
fi

export TWITCH_PERFIL="${TWITCH_PERFIL:-rot-1}"

echo "[Twitch Mod] Iniciando em modo Mini-PC leve (perfil=${TWITCH_PERFIL}, usando GPU X11)..."
if command -v nice >/dev/null 2>&1 && command -v ionice >/dev/null 2>&1; then
  exec nice -n 6 ionice -c 2 -n 6 "$ELECTRON_BIN" "$ROOT_DIR/main.js" --perfil="$TWITCH_PERFIL" "$@"
elif command -v nice >/dev/null 2>&1; then
  exec nice -n 6 "$ELECTRON_BIN" "$ROOT_DIR/main.js" --perfil="$TWITCH_PERFIL" "$@"
else
  exec "$ELECTRON_BIN" "$ROOT_DIR/main.js" --perfil="$TWITCH_PERFIL" "$@"
fi
