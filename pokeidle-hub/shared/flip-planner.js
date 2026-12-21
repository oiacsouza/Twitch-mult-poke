/**
 * Motor Flip Lv 1000 — PokeIdle Hub.
 *
 * Analisa oportunidades de comprar Pokémon no Mercado (pré-evolução ou forma final em nível baixo),
 * evoluir com Pedras (quando aplicável), upar até Nv 1000 via Casa (XP Share) e revender com lucro
 * líquido real e giro rápido, priorizando Nota >= 3,7.
 *
 * Regras reais do jogo verificadas em v1.570.8:
 * - Taxa de venda em Gold: 15% (`TAXA_GOLD = 0.15`) + taxa diária de listagem (`100.000 Gold/dia`, padrão).
 * - Taxa de venda em Gemas (`orb`, Pokémon): faixas 13% (<=500), 10% (501..5000), 7,5% (>5000).
 * - Mínimo para anunciar Pokémon comum no Mercado: Nv >= 50 e Nota >= 3,5 (Shiny pode apenas em Gemas).
 * - Evolução: mantém IVs/Qualidade/Potência e garante piso de Nota (`notaAncestral + 0,1 * passos`, até 10),
 *   exigindo nível <= evolveLevel (ajustado por `aplicarTetoDeCaptura`) e 1 Pedra por passo evolutivo.
 * - Curva de XP até Nv 1000: `xpTotal(L) = round((50 / 3) * (L^3 - 6*L^2 + 17*L - 12))` (16.566.949.800 XP).
 * - SEM INVENÇÃO DE DADOS: sem histórico real de vendas (`market.historicoGlobal`) e cotação de pedras
 *   (`market.itens`), não fabrica preço de revenda nem autoriza compra automática.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./evaluator'), require('./house-seller'));
  } else {
    root.PokeIdleFlipPlanner = factory(root.PokeIdleEvaluator, root.PokeIdleHouseSeller);
  }
}(typeof self !== 'undefined' ? self : this, function (evaluator, houseSeller) {
  'use strict';

  const DIA_MS = 86_400_000;
  const HORA_MS = 3_600_000;
  const TAXA_GOLD = 0.15;
  const TAXA_DIARIA_PADRAO = 100_000;
  const MERCADO_MIN_NOTA = 3.5;
  const MERCADO_MIN_NIVEL = 50;

  // Coeficientes empíricos de nota e nível (consistentes com Radar de Mercado)
  const B_NOTA_PADRAO = 0.85;
  const B_NIVEL_PADRAO = 0.09;
  const MAX_AJUSTE_NOTA = 2.1;
  const MIN_AJUSTE_NOTA = 0.42;
  const MAX_AJUSTE_NIVEL = 1.25;

  // Fórmula de Nota (shared/nota-pokemon.mjs + shared/linhagem-nota.mjs)
  const EXPO_QUAL = { hp: 0.95, atk: 0.8, def: 0.8, spAtk: 0.8, spDef: 0.8, speed: 0.95 };
  const STAT_KEYS = ['hp', 'atk', 'def', 'spAtk', 'spDef', 'speed'];
  const BONUS_POT = [0, 0.05, 0.1, 0.25, 1];
  const REF_BASES = { hp: 80, atk: 80, def: 80, spAtk: 80, spDef: 80, speed: 80 };
  const GANHO_MIN_EVOLUCAO = 0.1;

  // Famílias solicitadas inicialmente + candidatas de alta liquidez/spread observadas
  const DEFAULT_WATCH_FINAL_IDS = Object.freeze([
    248, // Tyranitar (pedido)
    448, // Lucario (pedido)
    445, // Garchomp (pedido)
    154, // Meganium (pedido)
    254, // Sceptile (pedido)
    464, // Rhyperior (Rhydon -> Rhyperior: 1 Earth Stone, spread alto)
    466, // Electivire (Electabuzz -> Electivire: 1 Thunder Stone)
    979, // Annihilape (Primeape -> Annihilape: 1 Punch Stone)
    260, // Swampert
    471, // Glaceon (Eevee -> Glaceon: 1 Ice Stone, alta liquidez Coins)
    6,   // Charizard
    94,  // Gengar
    149, // Dragonite
    130, // Gyarados
    282, // Gardevoir
    376, // Metagross
    462, // Magnezone
    3,   // Venusaur
    9,   // Blastoise
    460, // Abomasnow
    208, // Steelix
    65,  // Alakazam
    212, // Scizor
    373, // Salamence
    392, // Infernape
    257, // Blaziken
    635, // Hydreigon
    637, // Volcarona
    700, // Sylveon
    475, // Gallade (Ralts/Kirlia -> 1 Enigma Stone, spread alto)
    36,  // Clefable (alta liquidez Coins)
    26,  // Raichu (alta liquidez Coins)
    197, // Umbreon (Eevee -> 1 Darkness Stone)
    196, // Espeon (Eevee -> 1 Enigma Stone)
    134, // Vaporeon (Eevee -> 1 Water Stone)
    135, // Jolteon (Eevee -> 1 Thunder Stone)
    473, // Mamoswine
    468, // Togekiss
    467, // Magmortar
    350, // Milotic
    306, // Aggron
    407, // Roserade
  ]);

  const REQUESTED_FINAL_IDS = Object.freeze([248, 448, 445, 154, 254]);

  const DEFAULT_FLIP_CONFIG = Object.freeze({
    pollEnabled: true,
    autoBuyEnabled: false,
    moeda: 'gold', // padrão seguro em Gold (Coins); não gasta Gemas sem autorização
    minNota: 3.7,
    notaMode: 'purchase', // 'purchase' = nota >= minNota já na compra; 'evolved' = aceita >= 3.5 se bater minNota após evoluir
    allowP5: false,
    allowShiny: false,
    allowFinalLowLevel: true, // aceita forma final em nível baixo (< maxBuyLevel) se margem compensar
    maxBuyLevel: 650, // não compra quem já está praticamente no Nv 1000 para "upar até 1000"
    targetLevel: 1000,
    listingDays: 10,
    dailyFeeGold: TAXA_DIARIA_PADRAO,
    maxBuyPriceGold: 40_000_000,
    dailyBudgetGold: 120_000_000,
    maxDailyBuys: 3,
    reserveMinGold: 20_000_000,
    maxFlipStock: 3, // máx de Pokémon Flip parados/upando/listados na fila
    minDiscountPct: 15, // desconto mínimo real (%) vs referência confiável de mercado p/ classificar achadinho
    minNetProfitGold: 25_000_000,
    minRoiPct: 35,
    minSalesPerDay: 1.0,
    maxExpectedSellDays: 7,
    maxSpreadRatio: 3.2,
    houseRarity: 'comum',
    huntXpPerHour: 1_200_000_000,
    slotCostPerHourGold: 0,
    useBagStonesCostMode: 'market', // 'market' = custo econômico real de reposição; 'cash' = apenas pedras faltantes
    allowRetainedSnipe: true,
    watchFinalIds: [...DEFAULT_WATCH_FINAL_IDS],
    blockedFinalIds: [],
  });

  function clamp(v, a, b) {
    const n = Number(v);
    if (!Number.isFinite(n)) return a;
    return Math.min(b, Math.max(a, n));
  }

  function clampInt(v, a, b, fb) {
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n)) return fb;
    return Math.min(b, Math.max(a, n));
  }

  function normalizarTexto(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function ehOutlandSpeciesId(sid) {
    const n = Number(sid);
    return Number.isFinite(n) && ((n >= 2001 && n < 3000) || (n >= 10501 && n < 10548) || (n >= 13000 && n < 14000));
  }

  function normalizarConfigFlip(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const watch = Array.isArray(src.watchFinalIds) && src.watchFinalIds.length
      ? [...new Set(src.watchFinalIds.map((x) => Math.floor(Number(x))).filter((x) => x > 0))]
      : [...DEFAULT_WATCH_FINAL_IDS];
    for (const reqId of REQUESTED_FINAL_IDS) {
      if (!watch.includes(reqId)) watch.push(reqId);
    }
    const blocked = Array.isArray(src.blockedFinalIds)
      ? [...new Set(src.blockedFinalIds.map((x) => Math.floor(Number(x))).filter((x) => x > 0))]
      : [];
    return {
      pollEnabled: src.pollEnabled !== false,
      autoBuyEnabled: !!src.autoBuyEnabled,
      moeda: src.moeda === 'orb' ? 'orb' : 'gold',
      minNota: clamp(src.minNota == null ? DEFAULT_FLIP_CONFIG.minNota : src.minNota, 3.5, 9.9),
      notaMode: src.notaMode === 'evolved' ? 'evolved' : 'purchase',
      allowP5: !!src.allowP5,
      allowShiny: !!src.allowShiny,
      allowFinalLowLevel: src.allowFinalLowLevel !== false,
      maxBuyLevel: clampInt(src.maxBuyLevel, 100, 950, DEFAULT_FLIP_CONFIG.maxBuyLevel),
      targetLevel: clampInt(src.targetLevel, 100, 99999, DEFAULT_FLIP_CONFIG.targetLevel),
      listingDays: clampInt(src.listingDays, 1, 30, DEFAULT_FLIP_CONFIG.listingDays),
      dailyFeeGold: clampInt(src.dailyFeeGold, 0, 5_000_000, DEFAULT_FLIP_CONFIG.dailyFeeGold),
      maxBuyPriceGold: clampInt(src.maxBuyPriceGold, 100_000, 50_000_000_000, DEFAULT_FLIP_CONFIG.maxBuyPriceGold),
      dailyBudgetGold: clampInt(src.dailyBudgetGold, 100_000, 500_000_000_000, DEFAULT_FLIP_CONFIG.dailyBudgetGold),
      maxDailyBuys: clampInt(src.maxDailyBuys, 1, 50, DEFAULT_FLIP_CONFIG.maxDailyBuys),
      reserveMinGold: clampInt(src.reserveMinGold, 0, 50_000_000_000, DEFAULT_FLIP_CONFIG.reserveMinGold),
      maxFlipStock: clampInt(src.maxFlipStock, 1, 30, DEFAULT_FLIP_CONFIG.maxFlipStock),
      minDiscountPct: clamp(src.minDiscountPct == null ? DEFAULT_FLIP_CONFIG.minDiscountPct : src.minDiscountPct, 0, 85),
      minNetProfitGold: clampInt(src.minNetProfitGold, 0, 50_000_000_000, DEFAULT_FLIP_CONFIG.minNetProfitGold),
      minRoiPct: clamp(src.minRoiPct == null ? DEFAULT_FLIP_CONFIG.minRoiPct : src.minRoiPct, 0, 1000),
      minSalesPerDay: clamp(src.minSalesPerDay == null ? DEFAULT_FLIP_CONFIG.minSalesPerDay : src.minSalesPerDay, 0, 100),
      maxExpectedSellDays: clamp(src.maxExpectedSellDays == null ? DEFAULT_FLIP_CONFIG.maxExpectedSellDays : src.maxExpectedSellDays, 0.5, 60),
      maxSpreadRatio: clamp(src.maxSpreadRatio == null ? DEFAULT_FLIP_CONFIG.maxSpreadRatio : src.maxSpreadRatio, 1.2, 20),
      houseRarity: ['comum', 'incomum', 'rara', 'mitica', 'lendaria'].includes(src.houseRarity) ? src.houseRarity : 'comum',
      huntXpPerHour: Math.max(0, Math.round(Number(src.huntXpPerHour ?? DEFAULT_FLIP_CONFIG.huntXpPerHour) || 0)),
      slotCostPerHourGold: Math.max(0, Math.round(Number(src.slotCostPerHourGold) || 0)),
      useBagStonesCostMode: src.useBagStonesCostMode === 'cash' ? 'cash' : 'market',
      allowRetainedSnipe: src.allowRetainedSnipe !== false,
      watchFinalIds: watch,
      blockedFinalIds: blocked,
    };
  }

  // ---- Nota exata de PokeIdle (`shared/nota-pokemon.mjs` + `linhagem-nota.mjs`) -----------------

  function ivsDeSoma(soma) {
    const s = Math.round(clamp(soma || 6, 6, 192));
    const m = Math.floor(s / 6);
    const r = s - m * 6;
    const out = {};
    for (let i = 0; i < 6; i++) out[STAT_KEYS[i]] = m + (i < r ? 1 : 0);
    return out;
  }

  function resolverPotenciaNum(pot) {
    if (typeof pot === 'number' && Number.isFinite(pot)) return clampInt(pot, 1, 5, 1);
    const m = String(pot || '').trim().toUpperCase().match(/^P?([1-5])$/);
    return m ? Number(m[1]) : 1;
  }

  function basesDeEspecie(sp, refino = null) {
    const b = sp || REF_BASES;
    const r = refino && typeof refino === 'object' ? refino : {};
    return {
      hp: (Number(b.hp ?? b.baseHp) || 80) + (Number(r.hp) || 0),
      atk: (Number(b.atk ?? b.baseAtk) || 80) + (Number(r.atk) || 0),
      def: (Number(b.def ?? b.baseDef) || 80) + (Number(r.def) || 0),
      spAtk: (Number(b.spAtk ?? b.baseSpAtk) || 80) + (Number(r.spAtk) || 0),
      spDef: (Number(b.spDef ?? b.baseSpDef) || 80) + (Number(r.spDef) || 0),
      speed: Number(b.speed ?? b.baseSpeed) || 80,
    };
  }

  function somaStatsNascimento({ ivs, ivSum, qualidade, potencia, shiny, bases }) {
    const rIvs = ivs && typeof ivs === 'object' ? ivs : ivsDeSoma(ivSum ?? 6);
    const q = clamp(qualidade || 1, 0.8, 1.8);
    const p = clampInt(potencia, 1, 5, 1);
    const mult = (1 + (BONUS_POT[p - 1] ?? 0)) * (shiny ? 3 : 1);
    let total = 0;
    for (const k of STAT_KEYS) {
      const ivVal = k === 'speed' ? Number(rIvs.speed ?? rIvs.spd ?? rIvs.spe ?? 1) : Number(rIvs[k] ?? 1);
      total += Math.round((bases[k] + 2 * clamp(ivVal, 1, 32)) * (q ** EXPO_QUAL[k]) * mult);
    }
    return total;
  }

  const REF_MIN = somaStatsNascimento({ ivSum: 6, qualidade: 0.8, potencia: 1, shiny: false, bases: REF_BASES });
  const REF_MAX = somaStatsNascimento({ ivSum: 192, qualidade: 1.8, potencia: 5, shiny: true, bases: REF_BASES });

  function scoreForcaRef(soma) {
    const s = clamp(soma, REF_MIN, REF_MAX);
    const lo = Math.log(Math.max(1, REF_MIN));
    const hi = Math.log(Math.max(REF_MIN + 1, REF_MAX));
    return clamp((Math.log(Math.max(1, s)) - lo) / (hi - lo), 0, 1);
  }

  function notaDiretaNaEspecie(pk, sp) {
    if (!pk) return null;
    const ivs = pk.ivs && !Array.isArray(pk.ivs) ? pk.ivs : null;
    const ivSum = Number(pk.iv ?? pk.ivTotal ?? (ivs ? STAT_KEYS.reduce((s, k) => s + (Number(ivs[k]) || 0), 0) : 0));
    if (!ivs && (!Number.isFinite(ivSum) || ivSum <= 0)) return null;
    const basesLim = basesDeEspecie(sp, null);
    const basesComRef = basesDeEspecie(sp, pk.refino);
    const pot = resolverPotenciaNum(pk.potencia ?? pk.pot);
    const qualRaw = Number(pk.quality ?? pk.qualidade) || 1;
    const qual = qualRaw > 10 ? qualRaw / 1000 : qualRaw;
    const shiny = !!pk.shiny;

    const sMin = scoreForcaRef(somaStatsNascimento({ ivSum: 6, qualidade: 0.8, potencia: 1, shiny: false, bases: basesLim }));
    const sMax = scoreForcaRef(somaStatsNascimento({ ivSum: 192, qualidade: 1.8, potencia: 5, shiny: true, bases: basesLim }));
    if (sMax <= sMin) return 0;
    const sAtual = clamp(scoreForcaRef(somaStatsNascimento({ ivs, ivSum, qualidade: qual, potencia: pot, shiny, bases: basesComRef })), sMin, sMax);
    return Math.round(((10 * (sAtual - sMin)) / (sMax - sMin)) * 1000) / 1000;
  }

  function ancestraisComDistancia(speciesId, flipCatalog) {
    const ancestorsMap = flipCatalog?.ancestors || {};
    const out = [];
    const seen = new Set([Number(speciesId)]);
    let layer = Array.isArray(ancestorsMap[speciesId] || ancestorsMap[String(speciesId)])
      ? [...(ancestorsMap[speciesId] || ancestorsMap[String(speciesId)])]
      : [];
    for (let passos = 1; passos <= 6 && layer.length; passos++) {
      const nextLayer = [];
      for (const id of layer) {
        const numId = Number(id);
        if (!numId || seen.has(numId)) continue;
        seen.add(numId);
        out.push({ id: numId, passos });
        const parents = ancestorsMap[numId] || ancestorsMap[String(numId)] || [];
        for (const p of parents) nextLayer.push(p);
      }
      layer = nextLayer;
    }
    return out;
  }

  function notaDePokemonExata(pk, speciesIdOverride, pokedexMap, flipCatalog) {
    if (!pk || typeof pk !== 'object') return null;
    const sid = Number(speciesIdOverride || pk.speciesId || 0);
    const sp = pokedexMap?.[sid] || pokedexMap?.[String(sid)] || null;
    if (Number.isFinite(Number(pk.nota)) && (!speciesIdOverride || Number(speciesIdOverride) === Number(pk.speciesId))) {
      return Math.round(Number(pk.nota) * 1000) / 1000;
    }
    let nota = notaDiretaNaEspecie(pk, sp);
    if (nota == null) {
      return Number.isFinite(Number(pk.nota)) ? Math.round(Number(pk.nota) * 1000) / 1000 : null;
    }
    for (const anc of ancestraisComDistancia(sid, flipCatalog)) {
      const spAnc = pokedexMap?.[anc.id] || pokedexMap?.[String(anc.id)] || null;
      if (!spAnc) continue;
      const notaAnc = notaDiretaNaEspecie(pk, spAnc);
      if (notaAnc != null) {
        const piso = Math.min(10, notaAnc + anc.passos * GANHO_MIN_EVOLUCAO);
        if (piso > nota) nota = piso;
      }
    }
    return Math.round(nota * 1000) / 1000;
  }

  function calcularNotaPosEvolucao(pk, fromSpeciesId, toSpeciesId, stepsCount, pokedexMap, flipCatalog) {
    const notaAtual = notaDePokemonExata(pk, fromSpeciesId, pokedexMap, flipCatalog);
    const notaDestino = notaDePokemonExata(pk, toSpeciesId, pokedexMap, flipCatalog);
    if (notaAtual == null && notaDestino == null) return null;
    const piso = notaAtual != null ? Math.min(10, notaAtual + Math.max(0, stepsCount) * GANHO_MIN_EVOLUCAO) : 0;
    const best = Math.max(notaDestino ?? 0, piso);
    return Math.round(best * 1000) / 1000;
  }

  // ---- Caminhos Evolutivos & Pedras -------------------------------------------------------------

  function listarCaminhosParaFinal(startSpeciesId, flipCatalog, { isShiny = false, targetLevel = 1000 } = {}) {
    const edgesMap = flipCatalog?.edges || {};
    const sid = Number(startSpeciesId) || 0;
    if (!sid || ehOutlandSpeciesId(sid)) return [];

    const results = [];
    const dfs = (curId, steps, visited) => {
      const outEdges = edgesMap[curId] || edgesMap[String(curId)] || [];
      if (!outEdges.length) {
        results.push({
          fromSpeciesId: sid,
          finalSpeciesId: curId,
          stepsCount: steps.length,
          maxEvoLevelNeeded: steps.reduce((m, s) => Math.max(m, s.level || 0), 0),
          steps: steps.map((s) => ({ ...s })),
        });
        return;
      }
      for (const e of outEdges) {
        const toId = Number(e.toId);
        if (!toId || visited.has(toId) || ehOutlandSpeciesId(toId)) continue;
        if (Number(e.level) > targetLevel) continue; // inatingível antes do nível alvo (ex: formas regionais Nv 34k+)
        const nextVisited = new Set(visited);
        nextVisited.add(toId);
        dfs(toId, [
          ...steps,
          {
            fromId: curId,
            toId,
            toName: e.toName,
            level: Number(e.level) || 1,
            stoneId: isShiny ? Number(e.shinyStoneId) : Number(e.stoneId),
            stoneName: isShiny ? String(e.shinyStoneName) : String(e.stoneName),
          },
        ], nextVisited);
      }
    };

    dfs(sid, [], new Set([sid]));
    return results;
  }

  function resolverEntradasParaFinal(finalSpeciesId, flipCatalog, pokedexMap) {
    const fid = Number(finalSpeciesId);
    const ancIds = new Set([fid]);
    for (const a of ancestraisComDistancia(fid, flipCatalog)) ancIds.add(a.id);
    const entriesByName = new Map();
    for (const srcId of [...ancIds].sort((a, b) => a - b)) {
      if (ehOutlandSpeciesId(srcId)) continue;
      const paths = listarCaminhosParaFinal(srcId, flipCatalog, { isShiny: false, targetLevel: 1000 })
        .filter((p) => p.finalSpeciesId === fid);
      if (!paths.length) continue;
      paths.sort((a, b) => a.stepsCount - b.stepsCount);
      const bestPath = paths[0];
      const sp = pokedexMap?.[srcId] || pokedexMap?.[String(srcId)] || null;
      const name = sp?.name || `#${srcId}`;
      const nameKey = normalizarTexto(name);
      if (entriesByName.has(nameKey)) continue; // ignora clones >=13000 (ex: 13252 Treecko, 13447 Riolu)
      entriesByName.set(nameKey, {
        speciesId: srcId,
        name,
        stepsCount: bestPath.stepsCount,
        maxEvoLevelNeeded: bestPath.maxEvoLevelNeeded,
        steps: bestPath.steps,
      });
    }
    return [...entriesByName.values()].sort((a, b) => b.stepsCount - a.stepsCount || a.speciesId - b.speciesId);
  }

  function agregarPedras(steps) {
    const map = new Map();
    for (const s of steps || []) {
      const id = Number(s.stoneId) || 0;
      const name = String(s.stoneName || `Pedra #${id}`);
      const prev = map.get(id) || { itemId: id, name, count: 0 };
      prev.count++;
      map.set(id, prev);
    }
    return [...map.values()];
  }

  function calcularCustoPedras(steps, itemPrices = {}, bagItems = {}, mode = 'market') {
    const stonesNeeded = agregarPedras(steps);
    let opportunityCostGold = 0;
    let cashOutlayGold = 0;
    let totalBagOwned = 0;
    let totalRequired = 0;
    let missingCount = 0;
    const missingPrices = [];

    const breakdown = stonesNeeded.map((st) => {
      const pInfo = itemPrices?.[st.itemId] || itemPrices?.[String(st.itemId)] || null;
      const unitGold = positivo(pInfo?.refGold) ?? positivo(pInfo?.mediaGold) ?? positivo(pInfo?.minGold);
      const owned = Math.max(0, Math.floor(Number(bagItems?.[st.itemId] ?? bagItems?.[String(st.itemId)] ?? 0)));
      const usedFromBag = Math.min(st.count, owned);
      const missingToBuy = Math.max(0, st.count - owned);

      totalRequired += st.count;
      totalBagOwned += usedFromBag;
      missingCount += missingToBuy;

      if (unitGold != null) {
        opportunityCostGold += unitGold * st.count;
        cashOutlayGold += unitGold * missingToBuy;
      } else {
        missingPrices.push(st.name);
      }

      return {
        ...st,
        unitGold,
        ownedInBag: owned,
        missingToBuy,
        subtotalMarketGold: unitGold != null ? unitGold * st.count : null,
        subtotalCashGold: unitGold != null ? unitGold * missingToBuy : null,
      };
    });

    const needsPriceForEffective = mode === 'cash'
      ? breakdown.some((b) => b.missingToBuy > 0 && b.unitGold == null)
      : missingPrices.length > 0;

    const effectiveCostGold = needsPriceForEffective
      ? null
      : (mode === 'cash' ? cashOutlayGold : opportunityCostGold);

    return {
      stonesNeeded: breakdown,
      totalRequired,
      totalBagOwned,
      missingCount,
      opportunityCostGold: missingPrices.length ? null : Math.round(opportunityCostGold),
      cashOutlayGold: breakdown.some((b) => b.missingToBuy > 0 && b.unitGold == null) ? null : Math.round(cashOutlayGold),
      effectiveCostGold: effectiveCostGold != null ? Math.round(effectiveCostGold) : null,
      hasAllPriceData: !needsPriceForEffective,
      missingPrices,
    };
  }

  function positivo(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  // ---- Impostos, Taxas e Custos de Treino -------------------------------------------------------

  function taxaVendaMercado(grossPrice, moeda = 'gold') {
    const total = Math.max(0, Math.floor(Number(grossPrice) || 0));
    if (total <= 0) return 0;
    if (moeda === 'orb') {
      // Exact faixas from shared/taxa-mercado.mjs (13% <=500, 10% <=5000, 7.5% >5000)
      const bp = 1300 * Math.min(total, 500)
        + 1000 * Math.max(0, Math.min(total, 5000) - 500)
        + 750 * Math.max(0, total - 5000);
      return Math.min(total, Math.ceil(bp / 10000));
    }
    return Math.round(total * TAXA_GOLD);
  }

  function liquidoVendaMercado(grossPrice, moeda = 'gold') {
    const total = Math.max(0, Math.floor(Number(grossPrice) || 0));
    return Math.max(0, total - taxaVendaMercado(total, moeda));
  }

  function calcularMetricasTreino({
    currentLevel = 1,
    currentXp = null,
    targetLevel = 1000,
    huntXpPerHour = 0,
    houseRarity = 'comum',
    slotCostPerHourGold = 0,
  } = {}) {
    const calc = houseSeller.calcularTempoParaNivel({
      currentLevel,
      currentXp,
      targetLevel,
      huntXpPerHour,
      houseRarity,
      startPrice: 0,
    });
    const hours = calc.hoursRemaining;
    const extraCostGold = (hours != null && slotCostPerHourGold > 0)
      ? Math.round(hours * Number(slotCostPerHourGold))
      : 0;
    return {
      xpRemaining: calc.xpRemaining,
      hoursToTarget: hours != null ? Math.round(hours * 10) / 10 : null,
      daysToTarget: hours != null ? Math.round((hours / 24) * 100) / 100 : null,
      formattedTime: calc.hoursRemainingFormatted,
      houseXpPerHour: calc.houseXpPerHour,
      extraCostGold,
    };
  }

  // ---- Estatística de Mercado Ao Vivo (ZERO invenção de dados!) ---------------------------------

  function quantilPonderado(pares, q) {
    if (!pares.length) return null;
    const ord = [...pares].sort((a, b) => a[0] - b[0]);
    const totalW = ord.reduce((s, x) => s + x[1], 0);
    if (totalW <= 0) return ord[Math.floor(ord.length * q)][0];
    let acc = 0;
    for (const [val, w] of ord) {
      acc += w;
      if (acc >= totalW * q) return val;
    }
    return ord[ord.length - 1][0];
  }

  /**
   * Analisa vendas reais de `market.historicoGlobal` + anúncios abertos de `market.listar`
   * para estimar preço de revenda realista em `targetLevel`, liquidez real, concorrência e risco.
   */
  function analisarVendasAoVivo({
    speciesName,
    speciesId,
    moeda = 'gold',
    targetNota = 3.85,
    targetLevel = 1000,
    potencia = 1,
    shiny = false,
    allowP5 = false,
    sales = [],
    openListings = [],
    baselineRef = null,
    nowMs = Date.now(),
  }) {
    const nameNorm = normalizarTexto(speciesName);
    const sid = Number(speciesId) || 0;
    const potTarget = resolverPotenciaNum(potencia);

    // 1. Filtra estritamente as vendas reais da espécie alvo e segmento compatível
    const allSpeciesSales = (Array.isArray(sales) ? sales : []).filter((s) => {
      if (!s || s.moeda !== moeda || !(Number(s.preco) > 0)) return false;
      const matchSpecies = (sid > 0 && Number(s.speciesId) === sid) || (nameNorm && normalizarTexto(s.nome) === nameNorm);
      if (!matchSpecies) return false;
      if (Boolean(s.shiny) !== Boolean(shiny)) return false;
      return true;
    });

    const lim30 = nowMs - 30 * DIA_MS;
    const lim7 = nowMs - 7 * DIA_MS;

    const potCompat = (sPot) => {
      const p = resolverPotenciaNum(sPot);
      if (!allowP5 && potTarget < 5) return p < 5; // NUNCA deixar P5 distorcer média de P1..P4!
      if (potTarget === 5) return p === 5;
      return p < 5;
    };

    const segSales30 = allSpeciesSales.filter((s) => s.em >= lim30 && potCompat(s.potencia) && s.nota != null);
    const segSalesHighNota = segSales30.filter((s) => s.nota >= 3.5);
    const highLvMin = Math.max(850, Math.round(targetLevel * 0.9));
    const lvHighSales = segSalesHighNota.filter((s) => (Number(s.level) || 1) >= highLvMin);

    // Concorrência aberta atual no mercado na mesma espécie e faixa
    const competitors = (Array.isArray(openListings) ? openListings : []).filter((l) => {
      if (!l || l.moeda !== moeda || !(Number(l.preco) > 0)) return false;
      if (l.estado && l.estado !== 'aberto' && !/ret/i.test(String(l.estado))) return false;
      const matchSpecies = (sid > 0 && Number(l.speciesId) === sid) || (nameNorm && normalizarTexto(l.nome) === nameNorm);
      if (!matchSpecies) return false;
      if (Boolean(l.shiny) !== Boolean(shiny)) return false;
      if (!potCompat(l.potencia)) return false;
      if (l.nota != null && Number(l.nota) < 3.5) return false;
      return (Number(l.level) || 1) >= highLvMin;
    }).sort((a, b) => a.preco - b.preco);

    const competitorFloor = competitors.length ? Number(competitors[0].preco) : null;
    const competitorCount = competitors.length;

    // 2. Liquidez real (vendas/dia considerando span real das vendas capturadas no histórico!)
    let salesPerDay = null;
    if (segSales30.length >= 2) {
      const oldestEm = segSales30.reduce((m, s) => Math.min(m, s.em), nowMs);
      const newestEm = segSales30.reduce((m, s) => Math.max(m, s.em), oldestEm);
      // Se existem >= 20 vendas dentro de poucos dias (ex: página 0 de 30 vendas durou 1.5 dias), usa o span real até agora!
      const rawSpanDays = Math.max(0.25, (nowMs - oldestEm) / DIA_MS);
      const effectiveDays = segSales30.length >= 20 && rawSpanDays < 20
        ? rawSpanDays
        : clamp((nowMs - Math.min(oldestEm, nowMs - Math.max(1, (newestEm - oldestEm) / DIA_MS) * DIA_MS)) / DIA_MS, 1, 30);
      salesPerDay = Math.round((segSales30.length / effectiveDays) * 100) / 100;
    } else if (segSales30.length === 1) {
      salesPerDay = 0.05;
    }

    // 3. Sem amostras suficientes ao vivo (< 3 vendas compatíveis): NÃO INVENTAR PREÇO DE REVENDA!
    if (segSalesHighNota.length < 3) {
      return {
        dataStatus: 'insufficient',
        sourceLabel: segSalesHighNota.length > 0 ? `Ao vivo parcial (${segSalesHighNota.length} venda(s))` : 'Sem vendas ao vivo',
        samples30d: segSalesHighNota.length,
        samplesLv1000: lvHighSales.length,
        samples7d: segSalesHighNota.filter((s) => s.em >= lim7).length,
        salesPerDay,
        estimatedResalePrice: null,
        p25: null,
        p50: null,
        p75: null,
        spreadRatio: null,
        trendPct: null,
        levelPremiumProof: false,
        competitorCount,
        competitorFloor,
        expectedSellDays: null,
        liquidityTier: baselineRef?.orbGrupo || null,
        baselineRef: baselineRef || null,
        riskFlags: ['insufficient_live_sales'],
      };
    }

    // 4. Estima preço ajustado para `targetNota` & `targetLevel` priorizando vendas reais Nv 900+
    const useDirectHighLv = lvHighSales.length >= 3;
    const pool = useDirectHighLv ? lvHighSales : segSalesHighNota;

    const adjustedPairs = pool.map((s) => {
      const fNota = clamp(Math.exp(B_NOTA_PADRAO * (targetNota - s.nota)), MIN_AJUSTE_NOTA, MAX_AJUSTE_NOTA);
      const srcLv = Math.max(1, Number(s.level) || 100);
      const fLv = useDirectHighLv
        ? clamp((targetLevel / srcLv) ** B_NIVEL_PADRAO, 0.90, 1.10)
        : clamp((targetLevel / srcLv) ** B_NIVEL_PADRAO, 1.0, MAX_AJUSTE_NIVEL);
      const ageDays = Math.max(0, (nowMs - s.em) / DIA_MS);
      const wNota = Math.exp(-Math.abs(targetNota - s.nota) / 0.45);
      const wAge = Math.exp(-ageDays / 10);
      const wLv = srcLv >= highLvMin ? 1.35 : 0.85;
      return [Math.round(Number(s.preco) * fNota * fLv), wNota * wAge * wLv];
    });

    const p25 = Math.round(quantilPonderado(adjustedPairs, 0.25));
    const q40 = Math.round(quantilPonderado(adjustedPairs, 0.40));
    const p50 = Math.round(quantilPonderado(adjustedPairs, 0.50));
    const p75 = Math.round(quantilPonderado(adjustedPairs, 0.75));
    const spreadRatio = p25 > 0 ? Math.round((p75 / p25) * 100) / 100 : null;

    // Tendência 7d vs 30d
    const pool7 = pool.filter((s) => s.em >= lim7);
    let trendPct = null;
    if (pool7.length >= 3 && p50 > 0) {
      const p50_7 = quantilPonderado(
        pool7.map((s) => [Math.round(Number(s.preco) * clamp(Math.exp(B_NOTA_PADRAO * (targetNota - s.nota)), MIN_AJUSTE_NOTA, MAX_AJUSTE_NOTA)), 1]),
        0.5,
      );
      if (p50_7 > 0) trendPct = Math.round(((p50_7 / p50) - 1) * 100);
    }

    // Estimativa conservadora: Q40 (entre P25 e mediana para vender rápido), limitado pelo piso dos concorrentes ativos!
    let conservativeResale = q40 || p50;
    if (competitorFloor != null && competitorFloor > 0 && competitorFloor < conservativeResale) {
      conservativeResale = Math.max(2, competitorFloor - (moeda === 'gold' ? 1_000_000 : 1));
    }

    const expectedSellDays = salesPerDay && salesPerDay > 0
      ? Math.round(((competitorCount + 1) / salesPerDay) * 10) / 10
      : null;

    const liquidityTier = salesPerDay == null ? 'C'
      : (salesPerDay >= 5 ? 'S' : (salesPerDay >= 2 ? 'A' : (salesPerDay >= 0.7 ? 'B' : 'C')));

    const riskFlags = [];
    if (!useDirectHighLv) riskFlags.push('no_lv1000_proof');
    if (segSalesHighNota.length < 6) riskFlags.push('small_sample');
    if (spreadRatio != null && spreadRatio > 2.6) riskFlags.push('high_spread');
    if (salesPerDay != null && salesPerDay < 1.0) riskFlags.push('low_liquidity');
    if (trendPct != null && trendPct <= -20) riskFlags.push('downtrend');
    if (competitorCount >= 6) riskFlags.push('high_competition');

    return {
      dataStatus: 'live',
      sourceLabel: useDirectHighLv
        ? `Ao vivo Nv900+ (${lvHighSales.length} vendas · ${segSalesHighNota.length} total)`
        : `Ao vivo (${segSalesHighNota.length} vendas · escalado p/ Nv${targetLevel})`,
      samples30d: segSalesHighNota.length,
      samplesLv1000: lvHighSales.length,
      samples7d: pool7.length,
      salesPerDay,
      estimatedResalePrice: Math.round(conservativeResale),
      p25,
      p50,
      p75,
      spreadRatio,
      trendPct,
      levelPremiumProof: useDirectHighLv,
      competitorCount,
      competitorFloor,
      expectedSellDays,
      liquidityTier,
      baselineRef: baselineRef || null,
      riskFlags,
    };
  }

  /**
   * Calcula preço máximo recomendado de compra para uma entrada (pré-evo ou final baixo)
   * garantindo >= minNetProfitGold e >= minRoiPct após evolução, treino e taxas.
   */
  function calcularPrecoMaxCompra({
    estimatedResalePrice,
    moeda = 'gold',
    stoneCostGold = 0,
    listingFeeGold = 0,
    trainingExtraCostGold = 0,
    minNetProfitGold = 25_000_000,
    minRoiPct = 35,
  }) {
    if (!(estimatedResalePrice > 0)) return null;
    const netResale = liquidoVendaMercado(estimatedResalePrice, moeda);
    if (moeda !== 'gold') {
      // Para gemas retorna em gemas descontando lucro mínimo proporcional simplificado
      const net = netResale;
      const roiDiv = 1 + Math.max(0, minRoiPct) / 100;
      return Math.max(0, Math.floor(net / roiDiv));
    }
    const fixedCosts = Math.max(0, Number(stoneCostGold) || 0)
      + Math.max(0, Number(listingFeeGold) || 0)
      + Math.max(0, Number(trainingExtraCostGold) || 0);
    const byMinProfit = netResale - fixedCosts - Math.max(0, Number(minNetProfitGold) || 0);
    const roiFactor = 1 + Math.max(0, Number(minRoiPct) || 0) / 100;
    const byMinRoi = (netResale / roiFactor) - fixedCosts;
    return Math.max(0, Math.floor(Math.min(byMinProfit, byMinRoi)));
  }

  /**
   * Gera o Ranking completo das melhores linhagens (evoluir + upar Nv 1000 + revender),
   * cobrindo os 5 alvos principais e todas as demais espécies rentáveis observadas.
   */
  function ranquearLinhagensFlip({
    pokedexMap = {},
    flipCatalog = {},
    marketCache = {},
    bagItems = {},
    config = DEFAULT_FLIP_CONFIG,
    nowMs = Date.now(),
  } = {}) {
    const cfg = normalizarConfigFlip(config);
    const targetIds = new Set(cfg.watchFinalIds);
    // Descobre automaticamente quaisquer outras espécies com vendas ao vivo >= 5 no cache
    const salesBySp = marketCache?.salesBySpecies || {};
    for (const [k, list] of Object.entries(salesBySp)) {
      const id = Number(k);
      if (id > 0 && !ehOutlandSpeciesId(id) && Array.isArray(list) && list.length >= 5) {
        const sp = pokedexMap?.[id] || pokedexMap?.[String(id)];
        if (sp && !sp.mega && (!sp.evoFinais || !sp.evoFinais.length)) targetIds.add(id);
      }
    }

    const blockedSet = new Set(cfg.blockedFinalIds);
    const baseTrain = calcularMetricasTreino({
      currentLevel: 80,
      targetLevel: cfg.targetLevel,
      huntXpPerHour: cfg.huntXpPerHour,
      houseRarity: cfg.houseRarity,
      slotCostPerHourGold: cfg.slotCostPerHourGold,
    });
    const listingFeeGold = cfg.listingDays * cfg.dailyFeeGold;
    const itemPrices = marketCache?.itemPrices || {};
    const rows = [];

    for (const fid of targetIds) {
      if (blockedSet.has(fid)) continue;
      const finSp = pokedexMap?.[fid] || pokedexMap?.[String(fid)];
      if (!finSp || finSp.outland || finSp.mega) continue;

      const entries = resolverEntradasParaFinal(fid, flipCatalog, pokedexMap);
      if (!entries.length) continue;

      const baselineRef = flipCatalog?.baselineRef?.[fid] || flipCatalog?.baselineRef?.[String(fid)] || null;
      const mkt = analisarVendasAoVivo({
        speciesName: finSp.name,
        speciesId: fid,
        moeda: cfg.moeda,
        targetNota: Math.max(cfg.minNota, 3.85),
        targetLevel: cfg.targetLevel,
        potencia: 1,
        shiny: cfg.allowShiny,
        allowP5: cfg.allowP5,
        sales: marketCache?.salesBySpecies?.[fid] || marketCache?.salesBySpecies?.[String(fid)] || [],
        openListings: marketCache?.listingsBySpecies?.[fid] || marketCache?.listingsBySpecies?.[String(fid)] || [],
        baselineRef,
        nowMs,
      });

      const entryStages = entries.map((en) => {
        const stones = calcularCustoPedras(en.steps, itemPrices, bagItems, cfg.useBagStonesCostMode);
        const stageMaxBuy = (mkt.estimatedResalePrice != null && stones.hasAllPriceData)
          ? calcularPrecoMaxCompra({
            estimatedResalePrice: mkt.estimatedResalePrice,
            moeda: cfg.moeda,
            stoneCostGold: stones.effectiveCostGold || 0,
            listingFeeGold,
            trainingExtraCostGold: baseTrain.extraCostGold,
            minNetProfitGold: cfg.minNetProfitGold,
            minRoiPct: cfg.minRoiPct,
          })
          : null;
        const totalCostAtMaxBuy = stageMaxBuy != null
          ? stageMaxBuy + (stones.effectiveCostGold || 0) + listingFeeGold + baseTrain.extraCostGold
          : null;
        const netAtMaxBuy = (mkt.estimatedResalePrice != null && totalCostAtMaxBuy != null)
          ? liquidoVendaMercado(mkt.estimatedResalePrice, cfg.moeda) - totalCostAtMaxBuy
          : null;

        // Verifica menor oferta aberta ao vivo nessa etapa de entrada (se escaneada)
        const stageOpen = (marketCache?.listingsBySpecies?.[en.speciesId] || marketCache?.listingsBySpecies?.[String(en.speciesId)] || [])
          .filter((l) => l && l.moeda === cfg.moeda && !l.shiny && (!cfg.allowP5 ? resolverPotenciaNum(l.potencia) < 5 : true) && (l.nota == null || l.nota >= (cfg.notaMode === 'evolved' ? 3.5 : cfg.minNota)))
          .sort((a, b) => a.preco - b.preco);
        const cheapestLive = stageOpen[0] ? Number(stageOpen[0].preco) : null;
        const cheapestProfit = (cheapestLive != null && mkt.estimatedResalePrice != null && stones.hasAllPriceData)
          ? liquidoVendaMercado(mkt.estimatedResalePrice, cfg.moeda) - cheapestLive - (stones.effectiveCostGold || 0) - listingFeeGold - baseTrain.extraCostGold
          : null;

        return {
          speciesId: en.speciesId,
          name: en.name,
          stepsCount: en.stepsCount,
          maxEvoLevelNeeded: en.maxEvoLevelNeeded,
          stones,
          maxBuyPriceGold: stageMaxBuy,
          totalCostAtMaxBuy,
          netProfitAtMaxBuy: netAtMaxBuy,
          cheapestOpenListingGold: cheapestLive,
          profitAtCheapestOpenGold: cheapestProfit,
        };
      });

      // Melhor etapa de entrada para ranqueamento da família (ou pré-evolução padrão)
      const bestEntry = entryStages.find((e) => e.profitAtCheapestOpenGold != null && e.profitAtCheapestOpenGold > 0)
        || entryStages[0];

      const bestStageCost = bestEntry?.totalCostAtMaxBuy ?? null;
      const estimatedNet = mkt.estimatedResalePrice != null && bestEntry?.stones?.hasAllPriceData
        ? liquidoVendaMercado(mkt.estimatedResalePrice, cfg.moeda) - (bestEntry.stones.effectiveCostGold || 0) - listingFeeGold - baseTrain.extraCostGold - (bestEntry.cheapestOpenListingGold ?? bestEntry.maxBuyPriceGold ?? 0)
        : bestEntry?.netProfitAtMaxBuy ?? null;

      const totalCycleDays = (baseTrain.daysToTarget != null && mkt.expectedSellDays != null)
        ? Math.round((baseTrain.daysToTarget + mkt.expectedSellDays) * 10) / 10
        : null;

      const profitPerDay = (estimatedNet != null && totalCycleDays != null && totalCycleDays > 0)
        ? Math.round(estimatedNet / totalCycleDays)
        : null;

      const riskFlags = [...mkt.riskFlags];
      if (bestEntry && !bestEntry.stones.hasAllPriceData) riskFlags.push('missing_stone_price');
      const riskLevel = riskFlags.includes('insufficient_live_sales') || riskFlags.includes('missing_stone_price')
        ? 'sem_dados'
        : (riskFlags.length >= 3 || riskFlags.includes('low_liquidity') || riskFlags.includes('downtrend') ? 'alto' : (riskFlags.length >= 1 ? 'medio' : 'baixo'));

      // Score de prioridade: equilibra Lucro/dia × Liquidez × Confiança vs Risco
      let rankScore = 0;
      if (mkt.dataStatus === 'live' && bestEntry?.maxBuyPriceGold > 0) {
        const profitFactor = Math.max(0, (bestEntry.profitAtCheapestOpenGold ?? cfg.minNetProfitGold) / 1e6);
        const liqFactor = Math.min(3, Math.sqrt(Math.max(0.1, mkt.salesPerDay || 0.2)));
        const riskPenalty = riskLevel === 'baixo' ? 1.0 : (riskLevel === 'medio' ? 0.8 : 0.45);
        rankScore = Math.round(profitFactor * liqFactor * riskPenalty * 10);
      }

      rows.push({
        finalSpeciesId: fid,
        finalName: finSp.name,
        requestedPriority: REQUESTED_FINAL_IDS.includes(fid),
        bst: finSp.bst || 0,
        tipos: [finSp.t1, finSp.t2].filter(Boolean),
        dataStatus: mkt.dataStatus,
        sourceLabel: mkt.sourceLabel,
        salesPerDay: mkt.salesPerDay,
        samples30d: mkt.samples30d,
        samplesLv1000: mkt.samplesLv1000,
        liquidityTier: mkt.liquidityTier,
        competitorCount: mkt.competitorCount,
        competitorFloor: mkt.competitorFloor,
        estimatedResalePrice: mkt.estimatedResalePrice,
        netAfterTaxResale: mkt.estimatedResalePrice != null ? liquidoVendaMercado(mkt.estimatedResalePrice, cfg.moeda) : null,
        listingFeeGold,
        trainingHours: baseTrain.hoursToTarget,
        trainingDays: baseTrain.daysToTarget,
        expectedSellDays: mkt.expectedSellDays,
        totalCycleDays,
        profitPerDay,
        maxBuyPriceGold: bestEntry?.maxBuyPriceGold ?? null,
        bestEntryName: bestEntry?.name || finSp.name,
        bestEntryTotalCost: bestStageCost,
        bestEntryNetProfit: bestEntry?.profitAtCheapestOpenGold ?? bestEntry?.netProfitAtMaxBuy ?? null,
        entries: entryStages,
        baselineRef,
        riskLevel,
        riskFlags,
        rankScore,
      });
    }

    rows.sort((a, b) => {
      if ((a.dataStatus === 'live') !== (b.dataStatus === 'live')) return a.dataStatus === 'live' ? -1 : 1;
      if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
      const bHist = (b.baselineRef?.coinsV30 || 0) * Math.log10(Math.max(10, (b.baselineRef?.coinsMed || 10e6) / 1e6));
      const aHist = (a.baselineRef?.coinsV30 || 0) * Math.log10(Math.max(10, (a.baselineRef?.coinsMed || 10e6) / 1e6));
      return bHist - aHist;
    });

    return rows;
  }

  /**
   * Compara o preço pedido de um anúncio contra vendas reais da MESMA espécie e anúncios abertos
   * semelhantes (excluindo o próprio anúncio), detectando descontos reais ("achadinhos") sem inventar.
   */
  function avaliarReferenciaAchadinho({
    anuncioId = 0,
    preco = 0,
    speciesId = 0,
    speciesName = '',
    moeda = 'gold',
    nota = null,
    level = 1,
    potencia = 1,
    shiny = false,
    allowP5 = false,
    sameSpeciesSales = [],
    sameSpeciesOpenListings = [],
    nowMs = Date.now(),
  }) {
    const buyPrice = Number(preco) || 0;
    if (buyPrice <= 0) {
      return { refSource: 'none', refPrice: null, salesMed: null, peersMed: null, peersFloor: null, discountPct: null, savingsGold: null, sampleCount: 0 };
    }
    const sid = Number(speciesId) || 0;
    const nameNorm = normalizarTexto(speciesName);
    const potTarget = resolverPotenciaNum(potencia);
    const lim30 = nowMs - 30 * DIA_MS;
    const potOk = (p) => {
      const pn = resolverPotenciaNum(p);
      if (!allowP5 && potTarget < 5) return pn < 5;
      if (potTarget === 5) return pn === 5;
      return pn < 5;
    };

    const salesPool = (Array.isArray(sameSpeciesSales) ? sameSpeciesSales : []).filter((s) => {
      if (!s || s.moeda !== moeda || !(Number(s.preco) > 0) || s.em < lim30) return false;
      const matchSp = (sid > 0 && Number(s.speciesId) === sid) || (nameNorm && normalizarTexto(s.nome) === nameNorm);
      if (!matchSp || Boolean(s.shiny) !== Boolean(shiny) || !potOk(s.potencia)) return false;
      if (nota != null && s.nota != null && Math.abs(s.nota - nota) > 0.75) return false;
      return true;
    });

    let salesMed = null;
    if (salesPool.length >= 3) {
      const pairs = salesPool.map((s) => {
        const fNota = (nota != null && s.nota != null) ? clamp(Math.exp(B_NOTA_PADRAO * (nota - s.nota)), MIN_AJUSTE_NOTA, MAX_AJUSTE_NOTA) : 1;
        const srcLv = Math.max(1, Number(s.level) || 1);
        const fLv = clamp((Math.max(1, level) / srcLv) ** B_NIVEL_PADRAO, 0.75, 1.35);
        const ageDays = Math.max(0, (nowMs - s.em) / DIA_MS);
        return [Math.round(Number(s.preco) * fNota * fLv), Math.exp(-ageDays / 12)];
      });
      salesMed = Math.round(quantilPonderado(pairs, 0.50));
    }

    const peerPool = (Array.isArray(sameSpeciesOpenListings) ? sameSpeciesOpenListings : []).filter((l) => {
      if (!l || l.moeda !== moeda || !(Number(l.preco) > 0)) return false;
      if (anuncioId > 0 && Number(l.id) === Number(anuncioId)) return false;
      if (l.estado && l.estado !== 'aberto' && !/ret/i.test(String(l.estado))) return false;
      const matchSp = (sid > 0 && Number(l.speciesId) === sid) || (nameNorm && normalizarTexto(l.nome) === nameNorm);
      if (!matchSp || Boolean(l.shiny) !== Boolean(shiny) || !potOk(l.potencia)) return false;
      if (l.nota != null && Number(l.nota) < 3.5) return false;
      if (nota != null && l.nota != null && Math.abs(Number(l.nota) - nota) > 0.65) return false;
      return true;
    }).sort((a, b) => a.preco - b.preco);

    const peersFloor = peerPool.length ? Math.round(Number(peerPool[0].preco)) : null;
    let peersMed = null;
    if (peerPool.length >= 3) {
      peersMed = Math.round(quantilPonderado(peerPool.map((p) => [Number(p.preco), 1]), 0.50));
    }

    let refSource = 'none';
    let refPrice = null;
    if (salesMed != null && peersMed != null) {
      refSource = 'blend';
      refPrice = Math.round(salesMed * 0.65 + peersMed * 0.35);
    } else if (salesMed != null) {
      refSource = 'sales';
      refPrice = salesMed;
    } else if (peersMed != null) {
      refSource = 'peers';
      refPrice = peersMed;
    }

    const discountPct = (refPrice != null && refPrice > 0)
      ? Math.round(((refPrice - buyPrice) / refPrice) * 1000) / 10
      : null;
    const savingsGold = refPrice != null ? Math.round(refPrice - buyPrice) : null;

    return {
      refSource,
      refPrice,
      salesMed,
      peersMed,
      peersFloor,
      discountPct,
      savingsGold,
      sampleCount: salesPool.length + peerPool.length,
      salesCount: salesPool.length,
      peersCount: peerPool.length,
    };
  }

  function calcularTierAchadinho({ discountPct, netProfitGold, salesPerDay, minNetProfitGold = 25_000_000, riskFlags = [], hasLiveRef = false }) {
    if (!hasLiveRef || discountPct == null) {
      return { tier: 'SEM_REF', score: 0 };
    }
    const discTerm = clamp(discountPct * 1.45, 0, 52);
    const profitTerm = netProfitGold != null && netProfitGold > 0
      ? clamp((netProfitGold / Math.max(1, minNetProfitGold)) * 16, 0, 28)
      : 0;
    const liqTerm = salesPerDay != null ? clamp(Math.sqrt(Math.max(0, salesPerDay)) * 8, 0, 20) : 0;
    let penalty = 0;
    if (riskFlags.includes('low_liquidity')) penalty += 14;
    if (riskFlags.includes('high_spread')) penalty += 10;
    if (riskFlags.includes('downtrend')) penalty += 12;
    if (riskFlags.includes('missing_stone_price')) penalty += 15;
    if (riskFlags.includes('no_lv1000_proof')) penalty += 6;

    const score = Math.round(clamp(discTerm + profitTerm + liqTerm - penalty, 0, 100));
    let tier = 'NORMAL';
    if (discountPct >= 35 && (netProfitGold == null || netProfitGold >= minNetProfitGold) && (salesPerDay == null || salesPerDay >= 1.0)) {
      tier = 'INSANO';
    } else if (discountPct >= 22 && (netProfitGold == null || netProfitGold >= Math.round(minNetProfitGold * 0.7))) {
      tier = 'ACHADINHO';
    } else if (discountPct >= 12) {
      tier = 'BOM';
    }
    return { tier, score };
  }

  // ---- Avaliação Individual de Oferta & Motor de Decisão de Compra Auto -------------------------

  function avaliarOfertaFlip({
    anuncio,
    pokedexMap = {},
    flipCatalog = {},
    marketCache = {},
    bagItems = {},
    config = DEFAULT_FLIP_CONFIG,
    nowMs = Date.now(),
  } = {}) {
    const cfg = normalizarConfigFlip(config);
    if (!anuncio || typeof anuncio !== 'object') return null;
    const f = anuncio.ficha || anuncio;
    const sid = Number(f.speciesId || 0);
    if (!sid || ehOutlandSpeciesId(sid)) return null;
    const preco = Number(anuncio.preco) || 0;
    const moeda = anuncio.moeda || 'gold';
    if (preco <= 0 || moeda !== cfg.moeda) return null;

    const pot = resolverPotenciaNum(f.potencia ?? f.pot);
    const shiny = !!f.shiny;
    if (shiny !== cfg.allowShiny) return null;
    if (!cfg.allowP5 && pot >= 5) return null;

    const level = Math.max(1, Number(f.level) || 1);
    const notaAtual = notaDePokemonExata(f, sid, pokedexMap, flipCatalog);
    if (notaAtual == null || notaAtual < MERCADO_MIN_NOTA) return null;

    const paths = listarCaminhosParaFinal(sid, flipCatalog, { isShiny: shiny, targetLevel: cfg.targetLevel });
    if (!paths.length) return null;

    const blockedSet = new Set(cfg.blockedFinalIds);
    const watchSet = new Set(cfg.watchFinalIds);

    let bestOpp = null;
    const listingFeeGold = cfg.listingDays * cfg.dailyFeeGold;
    const train = calcularMetricasTreino({
      currentLevel: level,
      currentXp: f.xp ?? null,
      targetLevel: cfg.targetLevel,
      huntXpPerHour: cfg.huntXpPerHour,
      houseRarity: cfg.houseRarity,
      slotCostPerHourGold: cfg.slotCostPerHourGold,
    });

    for (const p of paths) {
      if (blockedSet.has(p.finalSpeciesId)) continue;
      if (p.stepsCount === 0 && !cfg.allowFinalLowLevel) continue;
      if (level > cfg.maxBuyLevel) continue; // já está muito perto do 1000 para estratégia de treino
      if (watchSet.size && !watchSet.has(p.finalSpeciesId)) {
        // Permite fora da watchlist apenas se tiver histórico ao vivo no cache
        const hasSales = (marketCache?.salesBySpecies?.[p.finalSpeciesId] || []).length >= 3;
        if (!hasSales) continue;
      }

      const finSp = pokedexMap?.[p.finalSpeciesId] || pokedexMap?.[String(p.finalSpeciesId)] || null;
      if (!finSp) continue;

      const notaPosEvolucao = calcularNotaPosEvolucao(f, sid, p.finalSpeciesId, p.stepsCount, pokedexMap, flipCatalog);
      const notaCheck = cfg.notaMode === 'evolved' ? notaPosEvolucao : notaAtual;
      const passesNota = notaCheck != null && notaCheck >= cfg.minNota;

      const stones = calcularCustoPedras(p.steps, marketCache?.itemPrices || {}, bagItems, cfg.useBagStonesCostMode);
      const mkt = analisarVendasAoVivo({
        speciesName: finSp.name,
        speciesId: p.finalSpeciesId,
        moeda,
        targetNota: notaPosEvolucao || cfg.minNota,
        targetLevel: cfg.targetLevel,
        potencia: pot,
        shiny,
        allowP5: cfg.allowP5,
        sales: marketCache?.salesBySpecies?.[p.finalSpeciesId] || marketCache?.salesBySpecies?.[String(p.finalSpeciesId)] || [],
        openListings: marketCache?.listingsBySpecies?.[p.finalSpeciesId] || marketCache?.listingsBySpecies?.[String(p.finalSpeciesId)] || [],
        baselineRef: flipCatalog?.baselineRef?.[p.finalSpeciesId] || null,
        nowMs,
      });

      const resaleGross = mkt.estimatedResalePrice;
      const resaleNet = resaleGross != null ? liquidoVendaMercado(resaleGross, moeda) : null;
      const stoneCost = stones.effectiveCostGold;
      const totalCost = stoneCost != null ? (preco + stoneCost + listingFeeGold + train.extraCostGold) : null;
      const netProfit = (resaleNet != null && totalCost != null) ? (resaleNet - totalCost) : null;
      const roiPct = (netProfit != null && totalCost > 0) ? Math.round((netProfit / totalCost) * 1000) / 10 : null;
      const cashOutlay = preco + (stones.cashOutlayGold ?? 0) + listingFeeGold;

      // Calcula desconto real ("achadinho") vs comparáveis diretos da mesma espécie OU margem vs forma final
      const directRef = avaliarReferenciaAchadinho({
        anuncioId: Number(anuncio.id || f.id || 0),
        preco,
        speciesId: sid,
        speciesName: String(f.nome || pokedexMap?.[sid]?.name || `#${sid}`),
        moeda,
        nota: notaAtual,
        level,
        potencia: pot,
        shiny,
        allowP5: cfg.allowP5,
        sameSpeciesSales: marketCache?.salesBySpecies?.[sid] || marketCache?.salesBySpecies?.[String(sid)] || [],
        sameSpeciesOpenListings: marketCache?.listingsBySpecies?.[sid] || marketCache?.listingsBySpecies?.[String(sid)] || [],
        nowMs,
      });

      const breakEvenMaxBuy = (resaleNet != null && stoneCost != null)
        ? Math.max(0, resaleNet - stoneCost - listingFeeGold - train.extraCostGold)
        : null;
      const implicitDiscountPct = (breakEvenMaxBuy != null && breakEvenMaxBuy > 0)
        ? Math.round(((breakEvenMaxBuy - preco) / breakEvenMaxBuy) * 1000) / 10
        : null;
      const effectiveDiscountPct = directRef.discountPct != null ? directRef.discountPct : implicitDiscountPct;
      const effectiveRefSource = directRef.refSource !== 'none'
        ? directRef.refSource
        : (implicitDiscountPct != null ? 'resale_implied' : 'none');

      const oppRiskFlags = [...mkt.riskFlags];
      if (!stones.hasAllPriceData) oppRiskFlags.push('missing_stone_price');
      const achMeta = calcularTierAchadinho({
        discountPct: effectiveDiscountPct,
        netProfitGold: netProfit,
        salesPerDay: mkt.salesPerDay,
        minNetProfitGold: cfg.minNetProfitGold,
        riskFlags: oppRiskFlags,
        hasLiveRef: effectiveRefSource !== 'none',
      });

      const maxRecommendedBuy = (resaleGross != null && stones.hasAllPriceData)
        ? calcularPrecoMaxCompra({
          estimatedResalePrice: resaleGross,
          moeda,
          stoneCostGold: stoneCost || 0,
          listingFeeGold,
          trainingExtraCostGold: train.extraCostGold,
          minNetProfitGold: cfg.minNetProfitGold,
          minRoiPct: cfg.minRoiPct,
        })
        : null;

      // Motivo auditável em português claro
      const motivoParts = [];
      if (directRef.refPrice != null && directRef.discountPct != null) {
        const refTag = directRef.refSource === 'blend' ? 'vendas+anúncios' : (directRef.refSource === 'sales' ? 'vendas reais' : 'pares abertos');
        motivoParts.push(`${directRef.discountPct >= 0 ? `${directRef.discountPct}% abaixo` : `${Math.abs(directRef.discountPct)}% acima`} de ${refTag} (ref ${houseSeller.formatarGoldCurto(directRef.refPrice)})`);
      } else if (implicitDiscountPct != null) {
        motivoParts.push(`${implicitDiscountPct}% abaixo do teto de equilíbrio pós-evolução`);
      } else {
        motivoParts.push('Sem referência ao vivo suficiente (não inventa desconto)');
      }
      if (p.stepsCount > 0) motivoParts.push(`Evolui p/ ${finSp.name} (${p.stepsCount} pedra${p.stepsCount > 1 ? 's' : ''})`);
      if (netProfit != null) motivoParts.push(`Líq. est. ${netProfit >= 0 ? '+' : ''}${houseSeller.formatarGoldCurto(netProfit)}${roiPct != null ? ` (${roiPct}%)` : ''}`);
      if (mkt.salesPerDay != null) motivoParts.push(`${mkt.salesPerDay}/dia`);
      const motivoOportunidade = motivoParts.join(' · ');

      const opp = {
        anuncioId: Number(anuncio.id || f.id || 0),
        speciesId: sid,
        speciesName: String(f.nome || pokedexMap?.[sid]?.name || `#${sid}`),
        finalSpeciesId: p.finalSpeciesId,
        finalName: finSp.name,
        stepsCount: p.stepsCount,
        steps: p.steps,
        stones,
        level,
        potencia: pot,
        shiny,
        notaAtual,
        notaPosEvolucao,
        passesNota,
        buyPrice: preco,
        moeda,
        listingFeeGold,
        trainingHours: train.hoursToTarget,
        trainingDays: train.daysToTarget,
        totalCost,
        cashOutlay,
        estimatedResalePrice: resaleGross,
        netAfterTaxResale: resaleNet,
        netProfitGold: netProfit != null ? Math.round(netProfit) : null,
        roiPct,
        maxRecommendedBuy,
        achadinho: {
          ...directRef,
          implicitDiscountPct,
          effectiveDiscountPct,
          effectiveRefSource,
          tier: achMeta.tier,
          score: achMeta.score,
          motivo: motivoOportunidade,
        },
        motivoOportunidade,
        mkt,
        compravelEm: anuncio.compravelEm != null ? Number(anuncio.compravelEm) : null,
        estado: anuncio.estado || 'aberto',
      };

      if (!bestOpp || ((opp.achadinho.score - bestOpp.achadinho.score) > 8) || (Math.abs(opp.achadinho.score - bestOpp.achadinho.score) <= 8 && (opp.netProfitGold ?? -1e18) > (bestOpp.netProfitGold ?? -1e18))) {
        bestOpp = opp;
      }
    }

    return bestOpp;
  }

  /**
   * Decide de forma estrita e auditável se o Auto-Comprador deve executar a compra desta oportunidade.
   */
  function decidirCompraAutoFlip({
    opp,
    config = DEFAULT_FLIP_CONFIG,
    accountGold = 0,
    spentTodayGold = 0,
    buysTodayCount = 0,
    currentFlipStockCount = 0,
    alreadyAttemptedIds = null,
    ownNick = '',
    sellerNick = '',
    serverNowMs = Date.now(),
  } = {}) {
    const cfg = normalizarConfigFlip(config);
    const reasons = [];

    if (!opp) return { shouldBuy: false, action: 'ignore', reasons: ['oferta_invalida'] };
    if (ownNick && sellerNick && normalizarTexto(ownNick) === normalizarTexto(sellerNick)) {
      return { shouldBuy: false, action: 'ignore', reasons: ['proprio_anuncio'] };
    }
    if (alreadyAttemptedIds && alreadyAttemptedIds.has?.(String(opp.anuncioId))) {
      return { shouldBuy: false, action: 'ignore', reasons: ['ja_tentado'] };
    }

    if (!opp.passesNota) {
      reasons.push(`Nota ${(cfg.notaMode === 'evolved' ? opp.notaPosEvolucao : opp.notaAtual)?.toFixed(2) ?? '?'} < mín ${cfg.minNota}`);
    }
    if (opp.mkt.dataStatus !== 'live') {
      reasons.push('Sem vendas ao vivo suficientes (não inventa preço)');
    }
    if (!opp.stones.hasAllPriceData) {
      reasons.push(`Sem cotação de pedra (${opp.stones.missingPrices.join(', ')})`);
    }
    if (opp.mkt.salesPerDay == null || opp.mkt.salesPerDay < cfg.minSalesPerDay) {
      reasons.push(`Liquidez ${opp.mkt.salesPerDay ?? 0}/dia < mín ${cfg.minSalesPerDay}/dia`);
    }
    if (opp.mkt.expectedSellDays != null && opp.mkt.expectedSellDays > cfg.maxExpectedSellDays) {
      reasons.push(`Tempo est. venda ${opp.mkt.expectedSellDays}d > máx ${cfg.maxExpectedSellDays}d`);
    }
    if (opp.mkt.spreadRatio != null && opp.mkt.spreadRatio > cfg.maxSpreadRatio) {
      reasons.push(`Preço instável (spread ${opp.mkt.spreadRatio}× > ${cfg.maxSpreadRatio}×)`);
    }
    if (cfg.minDiscountPct > 0) {
      const dPct = opp.achadinho?.effectiveDiscountPct;
      if (dPct == null || dPct < cfg.minDiscountPct) {
        reasons.push(`Desconto ${dPct != null ? `${dPct}%` : '--'} < mín ${cfg.minDiscountPct}%`);
      }
    }
    if (opp.buyPrice > cfg.maxBuyPriceGold) {
      reasons.push(`Preço ${houseSeller.formatarGoldCurto(opp.buyPrice)} > teto/compra ${houseSeller.formatarGoldCurto(cfg.maxBuyPriceGold)}`);
    }
    if (opp.netProfitGold == null || opp.netProfitGold < cfg.minNetProfitGold) {
      reasons.push(`Lucro líq. ${opp.netProfitGold != null ? houseSeller.formatarGoldCurto(opp.netProfitGold) : '--'} < mín ${houseSeller.formatarGoldCurto(cfg.minNetProfitGold)}`);
    }
    if (opp.roiPct == null || opp.roiPct < cfg.minRoiPct) {
      reasons.push(`ROI ${opp.roiPct ?? '--'}% < mín ${cfg.minRoiPct}%`);
    }
    if (spentTodayGold + opp.buyPrice > cfg.dailyBudgetGold) {
      reasons.push(`Orçamento diário (${houseSeller.formatarGoldCurto(spentTodayGold)}/${houseSeller.formatarGoldCurto(cfg.dailyBudgetGold)})`);
    }
    if (buysTodayCount >= cfg.maxDailyBuys) {
      reasons.push(`Limite de compras/dia (${buysTodayCount}/${cfg.maxDailyBuys})`);
    }
    if (currentFlipStockCount >= cfg.maxFlipStock) {
      reasons.push(`Fila de treino/venda cheia (${currentFlipStockCount}/${cfg.maxFlipStock})`);
    }
    const neededCashAfterReserve = opp.cashOutlay + cfg.reserveMinGold;
    if (accountGold < neededCashAfterReserve) {
      reasons.push(`Reserva de segurança: saldo ${houseSeller.formatarGoldCurto(accountGold)} < ${houseSeller.formatarGoldCurto(neededCashAfterReserve)}`);
    }

    if (reasons.length > 0) {
      return { shouldBuy: false, action: 'skip', reasons };
    }

    // Verifica retenção inicial de 2 minutos (`compravelEm`)
    if (opp.compravelEm && opp.compravelEm > serverNowMs + 200) {
      if (!cfg.allowRetainedSnipe) {
        return { shouldBuy: false, action: 'skip', reasons: ['Anúncio em retenção de 2 min'] };
      }
      return {
        shouldBuy: false,
        action: 'schedule_retain',
        waitMs: Math.max(0, Math.round(opp.compravelEm - serverNowMs + 350)),
        reasons: [],
      };
    }

    if (!cfg.autoBuyEnabled) {
      return { shouldBuy: false, action: 'ready_manual', reasons: ['Auto-Compra desligada (oportunidade aprovada)'] };
    }

    return {
      shouldBuy: true,
      action: 'buy_now',
      reasons: [],
      payload: {
        t: 'market.comprar',
        id: opp.anuncioId,
        qtd: 1,
        preco: opp.buyPrice,
        moeda: opp.moeda,
        sorteioUi: 1,
      },
    };
  }

  return {
    DEFAULT_WATCH_FINAL_IDS,
    REQUESTED_FINAL_IDS,
    DEFAULT_FLIP_CONFIG,
    TAXA_GOLD,
    TAXA_DIARIA_PADRAO,
    MERCADO_MIN_NOTA,
    MERCADO_MIN_NIVEL,
    normalizarConfigFlip,
    ehOutlandSpeciesId,
    notaDePokemonExata,
    calcularNotaPosEvolucao,
    listarCaminhosParaFinal,
    resolverEntradasParaFinal,
    calcularCustoPedras,
    taxaVendaMercado,
    liquidoVendaMercado,
    calcularMetricasTreino,
    analisarVendasAoVivo,
    avaliarReferenciaAchadinho,
    calcularTierAchadinho,
    calcularPrecoMaxCompra,
    ranquearLinhagensFlip,
    avaliarOfertaFlip,
    decidirCompraAutoFlip,
  };
}));
