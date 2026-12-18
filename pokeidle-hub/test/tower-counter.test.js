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

test('Fórmulas reais de cooldown, Speed discount e efetividade amplificada da Torre', () => {
  assert.strictEqual(tc.cooldownDoPoder(15), 10000);
  assert.strictEqual(tc.cooldownDoPoder(100), 30000);
  assert.strictEqual(tc.cooldownDoPoder(600), 60000);
  // Alakazam Mega (Speed 150, IV 26): potencial = 6 + 30/40 = 6.75; desconto = 6.75 * 26 / 32 = 5.484% -> ~56709ms
  const cdAlakazam = tc.cooldownGolpeComSpeed(60000, 150, 26);
  assert.ok(cdAlakazam >= 56650 && cdAlakazam <= 56750, `Esperado ~56709ms, obtido ${cdAlakazam}`);
  // Amplificação 1.5x
  assert.strictEqual(tc.amplificarEfetividadeTorre(2, 1.5), 2.5);
  assert.strictEqual(tc.amplificarEfetividadeTorre(4, 1.5), 5.5);
  assert.strictEqual(tc.amplificarEfetividadeTorre(0, 1.5), 0);
  assert.ok(Math.abs(tc.amplificarEfetividadeTorre(0.5, 1.5) - (1 / 3)) < 1e-6);
});

test('Rotaciona para banco com burst pronto quando golpes 600/fortes do ativo entram em cooldown e retorna quando recarregam', () => {
  const userTeam = [
    { id: 101, speciesId: 248, nome: 'Tyranitar', level: 3383, hp: 165000, maxHp: 165000, potencia: 1, quality: 1.091, shiny: true, slot: 0, ivs: { hp: 12, atk: 25, def: 19, spAtk: 30, spDef: 19, speed: 29 } },
    { id: 102, speciesId: 392, nome: 'Infernape', level: 3250, hp: 110000, maxHp: 110000, potencia: 1, quality: 1.152, shiny: true, slot: 1, ivs: { hp: 20, atk: 22, def: 18, spAtk: 22, spDef: 18, speed: 25 } },
    { id: 103, speciesId: 340, nome: 'Whiscash', level: 2826, hp: 148000, maxHp: 148000, potencia: 1, quality: 1.031, shiny: true, slot: 2, ivs: { hp: 22, atk: 22, def: 20, spAtk: 22, spDef: 20, speed: 20 } },
    { id: 104, speciesId: 36, nome: 'Clefable', level: 2432, hp: 120000, maxHp: 120000, potencia: 1, quality: 1.192, shiny: true, slot: 3 },
    { id: 105, speciesId: 462, nome: 'Magnezone', level: 2012, hp: 65000, maxHp: 65000, potencia: 1, quality: 1.068, shiny: true, slot: 4 },
  ];
  const bossDragonite = { slot: 1, nome: 'Dragonite', level: 2160, hp: 8000000, maxHp: 8000000, chefeTorre: true };

  // 1) Tyranitar (titular 2x Rock em Dragonite) gastou seus golpes 600 + médios (todos em cooldown de 20..56s); Clefable/Infernape no banco estão 100% prontos!
  const cdDryTtar = {
    101: { 'Crumbling Rain': 54000, 'Endless Hollow': 55000, 'ROCK Signature': 28000, 'DARK Strike': 27000, 'ROCK Slash': 24000, 'DARK Hit': 20000 },
    102: {},
    103: {},
    104: {},
    105: {},
  };
  const rotOut = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 101,
    pokemons: userTeam,
    enemy: bossDragonite,
    pokedexMap: pokedex,
    cooldownsByPokemon: cdDryTtar,
    cooldownsSyncedAt: 100000,
    config: { enabled: true, rotationEnabled: true, prioritizeDefense: true, minGainPct: 18 },
    nowMs: 100000,
    lastSwapAt: 0,
  });
  assert.strictEqual(rotOut.shouldSwap, true, 'Deve rotacionar quando Tyranitar está em seca de cooldown e banco tem burst 600 pronto');
  assert.notStrictEqual(rotOut.best.id, '101', 'Um colega do banco com 600 pronto deve assumir');
  assert.strictEqual(rotOut.reason, 'cooldown_rotation');

  // 2) Não interrompe Tyranitar enquanto ele ainda tem um golpe 600 pronto (evita ping-pong no meio do burst)
  const cdStillHas600 = {
    101: { 'Crumbling Rain': 56000 }, // Endless Hollow (600) ainda pronto!
    102: { 'Meteor Fists': 55000 }, // Infernape só com 1 golpe 600 (Fire) contra Snorlax
    103: {},
  };
  const keepBurst = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 101,
    pokemons: userTeam,
    enemy: { slot: 1, nome: 'Blissey', level: 1680, hp: 1000000, maxHp: 1000000, chefeTorre: false },
    pokedexMap: pokedex,
    cooldownsByPokemon: cdStillHas600,
    cooldownsSyncedAt: 100000,
    config: { enabled: true, rotationEnabled: true, prioritizeDefense: true, minGainPct: 18 },
    nowMs: 100000,
    lastSwapAt: 0,
  });
  assert.strictEqual(keepBurst.shouldSwap, false, 'Não deve interromper ativo no meio do burst quando ainda tem golpe 600 pronto e ganho não é massivo');

  // 3) Após 60s, os golpes 600 de Tyranitar recarregaram NO BANCO enquanto Infernape entrou em cooldown -> retorno automático!
  const cdReturnTtar = {
    101: { 'Crumbling Rain': 55000, 'Endless Hollow': 55000 }, // syncedAt=100000 -> em nowMs=160000 já estão em 0ms!
    102: { 'Meteor Fists': 90000, 'Ignition Point': 90000, 'FIRE Signature': 85000, 'FIGHTING Strike': 85000, 'FIRE Slash': 80000, 'FIGHTING Hit': 78000 },
    103: { 'Cyclonic Tide': 90000, 'Crossing Fissure': 90000, 'WATER Signature': 85000, 'GROUND Strike': 85000 },
    104: { 'Starlight Charm': 90000, 'Light of Ruin': 90000, 'FAIRY Signature': 85000, 'FAIRY Strike': 85000 },
    105: { 'Static Overload': 90000, 'Alloy Breaker': 90000, 'ELECTRIC Signature': 85000, 'STEEL Strike': 85000 },
  };
  const retBack = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 102,
    pokemons: userTeam,
    enemy: { slot: 1, nome: 'Electivire', level: 2160, hp: 5000000, maxHp: 5000000, chefeTorre: true },
    pokedexMap: pokedex,
    cooldownsByPokemon: cdReturnTtar,
    cooldownsSyncedAt: 100000,
    config: { enabled: true, rotationEnabled: true, prioritizeDefense: true, minGainPct: 18 },
    nowMs: 160000, // +60s depois -> Tyranitar recarregou no banco!
    lastSwapAt: 105000,
  });
  assert.strictEqual(retBack.shouldSwap, true);
  assert.strictEqual(retBack.best.id, '101', 'Deve retornar ao Tyranitar assim que os golpes 600 recarregam no banco');
  assert.strictEqual(retBack.reason, 'burst_return');
});

test('Recuo protetor por HP crítico (sem Auto-Revive na Torre) e guarda contra troca em mob comum quase morto', () => {
  const lowHpTeam = [
    { id: 101, speciesId: 248, nome: 'Tyranitar', level: 3383, hp: 24000, maxHp: 165000, potencia: 1, quality: 1.091, shiny: true, slot: 0 }, // 15% HP!
    { id: 102, speciesId: 392, nome: 'Infernape', level: 3250, hp: 105000, maxHp: 110000, potencia: 1, quality: 1.152, shiny: true, slot: 1 }, // 95% HP!
    { id: 103, speciesId: 340, nome: 'Whiscash', level: 2826, hp: 140000, maxHp: 148000, potencia: 1, quality: 1.031, shiny: true, slot: 2 },
  ];
  const retreat = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 101,
    pokemons: lowHpTeam,
    enemy: { slot: 1, nome: 'Dragonite', level: 1680, hp: 600000, maxHp: 600000 },
    pokedexMap: pokedex,
    config: { enabled: true, rotationEnabled: true, retreatHpPct: 22 },
    nowMs: 200000,
    lastSwapAt: 0,
  });
  assert.strictEqual(retreat.shouldSwap, true, 'Deve recuar Tyranitar em 15% HP para não desmaiar permanentemente na Torre');
  assert.strictEqual(retreat.reason, 'low_hp_retreat');
  assert.notStrictEqual(retreat.best.id, '101');

  // Guarda de finish-off: mob comum em 10% HP não deve disparar troca de cooldown
  const healthyTeam = lowHpTeam.map((p) => ({ ...p, hp: p.maxHp }));
  const finishGuard = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 101,
    pokemons: healthyTeam,
    enemy: { slot: 1, nome: 'Snorlax', level: 1680, hp: 30000, maxHp: 300000, chefeTorre: false }, // 10% HP!
    pokedexMap: pokedex,
    cooldownsByPokemon: {
      101: { 'Crumbling Rain': 55000, 'Endless Hollow': 55000, 'ROCK Signature': 28000, 'DARK Strike': 27000, 'ROCK Slash': 24000, 'DARK Hit': 20000 },
      102: {},
    },
    cooldownsSyncedAt: 200000,
    config: { enabled: true, rotationEnabled: true, retreatHpPct: 22 },
    nowMs: 200000,
    lastSwapAt: 0,
  });
  assert.strictEqual(finishGuard.shouldSwap, false, 'Não deve desperdiçar troca de 3.5s em mob comum com 10% HP');
  assert.strictEqual(finishGuard.reason, 'finish_off_target');
});

console.log(`PASS (${passed} testes do Auto-Counter da Torre - Somente Equipe)`);
