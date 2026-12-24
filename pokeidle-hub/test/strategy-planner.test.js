'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const strat = require('../shared/strategy-planner');
const { FlipService } = require('../shared/flip-service');
const path = require('path');
const fs = require('fs');
const os = require('os');

const SAMPLE_HUNTS = [
  { slug: 'outland_1', nome: 'Outland 1', area: 'outland', regiao: 'outland', nivel: 150 },
  { slug: 'rattata', nome: 'Rattata', area: 'kanto', regiao: 'kanto', nivel: 500 },
  { slug: 'metagross_hoenn', nome: 'Metagross', area: 'hoenn', regiao: 'hoenn', nivel: 1500 },
  { slug: 'garchomp_sinnoh', nome: 'Garchomp', area: 'sinnoh', regiao: 'sinnoh', nivel: 2000 },
  { slug: 'staraptor_sinnoh', nome: 'Staraptor', area: 'sinnoh', regiao: 'sinnoh', nivel: 3500 },
];

const SAMPLE_ACCOUNTS = [
  {
    id: 'c1',
    nick: 'sucodesaco',
    connected: true,
    source: 'local',
    level: 3650,
    gold: 2_100_000_000,
    orbs: 420,
    xpH: 2_500_000_000,
    goldH: 15_000_000,
    zone: 'staraptor_sinnoh',
    zoneDisplay: 'Staraptor (Nv 3500)',
    vip: { ativo: true },
    bicicleta: { equipada: 12, equipadaRar: 'comum', qtd: 1 },
    guildBonusPct: 15,
    aoeItems: { 59194: 2, 70011: 1 },
    partyProgress: [{ id: 't1', nome: 'Shiny Tyranitar', level: 3400, active: true, shiny: true, tmAoe: true }],
  },
  {
    id: 'c2',
    nick: 'cubosdegelo',
    connected: true,
    source: 'mini-pc',
    level: 1920,
    gold: 180_000_000,
    orbs: 120,
    xpH: 420_000_000,
    goldH: 4_000_000,
    zone: 'outland_1',
    zoneDisplay: 'Outland 1',
    vip: { ativo: true },
    bicicleta: { equipada: null, equipadaRar: null, qtd: 0 },
    guildBonusPct: 15,
    aoeItems: { 70013: 2 },
    partyProgress: [{ id: 'p2', nome: 'Garchomp', level: 1800, active: true, shiny: false }],
  },
  {
    id: 'c3',
    nick: 'caldodexana',
    connected: true,
    source: 'mini-pc',
    level: 1550,
    gold: 90_000_000,
    orbs: 60,
    xpH: 20_000_000, // propositalmente muito abaixo do esperado em Nv 1500
    goldH: 800_000,
    zone: 'metagross_hoenn',
    zoneDisplay: 'Metagross (Nv 1500)',
    vip: { ativo: true },
    bicicleta: { equipada: null, equipadaRar: null, qtd: 0 },
    guildBonusPct: 15,
    aoeItems: {},
    partyProgress: [{ id: 'p3', nome: 'Tyranitar', level: 1500, active: true, shiny: false }],
  },
  {
    id: 'c4',
    nick: 'pasteldexota',
    connected: false,
    source: 'offline',
    level: 1700,
    gold: 0,
    orbs: 0,
    xpH: null,
    goldH: null,
    zone: '',
    aoeItems: {},
  },
];

test('formulas oficiais: xpDoNivel, ouroPorKillDoNivel, tierOutlandDoNivel e descontoCooldownSpeedPct', () => {
  assert.equal(strat.xpDoNivel(150), 13500);
  assert.ok(strat.xpDoNivel(3500) > strat.xpDoNivel(150) * 50);
  assert.ok(strat.ouroPorKillDoNivel(150) >= 720 && strat.ouroPorKillDoNivel(150) <= 740);
  const t1920 = strat.tierOutlandDoNivel(1920);
  assert.equal(t1920.tier, 7);
  assert.equal(t1920.mult, 1.65);
  assert.equal(t1920.nextMinLevel, 2000);
  assert.equal(t1920.levelsToNext, 80);
  // Mega Alakazam Spd 150 IV 26 -> 5.48% (ficha oficial do usuário)
  assert.equal(strat.descontoCooldownSpeedPct(150, 26), 5.48);
});

test('Planejador de Objetivos: diferencia cotações ao vivo vs referência e nunca inventa preço de bike pronta', () => {
  const now = Date.now();
  // Sem market.itens ao vivo -> Z-Move usa referência 13/12 marcada explicitamente, bike pronta sem dados cai para craft
  const resRef = strat.avaliarObjetivosEstrategicos({
    accounts: SAMPLE_ACCOUNTS,
    marketItemPrices: {},
    salesBySpecies: {},
    nowMs: now,
  });
  const zmRef = resRef.goals.find((g) => g.id === 'zmove_tyra');
  assert.equal(zmRef.priceSource, 'referencia');
  assert.equal(resRef.resources.zmoveFrags, 2);
  assert.ok(resRef.missingData.length >= 2);

  // Com market.itens ao vivo -> marca como ao_vivo e usa preços reais
  const livePrices = {
    59194: { minGold: 1_650_000_000, minOrb: 260, updatedAt: now - 60_000 },
    70080: { minGold: 5_400_000_000, minOrb: 820, updatedAt: now - 60_000 },
    70013: { minGold: 680_000_000, minOrb: 100, updatedAt: now - 60_000 },
  };
  const resLive = strat.avaliarObjetivosEstrategicos({
    accounts: SAMPLE_ACCOUNTS,
    marketItemPrices: livePrices,
    salesBySpecies: {},
    nowMs: now,
  });
  const zmLive = resLive.goals.find((g) => g.id === 'zmove_tyra');
  const bkLive = resLive.goals.find((g) => g.id === 'bicicletas');
  assert.equal(zmLive.priceSource, 'ao_vivo');
  assert.equal(zmLive.unitOrbs, 260);
  assert.equal(bkLive.priceSource, 'ao_vivo');
  assert.equal(bkLive.unitGold, 5_400_000_000);
});

test('Otimizador de XP: compara C1–C4, identifica farm abaixo do esperado e calcula ETA real', () => {
  const res = strat.avaliarOtimizadorXp({
    accounts: SAMPLE_ACCOUNTS,
    huntsCatalog: SAMPLE_HUNTS,
    nowMs: Date.now(),
  });
  assert.equal(res.accounts.length, 4);
  const c1 = res.accounts.find((a) => a.id === 'c1');
  const c2 = res.accounts.find((a) => a.id === 'c2');
  const c3 = res.accounts.find((a) => a.id === 'c3');
  assert.equal(c1.bestZone.slug, 'staraptor_sinnoh');
  assert.ok(c1.etaHours > 0);
  assert.equal(c2.inOutland, true);
  assert.equal(c2.status, 'outland');
  assert.equal(c3.status, 'atencao'); // 20M/h em Nv 1500 está muito abaixo do benchmark
  assert.equal(res.rankingByXpH[0].id, 'c1');
});

test('Planejador de Outland: avalia +20% criticamente e produz Entrar/Esperar/Sair por conta', () => {
  const now = Date.now();
  // Sem evento: C2 (na Outland, faltando só 80 níveis pro Tier 8) deve SAIR; C1 deve ESPERAR
  const noEv = strat.avaliarPlanejadorOutland({
    accounts: SAMPLE_ACCOUNTS,
    evento: { farmPct: 0, xpTreinadorPct: 0, xpPokemonPct: 0 },
    huntsCatalog: SAMPLE_HUNTS,
    marketItemPrices: {},
    nowMs: now,
  });
  assert.equal(noEv.accounts.find((a) => a.id === 'c1').decision, 'ESPERAR');
  assert.equal(noEv.accounts.find((a) => a.id === 'c2').decision, 'SAIR');
  assert.equal(noEv.ruleCritique.configuredMinPct, 20);
  assert.ok(noEv.ruleCritique.netLiftWithLootBoostPct < noEv.ruleCritique.netLiftWithoutLootBoostPct);

  // Evento +20% Farm puro: C2 (já na Outland -> MANTER), C3 (fora -> ENTRAR), C1 (mínimo 50% -> ESPERAR)
  const ev20 = strat.avaliarPlanejadorOutland({
    accounts: SAMPLE_ACCOUNTS,
    evento: { farmPct: 20, xpTreinadorPct: 0, xpPokemonPct: 0 },
    huntsCatalog: SAMPLE_HUNTS,
    marketItemPrices: {},
    nowMs: now,
  });
  assert.equal(ev20.accounts.find((a) => a.id === 'c1').decision, 'ESPERAR');
  assert.equal(ev20.accounts.find((a) => a.id === 'c2').decision, 'MANTER');
  assert.equal(ev20.accounts.find((a) => a.id === 'c3').decision, 'ENTRAR');

  // Evento +50% XP e +20% Farm: XP domina -> C2 deve SAIR para aproveitar XP!
  const evXpDom = strat.avaliarPlanejadorOutland({
    accounts: SAMPLE_ACCOUNTS,
    evento: { farmPct: 20, xpTreinadorPct: 50, xpPokemonPct: 50 },
    huntsCatalog: SAMPLE_HUNTS,
    marketItemPrices: {},
    nowMs: now,
  });
  assert.equal(evXpDom.accounts.find((a) => a.id === 'c2').decision, 'SAIR');

  // Reconhece slugs reais de Outland do PokeIdle (ex: brave_blastoise) e nunca recomenda slug inexistente outland_1
  const evRealOutland = strat.avaliarPlanejadorOutland({
    accounts: [{ ...SAMPLE_ACCOUNTS[1], zone: 'brave_blastoise', zoneDisplay: 'Brave Blastoise' }],
    evento: { farmPct: 25, xpTreinadorPct: 0, xpPokemonPct: 0 },
    huntsCatalog: [...SAMPLE_HUNTS, { slug: 'brave_blastoise', nome: 'Brave Blastoise', area: 'outland', nivel: 150 }],
    marketItemPrices: {},
    nowMs: now,
  });
  const c2Out = evRealOutland.accounts.find((a) => a.id === 'c2');
  assert.equal(c2Out.inOutland, true);
  assert.equal(c2Out.outlandSlug, 'brave_blastoise');
});

test('Radar de Compras: avalia Z-Move, Bicicletas vs craft, Shiny Farmers com desconto real e zero auto-compra', () => {
  const now = Date.now();
  const marketItemPrices = {
    59194: { minGold: 1_600_000_000, minOrb: 250, updatedAt: now - 30_000 },
    70013: { minGold: 700_000_000, minOrb: 100, updatedAt: now - 30_000 },
    70080: { minGold: 5_200_000_000, minOrb: 790, updatedAt: now - 30_000 },
  };
  const salesBySpecies = {
    636: [
      { id: '1', speciesId: 636, shiny: true, potencia: 1, moeda: 'orb', preco: 1400, em: now - 86_400_000 },
      { id: '2', speciesId: 636, shiny: true, potencia: 1, moeda: 'orb', preco: 1500, em: now - 172_800_000 },
      { id: '3', speciesId: 636, shiny: true, potencia: 2, moeda: 'orb', preco: 1600, em: now - 259_200_000 },
    ],
  };
  const shinyListings = [
    { id: 99001, speciesId: 636, nome: 'Larvesta', shiny: true, potencia: 1, level: 120, nota: 5.2, moeda: 'orb', preco: 1100, seenAt: now },
  ];

  const radar = strat.avaliarRadarCompras({
    accounts: SAMPLE_ACCOUNTS,
    marketItemPrices,
    shinyListings,
    salesBySpecies,
    nowMs: now,
  });

  assert.match(radar.autoBuyPolicy, /zero compra automática/i);
  assert.equal(radar.zmove.withinBudgetOrbs, true);
  const comum = radar.bikes.items.find((b) => b.id === 'comum');
  assert.equal(comum.cheaperThanCraftGold, true);
  assert.equal(comum.isBargain, true);
  const rara = radar.bikes.items.find((b) => b.id === 'rara');
  assert.equal(rara.quote.source, 'sem_dados'); // não inventa preço

  assert.equal(radar.shinyFarmers.offers.length, 1);
  assert.equal(radar.shinyFarmers.offers[0].anuncioId, 99001);
  assert.ok(radar.shinyFarmers.offers[0].discountPct >= 25);
  assert.equal(radar.shinyFarmers.offers[0].isGoodDeal, true);
});

test('FlipService captura TODOS os itens de market.itens (Gold + Gemas) incluindo Z-Move #59194 e Bicicletas #70080', () => {
  const tmpCache = path.join(os.tmpdir(), `flip-test-${Date.now()}.json`);
  const svc = new FlipService({
    cachePath: tmpCache,
    getPokedexMap: () => ({ 636: { id: 636, name: 'Larvesta' } }),
    getAccountRuntime: () => ({ connected: true, wsReady: true, gold: 500_000_000, items: {}, pokemons: [] }),
    sendGameCommand: () => {},
  });

  svc.onMarketData({
    kind: 'items',
    nossa: true,
    resumo: {
      59194: { minGold: 1_690_000_000, minOrb: 270, anuncios: 95, unidades: 210 },
      70080: { minGold: 5_500_000_000, minOrb: 810, anuncios: 14, unidades: 14 },
      70013: { minGold: 690_000_000, minOrb: 100, anuncios: 900, unidades: 1500 },
    },
    medias: {
      59194: { gold: { media: 1_710_000_000 }, orb: { media: 275 } },
    },
  });

  const prices = svc.getMarketItemPrices();
  assert.equal(prices['59194'].minGold, 1_690_000_000);
  assert.equal(prices['59194'].minOrb, 270);
  assert.equal(prices['70080'].minGold, 5_500_000_000);
  assert.equal(prices['70080'].minOrb, 810);
  assert.equal(prices['70013'].minOrb, 100);

  // Também retém ofertas Shiny vistas em market-packet
  svc.onMarketPacket({
    linhas: [
      {
        id: 88123,
        tipo: 'pokemon',
        estado: 'aberto',
        moeda: 'orb',
        preco: 1150,
        ficha: { speciesId: 636, nome: 'Larvesta', level: 80, shiny: true, potencia: 1, quality: 1.2 },
      },
    ],
  });
  const shinies = svc.getShinyListings();
  assert.equal(shinies.length, 1);
  assert.equal(shinies[0].id, 88123);

  try { fs.unlinkSync(tmpCache); } catch {}
});
