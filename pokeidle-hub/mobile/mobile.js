'use strict';

(function () {
  const TOKEN_KEY = 'pokeidle_mobile_token';
  const POLL_MS = 4000;

  let token = '';
  let pollTimer = null;
  let fetching = false;
  let lastState = null;
  let activeView = 'contas';
  let lastNonAlertView = 'contas';
  let dashFilter = 'all';
  let selectedCtrlAcc = 'c1';
  let stratSubView = 'hunt';
  let selectedHuntAcc = 'c1';
  let huntLoading = false;
  let lastHuntResult = null;
  let calcSubView = 'pvp';
  let lastCalcPvpData = null;
  let selectedTowerTarget = 30;
  let marketCategory = 'zmove';
  let modalHandler = null;
  const pendingConfirmReturn = new Map();
  const localSubmitting = new Set();

  const TOWER_TARGETS = [
    { alvo: 10, custo: 1 },
    { alvo: 20, custo: 2 },
    { alvo: 30, custo: 3 },
    { alvo: 40, custo: 4 },
    { alvo: 50, custo: 5 },
    { alvo: 60, custo: 6 },
    { alvo: 100, custo: 10 },
  ];
  const TIPO_PT_MAP = {
    NORMAL: 'Normal', FIRE: 'Fogo', WATER: 'Água', GRASS: 'Planta', ELECTRIC: 'Elétrico',
    ICE: 'Gelo', FIGHTING: 'Lutador', POISON: 'Veneno', GROUND: 'Terra', FLYING: 'Voador',
    PSYCHIC: 'Psíquico', BUG: 'Inseto', ROCK: 'Pedra', GHOST: 'Fantasma', DRAGON: 'Dragão',
    DARK: 'Sombrio', STEEL: 'Aço', FAIRY: 'Fada',
  };

  const $ = (sel) => document.querySelector(sel);
  const htmlSigCache = new WeakMap();

  function setHtmlIfChanged(el, html) {
    if (!el) return;
    if (htmlSigCache.get(el) === html) return;
    htmlSigCache.set(el, html);
    el.innerHTML = html;
  }

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtNum(v) {
    if (v == null || !Number.isFinite(Number(v))) return '--';
    return Math.floor(Number(v)).toLocaleString('pt-BR');
  }

  function fmtCompact(v) {
    if (v == null || !Number.isFinite(Number(v))) return '--';
    const n = Number(v);
    const abs = Math.abs(n);
    const sign = n < 0 ? '-' : '';
    if (abs >= 1e12) return sign + (abs / 1e12).toFixed(2).replace('.', ',') + 'T';
    if (abs >= 1e9) return sign + (abs / 1e9).toFixed(2).replace('.', ',') + 'B';
    if (abs >= 1e6) return sign + (abs / 1e6).toFixed(1).replace('.', ',') + 'M';
    if (abs >= 1e3) return sign + (abs / 1e3).toFixed(1).replace('.', ',') + 'K';
    return sign + Math.floor(abs).toLocaleString('pt-BR');
  }

  function fmtClock(ts) {
    if (!ts) return '--:--:--';
    try { return new Date(ts).toLocaleTimeString('pt-BR', { hour12: false }); } catch { return '--:--:--'; }
  }

  function fmtAge(ms) {
    if (ms == null || !Number.isFinite(Number(ms))) return '--';
    const sec = Math.max(0, Math.floor(Number(ms) / 1000));
    if (sec < 60) return `há ${sec}s`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `há ${min}m`;
    const h = Math.floor(min / 60);
    return `há ${h}h${min % 60 > 0 ? `${min % 60}m` : ''}`;
  }

  function fmtDurShort(ms) {
    const m = Math.max(0, Math.floor((Number(ms) || 0) / 60_000));
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    return `${h}h${m % 60 ? `${m % 60}m` : ''}`;
  }

  function readTokenFromHashOrStorage() {
    try {
      const hash = window.location.hash || '';
      if (hash.startsWith('#token=')) {
        const fromHash = decodeURIComponent(hash.slice('#token='.length)).trim();
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
        if (fromHash.length >= 8) {
          localStorage.setItem(TOKEN_KEY, fromHash);
          return fromHash;
        }
      }
      return String(localStorage.getItem(TOKEN_KEY) || '').trim();
    } catch { return ''; }
  }

  function saveToken(val) {
    token = String(val || '').trim();
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {}
  }

  let toastTimer = null;
  function showToast(msg, kind = 'info', ms = 4200) {
    const el = $('#global-toast');
    if (!el) return;
    if (toastTimer) clearTimeout(toastTimer);
    if (!msg) { el.classList.add('hidden'); return; }
    el.className = `toast ${kind}`;
    el.textContent = msg;
    el.classList.remove('hidden');
    if (ms > 0) toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function setCtrlStatus(msg, kind = 'info') {
    const el = $('#ctrl-action-status');
    if (!el) return;
    if (!msg) { el.classList.add('hidden'); return; }
    el.className = `action-status ${kind}`;
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function showAuth(errorMsg = '') {
    stopPolling();
    $('#app-screen').classList.add('hidden');
    $('#auth-screen').classList.remove('hidden');
    const errEl = $('#auth-error');
    if (errorMsg) { errEl.textContent = errorMsg; errEl.classList.remove('hidden'); }
    else errEl.classList.add('hidden');
  }

  function showApp() {
    $('#auth-screen').classList.add('hidden');
    $('#app-screen').classList.remove('hidden');
  }

  function openModal({ title, bodyHtml, actionsHtml, onAction }) {
    $('#modal-title').textContent = title || 'Detalhes';
    $('#modal-body').innerHTML = bodyHtml || '';
    $('#modal-actions').innerHTML = actionsHtml || '<button type="button" class="btn" data-modal-act="close">Fechar</button>';
    modalHandler = onAction || null;
    $('#modal-backdrop').classList.remove('hidden');
  }

  function closeModal() {
    modalHandler = null;
    $('#modal-backdrop').classList.add('hidden');
    $('#modal-body').innerHTML = '';
    $('#modal-actions').innerHTML = '';
  }

  async function apiFetch(route, method = 'GET', body = null, timeoutMs = null) {
    const headers = { 'x-hub-token': token };
    const ms = Number(timeoutMs) || (method === 'GET' ? 10_000 : 20_000);
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
    const opts = { method, headers, cache: 'no-store' };
    if (ctrl) opts.signal = ctrl.signal;
    if (body !== null && method !== 'GET') {
      headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    try {
      const resp = await fetch(route, opts);
      const data = await resp.json().catch(() => null);
      if (resp.status === 401) {
        const err = new Error('Token inválido ou expirado. Informe o token novamente.');
        err.isAuth = true;
        throw err;
      }
      return { status: resp.status, ok: resp.ok && data?.ok !== false, data };
    } catch (e) {
      if (e?.name === 'AbortError') {
        throw new Error(`Tempo esgotado (${Math.round(ms / 1000)}s) — verifique rede/Tailscale.`);
      }
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function sendMobileAction(payload, { silent = false } = {}) {
    try {
      const res = await apiFetch('/api/mobile/action', 'POST', payload);
      if (res.data?.state) renderState(res.data.state);
      if (!res.ok) {
        const errMsg = res.data?.error || 'Ação não concluída.';
        if (!silent) showToast(errMsg, 'err');
        return { ok: false, error: errMsg, data: res.data };
      }
      const msg = res.data?.message || (res.data?.pending ? 'Solicitação enviada — aguardando confirmação.' : 'Ação confirmada.');
      if (!silent) showToast(msg, res.data?.confirmed ? 'ok' : 'warn');
      return { ok: true, data: res.data };
    } catch (e) {
      if (e.isAuth) { saveToken(''); showAuth(e.message); }
      else if (!silent) showToast(`Falha de rede: ${e.message || 'sem resposta'}`, 'err');
      return { ok: false, error: e.message || 'Erro de rede' };
    }
  }

  function setView(viewId) {
    const next = viewId || 'contas';
    if (next !== 'alertas') lastNonAlertView = next;
    activeView = next;
    document.querySelectorAll('.view-pane').forEach((p) => p.classList.toggle('active', p.id === `view-${activeView}`));
    document.querySelectorAll('#bottom-nav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === activeView));
    const alertsBtn = $('#btn-alerts');
    if (alertsBtn) alertsBtn.style.borderColor = activeView === 'alertas' ? 'var(--cyan)' : '';
    if (lastState) renderActiveView(lastState);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function renderMiniBanner(state) {
    const mini = state.miniPc || {};
    const banner = $('#mini-banner');
    const label = $('#mini-status-label');
    const meta = $('#mini-status-meta');

    if (mini.available) {
      banner.className = 'mini-banner ok';
      label.textContent = mini.statusLabel || 'Mini-PC disponível';
    } else if (!mini.configured) {
      banner.className = 'mini-banner pending';
      label.textContent = 'Mini-PC não configurado';
    } else {
      banner.className = 'mini-banner bad';
      label.textContent = mini.statusLabel || 'Mini-PC indisponível';
    }

    const parts = [];
    if (mini.hostname) parts.push(mini.hostname);
    if (mini.lastSyncAt) parts.push(`${fmtClock(mini.lastSyncAt)} (${fmtAge(mini.lastSyncAgeMs)})`);
    else parts.push('sem dados');
    if (mini.sysRamUsedMb != null && mini.sysRamTotalMb != null) {
      parts.push(`RAM ${Math.round(mini.sysRamUsedMb)}/${Math.round(mini.sysRamTotalMb)} MB`);
    } else if (mini.ramMb != null) {
      parts.push(`Hub ${Math.round(mini.ramMb)} MB`);
    }
    const cpuShow = mini.sysCpuPct != null ? mini.sysCpuPct : mini.cpuPct;
    if (cpuShow != null) parts.push(`CPU ${Number(cpuShow).toFixed(0)}%`);
    if (mini.tempC != null) parts.push(`${Math.round(mini.tempC)}°C`);
    if (state.diaSazonal?.tipo) {
      parts.push(`Dia: ${TIPO_PT_MAP[state.diaSazonal.tipo] || state.diaSazonal.tipo}`);
    }
    meta.textContent = parts.join(' · ');

    $('#host-sub').textContent = state.hostMode === 'mini'
      ? `Mini-PC 24h (${state.hostname || 'Debian'})`
      : `PC Principal (${state.hostname || 'Windows'})`;
  }

  function updateAccountDots(accounts) {
    for (const a of accounts || []) {
      const cls = a.progressStatus === 'farm_confirmado' ? 'ok' : (a.progressStatus === 'aguardando_confirmacao' ? 'wait' : 'bad');
      for (const prefix of ['pill-dot-', 'ctrl-dot-']) {
        const dot = $(`#${prefix}${a.id}`);
        if (dot) dot.className = `dot ${cls}`;
      }
    }
  }

  function renderAccountCard(acc, state) {
    const cardCls = acc.progressStatus === 'farm_confirmado'
      ? 'confirmed'
      : (acc.progressStatus === 'aguardando_confirmacao' ? 'awaiting' : 'unconfirmed');
    const lastProgTxt = acc.lastProgressAt
      ? `${fmtClock(acc.lastProgressAt)} (${fmtAge(acc.lastProgressAgeMs)}${acc.lastProgressKind ? ` · ${acc.lastProgressKind}` : ''})`
      : 'Nenhum progresso observado';

    const xpPct = acc.xpPct != null ? acc.xpPct : 0;
    const xpBarHtml = acc.xp != null
      ? `
        <div class="xp-wrap">
          <div class="xp-meta">
            <span>XP: <strong>${fmtCompact(acc.xp)}</strong></span>
            <span>${acc.xpPct != null ? `${xpPct.toFixed(1)}% do nível` : '--'}</span>
          </div>
          <div class="xp-bar"><div class="xp-fill" style="width:${xpPct.toFixed(1)}%"></div></div>
        </div>
      `
      : '';

    const tags = [];
    const twAcc = state.tower?.accounts?.[acc.id];
    if (acc.inTower || twAcc?.inTower) {
      const fl = twAcc?.torre?.andar ? `Andar ${twAcc.torre.andar}/${twAcc.torre.alvo || 30}` : 'Na Torre';
      tags.push(`<span class="pill-tag cyan">🗼 ${esc(fl)}${state.tower?.config?.enabled ? ' · Auto' : ''}</span>`);
    }
    if (acc.bicicleta?.equipadaRar) tags.push(`<span class="pill-tag cyan">🚲 ${esc(acc.bicicleta.equipadaRar)}</span>`);
    if (acc.routines?.vipShort) tags.push(`<span class="pill-tag ${acc.routines.vip?.status === 'atencao' ? 'warn' : 'ok'}">VIP ${esc(acc.routines.vipShort)}</span>`);
    if (acc.ecoActive) tags.push('<span class="pill-tag">⚡ Eco</span>');
    for (const w of acc.warnings || []) tags.push(`<span class="pill-tag warn">⚠ ${esc(w)}</span>`);

    const accDrops = (state.drops?.recent || []).filter((d) => String(d.accountId || '').toLowerCase() === acc.id);
    const s = acc.session || {};
    const sessHtml = `
      <div class="session-strip">
        <span class="session-chip">✨ ${s.shinies || 0}</span>
        <span class="session-chip">👑 ${s.bosses || 0}</span>
        <span class="session-chip">🥉 ${s.tokens || 0}</span>
        <span class="session-chip">📦 ${accDrops.length} drops</span>
        ${s.elapsedMs > 0 ? `<span class="session-chip">⏱ ${fmtDurShort(s.elapsedMs)}</span>` : ''}
      </div>
    `;

    const partyHtml = Array.isArray(acc.party) && acc.party.length
      ? `
        <div class="sub-section">
          <div class="sub-title"><span>Equipe</span><span>${acc.party.length} poké</span></div>
          <div class="party-grid">
            ${acc.party.map((pk) => `
              <div class="poke-chip ${pk.active ? 'active' : ''}">
                <div class="poke-top">
                  <span class="poke-name">${pk.shiny ? '★ ' : ''}${esc(pk.nome)}${pk.tmAoe ? ' [AoE]' : ''}${pk.tmElemental ? ' [Z]' : ''}</span>
                  <span class="poke-lv">Nv ${fmtNum(pk.level)}</span>
                </div>
                ${pk.xpPct != null ? `<div class="poke-bar"><i style="width:${pk.xpPct.toFixed(1)}%"></i></div>` : ''}
              </div>
            `).join('')}
          </div>
        </div>
      `
      : '';

    const eventsHtml = Array.isArray(acc.events) && acc.events.length
      ? `
        <div class="sub-section">
          <div class="sub-title"><span>Eventos &amp; Drops</span><span>${acc.events.length}</span></div>
          <div class="event-list">
            ${acc.events.slice(0, 3).map((ev) => `
              <div class="ev-item ${esc(ev.tipo)}">
                <span class="ev-time">${fmtClock(ev.ts)}</span>
                <span class="ev-text">${esc(ev.texto)}</span>
              </div>
            `).join('')}
          </div>
        </div>
      `
      : '';

    const tr = acc.transfer;
    const showTransferBox = tr && tr.status && tr.status !== 'idle' && (tr.inFlight || tr.status === 'falha' || tr.status === 'atencao' || (Date.now() - (tr.verifiedAt || tr.startedAt || 0)) < 15 * 60_000);
    const transferHtml = showTransferBox
      ? `<div class="transfer-box ${esc(tr.status)}">${esc(((tr.status === 'falha' || tr.status === 'atencao') && acc.progressStatus !== 'farm_confirmado' ? 'Retomada não confirmada: ' : '') + (tr.detail || tr.status))}</div>`
      : '';

    const isBusy = localSubmitting.has(acc.id) || !!tr?.inFlight;
    const awaitingConfirm = pendingConfirmReturn.get(acc.id) === true;
    const xpRowCard = (state.strategy?.xpOptimizer?.accounts || []).find((x) => x.id === acc.id);
    const bestXpSlug = xpRowCard?.bestZone?.slug || '';

    let actionHtml = '';
    if (isBusy) {
      actionHtml = `<button class="btn sm" type="button" disabled>Retornando ao Mini-PC...</button>`;
    } else if (awaitingConfirm) {
      actionHtml = `
        <div class="btn-row">
          <button class="btn sm confirm-step act-confirm" type="button" data-acc="${esc(acc.id)}">Confirmar: enviar ${esc(acc.code)} p/ Mini-PC</button>
          <button class="btn sm auto-w act-cancel" type="button" data-acc="${esc(acc.id)}">Cancelar</button>
        </div>
      `;
    } else if (acc.host === 'mini-pc' && acc.wsReady && acc.noCentro && acc.progressStatus !== 'farm_confirmado' && bestXpSlug) {
      actionHtml = `
        <div class="btn-row">
          <button class="btn sm green act-go-xp" type="button" data-acc="${esc(acc.id)}" data-slug="${esc(bestXpSlug)}">Ir p/ Melhor XP</button>
          <button class="btn sm auto-w act-open-ctrl" type="button" data-acc="${esc(acc.id)}">Controles</button>
        </div>
      `;
    } else {
      const alreadyConfirmedMini = acc.host === 'mini-pc' && acc.progressStatus === 'farm_confirmado';
      const btnCls = tr?.status === 'falha'
        ? 'btn sm retry act-return'
        : (alreadyConfirmedMini ? 'btn sm act-return' : 'btn sm primary act-return');
      const btnLabel = tr?.status === 'falha'
        ? 'Tentar novamente'
        : (alreadyConfirmedMini ? 'Reassumir no Mini-PC' : 'Voltar p/ Mini-PC');
      actionHtml = `
        <div class="btn-row">
          <button class="${btnCls}" type="button" data-acc="${esc(acc.id)}" data-needs-confirm="${acc.needsConfirmation ? '1' : '0'}">${esc(btnLabel)}</button>
          <button class="btn sm auto-w act-open-ctrl" type="button" data-acc="${esc(acc.id)}">Controles</button>
        </div>
      `;
    }

    return `
      <article class="acc-card ${cardCls}" data-card="${esc(acc.id)}">
        <div class="acc-head">
          <div class="acc-id-wrap">
            <span class="acc-code">${esc(acc.code)}</span>
            <span class="host-pill ${esc(acc.host)}">${esc(acc.hostLabel)}</span>
          </div>
          <span class="conf-badge ${esc(acc.progressStatus)}"><i class="conf-dot"></i>${esc(acc.progressLabel)}</span>
        </div>
        <div>
          <div class="identity-row">
            <span class="acc-nick">${esc(acc.nick || (acc.connected ? 'Conectando...' : 'Desconectada'))}</span>
            <span class="acc-level">${acc.level > 0 ? `Nv ${fmtNum(acc.level)}` : '--'}</span>
          </div>
          <div class="acc-zone">
            <span>Zona: <strong>${esc(acc.zone || '--')}</strong></span>
            ${tags.join('')}
          </div>
        </div>
        <div class="progress-box">
          <div class="progress-top">
            <span class="progress-state ${esc(acc.farmState)}">${esc(acc.farmLabel)}</span>
            <span class="progress-time">${esc(lastProgTxt)}</span>
          </div>
          <div class="progress-detail">${esc(acc.progressDetail)}</div>
        </div>
        ${xpBarHtml}
        <div class="kpi-grid">
          <div class="kpi xp"><small>XP/h</small><strong>${acc.xpH != null ? fmtCompact(acc.xpH) : '--'}</strong></div>
          <div class="kpi gold"><small>Ouro/h</small><strong>${acc.goldH != null ? fmtCompact(acc.goldH) : '--'}</strong></div>
          <div class="kpi"><small>Gold</small><strong>${acc.connected ? fmtCompact(acc.gold) : '--'}</strong></div>
          <div class="kpi orb"><small>Gemas</small><strong>${acc.connected ? fmtNum(acc.orbs) : '--'}</strong></div>
        </div>
        ${sessHtml}
        ${partyHtml}
        ${eventsHtml}
        ${transferHtml}
        ${actionHtml}
      </article>
    `;
  }

  function renderContasView(state) {
    const sum = state.summary || {};
    $('#sum-confirmed').textContent = `${sum.confirmed ?? 0}/${sum.total ?? 4}`;
    $('#sum-xph').textContent = sum.totalXpH > 0 ? fmtCompact(sum.totalXpH) : '--';
    $('#sum-goldh').textContent = sum.totalGoldH > 0 ? fmtCompact(sum.totalGoldH) : '--';
    $('#sum-session').textContent = `✨${sum.totalShinies || 0} 🥉${sum.totalTokens || 0}`;

    document.querySelectorAll('#dash-acc-filter .acc-pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === dashFilter));
    const batchBar = $('#dash-batch-bar');
    if (batchBar) {
      const stoppedIds = (state.accounts || [])
        .filter((a) => a.host !== 'pc' && a.progressStatus !== 'farm_confirmado' && !a.transfer?.inFlight)
        .map((a) => a.code);
      if (stoppedIds.length >= 2 && state.capabilities?.canReturnToMini !== false) {
        batchBar.classList.remove('hidden');
        setHtmlIfChanged(batchBar, `<button type="button" class="btn sm primary" id="btn-return-all-stopped">Retomar ${stoppedIds.length} paradas no Mini-PC (${stoppedIds.join(', ')})</button>`);
      } else {
        batchBar.classList.add('hidden');
        setHtmlIfChanged(batchBar, '');
      }
    }
    const list = (state.accounts || []).filter((a) => dashFilter === 'all' || a.id === dashFilter);
    setHtmlIfChanged($('#accounts-grid'), list.map((a) => renderAccountCard(a, state)).join(''));
  }

  function renderControleView(state) {
    document.querySelectorAll('#ctrl-acc-bar .acc-pill').forEach((b) => b.classList.toggle('active', b.dataset.ctrlAcc === selectedCtrlAcc));
    const acc = (state.accounts || []).find((a) => a.id === selectedCtrlAcc) || state.accounts?.[0];
    if (!acc) return;

    const xpRow = (state.strategy?.xpOptimizer?.accounts || []).find((x) => x.id === acc.id);
    const outRow = (state.strategy?.outland?.accounts || []).find((x) => x.id === acc.id);
    const auto = acc.automation || {};
    const r = acc.routines || {};
    const evXp = state.eventXp || {};
    const asInfo = state.autoSell?.[acc.id] || null;
    const canAuto = acc.connected && acc.wsReady;

    const autoSwitch = (key, title, desc, val) => `
      <div class="switch-row">
        <div class="switch-info"><strong>${esc(title)}</strong><small>${esc(desc)}</small></div>
        <button type="button" class="toggle-btn ${val === true ? 'on' : ''}" data-auto-key="${esc(key)}" data-auto-next="${val === true ? '0' : '1'}" ${canAuto ? '' : 'disabled'}>
          ${val === true ? 'ON' : (val === false ? 'OFF' : '--')}
        </button>
      </div>
    `;

    const autoSellCard = (acc.id === 'c2' || acc.id === 'c3') && asInfo ? `
      <div class="card">
        <div class="card-title-row">
          <h3>Auto-Venda Outland (${esc(acc.code)})</h3>
          <span class="pill-tag ${asInfo.enabled ? 'ok' : ''}">${asInfo.enabled ? 'Ativa' : 'Pausada'} · ${asInfo.usedSlots} anúncios</span>
        </div>
        <div class="muted" style="font-size:12px; margin-bottom:9px;">
          Elegíveis no depósito: <strong>${asInfo.eligibleCount}</strong> · Preço ${fmtCompact(asInfo.startPrice)} → piso ${fmtCompact(asInfo.floorPrice)} (Zero Shiny).
        </div>
        <div class="btn-grid-3">
          <button type="button" class="btn sm ${asInfo.enabled ? 'danger-outline' : 'green'}" data-ctrl-act="autosell-toggle">${asInfo.enabled ? 'Pausar' : 'Ativar'}</button>
          <button type="button" class="btn sm" data-ctrl-act="autosell-sync">Escanear</button>
          <button type="button" class="btn sm cyan" data-ctrl-act="autosell-step">1x Agora</button>
        </div>
      </div>
    ` : '';

    const evXpCard = acc.id !== 'c1' ? `
      <div class="card">
        <div class="card-title-row">
          <h3>Evento XP Automático (Alts C2–C4)</h3>
          <span class="pill-tag ${evXp.enabled ? 'ok' : ''}">${evXp.enabled ? 'ON' : 'OFF'} · ${esc(evXp.overrideMode || 'auto')}</span>
        </div>
        <div class="btn-grid-2" style="margin-bottom:8px;">
          <button type="button" class="btn sm ${evXp.enabled ? 'danger-outline' : 'green'}" data-ctrl-act="evxp-toggle">${evXp.enabled ? 'Desligar Auto-XP' : 'Ligar Auto-XP'}</button>
          <button type="button" class="btn sm" data-ctrl-act="evxp-mode" data-mode="auto">Modo Auto</button>
        </div>
        <div class="btn-grid-2">
          <button type="button" class="btn sm cyan" data-ctrl-act="evxp-mode" data-mode="force_xp">Forçar XP (Alts)</button>
          <button type="button" class="btn sm" data-ctrl-act="evxp-mode" data-mode="force_farm">Forçar Farm</button>
        </div>
      </div>
    ` : '';

    const trCtrl = acc.transfer;
    const ctrlReturning = localSubmitting.has(acc.id) || !!trCtrl?.inFlight;
    const ctrlTransferHtml = trCtrl && trCtrl.status && trCtrl.status !== 'idle' && (trCtrl.inFlight || trCtrl.status === 'falha' || trCtrl.status === 'atencao')
      ? `<div class="transfer-box ${esc(trCtrl.status)}" style="margin-bottom:8px;">${esc(trCtrl.detail || trCtrl.status)}</div>`
      : '';

    // Card Torre Eterna + Auto-Troca V3
    const twCfg = state.tower?.config || {};
    const twAcc = state.tower?.accounts?.[acc.id] || {};
    const twInfo = twAcc.towerInfo || null;
    const bossTokens = Number(twAcc.bossTokens ?? twInfo?.tokens ?? 0) || 0;
    const twIn = !!(twAcc.inTower || acc.inTower);
    const twStatusTxt = twIn
      ? `Em curso: Andar ${twAcc.torre?.andar || '?'}/${twAcc.torre?.alvo || '?'}`
      : (twInfo
        ? (twInfo.usadaHoje ? 'Usada hoje' : (twInfo.ligada ? 'Livre hoje!' : 'Fechada'))
        : 'Toque em "Ver Info"');
    const twTargetBtns = TOWER_TARGETS.map((t) => {
      const isShort = bossTokens < t.custo;
      return `<button type="button" class="tower-tgt-btn ${selectedTowerTarget === t.alvo ? 'active' : ''} ${isShort ? 'short' : ''}" data-tw-target="${t.alvo}"><span>${t.alvo}</span><small>${t.custo}🥉</small></button>`;
    }).join('');
    const twLogsHtml = Array.isArray(twAcc.log) && twAcc.log.length
      ? `<div class="event-list" style="margin-top:8px;">${twAcc.log.slice(0, 3).map((lg) => `<div class="ev-item"><span class="ev-time">${esc(lg.hora)}</span><span class="ev-text">${esc(lg.text)}</span></div>`).join('')}</div>`
      : '';
    const towerCard = `
      <div class="card" style="${twIn ? 'border-color:rgba(34,211,238,0.55);' : ''}">
        <div class="card-title-row">
          <h3>🗼 Torre Eterna &amp; Auto-Troca V3</h3>
          <span class="pill-tag ${twIn ? 'cyan' : (twCfg.enabled ? 'ok' : '')}">${esc(twStatusTxt)}</span>
        </div>
        <div class="muted" style="font-size:12px; margin-bottom:8px;">
          Boss Tokens: <strong>${fmtNum(bossTokens)} 🥉</strong>
          ${twInfo?.recordeSemana?.andar ? ` · Recorde semana: <strong>Andar ${twInfo.recordeSemana.andar}</strong>` : ''}
          ${twIn && twAcc.enemyInfo ? `<br>Alvo: <strong>${esc(twAcc.enemyInfo.nome)}</strong> (${esc((twAcc.enemyInfo.tipos || []).join('/'))})${twAcc.activeEval ? ` · Ativo: <strong>${esc(twAcc.activeEval.nome)}</strong>${twAcc.activeEval.hpPct != null ? ` (${twAcc.activeEval.hpPct}% HP)` : ''}` : ''}` : ''}
        </div>
        <div class="switch-list" style="margin-bottom:9px;">
          <div class="switch-row">
            <div class="switch-info"><strong>Auto-Torre V3 (Auto-Troca)</strong><small>Troca automaticamente entre os 5 da Equipe</small></div>
            <button type="button" class="toggle-btn ${twCfg.enabled ? 'on' : ''}" data-tw-cfg="enabled" data-tw-next="${twCfg.enabled ? '0' : '1'}">${twCfg.enabled ? 'ON' : 'OFF'}</button>
          </div>
          <div class="switch-row">
            <div class="switch-info"><strong>Rotação Cooldown (600/Z)</strong><small>Alterna quando golpe forte recarrega</small></div>
            <button type="button" class="toggle-btn ${twCfg.rotationEnabled !== false ? 'on' : ''}" data-tw-cfg="rotationEnabled" data-tw-next="${twCfg.rotationEnabled !== false ? '0' : '1'}">${twCfg.rotationEnabled !== false ? 'ON' : 'OFF'}</button>
          </div>
          <div class="switch-row">
            <div class="switch-info"><strong>Auto-Escolha (AoE/Cura/Reviver)</strong><small>Escolhe bônus nos andares 10/20/30+</small></div>
            <button type="button" class="toggle-btn ${twCfg.autoChoiceEnabled !== false ? 'on' : ''}" data-tw-cfg="autoChoiceEnabled" data-tw-next="${twCfg.autoChoiceEnabled !== false ? '0' : '1'}">${twCfg.autoChoiceEnabled !== false ? 'ON' : 'OFF'}</button>
          </div>
        </div>
        ${twIn ? `
          <div class="btn-grid-2">
            <button type="button" class="btn sm cyan" data-ctrl-act="tower-swap-now" ${canAuto ? '' : 'disabled'}>⚡ Trocar Melhor Agora</button>
            <button type="button" class="btn sm danger-outline" data-ctrl-act="tower-exit" ${canAuto ? '' : 'disabled'}>Sair da Torre</button>
          </div>
        ` : `
          <div class="muted" style="font-size:11px; margin-bottom:5px;">Escolha o andar alvo (custo em Boss Tokens):</div>
          <div class="tower-targets">${twTargetBtns}</div>
          <div class="btn-grid-2">
            <button type="button" class="btn sm primary" data-ctrl-act="tower-enter" ${canAuto ? '' : 'disabled'}>🗼 Entrar (Andar ${selectedTowerTarget})</button>
            <button type="button" class="btn sm" data-ctrl-act="tower-fetch-info" ${canAuto ? '' : 'disabled'}>🔄 Ver Info Torre</button>
          </div>
        `}
        ${twLogsHtml}
      </div>
    `;

    // Resumo PvP C1 (somente leitura — nunca altera o time de 5 Pokémon)
    const pvp = state.pvpSummary;
    const pvpCard = acc.id === 'c1' && pvp && (pvp.posicao != null || pvp.pontos != null) ? `
      <div class="card">
        <div class="card-title-row">
          <h3>⚔️ PvP Ranqueado (C1 · Leitura)</h3>
          <span class="pill-tag ${acc.pvpAutoFila === false ? 'warn' : 'ok'}">${acc.pvpAutoFila === false ? 'Fila OFF' : (acc.pvpEmFila ? 'Na Fila' : 'Fila ON')}</span>
        </div>
        <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr);">
          <div class="kpi"><small>Posição</small><strong>#${pvp.posicao ?? '--'}</strong></div>
          <div class="kpi xp"><small>Pontos</small><strong>${pvp.pontos != null ? fmtNum(pvp.pontos) : '--'}</strong></div>
          <div class="kpi gold"><small>Winrate</small><strong>${pvp.winrate != null ? `${(pvp.winrate * 100).toFixed(1)}%` : '--'}</strong></div>
        </div>
      </div>
    ` : '';

    // Card Bônus Twitch (funciona no Mini-PC em modo popout ultra-leve com trava de RAM)
    const twi = state.twitch || {};
    const twiAccs = Object.values(twi.accounts || {});
    const twiRows = twiAccs.length
      ? twiAccs.map((t) => {
          const ng = t.nextGoal;
          const bestCh = Array.isArray(t.eligibleChannels) && t.eligibleChannels[0]
            ? `✅ ${t.eligibleChannels[0].canal} (${t.eligibleChannels[0].saldo} pts)`
            : (ng
              ? `⏳ ${ng.canal}: ${ng.saldo}/${ng.targetCost} pts (-${ng.missing})`
              : `${fmtNum(t.totalPoints || 0)} pts`);
          return `<span>• <strong>${esc(String(t.accountId || '').toUpperCase())}</strong> (${esc(t.login || '--')}): ${t.error ? esc(t.error) : esc(bestCh)}</span>`;
        }).join('')
      : '<span>Toque em <strong>Checar Saldos</strong> para consultar via GraphQL (0 MB RAM).</span>';
    const twitchCard = `
      <div class="card">
        <div class="card-title-row">
          <h3>🟣 Resgate Twitch (${state.hostMode === 'mini' ? 'Mini-PC Ultra-Leve' : 'PC Principal'})</h3>
          <button type="button" class="toggle-btn ${twi.autoEnabled ? 'on' : ''}" data-ctrl-act="twitch-toggle-auto">${twi.autoEnabled ? 'AUTO ON' : 'AUTO OFF'}</button>
        </div>
        <div class="muted" style="font-size:11.5px; margin-bottom:8px; display:flex; flex-direction:column; gap:3px;">
          ${twiRows}
          ${twi.error ? `<span style="color:#fca5a5;">⚠ ${esc(twi.error)}</span>` : ''}
          <span style="color:var(--dim);">Consulta 0 MB via GraphQL · Popout sem mídia por ~12s com trava de RAM (&ge; 220 MB livres). Kick segue desativada no Mini-PC.</span>
        </div>
        <div class="btn-grid-2">
          <button type="button" class="btn sm cyan" data-ctrl-act="twitch-check" ${twi.checking ? 'disabled' : ''}>${twi.checking ? 'Checando...' : '🔍 Checar Saldos'}</button>
          <button type="button" class="btn sm primary" data-ctrl-act="twitch-redeem" ${twi.redeeming ? 'disabled' : ''}>${twi.redeeming ? 'Resgatando...' : '🎁 Resgatar Agora'}</button>
        </div>
      </div>
    `;

    const ctrlHtml = `
      <div class="card">
        <div class="card-title-row">
          <h3>${esc(acc.code)} · ${esc(acc.nick || 'Desconectada')} ${acc.level ? `(Nv ${fmtNum(acc.level)})` : ''}</h3>
          <span class="conf-badge ${esc(acc.progressStatus)}"><i class="conf-dot"></i>${esc(acc.progressLabel)}</span>
        </div>
        <div class="muted" style="font-size:12px; margin-bottom:8px;">
          Host: <strong>${esc(acc.hostLabel)}</strong> · Zona: <strong>${esc(acc.zone || '--')}</strong> · ${esc(acc.progressDetail)}
        </div>
        <div class="muted" style="font-size:11.5px; margin-bottom:9px; color:#94a3b8;">
          Jogou em outra aba do celular? Feche a aba do PokeIdle, toque em <strong>Voltar p/ Mini-PC</strong> e aguarde ficar <strong>Farm confirmado</strong>.
        </div>
        ${ctrlTransferHtml}
        <div class="btn-grid-2" style="margin-bottom:8px;">
          <button type="button" class="btn sm primary" data-ctrl-act="return-mini" ${ctrlReturning ? 'disabled' : ''}>${ctrlReturning ? 'Retornando...' : 'Voltar p/ Mini-PC'}</button>
          <button type="button" class="btn sm cyan" data-ctrl-act="reload" ${acc.connected ? '' : 'disabled'}>Recarregar Conta</button>
          <button type="button" class="btn sm" data-ctrl-act="toggle-eco" ${acc.connected ? '' : 'disabled'}>${acc.ecoActive ? '⚡ Eco ON' : '🎮 Ligar Eco'}</button>
          <button type="button" class="btn sm" data-ctrl-act="peek" ${acc.connected ? '' : 'disabled'}>👁 Ver Tela</button>
        </div>
        <div class="btn-grid-3">
          <button type="button" class="btn sm green" data-ctrl-act="go-centro-heal" ${canAuto ? '' : 'disabled'}>🏥 Centro</button>
          <button type="button" class="btn sm" data-ctrl-act="clean-cache">🧹 RAM</button>
          <button type="button" class="btn sm danger-outline" data-ctrl-act="disconnect" ${acc.connected ? '' : 'disabled'}>Sair</button>
        </div>
      </div>

      ${towerCard}
      ${pvpCard}

      <div class="card">
        <div class="card-title-row">
          <h3>Automações do Jogo (${esc(acc.code)})</h3>
          <span class="muted" style="font-size:11px;">${canAuto ? 'WebSocket OK' : 'Offline'}</span>
        </div>
        <div class="switch-list">
          ${autoSwitch('autoPotion', 'Auto-Poção', r.potions?.summary || 'Cura automática na hunt', auto.autoPotion)}
          ${autoSwitch('autoRevive', 'Auto-Revive', 'Revive automático se o Pokémon cair', auto.autoRevive)}
          ${autoSwitch('autoVoltarHunt', 'Auto-Voltar p/ Hunt', 'Retorna à hunt automaticamente ao reviver', auto.autoVoltarHunt)}
          ${acc.id === 'c1' ? autoSwitch('pvpAutoFila', 'Auto-Fila PvP (C1)', 'Mantém fila ranqueada sem alterar os 5 Pokémon', auto.pvpAutoFila ?? acc.pvpAutoFila) : ''}
          ${autoSwitch('autoBallAteCapturar', 'Auto-Ball (até capturar)', 'Lança pokébola até capturar na hunt', auto.autoBallAteCapturar)}
        </div>
      </div>

      <div class="card">
        <div class="card-title-row">
          <h3>Mudança Rápida de Zona</h3>
          ${outRow ? `<span class="dec-pill ${esc(outRow.decision.toLowerCase())}">${esc(outRow.decision)}</span>` : ''}
        </div>
        <div class="muted" style="font-size:12px; margin-bottom:9px;">
          Melhor zona XP: <strong>${esc(xpRow?.bestZone ? `${xpRow.bestZone.nome} (Nv ${xpRow.bestZone.nivel})` : 'sem catálogo')}</strong>
          ${xpRow?.etaLabel && xpRow.etaLabel !== '--' ? ` · ETA meta: <strong>${esc(xpRow.etaLabel)}</strong>` : ''}
        </div>
        <div class="btn-grid-2">
          <button type="button" class="btn sm green" data-ctrl-act="go-zone" data-slug="${esc(xpRow?.bestZone?.slug || '')}" ${canAuto && xpRow?.bestZone?.slug ? '' : 'disabled'}>Ir p/ Melhor XP</button>
          <button type="button" class="btn sm" data-ctrl-act="go-zone" data-slug="${esc(outRow?.outlandSlug || '__outland__')}" ${canAuto ? '' : 'disabled'}>Ir p/ Outland</button>
        </div>
      </div>

      ${twitchCard}

      <div class="card">
        <div class="card-title-row">
          <h3>Rotinas Diárias &amp; Estoque</h3>
          <span class="pill-tag ${r.vip?.status === 'atencao' || r.vip?.status === 'falha' ? 'warn' : 'ok'}">${esc(r.vip?.summary || (r.vipShort ? `VIP ${r.vipShort}` : 'VIP --'))}</span>
        </div>
        <div class="muted" style="font-size:12px; margin-bottom:9px; display:flex; flex-direction:column; gap:3px;">
          <span>• Passe: <strong>${esc(r.battlePass?.summary || '--')}</strong></span>
          <span>• IdleHub: <strong>${esc(r.idleHubVote?.summary || '--')}</strong></span>
          <span>• Poções/Revive: <strong>${esc(r.potions?.summary || '--')}</strong></span>
        </div>
        <div class="btn-grid-3">
          <button type="button" class="btn sm primary" data-ctrl-act="claim-pass-one">Passe ${esc(acc.code)}</button>
          <button type="button" class="btn sm cyan" data-ctrl-act="claim-pass-all">Passe Todas</button>
          <button type="button" class="btn sm" data-ctrl-act="check-vote">IdleHub</button>
        </div>
      </div>

      ${evXpCard}
      ${autoSellCard}
    `;
    setHtmlIfChanged($('#ctrl-body'), ctrlHtml);
  }

  function renderHuntHeader(state) {
    document.querySelectorAll('#strat-sub-chips .sub-chip').forEach((b) => b.classList.toggle('active', b.dataset.stratSub === stratSubView));
    $('#strat-hunt-pane')?.classList.toggle('hidden', stratSubView !== 'hunt');
    $('#strat-body')?.classList.toggle('hidden', stratSubView !== 'outland');

    document.querySelectorAll('#hunt-acc-bar .acc-pill').forEach((b) => b.classList.toggle('active', b.dataset.huntAcc === selectedHuntAcc));
    const ds = state.diaSazonal;
    const badge = $('#hunt-day-badge');
    const meta = $('#hunt-day-meta');
    if (badge) {
      badge.textContent = ds?.tipo ? `Dia: ${TIPO_PT_MAP[ds.tipo] || ds.tipo}` : 'Dia: --';
      badge.className = ds?.tipo ? 'pill-tag cyan' : 'pill-tag';
    }
    if (meta) {
      meta.textContent = ds?.tipo
        ? `Tipagem do Dia (${TIPO_PT_MAP[ds.tipo] || ds.tipo}): 2× dano / ¼ dano sofrido no Mapa`
        : 'Aguardando diaSazonal do jogo (ou selecione manualmente abaixo)';
    }

    const sel = $('#hunt-poke-sel');
    if (sel && document.activeElement !== sel) {
      const acc = (state.accounts || []).find((a) => a.id === selectedHuntAcc);
      const party = Array.isArray(acc?.party) ? acc.party : [];
      const curVal = sel.value;
      const optsHtml = `<option value="">Ativo atual${party[0] ? ` (${esc(party[0].nome)} Nv ${party[0].level})` : ''}</option>`
        + party.map((pk) => `<option value="${esc(pk.id)}">${pk.shiny ? '★ ' : ''}${esc(pk.nome)} Nv ${pk.level}${pk.tmAoe ? ' [AoE]' : ''}${pk.active ? ' (Ativo)' : ''}</option>`).join('');
      if (htmlSigCache.get(sel) !== optsHtml) {
        htmlSigCache.set(sel, optsHtml);
        sel.innerHTML = optsHtml;
        if (curVal && party.some((p) => String(p.id) === curVal)) sel.value = curVal;
      }
    }
  }

  function renderHuntResults(data) {
    const host = $('#hunt-results');
    if (!host) return;
    if (!data) return;
    if (!data.ok) {
      setHtmlIfChanged(host, `<div class="auth-error">${esc(data.error || 'Falha ao calcular /hunt.')}</div>`);
      return;
    }
    const rec = data.recommendation || {};
    const ds = data.diaSazonal || {};
    const pk = data.pokemon || {};
    const cur = data.currentHunt;
    const best = data.bestHunt;
    const bx = data.bonusXp || {};
    const recCls = rec.action === 'TROCAR' ? 'warn' : 'ok';

    const recCard = `
      <div class="card" style="${rec.action === 'TROCAR' ? 'border-color:rgba(245,158,11,0.55);' : 'border-color:rgba(16,185,129,0.5);'}">
        <div class="card-title-row">
          <h3>${pk.shiny ? '★ ' : ''}${esc(pk.nome)} Nv ${fmtNum(pk.level)} ${pk.tmAoe ? '[AoE]' : ''}</h3>
          <span class="pill-tag ${recCls}">${rec.action === 'TROCAR' ? `+${rec.deltaPct}% XP/h` : 'Top #1'}</span>
        </div>
        <div class="muted" style="font-size:11.5px; margin-bottom:7px;">
          Tipos: <strong>${esc((pk.tipos || []).join('/'))}</strong>
          ${ds.tipoAplicado ? ` · Dia Sazonal: <strong>${esc(ds.tipoLabel)}</strong>${ds.pkBuff2x ? ' <strong style="color:#86efac;">(SEU 2× BUFF!)</strong>' : ''}${ds.escudoNovato ? ' · Shield Novato' : ''}` : ' · Sem Tipagem do Dia'}
          · Bônus XP: <strong>${bx.treinador || 1}×</strong>${data.bicicleta ? ` · 🚲 ${esc(data.bicicleta.rar)}` : ''}
        </div>
        <div style="font-size:12.5px; color:var(--text); margin-bottom:9px;">${esc(rec.summary || '')}</div>
        ${cur ? `
          <div class="kpi-grid" style="grid-template-columns:repeat(2,1fr); margin-bottom:9px;">
            <div class="kpi"><small>Atual: ${esc(cur.nome)}</small><strong>${fmtCompact(cur.xpTreinadorH)} XP/h</strong></div>
            <div class="kpi xp"><small>#1: ${esc(best?.nome || '--')}</small><strong>${best ? fmtCompact(best.xpTreinadorH) : '--'} XP/h</strong></div>
          </div>
        ` : ''}
        ${rec.action === 'TROCAR' && best?.slug ? `<button type="button" class="btn sm green" data-hunt-go="${esc(best.slug)}">🚀 Ir p/ ${esc(best.nome)} agora</button>` : ''}
      </div>
    `;

    const rowsHtml = (data.topHunts || []).map((h) => {
      const cls = `hunt-row${h.isCurrent ? ' current' : ''}${h.rank === 1 ? ' top1' : ''}${h.mortesH >= 1 || h.umHit ? ' risk' : ''}`;
      return `
        <div class="${cls}">
          <div class="row between">
            <div style="min-width:0;">
              <strong>#${h.rank} ${esc(h.nome)}</strong>
              <span class="muted" style="font-size:11px;"> Nv ${fmtNum(h.nivel)} · ${esc(h.regiao)}</span>
            </div>
            <div class="row" style="gap:4px;">
              ${h.isCurrent ? '<span class="pill-tag cyan">Atual</span>' : ''}
              ${h.mobTemTipoDia ? '<span class="pill-tag warn">Dia ¼×</span>' : ''}
              ${h.mortesH >= 1 || h.umHit ? `<span class="pill-tag" style="border-color:rgba(239,68,68,0.5);color:#fca5a5;">☠ ${h.umHit ? '1-hit' : `${h.mortesH}/h`}</span>` : ''}
            </div>
          </div>
          <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr);">
            <div class="kpi xp"><small>XP/h</small><strong>${fmtCompact(h.xpTreinadorH)}</strong></div>
            <div class="kpi gold"><small>Ouro/h</small><strong>${fmtCompact(h.ouroH)}</strong></div>
            <div class="kpi"><small>Abates/h</small><strong>${fmtNum(h.kph)}</strong></div>
          </div>
          <div class="row between" style="font-size:11.5px;">
            <span class="muted">Efet: <strong>${h.efetividade}×</strong> · TTK ${h.ttk != null ? `${h.ttk}s` : '--'}${h.melhorGolpe ? ` · ${esc(h.melhorGolpe)}` : ''}</span>
            <button type="button" class="btn sm auto-w ${h.isCurrent ? '' : 'cyan'}" data-hunt-go="${esc(h.slug)}" ${h.isCurrent ? 'disabled' : ''}>${h.isCurrent ? 'Aqui' : 'Ir'}</button>
          </div>
        </div>
      `;
    }).join('');

    setHtmlIfChanged(host, recCard + rowsHtml);
  }

  async function runHuntAnalysis() {
    if (huntLoading) return;
    huntLoading = true;
    const btn = $('#btn-run-hunt');
    if (btn) { btn.disabled = true; btn.textContent = 'Calculando /Hunt...'; }
    try {
      const payload = {
        accountId: selectedHuntAcc,
        pokemonId: $('#hunt-poke-sel')?.value || '',
        tipoDoDiaOverride: $('#hunt-day-sel')?.value || 'auto',
        ordem: $('#hunt-order-sel')?.value || 'xp',
        area: $('#hunt-area-sel')?.value || 'mapa',
        limit: 15,
      };
      const res = await apiFetch('/api/mobile/hunt-analyze', 'POST', payload, 20_000);
      lastHuntResult = res.data || { ok: false, error: 'Sem resposta do servidor.' };
      renderHuntResults(lastHuntResult);
      if (!res.ok) showToast(lastHuntResult.error || 'Erro no /Hunt.', 'err');
    } catch (e) {
      if (e.isAuth) { saveToken(''); showAuth(e.message); }
      else {
        renderHuntResults({ ok: false, error: e.message || 'Erro de rede' });
        showToast(`Erro /Hunt: ${e.message || 'rede'}`, 'err');
      }
    } finally {
      huntLoading = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Calcular Melhor /Hunt Agora'; }
    }
  }

  function renderCalcSubView() {
    document.querySelectorAll('#calc-sub-chips .sub-chip').forEach((b) => b.classList.toggle('active', b.dataset.calcSub === calcSubView));
    $('#calc-pvp-pane')?.classList.toggle('hidden', calcSubView !== 'pvp');
    $('#calc-xp-pane')?.classList.toggle('hidden', calcSubView !== 'xp');
  }

  function renderCalcPvpResult(data) {
    const host = $('#mob-calc-pvp-out');
    if (!host) return;
    if (!data || !data.ok) {
      setHtmlIfChanged(host, `<div class="auth-error">${esc(data?.error || 'Erro ao simular Pokémon.')}</div>`);
      return;
    }
    lastCalcPvpData = data;
    const sim = data.simulation;
    const p = data.parsed;

    // Popula dropdown de evoluções preservando seleção atual
    const sel = $('#mob-calc-target-sp');
    if (sel && Array.isArray(data.destinations)) {
      const opts = data.destinations.map((d) => `<option value="${d.id}">${esc(d.name)} (${d.kind === 'mega' ? 'Mega' : (d.kind === 'final' ? 'Final' : 'Base')})</option>`).join('');
      if (htmlSigCache.get(sel) !== opts) {
        htmlSigCache.set(sel, opts);
        sel.innerHTML = opts;
      }
      sel.value = String(data.targetSpeciesId);
    }

    const st = sim.stats || {};
    const warnHtml = Array.isArray(sim.ivLossWarnings) && sim.ivLossWarnings.length
      ? `<div class="transfer-box atencao" style="margin-top:8px;">⚠ ${sim.ivLossWarnings.map((w) => esc(w)).join(' · ')}</div>`
      : '';
    const compHtml = Array.isArray(data.comparisons) && data.comparisons.length > 1
      ? `
        <div class="card">
          <div class="card-title-row"><h3>Evoluções &amp; Megas (Nv ${fmtNum(data.targetLevel)})</h3><span class="muted" style="font-size:11px;">Toque p/ escolher</span></div>
          <table class="calc-table">
            <thead><tr><th>Forma</th><th>Alc</th><th>Sem Z</th><th>Com Z</th></tr></thead>
            <tbody>
              ${data.comparisons.map((c) => `
                <tr class="${c.speciesId === data.targetSpeciesId ? 'sel' : ''}" data-calc-pick-sp="${c.speciesId}" style="cursor:pointer;">
                  <td><strong>${esc(c.nome)}</strong></td>
                  <td>${c.alc}${c.alc >= 2 ? '🏹' : '🗡️'}</td>
                  <td>${fmtNum(c.poderSemZ)}</td>
                  <td style="color:#7dd3fc;"><strong>${fmtNum(c.poderComZ)}</strong></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `
      : '';

    setHtmlIfChanged(host, `
      <div class="card" style="border-color:rgba(34,211,238,0.5);">
        <div class="card-title-row">
          <h3>${p.shiny ? '★ ' : ''}${esc(sim.targetName)} · Nv ${fmtNum(data.targetLevel)}</h3>
          <span class="pill-tag cyan">N=${sim.nivelEfetivo} · ${sim.alc}${sim.alc >= 2 ? '🏹' : '🗡️'}</span>
        </div>
        <div class="muted" style="font-size:11.5px; margin-bottom:8px;">
          ${esc((sim.tipos || []).join(' / '))} · P${p.potencia} · Q ${Number(p.quality).toFixed(3)}${sim.pasNome ? ` · Passiva: ${esc(sim.pasNome)}` : ''}
        </div>
        <div class="kpi-grid" style="grid-template-columns:repeat(2,1fr); margin-bottom:9px;">
          <div class="kpi"><small>Poder PvP (sem Z)</small><strong>${fmtNum(sim.poderSemZ)}</strong></div>
          <div class="kpi xp"><small>Poder PvP (com Z-Move)</small><strong>${fmtNum(sim.poderComZ)}</strong></div>
        </div>
        <div class="calc-stat-grid">
          <div class="calc-stat-box"><small>HP Combate</small><strong>${fmtNum(st.hpCombate)}</strong></div>
          <div class="calc-stat-box"><small>ATK / SP.ATK</small><strong>${fmtNum(st.atk)} / ${fmtNum(st.spAtk)}</strong></div>
          <div class="calc-stat-box"><small>DEF Média</small><strong>${fmtNum(Math.round(st.defMedia || 0))}</strong></div>
          <div class="calc-stat-box"><small>DEF</small><strong>${fmtNum(st.def)}</strong></div>
          <div class="calc-stat-box"><small>SP.DEF</small><strong>${fmtNum(st.spDef)}</strong></div>
          <div class="calc-stat-box"><small>SPD</small><strong>${fmtNum(st.speed)}</strong></div>
        </div>
        ${warnHtml}
      </div>
      ${compHtml}
    `);
  }

  async function runCalcPvp(overrideTargetSp = null, fromPaste = false) {
    const fichaText = ($('#mob-calc-ficha')?.value || '').trim();
    const species = ($('#mob-calc-species')?.value || '').trim();
    if (!fichaText && !species) {
      showToast('Cole uma ficha ou digite uma espécie (ex: Eevee, Tyranitar).', 'warn');
      return;
    }
    const payload = {
      mode: 'pvp-sim',
      fichaText,
      species,
      level: Number($('#mob-calc-lv')?.value) || 1000,
      targetSpeciesId: overrideTargetSp != null ? Number(overrideTargetSp) : (Number($('#mob-calc-target-sp')?.value) || 0),
      targetLevel: Number($('#mob-calc-target-lv')?.value) || 3000,
      potencia: Number($('#mob-calc-pot')?.value) || 1,
      quality: Number($('#mob-calc-q')?.value) || 1.1,
      ivDefault: Number($('#mob-calc-iv')?.value) || 22,
      shiny: !!$('#mob-calc-shiny')?.checked,
      comZmove: fromPaste ? null : !!$('#mob-calc-zmove')?.checked,
    };
    try {
      const res = await apiFetch('/api/mobile/calc', 'POST', payload, 10_000);
      renderCalcPvpResult(res.data || { ok: false, error: 'Erro ao calcular.' });
      if (res.ok && res.data?.parsed && fichaText) {
        $('#mob-calc-species').value = res.data.parsed.nome || '';
        $('#mob-calc-lv').value = String(res.data.parsed.level || 1000);
        $('#mob-calc-pot').value = String(res.data.parsed.potencia || 1);
        $('#mob-calc-q').value = String(res.data.parsed.quality || 1.1);
        $('#mob-calc-shiny').checked = !!res.data.parsed.shiny;
        $('#mob-calc-zmove').checked = !!res.data.parsed.comZmove;
      }
    } catch (e) {
      if (e.isAuth) { saveToken(''); showAuth(e.message); }
      else renderCalcPvpResult({ ok: false, error: e.message || 'Erro de rede' });
    }
  }

  async function runCalcXpEta(accIdOverride = '') {
    const accMatch = accIdOverride && lastState
      ? (lastState.accounts || []).find((a) => a.id === accIdOverride)
      : null;
    const curLvVal = Number($('#mob-xp-cur-lv')?.value) || 0;
    const currentXp = (accMatch && accMatch.xp != null && Number(accMatch.level) === curLvVal) ? Number(accMatch.xp) : null;
    const payload = {
      mode: 'xp-eta',
      accountId: accIdOverride || '',
      currentLevel: curLvVal,
      currentXp,
      targetLevel: Number($('#mob-xp-tgt-lv')?.value) || 0,
      xpPerHour: ($('#mob-xp-rate')?.value || '').trim(),
      eventPct: Number($('#mob-xp-ev')?.value) || 0,
      rateAlreadyIncludesEvent: !!$('#mob-xp-inc-ev')?.checked,
    };
    try {
      const res = await apiFetch('/api/mobile/calc', 'POST', payload, 10_000);
      const d = res.data;
      const host = $('#mob-calc-xp-out');
      if (!d || !d.ok) {
        setHtmlIfChanged(host, `<div class="auth-error">${esc(d?.error || 'Informe nível atual, nível alvo e XP/h.')}</div>`);
        return;
      }
      const etaDate = d.etaTimestamp ? new Date(d.etaTimestamp).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '--';
      setHtmlIfChanged(host, `
        <div class="card" style="border-color:rgba(16,185,129,0.5);">
          <div class="card-title-row">
            <h3>Nv ${fmtNum(d.currentLevel)} → Nv ${fmtNum(d.targetLevel)}</h3>
            <span class="pill-tag ok">${esc(d.tempoFormatado || '--')}</span>
          </div>
          <div class="kpi-grid" style="grid-template-columns:repeat(2,1fr); margin-bottom:8px;">
            <div class="kpi xp"><small>XP/h Efetivo</small><strong>${fmtCompact(d.taxaEfetiva)}</strong></div>
            <div class="kpi gold"><small>XP Faltando</small><strong>${fmtCompact(d.xpRestante)}</strong></div>
          </div>
          <div class="muted" style="font-size:12px;">
            Previsão: <strong>${esc(etaDate)}</strong>
            ${d.tempoSemEventoFormatado && d.eventPct > 0 ? `<br>Sem evento (+0%): <strong>${esc(d.tempoSemEventoFormatado)}</strong> (evento +${d.eventPct}% economiza tempo!)` : ''}
          </div>
        </div>
      `);
    } catch (e) {
      if (e.isAuth) { saveToken(''); showAuth(e.message); }
      else setHtmlIfChanged($('#mob-calc-xp-out'), `<div class="auth-error">${esc(e.message || 'Erro de rede')}</div>`);
    }
  }

  function renderEstrategiaView(state) {
    renderHuntHeader(state);
    if (stratSubView !== 'outland') return;
    const stratHost = $('#strat-body');
    const st = state.strategy;
    if (!st) {
      setHtmlIfChanged(stratHost, '<div class="card muted">Dados estratégicos indisponíveis no momento.</div>');
      return;
    }
    // Preserva inputs enquanto o usuário digita no formulário de Outland durante o polling de 4s
    const editingOutlandForm = !!(stratHost && document.activeElement && stratHost.contains(document.activeElement) && document.activeElement.closest?.('#frm-mob-outland'));
    if (editingOutlandForm) return;
    const out = st.outland || {};
    const ev = out.evento || {};
    const cfg = st.config || {};
    const goals = st.goals || {};
    const xpOpt = st.xpOptimizer || {};
    const r = goals.resources || {};

    const evBadge = ev.active
      ? `<span class="pill-tag ${ev.farmPct >= (cfg.outland?.minFarmEventPct ?? 20) ? 'ok' : 'warn'}">+${ev.farmPct}% Farm · +${ev.xpTreinadorPct}% XP</span>`
      : '<span class="pill-tag">Sem evento ativo</span>';

    const outCards = (out.accounts || []).map((a) => {
      const xpRow = (xpOpt.accounts || []).find((x) => x.id === a.id);
      const bestSlug = xpRow?.bestZone?.slug || '';
      return `
        <div class="card">
          <div class="card-title-row">
            <h3>${esc(a.id.toUpperCase())} · Nv ${fmtNum(a.level)} (${esc(a.zoneDisplay)})</h3>
            <span class="dec-pill ${esc(a.decision.toLowerCase())}">${esc(a.decision)}</span>
          </div>
          <div class="muted" style="font-size:12px; margin-bottom:6px;">
            Tier ${a.tier.tier} (×${a.tier.mult})${a.tier.nextMinLevel ? ` → próx. Nv ${a.tier.nextMinLevel} (+${a.tier.nextGainPct}% perm.)` : ''} · Mín. rec.: <strong>+${a.recommendedMinPct}%</strong>
          </div>
          <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr); margin-bottom:7px;">
            <div class="kpi xp"><small>XP/h Atual</small><strong>${xpRow?.xpH != null ? fmtCompact(xpRow.xpH) : '--'}</strong></div>
            <div class="kpi gold"><small>Outland EV/h</small><strong>~${fmtCompact(a.outlandEvNowPerH)}</strong></div>
            <div class="kpi"><small>Normal/h</small><strong>~${fmtCompact(a.normalGoldEstPerH)}</strong></div>
          </div>
          <div style="font-size:12px; color:var(--text-soft); margin-bottom:8px;">${esc(a.reason)}</div>
          <div class="btn-grid-2">
            <button type="button" class="btn sm ${a.decision === 'ENTRAR' ? 'green' : ''}" data-strat-zone="${esc(a.id)}" data-slug="${esc(a.outlandSlug || '__outland__')}" ${a.connected ? '' : 'disabled'}>Ir p/ Outland</button>
            <button type="button" class="btn sm ${a.decision === 'SAIR' ? 'cyan' : ''}" data-strat-zone="${esc(a.id)}" data-slug="${esc(bestSlug)}" ${a.connected && bestSlug ? '' : 'disabled'}>Ir p/ Melhor XP</button>
          </div>
        </div>
      `;
    }).join('');

    const goalsHtml = (goals.goals || []).filter((g) => g.enabled).map((g) => `
      <div class="card">
        <div class="card-title-row">
          <h3>#${g.priority} ${esc(g.title)}</h3>
          <span class="src-tag ${esc(g.priceSource)}">${esc(g.priceSourceLabel)}</span>
        </div>
        <div class="row between muted" style="font-size:12px; margin-bottom:5px;">
          <span>${esc(g.progressLabel)}</span>
          <strong>${g.progressPct}%</strong>
        </div>
        <div class="xp-bar" style="margin-bottom:7px;"><div class="xp-fill" style="width:${Math.min(100, Math.max(0, g.progressPct))}%"></div></div>
        <div style="font-size:12px; color:var(--text-soft);">➜ ${esc(g.nextAction)}</div>
      </div>
    `).join('');

    const stratHtml = `
      <div class="card">
        <div class="card-title-row">
          <h3>Planejador de Outland &amp; Vento de Farm</h3>
          ${evBadge}
        </div>
        <div style="font-size:12px; color:var(--text-soft); margin-bottom:10px;">
          ${esc(out.ruleCritique?.verdict || 'Configure o bônus mínimo abaixo.')}
        </div>
        <form id="frm-mob-outland" class="stack" style="gap:8px;">
          <div class="form-grid-2">
            <label class="field">
              <span>Mín. Evento Farm (%)</span>
              <input id="mob-min-farm" type="number" min="0" max="300" value="${Number(cfg.outland?.minFarmEventPct ?? 20)}">
            </label>
            <label class="field">
              <span>Mín. C1 (%)</span>
              <input id="mob-min-c1" type="number" min="0" max="300" value="${Number(cfg.outland?.accountMinFarmPct?.c1 ?? 50)}">
            </label>
          </div>
          <label class="row" style="font-size:12.5px; color:var(--text-soft);">
            <input id="mob-xp-first" type="checkbox" ${cfg.outland?.ignoreIfXpEventHigher !== false ? 'checked' : ''} style="width:18px; height:18px;">
            <span>Priorizar XP quando Evento XP &gt; Farm</span>
          </label>
          <button type="submit" class="btn sm cyan">Salvar Regra de Outland</button>
        </form>
      </div>

      ${outCards}

      <div class="card">
        <div class="card-title-row">
          <h3>Objetivos Estratégicos (4 Contas)</h3>
          <span class="muted" style="font-size:11.5px;">${fmtCompact(r.totalGoldH || 0)}/h</span>
        </div>
        <div class="kpi-grid" style="margin-bottom:8px;">
          <div class="kpi gold"><small>Gold Total</small><strong>${fmtCompact(r.totalGold || 0)}</strong></div>
          <div class="kpi orb"><small>Gemas</small><strong>${fmtNum(r.totalOrbs || 0)}</strong></div>
          <div class="kpi"><small>Frag Z-Move</small><strong>${r.zmoveFrags || 0}/10</strong></div>
          <div class="kpi"><small>Frag Bike</small><strong>${r.bikeFrags || 0}/10</strong></div>
        </div>
        ${goals.topRecommendation ? `<div class="progress-box"><strong>Próxima ação #1:</strong><div class="progress-detail">${esc(goals.topRecommendation.action)}</div></div>` : ''}
      </div>

      ${goalsHtml}
    `;
    setHtmlIfChanged(stratHost, stratHtml);
  }

  function renderMercadoView(state) {
    const mkt = state.market || {};
    const metaEl = $('#mkt-sync-meta');
    if (metaEl) {
      if (mkt.itemsSyncedAt) {
        const ageMin = Math.max(0, Math.round((Date.now() - mkt.itemsSyncedAt) / 60_000));
        metaEl.textContent = ageMin < 1 ? 'Cotações sincronizadas agora' : `Cotações sincronizadas há ${ageMin}m`;
      } else {
        metaEl.textContent = 'Toque em "Cotações" para puxar preços ao vivo (market.itens)';
      }
    }
    const scanBadge = $('#mkt-scan-badge');
    if (scanBadge) {
      if (mkt.scanStatus?.running) {
        scanBadge.className = 'src-tag ao_vivo';
        scanBadge.textContent = `Varrendo ${mkt.scanStatus.progress}`;
      } else {
        scanBadge.className = 'src-tag';
        scanBadge.textContent = mkt.canBuyFlip ? 'PC + Compra' : 'Modo Alerta';
      }
    }
    document.querySelectorAll('#mkt-cat-chips .sub-chip').forEach((b) => b.classList.toggle('active', b.dataset.mktCat === marketCategory));

    const host = $('#mkt-body');
    if (marketCategory === 'zmove') {
      const zm = mkt.zmove;
      if (!zm) { setHtmlIfChanged(host, '<div class="card muted">Sem dados do Z-Move. Toque em "Cotações".</div>'); return; }
      const offersHtml = (zm.openOffers || []).length
        ? `<div class="sub-section"><div class="sub-title"><span>Menores ofertas abertas</span><span>${zm.openOffers.length}</span></div><div class="event-list">${zm.openOffers.slice(0, 6).map((o) => `<div class="ev-item"><span class="ev-time">${o.moeda === 'orb' ? `${fmtNum(o.preco)} 💎` : fmtCompact(o.preco)}</span><span class="ev-text">×${o.qtd} · ${esc(o.vendedor || 'vendedor')}</span></div>`).join('')}</div></div>`
        : '';
      setHtmlIfChanged(host, `
        <div class="card">
          <div class="card-title-row">
            <h3>Fragmento de Z-Move (#59194)</h3>
            <span class="src-tag ${esc(zm.quote.source)}">${esc(zm.quote.sourceLabel)}</span>
          </div>
          <div class="kpi-grid" style="grid-template-columns:repeat(2,1fr); margin-bottom:8px;">
            <div class="kpi gold"><small>Unitário Gold</small><strong>${zm.quote.gold ? fmtCompact(zm.quote.gold) : '--'}</strong></div>
            <div class="kpi orb"><small>Unitário Gemas</small><strong>${zm.quote.orbs ? `${fmtNum(zm.quote.orbs)} 💎` : '--'}</strong></div>
            <div class="kpi"><small>10 Peças Gold</small><strong>${zm.set10Gold ? fmtCompact(zm.set10Gold) : '--'}</strong></div>
            <div class="kpi"><small>10 Peças Gemas</small><strong>${zm.set10Orbs ? `${fmtNum(zm.set10Orbs)} 💎` : '--'}</strong></div>
          </div>
          <div style="font-size:12px; color:var(--text-soft); margin-bottom:10px;">${esc(zm.reason)}</div>
          ${offersHtml}
          <button type="button" class="btn sm cyan" style="margin-top:8px;" data-mkt-ver="zmove">Ver Detalhes / Abrir no Mercado</button>
        </div>
      `);
      return;
    }

    if (marketCategory === 'bikes') {
      const bk = mkt.bikes;
      if (!bk) { setHtmlIfChanged(host, '<div class="card muted">Toque em "Cotações" para ler preços de Bicicletas.</div>'); return; }
      const craftCard = `
        <div class="card">
          <div class="card-title-row">
            <h3>Craft: 10× Frag. Bicicleta (#70013)</h3>
            <span class="src-tag ${esc(bk.fragQuote.source)}">${esc(bk.fragQuote.sourceLabel)}</span>
          </div>
          <div style="font-size:12.5px;">Custo craft: <strong>${bk.craft10Gold ? fmtCompact(bk.craft10Gold) : '--'}</strong> ou <strong>${bk.craft10Orbs ? `${fmtNum(bk.craft10Orbs)} 💎` : '--'}</strong></div>
          <div class="muted" style="font-size:11.5px; margin-top:3px;">Comum (+100% / 2× passo) dá o melhor ROI. Só compre pronta abaixo do craft.</div>
        </div>
      `;
      const itemsHtml = (bk.items || []).map((b, idx) => `
        <div class="card">
          <div class="card-title-row">
            <h3>🚲 ${esc(b.rotulo)} (+${b.speedBonusPct}%)</h3>
            <span class="src-tag ${esc(b.quote.source)}">${esc(b.quote.sourceLabel)}</span>
          </div>
          <div class="row between" style="font-size:12.5px; margin-bottom:5px;">
            <span><strong>${b.quote.gold ? fmtCompact(b.quote.gold) : '--'}</strong> · <strong>${b.quote.orbs ? `${fmtNum(b.quote.orbs)} 💎` : '--'}</strong></span>
            ${b.isBargain ? '<span class="pill-tag ok">Dentro do teto!</span>' : ''}
          </div>
          <div style="font-size:12px; color:var(--text-soft); margin-bottom:8px;">${esc(b.reason)}</div>
          <button type="button" class="btn sm" data-mkt-ver="bike" data-idx="${idx}">Ver Detalhes / Mercado</button>
        </div>
      `).join('');
      setHtmlIfChanged(host, craftCard + itemsHtml);
      return;
    }

    if (marketCategory === 'shiny') {
      const sf = mkt.shinyFarmers;
      const offers = sf?.offers || [];
      const guide = sf?.guide || [];
      const offersHtml = offers.length
        ? offers.map((o, idx) => `
            <div class="card" style="${o.isGoodDeal ? 'border-color:rgba(16,185,129,0.5);' : ''}">
              <div class="card-title-row">
                <h3>✨ ${esc(o.nome)} Nv ${o.level}</h3>
                <span class="pill-tag ${o.isGoodDeal ? 'ok' : ''}">${o.moeda === 'orb' ? `${fmtNum(o.preco)} 💎` : fmtCompact(o.preco)}</span>
              </div>
              <div class="muted" style="font-size:11.5px; margin-bottom:5px;">P${o.potencia}${o.nota != null ? ` · Nota ${o.nota.toFixed(2)}` : ''}${o.discountPct != null ? ` · ${o.discountPct >= 0 ? `−${o.discountPct}%` : `+${Math.abs(o.discountPct)}%`} vs med.` : ''}</div>
              <div style="font-size:12px; color:var(--text-soft); margin-bottom:8px;">${esc(o.reason)}</div>
              <button type="button" class="btn sm cyan" data-mkt-ver="shiny-offer" data-idx="${idx}">Ver Oferta #${o.anuncioId}</button>
            </div>
          `).join('')
        : '<div class="card muted">Nenhuma oferta Shiny aberta varrida ainda. Toque em <strong>"Varrer Shiny"</strong> acima.</div>';

      const guideHtml = `
        <div class="card">
          <div class="card-title-row"><h3>Guia de Espécies (Shiny Farmers)</h3><span class="muted" style="font-size:11px;">${guide.length} linhas</span></div>
          <div class="stack" style="gap:8px;">
            ${guide.map((g, idx) => `
              <div class="switch-row">
                <div class="switch-info">
                  <strong>✨ ${esc(g.finalName)} (${esc(g.offStatName)} ${g.offStatBase} · Spd ${g.speedBase})</strong>
                  <small>${g.finalSales.orbMedian ? `Mediana: ${fmtNum(g.finalSales.orbMedian)} 💎` : 'Sem vendas no cache'}${g.bestPre?.orbMedian ? ` · ${g.bestPre.name}: ${fmtNum(g.bestPre.orbMedian)} 💎` : ''}</small>
                </div>
                <button type="button" class="btn sm auto-w" data-mkt-ver="shiny-guide" data-idx="${idx}">Ver</button>
              </div>
            `).join('')}
          </div>
        </div>
      `;
      setHtmlIfChanged(host, offersHtml + guideHtml);
      return;
    }

    // Achadinhos / Radar
    const list = mkt.achadinhos || [];
    if (!list.length) {
      setHtmlIfChanged(host, '<div class="card muted">Nenhum achadinho ou oferta capturada ainda. Toque em <strong>"Vitrine"</strong> acima (ou acesse pelo PC Principal com Flip sincronizado).</div>');
      return;
    }
    setHtmlIfChanged(host, list.map((o, idx) => `
      <div class="card" style="${o.tier === 'INSANO' || o.tier === 'ACHADINHO' ? 'border-color:rgba(16,185,129,0.5);' : ''}">
        <div class="card-title-row">
          <h3>${o.shiny ? '✨ ' : ''}${esc(o.nome)} Nv ${o.level}</h3>
          <span class="pill-tag ${o.tier === 'INSANO' || o.tier === 'ACHADINHO' ? 'ok' : 'cyan'}">${esc(o.tier)}</span>
        </div>
        <div class="row between" style="font-size:12.5px; margin-bottom:4px;">
          <strong>${o.moeda === 'orb' ? `${fmtNum(o.preco)} 💎` : fmtCompact(o.preco)}</strong>
          <span class="muted">${o.nota != null ? `Nota ${o.nota}` : ''}${o.discountPct != null ? ` · −${o.discountPct}%` : ''}${o.netProfitGold ? ` · +${fmtCompact(o.netProfitGold)} líq` : ''}</span>
        </div>
        <div style="font-size:12px; color:var(--text-soft); margin-bottom:8px;">${esc(o.motivo || 'Oferta aberta no mercado')}</div>
        <div class="btn-row">
          <button type="button" class="btn sm cyan" data-mkt-ver="achadinho" data-idx="${idx}">Ver Detalhes</button>
          ${mkt.canBuyFlip && o.canBuyNow ? `<button type="button" class="btn sm primary auto-w" data-mkt-buy="${idx}">Comprar</button>` : ''}
        </div>
      </div>
    `).join(''));
  }

  function renderAlertasView(state) {
    const alerts = Array.isArray(state.alerts) ? state.alerts : [];
    if (!alerts.length) {
      setHtmlIfChanged($('#alerts-body'), `
        <div class="card">
          <strong style="color:#86efac;">Tudo em ordem!</strong>
          <div class="muted" style="margin-top:4px; font-size:12.5px;">Nenhum alerta crítico ou pendente no momento. Farm, Mini-PC e oportunidades continuam sendo monitorados.</div>
        </div>
      `);
      return;
    }
    setHtmlIfChanged($('#alerts-body'), alerts.map((al) => `
      <div class="alert-card ${esc(al.severity)}">
        <div class="row between">
          <strong style="font-size:13.5px;">${esc(al.title)}</strong>
          <span class="muted" style="font-size:10.5px;">${fmtClock(al.ts)}</span>
        </div>
        <div style="font-size:12px; color:var(--text-soft);">${esc(al.detail)}</div>
        <div style="margin-top:4px;">
          <button type="button" class="btn sm auto-w" data-alert-jump="${esc(al.jumpTab || 'contas')}" data-alert-acc="${esc(al.accountId || '')}">Abrir →</button>
        </div>
      </div>
    `).join(''));
  }

  function renderActiveView(state) {
    if (activeView === 'contas') renderContasView(state);
    else if (activeView === 'controle') renderControleView(state);
    else if (activeView === 'estrategia') renderEstrategiaView(state);
    else if (activeView === 'calc') renderCalcSubView();
    else if (activeView === 'mercado') renderMercadoView(state);
    else if (activeView === 'alertas') renderAlertasView(state);
  }

  function renderState(state) {
    lastState = state;
    renderMiniBanner(state);
    updateAccountDots(state.accounts);

    const badge = $('#nav-alerts-badge');
    const totalAl = state.summary?.alertsCount || 0;
    const critAl = state.summary?.criticalAlertsCount || 0;
    if (badge) {
      if (totalAl > 0) {
        badge.textContent = String(totalAl > 99 ? '99+' : totalAl);
        badge.className = `nav-badge ${critAl > 0 ? '' : 'warn'}`;
      } else {
        badge.className = 'nav-badge hidden';
      }
    }

    renderActiveView(state);
    $('#last-sync-txt').textContent = `Última leitura: ${fmtClock(state.updatedAt)}`;
  }

  async function refreshState(manual = false) {
    if (fetching || !token) return;
    fetching = true;
    const refBtn = $('#btn-refresh');
    if (manual && refBtn) refBtn.classList.add('spinning');
    try {
      const res = await apiFetch('/api/mobile/state', 'GET');
      if (!res.ok) { showToast(res.data?.error || 'Falha ao ler estado do Hub.', 'err'); return; }
      showApp();
      renderState(res.data);
      if (manual) showToast('Estado atualizado!', 'ok', 1600);
    } catch (e) {
      if (e.isAuth) { saveToken(''); showAuth(e.message); }
      else {
        const banner = $('#mini-banner');
        if (banner) banner.className = 'mini-banner bad';
        if ($('#mini-status-label')) $('#mini-status-label').textContent = 'Sem conexão com o servidor';
        if ($('#mini-status-meta')) $('#mini-status-meta').textContent = `${e.message || 'Verifique Tailscale / 4G'} · Farm no Mini-PC não é afetado`;
        showToast(`Sem resposta do servidor (${e.message || 'rede'}).`, 'err');
      }
    } finally {
      fetching = false;
      if (refBtn) refBtn.classList.remove('spinning');
    }
  }

  async function triggerReturnToMini(accId) {
    if (!accId || localSubmitting.has(accId)) return;
    pendingConfirmReturn.delete(accId);
    localSubmitting.add(accId);
    if (lastState) renderActiveView(lastState);
    try {
      const res = await apiFetch('/api/mobile/return-to-mini', 'POST', { accountId: accId });
      if (!res.ok) showToast(res.data?.error || `Falha ao retornar ${accId.toUpperCase()}.`, 'err');
      else if (res.data?.duplicate) showToast(res.data.message || 'Solicitação já em andamento.', 'warn');
      else showToast(`Retomada enviada para ${accId.toUpperCase()} — feche a aba do PokeIdle no celular e aguarde ficar 🟢 Farm confirmado.`, 'warn', 5200);
      if (res.data?.state) renderState(res.data.state);
      else await refreshState(false);
      // Como a retomada suave (clicar "Jogar aqui") costuma confirmar em 2-5s, agenda 2 leituras rápidas
      if (res.ok) {
        setTimeout(() => { if (!document.hidden && token) refreshState(false); }, 2200);
        setTimeout(() => { if (!document.hidden && token) refreshState(false); }, 5500);
      }
    } catch (e) {
      if (e.isAuth) { saveToken(''); showAuth(e.message); }
      else showToast(`Erro de rede: ${e.message || 'sem resposta'}`, 'err');
    } finally {
      localSubmitting.delete(accId);
      if (lastState) renderActiveView(lastState);
    }
  }

  function openConfirmSpendModal({ title, summary, costText, onConfirm }) {
    openModal({
      title: `Confirmar: ${title}`,
      bodyHtml: `
        <div class="progress-box" style="border-color:rgba(245,158,11,0.5);">
          <strong style="color:#fde68a;">Esta ação gasta recursos da sua conta!</strong>
          <div style="margin-top:6px;">${esc(summary)}</div>
          <div style="margin-top:6px; font-size:15px; color:#fff;">Custo: <strong>${esc(costText)}</strong></div>
        </div>
        <div class="muted" style="font-size:12px;">O resultado só será marcado como concluído após confirmação real do servidor do jogo.</div>
      `,
      actionsHtml: `
        <button type="button" class="btn confirm-step" data-modal-act="confirm">Confirmar e Enviar</button>
        <button type="button" class="btn" data-modal-act="close">Cancelar</button>
      `,
      onAction: async (act) => {
        if (act === 'confirm') {
          closeModal();
          await onConfirm();
        } else {
          closeModal();
        }
      },
    });
  }

  async function openPeekModal(accId) {
    openModal({
      title: `Tela ao Vivo · ${accId.toUpperCase()}`,
      bodyHtml: '<div class="muted">Capturando print sob demanda (baixo consumo)...</div>',
      actionsHtml: '<button type="button" class="btn" data-modal-act="close">Fechar</button>',
    });
    const r = await sendMobileAction({ action: 'peek-snapshot', accountId: accId }, { silent: true });
    if (!r.ok || !r.data?.dataUrl) {
      $('#modal-body').innerHTML = `<div class="auth-error">${esc(r.error || 'Não foi possível capturar a tela desta conta.')}</div>`;
      return;
    }
    $('#modal-body').innerHTML = `
      <img class="peek-img" src="${r.data.dataUrl}" alt="Tela ${esc(accId.toUpperCase())}">
      <div class="muted" style="font-size:11.5px;">Capturado às ${fmtClock(Date.now())}. A conta retorna imediatamente ao modo Sem Vídeo após o print.</div>
    `;
    $('#modal-actions').innerHTML = `
      <button type="button" class="btn cyan" data-modal-act="refresh-peek">Atualizar Print</button>
      <button type="button" class="btn" data-modal-act="close">Fechar</button>
    `;
    modalHandler = (act) => {
      if (act === 'refresh-peek') openPeekModal(accId);
      else closeModal();
    };
  }

  function openMarketDetailModal(kind, idx) {
    const mkt = lastState?.market || {};
    let title = 'Detalhes do Mercado';
    let bodyHtml = '';
    let dealPayload = null;
    let buyConfig = null;

    if (kind === 'zmove' && mkt.zmove) {
      const zm = mkt.zmove;
      title = 'Fragmento de Z-Move (#59194)';
      dealPayload = zm.openDealPayload;
      bodyHtml = `
        <div>Cotação unitária: <strong>${zm.quote.gold ? fmtCompact(zm.quote.gold) : '--'}</strong> · <strong>${zm.quote.orbs ? `${fmtNum(zm.quote.orbs)} 💎` : '--'}</strong> (${esc(zm.quote.sourceLabel)})</div>
        <div>Conjunto de 10 peças: <strong>${zm.set10Gold ? fmtCompact(zm.set10Gold) : '--'}</strong> ou <strong>${zm.set10Orbs ? `${fmtNum(zm.set10Orbs)} 💎` : '--'}</strong></div>
        <div>Motivo: ${esc(zm.reason)}</div>
      `;
    } else if (kind === 'bike' && mkt.bikes?.items?.[idx]) {
      const b = mkt.bikes.items[idx];
      title = `🚲 ${b.rotulo}`;
      dealPayload = b.openDealPayload;
      bodyHtml = `
        <div>Velocidade: <strong>+${b.speedBonusPct}% (${b.stepFactor}× passo)</strong> · Chance craft: ${b.craftChancePct}%</div>
        <div>Preço: <strong>${b.quote.gold ? fmtCompact(b.quote.gold) : '--'}</strong> · <strong>${b.quote.orbs ? `${fmtNum(b.quote.orbs)} 💎` : '--'}</strong> (${esc(b.quote.sourceLabel)})</div>
        <div>Motivo: ${esc(b.reason)}</div>
      `;
    } else if (kind === 'shiny-offer' && mkt.shinyFarmers?.offers?.[idx]) {
      const o = mkt.shinyFarmers.offers[idx];
      title = `✨ ${o.nome} (#${o.anuncioId})`;
      dealPayload = o.openDealPayload;
      bodyHtml = `
        <div>Nível <strong>${o.level}</strong> · P${o.potencia}${o.nota != null ? ` · Nota <strong>${o.nota.toFixed(2)}</strong>` : ''}</div>
        <div>Preço: <strong>${o.moeda === 'orb' ? `${fmtNum(o.preco)} 💎` : fmtCompact(o.preco)}</strong>${o.discountPct != null ? ` (${o.discountPct >= 0 ? `−${o.discountPct}%` : `+${Math.abs(o.discountPct)}%`} vs mediana)` : ''}</div>
        <div>Motivo: ${esc(o.reason)}</div>
      `;
    } else if (kind === 'shiny-guide' && mkt.shinyFarmers?.guide?.[idx]) {
      const g = mkt.shinyFarmers.guide[idx];
      title = `✨ ${g.finalName} (Shiny Farmer)`;
      dealPayload = g.openDealPayload;
      bodyHtml = `
        <div>Atributos: <strong>${esc(g.offStatName)} ${g.offStatBase}</strong> · Spd <strong>${g.speedBase}</strong> (−${g.cdDiscountPct}% CD) · BST ${g.bst}</div>
        <div>Mediana observada (Final): <strong>${g.finalSales.orbMedian ? `${fmtNum(g.finalSales.orbMedian)} 💎 (n=${g.finalSales.orbCount})` : 'sem vendas no cache'}</strong></div>
        ${g.bestPre ? `<div>Pré-evolução (${esc(g.bestPre.name)}): <strong>${g.bestPre.orbMedian ? `${fmtNum(g.bestPre.orbMedian)} 💎` : '--'}</strong> (+ ${esc(g.stoneNeededPreEvo)})</div>` : ''}
        <div>Perfil: ${esc(g.role)}</div>
      `;
    } else if (kind === 'achadinho' && mkt.achadinhos?.[idx]) {
      const o = mkt.achadinhos[idx];
      title = `${o.shiny ? '✨ ' : ''}${o.nome} Nv ${o.level} (#${o.anuncioId})`;
      dealPayload = { tipo: 'pokemon', anuncioId: o.anuncioId, nome: o.nome, speciesId: o.speciesId, accountId: 'c1' };
      bodyHtml = `
        <div>Classificação: <strong>${esc(o.tier)}</strong> · Preço: <strong>${o.moeda === 'orb' ? `${fmtNum(o.preco)} 💎` : fmtCompact(o.preco)}</strong></div>
        <div>${o.nota != null ? `Nota: <strong>${o.nota}</strong> · ` : ''}P${o.potencia}${o.discountPct != null ? ` · Desconto: <strong>−${o.discountPct}%</strong>` : ''}${o.netProfitGold ? ` · Lucro líq. est.: <strong>+${fmtCompact(o.netProfitGold)}</strong>` : ''}</div>
        <div>Motivo: ${esc(o.motivo || 'Oferta aberta no mercado')}</div>
      `;
      if (mkt.canBuyFlip && o.canBuyNow) {
        buyConfig = {
          anuncioId: o.anuncioId,
          summary: `${o.nome} Nv ${o.level} (#${o.anuncioId})`,
          costText: o.moeda === 'orb' ? `${fmtNum(o.preco)} 💎` : `${fmtCompact(o.preco)} Gold`,
        };
      }
    }

    const actions = [];
    if (dealPayload) actions.push('<button type="button" class="btn cyan" data-modal-act="open-in-game">Abrir no Mercado (Ver)</button>');
    if (buyConfig) actions.push('<button type="button" class="btn primary" data-modal-act="buy">Comprar (com confirmação)</button>');
    if (dealPayload?.nome) actions.push('<button type="button" class="btn" data-modal-act="copy">Copiar Nome</button>');
    actions.push('<button type="button" class="btn" data-modal-act="close">Fechar</button>');

    openModal({
      title,
      bodyHtml,
      actionsHtml: actions.join(''),
      onAction: async (act) => {
        if (act === 'open-in-game' && dealPayload) {
          closeModal();
          await sendMobileAction({ action: 'market-open-deal', ...dealPayload });
        } else if (act === 'copy' && dealPayload?.nome) {
          try { await navigator.clipboard.writeText(dealPayload.nome); showToast(`"${dealPayload.nome}" copiado!`, 'ok', 1800); } catch {}
        } else if (act === 'buy' && buyConfig) {
          openConfirmSpendModal({
            title: 'Compra no Mercado',
            summary: buyConfig.summary,
            costText: buyConfig.costText,
            onConfirm: async () => {
              await sendMobileAction({ action: 'flip-buy', anuncioId: buyConfig.anuncioId, confirmed: true });
            },
          });
        } else {
          closeModal();
        }
      },
    });
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
      if (!document.hidden && token) refreshState(false);
    }, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  function bindEvents() {
    $('#auth-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const val = ($('#inp-token').value || '').trim();
      if (val.length < 8) { showAuth('Token muito curto (mínimo 8 caracteres).'); return; }
      saveToken(val);
      $('#inp-token').value = '';
      await refreshState(true);
      if (token) startPolling();
    });

    $('#btn-alerts')?.addEventListener('click', () => {
      if (activeView === 'alertas') setView(lastNonAlertView || 'contas');
      else setView('alertas');
    });
    $('#btn-alerts-back')?.addEventListener('click', () => setView(lastNonAlertView || 'contas'));
    $('#btn-refresh').addEventListener('click', () => refreshState(true));
    $('#btn-logout').addEventListener('click', () => {
      saveToken('');
      lastState = null;
      pendingConfirmReturn.clear();
      showToast('');
      showAuth();
    });

    $('#bottom-nav').addEventListener('click', (ev) => {
      const btn = ev.target.closest('.nav-item[data-view]');
      if (btn) setView(btn.dataset.view);
    });

    $('#dash-acc-filter').addEventListener('click', (ev) => {
      const btn = ev.target.closest('.acc-pill[data-filter]');
      if (!btn) return;
      dashFilter = btn.dataset.filter;
      if (lastState) renderContasView(lastState);
    });

    $('#ctrl-acc-bar').addEventListener('click', (ev) => {
      const btn = ev.target.closest('.acc-pill[data-ctrl-acc]');
      if (!btn) return;
      selectedCtrlAcc = btn.dataset.ctrlAcc;
      setCtrlStatus('');
      if (lastState) renderControleView(lastState);
    });

    $('#dash-batch-bar')?.addEventListener('click', async (ev) => {
      const btn = ev.target.closest('#btn-return-all-stopped');
      if (!btn || btn.disabled) return;
      btn.disabled = true;
      btn.textContent = 'Enviando retomada escalonada...';
      await sendMobileAction({ action: 'return-stopped-to-mini' });
    });

    // Ações na aba Contas
    $('#accounts-grid').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-acc]');
      if (!btn) return;
      const accId = btn.dataset.acc;
      if (btn.classList.contains('act-open-ctrl')) {
        selectedCtrlAcc = accId;
        setView('controle');
        return;
      }
      if (btn.classList.contains('act-go-xp')) {
        const slug = btn.dataset.slug;
        if (slug) sendMobileAction({ action: 'select-hunt', accountId: accId, slug });
        return;
      }
      if (btn.classList.contains('act-cancel')) {
        pendingConfirmReturn.delete(accId);
        if (lastState) renderContasView(lastState);
        return;
      }
      if (btn.classList.contains('act-confirm')) { triggerReturnToMini(accId); return; }
      if (btn.classList.contains('act-return')) {
        if (btn.dataset.needsConfirm === '1') {
          pendingConfirmReturn.set(accId, true);
          if (lastState) renderContasView(lastState);
        } else {
          triggerReturnToMini(accId);
        }
      }
    });

    // Ações na aba Controle
    $('#ctrl-body').addEventListener('click', async (ev) => {
      const twTgt = ev.target.closest('[data-tw-target]');
      if (twTgt) {
        selectedTowerTarget = Number(twTgt.dataset.twTarget) || 30;
        if (lastState) renderControleView(lastState);
        return;
      }

      const twCfgBtn = ev.target.closest('[data-tw-cfg]');
      if (twCfgBtn && !twCfgBtn.disabled) {
        const key = twCfgBtn.dataset.twCfg;
        const val = twCfgBtn.dataset.twNext === '1';
        setCtrlStatus(`Atualizando Auto-Torre (${key} = ${val ? 'ON' : 'OFF'})...`);
        const r = await sendMobileAction({ action: 'tower-set-config', config: { [key]: val } });
        setCtrlStatus(r.ok ? (r.data?.message || 'Auto-Torre atualizada!') : r.error, r.ok ? 'ok' : 'err');
        return;
      }

      const autoBtn = ev.target.closest('[data-auto-key]');
      if (autoBtn && !autoBtn.disabled) {
        const key = autoBtn.dataset.autoKey;
        const val = autoBtn.dataset.autoNext === '1';
        setCtrlStatus(`Enviando ${key} = ${val ? 'ON' : 'OFF'} para ${selectedCtrlAcc.toUpperCase()}...`);
        const r = await sendMobileAction({ action: 'set-automation', accountId: selectedCtrlAcc, patch: { [key]: val } });
        setCtrlStatus(r.ok ? (r.data?.message || 'Enviado — aguardando sync do jogo.') : r.error, r.ok ? 'ok' : 'err');
        return;
      }

      const btn = ev.target.closest('[data-ctrl-act]');
      if (!btn || btn.disabled) return;
      const act = btn.dataset.ctrlAct;

      if (act === 'return-mini') {
        await triggerReturnToMini(selectedCtrlAcc);
      } else if (act === 'tower-fetch-info') {
        setCtrlStatus(`Consultando Torre de ${selectedCtrlAcc.toUpperCase()}...`);
        const r = await sendMobileAction({ action: 'tower-fetch-info', accountId: selectedCtrlAcc });
        setCtrlStatus(r.ok ? r.data?.message : r.error, r.ok ? 'ok' : 'err');
        setTimeout(() => { if (!document.hidden && token) refreshState(false); }, 1400);
      } else if (act === 'tower-enter') {
        const tgt = TOWER_TARGETS.find((x) => x.alvo === selectedTowerTarget) || { alvo: 30, custo: 3 };
        openConfirmSpendModal({
          title: `Entrar na Torre (${selectedCtrlAcc.toUpperCase()})`,
          summary: `Vai ao Centro, cura a equipe, ativa Auto-Troca V3 e entra na Torre até o Andar ${tgt.alvo}.`,
          costText: `${tgt.custo} Boss Token(s) 🥉`,
          onConfirm: async () => {
            setCtrlStatus(`Entrando na Torre (Andar ${tgt.alvo}) com ${selectedCtrlAcc.toUpperCase()}...`);
            const r = await sendMobileAction({
              action: 'tower-enter',
              accountId: selectedCtrlAcc,
              alvo: tgt.alvo,
              goCentroFirst: true,
              enableAutoTower: true,
              confirmed: true,
            });
            setCtrlStatus(r.ok ? r.data?.message : r.error, r.ok ? 'ok' : 'err');
            setTimeout(() => { if (!document.hidden && token) refreshState(false); }, 2500);
          },
        });
      } else if (act === 'tower-exit') {
        openConfirmSpendModal({
          title: `Sair da Torre (${selectedCtrlAcc.toUpperCase()})`,
          summary: `Encerra a subida atual da Torre em ${selectedCtrlAcc.toUpperCase()}.`,
          costText: 'Encerra a tentativa de hoje',
          onConfirm: async () => {
            const r = await sendMobileAction({ action: 'tower-exit', accountId: selectedCtrlAcc, confirmed: true });
            setCtrlStatus(r.ok ? r.data?.message : r.error, r.ok ? 'ok' : 'err');
          },
        });
      } else if (act === 'tower-swap-now') {
        const r = await sendMobileAction({ action: 'tower-swap-now', accountId: selectedCtrlAcc });
        setCtrlStatus(r.ok ? r.data?.message : r.error, r.ok ? 'ok' : 'err');
      } else if (act === 'go-centro-heal') {
        const r = await sendMobileAction({ action: 'go-centro-heal', accountId: selectedCtrlAcc });
        setCtrlStatus(r.ok ? r.data?.message : r.error, r.ok ? 'ok' : 'err');
      } else if (act === 'twitch-toggle-auto') {
        const r = await sendMobileAction({ action: 'twitch-toggle-auto' });
        setCtrlStatus(r.ok ? r.data?.message : r.error, r.ok ? 'ok' : 'err');
      } else if (act === 'twitch-check') {
        setCtrlStatus('Consultando saldos Twitch via GraphQL...');
        const r = await sendMobileAction({ action: 'twitch-check' });
        setCtrlStatus(r.ok ? r.data?.message : r.error, r.ok ? 'ok' : 'err');
      } else if (act === 'twitch-redeem') {
        setCtrlStatus('Executando resgate de bônus Twitch (popout ultra-leve)...');
        const r = await sendMobileAction({ action: 'twitch-redeem' });
        setCtrlStatus(r.ok ? r.data?.message : r.error, r.ok ? 'ok' : 'err');
      } else if (act === 'reload') {
        setCtrlStatus(`Recarregando ${selectedCtrlAcc.toUpperCase()}...`);
        const r = await sendMobileAction({ action: 'reload-account', accountId: selectedCtrlAcc });
        setCtrlStatus(r.ok ? r.data?.message : r.error, r.ok ? 'ok' : 'err');
      } else if (act === 'toggle-eco') {
        await sendMobileAction({ action: 'toggle-eco', accountId: selectedCtrlAcc });
      } else if (act === 'peek') {
        await openPeekModal(selectedCtrlAcc);
      } else if (act === 'clean-cache') {
        setCtrlStatus('Limpando cache HTTP do Mini-PC...');
        const r = await sendMobileAction({ action: 'clean-cache' });
        setCtrlStatus(r.ok ? r.data?.message : r.error, r.ok ? 'ok' : 'err');
      } else if (act === 'disconnect') {
        openConfirmSpendModal({
          title: `Desconectar ${selectedCtrlAcc.toUpperCase()}`,
          summary: `Isso vai parar o farm de ${selectedCtrlAcc.toUpperCase()} até você reconectar.`,
          costText: 'Parada imediata do farm',
          onConfirm: async () => {
            const r = await sendMobileAction({ action: 'disconnect-account', accountId: selectedCtrlAcc, confirmed: true });
            setCtrlStatus(r.ok ? r.data?.message : r.error, r.ok ? 'ok' : 'err');
          },
        });
      } else if (act === 'go-zone') {
        const slug = btn.dataset.slug;
        if (!slug) return;
        setCtrlStatus(`Enviando ${selectedCtrlAcc.toUpperCase()} para ${slug}...`);
        const r = await sendMobileAction({ action: 'select-hunt', accountId: selectedCtrlAcc, slug });
        setCtrlStatus(r.ok ? r.data?.message : r.error, r.ok ? 'ok' : 'err');
      } else if (act === 'claim-pass-one') {
        await sendMobileAction({ action: 'claim-battle-pass', accountId: selectedCtrlAcc });
      } else if (act === 'claim-pass-all') {
        await sendMobileAction({ action: 'claim-battle-pass' });
      } else if (act === 'check-vote') {
        await sendMobileAction({ action: 'check-idlehub-vote', accountId: selectedCtrlAcc });
      } else if (act === 'evxp-toggle') {
        await sendMobileAction({ action: 'set-event-xp', subAction: 'toggle-enabled' });
      } else if (act === 'evxp-mode') {
        await sendMobileAction({ action: 'set-event-xp', subAction: 'override', mode: btn.dataset.mode });
      } else if (act === 'autosell-toggle') {
        await sendMobileAction({ action: 'autosell-action', accountId: selectedCtrlAcc, subAction: 'toggle-enabled' });
      } else if (act === 'autosell-sync') {
        await sendMobileAction({ action: 'autosell-action', accountId: selectedCtrlAcc, subAction: 'sync' });
      } else if (act === 'autosell-step') {
        await sendMobileAction({ action: 'autosell-action', accountId: selectedCtrlAcc, subAction: 'step' });
      }
    });

    // Sub-abas /Hunt vs Outland & Metas
    $('#strat-sub-chips')?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.sub-chip[data-strat-sub]');
      if (!btn) return;
      stratSubView = btn.dataset.stratSub;
      if (lastState) renderEstrategiaView(lastState);
    });
    $('#hunt-acc-bar')?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.acc-pill[data-hunt-acc]');
      if (!btn) return;
      selectedHuntAcc = btn.dataset.huntAcc;
      if (lastState) renderHuntHeader(lastState);
      runHuntAnalysis();
    });
    $('#btn-run-hunt')?.addEventListener('click', () => runHuntAnalysis());
    $('#hunt-results')?.addEventListener('click', async (ev) => {
      const goBtn = ev.target.closest('[data-hunt-go]');
      if (!goBtn || goBtn.disabled) return;
      const slug = goBtn.dataset.huntGo;
      if (!slug) return;
      await sendMobileAction({ action: 'select-hunt', accountId: selectedHuntAcc, slug });
    });

    // Sub-abas e eventos da Calculadora Mobile (PvP + Evolução & Tempo p/ Nível)
    $('#calc-sub-chips')?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.sub-chip[data-calc-sub]');
      if (!btn) return;
      calcSubView = btn.dataset.calcSub;
      renderCalcSubView();
    });
    $('#btn-calc-clear')?.addEventListener('click', () => {
      if ($('#mob-calc-ficha')) $('#mob-calc-ficha').value = '';
      if ($('#mob-calc-species')) $('#mob-calc-species').value = '';
      if ($('#mob-calc-target-sp')) $('#mob-calc-target-sp').innerHTML = '<option value="">Mesma / Auto</option>';
      setHtmlIfChanged($('#mob-calc-pvp-out'), '');
    });
    $('#mob-calc-ficha')?.addEventListener('paste', () => {
      setTimeout(() => runCalcPvp(0, true), 60);
    });
    $('#mob-calc-lv-btns')?.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-qlv]');
      if (!b) return;
      const v = b.dataset.qlv;
      const tgt = $('#mob-calc-target-lv');
      if (tgt) tgt.value = v === 'atual' ? ($('#mob-calc-lv')?.value || '1000') : v;
      if (($('#mob-calc-ficha')?.value || '').trim() || ($('#mob-calc-species')?.value || '').trim()) {
        runCalcPvp();
      }
    });
    $('#mob-calc-target-sp')?.addEventListener('change', () => runCalcPvp());
    $('#mob-calc-zmove')?.addEventListener('change', () => {
      if (lastCalcPvpData) runCalcPvp();
    });
    $('#btn-calc-pvp-run')?.addEventListener('click', () => runCalcPvp());
    $('#mob-calc-pvp-out')?.addEventListener('click', (ev) => {
      const tr = ev.target.closest('tr[data-calc-pick-sp]');
      if (!tr) return;
      const spId = Number(tr.dataset.calcPickSp);
      if (spId > 0) runCalcPvp(spId);
    });
    $('#mob-xp-fill-bar')?.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-xp-acc]');
      if (!b || !lastState) return;
      const acc = (lastState.accounts || []).find((a) => a.id === b.dataset.xpAcc);
      if (!acc) return;
      if ($('#mob-xp-cur-lv')) $('#mob-xp-cur-lv').value = String(acc.level || 1);
      if ($('#mob-xp-tgt-lv')) $('#mob-xp-tgt-lv').value = String(Math.ceil(((acc.level || 1) + 50) / 100) * 100);
      if ($('#mob-xp-rate')) $('#mob-xp-rate').value = acc.xpH > 0 ? String(Math.round(acc.xpH)) : '';
      const evPct = Number(lastState.strategy?.outland?.evento?.xpTreinadorPct) || 0;
      if ($('#mob-xp-ev')) $('#mob-xp-ev').value = String(evPct);
      runCalcXpEta(acc.id);
    });
    $('#btn-calc-xp-run')?.addEventListener('click', () => runCalcXpEta());

    // Ações na aba Estratégia / Outland
    $('#strat-body').addEventListener('submit', async (ev) => {
      if (ev.target.id !== 'frm-mob-outland') return;
      ev.preventDefault();
      await sendMobileAction({
        action: 'strategy-set-config',
        config: {
          outland: {
            minFarmEventPct: Number($('#mob-min-farm')?.value ?? 20),
            accountMinFarmPct: { c1: Number($('#mob-min-c1')?.value ?? 50) },
            ignoreIfXpEventHigher: !!$('#mob-xp-first')?.checked,
          },
        },
      });
    });
    $('#strat-body').addEventListener('click', async (ev) => {
      const btn = ev.target.closest('[data-strat-zone]');
      if (!btn || btn.disabled) return;
      const accId = btn.dataset.stratZone;
      const slug = btn.dataset.slug;
      if (!accId || !slug) return;
      await sendMobileAction({ action: 'select-hunt', accountId: accId, slug });
    });

    // Ações na aba Mercado
    $('#btn-mkt-sync').addEventListener('click', () => sendMobileAction({ action: 'market-sync-items' }));
    $('#btn-mkt-shiny').addEventListener('click', () => sendMobileAction({ action: 'market-scan-shiny' }));
    $('#btn-mkt-radar').addEventListener('click', () => sendMobileAction({ action: 'market-scan-radar', moeda: 'gold' }));
    $('#mkt-cat-chips').addEventListener('click', (ev) => {
      const btn = ev.target.closest('.sub-chip[data-mkt-cat]');
      if (!btn) return;
      marketCategory = btn.dataset.mktCat;
      if (lastState) renderMercadoView(lastState);
    });
    $('#mkt-body').addEventListener('click', (ev) => {
      const verBtn = ev.target.closest('[data-mkt-ver]');
      if (verBtn) { openMarketDetailModal(verBtn.dataset.mktVer, Number(verBtn.dataset.idx) || 0); return; }
      const buyBtn = ev.target.closest('[data-mkt-buy]');
      if (buyBtn) {
        const idx = Number(buyBtn.dataset.mktBuy);
        const o = lastState?.market?.achadinhos?.[idx];
        if (!o) return;
        openConfirmSpendModal({
          title: 'Compra de Achadinho',
          summary: `${o.nome} Nv ${o.level} (#${o.anuncioId})`,
          costText: o.moeda === 'orb' ? `${fmtNum(o.preco)} 💎` : `${fmtCompact(o.preco)} Gold`,
          onConfirm: async () => {
            await sendMobileAction({ action: 'flip-buy', anuncioId: o.anuncioId, confirmed: true });
          },
        });
      }
    });

    // Ações na aba Alertas
    $('#alerts-body').addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-alert-jump]');
      if (!btn) return;
      const targetTab = btn.dataset.alertJump || 'contas';
      const accId = btn.dataset.alertAcc || '';
      if (accId && targetTab === 'controle') selectedCtrlAcc = accId;
      if (accId && targetTab === 'contas') dashFilter = accId;
      setView(targetTab);
    });

    // Modal
    $('#btn-modal-close').addEventListener('click', closeModal);
    $('#modal-backdrop').addEventListener('click', (ev) => {
      if (ev.target.id === 'modal-backdrop') closeModal();
    });
    $('#modal-actions').addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-modal-act]');
      if (!btn) return;
      if (modalHandler) modalHandler(btn.dataset.modalAct);
      else closeModal();
    });

    document.addEventListener('visibilitychange', () => {
      const pollTxt = $('#poll-txt');
      if (document.hidden) {
        if (pollTxt) pollTxt.textContent = '2º plano · Farm continua no Mini-PC';
      } else {
        if (pollTxt) pollTxt.textContent = 'Auto: 4s · Farm independe do celular';
        if (token) refreshState(false);
      }
    });
  }

  function boot() {
    bindEvents();
    token = readTokenFromHashOrStorage();
    if (!token) { showAuth(); return; }
    refreshState(false).then(() => { if (token) startPolling(); });
  }

  boot();
})();
