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

console.log('Testando shared/tower-counter.js...');

const sampleTeamAndDepot = [
  // Equipe cheia (slots 0..4)
  { id: 'pk-inf', speciesId: 392, nome: 'Infernape', level: 3200, hp: 50000, potencia: 1, quality: 1.15, shiny: true, slot: 0 },
  { id: 'pk-whi', speciesId: 340, nome: 'Whiscash', level: 2700, hp: 50000, potencia: 1, quality: 1.03, shiny: true, slot: 1 },
  { id: 'pk-cle', speciesId: 36, nome: 'Clefable', level: 2250, hp: 50000, potencia: 1, quality: 1.19, shiny: true, slot: 2 },
  { id: 'pk-mag', speciesId: 462, nome: 'Magnezone', level: 1800, hp: 30000, potencia: 1, quality: 1.07, shiny: true, slot: 3 },
  { id: 'pk-bla', speciesId: 9, nome: 'Blastoise', level: 2100, hp: 40000, potencia: 1, quality: 1.10, shiny: true, slot: 4 },
  // Depot (slot: null)
  { id: 'pk-ttar', speciesId: 248, nome: 'Tyranitar', level: 3010, hp: 50000, potencia: 1, quality: 1.09, shiny: true, slot: null },
  { id: 'pk-abo', speciesId: 460, nome: 'Abomasnow', level: 2400, hp: 40000, potencia: 1, quality: 1.30, shiny: true, slot: null },
  { id: 'pk-low', speciesId: 248, nome: 'Tyranitar Fraco', level: 80, hp: 1000, potencia: 1, quality: 1.0, shiny: false, slot: null },
  { id: 'pk-overlv', speciesId: 3248, nome: 'Mega Tyranitar OverLv', level: 4500, hp: 90000, potencia: 1, quality: 1.2, shiny: true, slot: null },
];

test('Contra Articuno (ICE/FLYING) na Torre, puxa Tyranitar (4x Rock) do Depot trocando o pior não-ativo da equipe', () => {
  const plan = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3300,
    activeId: 'pk-whi', // Whiscash ativo
    pokemons: sampleTeamAndDepot,
    enemy: { slot: 1, nome: 'Articuno', level: 1200, hp: 100000, maxHp: 100000, chefeTorre: true },
    pokedexMap: pokedex,
    config: { enabled: true, allowDepot: true, prioritizeDefense: true },
    nowMs: 100000,
    lastSwapAt: 0,
  });

  assert.strictEqual(plan.shouldSwap, true);
  assert.strictEqual(plan.best.id, 'pk-ttar', 'Deve escolher Tyranitar Nv3010 (não o OverLv 4500 nem o Nv80)');
  assert.strictEqual(plan.best.atkMult, 4);
  assert.strictEqual(plan.action.kind, 'depot-swap-slot');
  assert.notStrictEqual(String(plan.action.removeId), 'pk-whi', 'Nunca deve remover o Pokémon ativo atual');
});

test('Contra Swampert (WATER/GROUND), foge de Infernape (toma 2x) e puxa Abomasnow (4x Grass) do Depot', () => {
  const plan = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3300,
    activeId: 'pk-inf',
    pokemons: sampleTeamAndDepot,
    enemy: { slot: 2, nome: 'Swampert', level: 1500, hp: 90000, maxHp: 90000 },
    pokedexMap: pokedex,
    config: { enabled: true, allowDepot: true, prioritizeDefense: true },
    nowMs: 100000,
    lastSwapAt: 0,
  });

  assert.strictEqual(plan.shouldSwap, true);
  assert.strictEqual(plan.best.id, 'pk-abo');
  assert.strictEqual(plan.best.atkMult, 4);
  assert.strictEqual(plan.reason, 'escape_weakness');
});

test('Nunca escolhe counter nível baixo (Nv 80) quando um Pokémon alto (Nv 3010) tem muito mais poder real', () => {
  const onlyLowAndHigh = [
    { id: 'pk-whi', speciesId: 340, nome: 'Whiscash', level: 2700, hp: 50000, potencia: 1, quality: 1.03, shiny: true, slot: 0 },
    { id: 'pk-low', speciesId: 248, nome: 'Tyranitar Nv80', level: 80, hp: 1000, potencia: 1, quality: 1.0, shiny: false, slot: null },
  ];
  const plan = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3300,
    activeId: 'pk-whi',
    pokemons: onlyLowAndHigh,
    enemy: { slot: 1, nome: 'Articuno', level: 1200, hp: 100000, maxHp: 100000 },
    pokedexMap: pokedex,
    config: { enabled: true, allowDepot: true, prioritizeDefense: true },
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
    config: { enabled: true, allowDepot: true },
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
    config: { enabled: true, allowDepot: true },
    nowMs: 100000,
    lastSwapAt: 99500,
  });
  assert.strictEqual(immediate.shouldSwap, true);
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

test('Não troca fora da Torre ou com allowDepot=false quando melhor counter está no Depot', () => {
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

  const noDepot = tc.planejarTrocaTorre({
    inTower: true,
    trainerLevel: 3300,
    activeId: 'pk-inf',
    pokemons: sampleTeamAndDepot,
    enemy: { slot: 2, nome: 'Swampert', level: 1500, hp: 90000, maxHp: 90000 },
    pokedexMap: pokedex,
    config: { enabled: true, allowDepot: false },
  });
  assert.ok(noDepot.best.inTeam, 'Com allowDepot=false só pode escolher membros já na equipe');
});

console.log(`PASS (${passed} testes do Auto-Counter da Torre)`);
