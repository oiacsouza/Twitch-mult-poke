'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const autosell = require('../shared/autosell.js');
const pokedex = require('../data/pokedex.json');

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

function makeOutlandPk(overrides = {}) {
  return {
    id: 'pk-out-1',
    speciesId: 2022, // Enraged Typhlosion
    level: 100,
    potencia: 2,
    quality: 1.8,
    nota: 3.611,
    shiny: false,
    ivs: { hp: 18, atk: 19, def: 18, spAtk: 20, spDef: 18, speed: 18 },
    ...overrides,
  };
}

test('identifica Outland pela pokedex ou speciesId >= 2001 e soma IVs com speed', () => {
  const outlandEntry = Object.entries(pokedex).find(([, s]) => s && s.outland === true);
  assert.ok(outlandEntry, 'pokedex.json deve conter espécies Outland');
  const outSid = Number(outlandEntry[0]);

  const pk = makeOutlandPk({ speciesId: outSid });
  assert.equal(autosell.ehOutlandPokemon(pk, pokedex), true);
  assert.equal(autosell.somaIvsPokemon(pk), 111);

  const normalPk = makeOutlandPk({ id: 'pk-cam', speciesId: 323 }); // Camerupt
  assert.equal(autosell.ehOutlandPokemon(normalPk, pokedex), false);
});

test('filtra elegiveis respeitando travas reais de mercado e protecoes do usuario', () => {
  const inv = {
    activeId: 'pk-ativo',
    pvpIds: ['pk-pvp'],
    postoIds: ['pk-casa'],
    gold: 100_000_000,
    mercado: { taxaDiaria: 100_000, maxAnunciosPokemon: 10, pokemonMin: { level: 50, nota: 3.5 } },
    pokemons: [
      makeOutlandPk({ id: 'pk-ativo' }),
      makeOutlandPk({ id: 'pk-slot', slot: 1 }),
      makeOutlandPk({ id: 'pk-pvp' }),
      makeOutlandPk({ id: 'pk-casa' }),
      makeOutlandPk({ id: 'pk-starter', starter: true }),
      makeOutlandPk({ id: 'pk-shiny', shiny: true }),
      makeOutlandPk({ id: 'pk-p5', potencia: 5, nota: 5.1 }),
      makeOutlandPk({ id: 'pk-equip', heldItemId: 12 }),
      makeOutlandPk({ id: 'pk-lvl', level: 400 }),
      makeOutlandPk({ id: 'pk-nota-baixa', nota: 3.1 }),
      makeOutlandPk({ id: 'pk-camerupt', speciesId: 323, potencia: 2, nota: 3.658 }),
      makeOutlandPk({ id: 'pk-skip' }),
      makeOutlandPk({ id: 'pk-ok-1', nota: 3.791 }),
      makeOutlandPk({ id: 'pk-ok-2', level: 100, nota: 3.541 }),
    ],
  };

  const ruleOnlyOutland = {
    onlyOutland: true,
    excludeP5: true,
    maxLevel: 150,
    skipIds: ['pk-skip'],
  };
  const res1 = autosell.filtrarElegiveisVenda(inv, ruleOnlyOutland, pokedex);
  assert.deepEqual(
    res1.eligible.map((e) => e.pk.id),
    ['pk-ok-2', 'pk-ok-1']
  );

  const reasons = Object.fromEntries(res1.excluded.map((e) => [e.pk.id, e.reason]));
  assert.equal(reasons['pk-ativo'], 'active');
  assert.equal(reasons['pk-slot'], 'team_slot');
  assert.equal(reasons['pk-pvp'], 'pvp');
  assert.equal(reasons['pk-casa'], 'house');
  assert.equal(reasons['pk-starter'], 'starter');
  assert.equal(reasons['pk-shiny'], 'shiny_blocked');
  assert.equal(reasons['pk-p5'], 'p5_protected');
  assert.equal(reasons['pk-equip'], 'equipped');
  assert.equal(reasons['pk-lvl'], 'above_max_level');
  assert.equal(reasons['pk-nota-baixa'], 'below_market_min');
  assert.equal(reasons['pk-camerupt'], 'not_outland');
  assert.equal(reasons['pk-skip'], 'manual_skip');

  // Mesmo tentando passar onlyOutland=false, trava estrita bloqueia nao-Outland (Camerupt) e Shiny
  const res2 = autosell.filtrarElegiveisVenda(inv, { ...ruleOnlyOutland, onlyOutland: false }, pokedex);
  assert.equal(autosell.normalizarRegra({ onlyOutland: false }).onlyOutland, true);
  assert.ok(!res2.eligible.some((e) => e.pk.id === 'pk-camerupt'));
  assert.ok(!res2.eligible.some((e) => e.pk.id === 'pk-shiny'));
});

test('bloqueia completamente conta principal c1, c4 e indefinida mesmo com enabled=true', () => {
  const inv = {
    gold: 100_000_000,
    mercado: { taxaDiaria: 100_000, maxAnunciosPokemon: 5 },
    pokemons: [makeOutlandPk({ id: 'pk-1' })],
  };

  assert.equal(autosell.ehContaPermitidaAutoVenda('c1'), false);
  assert.equal(autosell.ehContaPermitidaAutoVenda('c2'), true);
  assert.equal(autosell.ehContaPermitidaAutoVenda('c3'), true);
  assert.equal(autosell.ehContaPermitidaAutoVenda('c4'), false);

  for (const accId of ['c1', 'c4', undefined, '']) {
    const plan = autosell.planejarAcoesAutoVenda({
      accountId: accId,
      inventory: inv,
      myListings: [],
      tracker: { ads: {}, pks: {}, pending: [] },
      rule: { enabled: true, startPrice: 50_000_000, dropStep: 5_000_000, floorPrice: 5_000_000 },
      pokedexMap: pokedex,
    });
    assert.equal(plan.rule.enabled, false);
    assert.equal(plan.actions.length, 0);
    assert.equal(plan.eligible.length, 0);
    assert.equal(plan.summary.blockedReason, 'account_blocked');
  }
});

test('cria novos anuncios em C2 e C3 respeitando limite de slots e ouro disponivel', () => {
  const now = 1_700_000_000_000;
  const inv = {
    gold: 2_500_000, // paga só 2 anúncios de 10 dias (1M cada), não paga o 3o
    mercado: { taxaDiaria: 100_000, maxAnunciosPokemon: 5 },
    pokemons: [
      makeOutlandPk({ id: 'pk-1', nota: 3.55 }),
      makeOutlandPk({ id: 'pk-2', nota: 3.60 }),
      makeOutlandPk({ id: 'pk-3', nota: 3.65 }),
      makeOutlandPk({ id: 'pk-shiny-out', shiny: true, nota: 9.0 }),
      makeOutlandPk({ id: 'pk-non-out', speciesId: 323, nota: 4.5 }),
    ],
  };

  const plan = autosell.planejarAcoesAutoVenda({
    accountId: 'c2',
    inventory: inv,
    myListings: [{ id: 'ad-gem', tipo: 'pokemon', moeda: 'gemas', preco: 50 }],
    tracker: { ads: {}, pks: {}, pending: [] },
    rule: {
      enabled: true,
      startPrice: 50_000_000,
      dropStep: 5_000_000,
      floorPrice: 5_000_000,
      listingDays: 10,
      maxSlots: 5,
    },
    nowMs: now,
    pokedexMap: pokedex,
  });

  assert.equal(plan.summary.usedSlots, 1);
  assert.equal(plan.summary.blockedReason, 'insufficient_gold');
  assert.equal(plan.actions.length, 2);
  assert.deepEqual(plan.actions[0], {
    kind: 'create',
    pokemonId: 'pk-1',
    nome: 'Enraged Typhlosion',
    sig: autosell.assinaturaPokemon(inv.pokemons[0]),
    price: 50_000_000,
    dias: 10,
    upfrontFee: 1_000_000,
  });
});

test('reduz 5M apos 24h via market.editar quando editavelEm liberado e trava no piso', () => {
  const t0 = 1_700_000_000_000;
  const rule = {
    enabled: true,
    startPrice: 50_000_000,
    dropStep: 5_000_000,
    floorPrice: 10_000_000,
    dropIntervalHours: 24,
    listingDays: 10,
    maxSlots: 5,
  };

  const pk = makeOutlandPk({ id: 'pk-typh', nota: 3.61 });
  const sig = autosell.assinaturaPokemon(pk);

  // Antes de 24h: nao reduz preco (anuncios Shiny ou nao-Outland sao sempre ignorados no rastreamento)
  const earlyPlan = autosell.planejarAcoesAutoVenda({
    accountId: 'c3',
    inventory: { gold: 10_000_000, pokemons: [] },
    myListings: [
      { id: 'ad-1', tipo: 'pokemon', moeda: 'gold', preco: 50_000_000, editavelEm: t0 + 1800_000, ficha: pk },
      { id: 'ad-shiny', tipo: 'pokemon', moeda: 'gold', preco: 50_000_000, editavelEm: t0 + 1800_000, ficha: { ...pk, shiny: true } },
    ],
    tracker: {
      ads: { 'ad-shiny': { adId: 'ad-shiny', pokemonId: 'x', createdAt: t0, lastAdjustedAt: t0, price: 50_000_000 } },
      pks: {},
      pending: [{ pokemonId: 'pk-typh', sig, nome: 'Enraged Typhlosion', price: 50_000_000, createdAt: t0 }],
    },
    rule,
    nowMs: t0 + 12 * HOUR_MS,
    serverNowMs: t0 + 12 * HOUR_MS,
    pokedexMap: pokedex,
  });
  assert.equal(earlyPlan.actions.length, 0);
  assert.equal(earlyPlan.reconciledTracker.ads['ad-1'].pokemonId, 'pk-typh');
  assert.equal(earlyPlan.reconciledTracker.ads['ad-shiny'], undefined);

  // Com 24h e editavelEm ainda travado pelo servidor: aguarda cooldown do servidor
  const lockedPlan = autosell.planejarAcoesAutoVenda({
    accountId: 'c3',
    inventory: { gold: 10_000_000, pokemons: [] },
    myListings: [{ id: 'ad-1', tipo: 'pokemon', moeda: 'gold', preco: 50_000_000, editavelEm: t0 + DAY_MS + 60_000, ficha: pk }],
    tracker: earlyPlan.reconciledTracker,
    rule,
    nowMs: t0 + DAY_MS,
    serverNowMs: t0 + DAY_MS,
    pokedexMap: pokedex,
  });
  assert.equal(lockedPlan.actions.length, 0);

  // Com 24h e editavelEm liberado: edita 50M -> 45M
  const dropPlan = autosell.planejarAcoesAutoVenda({
    accountId: 'c3',
    inventory: { gold: 10_000_000, pokemons: [] },
    myListings: [{ id: 'ad-1', tipo: 'pokemon', moeda: 'gold', preco: 50_000_000, editavelEm: t0 + 1800_000, ficha: pk }],
    tracker: earlyPlan.reconciledTracker,
    rule,
    nowMs: t0 + DAY_MS,
    serverNowMs: t0 + DAY_MS,
    pokedexMap: pokedex,
  });
  assert.deepEqual(dropPlan.actions, [
    {
      kind: 'edit',
      adId: 'ad-1',
      pokemonId: 'pk-typh',
      nome: 'Enraged Typhlosion',
      oldPrice: 50_000_000,
      newPrice: 45_000_000,
    },
  ]);

  // No piso (10M): nao baixa mais
  const floorPlan = autosell.planejarAcoesAutoVenda({
    accountId: 'c3',
    inventory: { gold: 10_000_000, pokemons: [] },
    myListings: [{ id: 'ad-1', tipo: 'pokemon', moeda: 'gold', preco: 10_000_000, editavelEm: t0 + 1800_000, ficha: pk }],
    tracker: dropPlan.reconciledTracker,
    rule,
    nowMs: t0 + 10 * DAY_MS,
    serverNowMs: t0 + 10 * DAY_MS,
    pokedexMap: pokedex,
  });
  assert.equal(floorPlan.actions.length, 0);
  assert.equal(floorPlan.trackedViews[0].atFloor, true);
});

test('quando anuncio de 1 dia expira e volta ao deposito, re-anuncia com queda -5M', () => {
  const t0 = 1_700_000_000_000;
  const pk = makeOutlandPk({ id: 'pk-exp' });
  const plan = autosell.planejarAcoesAutoVenda({
    accountId: 'c2',
    inventory: { gold: 10_000_000, mercado: { taxaDiaria: 100_000, maxAnunciosPokemon: 5 }, pokemons: [pk] },
    myListings: [],
    tracker: {
      ads: {},
      pending: [],
      pks: {
        'pk-exp': {
          pokemonId: 'pk-exp',
          nome: 'Enraged Typhlosion',
          lastPrice: 50_000_000,
          lastAdjustedAt: t0,
          lastActionAt: t0,
        },
      },
    },
    rule: {
      enabled: true,
      startPrice: 50_000_000,
      dropStep: 5_000_000,
      floorPrice: 5_000_000,
      dropIntervalHours: 24,
      listingDays: 1,
      maxSlots: 5,
    },
    nowMs: t0 + DAY_MS + 5_000,
    pokedexMap: pokedex,
  });

  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0].kind, 'create');
  assert.equal(plan.actions[0].price, 45_000_000);
});

test('parsearValorGold e formatarGoldCurto entendem 50M / 5m / 50000000', () => {
  assert.equal(autosell.parsearValorGold('50M'), 50_000_000);
  assert.equal(autosell.parsearValorGold('5.5m'), 5_500_000);
  assert.equal(autosell.parsearValorGold('50000000'), 50_000_000);
  assert.equal(autosell.formatarGoldCurto(50_000_000), '50M');
  assert.equal(autosell.formatarGoldCurto(5_000_000), '5M');
});

test('calcularNotaMercado reproduz nota do PokeIdle sem campo nota e evita armadilha null->0', () => {
  const typh = {
    id: 'pk-typh-calc',
    speciesId: 2022,
    level: 100,
    potencia: 2,
    quality: 1.8,
    shiny: false,
    ivSum: 111,
    nota: null,
  };
  const notaTyph = autosell.calcularNotaMercado(typh, pokedex);
  assert.ok(notaTyph != null && Math.abs(notaTyph - 3.611) < 0.05, `Esperado ~3.611, veio ${notaTyph}`);

  // Se nao houver nota nem IVs, nao deve rejeitar por Number(null) === 0
  const semDados = { id: 'pk-raw', speciesId: 2022, level: 100, potencia: 1, quality: 1.5, shiny: false, nota: null };
  assert.equal(autosell.avaliarElegibilidadeVenda(semDados, {}, {}, pokedex).eligible, true);
});
