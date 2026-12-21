'use strict';

const assert = require('assert');
const hs = require('../shared/house-seller');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('Testando shared/house-seller.js...');

test('Curva de XP exata do PokeIdle e cálculo de ETA para Treecko Nv 339 na Casa Comum #001703', () => {
  assert.strictEqual(hs.xpTotalParaNivel(1), 0);
  assert.strictEqual(hs.xpTotalParaNivel(339), Math.round((50 / 3) * (339 ** 3 - 6 * 339 ** 2 + 17 * 339 - 12)));
  assert.strictEqual(hs.xpTotalParaNivel(1000), Math.round((50 / 3) * (1000 ** 3 - 6 * 1000 ** 2 + 17 * 1000 - 12)));

  const calc = hs.calcularTempoParaNivel({
    currentLevel: 339,
    targetLevel: 1000,
    huntXpPerHour: 1_686_689_080,
    houseRarity: 'comum',
    startPrice: 300_000_000,
    nowMs: 1_700_000_000_000,
  });

  assert.strictEqual(calc.houseXpSharePct, 25);
  assert.strictEqual(calc.houseXpPerHour, 421_672_270);
  assert.ok(calc.hoursRemaining > 37.5 && calc.hoursRemaining < 38.0, `Esperado ~37.78h, veio ${calc.hoursRemaining}`);
  assert.strictEqual(calc.netGold, 255_000_000);
  assert.ok(calc.goldPerHourEquivalent > 6_000_000);
});

test('Filtro inviolável bloqueia Shiny, Equipe (slot != null), Ativo, PvP, Inicial e Equipados', () => {
  const houses = [{ id: 1703, rar: 'comum', emUso: true, postos: ['pk-shiny'] }];
  const shinyPk = { id: 'pk-shiny', speciesId: 252, nome: 'Treecko', level: 1000, shiny: true, slot: null };
  const teamPk = { id: 'pk-team', speciesId: 252, nome: 'Treecko', level: 1000, shiny: false, slot: 2 };
  const activePk = { id: 'pk-act', speciesId: 252, nome: 'Treecko', level: 1000, shiny: false, slot: null };
  const pvpPk = { id: 'pk-pvp', speciesId: 252, nome: 'Treecko', level: 1000, shiny: false, slot: null };
  const starterPk = { id: 'pk-st', speciesId: 252, nome: 'Treecko', level: 1000, shiny: false, starter: true, slot: null };
  const heldPk = { id: 'pk-held', speciesId: 252, nome: 'Treecko', level: 1000, shiny: false, heldItemId: 70050, slot: null };

  assert.strictEqual(hs.checarProtecaoPokemonCasa(shinyPk).ok, false);
  assert.strictEqual(hs.checarProtecaoPokemonCasa(teamPk).ok, false);
  assert.strictEqual(hs.checarProtecaoPokemonCasa(activePk, { activeId: 'pk-act' }).ok, false);
  assert.strictEqual(hs.checarProtecaoPokemonCasa(pvpPk, { pvpIds: ['pk-pvp'] }).ok, false);
  assert.strictEqual(hs.checarProtecaoPokemonCasa(starterPk).ok, false);
  assert.strictEqual(hs.checarProtecaoPokemonCasa(heldPk).ok, false);

  const planShiny = hs.planejarCasaAutoVenda({
    config: { enabled: true, houseId: 1703, targetLevel: 1000, startPrice: 300_000_000 },
    state: hs.createEmptyHouseSellerState(),
    houses,
    pokemons: [shinyPk],
    myListings: [],
    myListingsSynced: true,
    gold: 10_000_000,
    postoIds: ['pk-shiny'],
    serverNow: 1_700_000_000_000,
  });
  assert.strictEqual(planShiny.action, null, 'Nunca deve retirar nem vender Shiny na Casa');
  assert.ok(planShiny.actionBlockedReason && planShiny.actionBlockedReason.includes('Shiny'));
});

test('Fluxo completo: retira da Casa #001703 no Nv 1000 -> anuncia por 300M -> reduz a cada 12h até o piso', () => {
  const cfg = hs.normalizarConfigCasaVenda({
    enabled: true,
    accountId: 'c1',
    houseId: 1703,
    targetLevel: 1000,
    startPrice: 300_000_000,
    dropStep: 20_000_000,
    floorPrice: 100_000_000,
    dropIntervalHours: 12,
    listingDays: 10,
  });
  const t0 = 1_700_000_000_000;
  const treecko = { id: 'pk-treecko', speciesId: 252, nome: 'Treecko', level: 1000, shiny: false, slot: null, quality: 1.05, potencia: 1 };
  const otherHousePk = { id: 'pk-outro', speciesId: 1, nome: 'Bulbasaur', level: 1200, shiny: false, slot: null };

  // 1) Atingiu Nv 1000 na Casa #001703 (e ignora outra casa #4834)
  const step1 = hs.planejarCasaAutoVenda({
    config: cfg,
    state: hs.createEmptyHouseSellerState(),
    houses: [
      { id: 4834, rar: 'comum', emUso: true, postos: ['pk-outro'] },
      { id: 1703, rar: 'comum', emUso: true, postos: ['pk-treecko'] },
    ],
    pokemons: [treecko, otherHousePk],
    myListings: [],
    myListingsSynced: true,
    gold: 50_000_000,
    postoIds: ['pk-treecko', 'pk-outro'],
    serverNow: t0,
  });
  assert.ok(step1.action);
  assert.strictEqual(step1.action.kind, 'unassign');
  assert.strictEqual(step1.action.casaId, 1703);
  assert.strictEqual(step1.action.pokemonId, 'pk-treecko');

  // 2) Saiu da Casa -> está na readyQueue -> anuncia por 300M Gold
  const stateAfterUnassign = hs.createEmptyHouseSellerState();
  stateAfterUnassign.readyQueue['pk-treecko'] = {
    pokemonId: 'pk-treecko',
    nome: 'Treecko',
    speciesId: 252,
    level: 1000,
    houseId: 1703,
    signature: step1.action.signature,
    queuedAt: t0,
    nextPrice: 300_000_000,
    lastDropAt: t0,
    cyclesDone: 0,
  };
  const step2 = hs.planejarCasaAutoVenda({
    config: cfg,
    state: stateAfterUnassign,
    houses: [{ id: 1703, rar: 'comum', emUso: true, postos: [null] }],
    pokemons: [treecko],
    myListings: [],
    myListingsSynced: true,
    gold: 50_000_000,
    postoIds: [],
    serverNow: t0 + 5_000,
  });
  assert.ok(step2.action);
  assert.strictEqual(step2.action.kind, 'create');
  assert.strictEqual(step2.action.preco, 300_000_000);
  assert.strictEqual(step2.action.moeda, 'gold');

  // 3) Anúncio publicado -> adotado em trackedListings; com 6h não reduz ainda
  const listing = {
    id: 9001,
    tipo: 'pokemon',
    moeda: 'gold',
    preco: 300_000_000,
    criadoEm: t0 + 10_000,
    editavelEm: t0 + 10_000 + 30 * 60_000,
    ficha: { id: 'pk-treecko', speciesId: 252, level: 1000, quality: 1.05, potencia: 1, shiny: false },
  };
  const step3a = hs.planejarCasaAutoVenda({
    config: cfg,
    state: stateAfterUnassign,
    houses: [{ id: 1703, rar: 'comum', emUso: true, postos: [null] }],
    pokemons: [],
    myListings: [listing],
    myListingsSynced: true,
    gold: 49_000_000,
    serverNow: t0 + 6 * 3_600_000,
  });
  assert.strictEqual(step3a.action, null, 'Não deve reduzir antes de 12h');
  assert.ok(step3a.trackedListings['9001'], 'Deve adotar anúncio recém-criado');

  // 4) Após 12h -> reduz 300M -> 280M
  const step3b = hs.planejarCasaAutoVenda({
    config: cfg,
    state: { ...hs.createEmptyHouseSellerState(), trackedListings: step3a.trackedListings },
    houses: [{ id: 1703, rar: 'comum', emUso: true, postos: [null] }],
    pokemons: [],
    myListings: [listing],
    myListingsSynced: true,
    gold: 49_000_000,
    serverNow: t0 + 12 * 3_600_000 + 30_000,
  });
  assert.ok(step3b.action);
  assert.strictEqual(step3b.action.kind, 'edit');
  assert.strictEqual(step3b.action.adId, 9001);
  assert.strictEqual(step3b.action.preco, 280_000_000);

  // 5) Recuperação offline: 36h depois (3 ciclos de 12h) reduz 3 degraus e respeita o piso de 100M
  const trackedAt280 = {
    '9001': { ...step3a.trackedListings['9001'], price: 280_000_000, lastDropAt: step3b.action.newAnchorAt },
  };
  const step4 = hs.planejarCasaAutoVenda({
    config: cfg,
    state: { ...hs.createEmptyHouseSellerState(), trackedListings: trackedAt280 },
    houses: [{ id: 1703, rar: 'comum', emUso: true, postos: [null] }],
    pokemons: [],
    myListings: [{ ...listing, preco: 280_000_000 }],
    myListingsSynced: true,
    gold: 49_000_000,
    serverNow: step3b.action.newAnchorAt + 36 * 3_600_000 + 1000,
  });
  assert.ok(step4.action);
  assert.strictEqual(step4.action.kind, 'edit');
  assert.strictEqual(step4.action.preco, 220_000_000);
});

test('Nunca edita anúncio Shiny mesmo se aparecer no mercado', () => {
  const t0 = 1_700_000_000_000;
  const st = hs.createEmptyHouseSellerState();
  st.trackedListings['777'] = {
    adId: 777,
    pokemonId: 'pk-s',
    nome: 'Treecko',
    level: 1000,
    price: 300_000_000,
    lastDropAt: t0 - 24 * 3_600_000,
  };
  const plan = hs.planejarCasaAutoVenda({
    config: { enabled: true, houseId: 1703, targetLevel: 1000, startPrice: 300_000_000, dropStep: 20_000_000, floorPrice: 100_000_000, dropIntervalHours: 12 },
    state: st,
    houses: [],
    pokemons: [],
    myListings: [{ id: 777, tipo: 'pokemon', moeda: 'gold', preco: 300_000_000, ficha: { shiny: true, level: 1000 } }],
    myListingsSynced: true,
    serverNow: t0,
  });
  assert.strictEqual(plan.action, null);
});

test('Backoff exponencial impede loop infinito a cada 45s quando o servidor recusa anúncio', () => {
  const t0 = 1_700_000_000_000;
  const snover = { id: 'pk-snover', speciesId: 459, nome: 'Snover', level: 1000, shiny: false, slot: null, quality: 1.0, potencia: 1 };
  const st = hs.createEmptyHouseSellerState();
  st.readyQueue['pk-snover'] = {
    pokemonId: 'pk-snover',
    nome: 'Snover',
    speciesId: 459,
    level: 1000,
    houseId: 1703,
    signature: hs.assinaturaPokemonCasa(snover),
    queuedAt: t0,
    nextPrice: 300_000_000,
    lastDropAt: t0,
    cyclesDone: 0,
  };
  const cfg = hs.normalizarConfigCasaVenda({ enabled: true, houseId: 1703, targetLevel: 1000, startPrice: 300_000_000 });

  // 1º erro -> pausa por 2 min (não tenta 45s depois!)
  hs.registrarErroAcaoCasa(st, { kind: 'create', pokemonId: 'pk-snover', error: 'Ação exige verificação 2FA', serverNow: t0 });
  const after45s = hs.planejarCasaAutoVenda({
    config: cfg,
    state: st,
    houses: [{ id: 1703, rar: 'comum', emUso: true, postos: [null] }],
    pokemons: [snover],
    myListings: [],
    myListingsSynced: true,
    gold: 50_000_000,
    serverNow: t0 + 45_000,
  });
  assert.strictEqual(after45s.action, null, 'Não deve re-tentar após 45s');
  assert.ok(after45s.actionBlockedReason && after45s.actionBlockedReason.includes('2FA'));

  // 2º e 3º erro -> pausa definitivamente até ação manual (limparBackoffCasa)
  hs.registrarErroAcaoCasa(st, { kind: 'create', pokemonId: 'pk-snover', error: '2FA', serverNow: t0 + 130_000 });
  hs.registrarErroAcaoCasa(st, { kind: 'create', pokemonId: 'pk-snover', error: '2FA', serverNow: t0 + 500_000 });
  assert.strictEqual(st.readyQueue['pk-snover'].pausedAfterErrors, true);
  const after1h = hs.planejarCasaAutoVenda({
    config: cfg,
    state: st,
    houses: [{ id: 1703, rar: 'comum', emUso: true, postos: [null] }],
    pokemons: [snover],
    myListings: [],
    myListingsSynced: true,
    gold: 50_000_000,
    serverNow: t0 + 3_600_000,
  });
  assert.strictEqual(after1h.action, null, 'Deve permanecer pausado após 3 erros');

  // Após ação manual (Sincronizar / 1x Agora) limpa backoff e libera novamente
  hs.limparBackoffCasa(st);
  const afterReset = hs.planejarCasaAutoVenda({
    config: cfg,
    state: st,
    houses: [{ id: 1703, rar: 'comum', emUso: true, postos: [null] }],
    pokemons: [snover],
    myListings: [],
    myListingsSynced: true,
    gold: 50_000_000,
    serverNow: t0 + 3_600_000,
  });
  assert.ok(afterReset.action && afterReset.action.kind === 'create');
});

console.log(`PASS (${passed} testes de Casa XP → Auto-Venda Lv 1000)`);
