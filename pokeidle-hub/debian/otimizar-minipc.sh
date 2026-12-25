#!/usr/bin/env bash
set -euo pipefail

# Otimizador seguro para Mini-PC Debian (ex.: i3-5005U + 8 GB RAM + HDD 1 TB)
# Uso:
#   bash pokeidle-hub/debian/otimizar-minipc.sh           # aplica otimizacoes seguras + relatorio antes/depois
#   bash pokeidle-hub/debian/otimizar-minipc.sh --check   # apenas mostra diagnostico (nao altera nada)

ONLY_CHECK=0
if [[ "${1:-}" == "--check" ]]; then
  ONLY_CHECK=1
fi

mostrar_diagnostico() {
  local titulo="$1"
  echo ""
  echo "============================================================"
  echo " $titulo"
  echo "============================================================"
  echo "Host: $(hostname) | Kernel: $(uname -r)"
  lscpu 2>/dev/null | grep -E "Model name|CPU\(s\):" | head -n 3 || true
  if [ -r /sys/class/thermal/thermal_zone0/temp ]; then
    local max_c=0
    for z in /sys/class/thermal/thermal_zone*/temp; do
      [ -r "$z" ] || continue
      local v
      v=$(cat "$z" 2>/dev/null || echo 0)
      case "$v" in ''|*[!0-9]*) continue ;; esac
      if [ "$v" -gt "$max_c" ]; then max_c="$v"; fi
    done
    echo "Temp CPU max: $((max_c / 1000))°C"
  fi
  echo ""
  echo "-- Memoria & Swap --"
  free -h
  echo ""
  echo "-- Dispositivos Swap / ZRAM --"
  swapon --show 2>/dev/null || echo "(nenhum swap ativo)"
  echo ""
  echo "-- Disco (ROTA=1 significa HDD mecanico) --"
  lsblk -d -o NAME,SIZE,ROTA,MODEL 2>/dev/null || true
  echo ""
  echo "-- Top 8 processos por RAM --"
  ps -eo pid,pcpu,pmem,rss,comm --sort=-rss | head -n 9 | awk 'NR==1{print $0} NR>1{printf "%6s %5s%% %5s%% %6.0fMB %s\n",$1,$2,$3,$4/1024,$5}'
  if command -v xfconf-query >/dev/null 2>&1 && [ -n "${DISPLAY:-}" ]; then
    local comp
    comp=$(xfconf-query -c xfwm4 -p /general/use_compositing 2>/dev/null || echo "desconhecido")
    echo ""
    echo "Compositor XFCE (xfwm4): $comp"
  fi
  echo ""
  echo "-- Sysctl atual --"
  printf "swappiness=%s | vfs_cache_pressure=%s | dirty_bg=%s | dirty=%s | page-cluster=%s\n" \
    "$(cat /proc/sys/vm/swappiness 2>/dev/null || echo '?')" \
    "$(cat /proc/sys/vm/vfs_cache_pressure 2>/dev/null || echo '?')" \
    "$(cat /proc/sys/vm/dirty_background_ratio 2>/dev/null || echo '?')" \
    "$(cat /proc/sys/vm/dirty_ratio 2>/dev/null || echo '?')" \
    "$(cat /proc/sys/vm/page-cluster 2>/dev/null || echo '?')"
}

mostrar_diagnostico "DIAGNOSTICO ANTES — Mini-PC Debian"

if [ "$ONLY_CHECK" -eq 1 ]; then
  echo ""
  echo "Modo --check concluido (nenhuma alteracao aplicada)."
  exit 0
fi

echo ""
echo "[1/5] Instalando e configurando ZRAM (RAM comprimida LZ4 p/ evitar swap lento no HDD)..."
sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends zram-tools

sudo tee /etc/default/zramswap >/dev/null <<'EOF'
# Gerado por pokeidle-hub/debian/otimizar-minipc.sh
# 35% da RAM (~2.8 GB em 8 GB) comprimida com LZ4 e prioridade maior que swap em HDD
ALGO=lz4
PERCENT=35
PRIORITY=100
EOF

sudo systemctl enable --now zramswap.service >/dev/null 2>&1 || true
sudo systemctl restart zramswap.service 2>/dev/null || sudo zramswap restart 2>/dev/null || true

echo "[2/5] Aplicando tuning de kernel (sysctl) para HDD mecanico + ZRAM + Electron..."
SWAPPINESS_VAL=10
if swapon --show 2>/dev/null | grep -qi zram; then
  # Com ZRAM ativo (prioridade 100 > disco), swappiness 60 comprime paginas ociosas do Electron na RAM em vez de matar cache
  SWAPPINESS_VAL=60
fi

sudo tee /etc/sysctl.d/99-pokeidle-minipc.conf >/dev/null <<EOF
# Otimizacao segura para Mini-PC 24/7 com Electron + HDD + ZRAM
vm.swappiness=${SWAPPINESS_VAL}
vm.vfs_cache_pressure=120
vm.dirty_background_ratio=5
vm.dirty_ratio=10
vm.page-cluster=0
EOF
sudo sysctl --system >/dev/null 2>&1 || sudo sysctl -p /etc/sysctl.d/99-pokeidle-minipc.conf >/dev/null 2>&1 || true

echo "[3/5] Desativando compositor do XFCE (menos CPU constante no Xorg/RustDesk)..."
if command -v xfconf-query >/dev/null 2>&1 && [ -n "${DISPLAY:-}" ]; then
  xfconf-query -c xfwm4 -p /general/use_compositing -s false 2>/dev/null || true
  echo "  -> Compositor XFCE desativado."
else
  echo "  -> Sem sessao XFCE/DISPLAY ativa (pule ou rode pelo terminal do XFCE)."
fi

echo "[4/5] Verificando CPU governor e limpando caches antigos de pacotes/miniaturas..."
if [ -d /sys/devices/system/cpu/cpu0/cpufreq ]; then
  echo "  -> Governor atual: $(cat /sys/devices/system/cpu/cpu0/cpufreq/scaling_governor 2>/dev/null || echo 'desconhecido')"
fi
sudo apt-get clean >/dev/null 2>&1 || true
rm -rf "${HOME}/.cache/thumbnails/"* 2>/dev/null || true

echo "[5/5] Verificando processos extras que consomem CPU desnecessaria..."
if pgrep -x btop >/dev/null 2>&1; then
  echo "  [DICA] 'btop' esta aberto agora — fechar o btop quando nao estiver diagnosticando economiza CPU constante."
fi
if [ -f "${HOME}/Documentos/twitch-mod/tokens-contas.json" ]; then
  echo "  [OK] tokens-contas.json encontrado (pronto para Resgate Twitch Ultra-Leve)."
else
  echo "  [INFO] tokens-contas.json nao encontrado em ~/Documentos/twitch-mod (copie do PC se quiser resgate automatico Twitch no Mini-PC)."
fi

mostrar_diagnostico "DIAGNOSTICO DEPOIS — Mini-PC Debian"

echo ""
echo "Concluido! Para aplicar tambem as novas otimizacoes do PokeIdle Mini e do Twitch App:"
echo "  1) Reinicie o PokeIdle Mini:"
echo "     pkill -f 'pokeidle-hub/main.js' || true"
echo "     nohup bash pokeidle-hub/debian/start-mini.sh --no-gpu > ~/pokeidle-mini.log 2>&1 &"
echo "  2) Se usar o Twitch Live Viewer no Mini-PC, reinicie-o tambem:"
echo "     pkill -f 'twitch-mod/main.js' || true"
echo "     nohup bash debian/start-twitch.sh > ~/twitch-mod.log 2>&1 &"
