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
  const fmtCompact = (n) => {
    const v = Number(n) || 0;
    if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
    if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
    return String(Math.round(v));
  };
  const fmtHora = (ts) => ts ? new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '--:--';

  let accounts = [];
  let miniVisibleId = null;
  let bonus = null;
  let lan = null;
  let openingBatch = false;

  function setStatusMsg(msg) {
    const el = $('#mini-toast');
    if (el) el.textContent = `${fmtHora(Date.now())} · ${msg}`;
  }

  function syncGameStageBounds() {
    const wrap = $('#mini-game-wrap');
    const stage = $('#mini-game-stage');
    const lanCard = $('#lan-card');
    if (!wrap || !stage) return;
    const kickVisible = bonus?.kick?.visibleSlot != null;
    const accVisible = !!miniVisibleId && accounts.some((a) => a.id === miniVisibleId && a.connected);
    const active = kickVisible || accVisible;
    wrap.style.display = active ? 'flex' : 'none';
    if (lanCard) lanCard.style.display = active ? 'none' : 'flex';
    if (active) {
      const titleEl = $('#mini-game-title');
      if (titleEl) {
        if (kickVisible) {
          const sl = bonus?.kick?.slots?.[bonus.kick.visibleSlot];
          titleEl.textContent = `Live Kick C1 (Login 1x) · #${sl?.channelSlug || 'kick.com'}`;
        } else {
          const acc = accounts.find((a) => a.id === miniVisibleId);
          const nick = acc?.farm?.nick ? ` (@${acc.farm.nick})` : '';
          titleEl.textContent = `Tela Ao Vivo · ${(acc?.label || miniVisibleId.toUpperCase())}${nick}`;
        }
      }
      requestAnimationFrame(() => {
        const r = stage.getBoundingClientRect();
        if (r.width > 40 && r.height > 40) {
          api.setBounds({ x: r.left, y: r.top, width: r.width, height: r.height });
        }
      });
    }
  }

  function badgeFromFarm(a) {
    const f = a.farm || {};
    if (!a.connected) return { cls: '', txt: 'Offline', detail: f.statusDetail || 'Fechada', danger: false };
    if (a.loadError || f.farmState === 'error') return { cls: 'err', txt: 'Erro Rede', detail: a.loadError || f.statusDetail, danger: true };
    if (a.loading || f.farmState === 'loading') return { cls: 'warn', txt: 'Carregando...', detail: 'Abrindo PokeIdle...', danger: false };
    if (f.farmState === 'no_login') return { cls: 'err', txt: 'SEM LOGIN!', detail: 'Clique em "Ver Tela" p/ logar', danger: true };
    if (f.farmState === 'farming') {
      const xpTxt = f.xpPerHour > 0 ? ` · ${fmtCompact(f.xpPerHour)} XP/h` : '';
      return { cls: 'ok', txt: 'Farm Confirmado', detail: `${f.statusDetail || 'Abates subindo'}${xpTxt}`, danger: false };
    }
    if (f.farmState === 'stalled') {
      return { cls: 'err', txt: 'SEM PROGRESSO!', detail: f.statusDetail || '0 abates (abra Ver Tela ou ↻)', danger: true };
    }
    return { cls: 'warn', txt: 'Aguardando 1º abate', detail: f.statusDetail || 'Confirmando farm...', danger: false };
  }

  function renderAccounts() {
    const host = $('#acc-list');
    if (!host) return;
    const onlineCount = accounts.filter((a) => a.connected).length;
    const confirmedCount = accounts.filter((a) => a.connected && a.farm?.farmConfirmed).length;
    const sumEl = $('#acc-summary');
    if (sumEl) {
      sumEl.textContent = `${confirmedCount}/${onlineCount} com farm confirmado · ${miniVisibleId ? '1 tela visível' : '0 vídeo (1 FPS)'}`;
    }

    const problemAccs = accounts.filter((a) => a.connected && (a.farm?.farmState === 'no_login' || a.farm?.farmState === 'stalled' || a.loadError));
    const alertEl = $('#farm-alert');
    if (alertEl) {
      if (problemAccs.length > 0) {
        const names = problemAccs.map((a) => `${a.label} (${a.farm?.farmState === 'no_login' ? 'SEM LOGIN' : 'SEM ABATES'})`).join(', ');
        alertEl.style.display = 'block';
        alertEl.textContent = `Atenção: ${names} — clique em "Ver Tela" na conta abaixo para conferir/logar!`;
      } else {
        alertEl.style.display = 'none';
      }
    }

    host.innerHTML = accounts.map((a) => {
      const b = badgeFromFarm(a);
      const isViewing = miniVisibleId === a.id && a.connected;
      return `
        <div class="row acc-row ${isViewing ? 'viewing' : ''} ${b.danger ? 'danger' : ''}">
          <div class="row-col">
            <div class="row-main">
              <strong>${esc(a.label)}</strong>
              <span class="badge ${b.cls}">${esc(b.txt)}</span>
            </div>
            <div class="sub">${esc(b.detail)}</div>
          </div>
          <div class="actions">
            <button class="btn ${isViewing ? 'warn' : ''}" data-view="${esc(a.id)}" title="Ver a tela real do jogo p/ logar ou conferir mapa">${isViewing ? 'Ocultar' : 'Ver Tela'}</button>
            ${a.connected
              ? `<button class="btn" data-rel="${esc(a.id)}" title="Recarregar ${esc(a.label)}">↻</button><button class="btn" data-off="${esc(a.id)}">Fechar</button>`
              : `<button class="btn primary" data-on="${esc(a.id)}">Abrir</button>`}
          </div>
        </div>
      `;
    }).join('');

    host.querySelectorAll('[data-view]').forEach((b) => {
      b.onclick = async () => {
        const id = b.dataset.view;
        const r = await api.toggleMiniView(id);
        miniVisibleId = r?.miniVisibleAccountId || null;
        renderAccounts();
        syncGameStageBounds();
      };
    });
    host.querySelectorAll('[data-on]').forEach((b) => {
      b.onclick = async () => {
        setStatusMsg(`Abrindo ${b.dataset.on.toUpperCase()}...`);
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

    syncGameStageBounds();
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
    const kkMode = Number(bonus.miniKickMaxLives) || 0;
    const btnM0 = $('#btn-kk-m0');
    const btnM1 = $('#btn-kk-m1');
    const btnKkView = $('#btn-kk-view');
    const btnKkRed = $('#btn-kk-red');
    if (btnM0) btnM0.classList.toggle('on', kkMode === 0);
    if (btnM1) btnM1.classList.toggle('on', kkMode >= 1);
    if (btnKkView) {
      btnKkView.style.display = kkMode >= 1 ? 'inline-block' : 'none';
      btnKkView.textContent = bonus.kick?.visibleSlot != null ? 'Ocultar' : 'Ver Live';
    }
    if (btnKkRed) btnKkRed.style.display = kkMode >= 1 ? 'inline-block' : 'none';

    if (kickInfo) {
      if (kkMode >= 1) {
        if (coord.pcHandlingKick) {
          kickInfo.textContent = 'PC Principal ligado c/ Kick (Mini-PC em espera 0 CPU)';
        } else {
          const sl = bonus.kick?.slots?.[0];
          kickInfo.textContent = sl?.active
            ? `#${sl.channelSlug || 'kick'} · ${sl.points != null ? `${fmtNum(sl.points)}/${fmtNum(sl.minCost || 200)} pts` : 'conectando...'}`
            : (bonus.kick?.error || 'Iniciando 1 Live Eco (160p)...');
        }
      } else if (coord.pcOnline && Array.isArray(coord.pcKickSlots) && coord.pcKickSlots.length > 0) {
        const resumo = coord.pcKickSlots
          .map((s) => `#${s.slug} ${s.points != null ? `${fmtNum(s.points)}/${fmtNum(s.minCost || 200)}` : 'conectando'}`)
          .join(' · ');
        kickInfo.textContent = `No PC: ${coord.pcKickActiveCount}/2 (${resumo})`;
      } else {
        kickInfo.textContent = 'OFF padrão (clique "1 Live Eco" p/ viagem)';
      }
    }
    syncGameStageBounds();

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
      const targets = ['c1', 'c2', 'c3', 'c4'].filter((id) => {
        const a = accounts.find((x) => x.id === id);
        return !a?.connected || a.farm?.farmState === 'stalled' || a.loadError;
      });
      for (let i = 0; i < targets.length; i++) {
        const id = targets[i];
        const a = accounts.find((x) => x.id === id);
        setStatusMsg(`${a?.connected ? 'Recarregando' : 'Abrindo'} ${id.toUpperCase()} (${i + 1}/${targets.length})...`);
        await api.connectAccount(id, { videoMode: 'headless', muted: true, reload: !!a?.connected });
        if (i + 1 < targets.length) {
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
      setStatusMsg(targets.length ? 'Contas abertas/destravadas! Aguardando 1º abate p/ confirmar.' : 'Todas as 4 contas já estão com farm ativo!');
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
    miniVisibleId = null;
    syncGameStageBounds();
    setStatusMsg('Todas as contas locais foram fechadas.');
  };

  $('#btn-close-view').onclick = async () => {
    if (bonus?.kick?.visibleSlot != null) {
      const r = await api.bonusAction({ action: 'toggle-kick-view', slotIndex: bonus.kick.visibleSlot });
      if (r?.state) bonus = r.state;
    }
    if (miniVisibleId) {
      await api.toggleMiniView(null);
      miniVisibleId = null;
    }
    renderAccounts();
    renderBonus();
    syncGameStageBounds();
    setStatusMsg('Vídeo ocultado · modo Ultra-Eco 1 FPS restaurado.');
  };

  $('#btn-kk-m0').onclick = async () => {
    const r = await api.bonusAction({ action: 'set-mini-kick-mode', maxLives: 0 });
    if (r?.state) { bonus = r.state; renderBonus(); }
    setStatusMsg('Kick C1 desligada no Mini-PC.');
  };

  $('#btn-kk-m1').onclick = async () => {
    setStatusMsg('Ativando Kick C1 Modo Viagem (1 Live Eco 160p)...');
    const r = await api.bonusAction({ action: 'set-mini-kick-mode', maxLives: 1 });
    if (r?.state) { bonus = r.state; renderBonus(); }
  };

  $('#btn-kk-view').onclick = async () => {
    if (!bonus?.kick?.slots?.[0]?.active) {
      await api.bonusAction({ action: 'start-kick-c1', showInsideDeck: true });
    } else {
      await api.bonusAction({ action: 'toggle-kick-view', slotIndex: 0 });
    }
  };

  $('#btn-kk-red').onclick = async () => {
    setStatusMsg('Consultando/resgatando Kick C1...');
    const r = await api.bonusAction({ action: 'redeem-kick-c1' });
    setStatusMsg(r?.ok ? 'Verificação Kick C1 concluída!' : (r?.error || 'Ainda sem 200 pts na Kick.'));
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

  window.addEventListener('resize', () => {
    if (miniVisibleId) syncGameStageBounds();
  });

  api.onRequestBounds(() => syncGameStageBounds());
  api.onAccountsState((s) => {
    accounts = s?.accounts || accounts;
    if (typeof s?.miniVisibleAccountId !== 'undefined') miniVisibleId = s.miniVisibleAccountId;
    renderAccounts();
  });
  api.onBonusState((b) => { bonus = b; renderBonus(); });
  api.onLanState((l) => { lan = l; renderLan(); });
  api.onMetrics((m) => renderMetrics(m));

  api.getInit().then((d) => {
    accounts = d.accounts || [];
    miniVisibleId = d.miniVisibleAccountId || null;
    bonus = d.bonus || null;
    lan = d.lan || null;
    renderAccounts();
    renderBonus();
    renderLan();
    renderMetrics(d.metrics);
    if (Array.isArray(d.migratedSessions) && d.migratedSessions.length > 0) {
      setStatusMsg(`Sessões migradas automaticamente: ${d.migratedSessions.map((m) => m.slotId.toUpperCase()).join(', ')}!`);
    }
  }).catch((e) => {
    setStatusMsg(`Erro ao carregar painel: ${e?.message || e}`);
  });
})();
