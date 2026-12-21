'use strict';

(function () {
  const TOKEN_KEY = 'pokeidle_mobile_token';
  const POLL_MS = 4000;

  let token = '';
  let pollTimer = null;
  let fetching = false;
  let lastState = null;
  const pendingConfirmByAcc = new Map();
  const localSubmitting = new Set();

  const $ = (sel) => document.querySelector(sel);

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
    if (abs >= 1e12) return sign + (abs / 1e12).toFixed(2).replace('.', ',') + ' tri';
    if (abs >= 1e9) return sign + (abs / 1e9).toFixed(2).replace('.', ',') + ' bi';
    if (abs >= 1e6) return sign + (abs / 1e6).toFixed(1).replace('.', ',') + ' mi';
    if (abs >= 1e3) return sign + (abs / 1e3).toFixed(1).replace('.', ',') + ' mil';
    return sign + Math.floor(abs).toLocaleString('pt-BR');
  }

  function fmtClock(ts) {
    if (!ts) return '--:--:--';
    try {
      return new Date(ts).toLocaleTimeString('pt-BR', { hour12: false });
    } catch {
      return '--:--:--';
    }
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
    } catch {
      return '';
    }
  }

  function saveToken(val) {
    token = String(val || '').trim();
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {}
  }

  function showToast(msg, kind = 'info') {
    const el = $('#global-toast');
    if (!el) return;
    if (!msg) {
      el.classList.add('hidden');
      return;
    }
    el.className = `toast ${kind}`;
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function showAuth(errorMsg = '') {
    stopPolling();
    $('#app-screen').classList.add('hidden');
    $('#auth-screen').classList.remove('hidden');
    const errEl = $('#auth-error');
    if (errorMsg) {
      errEl.textContent = errorMsg;
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
  }

  function showApp() {
    $('#auth-screen').classList.add('hidden');
    $('#app-screen').classList.remove('hidden');
  }

  async function apiFetch(route, method = 'GET', body = null) {
    const headers = { 'x-hub-token': token };
    const opts = { method, headers, cache: 'no-store' };
    if (body !== null && method !== 'GET') {
      headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const resp = await fetch(route, opts);
    const data = await resp.json().catch(() => null);
    if (resp.status === 401) {
      const err = new Error('Token inválido ou expirado. Informe o token novamente.');
      err.isAuth = true;
      throw err;
    }
    return { status: resp.status, ok: resp.ok && data?.ok !== false, data };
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
    if (mini.lastSyncAt) parts.push(`dados ${fmtClock(mini.lastSyncAt)} (${fmtAge(mini.lastSyncAgeMs)})`);
    else parts.push('sem dados recebidos');
    if (mini.ramMb != null) parts.push(`RAM ${Math.round(mini.ramMb)} MB`);
    if (mini.cpuPct != null) parts.push(`CPU ${Number(mini.cpuPct).toFixed(1)}%`);
    if (mini.lowPower) parts.push('baixo consumo / sem vídeo');
    meta.textContent = parts.join(' · ');

    const hostSub = $('#host-sub');
    hostSub.textContent = state.hostMode === 'mini'
      ? `Direto no Mini-PC${state.hostname ? ` (${state.hostname})` : ''}`
      : `Via PC Principal${state.hostname ? ` (${state.hostname})` : ''}`;
  }

  function renderAccountCard(acc) {
    const cardCls = acc.progressStatus === 'farm_confirmado'
      ? 'confirmed'
      : (acc.progressStatus === 'aguardando_confirmacao' ? 'awaiting' : 'unconfirmed');

    const lastProgTxt = acc.lastProgressAt
      ? `${fmtClock(acc.lastProgressAt)} (${fmtAge(acc.lastProgressAgeMs)}${acc.lastProgressKind ? ` · ${acc.lastProgressKind}` : ''})`
      : 'Nenhum progresso observado';

    const xpPct = acc.xpNivel != null && acc.xpProximo != null && acc.xpProximo > 0
      ? Math.max(0, Math.min(100, (acc.xpNivel / acc.xpProximo) * 100))
      : 0;
    const xpBarHtml = acc.xp != null
      ? `
        <div class="xp-wrap">
          <div class="xp-meta">
            <span>XP atual: <strong>${fmtCompact(acc.xp)}</strong></span>
            <span>${acc.xpProximo > 0 ? `${xpPct.toFixed(1)}%` : '--'}</span>
          </div>
          <div class="xp-bar"><div class="xp-fill" style="width:${xpPct.toFixed(1)}%"></div></div>
        </div>
      `
      : '';

    const partyHtml = Array.isArray(acc.party) && acc.party.length
      ? `
        <div class="sub-section">
          <div class="sub-title"><span>Equipe</span><span>${acc.party.length} poké</span></div>
          <div class="party-grid">
            ${acc.party.map((pk) => {
              const pPct = pk.xpPct != null ? pk.xpPct : 0;
              return `
                <div class="poke-chip ${pk.active ? 'active' : ''}">
                  <div class="poke-top">
                    <span class="poke-name">${pk.shiny ? '★ ' : ''}${esc(pk.nome)}</span>
                    <span class="poke-lv">Nv ${fmtNum(pk.level)}</span>
                  </div>
                  ${pk.xpPct != null ? `<div class="poke-bar"><i style="width:${pPct.toFixed(1)}%"></i></div>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `
      : `
        <div class="sub-section">
          <div class="sub-title"><span>Equipe</span><span>sem dados</span></div>
        </div>
      `;

    const eventsHtml = Array.isArray(acc.events) && acc.events.length
      ? `
        <div class="sub-section">
          <div class="sub-title"><span>Últimos eventos</span><span>${acc.events.length}</span></div>
          <div class="event-list">
            ${acc.events.slice(0, 4).map((ev) => `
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
    const unconfirmedPrefix = (tr && (tr.status === 'falha' || tr.status === 'atencao') && acc.progressStatus !== 'farm_confirmado')
      ? 'Retomada não confirmada: '
      : '';
    const transferHtml = showTransferBox
      ? `<div class="transfer-box ${esc(tr.status)}">${esc(unconfirmedPrefix + (tr.detail || (tr.inFlight ? 'Solicitação em andamento...' : tr.status)))}</div>`
      : '';

    const warnHtml = Array.isArray(acc.warnings) && acc.warnings.length
      ? acc.warnings.map((w) => `<span class="warn-pill">${esc(w)}</span>`).join('')
      : '';

    const submitting = localSubmitting.has(acc.id);
    const isBusy = submitting || !!tr?.inFlight;
    const awaitingConfirm = pendingConfirmByAcc.get(acc.id) === true;

    let actionHtml = '';
    if (isBusy) {
      actionHtml = `<button class="btn" type="button" disabled>Retornando ao Mini-PC...</button>`;
    } else if (awaitingConfirm) {
      actionHtml = `
        <div class="btn-row">
          <button class="btn confirm-step act-confirm" type="button" data-acc="${esc(acc.id)}">Confirmar: enviar ${esc(acc.code)} p/ Mini-PC</button>
          <button class="btn cancel-sm act-cancel" type="button" data-acc="${esc(acc.id)}">Cancelar</button>
        </div>
      `;
    } else {
      const btnCls = tr?.status === 'falha' ? 'btn retry act-return' : 'btn primary act-return';
      const btnLabel = tr?.status === 'falha' ? 'Tentar novamente' : 'Voltar farm para Mini-PC';
      actionHtml = `<button class="${btnCls}" type="button" data-acc="${esc(acc.id)}" data-needs-confirm="${acc.needsConfirmation ? '1' : '0'}">${esc(btnLabel)}</button>`;
    }

    return `
      <article class="acc-card ${cardCls}" data-card="${esc(acc.id)}">
        <div class="acc-head">
          <div class="acc-id-wrap">
            <span class="acc-code">${esc(acc.code)}</span>
            <span class="host-pill ${esc(acc.host)}">${esc(acc.hostLabel)}</span>
          </div>
          <span class="conf-badge ${esc(acc.progressStatus)}">
            <i class="conf-dot" aria-hidden="true"></i>
            ${esc(acc.progressLabel)}
          </span>
        </div>

        <div>
          <div class="identity-row">
            <span class="acc-nick">${esc(acc.nick || (acc.connected ? 'Carregando...' : 'Desconectada'))}</span>
            <span class="acc-level">${acc.level > 0 ? `Nv ${fmtNum(acc.level)}` : '--'}</span>
          </div>
          <div class="acc-zone">
            <span>Zona: <strong>${esc(acc.zone || '--')}</strong></span>
            ${warnHtml}
          </div>
        </div>

        <div class="progress-box">
          <div class="progress-top">
            <span class="progress-state ${esc(acc.farmState)}">${esc(acc.farmLabel)}</span>
            <span class="progress-time">Último progresso: ${esc(lastProgTxt)}</span>
          </div>
          <div class="progress-detail">${esc(acc.progressDetail)}</div>
        </div>

        ${xpBarHtml}

        <div class="kpi-grid">
          <div class="kpi xp"><small>XP/hora</small><strong>${acc.xpH != null ? fmtCompact(acc.xpH) : '--'}</strong></div>
          <div class="kpi gold"><small>Ouro/hora</small><strong>${acc.goldH != null ? fmtCompact(acc.goldH) : '--'}</strong></div>
          <div class="kpi"><small>Gold</small><strong>${acc.gold != null && acc.connected ? fmtCompact(acc.gold) : '--'}</strong></div>
        </div>

        ${partyHtml}
        ${eventsHtml}
        ${transferHtml}
        ${actionHtml}
      </article>
    `;
  }

  function renderState(state) {
    lastState = state;
    renderMiniBanner(state);

    const sum = state.summary || {};
    $('#sum-confirmed').textContent = `${sum.confirmed ?? 0}/${sum.total ?? 4}`;
    $('#sum-awaiting').textContent = String(sum.awaiting ?? 0);
    $('#sum-unconfirmed').textContent = String(sum.unconfirmed ?? 0);
    $('#sum-mini').textContent = String(sum.onMiniPc ?? 0);

    const grid = $('#accounts-grid');
    grid.innerHTML = (state.accounts || []).map(renderAccountCard).join('');
    $('#last-sync-txt').textContent = `Última leitura: ${fmtClock(state.updatedAt)}`;
  }

  async function refreshState(manual = false) {
    if (fetching || !token) return;
    fetching = true;
    const refBtn = $('#btn-refresh');
    if (manual && refBtn) refBtn.classList.add('spinning');
    try {
      const res = await apiFetch('/api/mobile/state', 'GET');
      if (!res.ok) {
        showToast(res.data?.error || 'Falha ao ler estado do Hub.', 'err');
        return;
      }
      showApp();
      renderState(res.data);
      if (manual) showToast('', 'info');
    } catch (e) {
      if (e.isAuth) {
        saveToken('');
        showAuth(e.message);
      } else {
        showToast(`Sem resposta do servidor (${e.message || 'rede'}).`, 'err');
      }
    } finally {
      fetching = false;
      if (refBtn) refBtn.classList.remove('spinning');
    }
  }

  async function triggerReturnToMini(accId) {
    if (!accId || localSubmitting.has(accId)) return;
    pendingConfirmByAcc.delete(accId);
    localSubmitting.add(accId);
    if (lastState) renderState(lastState);

    try {
      const res = await apiFetch('/api/mobile/return-to-mini', 'POST', { accountId: accId });
      if (!res.ok) {
        showToast(res.data?.error || `Falha ao retornar ${accId.toUpperCase()} ao Mini-PC.`, 'err');
      } else if (res.data?.duplicate) {
        showToast(res.data.message || 'Solicitação já em andamento.', 'ok');
      } else {
        showToast(`Solicitação enviada para ${accId.toUpperCase()} — aguardando confirmação de progresso real.`, 'ok');
      }
      if (res.data?.state) renderState(res.data.state);
      else await refreshState(false);
    } catch (e) {
      if (e.isAuth) {
        saveToken('');
        showAuth(e.message);
      } else {
        showToast(`Erro ao enviar solicitação: ${e.message || 'rede'}`, 'err');
      }
    } finally {
      localSubmitting.delete(accId);
      if (lastState) renderState(lastState);
    }
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(() => {
      if (!document.hidden && token) refreshState(false);
    }, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function bindEvents() {
    $('#auth-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const val = ($('#inp-token').value || '').trim();
      if (val.length < 8) {
        showAuth('Token muito curto (mínimo 8 caracteres).');
        return;
      }
      saveToken(val);
      $('#inp-token').value = '';
      await refreshState(true);
      if (token) startPolling();
    });

    $('#btn-refresh').addEventListener('click', () => refreshState(true));

    $('#btn-logout').addEventListener('click', () => {
      saveToken('');
      lastState = null;
      pendingConfirmByAcc.clear();
      showToast('');
      showAuth();
    });

    $('#accounts-grid').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-acc]');
      if (!btn) return;
      const accId = btn.dataset.acc;
      if (btn.classList.contains('act-cancel')) {
        pendingConfirmByAcc.delete(accId);
        if (lastState) renderState(lastState);
        return;
      }
      if (btn.classList.contains('act-confirm')) {
        triggerReturnToMini(accId);
        return;
      }
      if (btn.classList.contains('act-return')) {
        if (btn.dataset.needsConfirm === '1') {
          pendingConfirmByAcc.set(accId, true);
          if (lastState) renderState(lastState);
        } else {
          triggerReturnToMini(accId);
        }
      }
    });

    document.addEventListener('visibilitychange', () => {
      const pollTxt = $('#poll-txt');
      if (document.hidden) {
        if (pollTxt) pollTxt.textContent = 'Pausado em 2º plano (farm continua)';
      } else {
        if (pollTxt) pollTxt.textContent = 'Atualização automática: 4s';
        if (token) refreshState(false);
      }
    });
  }

  function boot() {
    bindEvents();
    token = readTokenFromHashOrStorage();
    if (!token) {
      showAuth();
      return;
    }
    refreshState(false).then(() => {
      if (token) startPolling();
    });
  }

  boot();
})();
