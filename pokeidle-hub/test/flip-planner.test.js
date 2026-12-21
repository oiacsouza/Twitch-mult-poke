'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const fp = require('../shared/flip-planner');

const pokedex = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'pokedex.json'), 'utf8'));
const flipCatalog = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'flip-catalog.json'), 'utf8'));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('Testando shared/flip-planner.js...');

test('Caminhos evolutivos reais pós-teto-captura para os 5 alvos + ramificações (Glaceon/Gardevoir/Rhyperior/Annihilape)', () => {
  const larv = fp.listarCaminhosParaFinal(246, flipCatalog, { isShiny: false, targetLevel: 1000 });
  assert.strictEqual(larv.length, 1);
  assert.strictEqual(larv[0].finalSpeciesId, 248);
  assert.strictEqual(larv[0].stepsCount, 2);
  assert.strictEqual(larv[0].maxEvoLevelNeeded, 100);
  assert.strictEqual(larv[0].steps[0].stoneId, 109);

  const gible = fp.listarCaminhosParaFinal(443, flipCatalog, { isShiny: false, targetLevel: 1000 });
  assert.strictEqual(gible.length, 1);
  assert.strictEqual(gible[0].finalSpeciesId, 445);
  assert.strictEqual(gible[0].maxEvoLevelNeeded, 100);
  assert.strictEqual(gible[0].steps[0].stoneId, 2); // Ancient Stone

  const riolu = fp.listarCaminhosParaFinal(447, flipCatalog, { isShiny: false, targetLevel: 1000 });
  assert.strictEqual(riolu.length, 1);
  assert.strictEqual(riolu[0].finalSpeciesId, 448);
  assert.strictEqual(riolu[0].steps[0].stoneId, 106); // Punch Stone

  const chik = fp.listarCaminhosParaFinal(152, flipCatalog, { isShiny: false, targetLevel: 1000 });
  assert.strictEqual(chik[0].finalSpeciesId, 154);
  assert.strictEqual(chik[0].maxEvoLevelNeeded, 80);

  const tree = fp.listarCaminhosParaFinal(252, flipCatalog, { isShiny: false, targetLevel: 1000 });
  assert.strictEqual(tree[0].finalSpeciesId, 254);

  const eeveePaths = fp.listarCaminhosParaFinal(133, flipCatalog, { isShiny: false, targetLevel: 1000 });
  const glaceon = eeveePaths.find((p) => p.finalSpeciesId === 471);
  assert.ok(glaceon && glaceon.stepsCount === 1 && glaceon.steps[0].stoneId === 71);

  const prim = fp.listarCaminhosParaFinal(57, flipCatalog, { isShiny: false, targetLevel: 1000 });
  assert.strictEqual(prim[0].finalSpeciesId, 979);
  assert.ok(prim[0].maxEvoLevelNeeded <= 100);

  // Bloqueia Outland e não duplica pré-evoluções por clones >=13000 (ex: 13252 Treecko, 13447 Riolu)
  assert.strictEqual(fp.ehOutlandSpeciesId(2248), true);
  assert.strictEqual(fp.listarCaminhosParaFinal(2246, flipCatalog).length, 0);
  const lucEntries = fp.resolverEntradasParaFinal(448, flipCatalog, pokedex);
  assert.deepStrictEqual(lucEntries.map((e) => e.speciesId), [447, 448]);
  const scepEntries = fp.resolverEntradasParaFinal(254, flipCatalog, pokedex);
  assert.deepStrictEqual(scepEntries.map((e) => e.speciesId), [252, 253, 254]);
});

test('Nota exata + ganho mínimo garantido na evolução (+0,1 por passo)', () => {
  const larvPk = {
    speciesId: 246,
    potencia: 4,
    quality: 1.55,
    ivs: { hp: 30, atk: 29, def: 28, spAtk: 29, spDef: 29, speed: 30 }, // soma 175
  };
  const notaPre = fp.notaDePokemonExata(larvPk, 246, pokedex, flipCatalog);
  const notaEvo = fp.calcularNotaPosEvolucao(larvPk, 246, 248, 2, pokedex, flipCatalog);
  assert.ok(notaPre >= 3.7, `Larvitar IV175 Q1.55 P4 deve ter nota >= 3.7 (veio ${notaPre})`);
  assert.ok(notaEvo >= notaPre + 0.2 - 1e-6, `Tyranitar pós-evo deve preservar >= +0.2 (veio ${notaEvo})`);

  // Evoluído mantém piso mesmo se recálculo direto na espécie final der menor
  const tyrPk = { ...larvPk, speciesId: 248 };
  const notaTyrComAncestral = fp.notaDePokemonExata(tyrPk, 248, pokedex, flipCatalog);
  assert.ok(notaTyrComAncestral >= notaPre + 0.2 - 1e-6);
});

test('Cálculo de pedras: modos market vs cash + trava quando falta cotação de pedra', () => {
  const paths = fp.listarCaminhosParaFinal(246, flipCatalog);
  const steps = paths[0].steps; // 2x Rock Stone #109

  const semCotacao = fp.calcularCustoPedras(steps, {}, { 109: 5 }, 'market');
  assert.strictEqual(semCotacao.hasAllPriceData, false);
  assert.strictEqual(semCotacao.effectiveCostGold, null);

  // Modo cash com 5 pedras na mochila dispensa cotação; modo market ainda exige custo de reposição
  const cashComMochila = fp.calcularCustoPedras(steps, {}, { 109: 5 }, 'cash');
  assert.strictEqual(cashComMochila.hasAllPriceData, true);
  assert.strictEqual(cashComMochila.effectiveCostGold, 0);

  const itemPrices = { 109: { refGold: 5_000_000 } };
  const comMarket = fp.calcularCustoPedras(steps, itemPrices, { 109: 1 }, 'market');
  assert.strictEqual(comMarket.hasAllPriceData, true);
  assert.strictEqual(comMarket.opportunityCostGold, 10_000_000);
  assert.strictEqual(comMarket.cashOutlayGold, 5_000_000);
  assert.strictEqual(comMarket.effectiveCostGold, 10_000_000);
});

test('Analise ao vivo: sem vendas (<3) não inventa preço e exclui P5 de vendas normais', () => {
  const now = 1_750_000_000_000;
  const emptyRes = fp.analisarVendasAoVivo({
    speciesName: 'Tyranitar',
    speciesId: 248,
    moeda: 'gold',
    sales: [],
    nowMs: now,
  });
  assert.strictEqual(emptyRes.dataStatus, 'insufficient');
  assert.strictEqual(emptyRes.estimatedResalePrice, null);

  // Polui com várias vendas P5 a 600M + apenas 2 vendas P1 normais -> ainda insuficiente!
  const mixedSales = [
    { speciesId: 248, nome: 'Tyranitar', moeda: 'gold', preco: 600_000_000, level: 1000, nota: 5.5, potencia: 5, shiny: false, em: now - 100_000 },
    { speciesId: 248, nome: 'Tyranitar', moeda: 'gold', preco: 650_000_000, level: 1000, nota: 5.4, potencia: 5, shiny: false, em: now - 200_000 },
    { speciesId: 248, nome: 'Tyranitar', moeda: 'gold', preco: 700_000_000, level: 1000, nota: 5.6, potencia: 5, shiny: false, em: now - 300_000 },
    { speciesId: 248, nome: 'Tyranitar', moeda: 'gold', preco: 120_000_000, level: 1000, nota: 3.9, potencia: 1, shiny: false, em: now - 400_000 },
    { speciesId: 248, nome: 'Tyranitar', moeda: 'gold', preco: 130_000_000, level: 1000, nota: 4.0, potencia: 2, shiny: false, em: now - 500_000 },
  ];
  const noP5 = fp.analisarVendasAoVivo({
    speciesName: 'Tyranitar',
    speciesId: 248,
    moeda: 'gold',
    allowP5: false,
    sales: mixedSales,
    nowMs: now,
  });
  assert.strictEqual(noP5.dataStatus, 'insufficient');
  assert.strictEqual(noP5.samples30d, 2);

  // Agora 6 vendas P1/P2 Nv 1000 em 3 dias (liquidez >= 2/dia) e P5 ignorado
  const validSales = [
    ...mixedSales,
    { speciesId: 248, nome: 'Tyranitar', moeda: 'gold', preco: 125_000_000, level: 1000, nota: 3.85, potencia: 1, shiny: false, em: now - 86_400_000 },
    { speciesId: 248, nome: 'Tyranitar', moeda: 'gold', preco: 140_000_000, level: 1000, nota: 4.1, potencia: 3, shiny: false, em: now - 2 * 86_400_000 },
    { speciesId: 248, nome: 'Tyranitar', moeda: 'gold', preco: 118_000_000, level: 1000, nota: 3.8, potencia: 1, shiny: false, em: now - 3 * 86_400_000 },
  ];
  const live = fp.analisarVendasAoVivo({
    speciesName: 'Tyranitar',
    speciesId: 248,
    moeda: 'gold',
    targetNota: 3.9,
    targetLevel: 1000,
    allowP5: false,
    sales: validSales,
    openListings: [
      { speciesId: 248, nome: 'Tyranitar', moeda: 'gold', preco: 112_000_000, level: 1000, nota: 3.9, potencia: 1, shiny: false, estado: 'aberto' },
    ],
    nowMs: now,
  });
  assert.strictEqual(live.dataStatus, 'live');
  assert.strictEqual(live.levelPremiumProof, true);
  assert.ok(live.estimatedResalePrice <= 111_000_000, 'Deve respeitar teto abaixo do piso concorrente aberto');
  assert.ok(live.salesPerDay >= 1.5, `Liquidez deve refletir janela real (~1.67/dia), veio ${live.salesPerDay}`);
});

test('Taxa exata de 15% + taxa de listagem diária e cálculo reverso de Preço Máximo', () => {
  assert.strictEqual(fp.taxaVendaMercado(100_000_000, 'gold'), 15_000_000);
  assert.strictEqual(fp.liquidoVendaMercado(100_000_000, 'gold'), 85_000_000);
  assert.strictEqual(fp.taxaVendaMercado(1000, 'orb'), Math.ceil((1300 * 500 + 1000 * 500) / 10000));

  // Venda 120M -> líquido 102M. Pedras 10M + listagem 1M (10d*100k) = 11M.
  // Lucro mín 25M => 102 - 11 - 25 = 66M; ROI 35% => 102/1.35 - 11 = 64.55M
  const maxBuy = fp.calcularPrecoMaxCompra({
    estimatedResalePrice: 120_000_000,
    moeda: 'gold',
    stoneCostGold: 10_000_000,
    listingFeeGold: 1_000_000,
    trainingExtraCostGold: 0,
    minNetProfitGold: 25_000_000,
    minRoiPct: 35,
  });
  assert.ok(maxBuy >= 64_500_000 && maxBuy <= 64_600_000, `Esperado ~64.55M, veio ${maxBuy}`);
});

test('Ranking de linhagens, avaliação de oferta e guardas estritos de Auto-Compra', () => {
  const now = 1_750_000_000_000;
  const makeSales = (sid, name, preco, count = 6) => Array.from({ length: count }, (_, i) => ({
    speciesId: sid,
    nome: name,
    moeda: 'gold',
    preco,
    level: 1000,
    nota: 3.9,
    potencia: 1,
    shiny: false,
    em: now - (i + 1) * 43_200_000,
  }));

  const marketCache = {
    itemPrices: {
      109: { refGold: 4_000_000 },  // Rock Stone
      106: { refGold: 6_000_000 },  // Punch Stone
      71: { refGold: 5_000_000 },   // Ice Stone
    },
    salesBySpecies: {
      248: makeSales(248, 'Tyranitar', 130_000_000, 8),
      448: makeSales(448, 'Lucario', 140_000_000, 6),
      471: makeSales(471, 'Glaceon', 120_000_000, 10),
    },
    listingsBySpecies: {
      246: [{ id: 901, speciesId: 246, nome: 'Larvitar', moeda: 'gold', preco: 35_000_000, level: 80, nota: 3.85, potencia: 1, shiny: false }],
    },
  };

  const ranking = fp.ranquearLinhagensFlip({
    pokedexMap: pokedex,
    flipCatalog,
    marketCache,
    config: { huntXpPerHour: 1_686_689_080 },
    nowMs: now,
  });

  const liveRows = ranking.filter((r) => r.dataStatus === 'live');
  assert.strictEqual(liveRows.length, 3);
  const garchomp = ranking.find((r) => r.finalSpeciesId === 445);
  assert.strictEqual(garchomp.dataStatus, 'insufficient', 'Sem vendas ao vivo de Garchomp, não deve inventar dados');

  const cfgTest = { huntXpPerHour: 1_686_689_080 };
  // Avalia oferta real de Larvitar #901 (custa 35M + 2x Rock Stone 8M + 1M taxa = 44M, vende 130M*0.85 = 110.5M, lucro ~66.5M)
  const opp = fp.avaliarOfertaFlip({
    anuncio: {
      id: 901,
      preco: 35_000_000,
      moeda: 'gold',
      compravelEm: now - 5_000,
      ficha: { id: 901, speciesId: 246, nome: 'Larvitar', level: 80, nota: 3.85, potencia: 1, shiny: false },
    },
    pokedexMap: pokedex,
    flipCatalog,
    marketCache,
    config: cfgTest,
    nowMs: now,
  });
  assert.ok(opp && opp.passesNota && opp.netProfitGold > 60_000_000);
  assert.ok(opp.trainingHours > 35 && opp.trainingHours < 45, `Esperado ~39.3h com 1.68B/h, veio ${opp.trainingHours}`);

  // Auto-buy OFF => ready_manual (nunca dispara sem autorização)
  const manualOnly = fp.decidirCompraAutoFlip({
    opp,
    config: { autoBuyEnabled: false },
    accountGold: 100_000_000,
    serverNowMs: now,
  });
  assert.strictEqual(manualOnly.shouldBuy, false);
  assert.strictEqual(manualOnly.action, 'ready_manual');

  // Auto-buy ON + estoque livre + saldo acima da reserva => buy_now!
  const buyNow = fp.decidirCompraAutoFlip({
    opp,
    config: { autoBuyEnabled: true, reserveMinGold: 20_000_000 },
    accountGold: 80_000_000,
    spentTodayGold: 0,
    buysTodayCount: 0,
    currentFlipStockCount: 1,
    serverNowMs: now,
  });
  assert.strictEqual(buyNow.shouldBuy, true);
  assert.strictEqual(buyNow.action, 'buy_now');
  assert.strictEqual(buyNow.payload.t, 'market.comprar');
  assert.strictEqual(buyNow.payload.id, 901);

  // Reserva violada -> skip
  const lowGold = fp.decidirCompraAutoFlip({
    opp,
    config: { autoBuyEnabled: true, reserveMinGold: 20_000_000 },
    accountGold: 50_000_000, // cashOutlay 44M + reserve 20M = 64M > 50M
    serverNowMs: now,
  });
  assert.strictEqual(lowGold.shouldBuy, false);
  assert.strictEqual(lowGold.action, 'skip');

  // Em retenção inicial -> schedule_retain
  const retained = fp.decidirCompraAutoFlip({
    opp: { ...opp, compravelEm: now + 45_000 },
    config: { autoBuyEnabled: true, allowRetainedSnipe: true },
    accountGold: 100_000_000,
    serverNowMs: now,
  });
  assert.strictEqual(retained.shouldBuy, false);
  assert.strictEqual(retained.action, 'schedule_retain');
  assert.ok(retained.waitMs >= 45_000);

  // Mesmo nick -> ignore
  const selfSkip = fp.decidirCompraAutoFlip({
    opp,
    config: { autoBuyEnabled: true },
    accountGold: 100_000_000,
    ownNick: 'sucodesaco',
    sellerNick: 'SuCoDeSaCo',
    serverNowMs: now,
  });
  assert.strictEqual(selfSkip.action, 'ignore');
});

test('FlipService integração completa: market.itens + historicoGlobal + auto-buy + sorteio + evoluir', () => {
  const { FlipService } = require('../shared/flip-service');
  const os = require('os');
  const tmpCache = path.join(os.tmpdir(), `flip-test-${Date.now()}.json`);
  const sentCmds = [];
  const runtimeState = {
    connected: true,
    wsReady: true,
    nick: 'sucodesaco',
    gold: 150_000_000,
    serverOffsetMs: 0,
    huntXpPerHour: 1_686_689_080,
    houseRarity: 'comum',
    currentFlipStockCount: 0,
    items: { 109: 1, 71: 2 },
    activeId: 'team-1',
    pvpIds: ['pvp-1'],
    postoIds: [],
    pokemons: [
      { id: 'evo-1', speciesId: 246, nome: 'Larvitar', level: 65, nota: 3.9, potencia: 1, shiny: false, slot: null },
      { id: 'sh-1', speciesId: 246, nome: 'Larvitar', level: 80, nota: 5.5, potencia: 1, shiny: true, slot: null },
    ],
  };

  const svc = new FlipService({
    cachePath: tmpCache,
    getPokedexMap: () => pokedex,
    getAccountRuntime: () => runtimeState,
    sendGameCommand: (cmd, args) => sentCmds.push({ cmd, args }),
    isBlocked: () => false,
  });

  // 1) Ingere resumo de pedras (`market.itens`)
  svc.onMarketData({
    kind: 'items',
    nossa: true,
    resumo: { 109: { minGold: 3_800_000 }, 71: { minGold: 5_000_000 } },
    medias: { 109: { gold: { media: 4_000_000 } }, 71: { gold: { media: 5_200_000 } } },
  });
  assert.strictEqual(svc.cache.itemPrices['109'].refGold, 4_000_000);

  // 2) Ingere histórico ao vivo (`historicoGlobal`) usando bruto/valor
  const now = Date.now();
  const linhasHist = Array.from({ length: 6 }, (_, i) => ({
    id: 7000 + i,
    tipo: 'pokemon',
    moeda: 'gold',
    bruto: 135_000_000,
    qtd: 1,
    em: now - (i + 1) * 43_200_000,
    ficha: { nome: 'Tyranitar', level: 1000, nota: 3.9, potencia: 1, shiny: false },
  }));
  svc.onMarketData({ kind: 'history', linhas: linhasHist });

  // 3) Recebe vitrine com Larvitar barato + autoBuy ON -> dispara market.comprar!
  svc.setConfig({ autoBuyEnabled: true, reserveMinGold: 20_000_000 });
  svc.onMarketPacket({
    especieId: 246,
    linhas: [
      {
        id: 88801,
        tipo: 'pokemon',
        moeda: 'gold',
        preco: 32_000_000,
        compravelEm: now - 5_000,
        estado: 'aberto',
        vendedor: 'outro',
        ficha: { id: 501, speciesId: 246, nome: 'Larvitar', level: 55, nota: 3.88, potencia: 1, shiny: false },
      },
    ],
  });

  const buyCmd = sentCmds.find((c) => c.cmd === 'flip-buy');
  assert.ok(buyCmd && buyCmd.args.id === 88801 && buyCmd.args.preco === 32_000_000);

  // 4) Entrou no sorteio e venceu!
  svc.onBuyResult({ ok: true, pending: true, id: 88801, status: 'sorteio' });
  assert.ok(svc.runtime.pendingBuy !== null);
  svc.onBuyResult({ ok: true, id: 88801, status: 'bought', pokemonId: 'pk-novo-1' });
  assert.strictEqual(svc.runtime.pendingBuy, null);
  assert.strictEqual(svc.cache.dailySpend.spentGold, 32_000_000);
  assert.strictEqual(svc.cache.dailySpend.buysCount, 1);

  // 5) Snapshot mostra fila readyToEvolve apenas para não-Shiny (Larvitar Nv65), exclui Shiny
  const snap = svc.getSnapshot();
  assert.strictEqual(snap.readyToEvolve.length, 1);
  assert.strictEqual(snap.readyToEvolve[0].pokemonId, 'evo-1');
  assert.strictEqual(snap.readyToEvolve[0].canEvolveNow, true);
  assert.strictEqual(snap.readyToEvolve[0].nextName, 'Pupitar');

  // 6) Disparar evolução usa pokemon.evoluir via comando `flip-evolve`
  const evoRes = svc.evolvePokemon('evo-1', snap.readyToEvolve[0].nextId, 109, 60);
  assert.strictEqual(evoRes.ok, true);
  assert.ok(sentCmds.some((c) => c.cmd === 'flip-evolve' && c.args.alvoId === snap.readyToEvolve[0].nextId));

  try { fs.unlinkSync(tmpCache); } catch {}
});

test('Detector de achadinhos: compara vendas reais + pares abertos, exige minDiscountPct e registra motivo', () => {
  const now = 1_750_000_000_000;
  // Sem referências diretas -> refSource 'none', discountPct null (zero invenção)
  const noRef = fp.avaliarReferenciaAchadinho({
    anuncioId: 1,
    preco: 25_000_000,
    speciesId: 246,
    speciesName: 'Larvitar',
    moeda: 'gold',
    nota: 3.9,
    level: 80,
    sameSpeciesSales: [],
    sameSpeciesOpenListings: [],
    nowMs: now,
  });
  assert.strictEqual(noRef.refSource, 'none');
  assert.strictEqual(noRef.discountPct, null);

  // Com 4 vendas reais (~50M) + 3 pares abertos (~56M) e oferta a 30M -> blend ~52M -> ~42% de desconto!
  const salesLarv = [48, 50, 52, 50].map((m, i) => ({
    speciesId: 246, nome: 'Larvitar', moeda: 'gold', preco: m * 1e6, level: 80, nota: 3.9, potencia: 1, shiny: false, em: now - (i + 1) * 86_400_000,
  }));
  const peersLarv = [54, 56, 60].map((m, i) => ({
    id: 500 + i, speciesId: 246, nome: 'Larvitar', moeda: 'gold', preco: m * 1e6, level: 80, nota: 3.9, potencia: 1, shiny: false, estado: 'aberto',
  }));
  const ref = fp.avaliarReferenciaAchadinho({
    anuncioId: 999,
    preco: 30_000_000,
    speciesId: 246,
    speciesName: 'Larvitar',
    moeda: 'gold',
    nota: 3.9,
    level: 80,
    sameSpeciesSales: salesLarv,
    sameSpeciesOpenListings: peersLarv,
    nowMs: now,
  });
  assert.strictEqual(ref.refSource, 'blend');
  assert.ok(ref.discountPct >= 38 && ref.discountPct <= 46, `Esperado ~42%, veio ${ref.discountPct}%`);

  const tyrSales = Array.from({ length: 6 }, (_, i) => ({
    speciesId: 248, nome: 'Tyranitar', moeda: 'gold', preco: 135_000_000, level: 1000, nota: 4.0, potencia: 1, shiny: false, em: now - (i + 1) * 43_200_000,
  }));
  const opp = fp.avaliarOfertaFlip({
    anuncio: { id: 999, preco: 30_000_000, moeda: 'gold', compravelEm: now - 5000, ficha: { id: 999, speciesId: 246, nome: 'Larvitar', level: 80, nota: 3.9, potencia: 1, shiny: false } },
    pokedexMap: pokedex,
    flipCatalog,
    marketCache: {
      itemPrices: { 109: { refGold: 4_000_000 } },
      salesBySpecies: { 246: salesLarv, 248: tyrSales },
      listingsBySpecies: { 246: peersLarv },
    },
    config: { minDiscountPct: 20, huntXpPerHour: 1_686_689_080 },
    nowMs: now,
  });
  assert.strictEqual(opp.achadinho.tier, 'INSANO');
  assert.ok(opp.motivoOportunidade.includes('abaixo de vendas+anúncios'));
  assert.ok(opp.achadinho.score >= 70);

  // Guard minDiscountPct bloqueia quando exigir 50%
  const blockedByDisc = fp.decidirCompraAutoFlip({
    opp,
    config: { autoBuyEnabled: true, minDiscountPct: 50, reserveMinGold: 10_000_000 },
    accountGold: 120_000_000,
    serverNowMs: now,
  });
  assert.strictEqual(blockedByDisc.shouldBuy, false);
  assert.ok(blockedByDisc.reasons.some((r) => r.includes('Desconto')));

  // Clones >=13000 são ignorados por ehOutlandSpeciesId
  assert.strictEqual(fp.ehOutlandSpeciesId(13252), true);
  assert.strictEqual(fp.ehOutlandSpeciesId(252), false);
});

console.log(`\nTodos os ${passed} testes de flip-planner passaram com sucesso.`);
