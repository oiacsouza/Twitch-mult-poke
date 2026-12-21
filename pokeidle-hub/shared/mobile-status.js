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

function normalizarEquipe(rawParty) {
  if (!Array.isArray(rawParty)) return [];
  return rawParty
    .filter((pk) => pk && typeof pk === 'object')
    .slice(0, 6)
    .map((pk) => ({
      id: pk.id != null ? String(pk.id) : '',
      speciesId: Number(pk.speciesId) || 0,
      nome: String(pk.nome || `#${pk.speciesId || '?'}`),
      level: Number(pk.level) || 1,
      shiny: !!pk.shiny,
      active: !!pk.active,
      xpPct: pk.pctNivel != null && Number.isFinite(Number(pk.pctNivel))
        ? Math.max(0, Math.min(100, Number(pk.pctNivel)))
        : (pk.xpNivel != null && pk.xpProximo != null && Number(pk.xpProximo) > 0
          ? Math.max(0, Math.min(100, (Number(pk.xpNivel) / Number(pk.xpProximo)) * 100))
          : null),
      xpH: pk.xpH != null && Number.isFinite(Number(pk.xpH)) ? Number(pk.xpH) : null,
    }));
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
  } else if (hasFreshProgress && progressAfterTransfer) {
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
      ? `Jogo conectado — aguardando progresso real (XP/Gold/batalha) após o retorno.`
      : (transfer.detail || `Iniciando ${code} no Mini-PC e aguardando progresso real.`);
    farmState = 'aguardando';
    farmLabel = 'Aguardando';
  } else if (!wsReady) {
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
  } else if (lastWsMsgAt > 0 && wsAgeMs > DATA_STALE_MS) {
    progressStatus = 'nao_confirmado';
    progressLabel = 'Farm não confirmado';
    progressDetail = `Sem dados recentes há ${formatAgeShort(wsAgeMs)}.`;
    farmState = 'sem_dados';
    farmLabel = 'Sem dados recentes';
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

  return {
    id,
    code,
    label: String(acc.label || code),
    role: String(acc.role || ''),
    connected,
    host,
    hostLabel: host === 'mini-pc' ? 'Mini-PC' : (host === 'pc' ? 'PC Principal' : 'Offline'),
    videoMode: String(acc.videoMode || 'headless'),
    wsReady,
    nick: String(acc.nick || ''),
    level: Number(acc.level) || 0,
    xp: acc.xp != null ? Number(acc.xp) : null,
    xpNivel: acc.xpNivel != null ? Number(acc.xpNivel) : null,
    xpProximo: acc.xpProximo != null ? Number(acc.xpProximo) : null,
    xpH: acc.xpH != null && Number.isFinite(Number(acc.xpH)) ? Number(acc.xpH) : null,
    gold: acc.gold != null ? Number(acc.gold) : 0,
    goldH: acc.goldH != null && Number.isFinite(Number(acc.goldH)) ? Number(acc.goldH) : null,
    zone: String(acc.zoneDisplay || acc.zone || ''),
    pvpAutoFila: typeof acc.pvpAutoFila === 'boolean' ? acc.pvpAutoFila : null,
    pvpEmFila: typeof acc.pvpEmFila === 'boolean' ? acc.pvpEmFila : null,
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

function montarEstadoMobile({
  isMini = false,
  hostname = '',
  lowPowerMode = false,
  miniPc = null,
  accounts = [],
  transfers = {},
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

  const summary = {
    total: evalAccounts.length,
    confirmed: evalAccounts.filter((a) => a.progressStatus === 'farm_confirmado').length,
    awaiting: evalAccounts.filter((a) => a.progressStatus === 'aguardando_confirmacao').length,
    unconfirmed: evalAccounts.filter((a) => a.progressStatus === 'nao_confirmado').length,
    farming: evalAccounts.filter((a) => a.farmState === 'farmando').length,
    stopped: evalAccounts.filter((a) => a.farmState === 'parada' || a.farmState === 'sem_dados').length,
    onMiniPc: evalAccounts.filter((a) => a.host === 'mini-pc').length,
    onMainPc: evalAccounts.filter((a) => a.host === 'pc').length,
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
  avaliarConfirmacaoFarm,
  montarEstadoMobile,
};
