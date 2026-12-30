'use strict';

(() => {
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
  const fmtHora = (ts) => (ts ? new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '--');
  const fmtAgo = (ts) => {
    if (!ts) return 'sem carga';
    const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (sec < 60) return `há ${sec}s`;
    if (sec < 3600) return `há ${Math.round(sec / 60)}m`;
    return `há ${(sec / 3600).toFixed(1)}h`;
  };
  const fmtDur = (h) => {
    const v = Number(h);
    if (!Number.isFinite(v)) return '--';
    if (v <= 0) return 'Alcançado';
    if (v < 1) return `${Math.max(1, Math.round(v * 60))} min`;
    if (v < 24) return `${Math.floor(v)}h ${Math.round((v - Math.floor(v)) * 60)}m`;
    return `${Math.floor(v / 24)}d ${Math.round(v % 24)}h`;
  };

  let token = localStorage.getItem('pokedeck_mobile_token') || '';
  let state = null;
  let pollTimer = null;
  let currentPollMs = 8000;
  let toastTimer = null;
  let pastedIvs = null;
  let pastedRefino = null;

  // Rastreador de confirmação real após tocar em "Devolver p/ Mini-PC"
  let pendingReturn = null; // { accIds: ['c1'], startedAt: number, confirmedAt: number }

  function setPollingRate(ms) {
    if (pollTimer && currentPollMs === ms) return;
    if (pollTimer) clearInterval(pollTimer);
    currentPollMs = ms;
    pollTimer = setInterval(refreshState, ms);
  }

  function startReturnTracking(accIds) {
    pendingReturn = {
      accIds: Array.isArray(accIds) ? accIds : [accIds],
      startedAt: Date.now(),
      confirmedAt: 0,
    };
    setPollingRate(3000);
    renderReturnBanner();
  }

  function toast(msg) {
    const el = $('#m-toast');
    el.textContent = String(msg || '');
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  async function apiFetch(route, method = 'GET', body = null) {
    const headers = { 'x-hub-token': token };
    const opts = { method, headers };
    if (body !== null && method !== 'GET') {
      headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    try {
      const r = await fetch(route, opts);
      if (r.status === 401) {
        showAuth('Token inválido ou expirado.');
        return null;
      }
      return r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
    } catch (err) {
      return { ok: false, networkOffline: true, error: 'Sem resposta do Mini-PC (verifique o Tailscale no celular).' };
    }
  }

  function showAuth(msg = '') {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    $('#app-shell').style.display = 'none';
    $('#auth-screen').style.display = 'flex';
    $('#auth-err').textContent = msg;
  }

  function showApp() {
    $('#auth-screen').style.display = 'none';
    $('#app-shell').style.display = 'flex';
    if (!pollTimer) setPollingRate(8000);
  }

  function renderReturnBanner() {
    const banner = $('#return-banner');
    if (!banner) return;
    if (!pendingReturn || !state) {
      banner.style.display = 'none';
      return;
    }
    const now = Date.now();
    const accs = (state.accounts || []).filter((a) => pendingReturn.accIds.includes(a.id));
    const allConfirmed = accs.length > 0 && accs.every((a) => a.connected && a.farm?.farmConfirmed);
    const labelStr = pendingReturn.accIds.map((x) => x.toUpperCase()).join(', ');

    if (allConfirmed) {
      if (!pendingReturn.confirmedAt) pendingReturn.confirmedAt = now;
      if (now - pendingReturn.confirmedAt > 25_000) {
        pendingReturn = null;
        setPollingRate(8000);
        banner.style.display = 'none';
        return;
      }
      banner.style.display = 'block';
      banner.className = 'ret-banner ok';
      banner.textContent = `Farm de ${labelStr} CONFIRMADO no Mini-PC (+abates reais verificados)! Pode fechar ou bloquear o celular tranquilo.`;
      return;
    }

    const elapsedSec = Math.round((now - pendingReturn.startedAt) / 1000);
    if (elapsedSec > 90) {
      pendingReturn = null;
      setPollingRate(8000);
      banner.style.display = 'none';
      return;
    }

    banner.style.display = 'block';
    if (elapsedSec >= 45) {
      banner.className = 'ret-banner err';
      banner.textContent = `Atenção (${elapsedSec}s): ${labelStr} abriu no Mini-PC mas ainda não registrou abates. Confira se fechou a aba do jogo no celular ou toque em "Ver Tela"!`;
    } else {
      banner.className = 'ret-banner';
      banner.textContent = `Confirmando retomada de ${labelStr} no Mini-PC (${elapsedSec}s)... Feche a aba do PokeIdle no celular e aguarde o 1º abate!`;
    }
  }

  function buildLootPillsHtml(f) {
    const pills = [];
    if (f.xpPerHour > 0) pills.push(`<span class="kpi-pill">${fmtCompact(f.xpPerHour)} XP/h</span>`);
    if (f.killsPerMin > 0) pills.push(`<span class="kpi-pill">${f.killsPerMin}/min</span>`);
    if (f.sessionGoldDelta > 0) pills.push(`<span class="kpi-pill">+${fmtCompact(f.sessionGoldDelta)} gold</span>`);
    if (f.shinies > 0) pills.push(`<span class="kpi-pill loot">✨ ${f.shinies} Shiny</span>`);
    const l = f.loot;
    if (l) {
      if (l.bossTokens > 0) pills.push(`<span class="kpi-pill loot">${l.bossTokens} Boss Token</span>`);
      if (l.fragBicicleta > 0) pills.push(`<span class="kpi-pill loot">${l.fragBicicleta} Frag. Bike</span>`);
      if (l.fragChave > 0) pills.push(`<span class="kpi-pill loot">${l.fragChave} Frag. Chave</span>`);
      if (l.fragShiny > 0) pills.push(`<span class="kpi-pill loot">${l.fragShiny} Frag. Shiny</span>`);
      if (l.fragMega > 0) pills.push(`<span class="kpi-pill loot">${l.fragMega} Frag. Mega</span>`);
      if (l.tmPecaAoe > 0) pills.push(`<span class="kpi-pill loot">${l.tmPecaAoe} Peça AoE</span>`);
      if (l.tmPeca > 0) pills.push(`<span class="kpi-pill loot">${l.tmPeca} Peça TM</span>`);
      if (l.ossoSacrificio > 0) pills.push(`<span class="kpi-pill loot">${l.ossoSacrificio} Osso</span>`);
    }
    return pills.length ? `<div class="kpi-pills">${pills.join('')}</div>` : '';
  }

  function render() {
    if (!state) return;
    const mini = state.mini || {};
    const confirmedTotal = (state.accounts || []).filter((a) => a.connected && a.farm?.farmConfirmed).length;
    $('#m-host-sub').textContent = `${mini.hostname || 'Mini-PC'} · ${confirmedTotal}/4 c/ Farm Confirmado · às ${fmtHora(state.updatedAt)}`;

    // Mini-PC health card
    const temp = mini.tempC != null ? ` · ${mini.tempC}°C` : '';
    const avail = mini.sysRamAvailMb || Math.max(0, (mini.sysRamTotalMb || 0) - (mini.sysRamUsedMb || 0));
    $('#mini-health-card').innerHTML = `
      <div class="card-row">
        <strong>${esc(mini.hostname || 'Mini-PC')}</strong>
        <span class="badge ${mini.online ? 'ok' : 'err'}">${mini.online ? 'Mini-PC Online' : 'Mini-PC Indisponível'}</span>
      </div>
      <div class="muted sm">App ${fmtNum(mini.ramMb)} MB · Livre ${fmtNum(avail)} MB · CPU ${mini.cpuPct || 0}%${temp}</div>
    `;

    renderReturnBanner();

    // Accounts C1–C4 (com confirmação REAL de abates/XP + botão Pausar p/ Jogar no Celular!)
    $('#m-accounts-list').innerHTML = (state.accounts || []).map((a) => {
      const f = a.farm || {};
      let badgeCls = '';
      let badgeTxt = 'Pausada / Offline';
      let cardCls = '';
      if (a.loadError || f.farmState === 'error') {
        badgeCls = 'err';
        badgeTxt = 'Erro de Rede';
        cardCls = 'err-border';
      } else if (a.connected) {
        const hostLbl = a.onMini ? 'Mini-PC' : 'PC';
        if (f.farmState === 'no_login') {
          badgeCls = 'err';
          badgeTxt = `${hostLbl} · SEM LOGIN!`;
          cardCls = 'err-border';
        } else if (f.farmState === 'stalled') {
          badgeCls = f.everFarmedThisRun ? 'warn' : 'err';
          badgeTxt = f.everFarmedThisRun ? 'Pausada / No Celular' : `${hostLbl} · SEM ABATES!`;
          if (!f.everFarmedThisRun) cardCls = 'err-border';
        } else if (f.farmConfirmed) {
          badgeCls = 'ok';
          badgeTxt = `${hostLbl} · Farm Confirmado`;
          cardCls = 'ok-border';
        } else {
          badgeCls = 'warn';
          badgeTxt = a.loading ? 'Carregando...' : `${hostLbl} · Aguardando 1º abate`;
        }
      }
      const nickTag = f.nick ? ` · @${f.nick}` : '';
      const sub = a.loadError
        ? a.loadError
        : (a.connected ? (f.statusDetail || `Aberta ${fmtAgo(a.lastLoadedAt || a.connectedAt)}`) : (f.statusDetail || 'Pausada para você jogar ou aguardando comando'));
      const pillsHtml = a.connected ? buildLootPillsHtml(f) : '';
      return `
        <div class="card ${cardCls}">
          <div class="card-row">
            <strong>${esc(a.label)}${esc(nickTag)}</strong>
            <span class="badge ${badgeCls}">${esc(badgeTxt)}</span>
          </div>
          <div class="muted sm">${esc(sub)}</div>
          ${pillsHtml}
          <div class="btn-row">
            <button class="btn sm primary" data-act="return-to-mini" data-acc="${a.id}">Devolver p/ Mini-PC</button>
            ${a.connected ? `<button class="btn sm warn" data-act="disconnect-account" data-acc="${a.id}">Pausar p/ Jogar</button>` : ''}
          </div>
          ${a.connected ? `
            <div class="btn-row">
              <button class="btn sm" data-act="peek-snapshot" data-acc="${a.id}">Ver Tela</button>
              <button class="btn sm" data-act="reload-account" data-acc="${a.id}">↻ Recarregar</button>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');

    $('#m-accounts-list').querySelectorAll('[data-act]').forEach((btn) => {
      btn.onclick = async () => {
        const action = btn.dataset.act;
        const accountId = btn.dataset.acc;
        if (action === 'peek-snapshot') {
          toast(`Capturando tela real de ${accountId.toUpperCase()}...`);
          const r = await apiFetch('/api/mobile/action', 'POST', { action, accountId });
          if (r?.ok && r.dataUrl) {
            $('#snap-title').textContent = `${accountId.toUpperCase()} · ${fmtHora(r.capturedAt)}`;
            $('#snap-img').src = r.dataUrl;
            $('#snap-modal').style.display = 'flex';
          } else {
            toast(r?.error || 'Não foi possível capturar a tela.');
          }
          return;
        }
        if (action === 'return-to-mini') {
          startReturnTracking([accountId]);
        }
        btn.disabled = true;
        const r = await apiFetch('/api/mobile/action', 'POST', { action, accountId });
        btn.disabled = false;
        if (r?.state) { state = r.state; render(); }
        toast(r?.message || r?.error || 'Ação concluída');
      };
    });

    // Twitch card (C1–C4)
    const tw = state.twitch || {};
    const coord = tw.coordinator || {};
    const coordTxt = coord.pcHandlingTwitch
      ? 'PC Principal cuidando do popout Twitch (0 RAM no Mini-PC)'
      : 'Modo Autônomo Ativo: Mini-PC resgatando Twitch C1–C4 sozinho';
    const twAccs = ['c1', 'c2', 'c3', 'c4'].map((id) => tw.accounts?.[id]).filter(Boolean);
    $('#m-twitch-card').innerHTML = `
      <div class="card-row">
        <h3>Twitch · C1–C4</h3>
        <button id="btn-m-tw-auto" class="btn sm ${tw.autoEnabled ? 'on' : ''}">${tw.autoEnabled ? 'AUTO ON' : 'AUTO OFF'}</button>
      </div>
      <div class="muted sm">${esc(tw.error || (tw.redeeming ? (tw.progressText || 'Resgatando...') : `${coordTxt}${tw.lastCheckAt ? ` · às ${fmtHora(tw.lastCheckAt)}` : ''}`))}</div>
      <div class="btn-row">
        <button id="btn-m-tw-check" class="btn sm">Ver Saldos</button>
        <button id="btn-m-tw-redeem" class="btn sm primary">Resgatar Agora</button>
      </div>
      ${twAccs.map((t) => {
        const best = t.eligibleChannels?.[0];
        const ng = t.nextGoal;
        let stTxt = `${fmtNum(t.totalPoints)} pts`;
        if (t.error) stTxt = t.error;
        else if (t.readyNow && best) stTxt = `Pronto: #${best.canal} (${fmtNum(best.saldo)})`;
        else if (t.cooldownMinLeft > 0) stTxt = `Bônus ativo (${t.cooldownMinLeft}m rest.)`;
        else if (ng) stTxt = `#${ng.canal}: ${fmtNum(ng.saldo)}/${fmtNum(ng.targetCost)}`;
        return `<div class="row-item"><span><strong>${esc(t.accountId.toUpperCase())}</strong> ${t.login ? `@${esc(t.login)}` : ''}</span><span class="muted">${esc(stTxt)}</span></div>`;
      }).join('')}
    `;
    $('#btn-m-tw-auto').onclick = async () => { const r = await apiFetch('/api/mobile/action', 'POST', { action: 'twitch-toggle-auto' }); if (r?.state) { state = r.state; render(); } toast(r?.message || 'Atualizado'); };
    $('#btn-m-tw-check').onclick = async () => { toast('Consultando saldos GQL...'); const r = await apiFetch('/api/mobile/action', 'POST', { action: 'twitch-check' }); if (r?.state) { state = r.state; render(); } toast(r?.message || 'Atualizado'); };
    $('#btn-m-tw-redeem').onclick = async () => { toast('Resgatando Twitch...'); const r = await apiFetch('/api/mobile/action', 'POST', { action: 'twitch-redeem', force: true }); if (r?.state) { state = r.state; render(); } toast(r?.message || 'Concluído'); };

    // Kick C1 · Modo Viagem Ultra-Eco
    const kk = state.kick || {};
    const kkMode = Number(kk.miniKickMaxLives) || 0;
    const activeSlots = (kk.slots || []).filter((s) => s.active);
    $('#m-kick-card').innerHTML = `
      <div class="card-row">
        <h3>Kick Conta 1 · Modo Viagem</h3>
        <span class="badge ${kk.activeCount > 0 ? 'ok' : ''}">${kk.activeCount || 0}/${kk.maxLives || 0} ativas</span>
      </div>
      <div class="muted sm">1 Live Eco (160p · 1 FPS) consome só ~6% CPU no Mini-PC e garante bônus +15% XP contínuo na C1 durante a viagem.</div>
      ${state.hostMode === 'mini' ? `
        <div class="btn-row">
          <button class="btn sm ${kkMode === 0 ? 'on' : ''}" data-kmode="0">OFF</button>
          <button class="btn sm ${kkMode === 1 ? 'on' : ''}" data-kmode="1">1 Live Eco</button>
          <button class="btn sm ${kkMode === 2 ? 'on' : ''}" data-kmode="2">2 Lives</button>
        </div>
      ` : ''}
      ${kk.allowed ? `
        <div class="btn-row">
          <button id="btn-m-kk-pts" class="btn sm">Ver Pontos</button>
          <button id="btn-m-kk-red" class="btn sm primary">Resgatar Kick</button>
        </div>
      ` : ''}
      ${activeSlots.map((s) => `
        <div class="row-item">
          <span><strong>Live ${s.index + 1}</strong> · #${esc(s.channelSlug || '--')}</span>
          <span class="muted">${s.points != null ? `${fmtNum(s.points)}/${fmtNum(s.minCost || 200)} pts` : 'Conectando...'}</span>
        </div>
      `).join('')}
      ${kk.error && kk.allowed ? `<div class="muted sm">${esc(kk.error)}</div>` : ''}
    `;
    $('#m-kick-card').querySelectorAll('[data-kmode]').forEach((b) => {
      b.onclick = async () => {
        const maxLives = Number(b.dataset.kmode) || 0;
        const r = await apiFetch('/api/mobile/action', 'POST', { action: 'kick-set-mini-mode', maxLives });
        if (r?.state) { state = r.state; render(); }
        toast(r?.message || 'Modo Kick atualizado');
      };
    });
    const btnKkPts = $('#btn-m-kk-pts');
    if (btnKkPts) btnKkPts.onclick = async () => { toast('Lendo pontos Kick...'); const r = await apiFetch('/api/mobile/action', 'POST', { action: 'kick-check' }); if (r?.state) { state = r.state; render(); } toast(r?.message || 'Atualizado'); };
    const btnKkRed = $('#btn-m-kk-red');
    if (btnKkRed) btnKkRed.onclick = async () => { toast('Resgatando Kick C1...'); const r = await apiFetch('/api/mobile/action', 'POST', { action: 'kick-redeem' }); if (r?.state) { state = r.state; render(); } toast(r?.message || 'Concluído'); };

    // Preferências de Bônus (para trocar entre XP / Captura / Shiny direto pelo celular na viagem!)
    const prefs = state.bonusPrefs || { twitchBonuses: [], kickBonuses: [], secretLureOnlyC1: true };
    const twCat = state.twitchCatalog || [];
    const kkCat = state.kickCatalog || [];
    $('#m-bonus-prefs-card').innerHTML = `
      <h3>Quais Bônus Resgatar na Viagem</h3>
      <div class="muted sm">Twitch (C1–C4):</div>
      <div class="chk-line" id="m-tw-prefs">
        ${twCat.map((item) => `
          <label><input type="checkbox" data-twp="${esc(item.id)}" ${prefs.twitchBonuses.includes(item.id) ? 'checked' : ''}> ${esc(item.nome)}</label>
        `).join('')}
      </div>
      <div class="muted sm" style="margin-top:4px;">Kick (Conta 1):</div>
      <div class="chk-line" id="m-kk-prefs">
        ${kkCat.map((item) => `
          <label><input type="checkbox" data-kkp="${esc(item.id)}" ${prefs.kickBonuses.includes(item.id) ? 'checked' : ''}> ${esc(item.nome)}</label>
        `).join('')}
      </div>
    `;
    const saveMobilePrefs = async () => {
      const twitchBonuses = [...document.querySelectorAll('[data-twp]:checked')].map((el) => el.dataset.twp);
      const kickBonuses = [...document.querySelectorAll('[data-kkp]:checked')].map((el) => el.dataset.kkp);
      const r = await apiFetch('/api/mobile/action', 'POST', {
        action: 'update-bonus-prefs',
        bonusPrefs: { twitchBonuses, kickBonuses, secretLureOnlyC1: prefs.secretLureOnlyC1 !== false },
      });
      if (r?.state) { state = r.state; render(); }
      toast('Preferências salvas!');
    };
    $('#m-bonus-prefs-card').querySelectorAll('input[type="checkbox"]').forEach((c) => { c.onchange = saveMobilePrefs; });

    // Histórico de resgates (Twitch + Kick)
    const led = tw.ledger || [];
    $('#m-ledger-card').innerHTML = `
      <h3>Últimos Resgates (Twitch &amp; Kick)</h3>
      ${led.length ? led.map((x) => `<div class="row-item"><span><strong>${esc(String(x.accountId || '').toUpperCase())}</strong> [${esc(x.platform)}] #${esc(x.channel)} · ${esc(x.bonusName || x.bonusId)}</span><span class="muted">${fmtHora(x.ts)}</span></div>`).join('') : '<div class="muted sm">Nenhum resgate registrado ainda.</div>'}
    `;

    // PvP Tracker C1
    const tr = state.pvpTracker || {};
    const wr = tr.winrate != null ? `${(Number(tr.winrate) * 100).toFixed(1)}%` : '--';
    $('#m-pvp-card').innerHTML = `
      <div class="card-row">
        <h3>Tracker PvP (${esc(tr.nick || 'sucodesaco')})</h3>
        <button id="btn-m-pvp-ref" class="btn sm">↻</button>
      </div>
      ${tr.posicao != null
        ? `<div class="row-item"><span>Rank <strong>#${fmtNum(tr.posicao)}</strong> · ${fmtNum(tr.pontos)} PR</span><span class="muted">${esc(tr.tierNome)} · ${wr}</span></div>`
        : `<div class="muted sm">${esc(tr.error || 'Aguardando consulta...')}</div>`}
    `;
    $('#btn-m-pvp-ref').onclick = async () => { const r = await apiFetch('/api/mobile/action', 'POST', { action: 'pvp-refresh' }); if (r?.state) { state = r.state; render(); } toast(r?.message || 'Atualizado'); };
  }

  async function refreshState() {
    const d = await apiFetch('/api/mobile/state');
    if (d && d.ok !== false) {
      state = d;
      showApp();
      render();
    } else if (d?.networkOffline && state) {
      $('#m-host-sub').textContent = 'Mini-PC sem conexão no momento (tentando reconectar...)';
    }
  }

  async function runMobilePvpSim(fromPaste = false) {
    const body = {
      mode: 'pvp-sim',
      fichaText: fromPaste ? $('#mc-ficha').value : undefined,
      speciesId: Number($('#mc-sp').value) || 133,
      targetSpeciesId: !fromPaste && $('#mc-evo').value ? Number($('#mc-evo').value) : undefined,
      targetLevel: Number($('#mc-lv').value) || 3000,
      potencia: Number($('#mc-pot').value) || 1,
      quality: Number($('#mc-qual').value) || 1.0,
      shiny: $('#mc-shiny').checked,
      comZmove: fromPaste ? null : $('#mc-zmove').checked,
      ivs: pastedIvs || undefined,
      refino: pastedRefino || undefined,
    };
    const r = await apiFetch('/api/mobile/calc', 'POST', body);
    if (!r?.ok || !r.sim) {
      $('#mc-out').innerHTML = `<span class="muted">${esc(r?.error || 'Erro ao calcular.')}</span>`;
      return;
    }
    if (r.parsed) {
      $('#mc-sp').value = r.parsed.speciesId;
      $('#mc-lv').value = r.parsed.level || 3000;
      $('#mc-pot').value = String(r.parsed.potencia || 1);
      $('#mc-qual').value = Number(r.parsed.quality || 1).toFixed(3);
      $('#mc-shiny').checked = !!r.parsed.shiny;
      $('#mc-zmove').checked = !!r.parsed.comZmove;
      pastedIvs = r.parsed.ivs || null;
      pastedRefino = r.parsed.refino || null;
    }
    if (Array.isArray(r.evolutions)) {
      $('#mc-evo').innerHTML = r.evolutions.map((e) => `<option value="${e.id}" ${e.id === r.sim.targetSpeciesId ? 'selected' : ''}>${esc(e.nome)}${e.isMega ? ' [Mega]' : ''} (${e.alc > 1 ? `${e.alc}🏹` : '1🗡️'})</option>`).join('');
    }
    const s = r.sim;
    $('#mc-out').innerHTML = `
      <div><strong>${esc(s.targetName)}</strong> · Nv ${fmtNum(s.targetLevel)} (N=${s.nivelEfetivo}) · ${s.alc > 1 ? `${s.alc}🏹` : '1🗡️'}</div>
      <div class="hero-num">${fmtNum(s.poderAtivo)}</div>
      <div class="muted sm">Sem Z-Move: ${fmtNum(s.poderSemZMove)} · Com Z-Move: ${fmtNum(s.poderComZMove)}</div>
    `;
  }

  async function runMobileXpEta() {
    const r = await apiFetch('/api/mobile/calc', 'POST', {
      mode: 'xp-eta',
      currentLevel: Number($('#mx-cur').value) || 1,
      targetLevel: Number($('#mx-tgt').value) || 100,
      xpRateText: $('#mx-rate').value,
      eventBonusPct: Number($('#mx-ev').value) || 0,
    });
    if (!r?.ok || !r.result) {
      $('#mx-out').innerHTML = `<span class="muted">${esc(r?.error || 'Dados inválidos.')}</span>`;
      return;
    }
    $('#mx-out').innerHTML = `
      <div class="hero-num">${fmtDur(r.result.constantHours)}</div>
      <div class="muted sm">Faltam ${fmtNum(r.result.xpMissing)} XP</div>
    `;
  }

  // Bindings
  $('#btn-login').onclick = async () => {
    token = $('#inp-token').value.trim();
    if (!token) { $('#auth-err').textContent = 'Informe o token.'; return; }
    localStorage.setItem('pokedeck_mobile_token', token);
    await refreshState();
  };
  $('#btn-logout').onclick = () => {
    localStorage.removeItem('pokedeck_mobile_token');
    token = '';
    showAuth('');
  };
  $('#btn-refresh').onclick = () => { refreshState(); toast('Atualizado'); };
  $('#btn-connect-all').onclick = async () => {
    startReturnTracking(['c1', 'c2', 'c3', 'c4']);
    $('#btn-connect-all').disabled = true;
    const r = await apiFetch('/api/mobile/action', 'POST', { action: 'connect-all' });
    $('#btn-connect-all').disabled = false;
    if (r?.state) { state = r.state; render(); }
    toast(r?.message || r?.error || 'Solicitado');
  };
  $('#btn-snap-close').onclick = () => { $('#snap-modal').style.display = 'none'; };
  $('#snap-modal').onclick = (e) => { if (e.target === $('#snap-modal')) $('#snap-modal').style.display = 'none'; };

  document.querySelectorAll('.m-ntab').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.m-ntab').forEach((x) => x.classList.toggle('active', x === b));
      document.querySelectorAll('.m-pane').forEach((p) => p.classList.toggle('active', p.id === `mp-${b.dataset.tab}`));
    };
  });

  $('#mc-ficha').addEventListener('input', () => { if ($('#mc-ficha').value.trim().length > 25) runMobilePvpSim(true); });
  $('#btn-mc-run').onclick = () => runMobilePvpSim(false);
  $('#btn-mx-run').onclick = runMobileXpEta;

  if (token) refreshState();
  else showAuth('');
})();
