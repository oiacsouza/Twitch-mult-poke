'use strict';

(() => {
  window.__pokeDeckMiniErrors = [];
  window.addEventListener('error', (e) => {
    window.__pokeDeckMiniErrors.push(String(e?.message || e));
  });
  window.addEventListener('unhandledrejection', (e) => {
    window.__pokeDeckMiniErrors.push(String(e?.reason?.message || e?.reason || e));
  });

  const api = window.pokeDeck;
  if (!api) return;

  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtNum = (n) => Number.isFinite(Number(n)) ? Math.round(Number(n)).toLocaleString('pt-BR') : '--';
  const fmtHora = (ts) => ts ? new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '--:--';

  let accounts = [];
  let bonus = null;
  let lan = null;
  let openingBatch = false;

  function setStatusMsg(msg) {
    const el = $('#mini-toast');
    if (el) el.textContent = `${fmtHora(Date.now())} · ${msg}`;
  }

  function renderAccounts() {
    const host = $('#acc-list');
    if (!host) return;
    const onlineCount = accounts.filter((a) => a.connected).length;
    const sumEl = $('#acc-summary');
    if (sumEl) {
      sumEl.textContent = `${onlineCount}/4 ativas em 1 FPS · Áudio mudo · 0 vídeo`;
    }

    host.innerHTML = accounts.map((a) => {
      let badgeCls = '';
      let badgeTxt = 'Offline';
      if (a.connected) {
        if (a.loadError) {
          badgeCls = 'err';
          badgeTxt = 'Erro rede';
        } else if (a.loading) {
          badgeCls = 'warn';
          badgeTxt = 'Carregando';
        } else {
          badgeCls = 'ok';
          badgeTxt = 'Farm Ativo';
        }
      }
      return `
        <div class="row acc-row">
          <div class="row-main">
            <strong>${esc(a.label)}</strong>
            <span class="badge ${badgeCls}">${esc(badgeTxt)}</span>
            ${a.loadError ? `<span class="sub">${esc(a.loadError)}</span>` : ''}
          </div>
          <div class="actions">
            ${a.connected
              ? `<button class="btn" data-rel="${esc(a.id)}" title="Recarregar ${esc(a.label)}">↻</button><button class="btn" data-off="${esc(a.id)}">Fechar</button>`
              : `<button class="btn primary" data-on="${esc(a.id)}">Abrir</button>`}
          </div>
        </div>
      `;
    }).join('');

    host.querySelectorAll('[data-on]').forEach((b) => {
      b.onclick = async () => {
        setStatusMsg(`Abrindo ${b.dataset.on.toUpperCase()} em modo sem vídeo...`);
        await api.connectAccount(b.dataset.on, { videoMode: 'headless', muted: true });
      };
    });
    host.querySelectorAll('[data-off]').forEach((b) => {
      b.onclick = async () => {
        await api.disconnectAccount(b.dataset.off);
        setStatusMsg(`${b.dataset.off.toUpperCase()} fechada.`);
      };
    });
    host.querySelectorAll('[data-rel]').forEach((b) => {
      b.onclick = async () => {
        setStatusMsg(`Recarregando ${b.dataset.rel.toUpperCase()}...`);
        await api.reloadAccount(b.dataset.rel);
      };
    });
  }

  function renderBonus() {
    if (!bonus) return;
    const btnAuto = $('#btn-tw-auto');
    if (btnAuto) {
      btnAuto.textContent = bonus.autoRedeemTwitch ? 'AUTO ON' : 'AUTO OFF';
      btnAuto.classList.toggle('on', !!bonus.autoRedeemTwitch);
    }

    const btnForce = $('#btn-tw-force');
    if (btnForce) {
      btnForce.textContent = bonus.forceMiniLocalTwitch ? 'Forçar Local ON' : 'Auto PC↔Mini';
      btnForce.classList.toggle('warn', !!bonus.forceMiniLocalTwitch);
    }

    const coord = bonus.coordinator || {};
    const banner = $('#coord-banner');
    if (banner) {
      if (bonus.forceMiniLocalTwitch) {
        banner.className = 'banner auto';
        banner.textContent = 'Modo Local Forçado: este Mini-PC está executando o popout Twitch diretamente.';
      } else if (coord.pcHandlingTwitch) {
        banner.className = 'banner ok';
        banner.textContent = `PC Principal conectado (${fmtHora(coord.pcLastSyncAt)}) · Popout Twitch no PC (0 RAM extra aqui).`;
      } else {
        banner.className = 'banner auto';
        banner.textContent = bonus.autoRedeemTwitch
          ? 'Modo Autônomo Ativo: PC Principal desligado — Mini-PC assumiu o resgate Twitch C1–C4.'
          : 'Auto-resgate Twitch pausado (clique em AUTO ON para ativar).';
      }
    }

    const kickInfo = $('#kick-mini-info');
    if (kickInfo) {
      if (coord.pcOnline && Array.isArray(coord.pcKickSlots) && coord.pcKickSlots.length > 0) {
        const resumo = coord.pcKickSlots
          .map((s) => `#${s.slug} ${s.points != null ? `${fmtNum(s.points)}/${fmtNum(s.minCost || 200)}` : 'conectando'}`)
          .join(' · ');
        kickInfo.textContent = `Kick C1 (no PC Principal): ${coord.pcKickActiveCount}/2 lives ativas (${resumo})`;
      } else if (coord.pcOnline) {
        kickInfo.textContent = 'Kick C1 (no PC Principal): PC conectado · 0/2 lives abertas agora.';
      } else {
        kickInfo.textContent = 'Kick C1: exclusiva do PC Principal para poupar RAM deste Mini-PC.';
      }
    }

    const tw = bonus.twitch || {};
    const subEl = $('#tw-sub');
    if (subEl) {
      subEl.textContent = tw.error
        || (tw.redeeming ? (tw.progressText || 'Resgatando no popout Ultra-Leve...') : (tw.checking ? 'Consultando GQL...' : (tw.lastCheckAt ? `Saldos às ${fmtHora(tw.lastCheckAt)} · GQL 0 MB` : 'GQL 0 MB a cada 5 min')));
    }

    const list = ['c1', 'c2', 'c3', 'c4'].map((id) => tw.accounts?.[id]).filter(Boolean);
    const twHost = $('#tw-list');
    if (!twHost) return;
    twHost.innerHTML = list.length
      ? list.map((a) => {
          const best = a.eligibleChannels?.[0];
          const ng = a.nextGoal;
          let badgeCls = '';
          let badgeTxt = 'Acumulando';
          let info = `${fmtNum(a.totalPoints)} pts`;
          if (a.error) {
            badgeCls = 'err';
            badgeTxt = 'Atenção';
            info = a.error;
          } else if (a.readyNow && best) {
            badgeCls = 'warn';
            badgeTxt = 'Pronto';
            info = `#${best.canal} (${fmtNum(best.saldo)} pts)`;
          } else if (a.cooldownMinLeft > 0) {
            badgeCls = 'ok';
            badgeTxt = `Ativo ${a.cooldownMinLeft}m`;
            info = best ? `#${best.canal} (${fmtNum(best.saldo)} pts)` : info;
          } else if (ng) {
            info = `#${ng.canal}: ${fmtNum(ng.saldo)}/${fmtNum(ng.targetCost)} pts`;
          }
          return `
            <div class="row">
              <div class="row-main">
                <strong>${esc(String(a.accountId || '').toUpperCase())}</strong>
                <span class="badge ${badgeCls}">${esc(badgeTxt)}</span>
                <span class="sub">${esc(info)}</span>
              </div>
              <button class="btn" data-tw-red="${esc(a.accountId)}" ${tw.redeeming ? 'disabled' : ''}>Resgatar</button>
            </div>
          `;
        }).join('')
      : '<div class="sub">Aguardando primeira consulta GraphQL (tokens-contas.json)...</div>';

    twHost.querySelectorAll('[data-tw-red]').forEach((b) => {
      b.onclick = async () => {
        const id = b.dataset.twRed;
        setStatusMsg(`Resgatando Twitch ${id.toUpperCase()}...`);
        const r = await api.bonusAction({ action: 'redeem-twitch', accountId: id, force: true });
        setStatusMsg(r?.ok ? `Resgate ${id.toUpperCase()} concluído.` : (r?.error || 'Falha no resgate.'));
      };
    });
  }

  function renderLan() {
    if (!lan) return;
    const u = lan.mobileUrls || {};
    const parts = [];
    if (u.remoteUrl) parts.push(`Tailscale: ${u.remoteUrl}`);
    if (u.localUrl) parts.push(`LAN: ${u.localUrl}`);
    const urlsEl = $('#lan-urls');
    if (urlsEl) urlsEl.textContent = parts.join('  |  ') || `Porta ${lan.port}`;
    const subEl = $('#lan-sub');
    if (subEl) {
      subEl.textContent = lan.listening
        ? `Online na porta ${lan.port} · controle remoto PC & Celular ativo`
        : (lan.error || 'Servidor LAN parado');
    }
  }

  function renderMetrics(m) {
    if (!m) return;
    const temp = m.tempC != null ? ` · ${m.tempC}°C` : '';
    const avail = m.sysRamAvailMb || Math.max(0, (m.sysRamTotalMb || 0) - (m.sysRamUsedMb || 0));
    const el = $('#mini-metrics');
    if (el) {
      el.textContent = `App ${fmtNum(m.ramMb)} MB · Livre ${fmtNum(avail)} MB · CPU ${m.sysCpuPct ?? m.cpuPct ?? 0}%${temp}`;
    }
  }

  $('#btn-all-on').onclick = async () => {
    if (openingBatch) return;
    openingBatch = true;
    $('#btn-all-on').disabled = true;
    try {
      const offline = ['c1', 'c2', 'c3', 'c4'].filter((id) => !accounts.find((a) => a.id === id)?.connected);
      for (let i = 0; i < offline.length; i++) {
        const id = offline[i];
        setStatusMsg(`Abrindo ${id.toUpperCase()} (${i + 1}/${offline.length})...`);
        await api.connectAccount(id, { videoMode: 'headless', muted: true });
        if (i + 1 < offline.length) {
          await new Promise((r) => setTimeout(r, 2500));
        }
      }
      setStatusMsg('Todas as contas abertas em 1 FPS sem vídeo.');
    } finally {
      openingBatch = false;
      $('#btn-all-on').disabled = false;
    }
  };

  $('#btn-all-off').onclick = async () => {
    for (const id of ['c1', 'c2', 'c3', 'c4']) {
      if (accounts.find((a) => a.id === id)?.connected) {
        await api.disconnectAccount(id);
      }
    }
    setStatusMsg('Todas as contas locais foram fechadas.');
  };

  $('#btn-tw-auto').onclick = async () => {
    const r = await api.bonusAction({ action: 'toggle-auto-twitch' });
    if (r?.state) { bonus = r.state; renderBonus(); }
  };

  $('#btn-tw-force').onclick = async () => {
    const r = await api.bonusAction({ action: 'toggle-force-mini-twitch' });
    if (r?.state) { bonus = r.state; renderBonus(); }
  };

  $('#btn-tw-check').onclick = async () => {
    setStatusMsg('Consultando saldos Twitch (0 MB GQL)...');
    await api.bonusAction({ action: 'check-twitch' });
    setStatusMsg('Saldos Twitch atualizados.');
  };

  $('#btn-tw-redeem').onclick = async () => {
    setStatusMsg('Iniciando resgate Twitch C1–C4 (1 popout por vez)...');
    const r = await api.bonusAction({ action: 'redeem-twitch', force: true });
    setStatusMsg(r?.ok ? 'Rodada de resgate Twitch concluída!' : (r?.error || 'Falha no resgate Twitch.'));
  };

  $('#btn-copy-url').onclick = () => {
    const u = lan?.mobileUrls?.remoteUrl || lan?.mobileUrls?.localUrl || '';
    if (u) {
      api.copyText(u);
      setStatusMsg('URL do Painel Móvel copiada!');
    }
  };

  $('#btn-copy-tok').onclick = () => {
    if (lan?.token) {
      api.copyText(lan.token);
      setStatusMsg('Token LAN copiado!');
    }
  };

  $('#btn-cache').onclick = async () => {
    setStatusMsg('Limpando cache HTTP e compactando memória V8...');
    await api.clearCache();
    setStatusMsg('Cache limpo e RAM aliviada!');
  };

  $('#btn-hide-win').onclick = () => {
    api.hideMiniWindow();
  };

  api.onAccountsState((s) => { accounts = s?.accounts || accounts; renderAccounts(); });
  api.onBonusState((b) => { bonus = b; renderBonus(); });
  api.onLanState((l) => { lan = l; renderLan(); });
  api.onMetrics((m) => renderMetrics(m));

  api.getInit().then((d) => {
    accounts = d.accounts || [];
    bonus = d.bonus || null;
    lan = d.lan || null;
    renderAccounts();
    renderBonus();
    renderLan();
    renderMetrics(d.metrics);
  }).catch((e) => {
    setStatusMsg(`Erro ao carregar painel: ${e?.message || e}`);
  });
})();
