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

# Perfil isolado para rodar junto com o Twitch Live Viewer sem colidir no SingletonLock (~/.config/Electron)
MINI_DATA="${POKEIDLE_HUB_USER_DATA:-$HOME/.config/pokeidle-hub-mini}"
LEGACY_DATA="$HOME/.config/Electron"
if [ ! -f "$MINI_DATA/pokeidle-mini-config.json" ]; then
  if [ -f "$LEGACY_DATA/pokeidle-mini-config.json" ] || [ -f "$LEGACY_DATA/pokeidle-hub-config.json" ]; then
    mkdir -p "$MINI_DATA/Partitions"
    if [ -f "$LEGACY_DATA/pokeidle-mini-config.json" ]; then
      cp -a "$LEGACY_DATA/pokeidle-mini-config.json" "$MINI_DATA/pokeidle-mini-config.json" 2>/dev/null || true
    elif [ -f "$LEGACY_DATA/pokeidle-hub-config.json" ]; then
      cp -a "$LEGACY_DATA/pokeidle-hub-config.json" "$MINI_DATA/pokeidle-mini-config.json" 2>/dev/null || true
    fi
    for p in "$LEGACY_DATA"/Partitions/pokeidle-c* "$LEGACY_DATA"/Partitions/persist_c* "$LEGACY_DATA"/Partitions/c[1-4]*; do
      [ -e "$p" ] && cp -a "$p" "$MINI_DATA/Partitions/" 2>/dev/null || true
    done
    echo "[PokeIdle Mini] Sessao/config migrados de $LEGACY_DATA para $MINI_DATA"
  fi
fi

export POKEIDLE_MINI=1
export POKEIDLE_NO_GPU=1
export POKEIDLE_HUB_USER_DATA="$MINI_DATA"

echo "[PokeIdle Mini] Iniciando em modo servidor virtual Ultra-Eco Xvfb (--mini --no-gpu --headless-ui)..."
echo "Conecte pelo PokéDeck no PC Principal (aba Mini-PC, porta 4789) ou pelo celular (/mobile)."
if command -v nice >/dev/null 2>&1 && command -v ionice >/dev/null 2>&1; then
  exec nice -n 5 ionice -c 2 -n 6 xvfb-run -a -s "-screen 0 800x520x16" "$ELECTRON_BIN" "$ROOT_DIR/pokeidle-hub/main.js" --mini --no-gpu --headless-ui "$@"
elif command -v nice >/dev/null 2>&1; then
  exec nice -n 5 xvfb-run -a -s "-screen 0 800x520x16" "$ELECTRON_BIN" "$ROOT_DIR/pokeidle-hub/main.js" --mini --no-gpu --headless-ui "$@"
else
  exec xvfb-run -a -s "-screen 0 800x520x16" "$ELECTRON_BIN" "$ROOT_DIR/pokeidle-hub/main.js" --mini --no-gpu --headless-ui "$@"
fi
