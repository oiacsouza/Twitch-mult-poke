'use strict';

/**
 * Avalia confirmação real de farm e monta o payload do painel móvel (C1–C4).
 *
 * Regra de segurança/confiabilidade:
 * - NUNCA marca uma conta como "Farm confirmado" apenas porque o jogo abriu
 *   ou porque o WebSocket está conectado.
 * - Exige evidência recente de progresso real (XP, Gold, abate/batalha ou drop)
 *   dentro da janela PROGRESS_FRESH_MS (e posterior ao início da transferência,
 *   quando houver uma transferência em andamento).
 */

const ACCOUNT_IDS = ['c1', 'c2', 'c3', 'c4'];
const PROGRESS_FRESH_MS = 90_000;
const CONNECTING_GRACE_MS = 65_000;
const DATA_STALE_MS = 180_000;
const MINI_STALE_MS = 60_000;
const TRANSFER_STALE_MS = 120_000;

function formatAgeShort(ms) {
  const sec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const remMin = min % 60;
  return remMin > 0 ? `${h}h${remMin}m` : `${h}h`;
}

function normalizarEventos(rawEvents) {
  if (!Array.isArray(rawEvents)) return [];
  return rawEvents
    .filter((e) => e && typeof e === 'object' && e.texto)
    .slice(0, 8)
    .map((e) => ({
      ts: Number(e.ts) || 0,
      tipo: String(e.tipo || 'info'),
      texto: String(e.texto).slice(0, 140),
    }));
}

function calcularPctNivel(xp, xpNivel, xpProximo) {
  const cur = Number(xp);
  const floor = Number(xpNivel);
  const next = Number(xpProximo);
  if (Number.isFinite(cur) && Number.isFinite(floor) && Number.isFinite(next) && next > floor) {
    return Math.round(Math.max(0, Math.min(100, ((cur - floor) / (next - floor)) * 100)) * 10) / 10;
  }
  return null;
}

function normalizarEquipe(rawParty) {
  if (!Array.isArray(rawParty)) return [];
  return rawParty
    .filter((pk) => pk && typeof pk === 'object')
    .slice(0, 6)
    .map((pk) => {
      let xpPct = null;
      if (pk.pct != null && Number.isFinite(Number(pk.pct))) {
        xpPct = Math.max(0, Math.min(100, Number(pk.pct)));
      } else if (pk.pctNivel != null && Number.isFinite(Number(pk.pctNivel))) {
        xpPct = Math.max(0, Math.min(100, Number(pk.pctNivel)));
      } else {
        xpPct = calcularPctNivel(pk.xp, pk.xpNivel, pk.xpProximo);
      }
      return {
        id: pk.id != null ? String(pk.id) : '',
        speciesId: Number(pk.speciesId) || 0,
        nome: String(pk.nome || `#${pk.speciesId || '?'}`),
        level: Number(pk.level) || 1,
        shiny: !!pk.shiny,
        active: !!pk.active,
        tmAoe: !!pk.tmAoe,
        tmElemental: pk.tmElemental ? String(pk.tmElemental) : null,
        xpPct,
        xpH: pk.xpH != null && Number.isFinite(Number(pk.xpH)) ? Number(pk.xpH) : null,
      };
    });
}

function normalizarTransferencia(raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const startedAt = Number(raw.startedAt) || 0;
  const status = String(raw.status || 'idle');
  const inFlight = status === 'pendente' && (nowMs - startedAt) < TRANSFER_STALE_MS;
  return {
    accountId: String(raw.accountId || '').toLowerCase(),
    startedAt,
    verifiedAt: Number(raw.verifiedAt) || 0,
    baselineProgressAt: Number(raw.baselineProgressAt) || 0,
    checksDone: Number(raw.checksDone) || 0,
    status,
    phase: String(raw.phase || ''),
    detail: String(raw.detail || ''),
    inFlight,
    target: String(raw.target || 'mini-pc'),
  };
}

function avaliarConfirmacaoFarm(acc = {}, nowMs = Date.now(), opts = {}) {
  const now = Number(nowMs) || Date.now();
  const id = String(acc.id || acc.accountId || 'c1').toLowerCase();
  const code = id.toUpperCase();
  const connected = !!acc.connected;
  const wsReady = !!acc.wsReady;
  const source = String(acc.source || (opts.isMini ? 'mini-pc' : 'local'));
  const host = !connected ? 'offline' : (source === 'mini-pc' ? 'mini-pc' : 'pc');
  const health = acc.health && typeof acc.health === 'object' ? acc.health : {};
  const healthState = String(health.state || (connected ? '' : 'offline'));
  const miniAvailable = host !== 'mini-pc' || opts.isMini ? true : opts.miniAvailable !== false;

  const connectedAt = Number(acc.connectedAt) || 0;
  const lastWsMsgAt = Number(acc.lastWsMsgAt) || 0;
  const wsClosedAt = Number(acc.wsClosedAt) || 0;
  const updatedAt = Number(acc.updatedAt) || 0;
  const lastProgressAt = Number(acc.lastProgressAt ?? health.lastProgressAt) || 0;
  const lastProgressKind = String(acc.lastProgressKind || '');
  const progressAgeMs = lastProgressAt > 0 ? Math.max(0, now - lastProgressAt) : null;
  const wsAgeMs = lastWsMsgAt > 0 ? Math.max(0, now - lastWsMsgAt) : null;
  const transfer = normalizarTransferencia(acc.transfer || opts.transfer, now);

  const hasFreshProgress = lastProgressAt > 0 && progressAgeMs <= PROGRESS_FRESH_MS;
  const transferPending = !!(transfer && transfer.inFlight);
  const progressAfterTransfer = !transferPending || (lastProgressAt > transfer.startedAt && lastProgressAt > transfer.baselineProgressAt);

  let progressStatus = 'nao_confirmado';
  let progressLabel = 'Farm não confirmado';
  let progressDetail = '';
  let farmState = 'parada'; // 'farmando' | 'aguardando' | 'parada' | 'sem_dados'
  let farmLabel = 'Parada';

  if (transfer?.status === 'falha' && (!connected || !hasFreshProgress || transfer.startedAt >= lastProgressAt)) {
    progressStatus = 'nao_confirmado';
    progressLabel = 'Farm não confirmado';
    progressDetail = transfer.detail || `Falha ao retornar ${code} para o Mini-PC.`;
    farmState = connected ? 'parada' : 'sem_dados';
    farmLabel = connected ? 'Parada' : 'Offline';
  } else if (host === 'mini-pc' && !miniAvailable) {
    progressStatus = 'nao_confirmado';
    progressLabel = 'Farm não confirmado';
    progressDetail = 'Mini-PC indisponível ou sem envio recente de dados.';
    farmState = 'sem_dados';
    farmLabel = 'Sem dados recentes';
  } else if (!connected) {
    if (transferPending) {
      progressStatus = 'aguardando_confirmacao';
      progressLabel = 'Aguardando confirmação';
      progressDetail = transfer.detail || `Solicitação enviada — aguardando ${code} iniciar no Mini-PC.`;
      farmState = 'aguardando';
      farmLabel = 'Aguardando';
    } else {
      progressStatus = 'nao_confirmado';
      progressLabel = 'Farm não confirmado';
      progressDetail = 'Conta desconectada no PC Principal e no Mini-PC.';
      farmState = 'parada';
      farmLabel = 'Parada';
    }
  } else if (healthState === 'captcha_required') {
    progressStatus = 'nao_confirmado';
    progressLabel = 'Farm não confirmado';
    progressDetail = health.detail || 'CAPTCHA/Turnstile pendente — requer ação manual.';
    farmState = 'parada';
    farmLabel = 'Parada (CAPTCHA)';
  } else if (healthState === 'need_login') {
    progressStatus = 'nao_confirmado';
    progressLabel = 'Farm não confirmado';
    progressDetail = health.detail || 'Conta parada na tela de login.';
    farmState = 'parada';
    farmLabel = 'Parada (Login)';
  } else if (wsReady && hasFreshProgress && progressAfterTransfer) {
    progressStatus = 'farm_confirmado';
    progressLabel = 'Farm confirmado';
    const kindTxt = lastProgressKind ? ` (${lastProgressKind})` : '';
    progressDetail = `Progresso real observado há ${formatAgeShort(progressAgeMs)}${kindTxt}.`;
    farmState = 'farmando';
    farmLabel = 'Farmando';
  } else if (transferPending) {
    progressStatus = 'aguardando_confirmacao';
    progressLabel = 'Aguardando confirmação';
    progressDetail = wsReady
      ? (acc.noCentro
        ? 'Conectada no Centro Pokémon (sem caçar) — volte para a hunt para gerar progresso real.'
        : 'Jogo conectado — aguardando progresso real (XP/Gold/abate) após o retorno.')
      : (transfer.detail || `Iniciando ${code} no Mini-PC e aguardando progresso real.`);
    farmState = 'aguardando';
    farmLabel = 'Aguardando';
  } else if (healthState === 'session_taken' || (!wsReady && acc.sessionTaken)) {
    progressStatus = 'nao_confirmado';
    progressLabel = 'Farm não confirmado';
    progressDetail = health.detail || 'Sessão tomada por outra aba/aparelho (4001). Feche a aba do PokeIdle no celular e toque em Voltar p/ Mini-PC.';
    farmState = 'parada';
    farmLabel = 'Sessão tomada';
  } else if (healthState === 'ip_limit' || (!wsReady && acc.ipLimitReached)) {
    progressStatus = 'nao_confirmado';
    progressLabel = 'Farm não confirmado';
    progressDetail = health.detail || 'Limite de contas online no mesmo IP atingido — feche outra aba na mesma rede.';
    farmState = 'parada';
    farmLabel = 'Limite de IP';
  } else if (!wsReady) {
    if (lastWsMsgAt > 0) {
      const closedAge = wsClosedAt > 0 ? Math.max(0, now - wsClosedAt) : Math.max(0, now - lastWsMsgAt);
      if (closedAge <= 10_000 && healthState !== 'ws_offline') {
        progressStatus = 'aguardando_confirmacao';
        progressLabel = 'Aguardando confirmação';
        progressDetail = 'WebSocket oscilou — aguardando reconexão e novo progresso real.';
        farmState = 'aguardando';
        farmLabel = 'Aguardando';
      } else {
        progressStatus = 'nao_confirmado';
        progressLabel = 'Farm não confirmado';
        progressDetail = health.detail || 'WebSocket encerrado (sessão aberta em outra aba/aparelho?). Feche a outra aba e toque em Voltar p/ Mini-PC.';
        farmState = 'parada';
        farmLabel = 'Parada (Desconectada)';
      }
    } else {
      const connAge = connectedAt > 0 ? Math.max(0, now - connectedAt) : CONNECTING_GRACE_MS + 1;
      if (connAge <= CONNECTING_GRACE_MS && healthState !== 'ws_offline') {
        progressStatus = 'aguardando_confirmacao';
        progressLabel = 'Aguardando confirmação';
        progressDetail = 'Jogo aberto, aguardando WebSocket e primeiro progresso real.';
        farmState = 'aguardando';
        farmLabel = 'Aguardando';
      } else {
        progressStatus = 'nao_confirmado';
        progressLabel = 'Farm não confirmado';
        progressDetail = health.detail || 'WebSocket não conectou — sem evidência de farm.';
        farmState = 'parada';
        farmLabel = 'Parada';
      }
    }
  } else if (lastWsMsgAt > 0 && wsAgeMs > DATA_STALE_MS) {
    progressStatus = 'nao_confirmado';
    progressLabel = 'Farm não confirmado';
    progressDetail = `Sem dados recentes há ${formatAgeShort(wsAgeMs)}.`;
    farmState = 'sem_dados';
    farmLabel = 'Sem dados recentes';
  } else if (acc.noCentro) {
    progressStatus = 'nao_confirmado';
    progressLabel = 'Farm não confirmado';
    progressDetail = 'Conta conectada no Centro Pokémon (sem caçar) — toque em Ir p/ Melhor XP ou Ir p/ Outland.';
    farmState = 'parada';
    farmLabel = 'No Centro';
  } else if (lastProgressAt > 0) {
    progressStatus = 'nao_confirmado';
    progressLabel = 'Farm não confirmado';
    progressDetail = `Jogo aberto, mas sem novo XP/Gold/batalha há ${formatAgeShort(progressAgeMs)}.`;
    farmState = 'parada';
    farmLabel = 'Parada';
  } else {
    const connAge = connectedAt > 0 ? Math.max(0, now - connectedAt) : CONNECTING_GRACE_MS + 1;
    if (connAge <= CONNECTING_GRACE_MS) {
      progressStatus = 'aguardando_confirmacao';
      progressLabel = 'Aguardando confirmação';
      progressDetail = 'WebSocket aberto — aguardando primeiro XP, Gold ou abate para confirmar.';
      farmState = 'aguardando';
      farmLabel = 'Aguardando';
    } else {
      progressStatus = 'nao_confirmado';
      progressLabel = 'Farm não confirmado';
      progressDetail = 'Nenhum progresso real (XP/Gold/batalha) observado desde a conexão.';
      farmState = 'parada';
      farmLabel = 'Parada';
    }
  }

  const warnings = [];
  if (id === 'c1' && connected && acc.pvpAutoFila === false) {
    warnings.push('Fila PvP OFF');
  }
  if (host === 'mini-pc' && connected && acc.videoMode && acc.videoMode !== 'headless') {
    warnings.push('Vídeo ativo no Mini-PC');
  }
  if (transfer?.status === 'atencao' && transfer.detail && progressStatus !== 'farm_confirmado') {
    warnings.push('Atenção na verificação');
  }

  const canRetry = !transferPending && (transfer?.status === 'falha' || progressStatus === 'nao_confirmado');
  const returnButtonLabel = transferPending
    ? 'Retornando...'
    : (transfer?.status === 'falha' ? 'Tentar novamente' : 'Voltar farm para Mini-PC');

  const xpVal = acc.xp != null ? Number(acc.xp) : null;
  const xpNivelVal = acc.xpNivel != null ? Number(acc.xpNivel) : null;
  const xpProximoVal = acc.xpProximo != null ? Number(acc.xpProximo) : null;
  const xpPct = calcularPctNivel(xpVal, xpNivelVal, xpProximoVal);
  const sess = acc.session && typeof acc.session === 'object' ? acc.session : {};
  const auto = acc.automation && typeof acc.automation === 'object' ? acc.automation : null;

  return {
    id,
    code,
    label: String(acc.label || code),
    role: String(acc.role || ''),
    connected,
    host,
    hostLabel: host === 'mini-pc' ? 'Mini-PC' : (host === 'pc' ? 'PC Principal' : 'Offline'),
    videoMode: String(acc.videoMode || 'headless'),
    ecoActive: !!acc.ecoActive,
    wsReady,
    nick: String(acc.nick || ''),
    level: Number(acc.level) || 0,
    xp: xpVal,
    xpNivel: xpNivelVal,
    xpProximo: xpProximoVal,
    xpPct,
    xpH: (acc.recentXpH != null && Number.isFinite(Number(acc.recentXpH)) && Number(acc.recentXpH) > 0)
      ? Number(acc.recentXpH)
      : (acc.xpH != null && Number.isFinite(Number(acc.xpH)) ? Number(acc.xpH) : null),
    sessionXpH: acc.xpH != null && Number.isFinite(Number(acc.xpH)) ? Number(acc.xpH) : null,
    recentXpH: acc.recentXpH != null && Number.isFinite(Number(acc.recentXpH)) ? Number(acc.recentXpH) : null,
    gold: acc.gold != null ? Number(acc.gold) : 0,
    orbs: acc.orbs != null ? Number(acc.orbs) : 0,
    goldH: acc.goldH != null && Number.isFinite(Number(acc.goldH)) ? Number(acc.goldH) : null,
    zone: String(acc.zoneDisplay || acc.zone || ''),
    zoneSlug: String(acc.zone || ''),
    noCentro: !!acc.noCentro,
    inTower: !!acc.inTower,
    isOutland: !!acc.isOutland,
    bicicleta: acc.bicicleta && typeof acc.bicicleta === 'object' ? acc.bicicleta : null,
    session: {
      shinies: Math.max(0, Number(sess.shinies) || 0),
      bosses: Math.max(0, Number(sess.bosses) || 0),
      tokens: Math.max(0, Number(sess.tokens) || 0),
      elapsedMs: Math.max(0, Number(sess.elapsedMs) || 0),
    },
    automation: auto ? {
      autoPotion: typeof auto.autoPotion === 'boolean' ? auto.autoPotion : null,
      autoRevive: typeof auto.autoRevive === 'boolean' ? auto.autoRevive : null,
      autoVoltarHunt: typeof auto.autoVoltarHunt === 'boolean' ? auto.autoVoltarHunt : null,
      pvpAutoFila: typeof auto.pvpAutoFila === 'boolean'
        ? auto.pvpAutoFila
        : (typeof acc.pvpAutoFila === 'boolean' ? acc.pvpAutoFila : null),
      autoBallAteCapturar: !!auto.autoBallAteCapturar,
      autoBallSemParar: !!auto.autoBallSemParar,
    } : null,
    routines: {
      vip: acc.vip || null,
      vipShort: String(acc.vipShort || ''),
      potions: acc.potions || null,
      battlePass: acc.battlePass || null,
      idleHubVote: acc.idleHubVote || null,
    },
    pvpAutoFila: typeof acc.pvpAutoFila === 'boolean' ? acc.pvpAutoFila : null,
    pvpEmFila: typeof acc.pvpEmFila === 'boolean' ? acc.pvpEmFila : null,
    sessionTaken: !!acc.sessionTaken || healthState === 'session_taken',
    ipLimitReached: !!acc.ipLimitReached || healthState === 'ip_limit',
    wsCloseCode: Number(acc.wsCloseCode) || 0,
    healthState,
    party: normalizarEquipe(acc.partyProgress || acc.party),
    events: normalizarEventos(acc.recentEvents || acc.events),
    lastProgressAt: lastProgressAt || null,
    lastProgressKind,
    lastProgressAgeMs: progressAgeMs,
    lastWsMsgAt: lastWsMsgAt || null,
    updatedAt: updatedAt || null,
    progressStatus,
    progressLabel,
    progressDetail,
    farmState,
    farmLabel,
    warnings,
    transfer,
    canReturnToMini: !transferPending,
    canRetry,
    returnButtonLabel,
    needsConfirmation: host === 'pc' && connected && !transferPending,
  };
}

/**
 * Monta central priorizada de alertas móveis:
 * - Farm interrompido / sem atualização recente / retomada não confirmada / Mini-PC offline
 * - Login ou CAPTCHA pendente
 * - Shiny encontrado / drops raros recentes
 * - Achadinho dentro dos critérios
 * - Oportunidade de Bicicleta ou Z-Move
 * - Evento de farm favorável para Outland
 * - VIP acabando / Poções / Auto-Revive / Fila PvP OFF
 */
function construirAlertasMobile({
  accounts = [],
  miniPc = null,
  strategy = null,
  market = null,
  drops = null,
  nowMs = Date.now(),
} = {}) {
  const alerts = [];
  const push = (priority, severity, category, title, detail, extra = {}) => {
    alerts.push({
      id: `${category}:${extra.accountId || extra.refId || alerts.length}`,
      priority,
      severity, // 'critico' | 'atencao' | 'oportunidade' | 'info'
      category,
      title,
      detail,
      accountId: extra.accountId || null,
      jumpTab: extra.jumpTab || 'contas',
      ts: extra.ts || nowMs,
    });
  };

  if (miniPc && miniPc.configured && !miniPc.available) {
    push(0, 'critico', 'mini_offline', 'Mini-PC indisponível', miniPc.statusLabel || 'Sem comunicação recente com o Mini-PC.', { jumpTab: 'contas' });
  }
  if (miniPc && miniPc.available) {
    if (miniPc.tempC != null && Number(miniPc.tempC) >= 82) {
      push(1, 'atencao', 'mini_temp', `Mini-PC quente (${Math.round(miniPc.tempC)}°C)`, 'Verifique ventilação ou limpe cache HTTP em Controle.', { jumpTab: 'controle' });
    }
    if (miniPc.sysRamTotalMb > 0 && miniPc.sysRamUsedMb != null) {
      const freeMb = miniPc.sysRamTotalMb - miniPc.sysRamUsedMb;
      if (freeMb <= 180) {
        push(1, 'atencao', 'mini_ram', `RAM livre baixa no Mini-PC (${Math.round(freeMb)} MB)`, 'Use "Limpar RAM Mini" em Controle para liberar memória.', { jumpTab: 'controle' });
      }
    }
  }

  for (const a of Array.isArray(accounts) ? accounts : []) {
    if (!a) continue;
    if (a.healthState === 'captcha_required' || a.healthState === 'need_login') {
      push(1, 'critico', 'login_captcha', `${a.code} exige atenção (${a.farmLabel})`, a.progressDetail, { accountId: a.id, jumpTab: 'controle' });
    } else if (a.healthState === 'session_taken' || a.sessionTaken) {
      push(1, 'critico', 'session_taken', `${a.code}: sessão tomada por outra aba (4001)`, a.progressDetail, { accountId: a.id, jumpTab: 'contas' });
    } else if (a.healthState === 'ip_limit' || a.ipLimitReached) {
      push(1, 'critico', 'ip_limit', `${a.code}: limite de contas no mesmo IP`, a.progressDetail, { accountId: a.id, jumpTab: 'contas' });
    } else if (a.transfer?.status === 'falha' && a.progressStatus !== 'farm_confirmado') {
      push(1, 'critico', 'retomada_falha', `${a.code}: retomada não confirmada`, a.transfer.detail || a.progressDetail, { accountId: a.id, jumpTab: 'contas' });
    } else if (a.connected && a.farmState === 'sem_dados') {
      push(2, 'critico', 'sem_dados', `${a.code}: sem atualização recente`, a.progressDetail, { accountId: a.id, jumpTab: 'contas' });
    } else if (a.connected && a.progressStatus === 'nao_confirmado') {
      push(2, 'critico', 'farm_parado', `${a.code}: farm interrompido`, a.progressDetail, { accountId: a.id, jumpTab: 'contas' });
    }

    if (a.connected && a.id === 'c1' && a.pvpAutoFila === false) {
      push(4, 'atencao', 'pvp_fila', 'C1: Fila automática PvP desligada', 'Ative em Controle → C1 para evitar queda no ranking.', { accountId: 'c1', jumpTab: 'controle' });
    }
    const vipSt = a.routines?.vip?.status;
    if (a.connected && (vipSt === 'atencao' || vipSt === 'falha')) {
      push(5, 'atencao', 'vip', `${a.code}: VIP precisa atenção`, a.routines.vip.summary || 'VIP acabando ou expirado.', { accountId: a.id, jumpTab: 'controle' });
    }
    const potSt = a.routines?.potions?.status;
    if (a.connected && (potSt === 'atencao' || potSt === 'falha')) {
      push(5, 'atencao', 'pocoes', `${a.code}: Poções / Auto-Revive`, a.routines.potions.summary || 'Verifique estoque ou automação.', { accountId: a.id, jumpTab: 'controle' });
    }

    // Shiny recente na sessão (últimas 6h)
    for (const ev of Array.isArray(a.events) ? a.events : []) {
      if (ev.tipo === 'shiny' && (!ev.ts || nowMs - ev.ts < 6 * 3_600_000)) {
        push(3, 'oportunidade', 'shiny', `✨ ${a.code}: Shiny encontrado!`, ev.texto, { accountId: a.id, refId: ev.ts, ts: ev.ts, jumpTab: 'contas' });
        break;
      }
    }
  }

  // Evento de farm favorável para Outland
  const out = strategy?.outland;
  const minFarm = Number(strategy?.config?.outland?.minFarmEventPct ?? 20);
  if (out?.evento?.active && out.evento.farmPct >= minFarm) {
    const enterAccs = (out.accounts || []).filter((x) => x.decision === 'ENTRAR').map((x) => x.id.toUpperCase());
    push(
      3,
      'oportunidade',
      'evento_outland',
      `Evento +${out.evento.farmPct}% Farm ativo!`,
      enterAccs.length
        ? `Favorável para Outland em ${enterAccs.join(', ')} (mínimo configurado: +${minFarm}%).`
        : `Evento +${out.evento.farmPct}% Farm / +${out.evento.xpTreinadorPct}% XP ativo — veja recomendações em Estratégia.`,
      { jumpTab: 'estrategia' },
    );
  }

  // Oportunidades de Z-Move, Bicicleta e Shiny Farmer
  const br = strategy?.buyRadar;
  if (br?.zmove && br.zmove.quote?.source === 'ao_vivo' && (br.zmove.withinBudgetOrbs || br.zmove.withinBudgetGold)) {
    push(
      3,
      'oportunidade',
      'zmove',
      'Z-Move #59194 dentro do orçamento!',
      br.zmove.reason || `Cotação ao vivo: ${br.zmove.quote.orbs ?? '--'} 💎.`,
      { jumpTab: 'mercado' },
    );
  }
  const bikeDeal = (br?.bikes?.items || []).find((b) => b.isBargain);
  if (bikeDeal) {
    push(
      3,
      'oportunidade',
      'bicicleta',
      `Oportunidade: ${bikeDeal.rotulo}`,
      bikeDeal.reason || 'Bicicleta dentro do teto configurado.',
      { refId: bikeDeal.itemId, jumpTab: 'mercado' },
    );
  }
  const shinyDeal = (br?.shinyFarmers?.offers || []).find((o) => o.isGoodDeal);
  if (shinyDeal) {
    push(
      4,
      'oportunidade',
      'shiny_farmer',
      `Shiny Farmer em oferta: ${shinyDeal.nome}`,
      shinyDeal.reason || 'Oferta dentro dos critérios configurados.',
      { refId: shinyDeal.anuncioId, jumpTab: 'mercado' },
    );
  }

  // Achadinhos Flip/Radar dentro dos critérios
  const topFlip = (market?.achadinhos || []).find((o) => o.passesNota && (o.tier === 'INSANO' || o.tier === 'ACHADINHO'));
  if (topFlip) {
    push(
      3,
      'oportunidade',
      'achadinho',
      `[${topFlip.tier}] Achadinho: ${topFlip.nome} Nv ${topFlip.level}`,
      topFlip.motivo || `Desconto ${topFlip.discountPct ?? '--'}% · Nota ${topFlip.nota ?? '--'}.`,
      { refId: topFlip.anuncioId, jumpTab: 'mercado' },
    );
  }

  // Drops raros recentes Outland (últimos 45 min)
  const recentDrops = Array.isArray(drops?.recent) ? drops.recent : [];
  const freshRare = recentDrops.find((d) => d && d.isOutlandRare && d.ts && (nowMs - d.ts) < 45 * 60_000);
  if (freshRare) {
    push(
      6,
      'info',
      'drop_outland',
      `Drop raro em ${String(freshRare.accountId || '').toUpperCase()}: ${freshRare.nome}`,
      `+${freshRare.qtd || 1}x coletado há ${formatAgeShort(nowMs - freshRare.ts)}.`,
      { accountId: freshRare.accountId, refId: freshRare.ts, ts: freshRare.ts, jumpTab: 'contas' },
    );
  }

  alerts.sort((a, b) => (a.priority - b.priority) || ((b.ts || 0) - (a.ts || 0)));
  return alerts.slice(0, 24);
}

function montarEstadoMobile({
  isMini = false,
  hostname = '',
  lowPowerMode = false,
  miniPc = null,
  accounts = [],
  transfers = {},
  strategy = null,
  market = null,
  drops = null,
  eventXp = null,
  autoSell = null,
  tower = null,
  diaSazonal = null,
  twitch = null,
  pvpSummary = null,
  capabilities = null,
  nowMs = Date.now(),
} = {}) {
  const now = Number(nowMs) || Date.now();
  const byId = new Map();
  for (const a of Array.isArray(accounts) ? accounts : []) {
    if (a && a.id) byId.set(String(a.id).toLowerCase(), a);
  }

  const miniLastSyncAt = Number(miniPc?.lastSyncAt) || 0;
  const miniFresh = isMini ? true : (!!miniPc?.online && miniLastSyncAt > 0 && (now - miniLastSyncAt) <= MINI_STALE_MS);
  const miniConfigured = isMini ? true : !!miniPc?.configured;

  const miniInfo = {
    configured: miniConfigured,
    available: miniFresh,
    statusLabel: isMini
      ? 'Mini-PC ativo (acesso direto)'
      : (!miniConfigured ? 'Mini-PC não configurado' : (miniFresh ? 'Mini-PC disponível' : 'Mini-PC indisponível')),
    lastSyncAt: isMini ? now : (miniLastSyncAt || null),
    lastSyncAgeMs: isMini ? 0 : (miniLastSyncAt > 0 ? Math.max(0, now - miniLastSyncAt) : null),
    hostname: String(miniPc?.hostname || (isMini ? hostname : '')),
    ramMb: miniPc?.ramMb != null ? Number(miniPc.ramMb) : null,
    cpuPct: miniPc?.cpuPct != null ? Number(miniPc.cpuPct) : null,
    sysCpuPct: miniPc?.sysCpuPct != null ? Number(miniPc.sysCpuPct) : null,
    tempC: miniPc?.tempC != null ? Number(miniPc.tempC) : null,
    sysRamUsedMb: miniPc?.sysRamUsedMb != null ? Number(miniPc.sysRamUsedMb) : null,
    sysRamTotalMb: miniPc?.sysRamTotalMb != null ? Number(miniPc.sysRamTotalMb) : null,
    mode: String(miniPc?.mode || (isMini ? 'mini' : '')),
    lowPower: !!(miniPc?.lowPower ?? (isMini ? true : lowPowerMode)),
    directHost: !!isMini,
  };

  const evalAccounts = ACCOUNT_IDS.map((id) => {
    const raw = byId.get(id) || { id, connected: false };
    const transfer = transfers && transfers[id] ? transfers[id] : null;
    return avaliarConfirmacaoFarm(raw, now, {
      isMini,
      miniAvailable: miniInfo.available,
      transfer,
    });
  });

  const alerts = construirAlertasMobile({
    accounts: evalAccounts,
    miniPc: miniInfo,
    strategy,
    market,
    drops,
    nowMs: now,
  });

  const summary = {
    total: evalAccounts.length,
    confirmed: evalAccounts.filter((a) => a.progressStatus === 'farm_confirmado').length,
    awaiting: evalAccounts.filter((a) => a.progressStatus === 'aguardando_confirmacao').length,
    unconfirmed: evalAccounts.filter((a) => a.progressStatus === 'nao_confirmado').length,
    farming: evalAccounts.filter((a) => a.farmState === 'farmando').length,
    stopped: evalAccounts.filter((a) => a.farmState === 'parada' || a.farmState === 'sem_dados').length,
    onMiniPc: evalAccounts.filter((a) => a.host === 'mini-pc').length,
    onMainPc: evalAccounts.filter((a) => a.host === 'pc').length,
    totalXpH: Math.round(evalAccounts.reduce((s, a) => s + (a.xpH > 0 ? a.xpH : 0), 0)),
    totalGoldH: Math.round(evalAccounts.reduce((s, a) => s + (a.goldH > 0 ? a.goldH : 0), 0)),
    totalShinies: evalAccounts.reduce((s, a) => s + (a.session?.shinies || 0), 0),
    totalBosses: evalAccounts.reduce((s, a) => s + (a.session?.bosses || 0), 0),
    totalTokens: evalAccounts.reduce((s, a) => s + (a.session?.tokens || 0), 0),
    alertsCount: alerts.length,
    criticalAlertsCount: alerts.filter((x) => x.severity === 'critico').length,
  };

  return {
    ok: true,
    updatedAt: now,
    hostMode: isMini ? 'mini' : 'full',
    hostname: String(hostname || ''),
    lowPowerMode: !!lowPowerMode,
    miniPc: miniInfo,
    summary,
    accounts: evalAccounts,
    alerts,
    strategy: strategy || null,
    market: market || null,
    drops: drops || null,
    eventXp: eventXp || null,
    autoSell: autoSell || null,
    tower: tower || null,
    diaSazonal: diaSazonal || null,
    twitch: twitch || null,
    pvpSummary: pvpSummary || null,
    capabilities: capabilities || {
      canReturnToMini: isMini || miniInfo.configured,
      canControlAutomations: true,
      canSwitchZone: true,
      canSyncMarket: true,
      canBuyMarket: !isMini,
      canPeekScreen: true,
    },
  };
}

module.exports = {
  ACCOUNT_IDS,
  PROGRESS_FRESH_MS,
  CONNECTING_GRACE_MS,
  DATA_STALE_MS,
  MINI_STALE_MS,
  TRANSFER_STALE_MS,
  formatAgeShort,
  calcularPctNivel,
  avaliarConfirmacaoFarm,
  construirAlertasMobile,
  montarEstadoMobile,
};
