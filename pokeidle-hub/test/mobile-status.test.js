'use strict';

const assert = require('assert');
const ms = require('../shared/mobile-status');

const NOW = 1_700_000_000_000;

// 1. Jogo aberto + WebSocket conectado SEM progresso real -> NÃO pode ser "Farm confirmado"!
{
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c1',
    connected: true,
    wsReady: true,
    source: 'mini-pc',
    nick: 'sucodesaco',
    level: 3600,
    connectedAt: NOW - 120_000,
    lastWsMsgAt: NOW - 5_000,
    lastProgressAt: 0,
    health: { state: 'healthy' },
  }, NOW, { miniAvailable: true });
  assert.strictEqual(a.progressStatus, 'nao_confirmado');
  assert.strictEqual(a.progressLabel, 'Farm não confirmado');
  assert.strictEqual(a.farmState, 'parada');
  assert.strictEqual(a.canRetry, true);
}

// 2. Recém conectado (< 65s), WS aberto, ainda sem progresso -> "Aguardando confirmação"
{
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c2',
    connected: true,
    wsReady: true,
    source: 'mini-pc',
    nick: 'cubos',
    connectedAt: NOW - 20_000,
    lastWsMsgAt: NOW - 3_000,
    lastProgressAt: 0,
    health: { state: 'healthy' },
  }, NOW, { miniAvailable: true });
  assert.strictEqual(a.progressStatus, 'aguardando_confirmacao');
  assert.strictEqual(a.progressLabel, 'Aguardando confirmação');
  assert.strictEqual(a.farmState, 'aguardando');
}

// 3. Progresso real recente (XP há 12s) -> "Farm confirmado"
{
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c2',
    connected: true,
    wsReady: true,
    source: 'mini-pc',
    nick: 'cubos',
    level: 1900,
    xp: 500_000_000,
    xpH: 30_000_000,
    goldH: 2_500_000,
    lastWsMsgAt: NOW - 2_000,
    lastProgressAt: NOW - 12_000,
    lastProgressKind: 'xp',
    health: { state: 'healthy' },
    partyProgress: [{ id: 'p1', nome: 'Tyranitar', level: 3299, shiny: true, active: true, pctNivel: 45.2 }],
    recentEvents: [{ ts: NOW - 10_000, tipo: 'drop', texto: '+1x Fragmento de Chave' }],
  }, NOW, { miniAvailable: true });
  assert.strictEqual(a.progressStatus, 'farm_confirmado');
  assert.strictEqual(a.progressLabel, 'Farm confirmado');
  assert.strictEqual(a.farmState, 'farmando');
  assert.strictEqual(a.party.length, 1);
  assert.strictEqual(a.events.length, 1);
  assert.strictEqual(a.lastProgressAt, NOW - 12_000);
}

// 4. Transferência em andamento com progresso ANTIGO (antes do startedAt) -> continua "Aguardando confirmação"
{
  const transfer = {
    accountId: 'c1',
    startedAt: NOW - 25_000,
    baselineProgressAt: NOW - 40_000,
    status: 'pendente',
    phase: 'verificando',
    detail: 'Confirmando C1 no Mini-PC...',
  };
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c1',
    connected: true,
    wsReady: true,
    source: 'mini-pc',
    nick: 'sucodesaco',
    lastWsMsgAt: NOW - 3_000,
    lastProgressAt: NOW - 40_000, // ANTES do startedAt!
    lastProgressKind: 'xp',
  }, NOW, { miniAvailable: true, transfer });
  assert.strictEqual(a.progressStatus, 'aguardando_confirmacao');
  assert.strictEqual(a.canReturnToMini, false);
  assert.strictEqual(a.returnButtonLabel, 'Retornando...');
}

// 5. Transferência em andamento e NOVO progresso observado DEPOIS do startedAt -> "Farm confirmado"
{
  const transfer = {
    accountId: 'c1',
    startedAt: NOW - 25_000,
    baselineProgressAt: NOW - 40_000,
    status: 'pendente',
    phase: 'verificando',
  };
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c1',
    connected: true,
    wsReady: true,
    source: 'mini-pc',
    nick: 'sucodesaco',
    lastWsMsgAt: NOW - 1_000,
    lastProgressAt: NOW - 5_000, // DEPOIS do startedAt!
    lastProgressKind: 'batalha',
    pvpAutoFila: false,
  }, NOW, { miniAvailable: true, transfer });
  assert.strictEqual(a.progressStatus, 'farm_confirmado');
  assert(a.warnings.includes('Fila PvP OFF'));
}

// 6. Progresso velho (> 90s) -> "Farm não confirmado" + "Parada"
{
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c3',
    connected: true,
    wsReady: true,
    source: 'mini-pc',
    nick: 'caldodexana',
    lastWsMsgAt: NOW - 4_000,
    lastProgressAt: NOW - 140_000,
  }, NOW, { miniAvailable: true });
  assert.strictEqual(a.progressStatus, 'nao_confirmado');
  assert.strictEqual(a.farmState, 'parada');
}

// 7. Mini-PC offline / stale -> não confirma farm das contas lá
{
  const state = ms.montarEstadoMobile({
    isMini: false,
    hostname: 'MAIN-PC',
    miniPc: { configured: true, online: true, lastSyncAt: NOW - 120_000 },
    accounts: [
      { id: 'c1', connected: true, wsReady: true, source: 'local', lastProgressAt: NOW - 8_000, lastProgressKind: 'xp' },
      { id: 'c2', connected: true, wsReady: true, source: 'mini-pc', lastProgressAt: NOW - 8_000, lastProgressKind: 'xp' },
    ],
    nowMs: NOW,
  });
  assert.strictEqual(state.miniPc.available, false);
  assert.strictEqual(state.accounts.find((a) => a.id === 'c1').progressStatus, 'farm_confirmado');
  assert.strictEqual(state.accounts.find((a) => a.id === 'c2').progressStatus, 'nao_confirmado');
  assert.strictEqual(state.accounts.find((a) => a.id === 'c2').farmState, 'sem_dados');
  assert.strictEqual(state.summary.total, 4);
  assert.strictEqual(state.summary.confirmed, 1);
}

// 8. Falha de transferência -> "Tentar novamente"
{
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c4',
    connected: false,
    source: 'local',
    lastProgressAt: 0,
  }, NOW, {
    transfer: {
      accountId: 'c4',
      startedAt: NOW - 30_000,
      status: 'falha',
      phase: 'lan_offline',
      detail: 'Mini-PC sem resposta.',
    },
  });
  assert.strictEqual(a.progressStatus, 'nao_confirmado');
  assert.strictEqual(a.canReturnToMini, true);
  assert.strictEqual(a.returnButtonLabel, 'Tentar novamente');
}

// 9. Conta no PC Principal exige 2º toque de confirmação na UI móvel
{
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c1',
    connected: true,
    wsReady: true,
    source: 'local',
    lastProgressAt: NOW - 5_000,
  }, NOW, {});
  assert.strictEqual(a.needsConfirmation, true);
  assert.strictEqual(a.host, 'pc');
}

console.log('mobile-status.test.js PASS (9/9 strict real-progress & transfer guards OK)');
