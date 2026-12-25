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

// 10. Correção do cálculo real de % de XP (não confundir xpNivel/xpProximo ~99.8% com progresso real do nível)
{
  const pct = ms.calcularPctNivel(1_000_250_000, 1_000_000_000, 1_001_000_000);
  assert.strictEqual(pct, 25);
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c1',
    connected: true,
    wsReady: true,
    source: 'mini-pc',
    xp: 1_000_250_000,
    xpNivel: 1_000_000_000,
    xpProximo: 1_001_000_000,
    lastProgressAt: NOW - 10_000,
    partyProgress: [{ id: 'p1', nome: 'Tyranitar', level: 3400, shiny: true, active: true, pct: 62.5, tmAoe: true }],
  }, NOW, { isMini: true });
  assert.strictEqual(a.xpPct, 25);
  assert.strictEqual(a.party[0].xpPct, 62.5);
  assert.strictEqual(a.party[0].tmAoe, true);
}

// 11. Central de alertas cobre farm parado, Shiny, Achadinho, Bike/Z-Move e Evento Outland favorável
{
  const state = ms.montarEstadoMobile({
    isMini: true,
    hostname: 'oiacserver',
    accounts: [
      {
        id: 'c1',
        connected: true,
        wsReady: true,
        source: 'mini-pc',
        xpH: 2_000_000_000,
        goldH: 12_000_000,
        lastWsMsgAt: NOW - 3_000,
        lastProgressAt: NOW - 10_000,
        pvpAutoFila: false,
        session: { shinies: 1, bosses: 2, tokens: 3 },
        recentEvents: [{ ts: NOW - 60_000, tipo: 'shiny', texto: 'Shiny Staraptor capturado!' }],
      },
      {
        id: 'c2',
        connected: true,
        wsReady: true,
        source: 'mini-pc',
        lastWsMsgAt: NOW - 4_000,
        lastProgressAt: NOW - 180_000, // parada!
      },
    ],
    strategy: {
      config: { outland: { minFarmEventPct: 20 } },
      outland: {
        evento: { active: true, farmPct: 25, xpTreinadorPct: 0 },
        accounts: [{ id: 'c2', decision: 'ENTRAR' }],
      },
      buyRadar: {
        zmove: { quote: { source: 'ao_vivo', orbs: 260 }, withinBudgetOrbs: true, reason: 'Dentro do teto' },
        bikes: { items: [{ itemId: 70080, rotulo: 'Bicicleta Comum', isBargain: true, reason: 'Abaixo do craft' }] },
        shinyFarmers: { offers: [] },
      },
    },
    market: {
      achadinhos: [{ anuncioId: 123, nome: 'Larvitar', level: 100, tier: 'INSANO', passesNota: true, discountPct: 42, nota: 4.5, motivo: '42% abaixo' }],
    },
    nowMs: NOW,
  });

  const cats = new Set(state.alerts.map((a) => a.category));
  assert(cats.has('farm_parado'), 'Deve alertar farm parado em C2');
  assert(cats.has('shiny'), 'Deve alertar Shiny encontrado');
  assert(cats.has('evento_outland'), 'Deve alertar vento/evento favorável para Outland');
  assert(cats.has('zmove'), 'Deve alertar Z-Move no orçamento');
  assert(cats.has('bicicleta'), 'Deve alertar oportunidade de Bicicleta');
  assert(cats.has('achadinho'), 'Deve alertar Achadinho INSANO');
  assert(cats.has('pvp_fila'), 'Deve alertar Fila PvP OFF em C1');
  assert.strictEqual(state.summary.totalShinies, 1);
  assert.strictEqual(state.summary.totalXpH, 2_000_000_000);
  assert(state.summary.criticalAlertsCount >= 1);
}

// 12. Sessão derrubada por outra aba no celular (wsReady=false mesmo com lastProgressAt < 90s) -> NUNCA mantém "Farm confirmado"!
{
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c1',
    connected: true,
    wsReady: false,
    source: 'mini-pc',
    nick: 'sucodesaco',
    connectedAt: NOW - 600_000,
    lastWsMsgAt: NOW - 15_000,
    wsClosedAt: NOW - 15_000,
    lastProgressAt: NOW - 16_000,
    lastProgressKind: 'xp',
    health: { state: 'healthy' },
  }, NOW, { isMini: true });
  assert.strictEqual(a.progressStatus, 'nao_confirmado');
  assert.strictEqual(a.farmState, 'parada');
  assert.strictEqual(a.farmLabel, 'Parada (Desconectada)');
  assert(a.progressDetail.includes('outra aba'));
}

// 13. Objeto automation sem pvpAutoFila explícito não lança ReferenceError e herda acc.pvpAutoFila
{
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c1',
    connected: true,
    wsReady: true,
    source: 'mini-pc',
    lastWsMsgAt: NOW - 2_000,
    lastProgressAt: NOW - 5_000,
    pvpAutoFila: true,
    automation: { autoPotion: true, autoRevive: true },
  }, NOW, { isMini: true });
  assert.strictEqual(a.progressStatus, 'farm_confirmado');
  assert.strictEqual(a.automation.pvpAutoFila, true);
  assert.strictEqual(a.automation.autoPotion, true);
}

// 14. Durante retomada em andamento (transferPending) com reload (wsReady=false), mantém "Aguardando confirmação"
{
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c1',
    connected: true,
    wsReady: false,
    source: 'mini-pc',
    lastWsMsgAt: NOW - 20_000,
    wsClosedAt: NOW - 5_000,
    lastProgressAt: NOW - 22_000,
  }, NOW, {
    isMini: true,
    transfer: {
      accountId: 'c1',
      startedAt: NOW - 5_000,
      baselineProgressAt: NOW - 22_000,
      status: 'pendente',
      phase: 'verificando',
      detail: 'Confirmando C1 no Mini-PC...',
    },
  });
  assert.strictEqual(a.progressStatus, 'aguardando_confirmacao');
  assert.strictEqual(a.canReturnToMini, false);
}

// 15. recentXpH (ritmo recente em evento +250%) tem prioridade sobre média antiga xpH, preservando sessionXpH
{
  const a = ms.avaliarConfirmacaoFarm({
    id: 'c1',
    connected: true,
    wsReady: true,
    source: 'mini-pc',
    xpH: 400_000_000,
    recentXpH: 1_400_000_000,
    lastWsMsgAt: NOW - 2_000,
    lastProgressAt: NOW - 5_000,
  }, NOW, { isMini: true });
  assert.strictEqual(a.xpH, 1_400_000_000);
  assert.strictEqual(a.recentXpH, 1_400_000_000);
  assert.strictEqual(a.sessionXpH, 400_000_000);
}

// 16. Sessão tomada (código 4001) e Limite de IP reportam causa exata + alerta crítico
{
  const taken = ms.avaliarConfirmacaoFarm({
    id: 'c1',
    connected: true,
    wsReady: false,
    sessionTaken: true,
    wsCloseCode: 4001,
    source: 'mini-pc',
    nick: 'sucodesaco',
    lastProgressAt: NOW - 8_000,
    health: { state: 'session_taken', detail: 'Conta aberta em outra aba/aparelho (código 4001).' },
  }, NOW, { isMini: true });
  assert.strictEqual(taken.progressStatus, 'nao_confirmado');
  assert.strictEqual(taken.farmLabel, 'Sessão tomada');
  assert.strictEqual(taken.sessionTaken, true);

  const ipLim = ms.avaliarConfirmacaoFarm({
    id: 'c2',
    connected: true,
    wsReady: false,
    ipLimitReached: true,
    source: 'mini-pc',
    health: { state: 'ip_limit', detail: 'Limite de contas online no mesmo IP atingido.' },
  }, NOW, { isMini: true });
  assert.strictEqual(ipLim.progressStatus, 'nao_confirmado');
  assert.strictEqual(ipLim.farmLabel, 'Limite de IP');

  const noCentro = ms.avaliarConfirmacaoFarm({
    id: 'c1',
    connected: true,
    wsReady: true,
    noCentro: true,
    source: 'mini-pc',
    nick: 'sucodesaco',
    lastWsMsgAt: NOW - 2_000,
    lastProgressAt: NOW - 150_000,
  }, NOW, { isMini: true });
  assert.strictEqual(noCentro.progressStatus, 'nao_confirmado');
  assert.strictEqual(noCentro.farmLabel, 'No Centro');

  const alerts = ms.construirAlertasMobile({ accounts: [taken, ipLim], nowMs: NOW });
  assert(alerts.some((x) => x.category === 'session_taken'));
  assert(alerts.some((x) => x.category === 'ip_limit'));
}

console.log('mobile-status.test.js PASS (16/16 strict real-progress, 4001 session-taken, IP limit, Centro, recentXpH & transfer guards OK)');
