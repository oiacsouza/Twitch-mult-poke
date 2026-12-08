'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const ev = require('../shared/evaluator.js');
const pokedex = require('../data/pokedex.json');

// 1. Pokedex carregada e espécies-chave presentes
const totalEspecies = Object.keys(pokedex).length;
assert.ok(totalEspecies >= 1400, `Esperado >= 1400 especies, veio ${totalEspecies}`);

const blastoiseEsp = pokedex['9'];
const starmieEsp = pokedex['121'];
const omastarEsp = pokedex['139'];
const totodileEsp = pokedex['158'];
const rhyperiorEsp = pokedex['464'];

assert.equal(blastoiseEsp.name, 'Blastoise');
assert.equal(starmieEsp.name, 'Starmie');
assert.equal(omastarEsp.name, 'Omastar');
assert.equal(omastarEsp.alc, 3);
assert.equal(omastarEsp.pasNome, 'Rocky Helmet');
assert.equal(totodileEsp.name, 'Totodile');
assert.equal(rhyperiorEsp.name, 'Rhyperior');

// 2. Blastoise do usuário (Nv 1.318, P3, Q 1.8, IVs exatos -> PvP 30.560)
const blastoisePk = {
  speciesId: 9,
  level: 1318,
  potencia: 3,
  quality: 1.8,
  shiny: false,
  ivs: { hp: 12, atk: 9, def: 22, spAtk: 28, spDef: 19, speed: 31 },
};
assert.deepEqual(ev.calcularStatsNoNivel(blastoisePk, blastoiseEsp, 1318), {
  hp: 2610,
  atk: 2343,
  def: 3341,
  spAtk: 3271,
  spDef: 3318,
  speed: 3548,
});
assert.equal(ev.calcularPoderPvp(blastoisePk, blastoiseEsp), 30560);

// 3. Starmie do Mercado (Nv 1.020, P5, Q 1.193, IVs 17/30/15/7/3/27 -> PvP 25.347, conta Nv 355)
const starmiePk = {
  speciesId: 121,
  level: 1020,
  potencia: 5,
  quality: 1.193,
  shiny: false,
  ivs: { hp: 17, atk: 30, def: 15, spAtk: 7, spDef: 3, speed: 27 },
};
assert.equal(ev.nivelPvp(1020), 355);
assert.deepEqual(ev.calcularStatsNoNivel(starmiePk, starmieEsp, 1020), {
  hp: 2268,
  atk: 3172,
  def: 2702,
  spAtk: 2678,
  spDef: 2138,
  speed: 4077,
});
assert.equal(ev.calcularPoderPvp(starmiePk, starmieEsp), 25347);

// 4. Rhyperior GBELLI (Nv 1.158, P4, Q 1.8, IVs 2/29/24/2/27/29 -> PvP 57.498, Outland 1521 ATK 6.025)
const rhyperiorPk = {
  speciesId: 464,
  level: 1158,
  potencia: 4,
  quality: 1.8,
  shiny: false,
  ivs: { hp: 2, atk: 29, def: 24, spAtk: 2, spDef: 27, speed: 29 },
};
assert.equal(ev.nivelPvp(1158), 376);
assert.equal(ev.calcularStatsNoNivel(rhyperiorPk, rhyperiorEsp, 1158).atk, 4587);
assert.equal(ev.calcularPoderPvp(rhyperiorPk, rhyperiorEsp), 57498);
assert.equal(ev.calcularAtkOutland(rhyperiorPk, rhyperiorEsp, 1521), 6025);

// 5. Totodile Shiny (Nv 876, P1, Q 0.971, IVs 21/26/19/27/32/16)
const totodilePk = {
  speciesId: 158,
  level: 876,
  potencia: 1,
  quality: 0.971,
  shiny: true,
  ivs: { hp: 21, atk: 26, def: 19, spAtk: 27, spDef: 32, speed: 16 },
};
assert.deepEqual(ev.calcularStatsNoNivel(totodilePk, totodileEsp, 876), {
  hp: 2351,
  atk: 3003,
  def: 2618,
  spAtk: 2516,
  spDef: 2875,
  speed: 1917,
});
assert.ok(ev.calcularPoderPvp(totodilePk, totodileEsp) > 10000);

// 6. Regras do Radar de Mercado (Top 500 + Mega + Snipe Shiny + Outland)
const regraBacklineShiny = ev.PRESETS_PADRAO.find((r) => r.id === 'preset-ranged-anti-zard');
const regraBacklineP4 = ev.PRESETS_PADRAO.find((r) => r.id === 'preset-ranged-p4p5');
const regraMega = ev.PRESETS_PADRAO.find((r) => r.id === 'preset-mega-top500');
const regraTankPassiva = ev.PRESETS_PADRAO.find((r) => r.id === 'preset-tank-passiva');
assert.ok(regraBacklineShiny && regraBacklineP4 && regraMega && regraTankPassiva);

const anuncioOmastarOk = {
  id: 'm1',
  tipo: 'pokemon',
  moeda: 'orb',
  preco: 650,
  vendedor: 'Tester',
  ficha: {
    speciesId: 139,
    nome: 'Omastar',
    level: 900,
    potencia: 4,
    quality: 1.25,
    shiny: false,
    ivs: { hp: 18, atk: 12, def: 20, spAtk: 25, spDef: 18, speed: 20 },
  },
};
const resOk = ev.avaliarAnuncio(anuncioOmastarOk, [regraBacklineP4, regraTankPassiva], pokedex);
assert.equal(resOk.matched.length, 2);
assert.equal(resOk.resumo.alc, 3);
assert.equal(resOk.resumo.pas, 'Rocky Helmet');

// Backline Shiny exige shiny e respeita teto de 4000 gemas
assert.equal(
  ev.avaliarAnuncio({ ...anuncioOmastarOk, preco: 3500, ficha: { ...anuncioOmastarOk.ficha, shiny: true } }, [regraBacklineShiny], pokedex).matched.length,
  1,
);
assert.equal(
  ev.avaliarAnuncio(anuncioOmastarOk, [regraBacklineShiny], pokedex).matched.length,
  0,
);

// Mega filter: aceita Mega Venusaur (3003) P5 e rejeita Venusaur comum (3)
assert.equal(
  ev.avaliarAnuncio({ id: 'mm1', tipo: 'pokemon', moeda: 'orb', preco: 2195, ficha: { speciesId: 3003, nome: 'Mega Venusaur', level: 2201, potencia: 5, quality: 1.55, shiny: false } }, [regraMega], pokedex).matched.length,
  1,
);
assert.equal(
  ev.avaliarAnuncio({ id: 'mm2', tipo: 'pokemon', moeda: 'orb', preco: 900, ficha: { speciesId: 3, nome: 'Venusaur', level: 2201, potencia: 5, quality: 1.55, shiny: false } }, [regraMega], pokedex).matched.length,
  0,
);

// Backline P4+: rejeita potência baixa, caro demais e moeda errada
assert.equal(
  ev.avaliarAnuncio({ ...anuncioOmastarOk, ficha: { ...anuncioOmastarOk.ficha, potencia: 2 } }, [regraBacklineP4], pokedex).matched.length,
  0,
);
assert.equal(
  ev.avaliarAnuncio({ ...anuncioOmastarOk, preco: 1900 }, [regraBacklineP4], pokedex).matched.length,
  0,
);
assert.equal(
  ev.avaliarAnuncio({ ...anuncioOmastarOk, moeda: 'gold', preco: 1000 }, [regraBacklineP4], pokedex).matched.length,
  0,
);

const regraSnipeShiny = ev.PRESETS_PADRAO.find((r) => r.id === 'preset-pechincha-shiny');
assert.ok(regraSnipeShiny && regraSnipeShiny.precoMaxOrb === 850 && regraSnipeShiny.ativa === true);
assert.equal(
  ev.avaliarAnuncio({ id: 'm1s', moeda: 'orb', preco: 800, ficha: { ...anuncioOmastarOk.ficha, shiny: true, potencia: 1 } }, [regraSnipeShiny], pokedex).matched.length,
  1,
);
assert.equal(
  ev.avaliarAnuncio({ id: 'm1s2', moeda: 'orb', preco: 900, ficha: { ...anuncioOmastarOk.ficha, shiny: true, potencia: 1 } }, [regraSnipeShiny], pokedex).matched.length,
  0,
);

const regraOutland = {
  ...ev.PRESETS_PADRAO.find((r) => r.id === 'preset-outland-conta2'),
  ativa: true,
};
assert.equal(
  ev.avaliarAnuncio({ id: 'm2', moeda: 'orb', preco: 90, ficha: rhyperiorPk }, [regraOutland], pokedex).matched.length,
  1,
);
assert.equal(
  ev.avaliarAnuncio({ id: 'm3', moeda: 'orb', preco: 90, ficha: { ...rhyperiorPk, level: 1530 } }, [regraOutland], pokedex).matched.length,
  0,
);

// 7. Custo-benefício, filtro pwr1500Min e Comparador A x B
const resBlastoise = ev.resumoFicha({ id: 'c1', moeda: 'orb', preco: 100, ficha: blastoisePk }, pokedex);
const resStarmie = ev.resumoFicha({ id: 'c2', moeda: 'orb', preco: 200, ficha: starmiePk }, pokedex);
assert.equal(resBlastoise.custoBeneficio, Math.round(resBlastoise.pwr1500 / 100));
assert.ok(resBlastoise.custoBeneficioTxt.endsWith('PvP/💎'));

const cmp = ev.compararFichas(resBlastoise, resStarmie);
assert.equal(cmp.alcDiff, starmieEsp.alc - blastoiseEsp.alc);
assert.equal(cmp.pwrAtualDiff, resStarmie.pwrAtual - resBlastoise.pwrAtual);
assert.equal(cmp.pwr1500Diff, resStarmie.pwr1500 - resBlastoise.pwr1500);

const regraPwrMin = {
  id: 'regra-pwr',
  nome: 'Forca Minima',
  ativa: true,
  moeda: 'orb',
  pwr1500Min: resStarmie.pwr1500 + 1,
};
assert.equal(ev.anuncioBateRegra(resStarmie, regraPwrMin), false);
assert.equal(ev.anuncioBateRegra(resBlastoise, { ...regraPwrMin, pwr1500Min: resBlastoise.pwr1500 }), true);

// 8. Efetividade oficial PokeIdle, Parser de ficha e Analisador p/ Time (0 tokens)
assert.equal(ev.efetividadeTipo('ROCK', 'FIRE', 'FLYING'), 4);
assert.equal(ev.efetividadeTipo('ROCK', 'FIRE', 'DRAGON'), 2);
assert.equal(ev.efetividadeTipo('ELECTRIC', 'FIRE', 'DRAGON'), 0.5);
assert.equal(ev.efetividadeTipo('FIRE', 'WATER', 'ICE'), 1);
assert.equal(ev.efetividadeTipo('DRAGON', 'DRAGON', null), 2);

const mareepFichaTxt = `# Mareep — ficha do PokeIdle
- Espécie: Mareep (#179) — ELECTRIC
- Shiny: sim
- Nível: 733
- Potência: P1 (sem bônus)
- Qualidade: 1.045 (melhor que 25% dos nascimentos)
- Nota da Calculadora: 4.847 de 10 (Bom)
| HP | 55 | 25 | 2,408 |
| ATK | 40 | 31 | 2,323 |
| DEF | 40 | 3 | 1,048 |
| SP.ATK | 65 | 2 | 1,572 |
| SP.DEF | 45 | 29 | 2,346 |
| SPD | 35 | 22 | 1,811 |`;

const parsedMareep = ev.parseFichaTexto(mareepFichaTxt, pokedex);
assert.equal(parsedMareep.speciesId, 179);
assert.equal(parsedMareep.shiny, true);
assert.equal(parsedMareep.level, 733);
assert.equal(parsedMareep.potencia, 1);
assert.equal(parsedMareep.quality, 1.045);
assert.deepEqual(parsedMareep.ivs, { hp: 25, atk: 31, def: 3, spAtk: 2, spDef: 29, speed: 22 });

const resMareep = ev.resumoFicha({ moeda: 'orb', preco: 1000, ficha: parsedMareep }, pokedex);
const anMareep = ev.analisarParaTime(resMareep, null, pokedex);
assert.equal(anMareep.espFinal.id, 181);
assert.equal(anMareep.espMega.id, 3181);
assert.equal(anMareep.pwr1500Final, 215232);
assert.ok(anMareep.perdaIvsPct > 25);
assert.ok(anMareep.contras.some((c) => /SP\.?ATK IV 2/i.test(c)));
assert.ok(anMareep.contras.some((c) => /Mega Charizard X/i.test(c)));

// Regressão real: Tentacool +2 com coluna Refino na tabela de ficha
const tentacoolRefinoTxt = `# Tentacool — ficha do PokeIdle
- Espécie: Tentacool (#72) — WATER / POISON
- Shiny: sim
- Nível: 994
- Potência: P2 (+5% em todos os stats)
- Qualidade: 1.008 (melhor que 13% dos nascimentos)
- IV somado: 112 de 192
- Nota da Calculadora: 5.136 de 10 (Forte)
| Stat | Base da espécie | Refino | IV (1–32) | Stat atual (nível 994) |
|---|---|---|---|---|
| HP | 40 | +1 | 19 | 2,492 |
| ATK | 40 | 0 | 26 | 2,899 |
| DEF | 35 | 0 | 19 | 2,300 |
| SP.ATK | 50 | +1 | 32 | 3,624 |
| SP.DEF | 100 | 0 | 1 | 3,714 |
| SPD | 70 | 0 | 15 | 3,155 |`;
const parsedTenta = ev.parseFichaTexto(tentacoolRefinoTxt, pokedex);
assert.equal(parsedTenta.speciesId, 72);
assert.deepEqual(parsedTenta.ivs, { hp: 19, atk: 26, def: 19, spAtk: 32, spDef: 1, speed: 15 });
assert.deepEqual(parsedTenta.refino, { hp: 1, atk: 0, def: 0, spAtk: 1, spDef: 0, speed: 0 });
assert.deepEqual(ev.calcularStatsNoNivel(parsedTenta, pokedex['72'], 994), {
  hp: 2492, atk: 2899, def: 2300, spAtk: 3624, spDef: 3214, speed: 3155,
});
assert.equal(ev.calcularPoderPvp(parsedTenta, pokedex['72'], 994), 37476);
const anTenta = ev.analisarParaTime(ev.resumoFicha({ moeda: 'orb', preco: 5000, ficha: parsedTenta }, pokedex), null, pokedex);
assert.equal(anTenta.espAtual.alc, 2);
assert.equal(anTenta.espFinal.alc, 1);
assert.ok(anTenta.contras.some((c) => /Tentacool é 2🏹.*Tentacruel vira 1🗡️/i.test(c)));

const cloysterFichaTxt = `
- Espécie: Cloyster (#91) — WATER / ICE
- Shiny: sim
- Nível: 60
- Potência: P1
- Qualidade: 1.008
| HP | 50 | 27 | 189 |
| ATK | 95 | 20 | 245 |
| DEF | 180 | 14 | 377 |
| SP.ATK | 85 | 15 | 208 |
| SP.DEF | 45 | 6 | 103 |
| SPD | 70 | 31 | 239 |`;
const parsedCloyster = ev.parseFichaTexto(cloysterFichaTxt, pokedex);
assert.equal(parsedCloyster.speciesId, 91);
const resCloyster = ev.resumoFicha({ moeda: 'orb', preco: 400, ficha: parsedCloyster }, pokedex);
const anCloyster = ev.analisarParaTime(resCloyster, null, pokedex);
assert.ok(anCloyster.contras.some((c) => /Melee/i.test(c)));
assert.ok(anCloyster.contras.some((c) => /SP\.DEF/i.test(c)));
assert.ok(anCloyster.contras.some((c) => /ICE/i.test(c)));

const anOmastar = ev.analisarParaTime(anuncioOmastarOk, null, pokedex);
assert.ok(['S', 'A'].includes(anOmastar.notaEncaixe), `Esperado S ou A p/ Omastar, veio ${anOmastar.notaEncaixe}`);
assert.ok(anOmastar.pros.some((p) => /Mega Zard X/i.test(p)));

const promptEnxuto = ev.gerarPromptEnxuto(resMareep, anMareep, null, pokedex);
assert.ok(promptEnxuto.length < 650, `Prompt muito longo: ${promptEnxuto.length}`);
assert.ok(promptEnxuto.includes('Ampharos') && promptEnxuto.includes('215232'));

// 9. Filtro estrito contra histórico de compras/tabela de preços/agrupar/preço 0
const linhaClefableHistorico = {
  id: 9991,
  tipo: 'pokemon',
  moeda: 'orb',
  bruto: 2500,
  vendedor: 'TheoBubble',
  comprador: 'sucodesaco',
  ficha: { speciesId: 36, nome: 'Clefable', level: 80, potencia: 1, quality: 1.192, shiny: true },
};
for (const abaBloqueada of ['historico', 'historicoCompras', 'historicoGlobal', 'meus', 'especies', 'leilao', 'itens']) {
  assert.equal(ev.filtrarLinhasMercadoAbertas({ t: 'market', aba: abaBloqueada, linhas: [linhaClefableHistorico, anuncioOmastarOk] }, 'sucodesaco').length, 0, `Aba ${abaBloqueada} deveria ser bloqueada`);
}
assert.equal(ev.filtrarLinhasMercadoAbertas({ t: 'market', aba: 'vitrine', linhas: [linhaClefableHistorico] }, 'sucodesaco').length, 0, 'Linha sem preco > 0 deve ser rejeitada');
assert.equal(ev.filtrarLinhasMercadoAbertas({ t: 'market', aba: 'vitrine', linhas: [{ ...anuncioOmastarOk, vendedor: 'sucodesaco' }] }, 'sucodesaco').length, 0, 'Próprio anúncio não deve alertar');
assert.equal(ev.filtrarLinhasMercadoAbertas({ t: 'market', aba: 'vitrine', linhas: [{ ...anuncioOmastarOk, estado: 'vendido' }] }, 'sucodesaco').length, 0, 'Vendido deve ser rejeitado');
assert.equal(ev.filtrarLinhasMercadoAbertas({ t: 'market', aba: 'vitrine', linhas: [anuncioOmastarOk] }, 'sucodesaco').length, 1);
assert.equal(ev.filtrarLinhasMercadoAbertas({ t: 'market', aba: 'favoritos', linhas: [{ ...anuncioOmastarOk, estado: 'aberto' }] }, 'sucodesaco').length, 1);

// 10. Filtros Z-Move / AoE e novos presets Mega Meta
const regraMegaMeta = ev.PRESETS_PADRAO.find((r) => r.id === 'preset-radar-mega-meta');
const regraZMove = ev.PRESETS_PADRAO.find((r) => r.id === 'preset-radar-zmove-aoe');
assert.ok(regraMegaMeta && regraZMove);
const anuncioTtarZ = {
  id: 'z1',
  tipo: 'pokemon',
  moeda: 'orb',
  preco: 13000,
  vendedor: 'TopSeller',
  ficha: {
    speciesId: 3248,
    nome: 'Mega Tyranitar',
    level: 2200,
    potencia: 1,
    quality: 1.15,
    shiny: true,
    tmElemental: 'ROCK',
    tmAoe: true,
    ivs: { hp: 22, atk: 28, def: 20, spAtk: 15, spDef: 20, speed: 25 },
  },
};
assert.equal(ev.avaliarAnuncio(anuncioTtarZ, [regraMegaMeta, regraZMove], pokedex).matched.length, 2);
assert.equal(
  ev.avaliarAnuncio({ ...anuncioTtarZ, ficha: { ...anuncioTtarZ.ficha, tmElemental: null, tmAoe: false } }, [regraZMove], pokedex).matched.length,
  0,
);
assert.equal(
  ev.anuncioBateRegra(ev.resumoFicha(anuncioTtarZ, pokedex), { ativa: true, moeda: 'orb', apenasAoe: true }),
  true,
);
assert.equal(
  ev.anuncioBateRegra(ev.resumoFicha({ ...anuncioTtarZ, ficha: { ...anuncioTtarZ.ficha, tmAoe: false } }, pokedex), { ativa: true, moeda: 'orb', apenasAoe: true }),
  false,
);

console.log(`evaluator.test.js PASS (${totalEspecies} especies, Blastoise=30560, Starmie=25347, RhyperiorPvP=57498/Outland1521=6025, Parser+Time+Prompt=${promptEnxuto.length}chars, FilterGuard+ZMoveAoE=OK)`);
