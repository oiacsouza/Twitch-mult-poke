'use strict';

const assert = require('assert');
const ex = require('../shared/event-xp-farm');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('Testando shared/event-xp-farm.js (Regras de Evento XP vs Farm em C2–C4)...');

const NOW = 1_797_500_000_000;
const HUNTS = [
  { slug: 'snorlax', nome: 'Snorlax', area: 'outland', regiao: 'outland', nivel: 1500 },
  { slug: 'pikachu', nome: 'Pikachu', area: 'kanto', regiao: 'kanto', nivel: 20 },
  { slug: 'dragonite', nome: 'Dragonite', area: 'kanto', regiao: 'kanto', nivel: 350 },
  { slug: 'garchomp_sinnoh', nome: 'Garchomp', area: 'orre', regiao: 'sinnoh', nivel: 1200 },
  { slug: 'kingambit_paldea', nome: 'Kingambit', area: 'orre', regiao: 'paldea', nivel: 1600 },
  { slug: 'roaring_moon_paldea', nome: 'Roaring Moon', area: 'orre', regiao: 'paldea', nivel: 2600 },
];

test('Normaliza evento ativo com prazo e separa XP puro vs evento misto 50/50', () => {
  const puro = ex.normalizarEventoAtivo({ xpTreinadorPct: 50, xpPokemonPct: 50, farmPct: 0, terminaEm: NOW + 3600_000 }, NOW);
  assert.strictEqual(puro.active, true);
  assert.strictEqual(puro.xpTreinadorPct, 50);
  assert.strictEqual(puro.farmPct, 0);
  assert.strictEqual(puro.label, '+50% XP');

  const misto = ex.normalizarEventoAtivo({ xpTreinadorPct: 50, xpPokemonPct: 50, farmPct: 50, terminaEm: NOW + 1800_000 }, NOW);
  assert.strictEqual(misto.active, true);
  assert.strictEqual(misto.label, '+50% XP · +50% Farm');

  const expirado = ex.normalizarEventoAtivo({ xpTreinadorPct: 100, xpPokemonPct: 100, farmPct: 0, terminaEm: NOW - 1000 }, NOW);
  assert.strictEqual(expirado.active, false);
});

test('Regra padrão (xp_gt_farm): ativa Farm de XP em +50% XP puro ou +100% XP/+50% Farm, mas mantém Farm em 50% XP / 50% Farm', () => {
  const cfg = ex.normalizarConfigEventoXp({ enabled: true, ruleMode: 'xp_gt_farm', minXpPct: 20 });

  const dPuro = ex.avaliarDecisaoEvento({
    config: cfg,
    accountId: 'c2',
    eventoInfo: { xpTreinadorPct: 50, xpPokemonPct: 50, farmPct: 0, terminaEm: NOW + 60_000 },
    serverNowMs: NOW,
  });
  assert.strictEqual(dPuro.targetMode, 'xp');
  assert.strictEqual(dPuro.shouldUseXp, true);

  const dEmpate50 = ex.avaliarDecisaoEvento({
    config: cfg,
    accountId: 'c2',
    eventoInfo: { xpTreinadorPct: 50, xpPokemonPct: 50, farmPct: 50, terminaEm: NOW + 60_000 },
    serverNowMs: NOW,
  });
  assert.strictEqual(dEmpate50.targetMode, 'farm');
  assert.strictEqual(dEmpate50.shouldUseXp, false);

  const dXpMaior = ex.avaliarDecisaoEvento({
    config: cfg,
    accountId: 'c3',
    eventoInfo: { xpTreinadorPct: 100, xpPokemonPct: 100, farmPct: 50, terminaEm: NOW + 60_000 },
    serverNowMs: NOW,
  });
  assert.strictEqual(dXpMaior.targetMode, 'xp');

  // C1 nunca entra no controle de alts
  const dC1 = ex.avaliarDecisaoEvento({ config: cfg, accountId: 'c1', eventoInfo: { xpTreinadorPct: 100, terminaEm: NOW + 60_000 }, serverNowMs: NOW });
  assert.strictEqual(dC1.targetMode, 'keep');
});

test('Regras xp_only, custom, any_xp e overrides manual/global respeitam escolha do usuário', () => {
  const misto20 = { xpTreinadorPct: 50, xpPokemonPct: 50, farmPct: 20, terminaEm: NOW + 60_000 };

  const only = ex.normalizarConfigEventoXp({ enabled: true, ruleMode: 'xp_only', minXpPct: 20 });
  assert.strictEqual(ex.avaliarDecisaoEvento({ config: only, accountId: 'c2', eventoInfo: misto20, serverNowMs: NOW }).targetMode, 'farm');

  const customOk = ex.normalizarConfigEventoXp({ enabled: true, ruleMode: 'custom', minXpPct: 50, maxFarmPct: 25 });
  assert.strictEqual(ex.avaliarDecisaoEvento({ config: customOk, accountId: 'c2', eventoInfo: misto20, serverNowMs: NOW }).targetMode, 'xp');

  const customBlock = ex.normalizarConfigEventoXp({ enabled: true, ruleMode: 'custom', minXpPct: 50, maxFarmPct: 10 });
  assert.strictEqual(ex.avaliarDecisaoEvento({ config: customBlock, accountId: 'c2', eventoInfo: misto20, serverNowMs: NOW }).targetMode, 'farm');

  const anyXp = ex.normalizarConfigEventoXp({ enabled: true, ruleMode: 'any_xp', minXpPct: 20 });
  assert.strictEqual(ex.avaliarDecisaoEvento({ config: anyXp, accountId: 'c4', eventoInfo: { xpTreinadorPct: 50, farmPct: 50, terminaEm: NOW + 60_000 }, serverNowMs: NOW }).targetMode, 'xp');

  // Override por conta vence global e evento
  const ov = ex.normalizarConfigEventoXp({
    enabled: true,
    ruleMode: 'xp_only',
    accounts: { c4: { override: 'force_xp' }, c3: { override: 'force_farm' } },
  });
  assert.strictEqual(ex.avaliarDecisaoEvento({ config: ov, accountId: 'c4', eventoInfo: null, serverNowMs: NOW }).targetMode, 'xp');
  assert.strictEqual(ex.avaliarDecisaoEvento({ config: ov, accountId: 'c3', eventoInfo: { xpTreinadorPct: 100, farmPct: 0, terminaEm: NOW + 60_000 }, serverNowMs: NOW }).targetMode, 'farm');
});

test('Ciclo completo: memoriza Outland padrão -> muda p/ Hunt XP no evento -> restaura Outland ao acabar evento', () => {
  const cfg = ex.normalizarConfigEventoXp({
    enabled: true,
    ruleMode: 'xp_gt_farm',
    minXpPct: 25,
    accounts: {
      c2: { enabled: true, xpHuntMode: 'auto', homeHuntSlug: '' },
    },
  });

  // 1. Sem evento em snorlax (Outland): memoriza homeHuntSlug e fica
  const p1 = ex.planejarAcaoContaEventoXp({
    accountId: 'c2',
    config: cfg,
    runtime: { connected: true, wsReady: true, level: 1800, huntSlug: 'snorlax', swappedToXp: false },
    eventoInfo: null,
    huntsCatalog: HUNTS,
    nowMs: NOW,
  });
  assert.strictEqual(p1.action, 'remember_home');
  assert.strictEqual(p1.rememberSlug, 'snorlax');

  // 2. Começa evento +100% XP -> troca de 'snorlax' para melhor hunt XP liberada (kingambit_paldea Nv 1600 <= 1800)
  const p2 = ex.planejarAcaoContaEventoXp({
    accountId: 'c2',
    config: cfg,
    runtime: { connected: true, wsReady: true, level: 1800, huntSlug: 'snorlax', rememberedHomeSlug: 'snorlax', swappedToXp: false },
    eventoInfo: { xpTreinadorPct: 100, xpPokemonPct: 100, farmPct: 0, terminaEm: NOW + 300_000 },
    huntsCatalog: HUNTS,
    nowMs: NOW + 25_000,
  });
  assert.strictEqual(p2.action, 'switch_xp');
  assert.strictEqual(p2.targetSlug, 'kingambit_paldea');

  // 3. Se estiver em Torre/Boss, aguarda sem interromper
  const pTorre = ex.planejarAcaoContaEventoXp({
    accountId: 'c2',
    config: cfg,
    runtime: { connected: true, wsReady: true, level: 1800, huntSlug: 'snorlax', rememberedHomeSlug: 'snorlax', inTower: true },
    eventoInfo: { xpTreinadorPct: 100, xpPokemonPct: 100, farmPct: 0, terminaEm: NOW + 300_000 },
    huntsCatalog: HUNTS,
    nowMs: NOW + 50_000,
  });
  assert.strictEqual(pTorre.action, 'none');

  // 4. Evento termina -> volta automaticamente para 'snorlax'
  const p4 = ex.planejarAcaoContaEventoXp({
    accountId: 'c2',
    config: cfg,
    runtime: { connected: true, wsReady: true, level: 1825, huntSlug: 'kingambit_paldea', rememberedHomeSlug: 'snorlax', swappedToXp: true, lastSwitchAt: NOW + 25_000 },
    eventoInfo: null,
    huntsCatalog: HUNTS,
    nowMs: NOW + 120_000,
  });
  assert.strictEqual(p4.action, 'switch_home');
  assert.strictEqual(p4.targetSlug, 'snorlax');
});

console.log(`PASS (${passed} testes de Evento XP Alts)`);
