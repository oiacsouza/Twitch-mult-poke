'use strict';

(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtNum = (n) => Number.isFinite(Number(n)) ? Math.round(Number(n)).toLocaleString('pt-BR') : '--';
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
  let toastTimer = null;
  let pastedIvs = null;
  let pastedRefino = null;

  function toast(msg) {
    const el = $('#m-toast');
    el.textContent = String(msg || '');
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  async function apiFetch(route, method = 'GET', body = null) {
    const headers = { 'x-hub-token': token };
    const opts = { method, headers };
    if (body !== null && method !== 'GET') {
      headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const r = await fetch(route, opts);
    if (r.status === 401) {
      showAuth('Token inválido ou expirado.');
      return null;
    }
    return r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
  }

  function showAuth(msg = '') {
    clearInterval(pollTimer);
    pollTimer = null;
    $('#app-shell').style.display = 'none';
    $('#auth-screen').style.display = 'flex';
    $('#auth-err').textContent = msg;
  }

  function showApp() {
    $('#auth-screen').style.display = 'none';
    $('#app-shell').style.display = 'flex';
    if (!pollTimer) pollTimer = setInterval(refreshState, 8000);
  }

  function render() {
    if (!state) return;
    const mini = state.mini || {};
    $('#m-host-sub').textContent = `${state.hostMode === 'mini' ? 'Mini-PC' : 'PC Principal'} · ${mini.hostname || 'online'} · 100% Puro`;

    // Mini-PC health card
    const temp = mini.tempC != null ? ` · ${mini.tempC}°C` : '';
    $('#mini-health-card').innerHTML = `
      <div class="card-row">
        <strong>${esc(mini.hostname || 'Mini-PC')}</strong>
        <span class="badge ${mini.online ? 'ok' : 'err'}">${mini.online ? 'Online' : 'Indisponível'}</span>
      </div>
      <div class="muted sm">App ${fmtNum(mini.ramMb)} MB · RAM ${fmtNum(mini.sysRamUsedMb)}/${fmtNum(mini.sysRamTotalMb)} MB · CPU ${mini.cpuPct || 0}%${temp}</div>
    `;

    // Accounts C1–C4 (com confirmação REAL de abates/XP fora do jogo!)
    $('#m-accounts-list').innerHTML = (state.accounts || []).map((a) => {
      const f = a.farm || {};
      let badgeCls = '';
      let badgeTxt = 'Offline';
      if (a.loadError || f.farmState === 'error') {
        badgeCls = 'err';
        badgeTxt = 'Erro de Rede';
      } else if (a.connected) {
        const hostLbl = a.onMini ? 'Mini-PC' : 'PC';
        if (f.farmState === 'no_login') {
          badgeCls = 'err';
          badgeTxt = `${hostLbl} · SEM LOGIN!`;
        } else if (f.farmState === 'stalled') {
          badgeCls = 'err';
          badgeTxt = `${hostLbl} · SEM ABATES!`;
        } else if (f.farmConfirmed) {
          badgeCls = 'ok';
          badgeTxt = `${hostLbl} · Farm Confirmado`;
        } else {
          badgeCls = 'warn';
          badgeTxt = a.loading ? 'Carregando...' : `${hostLbl} · Aguardando 1º abate`;
        }
      }
      const sub = a.loadError
        ? a.loadError
        : (a.connected ? (f.statusDetail || `Aba aberta ${fmtAgo(a.lastLoadedAt || a.connectedAt)}`) : (f.statusDetail || 'Toque abaixo para abrir no Mini-PC'));
      return `
        <div class="card">
          <div class="card-row">
            <strong>${esc(a.label)}</strong>
            <span class="badge ${badgeCls}">${esc(badgeTxt)}</span>
          </div>
          <div class="muted sm">${esc(sub)}</div>
          <div class="btn-row">
            <button class="btn sm primary" data-act="return-to-mini" data-acc="${a.id}">Voltar p/ Mini-PC</button>
            ${a.connected ? `<button class="btn sm" data-act="peek-snapshot" data-acc="${a.id}">Ver Tela</button>` : ''}
            ${a.connected ? `<button class="btn sm" data-act="reload-account" data-acc="${a.id}">↻</button>` : ''}
            ${a.connected ? `<button class="btn sm" data-act="disconnect-account" data-acc="${a.id}">Fechar</button>` : ''}
          </div>
        </div>
      `;
    }).join('');

    $('#m-accounts-list').querySelectorAll('[data-act]').forEach((btn) => {
      btn.onclick = async () => {
        const action = btn.dataset.act;
        const accountId = btn.dataset.acc;
        if (action === 'peek-snapshot') {
          toast(`Capturando tela de ${accountId.toUpperCase()}...`);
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
        btn.disabled = true;
        const r = await apiFetch('/api/mobile/action', 'POST', { action, accountId });
        btn.disabled = false;
        if (r?.state) { state = r.state; render(); }
        toast(r?.message || r?.error || 'Ação concluída');
      };
    });

    // Twitch card
    const tw = state.twitch || {};
    const twAccs = ['c1', 'c2', 'c3', 'c4'].map((id) => tw.accounts?.[id]).filter(Boolean);
    $('#m-twitch-card').innerHTML = `
      <div class="card-row">
        <h3>Resgate Twitch (C1–C4)</h3>
        <button id="btn-m-tw-auto" class="btn sm ${tw.autoEnabled ? 'on' : ''}">${tw.autoEnabled ? 'AUTO ON' : 'AUTO OFF'}</button>
      </div>
      <div class="muted sm">${tw.error ? esc(tw.error) : (tw.lastCheckAt ? `Checagem GQL às ${fmtHora(tw.lastCheckAt)}` : 'Checagem GQL 0 MB a cada 5 min')}</div>
      <div class="btn-row">
        <button id="btn-m-tw-check" class="btn sm">Ver Saldos</button>
        <button id="btn-m-tw-redeem" class="btn sm primary">Resgatar Agora</button>
      </div>
      ${twAccs.map((t) => {
        const best = t.eligibleChannels?.[0];
        const ng = t.nextGoal;
        const info = t.error ? t.error : (best ? `✅ #${best.canal} (${fmtNum(best.saldo)} pts)` : (ng ? `⏳ #${ng.canal}: ${fmtNum(ng.saldo)}/${fmtNum(ng.targetCost)}` : `${fmtNum(t.totalPoints)} pts`));
        return `<div class="row-item"><span><strong>${esc(t.accountId.toUpperCase())}</strong> @${esc(t.login || '--')}</span><span class="muted">${esc(info)}</span></div>`;
      }).join('')}
    `;
    $('#btn-m-tw-auto').onclick = async () => { const r = await apiFetch('/api/mobile/action', 'POST', { action: 'twitch-toggle-auto' }); if (r?.state) { state = r.state; render(); } toast(r?.message || 'Atualizado'); };
    $('#btn-m-tw-check').onclick = async () => { toast('Consultando saldos...'); const r = await apiFetch('/api/mobile/action', 'POST', { action: 'twitch-check' }); if (r?.state) { state = r.state; render(); } toast(r?.message || 'Atualizado'); };
    $('#btn-m-tw-redeem').onclick = async () => { toast('Resgatando Twitch...'); const r = await apiFetch('/api/mobile/action', 'POST', { action: 'twitch-redeem', force: true }); if (r?.state) { state = r.state; render(); } toast(r?.message || 'Concluído'); };

    const led = tw.ledger || [];
    $('#m-ledger-card').innerHTML = `
      <h3>Últimos Resgates</h3>
      ${led.length ? led.map((x) => `<div class="row-item"><span><strong>${esc(String(x.accountId || '').toUpperCase())}</strong> #${esc(x.channel)} · ${esc(x.bonusName || x.bonusId)}</span><span class="muted">${fmtHora(x.ts)}</span></div>`).join('') : '<div class="muted sm">Nenhum resgate registrado ainda.</div>'}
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
    const r = await apiFetch('/api/mobile/action', 'POST', { action: 'connect-all' });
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
