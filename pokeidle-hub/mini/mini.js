(() => {
  'use strict';

  const hub = window.pokeidleHub;
  const $ = (s) => document.querySelector(s);

  let state = { activeAccountId: 'c2', ultraLightEnabled: true, accounts: [] };
  let appInfo = null;
  let lastRenderAt = 0;
  let lastBoundsSig = '';
  let lastCardsSig = '';
  let lastBannerSig = '';
  const btnTimers = new Map();

  function setTempLabel(el, text, fallback, ms = 1600) {
    if (!el) return;
    if (btnTimers.has(el)) clearTimeout(btnTimers.get(el));
    el.textContent = text;
    btnTimers.set(el, setTimeout(() => {
      btnTimers.delete(el);
      el.textContent = fallback;
    }, ms));
  }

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

  function pillClass(st) {
    if (st === 'concluido') return 'ok';
    if (st === 'falha') return 'err';
    if (st === 'atencao') return 'warn';
    return 'pend';
  }

  function fmtAgeSec(sec) {
    if (sec == null || !Number.isFinite(Number(sec))) return '--';
    const s = Math.max(0, Math.round(Number(sec)));
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m`;
    return `${Math.floor(m / 60)}h${m % 60}m`;
  }

  function hasVisibleGame() {
    return (state.accounts || []).some((a) => a.connected && a.id === state.activeAccountId && a.videoMode === 'normal');
  }

  function syncBounds(force = false) {
    const show = hasVisibleGame();
    const pane = $('#game-pane');
    const idle = $('#idle-note');
    if (pane) pane.classList.toggle('show', show);
    if (idle) idle.style.display = show ? 'none' : 'flex';
    if (!show || !pane) {
      lastBoundsSig = 'hidden';
      return;
    }
    const r = pane.getBoundingClientRect();
    if (r.width >= 100 && r.height >= 100) {
      const bounds = {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
      const sig = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
      if (!force && sig === lastBoundsSig) return;
      lastBoundsSig = sig;
      hub.setGameBounds(bounds);
    }
  }

  function renderHealthBanner(accs) {
    const sumEl = $('#m-health-summary');
    const banEl = $('#health-banner');
    const connected = accs.filter((a) => a.connected);
    const broken = connected.filter((a) => a.health?.status === 'falha' || a.health?.state === 'stalled');
    const warnPvp = connected.filter((a) => a.health?.state === 'pvp_auto_off');
    const okCount = connected.filter((a) => a.health?.state === 'healthy').length;

    if (sumEl) {
      if (!connected.length) {
        sumEl.className = 'pill pend';
        sumEl.textContent = '0 contas ativas';
      } else if (broken.length) {
        sumEl.className = 'pill err';
        sumEl.textContent = `🚨 ${broken.length} precisa ação (${okCount}/${connected.length} OK)`;
      } else if (warnPvp.length) {
        sumEl.className = 'pill warn';
        sumEl.textContent = `⚠️ C1 Fila PvP OFF (${okCount}/${connected.length} OK)`;
      } else if (okCount === connected.length) {
        sumEl.className = 'pill ok';
        sumEl.textContent = `🟢 ${okCount}/${connected.length} Rodando OK`;
      } else {
        sumEl.className = 'pill pend';
        sumEl.textContent = `🟡 ${okCount}/${connected.length} Conectando...`;
      }
    }

    if (!banEl) return;
    const target = broken[0] || warnPvp[0];
    if (!target) {
      if (lastBannerSig !== 'none') {
        lastBannerSig = 'none';
        banEl.style.display = 'none';
        banEl.innerHTML = '';
      }
      return;
    }
    const h = target.health || {};
    const code = target.id.toUpperCase();
    const isWarnOnly = h.state === 'pvp_auto_off' || h.state === 'stalled';
    const bSig = `${target.id}:${h.state}:${h.badge || ''}:${h.detail || ''}`;
    if (bSig === lastBannerSig) return;
    lastBannerSig = bSig;
    banEl.className = 'alert-strip' + (isWarnOnly ? ' warn' : '');
    banEl.style.display = 'flex';
    const fixBtn = h.state === 'need_login' || h.state === 'captcha_required'
      ? `<button id="btn-fix-banner" class="on">👁️ Abrir ${code} p/ Entrar</button>`
      : (h.state === 'pvp_auto_off'
        ? `<button id="btn-fix-banner" class="on">⚔️ Ligar Fila PvP C1</button>`
        : (h.state === 'session_taken'
          ? `<button id="btn-fix-banner" class="on">⚡ Reassumir ${code}</button>`
          : `<button id="btn-fix-banner">🔄 Recarregar ${code}</button>`));
    banEl.innerHTML = `<span><b>${code}</b> (${esc(h.badge || 'Atenção')}) · ${esc(h.detail || '')}</span><div class="row">${fixBtn}</div>`;
    const btn = $('#btn-fix-banner');
    if (btn) {
      btn.onclick = async () => {
        if (h.state === 'need_login' || h.state === 'captcha_required') {
          await hub.switchAccount(target.id);
          await hub.setPerfMode({ accountId: target.id, videoMode: 'normal', muted: true });
          state = await hub.getAccountsState();
          render();
        } else if (h.state === 'pvp_auto_off') {
          await hub.runRoutineAction({ action: 'set-automation', accountId: target.id, patch: { pvpAutoFila: true } });
        } else if (h.state === 'session_taken') {
          hub.sendGameCommand('reclaim-session-soft', {}, target.id);
        } else {
          await hub.reloadGame(target.id);
        }
      };
    }
  }

  function render() {
    $('#btn-ultra').classList.toggle('on', !!state.ultraLightEnabled);
    const accs = state.accounts || [];
    renderHealthBanner(accs);
    const host = $('#cards');
    if (!host) return;

    const parts = [];
    for (const acc of accs) {
      const t = acc.telemetry || {};
      const p = t.player || {};
      const fs = t.farmSession || {};
      const h = acc.health || {};
      const code = acc.id.toUpperCase();
      const isErr = acc.connected && (h.status === 'falha' || h.state === 'stalled');
      const visibleNow = acc.connected && acc.id === state.activeAccountId && acc.videoMode === 'normal';
      const cls = 'card'
        + (!acc.connected ? ' off' : '')
        + (isErr ? ' err' : '')
        + (visibleNow ? ' active' : '');

      const goldH = fs.goldH !== null && fs.goldH !== undefined ? `${fs.goldH >= 0 ? '+' : ''}${fmtCompact(fs.goldH)}` : '--';
      const xpH = fs.xpH !== null && fs.xpH !== undefined ? fmtCompact(fs.xpH) : '--';
      const c1PvpBtn = acc.connected && acc.id === 'c1' && t.wsReady
        ? `<button class="act ${t.pvpAutoFila ? 'on' : ''}" data-id="${acc.id}" data-a="pvp-auto" title="Ligar/desligar Fila Automática PvP">${t.pvpAutoFila ? '⚔️ PvP ON' : '⚔️ PvP OFF'}</button>`
        : '';

      const btns = !acc.connected
        ? `<button class="on act" data-id="${acc.id}" data-a="conn">+ Conectar (Sem Vídeo)</button>`
        : `
          ${c1PvpBtn}
          <button class="act ${visibleNow ? 'on' : ''}" data-id="${acc.id}" data-a="peek">${visibleNow ? '🙈 Ocultar' : '👁️ Ver'}</button>
          <button class="act ${t.ecoActive ? 'on' : ''}" data-id="${acc.id}" data-a="eco">${t.ecoActive ? '⚡ Ultra' : '🎮 Eco'}</button>
          <button class="act" data-id="${acc.id}" data-a="reload" title="Recarregar">🔄</button>
          <button class="act danger" data-id="${acc.id}" data-a="disc" title="Desconectar">✕</button>
        `;

      const zoneTxt = t.noCentro ? 'Centro' : (t.inTower ? 'Torre' : (t.zone || ''));
      const ageTxt = h.lastSignalAgeSec != null ? ` · há ${fmtAgeSec(h.lastSignalAgeSec)}` : '';
      const healthPill = acc.connected
        ? `<span class="pill ${pillClass(h.status)}">${esc(h.badge || (t.wsReady ? 'WS OK' : 'Aguardando'))}</span>`
        : '<span class="pill pend">Offline</span>';
      const dot = !acc.connected ? '⚪' : (h.status === 'falha' ? '🔴' : (h.status === 'concluido' ? '🟢' : (h.status === 'atencao' ? '🟠' : '🟡')));

      const rateStr = acc.connected
        ? (() => {
            const as = acc.autoSell;
            const asTag = as ? ` · 🏷️ ${as.enabled ? 'ON' : 'OFF'}(${as.usedSlots || 0})` : '';
            const zTag = zoneTxt ? ` · 🗺️ ${esc(zoneTxt)}` : '';
            return `Nv <b>${Number(p.level || 0).toLocaleString('pt-BR')}</b> · XP/h: <b>${xpH}</b> · 🪙/h: <b>${goldH}</b> · ✨${fs.shinies || 0} 🥉${fs.tokens || 0}${asTag}${zTag}${ageTxt}`;
          })()
        : 'Desconectada · pronto para ativar pelo Mini-PC ou pelo PC Principal via LAN';

      parts.push(`
        <div class="${cls}">
          <div class="row" style="justify-content:space-between;">
            <span class="row" style="gap:5px;">${dot} <b>${code}</b> ${esc(p.nick || acc.label)} ${healthPill}</span>
            <div class="row">${btns}</div>
          </div>
          <div class="muted">${rateStr}</div>
        </div>
      `);
    }

    const html = parts.join('');
    if (html !== lastCardsSig) {
      lastCardsSig = html;
      host.innerHTML = html;
    }

    requestAnimationFrame(() => syncBounds(false));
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
    const remoteUrl = appInfo?.mobileAccess?.remoteUrl || '';
    const remoteHtml = remoteUrl ? ` · Viagem: <code>${esc(remoteUrl)}</code>` : '';
    el.innerHTML = `<code>${esc(ip)}:${info.port}</code>${remoteHtml} · Token: <code>${esc(appInfo.lanToken)}</code>`;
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
      if (document.hidden) return;
      render();
    });

    hub.onGameEvent(async () => {
      if (document.hidden) return;
      const now = Date.now();
      if (now - lastRenderAt < 4000) return;
      lastRenderAt = now;
      state = await hub.getAccountsState();
      render();
    });

    const cardsHost = $('#cards');
    if (cardsHost) {
      cardsHost.addEventListener('click', async (ev) => {
        const btn = ev.target.closest?.('.act');
        if (!btn) return;
        const accId = btn.dataset.id;
        const a = btn.dataset.a;
        const acc = (state.accounts || []).find((x) => x.id === accId);
        if (!acc) return;
        const t = acc.telemetry || {};
        const visibleNow = acc.connected && acc.id === state.activeAccountId && acc.videoMode === 'normal';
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
        } else if (a === 'pvp-auto') {
          await hub.runRoutineAction({ action: 'set-automation', accountId: acc.id, patch: { pvpAutoFila: !(t.pvpAutoFila === true) } });
          setTimeout(async () => { state = await hub.getAccountsState(); render(); }, 450);
        } else if (a === 'eco') {
          hub.sendGameCommand('toggle-game-eco', {}, acc.id);
        } else if (a === 'reload') {
          await hub.reloadGame(acc.id);
        } else if (a === 'disc') {
          state = await hub.disconnectAccount(acc.id);
        }
        render();
        requestAnimationFrame(() => syncBounds(false));
      });
    }

    window.addEventListener('resize', () => syncBounds(true));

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
    if ($('#btn-clean-cache')) {
      $('#btn-clean-cache').onclick = async () => {
        $('#btn-clean-cache').textContent = '⏳...';
        await hub.clearCache('all');
        const m = await hub.getMetrics();
        const cpuStr = m.sysCpuPct != null ? `${m.sysCpuPct}%` : `${m.cpuPct}%`;
        const tempStr = m.tempC != null ? ` · 🌡️ ${m.tempC}°C` : '';
        $('#m-metrics').textContent = `RAM: ${m.ramMb} MB · CPU: ${cpuStr}${tempStr}`;
        setTempLabel($('#btn-clean-cache'), '✓ RAM OK', '🧹 RAM');
      };
    }
    if ($('#btn-reload-stalled')) {
      $('#btn-reload-stalled').onclick = async () => {
        let count = 0;
        for (const a of state.accounts || []) {
          if (a.connected && (a.health?.state === 'ws_offline' || a.health?.state === 'stalled' || a.health?.state === 'session_taken' || a.health?.state === 'ip_limit')) {
            if (a.health?.state === 'session_taken') {
              hub.sendGameCommand('reclaim-session-soft', {}, a.id);
            } else {
              await hub.reloadGame(a.id);
            }
            count++;
          }
        }
        setTempLabel($('#btn-reload-stalled'), count ? `✓ ${count} retomada(s)` : '✓ Tudo OK', '🩺 Destravar', 1800);
      };
    }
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
      setTempLabel($('#btn-copy-lan'), '✓ Copiado!', '📋 Copiar IP + Token', 1500);
    };

    const refreshMetricsAndState = async () => {
      const m = await hub.getMetrics();
      const cpuStr = m.sysCpuPct != null ? `${m.sysCpuPct}%` : `${m.cpuPct}%`;
      const tempStr = m.tempC != null ? ` · 🌡️ ${m.tempC}°C` : '';
      $('#m-metrics').textContent = `RAM: ${m.ramMb} MB · CPU: ${cpuStr}${tempStr}`;
      state = await hub.getAccountsState();
      render();
    };
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshMetricsAndState().catch(() => {});
    });
    setInterval(() => {
      if (document.hidden) return;
      refreshMetricsAndState().catch(() => {});
    }, 6000);
  }

  boot();
})();
