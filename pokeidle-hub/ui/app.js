'use strict';

(() => {
  const api = window.pokeDeck;
  if (!api) return;

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtNum = (n) => Number.isFinite(Number(n)) ? Math.round(Number(n)).toLocaleString('pt-BR') : '--';
  const fmtCompact = (n) => {
    const v = Number(n);
    if (!Number.isFinite(v)) return '--';
    if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
    if (Math.abs(v) >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
    return String(Math.round(v));
  };
  const fmtDur = (hours) => {
    const h = Number(hours);
    if (!Number.isFinite(h) || h < 0) return '--';
    if (h === 0) return 'Alcançado';
    if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
    if (h < 24) {
      const hh = Math.floor(h);
      const mm = Math.round((h - hh) * 60);
      return mm > 0 ? `${hh}h ${mm}m` : `${hh}h`;
    }
    const d = Math.floor(h / 24);
    const remH = Math.round(h - d * 24);
    return remH > 0 ? `${d}d ${remH}h` : `${d}d`;
  };
  const fmtHora = (ts) => (ts ? new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '--');

  const SVG_SPEAKER_ON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6v4h2.8l3.7 3V3L5.3 6H2.5z"/><path d="M11.5 5.5a3.5 3.5 0 0 1 0 5"/><path d="M13.3 3.8a6 6 0 0 1 0 8.4"/></svg>';
  const SVG_SPEAKER_OFF = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6v4h2.8l3.7 3V3L5.3 6H2.5z"/><path d="M11.5 6l3 4M14.5 6l-3 4"/></svg>';

  const PVP_POKE_COLORS = ['#60a5fa', '#34d399', '#fbbf24', '#f472b6', '#a78bfa'];
  const ROW_SHORT_ROLE = { 0: 'Frente', 1: 'M-Frt', 2: 'Meio', 3: 'Fundo', 4: 'Recuo' };

  function baseSpriteId(speciesId) {
    const id = Number(speciesId) || 0;
    if (id >= 9000 && id < 10000) return id - 9000;
    if (id >= 5000 && id < 6000) return id - 5000;
    if (id >= 4000 && id < 5000) return id - 4000;
    if (id >= 3000 && id < 4000) return id - 3000;
    return id;
  }

  function spriteUrl(speciesId) {
    const b = baseSpriteId(speciesId);
    return b > 0 && b <= 1025
      ? `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${b}.png`
      : '';
  }

  function bindSpriteFallbacks(root) {
    if (!root) return;
    root.querySelectorAll('img[data-pk-img]').forEach((img) => {
      if (img.dataset.boundErr) return;
      img.dataset.boundErr = '1';
      img.addEventListener('error', () => {
        img.style.display = 'none';
        const fb = img.parentElement?.querySelector('[data-pk-fb]');
        if (fb) fb.style.display = '';
      });
    });
  }

  let state = {
    activeAccountId: 'c1',
    viewLayout: '1',
    multiAutoZoom: true,
    accounts: [],
    bonus: null,
    pvpTracker: null,
    pvpStudy: null,
    lan: null,
    species: [],
    drawerOpen: false,
    drawerWide: false,
    activeTab: 'bonus',
  };

  try {
    state.drawerWide = localStorage.getItem('pokedeck_wide_drawer') === '1';
  } catch {}

  let selectedPvpMemberId = null;
  let draggedPvpMemberId = null;
  let showPvpHeat = true;
  let showPvpAoe = true;
  let editingRodizioSlot = null;
  let targetReplaceSlot = null;
  let pvpTop200AutoRequested = false;

  let speciesByName = new Map();
  let speciesById = new Map();
  let currentParsedLevel = 3000;
  let lastSim = null;
  let pinA = null;
  let pinB = null;
  let toastTimer = null;

  function toast(msg) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = String(msg || '');
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2700);
  }

  function syncStageBounds() {
    const stage = $('#stage');
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    api.setBounds({ x: r.left, y: r.top, width: r.width, height: r.height });
  }

  function getActiveAccount() {
    return state.accounts.find((a) => a.id === state.activeAccountId) || state.accounts[0] || null;
  }

  function switchDrawerTab(tabName, ensureOpen = false) {
    state.activeTab = tabName;
    document.querySelectorAll('.dtab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
    document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('active', p.id === `pane-${tabName}`));
    if (ensureOpen && !state.drawerOpen) {
      setDrawerOpen(true);
    }
    if (tabName === 'pvp' && !pvpTop200AutoRequested && state.pvpStudy && !state.pvpStudy.top200?.loaded) {
      pvpTop200AutoRequested = true;
      api.pvpStudyAction({ action: 'refresh-top200', force: false }).then((r) => {
        if (r?.state) { state.pvpStudy = r.state; safeRender('pvpStudy', renderPvpStudy); }
      }).catch(() => {});
    }
  }

  function setDrawerOpen(open) {
    state.drawerOpen = !!open;
    const dr = $('#drawer');
    if (dr) {
      dr.classList.toggle('collapsed', !state.drawerOpen);
      dr.classList.toggle('wide', state.drawerWide);
    }
    $('#btn-toggle-drawer')?.classList.toggle('open', state.drawerOpen);
    const wideBtn = $('#btn-wide-drawer');
    if (wideBtn) {
      wideBtn.style.display = state.drawerOpen ? 'inline-flex' : 'none';
      wideBtn.classList.toggle('active', state.drawerWide);
    }
    api.setSidebarOpen(state.drawerOpen);
    requestAnimationFrame(syncStageBounds);
    setTimeout(syncStageBounds, 180);
  }

  function toggleDrawerWide() {
    state.drawerWide = !state.drawerWide;
    try { localStorage.setItem('pokedeck_wide_drawer', state.drawerWide ? '1' : '0'); } catch {}
    $('#drawer')?.classList.toggle('wide', state.drawerWide);
    $('#btn-wide-drawer')?.classList.toggle('active', state.drawerWide);
    requestAnimationFrame(syncStageBounds);
    setTimeout(syncStageBounds, 180);
  }

  // ── Render Topbar & Stage ─────────────────────────────────────────────────
  function renderTopbarAndStage() {
    const host = $('#acc-pills');
    if (host) {
      host.innerHTML = state.accounts.map((a, idx) => {
        const cls = ['acc-pill'];
        if (a.id === state.activeAccountId) cls.push('active');
        if (a.connected) cls.push('online');
        else if (a.onMini) cls.push('mini');
        if (a.loading) cls.push('loading');
        const tip = a.connected
          ? `${a.label} conectada neste PC (Alt+${idx + 1})`
          : (a.onMini ? `${a.label} rodando no Mini-PC` : `Clique para conectar ${a.label} (Alt+${idx + 1})`);
        return `
          <button class="${cls.join(' ')}" data-acc="${a.id}" title="${esc(tip)}">
            <span class="dot"></span>
            <span>${esc(a.label)}</span>
            ${!a.connected && a.onMini ? '<span class="mini-tag">Mini</span>' : ''}
            <span class="close-x" data-close="${a.id}" title="Desconectar ${esc(a.label)}">✕</span>
          </button>
        `;
      }).join('');

      host.querySelectorAll('.acc-pill').forEach((btn) => {
        btn.onclick = (ev) => {
          const closeId = ev.target?.dataset?.close;
          if (closeId) {
            ev.stopPropagation();
            api.disconnectAccount(closeId);
            return;
          }
          api.switchAccount(btn.dataset.acc);
        };
      });
    }

    // Pílulas rápidas de status na topbar (PvP Rank & Bônus)
    const tr = state.pvpTracker;
    const pvpChipTxt = $('#tb-chip-pvp-txt');
    if (pvpChipTxt) {
      pvpChipTxt.textContent = tr?.posicao ? `#${fmtNum(tr.posicao)} · ${fmtNum(tr.pontos)} PR` : 'Estudo PvP';
    }

    const b = state.bonus;
    const bonusChip = $('#tb-chip-bonus');
    const bonusChipTxt = $('#tb-chip-bonus-txt');
    if (bonusChip && bonusChipTxt) {
      const twAccs = Object.values(b?.twitch?.accounts || {});
      const readyCount = twAccs.filter((x) => x?.readyNow).length;
      const kkCount = b?.kick?.activeCount || 0;
      if (b?.twitch?.redeeming) {
        bonusChipTxt.textContent = 'Resgatando...';
        bonusChip.className = 'tb-status-chip ready';
      } else if (readyCount > 0) {
        bonusChipTxt.textContent = `${readyCount} Bônus Pronto!`;
        bonusChip.className = 'tb-status-chip ready';
      } else {
        const twLbl = b?.autoRedeemTwitch ? 'TW' : 'TW off';
        const kkLbl = kkCount > 0 ? `Kick ${kkCount}/2` : 'Kick 0/2';
        bonusChipTxt.textContent = `${twLbl} · ${kkLbl}`;
        bonusChip.className = `tb-status-chip ${(b?.autoRedeemTwitch || kkCount > 0) ? 'ok' : ''}`;
      }
    }

    const active = getActiveAccount();
    const isMulti = state.viewLayout && state.viewLayout !== '1';
    const anyConnectedVisible = state.accounts.some((a) => a.connected && a.videoMode === 'normal');
    const isHidden = isMulti ? !anyConnectedVisible : (!active || !active.connected || active.videoMode === 'headless');
    const kickShown = state.bonus?.kick?.visibleSlot != null;

    document.querySelectorAll('.lay-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.layout === state.viewLayout);
    });
    const btnZoom = $('#btn-auto-zoom');
    if (btnZoom) {
      btnZoom.style.display = isMulti ? 'inline-flex' : 'none';
      btnZoom.textContent = state.multiAutoZoom ? 'Zoom Auto' : 'Zoom 100%';
      btnZoom.classList.toggle('active', !!state.multiAutoZoom);
    }

    const multiBg = $('#multi-backdrop');
    if (multiBg) {
      multiBg.style.display = !kickShown && isMulti && !isHidden ? 'grid' : 'none';
      if (!kickShown && isMulti && !isHidden) {
        const lay = state.viewLayout;
        multiBg.style.gridTemplateColumns = lay === '2' || lay === '2x2' ? '1fr 1fr' : (lay === '1+2' ? '62% 1fr' : '64% 1fr');
        multiBg.style.gridTemplateRows = lay === '2' ? '1fr' : (lay === '1+3' ? '1fr 1fr 1fr' : '1fr 1fr');
        const ordered = [
          state.activeAccountId,
          ...state.accounts.filter((a) => a.id !== state.activeAccountId && a.connected).map((a) => a.id),
          ...state.accounts.filter((a) => a.id !== state.activeAccountId && !a.connected).map((a) => a.id),
        ];
        const needed = lay === '2' ? 2 : (lay === '1+2' ? 3 : 4);
        multiBg.innerHTML = ordered.slice(0, needed).map((id, idx) => {
          const a = state.accounts.find((x) => x.id === id);
          const spanStyle = (lay === '1+2' && idx === 0) ? 'grid-row:1/3;' : ((lay === '1+3' && idx === 0) ? 'grid-row:1/4;' : '');
          if (a?.connected && a.videoMode === 'normal') {
            return `<div class="multi-slot-ph" style="${spanStyle}"></div>`;
          }
          const msg = a?.onMini ? `${a.label} rodando no Mini-PC` : `${a?.label || id.toUpperCase()} desconectada`;
          return `
            <div class="multi-slot-ph" style="${spanStyle}">
              <strong>${esc(msg)}</strong>
              <button class="btn sm primary" data-mconn="${esc(id)}">${a?.onMini ? 'Trazer p/ PC' : `Conectar ${esc(a?.label || id.toUpperCase())}`}</button>
            </div>
          `;
        }).join('');
        multiBg.querySelectorAll('[data-mconn]').forEach((btn) => {
          btn.onclick = () => {
            const a = state.accounts.find((x) => x.id === btn.dataset.mconn);
            if (a?.onMini) api.pullAccountFromMini(a.id);
            else api.connectAccount(btn.dataset.mconn, { makeActive: false, videoMode: 'normal' });
          };
        });
      }
    }

    const btnMode = $('#btn-video-mode');
    if (btnMode) {
      btnMode.textContent = isHidden ? 'Mostrar Vídeo' : 'Modo Oculto';
      btnMode.classList.toggle('active', isHidden);
    }

    const btnMute = $('#btn-mute');
    if (btnMute && active) {
      btnMute.innerHTML = active.muted ? SVG_SPEAKER_OFF : SVG_SPEAKER_ON;
      btnMute.classList.toggle('active', !active.muted);
    } else if (btnMute) {
      btnMute.innerHTML = SVG_SPEAKER_OFF;
    }

    const kickBanner = $('#kick-banner');
    if (kickBanner) {
      kickBanner.style.display = kickShown ? 'flex' : 'none';
      if (kickShown) {
        const sl = state.bonus?.kick?.slots?.[state.bonus.kick.visibleSlot];
        $('#kick-banner-txt').textContent = `Live Kick (C1) · #${sl?.channelSlug || 'kick.com'}`;
      }
    }

    const stageEmpty = $('#stage-empty');
    if (stageEmpty) {
      stageEmpty.style.display = !kickShown && isHidden ? 'flex' : 'none';
      if (!kickShown && isHidden) {
        $('#empty-title').textContent = active?.connected
          ? `${active.label} em Modo Econômico`
          : (active?.onMini ? `${active.label} rodando no Mini-PC` : `${active?.label || 'Conta'} Desconectada`);
        $('#empty-sub').textContent = active?.connected
          ? 'A aba do PokeIdle segue 100% ativa em segundo plano poupando sua placa de vídeo.'
          : (active?.onMini
            ? 'Farm ativo no Mini-PC (0 consumo do jogo aqui). Lives Kick C1 e resgate Twitch seguem ativos neste PC.'
            : 'Selecione uma conta abaixo ou clique em Conectar.');
        $('#btn-empty-restore').textContent = active?.connected
          ? `Mostrar Vídeo (${active.label})`
          : (active?.onMini ? `Trazer ${active.label} p/ este PC` : `Conectar ${active?.label || 'C1'}`);

        $('#empty-accounts').innerHTML = state.accounts.map((a) => `
          <button class="empty-acc-btn ${a.id === state.activeAccountId ? 'active' : ''}" data-eacc="${a.id}">
            <strong>${esc(a.label)}</strong>
            <span>${a.connected ? (a.videoMode === 'headless' ? 'Econômico' : 'Visível') : (a.onMini ? 'Mini-PC' : 'Offline')}</span>
          </button>
        `).join('');
        $('#empty-accounts').querySelectorAll('[data-eacc]').forEach((btn) => {
          btn.onclick = () => api.switchAccount(btn.dataset.eacc);
        });

        const wrTxt = tr?.winrate != null ? ` · ${(Number(tr.winrate) * 100).toFixed(1)}% WR` : '';
        $('#empty-pvp').textContent = tr?.posicao ? `#${fmtNum(tr.posicao)} · ${fmtNum(tr.pontos)} PR` : 'Sincronizando...';
        $('#empty-pvp-sub').textContent = `${state.pvpStudy?.previewName || 'Estúdio v1.588'}${wrTxt}`;

        const twAuto = state.bonus?.autoRedeemTwitch ? 'Twitch Auto ON' : 'Twitch Manual';
        const kkAuto = state.bonus?.kick?.activeCount ? `Kick ${state.bonus.kick.activeCount}/2 ativas` : 'Kick parada';
        $('#empty-bonus').textContent = `${twAuto} · ${kkAuto}`;
        const lastLed = state.bonus?.ledger?.[0];
        $('#empty-bonus-sub').textContent = lastLed
          ? `Último: ${String(lastLed.accountId || '').toUpperCase()} #${lastLed.channel} (${fmtHora(lastLed.ts)})`
          : 'Clique para gerenciar bônus';
      }
    }
  }

  // ── Render Aba Bônus (com barras visuais de progresso) ────────────────────
  function renderBonus() {
    const b = state.bonus;
    if (!b) return;

    const btnTwAuto = $('#btn-tw-auto');
    if (btnTwAuto) {
      btnTwAuto.textContent = b.autoRedeemTwitch ? 'AUTO ON' : 'AUTO OFF';
      btnTwAuto.classList.toggle('on', !!b.autoRedeemTwitch);
    }

    const tw = b.twitch || {};
    $('#tw-sub').textContent = tw.redeeming
      ? (tw.progressText || 'Resgatando bônus na Twitch...')
      : (tw.checking ? 'Consultando saldos via GraphQL...' : (tw.lastCheckAt ? `Atualizado às ${fmtHora(tw.lastCheckAt)} · GQL 0 MB` : 'Consulta GQL 0 MB a cada 5 min'));

    const btnTwRedeemAll = $('#btn-tw-redeem');
    if (btnTwRedeemAll) {
      btnTwRedeemAll.disabled = !!tw.redeeming;
      btnTwRedeemAll.textContent = tw.redeeming ? 'Resgatando...' : 'Resgatar Agora';
    }
    const btnTwCheck = $('#btn-tw-check');
    if (btnTwCheck) btnTwCheck.disabled = !!tw.checking || !!tw.redeeming;

    const twErr = $('#tw-error');
    if (twErr) {
      twErr.style.display = tw.error ? 'block' : 'none';
      twErr.textContent = tw.error || '';
    }

    const twAccs = ['c1', 'c2', 'c3', 'c4'].map((id) => tw.accounts?.[id]).filter(Boolean);
    const twHost = $('#tw-accounts');
    if (twHost) {
      if (!twAccs.length) {
        twHost.innerHTML = '<div class="muted" style="font-size:11.5px;">Consultando saldos das 4 contas (tokens-contas.json)...</div>';
      } else {
        twHost.innerHTML = twAccs.map((a) => {
          const best = a.eligibleChannels?.[0];
          const ng = a.nextGoal;
          const isReadyNow = !!a.readyNow;
          const cdMin = Number(a.cooldownMinLeft) || 0;
          let sub = '';
          let badgeCls = 'ok';
          let badgeTxt = 'OK';
          let pct = 0;
          let fillCls = 'twitch';

          if (a.error) {
            sub = a.error;
            badgeCls = 'err';
            badgeTxt = 'Erro';
          } else if (isReadyNow && best) {
            sub = `Pronto p/ resgatar: #${best.canal} (${fmtNum(best.saldo)} pts${best.aoVivo ? ' · AO VIVO' : ''})`;
            badgeCls = 'warn';
            badgeTxt = 'Pronto';
            pct = 100;
            fillCls = 'gold';
          } else if (best && cdMin > 0) {
            sub = `#${best.canal}: ${fmtNum(best.saldo)} pts · próx. auto em ${cdMin}m`;
            badgeCls = 'ok';
            badgeTxt = `Ativo (${cdMin}m)`;
            pct = Math.max(10, Math.min(100, Math.round(((50 - cdMin) / 50) * 100)));
          } else if (best) {
            sub = `#${best.canal}: ${fmtNum(best.saldo)} pts disponíveis`;
            badgeCls = 'ok';
            badgeTxt = 'Saldo';
            pct = 100;
          } else if (ng) {
            sub = `Acumulando #${ng.canal}: ${fmtNum(ng.saldo)} / ${fmtNum(ng.targetCost)} pts (faltam ${fmtNum(ng.missing)})`;
            badgeCls = 'ok';
            badgeTxt = `${Math.min(99, Math.round((ng.saldo / Math.max(1, ng.targetCost)) * 100))}%`;
            pct = Math.max(4, Math.min(99, Math.round((ng.saldo / Math.max(1, ng.targetCost)) * 100)));
          } else {
            sub = `${fmtNum(a.totalPoints)} pts somados nos parceiros`;
          }
          const canForceRedeem = !!best && !a.error;
          return `
            <div class="list-row">
              <div class="list-row-main">
                <div class="list-row-title">
                  <span>${esc(a.accountId.toUpperCase())}</span>
                  <span class="muted">${a.login ? `@${esc(a.login)}` : ''}</span>
                  <span class="badge ${badgeCls}">${esc(badgeTxt)}</span>
                </div>
                <div class="list-row-sub" title="${esc(sub)}">${esc(sub)}</div>
                ${pct > 0 ? `<div class="prog-track"><div class="prog-fill ${fillCls}" style="width:${pct}%"></div></div>` : ''}
              </div>
              <button class="btn sm ${isReadyNow ? 'primary' : 'ghost'}" data-tw-red="${a.accountId}" ${tw.redeeming || !canForceRedeem ? 'disabled' : ''}>Resgatar</button>
            </div>
          `;
        }).join('');
        twHost.querySelectorAll('[data-tw-red]').forEach((btn) => {
          btn.onclick = async () => {
            const acc = btn.dataset.twRed;
            toast(`Resgatando ${acc.toUpperCase()}...`);
            const r = await api.bonusAction({ action: 'redeem-twitch', accountId: acc, force: true });
            const done = (r?.summary || []).filter((x) => x.status === 'concluido' && x.bonus);
            if (done.length) {
              toast(`${acc.toUpperCase()}: ${done.map((x) => x.bonus).join(' + ')} resgatado!`);
            } else {
              const firstErr = (r?.summary || []).find((x) => x.error)?.error || r?.error;
              toast(firstErr || `${acc.toUpperCase()}: aguarde cooldown de 60s ou verifique saldo.`);
            }
          };
        });
      }
    }

    const prefs = b.bonusPrefs || { twitchBonuses: [], secretLureOnlyC1: true, kickBonuses: [] };
    const twSet = new Set(prefs.twitchBonuses || []);
    $('#tw-prefs-count').textContent = `${twSet.size} marcados`;
    $('#chk-lure-c1').checked = prefs.secretLureOnlyC1 !== false;
    const twPrefsHost = $('#tw-prefs-list');
    if (twPrefsHost && Array.isArray(b.twitchCatalog)) {
      twPrefsHost.innerHTML = b.twitchCatalog.map((item) => `
        <label class="chk-row">
          <input type="checkbox" data-twp="${esc(item.id)}" ${twSet.has(item.id) ? 'checked' : ''}>
          <span>${esc(item.nome)} <span class="muted">(${fmtNum(item.custo)})</span></span>
        </label>
      `).join('');
      twPrefsHost.querySelectorAll('[data-twp]').forEach((cb) => {
        cb.onchange = () => {
          const sel = [...twPrefsHost.querySelectorAll('[data-twp]:checked')].map((x) => x.dataset.twp);
          api.bonusAction({ action: 'update-bonus-prefs', bonusPrefs: { twitchBonuses: sel } });
        };
      });
    }

    // Kick C1
    const kk = b.kick || {};
    const btnKkAuto = $('#btn-kk-auto');
    if (btnKkAuto) {
      btnKkAuto.textContent = b.autoRedeemKickC1 ? 'AUTO ON' : 'AUTO OFF';
      btnKkAuto.classList.toggle('on', !!b.autoRedeemKickC1);
    }
    $('#kk-sub').textContent = `${kk.activeCount || 0}/${kk.maxLives || 2} lives ativas · resgate automático 200+ pts`;

    const kkErr = $('#kk-error');
    if (kkErr) {
      kkErr.style.display = kk.error ? 'block' : 'none';
      kkErr.textContent = kk.error || '';
    }

    const kkHost = $('#kk-slots');
    if (kkHost) {
      kkHost.innerHTML = (kk.slots || []).map((s) => {
        const title = s.active ? `#${s.channelSlug || 'kick.com'}` : 'Inativa';
        const targetCost = s.minCost || 200;
        const pts = s.points != null ? `${fmtNum(s.points)} / ${fmtNum(targetCost)} pts` : '-- pts';
        const pct = s.active && s.points != null ? Math.max(4, Math.min(100, Math.round((s.points / Math.max(1, targetCost)) * 100))) : 0;
        const liveTxt = !s.active
          ? 'Desligado'
          : (s.isLive === true
              ? `AO VIVO${s.viewers ? ` · ${fmtCompact(s.viewers)} viewers` : ''}${s.videoPlaying === false ? ' · player pausado' : ''}`
              : (s.isLive === false ? 'Offline (rotacionando...)' : (s.error ? 'Atenção' : 'Conectando à Kick...')));
        const badgeCls = s.error ? 'err' : (s.isLive === false ? 'warn' : (s.points != null && s.points >= targetCost ? 'warn' : 'ok'));
        return `
          <div class="list-row">
            <div class="list-row-main">
              <div class="list-row-title">
                <span>Live ${s.index + 1} · ${esc(title)}</span>
                ${s.active ? `<span class="badge ${badgeCls}">${esc(pts)}</span>` : ''}
              </div>
              <div class="list-row-sub" title="${esc(s.error || liveTxt)}">${esc(liveTxt)}${s.error ? ` · ${esc(s.error)}` : ''}</div>
              ${pct > 0 ? `<div class="prog-track"><div class="prog-fill kick" style="width:${pct}%"></div></div>` : ''}
            </div>
            ${s.active ? `
              <div class="btn-row">
                <button class="btn sm ${s.visible ? 'primary' : 'ghost'}" data-kk-view="${s.index}">${s.visible ? 'Ocultar' : 'Ver'}</button>
                <button class="btn sm ghost" data-kk-rot="${s.index}" title="Trocar streamer">↻</button>
                <button class="btn sm ghost danger-txt" data-kk-x="${s.index}" title="Fechar slot">✕</button>
              </div>
            ` : ''}
          </div>
        `;
      }).join('');
      kkHost.querySelectorAll('[data-kk-view]').forEach((btn) => { btn.onclick = () => api.bonusAction({ action: 'toggle-kick-view', slotIndex: Number(btn.dataset.kkView) }); });
      kkHost.querySelectorAll('[data-kk-rot]').forEach((btn) => {
        btn.onclick = async () => {
          toast('Trocando parceiro Kick...');
          await api.bonusAction({ action: 'rotate-kick-slot', slotIndex: Number(btn.dataset.kkRot) });
        };
      });
      kkHost.querySelectorAll('[data-kk-x]').forEach((btn) => { btn.onclick = () => api.bonusAction({ action: 'close-kick-c1', slotIndex: Number(btn.dataset.kkX) }); });
    }

    const kkSet = new Set(prefs.kickBonuses || []);
    const kkPrefsHost = $('#kk-prefs-list');
    if (kkPrefsHost && Array.isArray(b.kickCatalog)) {
      kkPrefsHost.innerHTML = b.kickCatalog.map((item) => `
        <label class="chk-row">
          <input type="checkbox" data-kkp="${esc(item.id)}" ${kkSet.has(item.id) ? 'checked' : ''}>
          <span>${esc(item.nome)}</span>
        </label>
      `).join('');
      kkPrefsHost.querySelectorAll('[data-kkp]').forEach((cb) => {
        cb.onchange = () => {
          const sel = [...kkPrefsHost.querySelectorAll('[data-kkp]:checked')].map((x) => x.dataset.kkp);
          api.bonusAction({ action: 'update-bonus-prefs', bonusPrefs: { kickBonuses: sel } });
        };
      });
    }

    const chs = b.kickManualChannels || ['', ''];
    if (document.activeElement !== $('#inp-kk-ch1')) $('#inp-kk-ch1').value = chs[0] || '';
    if (document.activeElement !== $('#inp-kk-ch2')) $('#inp-kk-ch2').value = chs[1] || '';

    const led = Array.isArray(b.ledger) ? b.ledger : [];
    $('#ledger-count').textContent = String(led.length);
    $('#bonus-ledger').innerHTML = led.length
      ? led.slice(0, 18).map((x) => `
          <div class="ledger-row">
            <span><strong>${esc(String(x.accountId || '').toUpperCase())}</strong> · <span class="muted">${esc(x.platform === 'kick' ? 'Kick' : 'Twitch')}</span> #${esc(x.channel)} · ${esc(x.bonusName || x.bonusId)}</span>
            <span class="muted" style="font-family:var(--mono);">${fmtHora(x.ts)}</span>
          </div>
        `).join('')
      : '<div class="muted" style="font-size:11px; margin-top:6px;">Nenhum resgate registrado ainda.</div>';
  }

  // ── Render Estúdio Tático de Posicionamento PvP (100% Manual · v1.588) ────
  function getPvpRowOfCasa(casa) {
    const c = Number(casa);
    if (c <= 5) return 'F0';
    if (c <= 13) return 'F1';
    if (c <= 21) return 'F2';
    if (c <= 25) return 'F3';
    return 'F4';
  }

  function renderTypePills(tipos = []) {
    return (Array.isArray(tipos) ? tipos : [])
      .filter(Boolean)
      .map((t) => `<span class="type-pill type-${esc(String(t).toUpperCase())}">${esc(t)}</span>`)
      .join('');
  }

  async function moveOrSwapPvpCasa(memberId, targetCasa) {
    const st = state.pvpStudy;
    if (!st || !memberId) return;
    const members = Array.isArray(st.members) ? st.members : [];
    const occ = members.find((m) => m.previewCasa === targetCasa);
    if (occ && occ.idStr === memberId) return;

    const nextMap = { ...(st.previewCasas || {}) };
    const oldCasa = nextMap[memberId];
    if (occ) nextMap[occ.idStr] = oldCasa;
    nextMap[memberId] = targetCasa;

    const r = await api.pvpStudyAction({ action: 'preview', casas: nextMap, name: 'Edição Manual' });
    if (r?.state) {
      state.pvpStudy = r.state;
      safeRender('pvpStudy', renderPvpStudy);
    }
  }

  function renderPvpTracker() {
    const tr = state.pvpTracker;
    if (!tr) return;
    if (document.activeElement !== $('#inp-pvp-nick') && tr.nick) {
      $('#inp-pvp-nick').value = tr.nick;
    }
    $('#pvp-tr-sub').textContent = tr.updatedAt ? `Tracker sincronizado às ${fmtHora(tr.updatedAt)} · v1.588` : 'Tracker oficial + Meta Top 200';
    const host = $('#pvp-tr-body');
    if (!host) return;
    if (tr.error) {
      host.innerHTML = `<div class="alert warn">${esc(tr.error)}</div>`;
      return;
    }
    if (tr.posicao == null && tr.pontos == null) {
      host.innerHTML = '<div class="muted" style="font-size:11.5px;">Consultando Tracker oficial...</div>';
      return;
    }
    const wr = tr.winrate != null ? `${(Number(tr.winrate) * 100).toFixed(1)}%` : '--';
    const distTop500 = tr.posicao > 500 ? `Faltam ${fmtNum(tr.posicao - 500)} pos. p/ Top 500` : 'Dentro do Top 500!';
    host.innerHTML = `
      <div class="pvp-stat-row">
        <div class="stat-box"><span>Posição</span><strong>#${fmtNum(tr.posicao)}</strong></div>
        <div class="stat-box"><span>Rating</span><strong>${fmtNum(tr.pontos)} PR</strong></div>
        <div class="stat-box"><span>Winrate</span><strong>${wr}</strong></div>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:11px;" class="muted">
        <span>${esc(tr.tierNome || 'Ranqueado')}${tr.vitorias != null ? ` · ${tr.vitorias}V / ${tr.derrotas}D` : ''}</span>
        <span style="color:${tr.posicao <= 500 ? 'var(--green-bright)' : 'var(--gold-bright)'};font-weight:600;">${esc(distTop500)}</span>
      </div>
    `;
  }

  function renderPvpStudy() {
    const st = state.pvpStudy;
    const boardEl = $('#pvp-board');
    if (!boardEl) return;

    $('#btn-pvp-heat')?.classList.toggle('active', showPvpHeat);
    $('#btn-pvp-aoe')?.classList.toggle('active', showPvpAoe);

    if (!st) {
      boardEl.innerHTML = '<div class="muted" style="padding:12px;text-align:center;">Inicializando Estúdio PvP...</div>';
      return;
    }

    const t200 = st.top200 || {};
    const t200Meta = $('#pvp-top200-meta');
    if (t200Meta) {
      t200Meta.textContent = t200.loaded
        ? `Meta Top 200 ativo: ${fmtNum(t200.totalFormacoes)} times analisados${t200.semana ? ` · semana ${t200.semana}` : ''}`
        : (t200.error ? `Top 200 offline (${t200.error})` : 'Clique em Sync Top 200 para carregar o mapa de calor');
    }

    const members = Array.isArray(st.members) ? st.members : [];
    renderCalcTeamQuickChips(members);

    const colorById = new Map();
    const memberByCasa = new Map();
    members.forEach((m, idx) => {
      colorById.set(m.idStr, PVP_POKE_COLORS[idx % PVP_POKE_COLORS.length]);
      if (Number.isInteger(m.previewCasa)) memberByCasa.set(m.previewCasa, m);
    });
    if (selectedPvpMemberId && !members.some((m) => m.idStr === selectedPvpMemberId)) {
      selectedPvpMemberId = null;
    }
    const selMember = selectedPvpMemberId ? members.find((m) => m.idStr === selectedPvpMemberId) : null;
    const top200HintSet = new Set(selMember?.top200Casas || []);
    const activeHeatmap = selMember?.heatmap || st.globalHeatmap || [];
    const hintPctByCasa = new Map((selMember?.top200Hints || []).map((h) => [h.casa, h.pct]));

    $('#pvp-board-title').textContent = st.previewName ? `Arena · ${st.previewName}` : 'Arena (0–29)';
    $('#pvp-board-hint').textContent = selMember
      ? `${selMember.nome} selecionado — clique numa casa p/ mover (★ = favoritas Top 200)`
      : 'Clique ou arraste um Pokémon para testar posicionamentos';

    const analysis = st.previewAnalysis || { score: 0, notes: [], alerts: [], closeLinks: [], pillars: {} };
    const scoreBadge = $('#pvp-score-badge');
    if (scoreBadge) {
      const sc = analysis.score ?? 0;
      scoreBadge.textContent = `${sc}`;
      scoreBadge.className = `score-ring ${sc >= 80 ? 'ok' : (sc >= 60 ? 'warn' : 'err')}`;
    }

    // Mapa de casas com risco AoE (dist <= 1.0 ou dist === 1.5)
    const aoeSeverityByCasa = new Map();
    if (showPvpAoe && Array.isArray(analysis.closeLinks)) {
      for (const lk of analysis.closeLinks) {
        const sev = lk.dist <= 1.0 ? 'adj' : 'diag';
        for (const c of [lk.aCasa, lk.bCasa]) {
          if (aoeSeverityByCasa.get(c) !== 'adj') aoeSeverityByCasa.set(c, sev);
        }
      }
    }

    const fallbackFileiras = [
      { id: 0, nome: 'F0', casas: [0, 1, 2, 3, 4, 5] },
      { id: 1, nome: 'F1', casas: [6, 7, 8, 9, 10, 11, 12, 13] },
      { id: 2, nome: 'F2', casas: [14, 15, 16, 17, 18, 19, 20, 21] },
      { id: 3, nome: 'F3', casas: [22, 23, 24, 25] },
      { id: 4, nome: 'F4', casas: [26, 27, 28, 29] },
    ];
    const fileiras = (Array.isArray(st.fileiras) && st.fileiras.length && st.fileiras.every((f) => Array.isArray(f?.casas) && f.casas.length))
      ? st.fileiras
      : fallbackFileiras;

    boardEl.innerHTML = fileiras.map((f) => {
      const zone = f.id === 0 ? 'frente' : (f.id <= 2 ? 'meio' : 'fundo');
      return `
        <div class="pvp-row">
          <span class="pvp-row-lbl">F${f.id}<small>${esc(ROW_SHORT_ROLE[f.id] || '')}</small></span>
          <div class="pvp-row-cells">
            ${f.casas.map((casa) => {
              const occ = memberByCasa.get(casa);
              const col = occ ? colorById.get(occ.idStr) : '';
              const isSel = occ && occ.idStr === selectedPvpMemberId;
              const isHint = top200HintSet.has(casa);
              const heatVal = showPvpHeat ? (Number(activeHeatmap[casa]) || 0) : 0;
              const aoeSev = occ ? aoeSeverityByCasa.get(casa) : null;

              const cls = ['pvp-cell'];
              if (occ) cls.push('occupied');
              if (isSel) cls.push('selected');
              if (isHint) cls.push('top200-hint');
              if (!occ && showPvpHeat) {
                if (heatVal >= 65) cls.push('heat-hot');
                else if (heatVal >= 30) cls.push('heat-warm');
              }
              if (aoeSev === 'adj') cls.push('aoe-adj');
              else if (aoeSev === 'diag') cls.push('aoe-diag');

              const abbr = occ ? occ.nome.replace(/^Mega\s+/i, 'M.').slice(0, 4) : '';
              const alcTxt = occ ? `${occ.alc}${occ.alc > 1 ? '🏹' : '🗡'}` : '';
              const spUrl = occ ? spriteUrl(occ.spriteId || occ.speciesId) : '';
              const hintPct = hintPctByCasa.get(casa);
              const tipParts = [`Casa ${casa} (F${f.id})`];
              if (occ) tipParts.push(`${occ.nome} · Alcance ${occ.alc}${occ.pasNome ? ` · ${occ.pasNome}` : ''}`);
              if (aoeSev === 'adj') tipParts.push('RISCO AoE: colado a outro aliado (dist 1,0)');
              else if (aoeSev === 'diag') tipParts.push('Atenção AoE: diagonal próxima (dist 1,5)');
              if (heatVal > 0) tipParts.push(`Calor Top 200: ${heatVal}%`);

              return `
                <button
                  type="button"
                  class="${cls.join(' ')}"
                  data-casa="${casa}"
                  data-zone="${zone}"
                  ${occ ? `draggable="true" data-drag-id="${esc(occ.idStr)}"` : ''}
                  style="${col ? `--poke-col:${col}` : ''}"
                  title="${esc(tipParts.join(' · '))}"
                >
                  <span class="pvp-cell-num">${casa}</span>
                  ${occ ? `
                    ${spUrl ? `<img class="pvp-cell-sprite" data-pk-img src="${esc(spUrl)}" alt="${esc(abbr)}" loading="lazy">` : ''}
                    <span class="pvp-cell-abbr" data-pk-fb style="${spUrl ? 'display:none;' : ''}">${esc(abbr)}</span>
                    <span class="pvp-cell-tag">${alcTxt}</span>
                  ` : (showPvpHeat && (hintPct || heatVal >= 55) ? `<span class="pvp-cell-heatpct">${hintPct ? `${hintPct}%` : '★'}</span>` : '')}
                </button>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }).join('');

    bindSpriteFallbacks(boardEl);

    // Clique + Drag-and-Drop nas 30 casas
    boardEl.querySelectorAll('.pvp-cell').forEach((cell) => {
      const casa = Number(cell.dataset.casa);
      cell.onclick = async () => {
        const occ = memberByCasa.get(casa);
        if (!selectedPvpMemberId) {
          if (occ) {
            selectedPvpMemberId = occ.idStr;
            renderPvpStudy();
          }
          return;
        }
        if (occ && occ.idStr === selectedPvpMemberId) {
          selectedPvpMemberId = null;
          renderPvpStudy();
          return;
        }
        const movingId = selectedPvpMemberId;
        selectedPvpMemberId = null;
        await moveOrSwapPvpCasa(movingId, casa);
      };

      cell.addEventListener('dragstart', (ev) => {
        const id = cell.dataset.dragId;
        if (!id) return;
        draggedPvpMemberId = id;
        if (ev.dataTransfer) {
          ev.dataTransfer.effectAllowed = 'move';
          ev.dataTransfer.setData('text/plain', id);
        }
      });
      cell.addEventListener('dragover', (ev) => {
        if (!draggedPvpMemberId) return;
        ev.preventDefault();
        cell.classList.add('drag-over');
      });
      cell.addEventListener('dragleave', () => cell.classList.remove('drag-over'));
      cell.addEventListener('drop', async (ev) => {
        ev.preventDefault();
        cell.classList.remove('drag-over');
        const id = draggedPvpMemberId || ev.dataTransfer?.getData('text/plain');
        draggedPvpMemberId = null;
        if (id) {
          selectedPvpMemberId = null;
          await moveOrSwapPvpCasa(id, casa);
        }
      });
    });

    // Legenda do Heatmap
    const legEl = $('#pvp-heat-legend');
    if (legEl) {
      const hmLabel = selMember ? (selMember.heatmapLabel || selMember.nome) : (st.globalHeatmapLabel || 'Geral Top 200');
      const aoeCount = analysis.closeLinks?.length || 0;
      legEl.innerHTML = `
        <span>${showPvpHeat ? `★ Calor: ${esc(hmLabel)}` : 'Mapa Top 200 oculto'}</span>
        <span>${aoeCount === 0 ? '✓ 0 pares próximos' : `${aoeCount} par(es) dist ≤ 1,5`}</span>
      `;
    }

    // 4 Pilares da pontuação v1.588
    const pilEl = $('#pvp-pillars');
    if (pilEl) {
      const p = analysis.pillars || { antiAoe: 80, alcance: 80, sinergia: 80, meta: 70 };
      const items = [
        { lbl: 'Anti-AoE', val: p.antiAoe ?? 0 },
        { lbl: 'Alcance', val: p.alcance ?? 0 },
        { lbl: 'Sinergia', val: p.sinergia ?? 0 },
        { lbl: 'Top 200', val: p.meta ?? 0 },
      ];
      pilEl.innerHTML = items.map((it) => `
        <div class="pillar-box">
          <div class="pillar-top"><span>${it.lbl}</span><strong>${it.val}%</strong></div>
          <div class="prog-track"><div class="prog-fill ${it.val >= 75 ? 'kick' : 'gold'}" style="width:${it.val}%"></div></div>
        </div>
      `).join('');
    }

    // Notas & alertas v1.588
    const anBox = $('#pvp-analysis-box');
    if (anBox) {
      const items = [
        ...(analysis.alerts || []).map((t) => `<div class="pvp-note warn">⚠ ${esc(t)}</div>`),
        ...(analysis.notes || []).slice(0, 3).map((t) => `<div class="pvp-note ok">✓ ${esc(t)}</div>`),
      ];
      anBox.innerHTML = items.join('');
    }

    // Roster dos 5 Pokémon com Sprite + Telemetria + Favoritas Top 200
    const memHost = $('#pvp-members-list');
    if (memHost) {
      if (!members.length) {
        memHost.innerHTML = '<div class="muted" style="font-size:11.5px;">Clique em ↻ acima para detectar seus 5 Pokémon do Tracker oficial.</div>';
      } else {
        memHost.innerHTML = members.map((m) => {
          const col = colorById.get(m.idStr);
          const alcTxt = m.alc > 1 ? `${m.alc}🏹` : '1🗡️';
          const changed = m.activeCasa != null && m.previewCasa !== m.activeCasa;
          const spUrl = spriteUrl(m.spriteId || m.speciesId);
          const metaParts = [`Nv ${fmtNum(m.nivel)}`];
          if (m.avgDmg > 0) metaParts.push(`${fmtCompact(m.avgDmg)} dmg`);
          if (m.survPct != null) metaParts.push(`${m.survPct}% vivo`);
          if (m.zeroRatePct >= 15) metaParts.push(`⚠ ${m.zeroRatePct}% 0-dmg`);
          if (m.top200Hints?.length) {
            const srcTag = m.top200Source === 'species' ? 'Top200' : (m.top200Source === 'family' ? 'Fam.' : 'Alc.');
            metaParts.push(`${srcTag}: ${m.top200Hints.slice(0, 3).map((h) => `c${h.casa}`).join(',')}`);
          }
          return `
            <div class="list-row pvp-member-row ${m.idStr === selectedPvpMemberId ? 'selected' : ''}" data-pmem="${esc(m.idStr)}">
              <div class="poke-avatar" style="--poke-col:${col}">
                ${spUrl ? `<img class="pk-sprite" data-pk-img src="${esc(spUrl)}" alt="${esc(m.nome)}" loading="lazy">` : ''}
                <span data-pk-fb style="font-size:10px;font-weight:800;color:${col};${spUrl ? 'display:none;' : ''}">${esc(m.nome.slice(0, 3))}</span>
              </div>
              <div class="list-row-main">
                <div class="list-row-title">
                  <span>${esc(m.nome)}</span>
                  <span class="badge">${alcTxt}</span>
                  ${renderTypePills(m.tipos)}
                  ${m.pasNome ? `<span class="muted" style="font-size:10.5px;">· ${esc(m.pasNome)}</span>` : ''}
                </div>
                <div class="list-row-sub" title="${esc(metaParts.join(' · '))}">${esc(metaParts.join(' · '))}</div>
              </div>
              <span class="badge ${changed ? 'warn' : 'ok'}" title="${changed ? `Em uso: Casa ${m.activeCasa}` : 'Casa atual'}">
                Casa ${m.previewCasa} · ${getPvpRowOfCasa(m.previewCasa)}
              </span>
            </div>
          `;
        }).join('');
        bindSpriteFallbacks(memHost);
        memHost.querySelectorAll('[data-pmem]').forEach((row) => {
          row.onclick = () => {
            const id = row.dataset.pmem;
            selectedPvpMemberId = selectedPvpMemberId === id ? null : id;
            renderPvpStudy();
          };
        });
      }
    }

    // Helper para chips de escalação com mini-sprites
    const renderLineupChips = (casasList = []) => `
      <div class="cand-lineup">
        ${members.map((m, i) => {
          const sp = spriteUrl(m.spriteId || m.speciesId);
          const cNum = casasList?.[i] ?? '?';
          return `
            <span class="cand-chip" title="${esc(m.nome)} → Casa ${cNum} (${getPvpRowOfCasa(cNum)})">
              ${sp ? `<img class="pk-sprite sm" data-pk-img src="${esc(sp)}" alt="" loading="lazy">` : ''}
              <span>${esc(m.nome.slice(0, 4))}</span>
              <strong>c${cNum}</strong>
            </span>
          `;
        }).join('')}
      </div>
    `;

    // Gerenciador Oficial de Rodízio Winrate (Formações 1 a 5 do Jogo)
    const rod = st.rodizio;
    if (rod && Array.isArray(rod.slots)) {
      const lossValEl = $('#rod-loss-val');
      if (lossValEl) lossValEl.textContent = `${rod.lossesToSwitch}D`;

      const rodSub = $('#pvp-rodizio-sub');
      if (rodSub) {
        const totTxt = rod.overallWrPct != null ? ` · Geral ${rod.overallWrPct}% (${rod.totalWins}V/${rod.totalLosses}D)` : '';
        rodSub.textContent = `Em campo: Formação ${rod.activeSlot} → após ${rod.lossesToSwitch}D vai p/ Formação ${rod.nextSlotInOrder}${totTxt}`;
      }

      const cycleEl = $('#pvp-rodizio-cycle');
      if (cycleEl) {
        cycleEl.innerHTML = rod.slots.map((sl) => {
          const cls = ['rod-cycle-pill'];
          if (sl.isActive) cls.push('active');
          if (sl.verdict?.code === 'replace_now') cls.push('danger');
          else if (sl.verdict?.code === 'elite') cls.push('elite');
          const wrTxt = sl.wrPct != null ? `${sl.wrPct}%` : 'Nova';
          const tag = sl.isActive ? 'ATUAL' : (sl.isNext ? `PRÓX` : `${sl.games}j`);
          return `
            <button type="button" class="${cls.join(' ')}" data-rcyc="${sl.slot}" title="Ver Formação ${sl.slot} na Arena">
              <span>F${sl.slot} · ${tag}</span>
              <strong>${wrTxt}</strong>
            </button>
          `;
        }).join('');
        cycleEl.querySelectorAll('[data-rcyc]').forEach((b) => {
          b.onclick = async () => {
            targetReplaceSlot = null;
            const r = await api.pvpStudyAction({ action: 'rodizio-preview-slot', slot: Number(b.dataset.rcyc) });
            if (r?.state) { state.pvpStudy = r.state; renderPvpStudy(); }
          };
        });
      }

      const alertEl = $('#pvp-rodizio-alert');
      if (alertEl) {
        const badNext = rod.slots.find((s) => s.slot === rod.nextSlotInOrder && s.verdict?.code === 'replace_now');
        const anyCritical = rod.slots.find((s) => s.verdict?.code === 'replace_now');
        if (badNext) {
          alertEl.style.display = 'block';
          alertEl.textContent = `⚠ Atenção no Ciclo: Se a Formação ${rod.activeSlot} perder ${rod.lossesToSwitch} seguidas, o jogo vai entrar na Formação ${badNext.slot} (${badNext.wrPct}% WR · ${badNext.wins}V-${badNext.losses}D)! Clique em "Sugerir Substituta" na Formação ${badNext.slot} abaixo para trocá-la.`;
        } else if (anyCritical) {
          alertEl.style.display = 'block';
          alertEl.textContent = `⚠ Formação ${anyCritical.slot} está com ${anyCritical.wrPct}% WR (${anyCritical.wins}V-${anyCritical.losses}D) e puxa seu PR para baixo quando entra no ciclo. Substitua-a abaixo!`;
        } else {
          alertEl.style.display = 'none';
        }
      }

      const renderMiniBoardHtml = (casasMap) => {
        const occColByCasa = new Map();
        members.forEach((m, idx) => {
          const c = casasMap?.[m.idStr];
          if (c != null) occColByCasa.set(Number(c), PVP_POKE_COLORS[idx % PVP_POKE_COLORS.length]);
        });
        return `
          <div class="mini-board" aria-hidden="true">
            <div class="mini-enemy-bar"></div>
            ${fileiras.map((f) => `
              <div class="mini-row">
                ${f.casas.map((c) => {
                  const col = occColByCasa.get(c);
                  return `<span class="mini-tile ${col ? 'occ' : ''}" style="${col ? `--dot-col:${col}` : ''}"></span>`;
                }).join('')}
              </div>
            `).join('')}
          </div>
        `;
      };

      const slotsHost = $('#pvp-rodizio-slots');
      if (slotsHost) {
        slotsHost.innerHTML = rod.slots.map((sl) => {
          const isDanger = sl.verdict?.code === 'replace_now';
          const isWeak = sl.verdict?.code === 'weak';
          const isElite = sl.verdict?.code === 'elite';
          const cardCls = ['rod-slot-card'];
          if (sl.isActive) cardCls.push('active');
          if (isDanger) cardCls.push('danger');
          else if (isElite) cardCls.push('elite');

          const wrColor = sl.wrPct == null
            ? 'var(--accent)'
            : (sl.wrPct >= 57 ? 'var(--green-bright)' : (sl.wrPct < 48 ? 'var(--red-bright)' : 'var(--gold-bright)'));
          const barFillCls = sl.wrPct == null ? 'twitch' : (sl.wrPct >= 55 ? 'kick' : 'gold');
          const barPct = sl.wrPct != null ? Math.max(8, Math.min(100, sl.wrPct)) : 50;
          const diagLine = isDanger || isWeak
            ? (sl.alerts?.[0] || sl.verdict.reason)
            : (sl.verdict?.reason || sl.notes?.[0] || '');
          const isPreviewTarget = targetReplaceSlot === sl.slot;

          return `
            <div class="${cardCls.join(' ')}">
              <div class="rod-slot-top">
                ${renderMiniBoardHtml(sl.casasMap)}
                <div class="rod-slot-info">
                  <div class="list-row-title" style="justify-content:space-between;">
                    <span>
                      <strong>Formação ${sl.slot}</strong>
                      ${sl.isActive ? '<span class="badge ok">✓ EM CAMPO</span>' : (sl.isNext ? '<span class="badge warn">Próxima</span>' : '')}
                    </span>
                    <span class="badge ${sl.verdict?.badgeCls || ''}">${esc(sl.verdict?.label || '')}</span>
                  </div>
                  <div class="rod-wr-line">
                    <span>
                      <span class="rod-wr-pct" style="color:${wrColor};">${sl.wrPct != null ? `${sl.wrPct}%` : 'NOVA'}</span>
                      <span class="muted" style="font-size:11px;"> ${sl.wins}V · ${sl.losses}D</span>
                    </span>
                    <span class="muted" style="font-size:10.5px;">Nota v1.588: <strong>${sl.tacticalScore}/100</strong>${sl.editCooldownMinLeft > 0 ? ` · ⏳ ${sl.editCooldownMinLeft}m` : ''}</span>
                  </div>
                  <div class="prog-track"><div class="prog-fill ${barFillCls}" style="width:${barPct}%"></div></div>
                </div>
              </div>

              ${renderLineupChips(sl.casasList)}
              <div class="muted" style="font-size:11px;">${esc(diagLine)}</div>

              ${isPreviewTarget ? `
                <div class="pvp-note ok" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                  <span>✓ Substituta carregada na Arena acima! Copie as casas p/ o jogo e confirme:</span>
                  <button class="btn sm primary" data-rsave="${sl.slot}">Confirmar na Formação ${sl.slot} (Zerar V/D)</button>
                </div>
              ` : ''}

              <div class="btn-row" style="flex-wrap:wrap;">
                <button class="btn sm ghost" data-rprev="${sl.slot}">Ver</button>
                <button class="btn sm ${(isDanger || isWeak) ? 'primary' : 'ghost'} flex1" data-rsug="${sl.slot}">
                  ${(isDanger || isWeak) ? `✨ Sugerir Substituta` : 'Sugerir Outra'}
                </button>
                <button class="btn sm ghost" data-rsave="${sl.slot}" title="Salva a formação que está na Arena grande dentro da Formação ${sl.slot}">Salvar Arena Aqui</button>
                ${!sl.isActive ? `<button class="btn sm ghost" data-ract="${sl.slot}" title="Marcar que esta formação está Em Uso no jogo">Em Campo</button>` : ''}
                <button class="btn sm ghost" data-redit="${sl.slot}" title="Atualizar placar V/D exibido no jogo">V/D</button>
              </div>

              ${editingRodizioSlot === sl.slot ? `
                <div class="rod-edit-stats">
                  <label class="field"><span>Vitórias (V)</span><input type="number" min="0" id="inp-rw-${sl.slot}" value="${sl.wins}"></label>
                  <label class="field"><span>Derrotas (D)</span><input type="number" min="0" id="inp-rl-${sl.slot}" value="${sl.losses}"></label>
                  <button class="btn sm primary" data-rsavestats="${sl.slot}">Salvar V/D</button>
                </div>
              ` : ''}
            </div>
          `;
        }).join('');
        bindSpriteFallbacks(slotsHost);

        slotsHost.querySelectorAll('[data-rprev]').forEach((b) => {
          b.onclick = async () => {
            targetReplaceSlot = null;
            const r = await api.pvpStudyAction({ action: 'rodizio-preview-slot', slot: Number(b.dataset.rprev) });
            if (r?.state) { state.pvpStudy = r.state; renderPvpStudy(); }
          };
        });
        slotsHost.querySelectorAll('[data-rsug]').forEach((b) => {
          b.onclick = async () => {
            const slotNum = Number(b.dataset.rsug);
            const r = await api.pvpStudyAction({ action: 'rodizio-suggest-slot', slot: slotNum });
            if (r?.ok) {
              targetReplaceSlot = slotNum;
              if (r.state) state.pvpStudy = r.state;
              renderPvpStudy();
              // Já copia o guia das 5 casas novas automaticamente para facilitar editar no jogo!
              const mbs = state.pvpStudy?.members || [];
              const guide = mbs.map((m, i) => `${i + 1}. ${m.nome} → Casa ${m.previewCasa} (${getPvpRowOfCasa(m.previewCasa)})`).join('\n');
              api.copyText(guide);
              toast(`Substituta p/ Formação ${slotNum} carregada na Arena e casas copiadas!`);
            } else {
              toast(r?.error || 'Erro ao sugerir substituta.');
            }
          };
        });
        slotsHost.querySelectorAll('[data-rsave]').forEach((b) => {
          b.onclick = async () => {
            const slotNum = Number(b.dataset.rsave);
            const r = await api.pvpStudyAction({ action: 'rodizio-save-slot', slot: slotNum, resetStats: true });
            if (r?.ok) {
              targetReplaceSlot = null;
              if (r.state) state.pvpStudy = r.state;
              renderPvpStudy();
              toast(`Formação ${slotNum} atualizada no Deck (0V·0D)! Lembre que o jogo pede 30m p/ re-editar o mesmo slot.`);
            }
          };
        });
        slotsHost.querySelectorAll('[data-ract]').forEach((b) => {
          b.onclick = async () => {
            const slotNum = Number(b.dataset.ract);
            const r = await api.pvpStudyAction({ action: 'rodizio-set-config', activeSlot: slotNum });
            if (r?.ok) {
              if (r.state) state.pvpStudy = r.state;
              renderPvpStudy();
              toast(`Formação ${slotNum} marcada como EM CAMPO!`);
            }
          };
        });
        slotsHost.querySelectorAll('[data-redit]').forEach((b) => {
          b.onclick = () => {
            const slotNum = Number(b.dataset.redit);
            editingRodizioSlot = editingRodizioSlot === slotNum ? null : slotNum;
            renderPvpStudy();
          };
        });
        slotsHost.querySelectorAll('[data-rsavestats]').forEach((b) => {
          b.onclick = async () => {
            const slotNum = Number(b.dataset.rsavestats);
            const wins = Number($(`#inp-rw-${slotNum}`)?.value) || 0;
            const losses = Number($(`#inp-rl-${slotNum}`)?.value) || 0;
            editingRodizioSlot = null;
            const r = await api.pvpStudyAction({ action: 'rodizio-update-stats', slot: slotNum, wins, losses });
            if (r?.state) { state.pvpStudy = r.state; renderPvpStudy(); toast(`Placar da Formação ${slotNum} salvo!`); }
          };
        });
      }
    }

    // Todas as Formações Sugeridas
    const cands = Array.isArray(st.candidates) ? st.candidates : [];
    const candCountEl = $('#pvp-cand-count');
    if (candCountEl) candCountEl.textContent = String(cands.length);

    const candHost = $('#pvp-candidates');
    if (candHost) {
      candHost.innerHTML = cands.length
        ? cands.map((c, idx) => {
            const sc = c.analysis?.score ?? 0;
            const scCls = sc >= 80 ? 'ok' : (sc >= 60 ? 'warn' : 'err');
            const wrBadge = c.stats?.games > 0
              ? `<span class="badge ${c.stats.wr >= 54 ? 'ok' : 'warn'}">${c.stats.wr}% (${c.stats.games}j)</span>`
              : '';
            return `
              <div class="pvp-cand-card ${c.isActive ? 'active' : ''}">
                <div class="list-row-title" style="justify-content:space-between;">
                  <span>${esc(c.name)} ${c.isActive ? '<span class="badge ok">Em Uso</span>' : ''}</span>
                  <span style="display:flex;gap:4px;">${wrBadge}<span class="badge ${scCls}">${sc}/100</span></span>
                </div>
                ${renderLineupChips(c.casasList)}
                <div class="muted" style="font-size:11px;">${esc(c.rationale || '')}</div>
                <div class="btn-row">
                  <button class="btn sm ghost flex1" data-cprev="${idx}">Ver na Arena</button>
                  <button class="btn sm ${c.isActive ? 'ghost' : 'primary'}" data-cuse="${idx}" ${c.isActive ? 'disabled' : ''}>${c.isActive ? 'Ativa' : 'Marcar em Uso'}</button>
                </div>
              </div>
            `;
          }).join('')
        : '<div class="muted" style="font-size:11.5px;">Sem formações geradas ainda.</div>';
      bindSpriteFallbacks(candHost);

      candHost.querySelectorAll('[data-cprev]').forEach((btn) => {
        btn.onclick = async () => {
          const c = cands[Number(btn.dataset.cprev)];
          if (!c) return;
          selectedPvpMemberId = null;
          const r = await api.pvpStudyAction({ action: 'preview', casas: c.casas, name: c.name });
          if (r?.state) { state.pvpStudy = r.state; renderPvpStudy(); }
        };
      });
      candHost.querySelectorAll('[data-cuse]').forEach((btn) => {
        btn.onclick = async () => {
          const c = cands[Number(btn.dataset.cuse)];
          if (!c) return;
          const r = await api.pvpStudyAction({ action: 'mark-active', casas: c.casas, name: c.name });
          if (r?.ok) {
            if (r.state) state.pvpStudy = r.state;
            renderPvpStudy();
            toast(`"${c.name}" marcada Em Uso!`);
          }
        };
      });
    }

    // Explorador de Jogadores Reais do Top 200
    const expHost = $('#pvp-top200-explorers');
    if (expHost) {
      const exps = Array.isArray(st.top200Explorers) ? st.top200Explorers : [];
      expHost.innerHTML = exps.length
        ? exps.map((ex, idx) => `
            <div class="pvp-cand-card">
              <div class="list-row-title" style="justify-content:space-between;">
                <span><strong>#${ex.pos} ${esc(ex.nick)}</strong> <span class="muted">· ${fmtNum(ex.pontos)} PR</span></span>
                <span class="badge ok">${ex.wrPct}% WR</span>
              </div>
              <div class="cand-lineup">
                ${ex.pks.map((p) => {
                  const sp = spriteUrl(p.spriteId || p.speciesId);
                  return `
                    <span class="cand-chip" title="${esc(p.nome)} (${p.alc} alc) na Casa ${p.casa}">
                      ${sp ? `<img class="pk-sprite sm" data-pk-img src="${esc(sp)}" alt="" loading="lazy">` : ''}
                      <span>${esc(p.nome.replace(/^Mega\s+/i, 'M.').slice(0, 6))}</span>
                      <strong>c${p.casa}</strong>
                    </span>
                  `;
                }).join('')}
              </div>
              <button class="btn sm ghost" data-exprev="${idx}" style="width:100%;">Testar Geometria de #${ex.pos} ${esc(ex.nick)} no Meu Time</button>
            </div>
          `).join('')
        : '<div class="muted" style="font-size:11px;">Sincronize o Top 200 para explorar times similares.</div>';
      bindSpriteFallbacks(expHost);
      expHost.querySelectorAll('[data-exprev]').forEach((btn) => {
        btn.onclick = async () => {
          const ex = exps[Number(btn.dataset.exprev)];
          if (!ex) return;
          selectedPvpMemberId = null;
          const r = await api.pvpStudyAction({ action: 'preview', casas: ex.adaptedCasas, name: `Geometria #${ex.pos} ${ex.nick}` });
          if (r?.state) {
            state.pvpStudy = r.state;
            renderPvpStudy();
            toast(`Geometria de #${ex.pos} ${ex.nick} carregada na Arena!`);
          }
        };
      });
    }

    // Counters Táticos, WR por Layout & Partidas
    const matches = Array.isArray(st.lastMatches) ? st.lastMatches : [];
    $('#pvp-hist-count').textContent = `${matches.length} part.`;

    const tfHost = $('#pvp-tracked-forms');
    if (tfHost) {
      const tfs = Array.isArray(st.trackedFormations) ? st.trackedFormations : [];
      tfHost.innerHTML = tfs.length
        ? tfs.map((f) => `
            <div class="ledger-row">
              <span>${f.isCurrent ? '● ' : ''}<strong>${esc(f.name)}</strong></span>
              <span class="badge ${f.wr >= 54 ? 'ok' : 'warn'}">${f.wr}% (${f.wins}V/${f.losses}D)</span>
            </div>
          `).join('')
        : '<div class="muted" style="font-size:11px;">Marque sua formação em uso para acumular Winrate por layout.</div>';
    }

    const cntHost = $('#pvp-counters-list');
    if (cntHost) {
      const cnts = Array.isArray(st.counters) ? st.counters : [];
      cntHost.innerHTML = cnts.length
        ? cnts.slice(0, 6).map((c) => {
            const sp = spriteUrl(c.spriteId || c.id);
            const wrPct = (c.winrate * 100).toFixed(1);
            return `
              <div class="list-row">
                ${sp ? `<img class="pk-sprite" data-pk-img src="${esc(sp)}" alt="" loading="lazy">` : ''}
                <div class="list-row-main">
                  <div class="list-row-title">
                    <span>${esc(c.nome)}</span>
                    <span class="badge">${c.alc || 1}${(c.alc || 1) > 1 ? '🏹' : '🗡️'}</span>
                    <span class="muted" style="font-size:10.5px;">(${c.partidas}j)</span>
                  </div>
                  <div class="list-row-sub" style="white-space:normal;" title="${esc(c.tacticalTip || '')}">${esc(c.tacticalTip || '')}</div>
                </div>
                <span class="badge ${c.winrate < 0.43 ? 'err' : 'warn'}">${wrPct}% WR</span>
              </div>
            `;
          }).join('')
        : '<div class="muted" style="font-size:11px;">Sem dados de counters ainda.</div>';
      bindSpriteFallbacks(cntHost);
    }

    const mtHost = $('#pvp-matches-list');
    if (mtHost) {
      mtHost.innerHTML = matches.length
        ? matches.map((m) => `
            <div class="ledger-row">
              <span><strong style="color:${m.venci ? 'var(--green-bright)' : 'var(--red-bright)'};">${m.venci ? 'V' : 'D'}</strong> vs ${esc(m.oponente)} ${m.mvp ? `<span class="muted">· MVP ${esc(m.mvp)}</span>` : ''}${m.zeroDmg?.length ? ` <span style="color:var(--gold-bright);">· 0dmg: ${esc(m.zeroDmg.join(','))}</span>` : ''}</span>
              <span style="font-family:var(--mono);color:${m.delta >= 0 ? 'var(--green-bright)' : 'var(--red-bright)'};">${m.delta >= 0 ? `+${m.delta}` : m.delta}</span>
            </div>
          `).join('')
        : '<div class="muted" style="font-size:11px;">Nenhuma partida recente carregada.</div>';
    }

    const learns = Array.isArray(st.learnings) ? st.learnings : [];
    $('#pvp-learn-count').textContent = String(learns.length);
    const lHost = $('#pvp-learnings-list');
    if (lHost) {
      lHost.innerHTML = learns.length
        ? learns.slice(0, 8).map((l) => `
            <div class="ledger-row">
              <span style="flex:1;">${esc(l.rule || l)}</span>
              <span class="muted" style="font-size:10px;">${esc(l.model || l.source || '')}</span>
            </div>
          `).join('')
        : '<div class="muted" style="font-size:11px;">Nenhuma lição registrada ainda.</div>';
    }
  }

  // ── Calculadora PvP & Tempo de XP ─────────────────────────────────────────
  function renderCalcTeamQuickChips(members = []) {
    const wrap = $('#calc-team-quick');
    const host = $('#calc-team-chips');
    if (!wrap || !host) return;
    if (!members.length) {
      wrap.style.display = 'none';
      return;
    }
    wrap.style.display = 'flex';
    host.innerHTML = members.map((m) => `
      <button type="button" class="chip" data-qsp="${m.speciesId}" data-qlv="${m.nivel || 3000}">
        <span>${esc(m.nome)}</span>
      </button>
    `).join('');
    host.querySelectorAll('[data-qsp]').forEach((btn) => {
      btn.onclick = () => {
        const sp = speciesById.get(Number(btn.dataset.qsp));
        if (sp) $('#inp-species').value = sp.nome;
        const lv = Number(btn.dataset.qlv) || 3000;
        currentParsedLevel = lv;
        $('#inp-target-lv').value = lv;
        runPvpSim({ keepTarget: false });
      };
    });
  }

  function populateSpeciesList() {
    speciesByName.clear();
    speciesById.clear();
    const dl = $('#dl-species');
    if (!dl) return;
    dl.innerHTML = state.species.map((s) => {
      speciesByName.set(s.nome.toLowerCase(), s);
      speciesById.set(Number(s.id), s);
      return `<option value="${esc(s.nome)}"></option>`;
    }).join('');
  }

  function resolveSpeciesIdFromInput() {
    const raw = String($('#inp-species')?.value || '').trim();
    if (!raw) return 0;
    const asNum = Number(raw.replace('#', ''));
    if (speciesById.has(asNum)) return asNum;
    const exact = speciesByName.get(raw.toLowerCase());
    if (exact) return exact.id;
    const partial = state.species.find((s) => s.nome.toLowerCase().includes(raw.toLowerCase()));
    return partial ? partial.id : 0;
  }

  async function runPvpSim({ keepTarget = false } = {}) {
    const speciesId = resolveSpeciesIdFromInput();
    if (!speciesId) {
      $('#calc-result').innerHTML = '<span class="muted">Escolha uma espécie, clique num Pokémon do seu time acima ou cole uma ficha.</span>';
      return;
    }
    const sel = $('#sel-target-evo');
    const targetSpeciesId = keepTarget && sel?.value ? Number(sel.value) : 0;
    const body = {
      mode: 'pvp-sim',
      speciesId,
      targetSpeciesId: targetSpeciesId || undefined,
      targetLevel: Number($('#inp-target-lv').value) || 3000,
      potencia: Number($('#sel-pot').value) || 1,
      quality: Number($('#inp-qual').value) || 1.0,
      shiny: $('#chk-shiny').checked,
      comZmove: $('#chk-zmove').checked,
      ivs: {
        hp: Number($('#iv-hp').value) || 20,
        atk: Number($('#iv-atk').value) || 20,
        def: Number($('#iv-def').value) || 20,
        spAtk: Number($('#iv-spa').value) || 20,
        spDef: Number($('#iv-spd').value) || 20,
        speed: Number($('#iv-spe').value) || 20,
      },
      refino: {
        hp: Number($('#ref-hp').value) || 0,
        atk: Number($('#ref-atk').value) || 0,
        def: Number($('#ref-def').value) || 0,
        spAtk: Number($('#ref-spa').value) || 0,
        spDef: Number($('#ref-spd').value) || 0,
        speed: 0,
      },
    };
    const r = await api.calc(body);
    if (!r?.ok || !r.sim) {
      $('#calc-result').innerHTML = `<span class="muted">${esc(r?.error || 'Erro ao calcular.')}</span>`;
      return;
    }
    lastSim = r.sim;
    if (sel && Array.isArray(r.evolutions)) {
      sel.innerHTML = r.evolutions.map((e) => {
        const tag = e.isMega ? ' [Mega]' : (e.isSelf ? ' (Atual)' : '');
        const ico = Number(e.alc) > 1 ? `${e.alc}🏹` : '1🗡️';
        return `<option value="${e.id}" ${Number(e.id) === Number(r.sim.targetSpeciesId) ? 'selected' : ''}>${esc(e.nome)}${tag} · ${ico}</option>`;
      }).join('');
    }

    const s = r.sim;
    const alcIco = Number(s.alc) > 1 ? `${s.alc}🏹` : '1🗡️';
    const spUrl = spriteUrl(s.targetSpeciesId);
    const evoRows = (r.allTargets || []).length > 1
      ? `<table class="evo-table">
          <thead><tr><th>Forma (clique p/ simular)</th><th>Alc.</th><th class="num">Poder PvP</th><th class="num">c/ Z-Move</th></tr></thead>
          <tbody>${r.allTargets.map((t) => `
            <tr class="${t.id === s.targetSpeciesId ? 'selected' : ''}" data-evo-row="${t.id}">
              <td>${esc(t.nome)}${t.isMega ? ' ★' : ''}</td>
              <td>${t.alc > 1 ? `${t.alc}🏹` : '1🗡️'}</td>
              <td class="num">${fmtNum(t.poderSemZMove)}</td>
              <td class="num">${fmtNum(t.poderComZMove)}</td>
            </tr>
          `).join('')}</tbody>
        </table>`
      : '';
    const warns = s.ivLoss?.warnings?.length
      ? `<div style="margin-top:7px; font-size:11px; color:var(--gold-bright);">⚠ ${esc(s.ivLoss.warnings.join(' · '))}</div>`
      : '';
    const costTxt = s.evolutionCost?.summaryText
      ? `<div class="muted" style="margin-top:4px; font-size:11px;">Custo Evolução: ${esc(s.evolutionCost.summaryText)}</div>`
      : '';

    const outEl = $('#calc-result');
    outEl.innerHTML = `
      <div class="calc-hero">
        ${spUrl ? `<img class="pk-sprite lg" data-pk-img src="${esc(spUrl)}" alt="" loading="lazy">` : ''}
        <div style="flex:1;min-width:0;">
          <div class="list-row-title" style="justify-content:space-between;">
            <span>${esc(s.targetName)} · Nv ${fmtNum(s.targetLevel)} <span class="muted">(N=${s.nivelEfetivo})</span></span>
            <span class="badge ok">${alcIco}</span>
          </div>
          <div style="display:flex;align-items:baseline;gap:8px;margin-top:2px;flex-wrap:wrap;">
            <span class="calc-hero-pwr">${fmtNum(s.poderAtivo)}</span>
            <span>${renderTypePills(s.tipos)}</span>
          </div>
          <div class="muted" style="font-size:11px;">Sem Z-Move: <strong>${fmtNum(s.poderSemZMove)}</strong> · Com Z-Move: <strong>${fmtNum(s.poderComZMove)}</strong></div>
        </div>
      </div>
      <div class="calc-stats-mini">
        <div class="cstat"><span>HP Comb.</span><strong>${fmtNum(s.stats.hpCombate)}</strong></div>
        <div class="cstat"><span>ATK</span><strong>${fmtNum(s.stats.atk)}</strong></div>
        <div class="cstat"><span>SP.ATK</span><strong>${fmtNum(s.stats.spAtk)}</strong></div>
        <div class="cstat"><span>DEF</span><strong>${fmtNum(s.stats.def)}</strong></div>
        <div class="cstat"><span>SP.DEF</span><strong>${fmtNum(s.stats.spDef)}</strong></div>
        <div class="cstat"><span>SPD</span><strong>${fmtNum(s.stats.speed)}</strong></div>
      </div>
      ${warns}${costTxt}${evoRows}
    `;
    bindSpriteFallbacks(outEl);
    outEl.querySelectorAll('[data-evo-row]').forEach((trRow) => {
      trRow.onclick = () => {
        if (sel) {
          sel.value = trRow.dataset.evoRow;
          runPvpSim({ keepTarget: true });
        }
      };
    });
  }

  function renderCompareAB() {
    const box = $('#calc-compare');
    if (!box) return;
    if (!pinA && !pinB) { box.style.display = 'none'; return; }
    box.style.display = 'block';
    const fmtPin = (label, p) => p
      ? `<div><strong>${label}:</strong> ${esc(p.targetName)} Nv ${fmtNum(p.targetLevel)} (${p.alc > 1 ? `${p.alc}🏹` : '1🗡️'}) → <strong>${fmtNum(p.poderAtivo)}</strong></div>`
      : `<div class="muted">${label}: clique em Fixar ${label}</div>`;
    let diffTxt = '';
    if (pinA && pinB) {
      const diff = pinB.poderAtivo - pinA.poderAtivo;
      const pct = pinA.poderAtivo > 0 ? ((diff / pinA.poderAtivo) * 100).toFixed(1) : '0.0';
      diffTxt = `<div style="margin-top:5px; color:${diff >= 0 ? 'var(--green-bright)' : 'var(--red-bright)'}; font-weight:700;">B vs A: ${diff >= 0 ? '+' : ''}${fmtNum(diff)} (${diff >= 0 ? '+' : ''}${pct}%)</div>`;
    }
    box.innerHTML = `${fmtPin('A', pinA)}${fmtPin('B', pinB)}${diffTxt}`;
  }

  async function runXpEta() {
    const r = await api.calc({
      mode: 'xp-eta',
      currentLevel: Number($('#xp-cur-lv').value) || 1,
      targetLevel: Number($('#xp-tgt-lv').value) || 100,
      xpRateText: $('#xp-rate').value,
      eventBonusPct: Number($('#xp-ev-pct').value) || 0,
      eventRemainingHours: $('#xp-ev-hrs').value,
      simEventBonusPct: $('#xp-sim-pct').value,
    });
    const out = $('#xp-result');
    if (!r?.ok || !r.result) {
      out.innerHTML = `<span class="muted">${esc(r?.error || 'Preencha os campos acima.')}</span>`;
      return;
    }
    const d = r.result;
    const split = d.eventSplit
      ? `<div class="muted" style="margin-top:4px;">Ao fim do evento: Nv <strong>${fmtNum(d.eventSplit.levelAtEventEnd)}</strong> · Tempo real total: <strong>${fmtDur(d.eventSplit.totalRealHours)}</strong></div>`
      : '';
    out.innerHTML = `
      <div class="calc-hero-pwr">${fmtDur(d.constantHours)}</div>
      <div class="muted" style="font-size:11px; margin-top:3px;">Faltam <strong>${fmtNum(d.xpMissing)}</strong> XP · Ritmo efetivo: <strong>${fmtNum(d.effectiveXpPerHour)}/h</strong></div>
      ${split}
    `;
  }

  // ── Render Aba Mini-PC & Celular ──────────────────────────────────────────
  function renderMiniPc() {
    const lan = state.lan;
    if (!lan) return;

    const online = !!lan.remoteMiniOnline;
    const badge = $('#mini-online-badge');
    if (badge) {
      badge.textContent = online ? 'Online' : 'Offline';
      badge.className = `badge ${online ? 'ok' : 'warn'}`;
    }
    $('#mini-status-sub').textContent = online
      ? `${lan.remoteMiniState?.hostname || 'Mini-PC'} · sincronizado às ${fmtHora(lan.remoteMiniLastSyncAt)}`
      : (lan.remoteMiniConfig?.endpoint ? `Sem resposta em ${lan.remoteMiniConfig.endpoint}` : 'Configure IP e token do Mini-PC abaixo');

    const mRow = $('#mini-metrics-row');
    if (mRow && online && lan.remoteMiniState) {
      const m = lan.remoteMiniState;
      mRow.style.display = 'flex';
      mRow.innerHTML = `
        <span class="badge">App ${fmtNum(m.ramMb)} MB</span>
        <span class="badge">RAM ${fmtNum(m.sysRamUsedMb)}/${fmtNum(m.sysRamTotalMb)} MB</span>
        <span class="badge">CPU ${m.sysCpuPct ?? m.cpuPct ?? 0}%</span>
        ${m.tempC != null ? `<span class="badge ${m.tempC >= 75 ? 'warn' : 'ok'}">${m.tempC}°C</span>` : ''}
      `;
    } else if (mRow) {
      mRow.style.display = 'none';
    }

    const accHost = $('#mini-accounts-list');
    if (accHost) {
      accHost.innerHTML = state.accounts.map((a) => {
        const f = a.farm || {};
        let whereTxt = 'Desconectada';
        let cls = '';
        let detailTxt = f.statusDetail || '';
        if (a.connected) {
          whereTxt = f.farmConfirmed ? 'Neste PC · Farm OK' : 'Neste PC';
          cls = f.farmConfirmed ? 'ok' : 'warn';
        } else if (a.onMini) {
          if (f.farmState === 'no_login') {
            whereTxt = 'Mini-PC · SEM LOGIN!';
            cls = 'err';
          } else if (f.farmState === 'stalled') {
            whereTxt = 'Mini-PC · SEM ABATES!';
            cls = 'err';
          } else if (f.farmConfirmed) {
            whereTxt = 'Mini-PC · Farm Confirmado';
            cls = 'ok';
          } else {
            whereTxt = 'Mini-PC · Confirmando...';
            cls = 'warn';
          }
        }
        return `
          <div class="list-row">
            <div class="list-row-main">
              <div class="list-row-title">
                <span>${esc(a.label)}</span>
                <span class="badge ${cls}">${esc(whereTxt)}</span>
              </div>
              ${detailTxt ? `<div class="list-row-sub">${esc(detailTxt)}</div>` : ''}
            </div>
            <div class="btn-row">
              ${online && !a.onMini ? `<button class="btn sm primary" data-msend="${a.id}">Enviar p/ Mini</button>` : ''}
              ${online && a.onMini ? `<button class="btn sm ghost" data-mrel="${a.id}" title="Recarregar no Mini-PC">↻</button>` : ''}
              ${a.onMini ? `<button class="btn sm ghost" data-mpull="${a.id}">Trazer p/ PC</button>` : ''}
            </div>
          </div>
        `;
      }).join('');
      accHost.querySelectorAll('[data-msend]').forEach((b) => {
        b.onclick = async () => {
          const r = await api.sendAccountToMini(b.dataset.msend);
          toast(r?.ok ? `${b.dataset.msend.toUpperCase()} enviada ao Mini-PC!` : (r?.error || 'Falha ao enviar'));
        };
      });
      accHost.querySelectorAll('[data-mpull]').forEach((b) => {
        b.onclick = async () => {
          const r = await api.pullAccountFromMini(b.dataset.mpull);
          toast(r?.ok ? `${b.dataset.mpull.toUpperCase()} trazida para este PC!` : (r?.error || 'Falha'));
        };
      });
      accHost.querySelectorAll('[data-mrel]').forEach((b) => {
        b.onclick = async () => {
          const r = await api.reloadMiniAccount(b.dataset.mrel);
          toast(r?.ok ? `${b.dataset.mrel.toUpperCase()} recarregada no Mini-PC` : (r?.error || 'Falha'));
        };
      });
    }

    if (document.activeElement !== $('#inp-mini-ep')) $('#inp-mini-ep').value = lan.remoteMiniConfig?.endpoint || '';
    if (document.activeElement !== $('#inp-mini-tok')) $('#inp-mini-tok').value = lan.remoteMiniConfig?.token || '';

    const btnLan = $('#btn-lan-toggle');
    if (btnLan) {
      btnLan.textContent = lan.enabled ? (lan.listening ? 'ON' : 'ERRO') : 'OFF';
      btnLan.classList.toggle('on', !!lan.enabled && !!lan.listening);
    }
    if (document.activeElement !== $('#inp-lan-port')) $('#inp-lan-port').value = lan.port || 4789;
    $('#inp-lan-tok').value = lan.token || '';

    const urls = lan.mobileUrls || {};
    const urlRows = [];
    if (urls.remoteUrl) urlRows.push({ label: 'Tailscale', url: urls.remoteUrl });
    if (urls.localUrl) urlRows.push({ label: 'Wi-Fi Local', url: urls.localUrl });
    $('#lan-urls-box').innerHTML = lan.enabled && urlRows.length
      ? urlRows.map((u) => `
          <div class="url-row">
            <span title="${esc(u.url)}">${esc(u.label)}: ${esc(u.url)}</span>
            <button class="btn sm ghost" data-copy="${esc(u.url)}">Copiar</button>
          </div>
        `).join('')
      : '<div class="muted" style="font-size:11.5px;">Ative acima para abrir o painel móvel deste PC. (Em viagens, use o link direto do Mini-PC.)</div>';
    $('#lan-urls-box').querySelectorAll('[data-copy]').forEach((b) => {
      b.onclick = () => { api.copyText(b.dataset.copy); toast('Link copiado!'); };
    });
  }

  // ── Eventos, Atalhos de Teclado e Bindings ────────────────────────────────
  function bindEvents() {
    $('#btn-toggle-drawer').onclick = () => setDrawerOpen(!state.drawerOpen);
    $('#btn-wide-drawer').onclick = toggleDrawerWide;
    $('#btn-empty-panel').onclick = () => setDrawerOpen(true);

    $('#tb-chip-pvp').onclick = () => switchDrawerTab('pvp', true);
    $('#tb-chip-bonus').onclick = () => switchDrawerTab('bonus', true);
    $('#empty-card-pvp').onclick = () => switchDrawerTab('pvp', true);
    $('#empty-card-bonus').onclick = () => switchDrawerTab('bonus', true);

    const toggleVideo = async () => {
      const a = getActiveAccount();
      if (!a) return;
      if (!a.connected) {
        if (a.onMini) {
          const r = await api.pullAccountFromMini(a.id);
          toast(r?.ok ? `${a.label} trazida do Mini-PC!` : (r?.error || 'Falha ao trazer conta'));
        } else {
          api.connectAccount(a.id, { makeActive: true, videoMode: 'normal' });
        }
        return;
      }
      api.setVideoMode(a.id, a.videoMode === 'headless' ? 'normal' : 'headless');
    };
    $('#btn-video-mode').onclick = toggleVideo;
    $('#btn-empty-restore').onclick = async () => {
      const a = getActiveAccount();
      if (!a) return;
      if (!a.connected) {
        if (a.onMini) {
          const r = await api.pullAccountFromMini(a.id);
          toast(r?.ok ? `${a.label} trazida do Mini-PC!` : (r?.error || 'Falha ao trazer conta'));
        } else {
          api.connectAccount(a.id, { makeActive: true, videoMode: 'normal' });
        }
      } else {
        api.setVideoMode(a.id, 'normal');
      }
    };
    $('#btn-mute').onclick = () => api.toggleMute(state.activeAccountId);
    $('#btn-reload').onclick = () => api.reloadAccount(state.activeAccountId);
    $('#btn-kick-banner-back').onclick = () => {
      const vis = state.bonus?.kick?.visibleSlot;
      if (vis != null) api.bonusAction({ action: 'toggle-kick-view', slotIndex: vis });
    };

    document.querySelectorAll('.dtab').forEach((btn) => {
      btn.onclick = () => switchDrawerTab(btn.dataset.tab, false);
    });

    document.querySelectorAll('.lay-btn').forEach((b) => {
      b.onclick = () => api.setLayout(b.dataset.layout);
    });
    $('#btn-auto-zoom').onclick = () => api.setMultiZoom(!state.multiAutoZoom);

    // Atalhos rápidos: Alt+1..4 (contas), Alt+P (painel), Alt+H (oculto), Alt+W (estúdio largo)
    window.addEventListener('keydown', (ev) => {
      if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const k = ev.key.toLowerCase();
      if (k >= '1' && k <= '4') {
        ev.preventDefault();
        api.switchAccount(`c${k}`);
      } else if (k === 'p') {
        ev.preventDefault();
        setDrawerOpen(!state.drawerOpen);
      } else if (k === 'h') {
        ev.preventDefault();
        toggleVideo();
      } else if (k === 'w' && state.drawerOpen) {
        ev.preventDefault();
        toggleDrawerWide();
      }
    });

    // Bônus Twitch & Kick
    $('#btn-tw-auto').onclick = () => api.bonusAction({ action: 'toggle-auto-twitch' });
    $('#btn-tw-check').onclick = async () => {
      toast('Consultando saldos Twitch...');
      await api.bonusAction({ action: 'check-twitch' });
      toast('Saldos Twitch atualizados!');
    };
    $('#btn-tw-redeem').onclick = async () => {
      toast('Iniciando resgate Twitch...');
      const r = await api.bonusAction({ action: 'redeem-twitch', force: true });
      const done = (r?.summary || []).filter((x) => x.status === 'concluido' && x.bonus);
      if (done.length) {
        toast(`${done.length} bônus resgatado(s) com sucesso!`);
      } else {
        toast(r?.error || 'Nenhum bônus elegível para resgate agora.');
      }
    };
    $('#chk-lure-c1').onchange = (e) => api.bonusAction({ action: 'update-bonus-prefs', bonusPrefs: { secretLureOnlyC1: e.target.checked } });

    $('#btn-kk-auto').onclick = () => api.bonusAction({ action: 'toggle-auto-kick' });
    $('#btn-kk-start').onclick = async () => {
      toast('Buscando 2 parceiros AO VIVO na Kick...');
      const r = await api.bonusAction({ action: 'start-kick-c1' });
      toast(r?.ok ? 'Lives da Kick sincronizadas!' : (r?.error || 'Falha ao iniciar Kick.'));
    };
    $('#btn-kk-check').onclick = async () => {
      toast('Consultando pontos na Kick...');
      const r = await api.bonusAction({ action: 'check-kick-points' });
      const err = r?.state?.kick?.error || r?.state?.kick?.slots?.find((s) => s.error)?.error;
      toast(err || 'Pontos da Kick atualizados!');
    };
    $('#btn-kk-redeem').onclick = async () => {
      toast('Verificando e resgatando bônus Kick...');
      const r = await api.bonusAction({ action: 'redeem-kick-c1' });
      const done = (r?.results || []).filter((x) => x.status === 'concluido');
      if (done.length) toast(`Kick: ${done.map((x) => x.bonusName).join(' + ')} resgatado!`);
      else toast(r?.error || 'Saldo abaixo de 200 pts — acumulando automaticamente.');
    };
    $('#btn-kk-stop').onclick = async () => {
      await api.bonusAction({ action: 'close-kick-c1' });
      toast('Lives da Kick encerradas.');
    };
    $('#btn-kk-save-ch').onclick = () => {
      api.bonusAction({ action: 'update-bonus-prefs', kickManualChannels: [$('#inp-kk-ch1').value, $('#inp-kk-ch2').value] });
      toast('Canais fixos da Kick salvos!');
    };

    // Estúdio PvP (100% Manual)
    const doPvpSearch = async () => {
      toast('Sincronizando Tracker oficial...');
      await api.refreshPvpTracker($('#inp-pvp-nick').value);
      const st = await api.getPvpStudy();
      if (st) { state.pvpStudy = st; safeRender('pvpStudy', renderPvpStudy); }
    };
    $('#btn-pvp-refresh').onclick = doPvpSearch;
    $('#btn-pvp-search').onclick = doPvpSearch;

    $('#btn-pvp-top200').onclick = async () => {
      toast('Baixando formações do Top 200...');
      const r = await api.pvpStudyAction({ action: 'refresh-top200', force: true });
      if (r?.state) { state.pvpStudy = r.state; safeRender('pvpStudy', renderPvpStudy); }
      toast(r?.ok ? `Top 200 sincronizado (${fmtNum(r.total)} formações)!` : (r?.error || 'Erro ao baixar Top 200'));
    };

    $('#btn-pvp-heat').onclick = () => {
      showPvpHeat = !showPvpHeat;
      safeRender('pvpStudy', renderPvpStudy);
    };
    $('#btn-pvp-aoe').onclick = () => {
      showPvpAoe = !showPvpAoe;
      safeRender('pvpStudy', renderPvpStudy);
    };
    $('#btn-pvp-best').onclick = async () => {
      const best = state.pvpStudy?.candidates?.[0];
      if (!best) return toast('Aguarde o Tracker detectar seus 5 Pokémon.');
      selectedPvpMemberId = null;
      const r = await api.pvpStudyAction({ action: 'preview', casas: best.casas, name: best.name });
      if (r?.state) {
        state.pvpStudy = r.state;
        safeRender('pvpStudy', renderPvpStudy);
        toast(`Melhor layout (${best.name}) carregado na Arena!`);
      }
    };
    $('#btn-pvp-mirror').onclick = async () => {
      selectedPvpMemberId = null;
      const r = await api.pvpStudyAction({ action: 'mirror-preview' });
      if (r?.state) {
        state.pvpStudy = r.state;
        safeRender('pvpStudy', renderPvpStudy);
        toast('Tabuleiro espelhado (Esquerda ↔ Direita)!');
      }
    };
    $('#btn-pvp-reset').onclick = async () => {
      selectedPvpMemberId = null;
      const r = await api.pvpStudyAction({ action: 'reset-preview' });
      if (r?.state) {
        state.pvpStudy = r.state;
        safeRender('pvpStudy', renderPvpStudy);
        toast('Voltou para a formação Em Uso.');
      }
    };

    $('#btn-pvp-mark-active').onclick = async () => {
      const st = state.pvpStudy;
      if (!st?.members?.length) return toast('Aguarde o Tracker detectar seus 5 Pokémon.');
      const r = await api.pvpStudyAction({ action: 'mark-active', casas: st.previewCasas, name: st.previewName || 'Formação Manual' });
      if (r?.ok) {
        if (r.state) state.pvpStudy = r.state;
        safeRender('pvpStudy', renderPvpStudy);
        toast('Formação marcada Em Uso para rastrear Winrate real!');
      } else {
        toast(r?.error || 'Erro ao salvar formação.');
      }
    };

    $('#btn-pvp-copy-guide').onclick = () => {
      const members = state.pvpStudy?.members || [];
      if (!members.length) return toast('Nenhum Pokémon carregado.');
      const guide = members
        .map((m, i) => `${i + 1}. ${m.nome} (${m.alc > 1 ? `${m.alc}🏹` : '1🗡️'}) → Casa ${m.previewCasa} (${getPvpRowOfCasa(m.previewCasa)})`)
        .join('\n');
      api.copyText(guide);
      toast('Casas copiadas! Monte manualmente no jogo.');
    };

    $('#btn-rod-loss-dec').onclick = async () => {
      const cur = Number(state.pvpStudy?.rodizio?.lossesToSwitch) || 2;
      const r = await api.pvpStudyAction({ action: 'rodizio-set-config', lossesToSwitch: Math.max(1, cur - 1) });
      if (r?.state) { state.pvpStudy = r.state; safeRender('pvpStudy', renderPvpStudy); }
    };
    $('#btn-rod-loss-inc').onclick = async () => {
      const cur = Number(state.pvpStudy?.rodizio?.lossesToSwitch) || 2;
      const r = await api.pvpStudyAction({ action: 'rodizio-set-config', lossesToSwitch: Math.min(10, cur + 1) });
      if (r?.state) { state.pvpStudy = r.state; safeRender('pvpStudy', renderPvpStudy); }
    };

    $('#btn-pvp-copy-kit').onclick = () => {
      const st = state.pvpStudy;
      const members = st?.members || [];
      const slots = st?.rodizio?.slots || [];
      if (!members.length || !slots.length) return toast('Aguarde o carregamento das 5 Formações.');
      const lines = slots.map((sl) => {
        const mapTxt = members.map((m, i) => `${m.nome}: Casa ${sl.casasList[i]} (${getPvpRowOfCasa(sl.casasList[i])})`).join(' | ');
        const wrTxt = sl.wrPct != null ? `${sl.wrPct}% (${sl.wins}V/${sl.losses}D)` : 'Nova';
        return `[Formação ${sl.slot}${sl.isActive ? ' · EM CAMPO' : ''} · ${wrTxt} · Nota ${sl.tacticalScore}/100]\n${mapTxt}`;
      });
      api.copyText(lines.join('\n\n'));
      toast('Resumo das 5 Formações do Rodízio copiado!');
    };

    $('#btn-pvp-copy-prompt').onclick = async () => {
      const r = await api.pvpStudyAction({ action: 'copy-prompt' });
      toast(r?.ok ? `Prompt enxuto copiado (${r.length} chars)!` : 'Erro ao copiar prompt.');
    };

    $('#btn-pvp-import-json').onclick = async () => {
      const txt = $('#txt-pvp-json').value.trim();
      if (!txt) return toast('Cole o JSON de sugestão acima.');
      const r = await api.pvpStudyAction({ action: 'import-json', text: txt });
      if (r?.ok) {
        if (r.state) state.pvpStudy = r.state;
        safeRender('pvpStudy', renderPvpStudy);
        $('#txt-pvp-json').value = '';
        toast('Sugestão carregada na Arena (prévia manual)!');
      } else {
        toast(r?.error || 'JSON inválido.');
      }
    };

    $('#btn-pvp-add-learning').onclick = async () => {
      const inp = $('#inp-pvp-learning');
      const txt = inp.value.trim();
      if (!txt) return;
      const r = await api.pvpStudyAction({ action: 'add-learning', text: txt });
      if (r?.ok) {
        if (r.state) state.pvpStudy = r.state;
        safeRender('pvpStudy', renderPvpStudy);
        inp.value = '';
        toast('Descoberta salva na memória compartilhada!');
      }
    };

    // Calculadora PvP & XP
    $('#txt-ficha').addEventListener('input', async () => {
      const txt = $('#txt-ficha').value.trim();
      if (txt.length < 25) return;
      const r = await api.calc({ mode: 'parse-ficha', fichaText: txt });
      if (!r?.ok || !r.parsed) return;
      const p = r.parsed;
      const sp = speciesById.get(Number(p.speciesId));
      if (sp) $('#inp-species').value = sp.nome;
      currentParsedLevel = Number(p.level) || 3000;
      $('#inp-target-lv').value = currentParsedLevel;
      $('#sel-pot').value = String(p.potencia || 1);
      $('#inp-qual').value = Number(p.quality || 1).toFixed(3);
      $('#chk-shiny').checked = !!p.shiny;
      $('#chk-zmove').checked = !!p.comZmove;
      if (p.ivs) {
        $('#iv-hp').value = p.ivs.hp; $('#iv-atk').value = p.ivs.atk; $('#iv-def').value = p.ivs.def;
        $('#iv-spa').value = p.ivs.spAtk; $('#iv-spd').value = p.ivs.spDef; $('#iv-spe').value = p.ivs.speed;
      }
      if (p.refino) {
        $('#ref-hp').value = p.refino.hp || 0; $('#ref-atk').value = p.refino.atk || 0; $('#ref-def').value = p.refino.def || 0;
        $('#ref-spa').value = p.refino.spAtk || 0; $('#ref-spd').value = p.refino.spDef || 0;
      }
      runPvpSim({ keepTarget: false });
    });

    $('#inp-species').addEventListener('change', () => runPvpSim({ keepTarget: false }));
    $('#sel-target-evo').addEventListener('change', () => runPvpSim({ keepTarget: true }));
    ['#inp-target-lv', '#sel-pot', '#inp-qual', '#chk-shiny', '#chk-zmove', '#iv-hp', '#iv-atk', '#iv-def', '#iv-spa', '#iv-spd', '#iv-spe', '#ref-hp', '#ref-atk', '#ref-def', '#ref-spa', '#ref-spd']
      .forEach((sel) => $(sel)?.addEventListener('change', () => runPvpSim({ keepTarget: true })));

    document.querySelectorAll('.chip[data-lv]').forEach((ch) => {
      ch.onclick = () => {
        const val = ch.dataset.lv === 'atual' ? currentParsedLevel : Number(ch.dataset.lv);
        $('#inp-target-lv').value = val;
        runPvpSim({ keepTarget: true });
      };
    });

    $('#btn-pin-a').onclick = () => { if (lastSim) { pinA = { ...lastSim }; renderCompareAB(); } };
    $('#btn-pin-b').onclick = () => { if (lastSim) { pinB = { ...lastSim }; renderCompareAB(); } };
    $('#btn-xp-calc').onclick = runXpEta;

    // Mini-PC & LAN
    const btnSendAllMini = $('#btn-mini-send-all');
    if (btnSendAllMini) {
      btnSendAllMini.onclick = async () => {
        btnSendAllMini.disabled = true;
        toast('Enviando C1–C4 ao Mini-PC (sem colisão de sessão)...');
        const r = await api.sendAllAccountsToMini();
        btnSendAllMini.disabled = false;
        toast(r?.ok ? `C1–C4 enviadas ao Mini-PC (${r.sent}/4)! Aguardando confirmação de abates...` : (r?.error || 'Falha ao enviar p/ Mini-PC'));
      };
    }
    const btnRefreshMiniNow = $('#btn-mini-refresh-now');
    if (btnRefreshMiniNow) {
      btnRefreshMiniNow.onclick = () => api.syncMini();
    }
    $('#btn-mini-save').onclick = async () => {
      await api.setRemoteMini({ endpoint: $('#inp-mini-ep').value, token: $('#inp-mini-tok').value });
      toast('Mini-PC sincronizado!');
    };
    $('#btn-mini-sync').onclick = () => api.syncMini();
    $('#btn-lan-toggle').onclick = () => api.setLanConfig({ enabled: !state.lan?.enabled, port: Number($('#inp-lan-port').value) || 4789 });
    $('#btn-lan-copy-tok').onclick = () => { api.copyText($('#inp-lan-tok').value); toast('Token copiado!'); };
    $('#btn-lan-regen').onclick = () => { api.setLanConfig({ regenerateToken: true }); toast('Novo token gerado!'); };
    $('#btn-clear-cache').onclick = async () => { await api.clearCache(); toast('Cache HTTP limpo!'); };

    window.addEventListener('resize', syncStageBounds);
  }

  function safeRender(name, fn) {
    try {
      fn();
    } catch (e) {
      console.error(`[PokéDeck UI] Erro em ${name}:`, e);
      window.__pokeDeckUiErrors = window.__pokeDeckUiErrors || [];
      window.__pokeDeckUiErrors.push(`${name}: ${e?.message || e}`);
    }
  }

  async function init() {
    window.__pokeDeckUiErrors = [];
    window.addEventListener('error', (ev) => {
      window.__pokeDeckUiErrors.push(String(ev?.message || 'error'));
    });

    bindEvents();

    // Registra TODOS os listeners IPC ANTES dos renders iniciais
    api.onAccountsState((s) => {
      if (!s) return;
      state.activeAccountId = s.activeAccountId || state.activeAccountId;
      if (s.viewLayout) state.viewLayout = s.viewLayout;
      if (typeof s.multiAutoZoom === 'boolean') state.multiAutoZoom = s.multiAutoZoom;
      state.accounts = s.accounts || state.accounts;
      safeRender('topbar', renderTopbarAndStage);
      safeRender('minipc', renderMiniPc);
    });
    api.onBonusState((b) => {
      state.bonus = b;
      safeRender('bonus', renderBonus);
      safeRender('topbar', renderTopbarAndStage);
    });
    api.onPvpTracker((tr) => {
      state.pvpTracker = tr;
      safeRender('pvpTracker', renderPvpTracker);
      safeRender('topbar', renderTopbarAndStage);
    });
    api.onPvpStudy((st) => {
      state.pvpStudy = st;
      safeRender('pvpStudy', renderPvpStudy);
    });
    api.onLanState((l) => {
      state.lan = l;
      safeRender('minipc', renderMiniPc);
    });
    api.onMetrics((m) => {
      if (m && !document.hidden) $('#ram-pill').textContent = `${fmtNum(m.ramMb)} MB`;
    });
    api.onRequestBounds(() => syncStageBounds());

    const data = await api.getInit();
    state.activeAccountId = data.activeAccountId || 'c1';
    state.viewLayout = data.viewLayout || '1';
    state.multiAutoZoom = data.multiAutoZoom !== false;
    state.accounts = data.accounts || [];
    state.bonus = data.bonus || null;
    state.pvpTracker = data.pvpTracker || null;
    state.pvpStudy = data.pvpStudy || null;
    state.lan = data.lan || null;
    state.species = data.species || [];

    safeRender('species', populateSpeciesList);
    setDrawerOpen(!!data.uiSidebarOpen);
    safeRender('topbar', renderTopbarAndStage);
    safeRender('bonus', renderBonus);
    safeRender('pvpTracker', renderPvpTracker);
    safeRender('pvpStudy', renderPvpStudy);
    safeRender('minipc', renderMiniPc);
    if (data.metrics) $('#ram-pill').textContent = `${fmtNum(data.metrics.ramMb)} MB`;
    syncStageBounds();
  }

  init();
})();
