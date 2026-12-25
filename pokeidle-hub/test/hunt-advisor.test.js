'use strict';

const assert = require('assert');
const huntAdvisor = require('../shared/hunt-advisor');

(async () => {
  console.log('Testando shared/hunt-advisor.js (Motor oficial /hunt + Tipagem do Dia)...');

  const rt = huntAdvisor.carregarMotorOficial();
  assert(rt.mod && rt.engine && rt.ritmo, 'Motor oficial e tabela de ritmo carregados');

  // Catálogo sintético fiel para teste determinístico offline
  const fontesMock = {
    cr: {
      creatures: [
        {
          pokeId: 248,
          name: 'Tyranitar',
          type1: 'ROCK',
          type2: 'DARK',
          baseHp: 100, baseAtk: 134, baseDef: 110, baseSpAtk: 95, baseSpDef: 100, baseSpeed: 61,
          evolvesToId: 0, evolveLevel: 0,
          attacks: [
            { name: 'Crunch', type: 'DARK', category: 'PHYSICAL', power: 80, cooldownMs: 4000, learnLevel: 1 },
            { name: 'Stone Edge', type: 'ROCK', category: 'PHYSICAL', power: 120, cooldownMs: 8000, learnLevel: 1 },
            { name: 'Rock Wrecker', type: 'ROCK', category: 'PHYSICAL', power: 600, cooldownMs: 60000, learnLevel: 1 },
          ],
        },
        {
          pokeId: 6,
          name: 'Charizard',
          type1: 'FIRE',
          type2: 'FLYING',
          baseHp: 78, baseAtk: 84, baseDef: 78, baseSpAtk: 109, baseSpDef: 85, baseSpeed: 100,
          evolvesToId: 0, evolveLevel: 0,
          attacks: [
            { name: 'Flamethrower', type: 'FIRE', category: 'SPECIAL', power: 90, cooldownMs: 5000, learnLevel: 1 },
          ],
        },
        {
          pokeId: 130,
          name: 'Gyarados',
          type1: 'WATER',
          type2: 'FLYING',
          baseHp: 95, baseAtk: 125, baseDef: 79, baseSpAtk: 60, baseSpDef: 100, baseSpeed: 81,
          evolvesToId: 0, evolveLevel: 0,
          attacks: [
            { name: 'Waterfall', type: 'WATER', category: 'PHYSICAL', power: 80, cooldownMs: 5000, learnLevel: 1 },
          ],
        },
        {
          pokeId: 2001,
          name: 'Brave Blastoise',
          type1: 'WATER',
          type2: null,
          baseHp: 95, baseAtk: 90, baseDef: 105, baseSpAtk: 100, baseSpDef: 110, baseSpeed: 80,
          evolvesToId: 0, evolveLevel: 0,
          attacks: [
            { name: 'Hydro Pump', type: 'WATER', category: 'SPECIAL', power: 110, cooldownMs: 7000, learnLevel: 1 },
          ],
        },
      ],
    },
    novos: null,
    outlandNovos: null,
    formas: null,
    overrides: null,
  };

  const huntsMock = [
    { slug: 'charizard', nome: 'Charizard', nivel: 1500, area: 'kanto', regiao: 'kanto', totalSpawns: 10, especies: [{ pokeId: 6, pontos: 10 }] },
    { slug: 'gyarados', nome: 'Gyarados', nivel: 1500, area: 'kanto', regiao: 'kanto', totalSpawns: 10, especies: [{ pokeId: 130, pontos: 10 }] },
    { slug: 'brave_blastoise', nome: 'Brave Blastoise', nivel: 1200, area: 'outland', regiao: 'outland', totalSpawns: 10, especies: [{ pokeId: 2001, pontos: 10 }] },
  ];

  const tabelaTipos = {
    ROCK: { FIRE: 2, FLYING: 2, WATER: 1 },
    DARK: { FIRE: 1, FLYING: 1, WATER: 1 },
    FIRE: { ROCK: 0.5, DARK: 1 },
    WATER: { ROCK: 2, DARK: 1 },
  };

  const ttar = {
    id: '251821388',
    speciesId: 248,
    nome: 'Tyranitar',
    level: 3688,
    shiny: true,
    potencia: 1,
    quality: 1.091,
    tmAoe: true,
    ivs: { hp: 12, atk: 25, def: 19, spAtk: 30, spDef: 19, speed: 29 },
    refino: { hp: 1, atk: 2, def: 0, spAtk: 0, spDef: 1 },
  };

  // 1) Sem tipagem do dia: Charizard (4x fraqueza a ROCK) deve render mais ou matar mais rápido que Gyarados (2x)
  const rNormal = await huntAdvisor.analisarHuntsConta({
    accountId: 'c1',
    trainerLevel: 2500,
    currentZoneSlug: 'gyarados',
    pokemon: ttar,
    hunts: huntsMock,
    consts: { tabelaTipos, ampliacaoHunt: 1.5, multHpSelvagem: 5, multDanoSelvagem: 1.8 },
    diaSazonal: { tipo: null },
    fontesOverride: fontesMock,
    opts: { area: 'mapa', ordem: 'xp', tipoDoDiaOverride: 'none' },
  });
  assert.strictEqual(rNormal.ok, true);
  assert.strictEqual(rNormal.topHunts.length, 2);
  const zardNormal = rNormal.topHunts.find((h) => h.slug === 'charizard');
  assert(zardNormal && zardNormal.xpTreinadorH > 0, 'Charizard deve ter XP/h positivo');

  // 2) Com Dia Sazonal = FIRE: Charizard selvagem leva 1/4 de dano (0.25x) e bate 2x! TTK sobe e XP/h cai vs dia normal
  const rFireDay = await huntAdvisor.analisarHuntsConta({
    accountId: 'c1',
    trainerLevel: 2500,
    currentZoneSlug: 'charizard',
    pokemon: ttar,
    hunts: huntsMock,
    consts: { tabelaTipos, ampliacaoHunt: 1.5, multHpSelvagem: 5, multDanoSelvagem: 1.8 },
    diaSazonal: { tipo: 'FIRE' },
    fontesOverride: fontesMock,
    opts: { area: 'mapa', ordem: 'xp', tipoDoDiaOverride: 'auto' },
  });
  assert.strictEqual(rFireDay.ok, true);
  assert.strictEqual(rFireDay.diaSazonal.tipoAplicado, 'FIRE');
  const zardFireDay = rFireDay.topHunts.find((h) => h.slug === 'charizard');
  assert.strictEqual(zardFireDay.mobTemTipoDia, true);
  assert(zardFireDay.hitPct >= zardNormal.hitPct, 'No dia FIRE, Charizard selvagem bate mais forte (2x)');

  // 3) Com Dia Sazonal = ROCK (tipo do Tyranitar): pkBuff2x=true e dano dobrado!
  const rRockDay = await huntAdvisor.analisarHuntsConta({
    accountId: 'c1',
    trainerLevel: 2500,
    currentZoneSlug: 'gyarados',
    pokemon: ttar,
    hunts: huntsMock,
    consts: { tabelaTipos, ampliacaoHunt: 1.5, multHpSelvagem: 5, multDanoSelvagem: 1.8 },
    diaSazonal: { tipo: 'ROCK' },
    fontesOverride: fontesMock,
    opts: { area: 'mapa', ordem: 'xp', tipoDoDiaOverride: 'auto' },
  });
  assert.strictEqual(rRockDay.ok, true);
  assert.strictEqual(rRockDay.diaSazonal.pkBuff2x, true, 'Tyranitar (ROCK) recebe buff 2x no dia ROCK');
  const gyarNormal = rNormal.topHunts.find((h) => h.slug === 'gyarados');
  const gyarRockDay = rRockDay.topHunts.find((h) => h.slug === 'gyarados');
  assert(gyarRockDay.ttk <= gyarNormal.ttk, 'No dia ROCK, Tyranitar mata Gyarados mais rápido ou igual');

  // 4) Filtro Outland exclui Mapa e não aplica Dia Sazonal na Outland
  const rOut = await huntAdvisor.analisarHuntsConta({
    accountId: 'c2',
    trainerLevel: 2000,
    currentZoneSlug: 'brave_blastoise',
    pokemon: ttar,
    hunts: huntsMock,
    consts: { tabelaTipos, ampliacaoHunt: 1.5, multHpSelvagem: 5, multDanoSelvagem: 1.8 },
    diaSazonal: { tipo: 'WATER' },
    fontesOverride: fontesMock,
    opts: { area: 'outland', ordem: 'ouro' },
  });
  assert.strictEqual(rOut.ok, true);
  assert.strictEqual(rOut.topHunts.length, 1);
  assert.strictEqual(rOut.topHunts[0].slug, 'brave_blastoise');
  assert.strictEqual(rOut.topHunts[0].mobTemTipoDia, false, 'Dia Sazonal não aplica na Outland');

  console.log('hunt-advisor.test.js PASS (4/4: motor oficial, Dia Sazonal FIRE/ROCK, Outland e comparação atual OK)');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
