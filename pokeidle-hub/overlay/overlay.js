(() => {
  'use strict';
  const api = window.pokeidleOverlay;
  const $ = (s) => document.querySelector(s);

  let collapsed = false;
  let lowPower = false;
  const htmlSigCache = new WeakMap();

  function setHtmlIfChanged(el, html) {
    if (!el) return;
    if (htmlSigCache.get(el) === html) return;
    htmlSigCache.set(el, html);
    el.innerHTML = html;
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function fmtCompact(n) {
    const v = Number(n || 0);
    if (!Number.isFinite(v)) return '0';
    if (Math.abs(v) >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (Math.abs(v) >= 1e6) return (v / 1e6).toFixed(1) + 'M';
    if (Math.abs(v) >= 1e3) return (v / 1e3).toFixed(1) + 'k';
    return String(Math.round(v));
  }

  function render(snap) {
    if (!snap || typeof snap !== 'object') return;
    lowPower = !!snap.lowPowerMode;
    if (typeof snap.collapsed === 'boolean') {
      collapsed = snap.collapsed;
      $('#hud-shell').classList.toggle('collapsed', collapsed);
      $('#btn-hud-min').textContent = collapsed ? '+' : '−';
    }

    $('#btn-hud-eco').classList.toggle('on', lowPower);
    $('#btn-hud-eco').textContent = lowPower ? 'Jogo ON' : 'Jogo';

    const m = snap.metrics || {};
    $('#hud-hw').textContent = `RAM ${m.ramMb ?? '--'} MB · CPU ${m.cpuPct ?? '--'}%`;

    const accs = Array.isArray(snap.accounts) ? snap.accounts : [];
    const activeAccs = accs.filter((a) => a.connected);
    $('#hud-acc-cnt').textContent = `${activeAccs.length}/${accs.length || 4}`;
    $('#hud-farm-state').innerHTML = `Farm: <b>${activeAccs.length ? 'Ativo' : 'Parado'}</b>${lowPower ? ' · Leve' : ''}`;

    const alerts = Array.isArray(snap.alerts) ? snap.alerts : [];
    const hasErr = alerts.some((a) => a.status === 'falha');
    const hasWarn = alerts.some((a) => a.status === 'atencao');
    $('#hud-dot').className = 'hud-dot' + (hasErr ? ' err' : hasWarn ? ' warn' : '');
    $('#hud-title-txt').textContent = collapsed
      ? `HUD · ${activeAccs.length} contas · ${alerts.length ? `${alerts.length} alerta(s)` : 'OK'}`
      : 'PokéDeck HUD';

    const alertsSec = $('#hud-alerts-sec');
    if (alerts.length) {
      alertsSec.style.display = 'flex';
      $('#hud-alerts-cnt').textContent = String(alerts.length);
      setHtmlIfChanged($('#hud-alerts-list'), alerts.slice(0, 4).map((a) => `
        <div class="hud-alert ${esc(a.status)}">
          <b>${esc(a.scope)}</b>
          <span>${esc(a.text)}</span>
        </div>
      `).join(''));
    } else {
      alertsSec.style.display = 'none';
    }

    const twr = snap.tower || null;
    const twrSec = $('#hud-tower-sec');
    if (twrSec && twr && twr.inTower) {
      twrSec.style.display = 'flex';
      $('#hud-tower-floor').textContent = twr.torre ? `Andar ${twr.torre.andar}/${twr.torre.alvo}` : 'Ativa';
      const e = twr.enemyInfo;
      const b = twr.best;
      setHtmlIfChanged($('#hud-tower-body'), e
        ? `<div class="hud-row"><span>${e.chefeTorre ? '👑 ' : ''}<b>${esc(e.nome)}</b> (${esc((e.tipos || []).join('/'))})</span><span class="st-pill st-concluido">${b ? `${esc(b.nome)} ${b.atkMult}×` : '--'}</span></div>`
        : '<div class="hud-muted">Aguardando próximo inimigo...</div>');
    } else if (twrSec) {
      twrSec.style.display = 'none';
    }

    const aoe = snap.aoeGoal || null;
    const aoeSec = $('#hud-aoe-sec');
    if (aoeSec && aoe && aoe.targetPieces) {
      aoeSec.style.display = 'flex';
      const titleSpan = aoeSec.querySelector('.hud-sec-title > span:first-child');
      if (titleSpan && aoe.config?.label) titleSpan.textContent = aoe.config.label;
      const totalEq = Number.isFinite(Number(aoe.totalAoeEquiv)) ? Number(aoe.totalAoeEquiv) : 0;
      const dropsEq = Number.isFinite(Number(aoe.dropsAoeEquiv)) ? Number(aoe.dropsAoeEquiv) : 0;
      const wOwned = Math.min(100, Number(aoe.pctOwned) || 0);
      const wGold = Math.min(100 - wOwned, Number(aoe.pctGold) || 0);
      const wOrbs = Math.min(100 - wOwned - wGold, Number(aoe.pctOrbs) || 0);
      const wDrops = Math.min(100 - wOwned - wGold - wOrbs, Number(aoe.pctDrops) || 0);
      $('#hud-aoe-pill').textContent = `${aoe.ownedPieces || 0}/${aoe.targetPieces} (${totalEq.toFixed(1)} eq.)`;
      const etaTxt = aoe.etaDays === 0 ? 'Pronto!' : (aoe.etaDays != null ? `~${aoe.etaDays}d` : '--');
      setHtmlIfChanged($('#hud-aoe-body'), `
        <div class="hud-row">
          <span>Gold ${fmtCompact(aoe.totalGold)} · Gem ${aoe.totalOrbs || 0} · +${dropsEq.toFixed(2)} eq</span>
          <span class="st-pill ${(aoe.missingAfterAll ?? 1) <= 0 ? 'st-concluido' : 'st-pendente'}">ETA ${esc(etaTxt)}</span>
        </div>
        <div class="hud-bar-wrap">
          <div style="width:${wOwned}%;background:#10b981;"></div>
          <div style="width:${wGold}%;background:#facc15;"></div>
          <div style="width:${wOrbs}%;background:#f472b6;"></div>
          <div style="width:${wDrops}%;background:#38bdf8;"></div>
        </div>
      `);
    } else if (aoeSec) {
      aoeSec.style.display = 'none';
    }

    const evXp = snap.eventXp || null;
    const evXpSec = $('#hud-evxp-sec');
    if (evXpSec && evXp && (evXp.evento?.active || Object.values(evXp.accounts || {}).some((a) => a.swappedToXp))) {
      evXpSec.style.display = 'flex';
      const ev = evXp.evento || {};
      const alts = Object.values(evXp.accounts || {});
      const emXp = alts.filter((a) => a.connected && (a.swappedToXp || a.targetMode === 'xp')).length;
      const evPill = emXp > 0 ? `${emXp} em XP` : 'No Farm';
      $('#hud-evxp-pill').textContent = ev.active ? `${ev.label} (${evPill})` : evPill;
      $('#hud-evxp-body').innerHTML = `
        <div class="hud-row">
          <span>${alts.map((a) => `<b>${esc(a.accountId.toUpperCase())}</b>:${a.swappedToXp ? 'XP' : 'Farm'}`).join(' · ')}</span>
          <span class="st-pill ${emXp > 0 ? 'st-concluido' : 'st-atencao'}">${evXp.config?.enabled ? esc(evXp.config.ruleMode || 'auto') : 'Pausado'}</span>
        </div>
      `;
    } else if (evXpSec) {
      evXpSec.style.display = 'none';
    }

    const pvp = snap.pvpMonitor || null;
    const pvpBody = $('#hud-pvp-body');
    const pvpBadge = $('#hud-pvp-badge');
    if (pvpBody && pvpBadge) {
      if (pvp && pvp.posicao != null) {
        const dPos = pvp.deltaPos;
        const dPosTxt = dPos ? ` (${dPos > 0 ? '+' : ''}${dPos})` : '';
        const dPr = pvp.deltaPontos;
        const dPrTxt = dPr ? ` (${dPr > 0 ? '+' : ''}${dPr})` : '';
        const wrTxt = pvp.winrate != null ? `${(pvp.winrate * 100).toFixed(1)}%` : '--';
        const sessTxt = pvp.sessaoV != null || pvp.sessaoD != null ? ` · Sessão ${pvp.sessaoV || 0}V/${pvp.sessaoD || 0}D` : '';
        const ag = snap.pvpAgent;
        const agBs = ag?.budgetStatus;
        const agTokTxt = agBs && !agBs.isFree && agBs.maxTokens
          ? ` · Tok ${fmtCompact(agBs.tokensToday)}/${fmtCompact(agBs.maxTokens)} (${agBs.tokensPct}%)`
          : '';
        const agTxt = ag
          ? `<div class="hud-muted">Agente: ${ag.enabled ? (ag.autoApply ? 'Auto ON' : 'Monitor ON') : 'OFF'} · Fila ${ag.pvpAutoFila ? 'ON' : 'OFF'}${esc(agTokTxt)}</div>`
          : '';
        pvpBadge.textContent = pvp.emFila ? 'Na fila' : (pvp.tierNome || 'Ativo');
        const posCls = dPos == null ? 'st-pendente' : (dPos >= 0 ? 'st-concluido' : 'st-falha');
        setHtmlIfChanged(pvpBody, `
          <div class="hud-row">
            <span><b>#${pvp.posicao}${esc(dPosTxt)}</b> · ${Number(pvp.pontos || 0).toLocaleString('pt-BR')} PR${esc(dPrTxt)}</span>
            <span class="st-pill ${posCls}">WR ${wrTxt}</span>
          </div>
          <div class="hud-muted">${esc(pvp.nick || '')}${esc(sessTxt)}</div>
          ${agTxt}
        `);
      } else {
        pvpBadge.textContent = '--';
        setHtmlIfChanged(pvpBody, `<div class="hud-muted">${esc(pvp?.error || 'Aguardando dados do ranking...')}</div>`);
      }
    }

    const accHost = $('#hud-acc-list');
    if (!accs.length) {
      setHtmlIfChanged(accHost, '<div class="hud-muted">Nenhuma conta conectada.</div>');
    } else {
      setHtmlIfChanged(accHost, accs.map((a) => {
        const hostTag = a.source === 'mini-pc' ? 'Mini' : (a.connected ? 'PC' : 'Off');
        const h = a.health;
        const hAlert = a.connected && h && h.state !== 'healthy'
          ? ` <span class="st-pill ${h.status === 'falha' ? 'st-falha' : (h.status === 'atencao' ? 'st-atencao' : 'st-pendente')}">${esc(h.badge || 'Atenção')}</span>`
          : '';
        const vipTxt = a.vip?.ativo
          ? (a.vip.permanente ? 'VIP ∞' : (a.vip.expirandoEmBreve ? `VIP ! ${esc(a.vipShort || '')}` : `VIP ${esc(a.vipShort || '')}`))
          : (a.connected ? 'Sem VIP' : '—');
        const vipCls = a.vip?.expirandoEmBreve ? 'st-atencao' : (a.vip?.ativo ? 'st-concluido' : 'st-pendente');
        const rate = a.goldH != null ? `${a.goldH >= 0 ? '+' : ''}${fmtCompact(a.goldH)}/h` : '--';
        return `
          <div class="hud-row">
            <span><b>${esc(a.id.toUpperCase())}</b> ${esc(a.nick || a.label)} <span class="hud-muted">(${hostTag})</span>${hAlert}</span>
            <span><span class="hud-muted">${esc(rate)}</span> <span class="st-pill ${vipCls}">${vipTxt}</span></span>
          </div>
        `;
      }).join(''));
    }

    const drops = Array.isArray(snap.recentDrops) ? snap.recentDrops : [];
    $('#hud-drops-cnt').textContent = String(drops.length);
    setHtmlIfChanged($('#hud-drops-list'), drops.length
      ? drops.slice(0, 5).map((d) => `
          <div class="hud-row">
            <span><b>${esc(String(d.accountId || '').toUpperCase())}</b> ${esc(d.nome)}</span>
            <span class="st-pill st-concluido">+${d.qtd}${d.qtdInventario != null ? ` (${fmtCompact(d.qtdInventario)})` : ''}</span>
          </div>
        `).join('')
      : '<div class="hud-muted">Sem drops recentes nesta sessão.</div>');

    const pend = Array.isArray(snap.pendingItems) ? snap.pendingItems : [];
    $('#hud-pend-cnt').textContent = `${pend.length} pend.`;
    setHtmlIfChanged($('#hud-pend-list'), pend.length
      ? pend.slice(0, 5).map((p) => `
          <div class="hud-row">
            <span><b>${esc(p.scope)}</b> ${esc(p.label)}</span>
            <span class="st-pill st-${esc(p.status || 'pendente')}">${esc(p.statusLabel || 'Pendente')}</span>
          </div>
        `).join('')
      : '<div class="hud-muted">Passe, IdleHub e bônus em dia.</div>');
  }

  $('#btn-hud-min').onclick = async () => {
    collapsed = !collapsed;
    await api.toggleCollapse(collapsed);
  };
  $('#btn-hud-hide').onclick = () => api.hideOverlay();
  $('#btn-hud-main').onclick = () => api.focusMain();
  $('#btn-hud-eco').onclick = () => api.toggleLowPower(!lowPower);

  api.onSnapshot(render);
  api.getSnapshot().then(render).catch(() => {});
})();
