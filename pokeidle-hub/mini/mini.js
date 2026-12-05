(() => {
  'use strict';

  const hub = window.pokeidleHub;
  const $ = (s) => document.querySelector(s);

  let state = { activeAccountId: 'c2', ultraLightEnabled: true, accounts: [] };
  let appInfo = null;
  let lastRenderAt = 0;

  function fmtCompact(n) {
    const v = Number(n || 0);
    if (Math.abs(v) >= 1e9) return (v / 1e9).toFixed(2) + ' bi';
    if (Math.abs(v) >= 1e6) return (v / 1e6).toFixed(2) + ' mi';
    if (Math.abs(v) >= 1e3) return (v / 1e3).toFixed(1) + ' k';
    return Number(Math.round(v)).toLocaleString('pt-BR');
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function hasVisibleGame() {
    return (state.accounts || []).some((a) => a.connected && a.id === state.activeAccountId && a.videoMode === 'normal');
  }

  function syncBounds() {
    const show = hasVisibleGame();
    const pane = $('#game-pane');
    const idle = $('#idle-note');
    if (pane) pane.classList.toggle('show', show);
    if (idle) idle.style.display = show ? 'none' : 'flex';
    if (!show || !pane) return;
    const r = pane.getBoundingClientRect();
    if (r.width >= 100 && r.height >= 100) {
      hub.setGameBounds({
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      });
    }
  }

  function render() {
    $('#btn-ultra').classList.toggle('on', !!state.ultraLightEnabled);
    const host = $('#cards');
    if (!host) return;
    host.innerHTML = '';

    for (const acc of state.accounts || []) {
      const t = acc.telemetry || {};
      const p = t.player || {};
      const fs = t.farmSession || {};
      const code = acc.id.toUpperCase();
      const card = document.createElement('div');
      card.className = 'card' + (!acc.connected ? ' off' : '') + (acc.connected && acc.id === state.activeAccountId && acc.videoMode === 'normal' ? ' active' : '');

      const goldH = fs.goldH !== null && fs.goldH !== undefined ? `${fs.goldH >= 0 ? '+' : ''}${fmtCompact(fs.goldH)}` : '--';
      const xpH = fs.xpH !== null && fs.xpH !== undefined ? fmtCompact(fs.xpH) : '--';
      const visibleNow = acc.connected && acc.id === state.activeAccountId && acc.videoMode === 'normal';

      const btns = !acc.connected
        ? `<button class="on act" data-a="conn">+ Conectar (Sem Vídeo)</button>`
        : `
          <button class="act ${visibleNow ? 'on' : ''}" data-a="peek">${visibleNow ? '🙈 Ocultar' : '👁️ Ver'}</button>
          <button class="act ${t.ecoActive ? 'on' : ''}" data-a="eco">${t.ecoActive ? '⚡ Ultra' : '🎮 Eco'}</button>
          <button class="act" data-a="reload" title="Recarregar">🔄</button>
          <button class="act danger" data-a="disc" title="Desconectar">✕</button>
        `;

      const rateStr = acc.connected
        ? (() => {
            const as = acc.autoSell;
            const asTag = as ? ` · 🏷️ ${as.enabled ? 'ON' : 'OFF'}(${as.usedSlots || 0})` : '';
            return `Nv <b>${Number(p.level || 0).toLocaleString('pt-BR')}</b> · XP/h: <b>${xpH}</b> · 🪙/h: <b>${goldH}</b> · ✨${fs.shinies || 0} 🥉${fs.tokens || 0}${asTag}`;
          })()
        : 'Desconectada · pronto para ativar pelo Mini-PC ou pelo PC Principal via LAN';

      card.innerHTML = `
        <div class="row" style="justify-content:space-between;">
          <span>${acc.connected ? (t.wsReady ? '🟢' : '🟡') : '⚪'} <b>${code}</b> ${esc(p.nick || acc.label)} <span class="muted">(${esc(acc.role)})</span></span>
          <div class="row">${btns}</div>
        </div>
        <div class="muted">${rateStr}</div>
      `;

      card.querySelectorAll('.act').forEach((btn) => {
        btn.onclick = async () => {
          const a = btn.dataset.a;
          if (a === 'conn') {
            state = await hub.connectAccount(acc.id, { videoMode: 'headless', muted: true, makeActive: false });
          } else if (a === 'peek') {
            if (visibleNow) {
              await hub.setPerfMode({ accountId: acc.id, videoMode: 'headless', muted: true });
            } else {
              await hub.switchAccount(acc.id);
              await hub.setPerfMode({ accountId: acc.id, videoMode: 'normal', muted: true });
            }
            state = await hub.getAccountsState();
          } else if (a === 'eco') {
            hub.sendGameCommand('toggle-game-eco', {}, acc.id);
          } else if (a === 'reload') {
            await hub.reloadGame(acc.id);
          } else if (a === 'disc') {
            state = await hub.disconnectAccount(acc.id);
          }
          render();
          requestAnimationFrame(syncBounds);
        };
      });

      host.appendChild(card);
    }

    requestAnimationFrame(syncBounds);
  }

  function renderLanBanner() {
    const info = appInfo?.lanServer;
    const el = $('#lan-info');
    if (!el) return;
    if (!info?.ok) {
      el.textContent = info?.error ? `erro (${info.error})` : 'desativado';
      return;
    }
    const ip = info.ips?.[0] || '127.0.0.1';
    el.innerHTML = `<code>${esc(ip)}:${info.port}</code> · Token: <code>${esc(appInfo.lanToken)}</code>`;
  }

  async function boot() {
    appInfo = await hub.getAppInfo();
    $('#chk-hunt').checked = !!appInfo?.huntExtEnabled;
    if ($('#chk-rotom')) $('#chk-rotom').checked = !!appInfo?.rotomExtEnabled;
    renderLanBanner();

    state = await hub.getAccountsState();
    render();

    hub.onAccountsState((s) => {
      state = s;
      render();
    });

    hub.onGameEvent(async () => {
      const now = Date.now();
      if (now - lastRenderAt < 2000) return;
      lastRenderAt = now;
      state = await hub.getAccountsState();
      render();
    });

    window.addEventListener('resize', syncBounds);

    $('#btn-ultra').onclick = async () => {
      await hub.setPerfMode({ ultraLight: !state.ultraLightEnabled });
      state = await hub.getAccountsState();
      render();
    };
    $('#btn-hide-all').onclick = async () => {
      await hub.setPerfMode({ applyAllVideoMode: 'headless', muted: true });
      state = await hub.getAccountsState();
      render();
    };
    $('#chk-hunt').onchange = async () => {
      await hub.setHuntExt($('#chk-hunt').checked);
    };
    if ($('#chk-rotom')) {
      $('#chk-rotom').onchange = async () => {
        await hub.setRotomExt($('#chk-rotom').checked);
      };
    }
    $('#btn-copy-lan').onclick = () => {
      const ip = appInfo?.lanServer?.ips?.[0] || '127.0.0.1';
      const port = appInfo?.lanServer?.port || 4789;
      const txt = `${ip}:${port} | ${appInfo?.lanToken || ''}`;
      hub.copyText(txt);
      $('#btn-copy-lan').textContent = '✓ Copiado!';
      setTimeout(() => { $('#btn-copy-lan').textContent = '📋 Copiar IP + Token'; }, 1500);
    };

    setInterval(async () => {
      const m = await hub.getMetrics();
      const cpuStr = m.sysCpuPct != null ? `${m.sysCpuPct}%` : `${m.cpuPct}%`;
      const tempStr = m.tempC != null ? ` · 🌡️ ${m.tempC}°C` : '';
      $('#m-metrics').textContent = `RAM: ${m.ramMb} MB · CPU: ${cpuStr}${tempStr}`;
      state = await hub.getAccountsState();
      render();
    }, 5000);
  }

  boot();
})();
