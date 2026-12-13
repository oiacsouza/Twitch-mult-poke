'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const tc = require('../shared/tower-counter');

const pokedex = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'pokedex.json'), 'utf8'));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('Testando shared/tower-counter.js (Somente Equipe)...');

const sampleTeamAndDepot = [
  // Equipe (slots 0..4)
  { id: 'pk-inf', speciesId: 392, nome: 'Infernape', level: 3200, hp: 50000, potencia: 1, quality: 1.15, shiny: true, slot: 0 },
  { id: 'pk-whi', speciesId: 340, nome: 'Whiscash', level: 2700, hp: 50000, potencia: 1, quality: 1.03, shiny: true, slot: 1 },
  { id: 'pk-ttar', speciesId: 248, nome: 'Tyranitar', level: 3010, hp: 50000, potencia: 1, quality: 1.09, shiny: true, slot: 2 },
  { id: 'pk-cle', speciesId: 36, nome: 'Clefable', level: 2250, hp: 50000, potencia: 1, quality: 1.19, shiny: true, slot: 3 },
  { id: 'pk-abo', speciesId: 460, nome: 'Abomasnow', level: 2400, hp: 40000, potencia: 1, quality: 1.30, shiny: true, slot: 4 },
  // Depot (slot: null) — DEVEM SER ESTRITAMENTE IGNORADOS mesmo com 4x vantagem ou nível maior
  { id: 'pk-depot-mega', speciesId: 3248, nome: 'Mega Tyranitar Depot', level: 3290, hp: 90000, potencia: 5, quality: 1.75, shiny: true, slot: null },
  { id: 'pk-depot-grass', speciesId: 3, nome: 'Venusaur Depot', level: 3290, hp: 90000, potencia: 5, quality: 1.75, shiny: true, slot: null },
];

test('Ignora estritamente Pokémon do Depot (slot: null) e troca apenas entre os 5 da Equipe (kind=activate)', () => {
  const plan = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3300,
    activeId: 'pk-whi',
    pokemons: sampleTeamAndDepot,
    enemy: { slot: 1, nome: 'Articuno', level: 1200, hp: 100000, maxHp: 100000, chefeTorre: true },
    pokedexMap: pokedex,
    config: { enabled: true, allowDepot: true, prioritizeDefense: true }, // mesmo se vier config legada
    nowMs: 100000,
    lastSwapAt: 0,
  });

  assert.strictEqual(plan.shouldSwap, true);
  assert.strictEqual(plan.best.id, 'pk-ttar', 'Deve escolher Tyranitar da Equipe, nunca o Mega Tyranitar P5 do Depot');
  assert.strictEqual(plan.best.inTeam, true);
  assert.strictEqual(plan.best.atkMult, 4);
  assert.strictEqual(plan.action.kind, 'activate');
  assert.strictEqual(plan.action.targetId, 'pk-ttar');
  assert.strictEqual(plan.action.targetSlot, 2);
  assert.ok(plan.topCandidates.every((c) => c.inTeam && c.slot != null), 'Nenhum candidato pode ser do Depot');
});

test('Contra Swampert (WATER/GROUND), foge de Infernape e ativa Abomasnow (4x Grass) da Equipe', () => {
  const plan = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3300,
    activeId: 'pk-inf',
    pokemons: sampleTeamAndDepot,
    enemy: { slot: 2, nome: 'Swampert', level: 1500, hp: 90000, maxHp: 90000 },
    pokedexMap: pokedex,
    config: { enabled: true, prioritizeDefense: true },
    nowMs: 100000,
    lastSwapAt: 0,
  });

  assert.strictEqual(plan.shouldSwap, true);
  assert.strictEqual(plan.best.id, 'pk-abo');
  assert.strictEqual(plan.best.atkMult, 4);
  assert.strictEqual(plan.action.kind, 'activate');
  assert.strictEqual(plan.reason, 'escape_weakness');
});

test('Nunca escolhe counter nível baixo na Equipe (Nv 80) quando titular alto (Nv 2700) tem muito mais poder real', () => {
  const teamLowAndHigh = [
    { id: 'pk-whi', speciesId: 340, nome: 'Whiscash', level: 2700, hp: 50000, potencia: 1, quality: 1.03, shiny: true, slot: 0 },
    { id: 'pk-low', speciesId: 248, nome: 'Tyranitar Nv80', level: 80, hp: 1000, potencia: 1, quality: 1.0, shiny: false, slot: 1 },
  ];
  const plan = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3300,
    activeId: 'pk-whi',
    pokemons: teamLowAndHigh,
    enemy: { slot: 1, nome: 'Articuno', level: 1200, hp: 100000, maxHp: 100000 },
    pokedexMap: pokedex,
    config: { enabled: true, prioritizeDefense: true },
  });
  assert.strictEqual(plan.best.id, 'pk-whi');
  assert.strictEqual(plan.shouldSwap, false);
});

test('Respeita cooldown de troca enquanto ativo está vivo, mas troca imediatamente se ativo desmaiou', () => {
  const pausedByCd = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3300,
    activeId: 'pk-inf',
    pokemons: sampleTeamAndDepot,
    enemy: { slot: 2, nome: 'Swampert', level: 1500, hp: 90000, maxHp: 90000 },
    pokedexMap: pokedex,
    config: { enabled: true },
    nowMs: 100000,
    lastSwapAt: 98500, // 1.5s atrás (< 3.8s)
  });
  assert.strictEqual(pausedByCd.shouldSwap, false);
  assert.strictEqual(pausedByCd.reason, 'cooldown');

  const faintedList = sampleTeamAndDepot.map((p) => p.id === 'pk-inf' ? { ...p, hp: 0 } : p);
  const immediate = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3300,
    activeId: 'pk-inf',
    pokemons: faintedList,
    enemy: { slot: 2, nome: 'Swampert', level: 1500, hp: 90000, maxHp: 90000 },
    pokedexMap: pokedex,
    config: { enabled: true },
    nowMs: 100000,
    lastSwapAt: 99500,
  });
  assert.strictEqual(immediate.shouldSwap, true);
  assert.strictEqual(immediate.action.kind, 'activate');
  assert.strictEqual(immediate.reason, 'active_fainted');
});

test('Prioriza Guardião/Chefe vivo da Torre e reconhece Andar 100 (Eternatus Eternamax)', () => {
  const alvo = tc.selecionarInimigoPrioritario([
    { slot: 1, nome: 'Swinub', level: 400, hp: 5000, maxHp: 5000, chefeTorre: false },
    { slot: 2, nome: 'Eternatus Eternamax', level: 20000, hp: 999999, maxHp: 999999, chefeTorre: true },
  ], 1);
  assert.strictEqual(alvo.nome, 'Eternatus Eternamax');
  const esp = tc.resolverEspeciePorNome('Eternatus Eternamax', pokedex);
  assert.ok(esp && esp.t1 === 'POISON' && esp.t2 === 'DRAGON');
});

test('Não troca fora da Torre nem quando há apenas Pokémon no Depot', () => {
  const fora = tc.planejarTrocaTorre({
    inTower: false,
    trainerLevel: 3300,
    activeId: 'pk-inf',
    pokemons: sampleTeamAndDepot,
    enemy: { slot: 2, nome: 'Swampert', level: 1500, hp: 90000, maxHp: 90000 },
    pokedexMap: pokedex,
  });
  assert.strictEqual(fora.shouldSwap, false);
  assert.strictEqual(fora.reason, 'not_in_tower');

  const onlyDepot = sampleTeamAndDepot.filter((p) => p.slot == null);
  const semEquipe = tc.planejarTrocaTorre({
    inTower: true,
    trainerLevel: 3300,
    activeId: null,
    pokemons: onlyDepot,
    enemy: { slot: 2, nome: 'Swampert', level: 1500, hp: 90000, maxHp: 90000 },
    pokedexMap: pokedex,
  });
  assert.strictEqual(semEquipe.shouldSwap, false);
  assert.strictEqual(semEquipe.reason, 'no_eligible_pokemon');
});

test('Fallback DOM (speciesId=0) resolve os 5 Pokémon da equipe pelo nome e escolhe Infernape contra Spinarak', () => {
  const domTeam = [
    { id: 101, speciesId: 248, nome: 'Tyranitar', level: 3298, hp: 154996, maxHp: 154996, shiny: true, slot: 0 },
    { id: 102, speciesId: 0, nome: 'Infernape', level: 3393, hp: 107616, maxHp: 107616, shiny: true, slot: 1 },
    { id: 103, speciesId: 0, nome: 'Whiscash', level: 2698, hp: 143964, maxHp: 143964, shiny: true, slot: 2 },
    { id: 104, speciesId: 0, nome: 'Magnezone', level: 1736, hp: 57240, maxHp: 57240, shiny: true, slot: 3 },
    { id: 105, speciesId: 0, nome: 'Clefable', level: 2289, hp: 117168, maxHp: 117168, shiny: true, slot: 4 },
  ];
  const plan = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 101,
    pokemons: domTeam,
    enemy: { slot: 1, nome: 'Spinarak', level: 20, hp: 100, maxHp: 100 },
    pokedexMap: pokedex,
    config: { enabled: true, prioritizeDefense: true, minLevel: 0 },
    nowMs: 100000,
    lastSwapAt: 0,
  });
  assert.strictEqual(plan.topCandidates.length, 5, 'Todos os 5 Pokémon da equipe devem aparecer');
  assert.strictEqual(plan.shouldSwap, true);
  assert.strictEqual(plan.best.nome, 'Infernape');
  assert.strictEqual(plan.action.kind, 'activate');
  assert.strictEqual(plan.action.targetId, 102);
});

test('Pokémon da Equipe que também estão em Casas XP Share (postoIds) aparecem normalmente e trocam contra Lumineon', () => {
  const teamInHouses = [
    { id: 101, speciesId: 248, nome: 'Tyranitar', level: 3299, hp: 154996, maxHp: 154996, shiny: true, slot: 0 },
    { id: 102, speciesId: 392, nome: 'Infernape', level: 3394, hp: 107616, maxHp: 107616, shiny: true, slot: 1 },
    { id: 103, speciesId: 340, nome: 'Whiscash', level: 2698, hp: 143964, maxHp: 143964, shiny: true, slot: 2 },
    { id: 104, speciesId: 36, nome: 'Clefable', level: 2289, hp: 117168, maxHp: 117168, shiny: true, slot: 3 },
    { id: 105, speciesId: 462, nome: 'Magnezone', level: 1736, hp: 57240, maxHp: 57240, shiny: true, slot: 4 },
  ];
  const plan = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 101,
    pokemons: teamInHouses,
    postoIds: [102, 103, 104, 105], // os 4 outros da Equipe estão em Casas XP Share!
    enemy: { slot: 1, nome: 'Lumineon', level: 800, hp: 50000, maxHp: 50000 },
    pokedexMap: pokedex,
    config: { enabled: true, prioritizeDefense: true, minLevel: 0 },
    nowMs: 100000,
    lastSwapAt: 0,
  });
  assert.strictEqual(plan.topCandidates.length, 5, 'Todos os 5 membros da equipe devem aparecer mesmo estando em Casas XP Share');
  assert.strictEqual(plan.shouldSwap, true);
  assert.strictEqual(plan.best.nome, 'Magnezone', 'Contra Lumineon (WATER), deve escolher Magnezone (2x Electric)');
  assert.strictEqual(plan.action.kind, 'activate');
  assert.strictEqual(plan.action.targetId, 105);
});

console.log(`PASS (${passed} testes do Auto-Counter da Torre - Somente Equipe)`);
