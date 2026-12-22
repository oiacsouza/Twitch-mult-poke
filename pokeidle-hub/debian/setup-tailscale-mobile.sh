#!/usr/bin/env bash
set -euo pipefail

# Configura acesso externo FIXO e privado ao Painel Móvel (/mobile) do PokeIdle Mini via Tailscale.
# - URL e IP 100% fixos (nunca mudam ao reiniciar, diferente de Cloudflare quick tunnel)
# - Super leve (~25 MB RAM, ~0% CPU parado) — ideal para Mini-PC Debian
# - Zero porta aberta no roteador, funciona atrás de CGNAT e só seus dispositivos têm acesso

PORT="${POKEIDLE_LAN_PORT:-4789}"

echo "============================================================"
echo "  PokeIdle Mini — Setup de Acesso Externo Fixo (Tailscale)"
echo "============================================================"

if ! command -v tailscale >/dev/null 2>&1; then
  echo "[1/4] Instalando Tailscale..."
  curl -fsSL https://tailscale.com/install.sh | sh
else
  echo "[1/4] Tailscale ja instalado: $(tailscale version | head -n 1)"
fi

echo "[2/4] Garantindo servico tailscaled ativo no boot..."
sudo systemctl enable --now tailscaled

TS_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
if [ -z "$TS_IP" ]; then
  echo "[3/4] Conectando este Mini-PC a sua conta Tailscale..."
  echo "      (Abra o link exibido abaixo no celular ou PC e faca login)"
  sudo tailscale up
  TS_IP="$(tailscale ip -4 2>/dev/null | head -n 1 || true)"
else
  echo "[3/4] Mini-PC ja conectado ao Tailscale (IP fixo: $TS_IP)"
fi

echo "[4/4] Configurando rota HTTPS privada fixa (tailscale serve -> 127.0.0.1:$PORT)..."
SERVE_OK=0
if command -v timeout >/dev/null 2>&1; then
  if timeout 12 sudo tailscale serve --bg "$PORT" 2>&1; then
    SERVE_OK=1
  fi
elif sudo tailscale serve --bg "$PORT" 2>&1; then
  SERVE_OK=1
fi

TS_DNS="$(tailscale status --json 2>/dev/null | node -e "
  let s = '';
  process.stdin.on('data', d => s += d);
  process.stdin.on('end', () => {
    try {
      const j = JSON.parse(s);
      console.log(String(j?.Self?.DNSName || '').replace(/\.+$/, ''));
    } catch {}
  });
" 2>/dev/null || true)"

echo ""
echo "============================================================"
echo "  ACESSO EXTERNO FIXO PRONTO!"
echo "============================================================"
if [ "$SERVE_OK" -eq 1 ] && [ -n "$TS_DNS" ]; then
  echo "  Link FIXO HTTPS (recomendado): https://${TS_DNS}/mobile"
fi
if [ -n "$TS_IP" ]; then
  echo "  Link FIXO por IP Tailscale:    http://${TS_IP}:${PORT}/mobile"
fi
if [ "$SERVE_OK" -ne 1 ]; then
  echo ""
  echo "  Nota: HTTPS via 'tailscale serve' ainda nao esta habilitado na sua conta"
  echo "        Tailscale (opcional — o link http://${TS_IP}:${PORT}/mobile JA funciona"
  echo "        100% criptografado pelo tunel WireGuard!). Se quiser HTTPS fixo, ative"
  echo "        'HTTPS Certificates' em https://login.tailscale.com/admin/dns e rode"
  echo "        novamente: sudo tailscale serve --bg ${PORT}"
fi

if ss -tln 2>/dev/null | grep -q ":${PORT} "; then
  echo ""
  echo "  [OK] PokeIdle Mini ja esta escutando na porta ${PORT}."
else
  echo ""
  echo "  [AVISO] Nenhum servico escutando na porta ${PORT} agora."
  echo "          Inicie o Mini-PC com: nohup bash pokeidle-hub/debian/start-mini-headless.sh > ~/pokeidle-mini.log 2>&1 &"
fi

echo ""
echo "  No celular (Android/iPhone):"
echo "    1. Instale o app 'Tailscale' e entre na MESMA conta."
echo "    2. Deixe o botao do Tailscale ligado (VPN ativa)."
echo "    3. Abra o link fixo acima no navegador e cole o Token do Mini-PC."
echo "    4. Salve nos favoritos ou 'Adicionar a tela inicial' — o link NUNCA muda!"
echo "============================================================"
