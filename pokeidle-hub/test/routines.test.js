'use strict';

const assert = require('assert');
const routines = require('../shared/routines');
const ev = require('../shared/evaluator');
const twitchKick = require('../shared/twitch-kick-service');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('Testando shared/routines.js + Radar Lista PvP + Guards Kick/Twitch...');

test('Kick permitido APENAS em C1 no PC principal e bloqueado no Mini-PC e em C2/C3/C4', () => {
  assert.strictEqual(routines.podeUsarKickNaConta({ isMini: false, accountId: 'c1' }), true);
  assert.strictEqual(routines.podeUsarKickNaConta({ isMini: true, accountId: 'c1' }), false);
  assert.strictEqual(routines.podeUsarKickNaConta({ isMini: false, accountId: 'c2' }), false);
  assert.strictEqual(routines.podeUsarKickNaConta({ isMini: false, accountId: 'c3' }), false);
  assert.strictEqual(routines.podeUsarKickNaConta({ isMini: false, accountId: 'c4' }), false);
});

test('Outland drops registram conta, item, quantidade, estado de coleta e sincronizam mochila', () => {
  let store = { recent: [], totalsByAccount: {} };
  store = routines.registrarDropsItens(store, [
    { itemId: 70000, nome: 'Boss Token', qtd: 2, collected: true },
    { itemId: 5012, nome: 'Outland Essence', qtd: 5, collected: true },
  ], { accountId: 'c2', accountLabel: 'C2 Outland', zone: 'outland-6', inventoryItems: { 70000: 14, 5012: 33 }, nowMs: 1700000000000 });

  assert.strictEqual(store.recent.length, 2);
  assert.strictEqual(store.totalsByAccount.c2['id:5012'].qtdSessao, 5);
  assert.strictEqual(store.totalsByAccount.c2['id:5012'].qtdInventario, 33);
  assert.strictEqual(store.totalsByAccount.c2['id:5012'].estadoColeta, 'coletado');
  assert.strictEqual(store.totalsByAccount.c2['id:5012'].isOutland, true);

  store = routines.sincronizarInventarioDrops(store, {
    accountId: 'c3',
    accountLabel: 'C3 Outland',
    zone: 'outland-6',
    items: { 203: 500, 205: 80, 53: 90, 142: 40, 70011: 12, 70013: 7, 40530: 3 },
    itemCatalog: [
      { id: 203, nome: 'Hyper Potion', category: 'heal' },
      { id: 205, nome: 'Revive', category: 'revive' },
      { id: 53, nome: 'Fire Stone', category: 'stone' },
      { id: 142, nome: 'Water Stone', category: 'stone' },
      { id: 70011, nome: 'Key Fragment', category: 'rare_loot' },
      { id: 70013, nome: 'Bicycle Fragment', category: 'rare_loot' },
      { id: 40530, nome: 'AoE TM Disk Piece', category: 'tm' },
    ],
  });
  assert.ok(store.totalsByAccount.c3['id:70011'], 'Key Fragment deve aparecer na lista Outland');
  assert.ok(store.totalsByAccount.c3['id:70013'], 'Bicycle Fragment deve aparecer na lista Outland');
  assert.ok(store.totalsByAccount.c3['id:40530'], 'AoE TM Disk Piece deve aparecer na lista Outland');
  assert.strictEqual(store.totalsByAccount.c3['id:70011'].estadoColeta, 'em_estoque');
  assert.strictEqual(store.totalsByAccount.c3['id:53'], undefined, 'Fire Stone (pedrão comum) não deve poluir lista Outland');
  assert.strictEqual(store.totalsByAccount.c3['id:142'], undefined, 'Water Stone (pedrão comum) não deve poluir lista Outland');
  assert.strictEqual(store.totalsByAccount.c3['id:203'], undefined, 'Poções não poluem lista de drops Outland');
});

test('Passe de Batalha detecta pendente hoje, concluído hoje e VIP pendente no fuso BRT', () => {
  const agora = Date.UTC(2026, 11, 8, 15, 0, 0); // 12:00 BRT
  const hoje = routines.diaDoPasse(agora);

  const pendente = routines.avaliarPasseBatalha({
    connected: true,
    wsReady: true,
    level: 1000,
    passe: { ultimo: hoje - 1, degrau: 5, vipAte: 0 },
    serverNowMs: agora,
  });
  assert.strictEqual(pendente.status, 'pendente');
  assert.strictEqual(pendente.podeResgatar, true);
  assert.strictEqual(pendente.degrau, 6);

  const concluido = routines.avaliarPasseBatalha({
    connected: true,
    wsReady: true,
    level: 1000,
    passe: { ultimo: hoje, degrau: 6, vipAte: 0 },
    serverNowMs: agora,
  });
  assert.strictEqual(concluido.status, 'concluido');
  assert.strictEqual(concluido.podeResgatar, false);

  const vipPend = routines.avaliarPasseBatalha({
    connected: true,
    wsReady: true,
    level: 1000,
    passe: { ultimo: hoje, degrau: 6, vipAte: agora + 86400_000, ultimoVip: hoje - 1 },
    serverNowMs: agora,
  });
  assert.strictEqual(vipPend.status, 'pendente');
  assert.strictEqual(vipPend.vipPendenteHoje, true);
  assert.strictEqual(vipPend.podeResgatar, true);
});

test('IdleHub voto diferencia disponível (pendente), votado (concluído) e erro (falha)', () => {
  const disp = routines.avaliarVotoIdleHub({
    connected: true,
    wsReady: true,
    voteData: { ativo: true, esperaMs: 0, url: 'https://idlehub.example/vote', votos: 12, diamantes: 6, noPar: 1, votosPorDiamante: 2, fetchedAt: 1000 },
    nowMs: 2000,
  });
  assert.strictEqual(disp.status, 'pendente');
  assert.strictEqual(disp.podeVotar, true);

  const ok = routines.avaliarVotoIdleHub({
    connected: true,
    wsReady: true,
    voteData: { ativo: true, esperaMs: 3600_000, url: 'https://idlehub.example/vote', votos: 13, diamantes: 7, noPar: 0, votosPorDiamante: 2, fetchedAt: 1000 },
    nowMs: 2000,
  });
  assert.strictEqual(ok.status, 'concluido');
  assert.strictEqual(ok.podeVotar, false);

  const err = routines.avaliarVotoIdleHub({
    connected: true,
    wsReady: true,
    voteData: null,
    lastError: 'Sessão expirada',
  });
  assert.strictEqual(err.status, 'falha');
});

test('Poções e Auto-Revive sinalizam atenção quando desligados ou abaixo do mínimo', () => {
  const ok = routines.avaliarPocoesERevive({
    connected: true,
    wsReady: true,
    automation: { autoPotion: true, autoRevive: true, potionIds: [203], reviveIds: [205], hpLimiar: 40 },
    items: { 203: 120, 205: 40 },
    minPotions: 30,
    minRevives: 15,
  });
  assert.strictEqual(ok.status, 'concluido');
  assert.strictEqual(ok.alertas.length, 0);

  const warn = routines.avaliarPocoesERevive({
    connected: true,
    wsReady: true,
    automation: { autoPotion: true, autoRevive: false, potionIds: [203], reviveIds: [205], hpLimiar: 40 },
    items: { 203: 10, 205: 0 },
    minPotions: 30,
    minRevives: 15,
  });
  assert.strictEqual(warn.status, 'atencao');
  assert.ok(warn.alertas.some((a) => /Auto-Revive desligado/.test(a)));
  assert.ok(warn.alertas.some((a) => /Sem Revives/.test(a)));
  assert.ok(warn.alertas.some((a) => /Poções baixas/.test(a)));
});

test('Monitor de VIP respeita prazo configurável de aviso antes do vencimento', () => {
  const now = 1700000000000;
  const vip30h = routines.avaliarVipConta({
    connected: true,
    wsReady: true,
    vip: { ativo: true, vipAte: now + 30 * 3600_000 },
    warnHours: 48,
    nowMs: now,
  });
  assert.strictEqual(vip30h.status, 'atencao');
  assert.strictEqual(vip30h.expirandoEmBreve, true);

  const vip30hPrazo24 = routines.avaliarVipConta({
    connected: true,
    wsReady: true,
    vip: { ativo: true, vipAte: now + 30 * 3600_000 },
    warnHours: 24,
    nowMs: now,
  });
  assert.strictEqual(vip30hPrazo24.status, 'concluido');
  assert.strictEqual(vip30hPrazo24.expirandoEmBreve, false);
});

test('Deduplicação de resgates Twitch/Kick impede resgate duplicado dentro do cooldown', () => {
  const now = 1700000000000;
  let ledger = {};
  ledger = routines.registrarResgateLedger(ledger, {
    accountId: 'c1',
    platform: 'twitch',
    channel: 'rodil',
    bonusId: 'xp_3h',
    bonusName: '+15% XP (3h)',
    cost: 900,
    status: 'concluido',
  }, now);

  assert.strictEqual(
    routines.jaResgatadoRecentemente(ledger, { platform: 'twitch', accountId: 'c1', channel: 'rodil', bonusId: 'xp_3h' }, 45 * 60_000, now + 5 * 60_000),
    true,
  );
  assert.strictEqual(
    routines.jaResgatadoRecentemente(ledger, { platform: 'twitch', accountId: 'c1', channel: 'rodil', bonusId: 'xp_3h' }, 45 * 60_000, now + 50 * 60_000),
    false,
  );

  // Selecionador Twitch pula xp_3h já resgatado recentemente e evita duplicação
  const alvos = twitchKick.selecionarAlvosTwitch({
    accountId: 'c2',
    canal: 'rodil',
    saldo: 2000,
    ledger: routines.registrarResgateLedger({}, { accountId: 'c2', platform: 'twitch', channel: 'rodil', bonusId: 'xp_3h', status: 'concluido' }, now),
    nowMs: now + 1000,
  });
  assert.ok(!alvos.some((a) => a.id === 'xp_3h'), 'Não deve selecionar xp_3h já resgatado recentemente');
});

test('Radar contém a lista exata de 4 alvos PvP (Mega Tyranitar, Mega Charizard Y, Mega Blastoise, Mega Meganium)', () => {
  const preset = ev.PRESETS_PADRAO.find((p) => p.id === 'preset-lista-pvp-alvos');
  assert.ok(preset, 'Preset preset-lista-pvp-alvos deve existir');
  assert.strictEqual(preset.especies, 'mega tyranitar, mega charizard y, mega blastoise, mega meganium');
  assert.strictEqual(preset.apenasShiny, true);
  assert.strictEqual(preset.apenasMega, true);
});

test('Seleção configurável de bônus filtra exatamente o que usuário escolher na Twitch e Kick', () => {
  const somenteXp = twitchKick.selecionarAlvosTwitch({
    accountId: 'c1',
    canal: 'rodil',
    saldo: 5000,
    ledger: {},
    allowedBonusIds: ['xp_3h'],
  });
  assert.deepStrictEqual(somenteXp.map((x) => x.id), ['xp_3h']);

  const nenhum = twitchKick.selecionarAlvosTwitch({
    accountId: 'c1',
    canal: 'rodil',
    saldo: 5000,
    ledger: {},
    allowedBonusIds: [],
  });
  assert.strictEqual(nenhum.length, 0);

  assert.ok(twitchKick.textoBateBonusKick('+15% Shiny Boost (1h)', ['shiny']));
  assert.strictEqual(twitchKick.textoBateBonusKick('+15% Shiny Boost (1h)', ['xp', 'captura']), null);
});

test('Kick seleciona até 2 canais distintos combinando manuais + oficiais ao vivo', () => {
  const canais = twitchKick.selecionarCanaisKick2Lives({
    manualSlugs: ['https://kick.com/streamer1/'],
    oficiais: [
      { slug: 'streamer1', nome: 'Streamer 1', ativo: true, aoVivo: true },
      { slug: 'streamer2', nome: 'Streamer 2', ativo: true, aoVivo: true },
      { slug: 'streamer3', nome: 'Streamer 3', ativo: true, aoVivo: true },
    ],
  });
  assert.strictEqual(canais.length, 2);
  assert.deepStrictEqual(canais.map((c) => c.slug), ['streamer1', 'streamer2']);
});

test('Kick seleciona melhor pacote compatível com saldo e respeita bônus escolhidos', () => {
  const rewards = [
    { id: 'r1', title: 'Bônus +15% XP PokeIdle', cost: 200, is_enabled: true, is_paused: false },
    { id: 'r2', title: 'Bônus +15% XP PokeIdle (3h)', cost: 600, is_enabled: true, is_paused: false },
    { id: 'r3', title: 'Bônus de +15% Capture Boost', cost: 500, is_enabled: true, is_paused: false },
    { id: 'r4', title: 'Bônus de +15% Shiny Boost', cost: 1000, is_enabled: true, is_paused: false },
  ];
  const picks = twitchKick.selecionarAlvosKick({
    rewards,
    balance: 1200,
    canal: 'rodil',
    ledger: {},
    allowedKickBonuses: ['xp', 'captura'],
  });
  assert.deepStrictEqual(picks.map((p) => p.id), ['r2', 'r3']);
});

test('XP por Pokémon calcula barra exata, XP/h e ETA para o próximo nível', () => {
  const prog = routines.calcularProgressoXpPokemon(
    { id: 'pk1', speciesId: 392, nome: 'Infernape', level: 3100, xp: 150000, xpNivel: 100000, xpProximo: 200000, active: true, shiny: true },
    { startXp: 125000, startAt: 1000000 },
    1000000 + 1800_000, // 30 min -> 25k XP em 0.5h = 50k/h -> faltam 50k = 1h ETA
  );
  assert.strictEqual(prog.pct, 50);
  assert.strictEqual(Math.round(prog.xpH), 50000);
  assert.strictEqual(Math.round(prog.etaMs), 3600_000);
});

test('Kick gera ULID válido (26 chars Crockford Base32) para transaction_id e respeita cooldown de 90s', () => {
  const u1 = twitchKick.gerarUlid(1700000000000);
  const u2 = twitchKick.gerarUlid(1700000000000);
  assert.strictEqual(u1.length, 26);
  assert.ok(/^[0-9A-HJKMNP-TV-Z]{26}$/.test(u1), 'ULID deve ser Crockford Base32 válido');
  assert.notStrictEqual(u1, u2, 'Dois ULIDs devem ser únicos');

  const rewards = [{ id: 'r1', title: 'Bônus +15% XP PokeIdle', cost: 200, is_enabled: true, is_paused: false }];
  const now = 1700000000000;
  const ledger = routines.registrarResgateLedger({}, { accountId: 'c1', platform: 'kick', channel: 'cogu', bonusId: 'xp:r1', status: 'concluido' }, now);
  // Bloqueado 30s depois (anti-duplicação)
  assert.strictEqual(twitchKick.selecionarAlvosKick({ rewards, balance: 200, canal: 'cogu', ledger, allowedKickBonuses: ['xp'], nowMs: now + 30_000 }).length, 0);
  // Liberado 2 min depois quando juntar 200 pts novamente
  assert.strictEqual(twitchKick.selecionarAlvosKick({ rewards, balance: 200, canal: 'cogu', ledger, allowedKickBonuses: ['xp'], nowMs: now + 120_000 }).length, 1);
});

test('Kick bloqueia recompensas de outros jogos (ex: LoL Idle), sem estoque e carrega fallback de parceiros', () => {
  // Nunca resgata "+10% XP no LoL Idle (1h)" (bug real observado em #ayellol)
  assert.strictEqual(twitchKick.textoBateBonusKick('+10% XP no LoL Idle (1h)', ['xp']), null);
  assert.strictEqual(twitchKick.textoBateBonusKick('Bonus XP Tibia', ['xp']), null);
  assert.ok(twitchKick.textoBateBonusKick('Bônus +15% XP PokeIdle', ['xp']));

  const rewards = [
    { id: 'lol1', title: '+10% XP no LoL Idle (1h)', cost: 20, is_enabled: true, is_paused: false, is_in_stock: true },
    { id: 'poke3h', title: 'Bônus +15% XP PokeIdle (3h)', cost: 600, is_enabled: true, is_paused: false, is_in_stock: false }, // fora de estoque!
    { id: 'poke1h', title: 'Bônus +15% XP PokeIdle', cost: 200, is_enabled: true, is_paused: false, is_in_stock: true },
  ];
  const picks = twitchKick.selecionarAlvosKick({
    rewards,
    balance: 700,
    canal: 'ayellol',
    ledger: {},
    allowedKickBonuses: ['xp'],
  });
  assert.deepStrictEqual(picks.map((p) => p.id), ['poke1h'], 'Deve ignorar LoL Idle e pacote 3h sem estoque, escolhendo PokeIdle 1h');

  const parceiros = twitchKick.carregarCanaisParceirosKick(null, []);
  assert.ok(parceiros.length >= 10, 'Deve possuir lista fallback de parceiros Kick mesmo sem dados de C1');
  assert.ok(parceiros.some((p) => p.slug === 'yetz') && parceiros.some((p) => p.slug === 'axt'));
});

test('Saúde da conta detecta Login, CAPTCHA, WS offline, travamento, Fila PvP OFF e alerta prioritário Mini-PC', () => {
  const t = 1_700_000_500_000;
  assert.strictEqual(routines.avaliarSaudeConta({ accountId: 'c1', connected: false, nowMs: t }).state, 'offline');
  assert.strictEqual(routines.avaliarSaudeConta({ accountId: 'c1', connected: true, captchaRequired: true, nowMs: t }).state, 'captcha_required');
  assert.strictEqual(routines.avaliarSaudeConta({ accountId: 'c1', connected: true, loginRequired: true, nowMs: t }).state, 'need_login');
  assert.strictEqual(routines.avaliarSaudeConta({ accountId: 'c1', connected: true, wsReady: false, connectedAt: t - 5000, nowMs: t }).state, 'connecting');
  assert.strictEqual(routines.avaliarSaudeConta({ accountId: 'c1', connected: true, wsReady: false, connectedAt: t - 35_000, nowMs: t }).state, 'ws_offline');
  assert.strictEqual(routines.avaliarSaudeConta({ accountId: 'c1', connected: true, wsReady: true, nick: 'sucodesaco', lastWsMsgAt: t - 180_000, nowMs: t }).state, 'stalled');

  const c1NoAuto = routines.avaliarSaudeConta({
    accountId: 'c1',
    connected: true,
    wsReady: true,
    nick: 'sucodesaco',
    lastWsMsgAt: t - 4000,
    pvpAutoFila: false,
    nowMs: t,
  });
  assert.strictEqual(c1NoAuto.state, 'pvp_auto_off');
  assert.strictEqual(c1NoAuto.status, 'atencao');

  const c1Ok = routines.avaliarSaudeConta({
    accountId: 'c1',
    connected: true,
    wsReady: true,
    nick: 'sucodesaco',
    lastWsMsgAt: t - 2000,
    pvpAutoFila: true,
    pvpEmFila: true,
    nowMs: t,
  });
  assert.strictEqual(c1Ok.state, 'healthy');
  assert.strictEqual(c1Ok.status, 'concluido');

  const alertas = routines.construirAlertasPrioritarios({
    accounts: [{
      id: 'c1',
      connected: true,
      wsReady: false,
      source: 'mini-pc',
      health: routines.avaliarSaudeConta({ accountId: 'c1', connected: true, loginRequired: true, nowMs: t }),
    }],
  });
  assert.ok(alertas.length >= 1);
  assert.strictEqual(alertas[0].status, 'falha');
  assert.strictEqual(alertas[0].scope, 'C1·Mini-PC');
  assert.strictEqual(alertas[0].healthState, 'need_login');

  // Durante #carregando (loadingBoot=true), nunca pode acusar need_login falso!
  const booting = routines.avaliarSaudeConta({
    accountId: 'c1',
    connected: true,
    wsReady: false,
    loginRequired: true,
    loadingBoot: true,
    connectedAt: t - 4000,
    nowMs: t,
  });
  assert.strictEqual(booting.state, 'connecting');
  assert.strictEqual(booting.status, 'pendente');

  // Sessão tomada (4001) e limite de IP têm estados próprios
  const taken = routines.avaliarSaudeConta({
    accountId: 'c1',
    connected: true,
    wsReady: false,
    sessionTaken: true,
    wsCloseCode: 4001,
    nowMs: t,
  });
  assert.strictEqual(taken.state, 'session_taken');
  assert.strictEqual(taken.status, 'falha');
  assert.ok(taken.detail.includes('4001'));

  const ipLim = routines.avaliarSaudeConta({
    accountId: 'c2',
    connected: true,
    wsReady: false,
    ipLimitReached: true,
    nowMs: t,
  });
  assert.strictEqual(ipLim.state, 'ip_limit');
  assert.strictEqual(ipLim.status, 'falha');
});

test('Twitch bloqueia XM Idle / outros jogos, ignora recompensas OFF/PAUSED e suporta 5h/10h', () => {
  // Bug real observado em #clovaobengala: "XM Idle: Bônus +15% XP (1h)" (300 pts) nunca pode casar com PokeIdle!
  assert.strictEqual(twitchKick.textoBateRecompensaTwitch('xp_1h', 'XM Idle: Bônus +15% XP (1h)', 300), false);
  assert.strictEqual(twitchKick.textoBateRecompensaTwitch('xp_3h', 'XM Idle: Bônus +15% XP (3h)', 900), false);
  assert.strictEqual(twitchKick.textoBateRecompensaTwitch('xp_1h', 'LoL Idle: Bônus +15% XP (1h)', 300), false);

  // Recompensas oficiais do PokeIdle devem casar no pacote exato sem confundir 1h com 3h/5h/10h
  assert.strictEqual(twitchKick.textoBateRecompensaTwitch('xp_1h', 'Bônus +15% XP PokeIdle', 300), true);
  assert.strictEqual(twitchKick.textoBateRecompensaTwitch('xp_1h', 'Bônus +15% XP PokeIdle (3h)', 900), false);
  assert.strictEqual(twitchKick.textoBateRecompensaTwitch('xp_3h', 'Bônus +15% XP PokeIdle (3h)', 900), true);
  assert.strictEqual(twitchKick.textoBateRecompensaTwitch('xp_5h', 'Bônus +15% XP PokeIdle (5h)', 1500), true);
  assert.strictEqual(twitchKick.textoBateRecompensaTwitch('xp_10h', 'Bônus +15% XP PokeIdle (10h)', 3000), true);
  assert.strictEqual(twitchKick.textoBateRecompensaTwitch('shiny_1h', 'Bônus de +15% Shiny Boost', 1000), true);

  // classificarRecompensaTwitch ignora OFF, PAUSED, sem estoque e outros jogos
  assert.strictEqual(twitchKick.classificarRecompensaTwitch({ id: 'x1', title: 'XM Idle: Bônus +15% XP (1h)', cost: 300, isEnabled: true, isPaused: false, isInStock: true }), null);
  assert.strictEqual(twitchKick.classificarRecompensaTwitch({ id: 'd1', title: 'Bônus +15% XP PokeIdle', cost: 300, isEnabled: false, isPaused: false, isInStock: true }), null);
  assert.strictEqual(twitchKick.classificarRecompensaTwitch({ id: 'k1', title: 'Bônus +15% XP PokeIdle', cost: 300, isEnabled: true, isPaused: true, isInStock: true }), null);

  const activeDenis = [
    { id: 'd1', title: 'Bônus +15% XP PokeIdle', cost: 300, isEnabled: false, isPaused: false, isInStock: true },
    { id: 'd2', title: 'Bônus +15% XP PokeIdle (3h)', cost: 900, isEnabled: true, isPaused: false, isInStock: true },
  ].map(twitchKick.classificarRecompensaTwitch).filter(Boolean);

  // Com 720 pts no denissnidertv (300 OFF, só 900 ON), não pode selecionar xp_1h nem abrir popout à toa!
  const picks720 = twitchKick.selecionarAlvosTwitch({
    accountId: 'c1',
    canal: 'denissnidertv',
    saldo: 720,
    ledger: {},
    allowedBonusIds: ['xp_3h', 'xp_1h'],
    availableRewards: activeDenis,
  });
  assert.strictEqual(picks720.length, 0);

  // Com 900 pts no denissnidertv, seleciona xp_3h com exactTitle preenchido
  const picks900 = twitchKick.selecionarAlvosTwitch({
    accountId: 'c1',
    canal: 'denissnidertv',
    saldo: 900,
    ledger: {},
    allowedBonusIds: ['xp_3h', 'xp_1h'],
    availableRewards: activeDenis,
  });
  assert.deepStrictEqual(picks900.map((p) => p.id), ['xp_3h']);
  assert.strictEqual(picks900[0].exactTitle, 'Bônus +15% XP PokeIdle (3h)');

  // Deduplicação por grupo: se xp_3h já foi resgatado há 5 min, não pode cair para xp_1h no mesmo canal!
  const t0 = 1_700_000_000_000;
  const led = routines.registrarResgateLedger({}, { accountId: 'c2', platform: 'twitch', channel: 'rodil', bonusId: 'xp_3h', status: 'concluido' }, t0);
  const picks5m = twitchKick.selecionarAlvosTwitch({
    accountId: 'c2',
    canal: 'rodil',
    saldo: 5000,
    ledger: led,
    allowedBonusIds: ['xp_3h', 'xp_1h', 'capture_3h'],
    nowMs: t0 + 5 * 60_000,
    dedupWindowMs: 50 * 60_000,
  });
  assert.ok(!picks5m.some((p) => p.group === 'xp'), 'Não deve resgatar xp_1h 5 min após xp_3h no mesmo canal');
  assert.ok(picks5m.some((p) => p.id === 'capture_3h'), 'Outros grupos (capture) continuam liberados');
});

test('Sincronização PC <-> Mini-PC mescla ledgers sem duplicar resgates e limpa User-Agent Twitch', () => {
  const t0 = 1_700_000_000_000;
  let pcLedger = routines.registrarResgateLedger({}, {
    accountId: 'c1',
    platform: 'twitch',
    channel: 'rodil',
    bonusId: 'xp_3h',
    bonusName: '+15% XP (3h)',
    cost: 900,
    status: 'concluido',
  }, t0);
  let miniLedger = routines.registrarResgateLedger({}, {
    accountId: 'c2',
    platform: 'twitch',
    channel: 'axt',
    bonusId: 'xp_1h',
    bonusName: '+15% XP (1h)',
    cost: 300,
    status: 'concluido',
  }, t0 + 30_000);
  // Se um lado tinha tentativa falha mais antiga e o outro concluiu, prevalece concluído mais recente
  miniLedger = routines.registrarResgateLedger(miniLedger, {
    accountId: 'c1',
    platform: 'twitch',
    channel: 'rodil',
    bonusId: 'xp_3h',
    status: 'atencao',
  }, t0 - 10_000);

  const merged = twitchKick.mesclarLedgersResgate(pcLedger, miniLedger, 80);
  // No failover p/ Mini-PC 10 min depois, nem C1 (#rodil) nem C2 (#axt) podem resgatar XP duplicado
  const picksC1 = twitchKick.selecionarAlvosTwitch({
    accountId: 'c1',
    canal: 'rodil',
    saldo: 3000,
    ledger: merged,
    allowedBonusIds: ['xp_3h', 'xp_1h'],
    nowMs: t0 + 10 * 60_000,
  });
  const picksC2 = twitchKick.selecionarAlvosTwitch({
    accountId: 'c2',
    canal: 'axt',
    saldo: 1000,
    ledger: merged,
    allowedBonusIds: ['xp_1h'],
    nowMs: t0 + 10 * 60_000,
  });
  assert.strictEqual(picksC1.length, 0, 'Failover Mini-PC deve respeitar resgate recente feito pelo PC Principal');
  assert.strictEqual(picksC2.length, 0, 'PC Principal deve respeitar resgate recente feito pelo Mini-PC');

  const rawUa = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) twitch-mod/1.0.0 Chrome/132.0.0.0 Electron/34.3.0 Safari/537.36';
  const cleanUa = twitchKick.limparUserAgentTwitch(rawUa);
  assert.ok(!/Electron\//i.test(cleanUa) && !/twitch-mod\//i.test(cleanUa), 'User-Agent Twitch não deve expor Electron/');
  assert.ok(/Chrome\/132/i.test(cleanUa), 'User-Agent Twitch deve manter assinatura Chrome padrão');
});

test('Modo Viagem: Twitch respeita duração real (3h = 172m entre canais), pula loja offline por 25m e Kick Viagem libera apenas C1', () => {
  // Kick Modo Viagem: padrão bloqueado no Mini-PC; quando ativado, libera SOMENTE C1
  assert.strictEqual(routines.podeUsarKickNaConta({ isMini: true, accountId: 'c1', allowMiniKickTravel: false }), false);
  assert.strictEqual(routines.podeUsarKickNaConta({ isMini: true, accountId: 'c1', allowMiniKickTravel: true }), true);
  assert.strictEqual(routines.podeUsarKickNaConta({ isMini: true, accountId: 'c2', allowMiniKickTravel: true }), false);

  const t0 = 1_700_000_000_000;
  // C2 resgatou xp_3h em #rodil -> 60 min depois NÃO pode queimar pontos resgatando XP em #axt!
  let led = routines.registrarResgateLedger({}, {
    accountId: 'c2',
    platform: 'twitch',
    channel: 'rodil',
    bonusId: 'xp_3h',
    status: 'concluido',
  }, t0);
  const picks60m = twitchKick.selecionarAlvosTwitch({
    accountId: 'c2',
    canal: 'axt',
    saldo: 3000,
    ledger: led,
    allowedBonusIds: ['xp_3h', 'xp_1h'],
    dedupWindowMs: 50 * 60_000,
    nowMs: t0 + 60 * 60_000,
  });
  assert.strictEqual(picks60m.length, 0, 'Não deve queimar pontos em outro canal enquanto xp_3h ainda tem 2h restantes');

  // 175 min depois (faltando 5 min para acabar as 3h), libera renovação automática!
  const picks175m = twitchKick.selecionarAlvosTwitch({
    accountId: 'c2',
    canal: 'axt',
    saldo: 3000,
    ledger: led,
    allowedBonusIds: ['xp_3h', 'xp_1h'],
    dedupWindowMs: 50 * 60_000,
    nowMs: t0 + 175 * 60_000,
  });
  assert.deepStrictEqual(picks175m.map((p) => p.id), ['xp_3h']);

  // Se a loja de #rodil falhou (streamer offline c/ loja fechada), pula #rodil por 25m mas libera #yetz na hora
  const failLed = routines.registrarResgateLedger({}, {
    accountId: 'c1',
    platform: 'twitch',
    channel: 'rodil',
    bonusId: 'xp_1h',
    status: 'atencao',
    error: 'Loja offline',
  }, t0);
  assert.strictEqual(
    twitchKick.selecionarAlvosTwitch({ accountId: 'c1', canal: 'rodil', saldo: 1000, ledger: failLed, allowedBonusIds: ['xp_1h'], dedupWindowMs: 50 * 60_000, nowMs: t0 + 5 * 60_000 }).length,
    0,
  );
  assert.strictEqual(
    twitchKick.selecionarAlvosTwitch({ accountId: 'c1', canal: 'yetz', saldo: 1000, ledger: failLed, allowedBonusIds: ['xp_1h'], dedupWindowMs: 50 * 60_000, nowMs: t0 + 5 * 60_000 }).length,
    1,
  );
});

console.log(`PASS (${passed} testes de rotinas/drops/radar/Twitch-Kick)`);
