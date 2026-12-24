'use strict';

(function () {
  const TOKEN_KEY = 'pokeidle_mobile_token';
  const POLL_MS = 4000;

  let token = '';
  let pollTimer = null;
  let fetching = false;
  let lastState = null;
  let activeView = 'contas';
  let dashFilter = 'all';
  let selectedCtrlAcc = 'c1';
  let marketCategory = 'zmove';
  let modalHandler = null;
  const pendingConfirmReturn = new Map();
  const localSubmitting = new Set();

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
    activeView = viewId || 'contas';
    document.querySelectorAll('.view-pane').forEach((p) => p.classList.toggle('active', p.id === `view-${activeView}`));
    document.querySelectorAll('#bottom-nav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === activeView));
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
        <div class="btn-grid-2">
          <button type="button" class="btn sm" data-ctrl-act="clean-cache">🧹 Limpar RAM Mini</button>
          <button type="button" class="btn sm danger-outline" data-ctrl-act="disconnect" ${acc.connected ? '' : 'disabled'}>Desconectar</button>
        </div>
      </div>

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

  function renderEstrategiaView(state) {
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
