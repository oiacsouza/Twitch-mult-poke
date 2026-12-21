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
  { id: 'pk-inf', speciesId: 392, nome: 'Infernape', level: 3200, hp: 50000, maxHp: 50000, potencia: 1, quality: 1.15, shiny: true, slot: 0 },
  { id: 'pk-whi', speciesId: 340, nome: 'Whiscash', level: 2700, hp: 50000, maxHp: 50000, potencia: 1, quality: 1.03, shiny: true, slot: 1 },
  { id: 'pk-ttar', speciesId: 248, nome: 'Tyranitar', level: 3010, hp: 50000, maxHp: 50000, potencia: 1, quality: 1.09, shiny: true, slot: 2 },
  { id: 'pk-cle', speciesId: 36, nome: 'Clefable', level: 2250, hp: 50000, maxHp: 50000, potencia: 1, quality: 1.19, shiny: true, slot: 3 },
  { id: 'pk-abo', speciesId: 460, nome: 'Abomasnow', level: 2400, hp: 40000, maxHp: 40000, potencia: 1, quality: 1.30, shiny: true, slot: 4 },
  // Depot (slot: null) — DEVEM SER ESTRITAMENTE IGNORADOS mesmo com 4x vantagem ou nível maior
  { id: 'pk-depot-mega', speciesId: 3248, nome: 'Mega Tyranitar Depot', level: 3290, hp: 90000, maxHp: 90000, potencia: 5, quality: 1.75, shiny: true, slot: null },
  { id: 'pk-depot-grass', speciesId: 3, nome: 'Venusaur Depot', level: 3290, hp: 90000, maxHp: 90000, potencia: 5, quality: 1.75, shiny: true, slot: null },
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

test('Pokémon da Equipe que também estão em Casas XP Share (postoIds) aparecem normalmente e trocam contra Gyarados (4x Electric)', () => {
  const teamInHouses = [
    { id: 101, speciesId: 248, nome: 'Tyranitar', level: 3299, hp: 154996, maxHp: 154996, shiny: true, slot: 0 },
    { id: 102, speciesId: 392, nome: 'Infernape', level: 3394, hp: 107616, maxHp: 107616, shiny: true, slot: 1 },
    { id: 103, speciesId: 340, nome: 'Whiscash', level: 2698, hp: 143964, maxHp: 143964, shiny: true, slot: 2 },
    { id: 104, speciesId: 36, nome: 'Clefable', level: 2289, hp: 117168, maxHp: 117168, shiny: true, slot: 3 },
    { id: 105, speciesId: 462, nome: 'Magnezone', level: 2400, hp: 85000, maxHp: 85000, shiny: true, slot: 4 },
  ];
  const plan = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 101,
    pokemons: teamInHouses,
    postoIds: [102, 103, 104, 105], // os 4 outros da Equipe estão em Casas XP Share!
    enemy: { slot: 1, nome: 'Gyarados', level: 1600, hp: 90000, maxHp: 90000 },
    pokedexMap: pokedex,
    config: { enabled: true, prioritizeDefense: true, minLevel: 0 },
    nowMs: 100000,
    lastSwapAt: 0,
  });
  assert.strictEqual(plan.topCandidates.length, 5, 'Todos os 5 membros da equipe devem aparecer mesmo estando em Casas XP Share');
  assert.strictEqual(plan.shouldSwap, true);
  assert.strictEqual(plan.best.nome, 'Magnezone', 'Contra Gyarados (WATER/FLYING), deve escolher Magnezone (4x Electric, 0.5x Flying)');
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

test('Rotaciona burst 600 em Chefe quando ativo seca os golpes 600 e retorna quando recarregam no banco', () => {
  const userTeam = [
    { id: 101, speciesId: 248, nome: 'Tyranitar', level: 3383, hp: 165000, maxHp: 165000, potencia: 1, quality: 1.091, shiny: true, slot: 0, ivs: { hp: 12, atk: 25, def: 19, spAtk: 30, spDef: 19, speed: 29 } },
    { id: 102, speciesId: 392, nome: 'Infernape', level: 3250, hp: 110000, maxHp: 110000, potencia: 1, quality: 1.152, shiny: true, slot: 1, ivs: { hp: 20, atk: 22, def: 18, spAtk: 22, spDef: 18, speed: 25 } },
    { id: 103, speciesId: 340, nome: 'Whiscash', level: 2826, hp: 148000, maxHp: 148000, potencia: 1, quality: 1.031, shiny: true, slot: 2, ivs: { hp: 22, atk: 22, def: 20, spAtk: 22, spDef: 20, speed: 20 } },
    { id: 104, speciesId: 36, nome: 'Clefable', level: 2432, hp: 120000, maxHp: 120000, potencia: 1, quality: 1.192, shiny: true, slot: 3 },
    { id: 105, speciesId: 462, nome: 'Magnezone', level: 2012, hp: 65000, maxHp: 65000, potencia: 1, quality: 1.068, shiny: true, slot: 4 },
  ];
  const bossSnorlax = { slot: 1, nome: 'Snorlax', level: 2160, hp: 8000000, maxHp: 8000000, chefeTorre: true };

  // 1) Infernape (2x Fighting) ou Tyranitar (0.5x Normal resist) vs Chefe Snorlax:
  //    Infernape seco de golpes 600; Tyranitar (defMult 0.5x <= 1x) tem os dois 600 prontos -> rotaciona!
  const cdDryInf = {
    101: {},
    102: { 'Meteor Fists': 54000, 'Ignition Point': 55000, 'FIRE Signature': 28000, 'FIGHTING Strike': 27000, 'FIRE Slash': 24000, 'FIGHTING Hit': 20000 },
    103: {},
    104: {},
    105: {},
  };
  const rotOut = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 102,
    pokemons: userTeam,
    enemy: bossSnorlax,
    andar: 20,
    pokedexMap: pokedex,
    cooldownsByPokemon: cdDryInf,
    cooldownsSyncedAt: 100000,
    config: { enabled: true, rotationEnabled: true, prioritizeDefense: true, minGainPct: 18 },
    nowMs: 100000,
    lastSwapAt: 0,
  });
  assert.strictEqual(rotOut.shouldSwap, true, 'Deve rotacionar no Chefe quando ativo está seco de 600 e colega seguro tem burst pronto');
  assert.strictEqual(rotOut.best.id, '101');
  assert.ok(['cooldown_rotation', 'burst_return', 'better_counter'].includes(rotOut.reason));

  // 2) Não interrompe Tyranitar em mob comum enquanto ele ainda tem golpe 600 pronto (nem faz swap à toa em andar comum)
  const cdStillHas600 = {
    101: { 'Crumbling Rain': 56000 }, // Endless Hollow (600) ainda pronto!
    102: { 'Meteor Fists': 55000 },
    103: {},
  };
  const keepBurst = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 101,
    pokemons: userTeam,
    enemy: { slot: 1, nome: 'Blissey', level: 1680, hp: 1000000, maxHp: 1000000, chefeTorre: false },
    andar: 24,
    pokedexMap: pokedex,
    cooldownsByPokemon: cdStillHas600,
    cooldownsSyncedAt: 100000,
    config: { enabled: true, rotationEnabled: true, prioritizeDefense: true, minGainPct: 18 },
    nowMs: 100000,
    lastSwapAt: 0,
  });
  assert.strictEqual(keepBurst.shouldSwap, false, 'Não deve interromper ativo no meio do burst em mob comum');

  // 3) Após 60s, os golpes 600 de Tyranitar recarregaram NO BANCO enquanto Infernape entrou em cooldown -> retorno automático no Chefe!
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
    andar: 20,
    pokedexMap: pokedex,
    cooldownsByPokemon: cdReturnTtar,
    cooldownsSyncedAt: 100000,
    config: { enabled: true, rotationEnabled: true, prioritizeDefense: true, minGainPct: 18 },
    nowMs: 160000, // +60s depois -> Tyranitar recarregou no banco!
    lastSwapAt: 105000,
  });
  assert.strictEqual(retBack.shouldSwap, true);
  assert.ok(['101', '103'].includes(retBack.best.id), 'Deve retornar ao carry pronto ou imune (Tyranitar/Whiscash)');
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

  // Guarda de finish-off: mob comum em 10% HP (Whiscash ativo vs Snorlax, Infernape/Tyranitar melhores no banco) não deve disparar troca
  const healthyTeam = lowHpTeam.map((p) => ({ ...p, hp: p.maxHp }));
  const finishGuard = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 103, // Whiscash (neutro) finalizando Snorlax quase morto; Tyranitar (0.5x resist) no banco!
    pokemons: healthyTeam,
    enemy: { slot: 1, nome: 'Snorlax', level: 1680, hp: 25000, maxHp: 300000, chefeTorre: false }, // 8% HP!
    andar: 24,
    pokedexMap: pokedex,
    config: { enabled: true, rotationEnabled: true, retreatHpPct: 28 },
    nowMs: 200000,
    lastSwapAt: 0,
  });
  assert.strictEqual(finishGuard.shouldSwap, false, 'Não deve desperdiçar troca de 3.1s em mob comum com 8% HP');
  assert.strictEqual(finishGuard.reason, 'finish_off_target');
});

test('Escolhas de marco de 10 andares (AoE 3x3 no Andar 10, 2o AoE vs Cura no Andar 20 e Reviver só em emergência)', () => {
  const fullTeam = [
    { id: 251821388, speciesId: 248, nome: 'Tyranitar', level: 3383, hp: 160000, maxHp: 165000, potencia: 1, quality: 1.091, shiny: true, slot: 0 },
    { id: 97622460, speciesId: 392, nome: 'Infernape', level: 3250, hp: 108000, maxHp: 110000, potencia: 1, quality: 1.152, shiny: true, slot: 1 },
    { id: 165760659, speciesId: 340, nome: 'Whiscash', level: 2826, hp: 145000, maxHp: 148000, potencia: 1, quality: 1.031, shiny: true, slot: 2 },
    { id: 240914097, speciesId: 36, nome: 'Clefable', level: 2432, hp: 130000, maxHp: 132000, potencia: 1, quality: 1.192, shiny: true, slot: 3 },
    { id: 13999695, speciesId: 462, nome: 'Magnezone', level: 2012, hp: 90000, maxHp: 92000, potencia: 1, quality: 1.068, shiny: true, slot: 4 },
  ];

  // Andar 10 saudável -> escolhe 1º AoE 3x3 permanente no Tyranitar (#1 carry)
  const esc10 = tc.planejarEscolhaTorre({
    andar: 10,
    alvo: 30,
    escolha: { tipo: 'chefe', ate: Date.now() + 30000 },
    pokemons: fullTeam,
    towerAoeIds: [],
    pokedexMap: pokedex,
    config: { enabled: true, autoChoiceEnabled: true, choicePolicy: 'smart' },
  });
  assert.strictEqual(esc10.shouldChoose, true);
  assert.strictEqual(esc10.opcao, 'aoe');
  assert.strictEqual(String(esc10.pokemonId), '251821388', 'Deve colocar AoE 3x3 no carry mais forte (Tyranitar) no Andar 10');

  // Andar 20 com equipe ainda saudável (~82% HP) e Tyranitar já com AoE -> coloca 2º AoE 3x3 no Infernape
  const team20Ok = fullTeam.map((p) => ({ ...p, hp: Math.round(p.maxHp * 0.82) }));
  const esc20Aoe = tc.planejarEscolhaTorre({
    andar: 20,
    alvo: 30,
    escolha: { tipo: 'chefe', ate: Date.now() + 30000 },
    pokemons: team20Ok,
    towerAoeIds: [251821388],
    pokedexMap: pokedex,
    config: { enabled: true, autoChoiceEnabled: true, choicePolicy: 'smart' },
  });
  assert.strictEqual(esc20Aoe.opcao, 'aoe');
  assert.notStrictEqual(String(esc20Aoe.pokemonId), '251821388', 'Não pode repetir AoE em quem já tem');
  assert.strictEqual(String(esc20Aoe.pokemonId), '97622460', '2º AoE deve ir para Infernape');

  // Andar 20 com equipe machucada (~55% HP) -> prioriza Cura +15% em todos os 5 vivos (+75% HP total)
  const team20Low = fullTeam.map((p) => ({ ...p, hp: Math.round(p.maxHp * 0.55) }));
  const esc20Heal = tc.planejarEscolhaTorre({
    andar: 20,
    alvo: 30,
    escolha: { tipo: 'chefe', ate: Date.now() + 30000 },
    pokemons: team20Low,
    towerAoeIds: [251821388],
    pokedexMap: pokedex,
    config: { enabled: true, autoChoiceEnabled: true, choicePolicy: 'smart' },
  });
  assert.strictEqual(esc20Heal.opcao, 'cura');
  assert.strictEqual(esc20Heal.pokemonId, null);

  // Emergência com apenas 2 vivos -> Reviver carry caído
  const teamEmerg = fullTeam.map((p, i) => ({ ...p, hp: i >= 3 ? Math.round(p.maxHp * 0.7) : 0 }));
  const escEmerg = tc.planejarEscolhaTorre({
    andar: 20,
    alvo: 30,
    escolha: { tipo: 'chefe', ate: Date.now() + 30000 },
    pokemons: teamEmerg,
    towerAoeIds: [251821388],
    pokedexMap: pokedex,
    config: { enabled: true, autoChoiceEnabled: true, choicePolicy: 'smart' },
  });
  assert.strictEqual(escEmerg.opcao, 'reviver');
  assert.strictEqual(String(escEmerg.pokemonId), '251821388');
});

test('Escolhas entre andares comuns (+10% Dano no início vs -10% Dano recebido nos andares 20-29)', () => {
  const team = [
    { id: 1, speciesId: 248, nome: 'Tyranitar', level: 3383, hp: 160000, maxHp: 165000, slot: 0 },
    { id: 2, speciesId: 392, nome: 'Infernape', level: 3250, hp: 108000, maxHp: 110000, slot: 1 },
    { id: 3, speciesId: 340, nome: 'Whiscash', level: 2826, hp: 145000, maxHp: 148000, slot: 2 },
    { id: 4, speciesId: 36, nome: 'Clefable', level: 2432, hp: 130000, maxHp: 132000, slot: 3 },
    { id: 5, speciesId: 462, nome: 'Magnezone', level: 2012, hp: 90000, maxHp: 92000, slot: 4 },
  ];
  const early = tc.planejarEscolhaTorre({
    andar: 12,
    alvo: 30,
    escolha: { tipo: 'comum', ate: Date.now() + 15000 },
    pokemons: team,
    pokedexMap: pokedex,
    config: { enabled: true, autoChoiceEnabled: true },
  });
  assert.strictEqual(early.opcao, 'dano', 'Andar 12 saudável deve pegar +10% dano');

  const bruised28 = team.map((p) => ({ ...p, hp: Math.round(p.maxHp * 0.65) }));
  const late = tc.planejarEscolhaTorre({
    andar: 28,
    alvo: 30,
    escolha: { tipo: 'comum', ate: Date.now() + 15000 },
    pokemons: bruised28,
    pokedexMap: pokedex,
    config: { enabled: true, autoChoiceEnabled: true },
  });
  assert.strictEqual(late.opcao, 'defesa', 'Entrando no Andar 29 com 65% HP deve pegar -10% dano recebido');
});

test('Normaliza ID string/número em towerAoeIds e ativa recuo antecipado no Andar 29 (Crawdaunt 2x WATER)', () => {
  const team29 = [
    { id: '251821388', speciesId: 248, nome: 'Tyranitar', level: 3383, hp: 62000, maxHp: 165000, potencia: 1, quality: 1.091, shiny: true, slot: 0 }, // 38% HP tomando 2x Water!
    { id: '240914097', speciesId: 36, nome: 'Clefable', level: 2432, hp: 118000, maxHp: 132000, potencia: 1, quality: 1.192, shiny: true, slot: 1 }, // 89% HP, 2x Fairy ofensivo, 1x def
    { id: '13999695', speciesId: 462, nome: 'Magnezone', level: 2012, hp: 88000, maxHp: 92000, potencia: 1, quality: 1.068, shiny: true, slot: 2 }, // 96% HP, 2x Electric ofensivo, 1x def
  ];
  const plan29 = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: '251821388',
    pokemons: team29,
    enemy: { slot: 1, nome: 'Crawdaunt', speciesId: 342, level: 2000, hp: 700000, maxHp: 700000 },
    livingMobsCount: 4,
    towerAoeIds: [251821388], // número vs pk.id string!
    pokedexMap: pokedex,
    config: { enabled: true, rotationEnabled: true, prioritizeDefense: true, retreatHpPct: 30 },
    nowMs: 300000,
    lastSwapAt: 0,
  });
  assert.strictEqual(plan29.activeEval.temAoe, true, 'Deve reconhecer AoE 3x3 da Torre mesmo com id string vs número');
  assert.strictEqual(plan29.shouldSwap, true, 'Tyranitar em 38% HP tomando 2x WATER no Andar 29 deve recuar cedo antes de morrer');
  assert.strictEqual(plan29.reason, 'low_hp_retreat');
  assert.notStrictEqual(plan29.best.id, '251821388');
});

test('Regressão V3: ZERO ping-pong após low_hp_retreat — nunca puxa de volta Pokémon recuado em HP baixo', () => {
  const team = [
    { id: 251821388, speciesId: 248, nome: 'Tyranitar', level: 3383, hp: 26000, maxHp: 165000, potencia: 1, quality: 1.091, shiny: true, slot: 0 }, // 16% HP!
    { id: 165760659, speciesId: 340, nome: 'Whiscash', level: 2826, hp: 92000, maxHp: 148000, potencia: 1, quality: 1.031, shiny: true, slot: 1 }, // 62% HP!
    { id: 240914097, speciesId: 36, nome: 'Clefable', level: 2432, hp: 100000, maxHp: 132000, potencia: 1, quality: 1.192, shiny: true, slot: 2 }, // 76% HP!
  ];
  const dewgong = { slot: 1, speciesId: 87, nome: 'Dewgong', level: 1600, hp: 70000, maxHp: 70000 };
  // Whiscash (62% HP, seguro 1x) acabou de entrar após recuo de Tyranitar (16% HP com AoE + 600 prontos!)
  const plan = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 165760659,
    pokemons: team,
    enemy: dewgong,
    mobs: [dewgong],
    livingMobsCount: 4,
    towerAoeIds: [251821388],
    andar: 24,
    pokedexMap: pokedex,
    cooldownsByPokemon: { '251821388': {}, '165760659': { 'Cyclonic Tide': 55000, 'Crossing Fissure': 55000 }, '240914097': {} },
    cooldownsSyncedAt: 400000,
    config: { enabled: true, rotationEnabled: true, prioritizeDefense: true, retreatHpPct: 22 },
    nowMs: 400000,
    lastSwapAt: 390000,
  });
  assert.notStrictEqual(plan.action?.targetId, 251821388, 'NUNCA pode puxar Tyranitar de 16% HP de volta para morrer em Dewgong!');
});

test('Regressão V3: ZERO entrada suicida em fraqueza 2x (ex.: não joga Tyranitar/Infernape em Relicanth/Dewgong WATER)', () => {
  const team = [
    { id: 251821388, speciesId: 248, nome: 'Tyranitar', level: 3383, hp: 140000, maxHp: 165000, potencia: 1, quality: 1.091, shiny: true, slot: 0 }, // 85% HP mas 2x fraco a Water!
    { id: 97622460, speciesId: 392, nome: 'Infernape', level: 3250, hp: 95000, maxHp: 110000, potencia: 1, quality: 1.152, shiny: true, slot: 1 }, // 86% HP mas 2x fraco a Water!
    { id: 165760659, speciesId: 340, nome: 'Whiscash', level: 2826, hp: 120000, maxHp: 148000, potencia: 1, quality: 1.031, shiny: true, slot: 2 }, // 81% HP, 1x def!
  ];
  const relicanth = { slot: 1, speciesId: 369, nome: 'Relicanth', level: 1520, hp: 80000, maxHp: 80000 };
  const plan = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 165760659,
    pokemons: team,
    enemy: relicanth,
    mobs: [relicanth],
    livingMobsCount: 4,
    towerAoeIds: [251821388, 97622460],
    andar: 23,
    pokedexMap: pokedex,
    cooldownsByPokemon: { '251821388': {}, '97622460': {}, '165760659': { 'Cyclonic Tide': 50000, 'Crossing Fissure': 50000 } },
    cooldownsSyncedAt: 500000,
    config: { enabled: true, rotationEnabled: true, prioritizeDefense: true, retreatHpPct: 28 },
    nowMs: 500000,
    lastSwapAt: 490000,
  });
  assert.strictEqual(plan.shouldSwap, false, 'Ativo seguro (Whiscash 1x) nunca deve rotacionar para fraqueza 2x (Tyranitar/Infernape) em Relicanth!');
});

test('Regressão V3: Explora imunidade 0x (Magnezone vs Garbodor 100% Poison = 0% HP perdido)', () => {
  const team = [
    { id: 251821388, speciesId: 248, nome: 'Tyranitar', level: 3383, hp: 100000, maxHp: 165000, potencia: 1, quality: 1.091, shiny: true, slot: 0 },
    { id: 13999695, speciesId: 462, nome: 'Magnezone', level: 2012, hp: 85000, maxHp: 92000, potencia: 1, quality: 1.068, shiny: true, slot: 4 },
  ];
  const garbodor = { slot: 1, speciesId: 569, nome: 'Garbodor', level: 1760, hp: 90000, maxHp: 90000 };
  const garbAttacks = {
    569: [
      { name: 'Sludge Bomb', power: 90, type: 'POISON', category: 'SPECIAL', cooldownMs: 27600 },
      { name: 'Gunk Shot', power: 120, type: 'POISON', category: 'PHYSICAL', cooldownMs: 31200 },
      { name: 'Toxic Deluge', power: 600, type: 'POISON', category: 'PHYSICAL', cooldownMs: 60000 },
    ],
  };
  const plan = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 251821388,
    pokemons: team,
    enemy: garbodor,
    mobs: [garbodor],
    livingMobsCount: 4,
    towerAoeIds: [251821388],
    andar: 26,
    pokedexMap: pokedex,
    attacksBySpecies: garbAttacks,
    config: { enabled: true, rotationEnabled: true, prioritizeDefense: true, retreatHpPct: 28 },
    nowMs: 600000,
    lastSwapAt: 590000,
  });
  assert.strictEqual(plan.shouldSwap, true, 'Deve ativar Magnezone (imune 0x a Poison) em Garbodor para limpar o andar sem perder HP');
  assert.strictEqual(plan.best.id, '13999695');
  assert.strictEqual(plan.best.isImmune, true);
});

test('Regressão V3: Recuo em Maushold (Normal) escolhe Infernape (2x Fighting AoE) em vez de Magnezone e bloqueia reentrada em <12s', () => {
  const team = [
    { id: 251821388, speciesId: 248, nome: 'Tyranitar', level: 3383, hp: 33000, maxHp: 165000, potencia: 1, quality: 1.091, shiny: true, slot: 0 }, // 20% HP!
    { id: 97622460, speciesId: 392, nome: 'Infernape', level: 3250, hp: 66000, maxHp: 110000, potencia: 1, quality: 1.152, shiny: true, slot: 1 }, // 60% HP, 2x Fighting + AoE!
    { id: 13999695, speciesId: 462, nome: 'Magnezone', level: 2012, hp: 74000, maxHp: 92000, potencia: 1, quality: 1.068, shiny: true, slot: 4 }, // 80% HP, sem AoE
  ];
  const maushold = { slot: 1, speciesId: 925, nome: 'Maushold', level: 1920, hp: 85000, maxHp: 85000 };
  const retreat = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 251821388,
    pokemons: team,
    enemy: maushold,
    mobs: [maushold],
    livingMobsCount: 4,
    towerAoeIds: [251821388, 97622460],
    andar: 28,
    pokedexMap: pokedex,
    config: { enabled: true, rotationEnabled: true, prioritizeDefense: true, retreatHpPct: 28 },
    nowMs: 700000,
    lastSwapAt: 690000,
  });
  assert.strictEqual(retreat.shouldSwap, true);
  assert.strictEqual(retreat.reason, 'low_hp_retreat');
  assert.strictEqual(retreat.best.id, '97622460', 'Deve recuar para Infernape (2x Fighting AoE), não para Magnezone sem AoE');

  // Golpe 600 no Magnezone (Alloy Breaker) deve usar catAssinatura SPECIAL (regra real de golpes-especiais.mjs)
  const magMoves = tc.montarGolpesPokemon(
    { level: 2012, speciesId: 462, ivs: { speed: 21 } },
    pokedex[462],
    [{ name: 'Alloy Breaker', power: 600, type: 'STEEL', category: 'PHYSICAL', cooldownMs: 60000 }]
  );
  const alloy = magMoves.find((m) => m.name === 'Alloy Breaker');
  assert.ok(alloy && alloy.category === 'SPECIAL', 'Alloy Breaker no Magnezone deve ser convertido para SPECIAL (SP.ATK 130 > ATK 70)');

  // Bloqueio de reentrada < 12s (lastOutAtById) impede ping-pong imediato
  const healthyTeam = team.map((p) => ({ ...p, hp: p.maxHp }));
  const lockedBack = tc.planejarTrocaTorre({
    inTower: true,
    noCentro: false,
    trainerLevel: 3603,
    activeId: 97622460,
    pokemons: healthyTeam,
    enemy: maushold,
    mobs: [maushold],
    livingMobsCount: 4,
    towerAoeIds: [251821388, 97622460],
    andar: 28,
    pokedexMap: pokedex,
    config: { enabled: true, rotationEnabled: true, prioritizeDefense: true, retreatHpPct: 28 },
    nowMs: 705000, // apenas 5s após sair de Tyranitar (< 12s REENTRY_LOCK_MS)
    lastSwapAt: 700000,
    lastOutAtById: { '251821388': 700000 },
  });
  assert.notStrictEqual(lockedBack.action?.targetId, 251821388, 'Não deve reentrar em Tyranitar antes de 12s (trava anti ping-pong)');
});

console.log(`PASS (${passed} testes do Auto-Counter da Torre V3 - Somente Equipe)`);
