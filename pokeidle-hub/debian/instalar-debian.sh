#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

echo "[PokeIdle Mini] Preparando dependencias para Debian em: $ROOT_DIR"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "[PokeIdle Mini] Instalando Node.js / npm..."
  sudo apt-get update
  sudo apt-get install -y nodejs npm
fi

ALSA_PKG="libasound2"
if apt-cache show libasound2t64 >/dev/null 2>&1; then
  ALSA_PKG="libasound2t64"
fi

echo "[PokeIdle Mini] Instalando bibliotecas de sistema para Electron + Xvfb..."
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  libgtk-3-0 libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 \
  libcups2 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 \
  libxfixes3 libxrandr2 libgbm1 "$ALSA_PKG" xvfb xauth

echo "[PokeIdle Mini] Instalando Electron no projeto..."
npm install --no-audit --no-fund

chmod +x "$ROOT_DIR/pokeidle-hub/debian/instalar-debian.sh" \
         "$ROOT_DIR/pokeidle-hub/debian/start-mini.sh" \
         "$ROOT_DIR/pokeidle-hub/debian/start-mini-headless.sh"

DESKTOP_DIR="${HOME}/Desktop"
if [ -d "$DESKTOP_DIR" ]; then
  cat > "${DESKTOP_DIR}/PokeIdle-Mini.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=PokeIdle Mini (Debian Leve)
Comment=Roda PokeIdle 4 Contas no Mini-PC com baixo uso de CPU
Exec=${ROOT_DIR}/pokeidle-hub/debian/start-mini.sh
Icon=${ROOT_DIR}/pokeidle-hub/assets/pokeidle.png
Terminal=false
Categories=Game;
EOF
  chmod +x "${DESKTOP_DIR}/PokeIdle-Mini.desktop"
  echo "[PokeIdle Mini] Atalho criado em: ${DESKTOP_DIR}/PokeIdle-Mini.desktop"
fi

echo ""
echo "[PokeIdle Mini] Pronto! Como rodar:"
echo "  1) Com mini-janela (para primeiro login): bash pokeidle-hub/debian/start-mini.sh"
echo "  2) Sem ambiente grafico (CPU minima):    bash pokeidle-hub/debian/start-mini-headless.sh"
echo "  Se o driver de video do Mini-PC der erro, passe --no-gpu no final."
