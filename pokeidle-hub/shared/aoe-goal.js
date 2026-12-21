/**
 * Planejador & Monitor de Meta AoE TM Disk (10 peças) — PokeIdle Hub.
 *
 * Agrega em tempo real (PC Principal + Mini-PC):
 * - Peças de AoE (40530) e Discos prontos (40575) nas 4 contas
 * - Gold e Gemas (Orbs) nas 4 contas
 * - Estoque de drops raros (Outland / Boss / Unova) com cálculo automático
 *   da melhor moeda de venda (Gemas vs Gold, já descontando taxa de 15%)
 * - ETA em dias somando Gold/h da hunt + Casa XP Lv 1000 + vendas extras
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PokeIdleAoeGoal = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const AOE_PIECE_ITEM_ID = 40530;
  const AOE_DISK_ITEM_ID = 40575;
  const MARKET_ITEM_TAX = 0.15;

  // Preços de referência do Mercado (atualizáveis pelo usuário na UI)
  const TRACKED_DROP_ITEMS = Object.freeze([
    { id: 70011, nome: 'Frag. de Chave', goldPrice: 788_000_000, orbPrice: 126 },
    { id: 70013, nome: 'Frag. de Bicicleta', goldPrice: 697_000_000, orbPrice: 101 },
    { id: 70012, nome: 'Frag. de Shiny Stone', goldPrice: 318_000_000, orbPrice: 52 },
    { id: 70018, nome: 'Osso do Sacrifício', goldPrice: 30_000_000, orbPrice: 5 },
    { id: 70014, nome: 'Frag. de MEGA Stone', goldPrice: 760_000_000, orbPrice: 98 },
    { id: 70015, nome: 'Frag. de MEGA Shiny', goldPrice: 3_920_000_000, orbPrice: 609 },
    { id: 70017, nome: 'Frag. de Ovo Shiny', goldPrice: 3_023_000_000, orbPrice: 540 },
    { id: 59194, nome: 'Frag. de Z-Move', goldPrice: 1_720_000_000, orbPrice: 280 },
  ]);

  const ALL_TRACKED_ITEM_IDS = Object.freeze([
    AOE_PIECE_ITEM_ID,
    AOE_DISK_ITEM_ID,
    ...TRACKED_DROP_ITEMS.map((d) => d.id),
  ]);

  const DEFAULT_AOE_GOAL_CONFIG = Object.freeze({
    label: 'AoE · Tyranitar',
    targetPieces: 10,
    aoePieceGold: 3_600_000_000, // 3,60B Gold
    aoePieceOrbs: 484, // 484 Gemas
    extraManualPieces: 0,
    extraGoldPerDay: 155_000_000, // Casa #001703 Lv1000 (~255M líq / ~39,3h ≈ 155M/dia) + vendas Outland
  });

  function parseGoldShort(raw, fallback = 0) {
    if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
    const s = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, '');
    if (!s) return fallback;
    const m = s.match(/^([0-9]+(?:[.,][0-9]+)?)\s*([kmb])?$/i);
    if (m) {
      const base = parseFloat(m[1].replace(',', '.'));
      if (!Number.isFinite(base)) return fallback;
      const suf = (m[2] || '').toLowerCase();
      const mult = suf === 'b' ? 1e9 : suf === 'm' ? 1e6 : suf === 'k' ? 1e3 : 1;
      return Math.max(0, Math.round(base * mult));
    }
    const digits = s.replace(/[^\d]/g, '');
    return digits ? Math.max(0, Number(digits)) : fallback;
  }

  function formatGoldShort(v) {
    const n = Math.max(0, Math.round(Number(v) || 0));
    if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
    return String(n);
  }

  function normalizarConfigMetaAoe(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      label: String(src.label || DEFAULT_AOE_GOAL_CONFIG.label).slice(0, 40) || DEFAULT_AOE_GOAL_CONFIG.label,
      targetPieces: Math.max(1, Math.min(100, Math.floor(Number(src.targetPieces) || DEFAULT_AOE_GOAL_CONFIG.targetPieces))),
      aoePieceGold: Math.max(1_000_000, parseGoldShort(src.aoePieceGold, DEFAULT_AOE_GOAL_CONFIG.aoePieceGold)),
      aoePieceOrbs: Math.max(1, Math.floor(Number(src.aoePieceOrbs) || DEFAULT_AOE_GOAL_CONFIG.aoePieceOrbs)),
      extraManualPieces: Math.max(0, Math.min(100, Math.floor(Number(src.extraManualPieces) || 0))),
      extraGoldPerDay: Math.max(0, parseGoldShort(src.extraGoldPerDay, DEFAULT_AOE_GOAL_CONFIG.extraGoldPerDay)),
    };
  }

  function extrairItensMetaAoe(itemsObj) {
    const out = {};
    if (!itemsObj || typeof itemsObj !== 'object') return out;
    for (const id of ALL_TRACKED_ITEM_IDS) {
      const q = Math.max(0, Math.floor(Number(itemsObj[id] ?? itemsObj[String(id)] ?? 0)));
      if (q > 0) out[id] = q;
    }
    return out;
  }

  /**
   * Decide se vale mais a pena vender cada drop em GEMAS ou GOLD pensando em comprar AoE TM Disk Piece.
   */
  function analisarMelhorMoedaDrop(dropMeta, aoePieceGold, aoePieceOrbs) {
    const netOrbs = dropMeta.orbPrice * (1 - MARKET_ITEM_TAX);
    const netGold = dropMeta.goldPrice * (1 - MARKET_ITEM_TAX);
    const aoeFromOrbs = aoePieceOrbs > 0 ? netOrbs / aoePieceOrbs : 0;
    const aoeFromGold = aoePieceGold > 0 ? netGold / aoePieceGold : 0;
    const bestCurrency = aoeFromOrbs >= aoeFromGold ? 'orbs' : 'gold';
    const bestAoeEquiv = Math.max(aoeFromOrbs, aoeFromGold);
    const worstAoeEquiv = Math.min(aoeFromOrbs, aoeFromGold);
    const advantagePct = worstAoeEquiv > 0 ? Math.round(((bestAoeEquiv - worstAoeEquiv) / worstAoeEquiv) * 1000) / 10 : 0;
    const impliedGoldPerOrb = dropMeta.orbPrice > 0 ? Math.round(dropMeta.goldPrice / dropMeta.orbPrice) : 0;
    return {
      ...dropMeta,
      netOrbs: Math.round(netOrbs * 10) / 10,
      netGold: Math.round(netGold),
      aoeFromOrbs,
      aoeFromGold,
      bestCurrency,
      bestAoeEquiv,
      advantagePct,
      impliedGoldPerOrb,
    };
  }

  /**
   * Avalia o progresso consolidado da Meta AoE somando todas as contas (PC Principal + Mini-PC).
   * Quando `marketItemPrices` (de `market.itens`) é fornecido, usa cotações ao vivo em vez da referência 13/12.
   */
  function avaliarMetaAoe({ accounts = [], config = DEFAULT_AOE_GOAL_CONFIG, marketItemPrices = null } = {}) {
    const cfg = normalizarConfigMetaAoe(config);
    const liveAoe = marketItemPrices && (marketItemPrices[AOE_PIECE_ITEM_ID] || marketItemPrices[String(AOE_PIECE_ITEM_ID)]);
    const effAoeGold = Number(liveAoe?.minGold || liveAoe?.refGold) > 0 ? Number(liveAoe.minGold || liveAoe.refGold) : cfg.aoePieceGold;
    const effAoeOrbs = Number(liveAoe?.minOrb || liveAoe?.refOrb) > 0 ? Number(liveAoe.minOrb || liveAoe.refOrb) : cfg.aoePieceOrbs;
    const aoeImpliedRate = Math.round(effAoeGold / effAoeOrbs);

    const dropRules = TRACKED_DROP_ITEMS.map((d) => {
      const live = marketItemPrices && (marketItemPrices[d.id] || marketItemPrices[String(d.id)]);
      const liveGold = Number(live?.minGold || live?.refGold) || 0;
      const liveOrb = Number(live?.minOrb || live?.refOrb) || 0;
      const merged = {
        ...d,
        goldPrice: liveGold > 0 ? liveGold : d.goldPrice,
        orbPrice: liveOrb > 0 ? liveOrb : d.orbPrice,
        priceSource: (liveGold > 0 || liveOrb > 0) ? 'ao_vivo' : 'referencia',
      };
      return analisarMelhorMoedaDrop(merged, effAoeGold, effAoeOrbs);
    });
    const dropRuleById = new Map(dropRules.map((r) => [r.id, r]));

    let ownedPieces = cfg.extraManualPieces;
    let totalGold = 0;
    let totalOrbs = 0;
    let totalGoldH = 0;
    let totalDropsOrbsNet = 0;
    let totalDropsGoldNet = 0;
    let totalDropsAoeEquiv = 0;

    const stockByItemId = new Map();
    const perAccount = [];
    const buyNowAlerts = [];

    for (const acc of Array.isArray(accounts) ? accounts : []) {
      if (!acc) continue;
      const items = acc.aoeItems && typeof acc.aoeItems === 'object' ? acc.aoeItems : {};
      const pieces = Math.max(0, Math.floor(Number(items[AOE_PIECE_ITEM_ID] ?? items[String(AOE_PIECE_ITEM_ID)] ?? 0)));
      const disks = Math.max(0, Math.floor(Number(items[AOE_DISK_ITEM_ID] ?? items[String(AOE_DISK_ITEM_ID)] ?? 0)));
      const accPieces = pieces + disks * 10;
      const gold = Math.max(0, Math.floor(Number(acc.gold) || 0));
      const orbs = Math.max(0, Math.floor(Number(acc.orbs) || 0));
      const goldH = Math.max(0, Math.floor(Number(acc.goldH) || 0));

      let accDropsAoe = 0;
      let accDropsCount = 0;
      for (const rule of dropRules) {
        const qty = Math.max(0, Math.floor(Number(items[rule.id] ?? items[String(rule.id)] ?? 0)));
        if (qty <= 0) continue;
        accDropsCount += qty;
        accDropsAoe += qty * rule.bestAoeEquiv;
        if (rule.bestCurrency === 'orbs') totalDropsOrbsNet += qty * rule.netOrbs;
        else totalDropsGoldNet += qty * rule.netGold;

        const prev = stockByItemId.get(rule.id) || { rule, qty: 0, accounts: [] };
        prev.qty += qty;
        prev.accounts.push({ id: acc.id, qty });
        stockByItemId.set(rule.id, prev);
      }

      ownedPieces += accPieces;
      totalGold += gold;
      totalOrbs += orbs;
      totalGoldH += goldH;
      totalDropsAoeEquiv += accDropsAoe;

      const canBuyByOrbs = Math.floor(orbs / cfg.aoePieceOrbs);
      const canBuyByGold = Math.floor(gold / cfg.aoePieceGold);
      const tag = String(acc.id || '').toUpperCase();
      if (canBuyByOrbs > 0) {
        buyNowAlerts.push(`${tag} já tem ${orbs} 💎 — pode comprar ${canBuyByOrbs}× AoE direto na ${tag} (sem perder 15% transferindo gemas)!`);
      }
      if (canBuyByGold > 0) {
        buyNowAlerts.push(`${tag} já tem ${formatGoldShort(gold)} Gold — pode comprar ${canBuyByGold}× AoE direto na ${tag}!`);
      }

      perAccount.push({
        id: acc.id,
        label: acc.nick || acc.label || tag,
        source: acc.source || 'local',
        connected: !!acc.connected,
        pieces: accPieces,
        gold,
        orbs,
        goldH,
        dropsCount: accDropsCount,
        dropsAoeEquiv: Math.round(accDropsAoe * 100) / 100,
        canBuyByOrbs,
        canBuyByGold,
      });
    }

    const goldAoeEquiv = totalGold / cfg.aoePieceGold;
    const orbsAoeEquiv = totalOrbs / cfg.aoePieceOrbs;
    const nonC1Gold = perAccount.filter((a) => a.id !== 'c1').reduce((s, a) => s + a.gold, 0);
    const nonC1Orbs = perAccount.filter((a) => a.id !== 'c1').reduce((s, a) => s + a.orbs, 0);
    const transferFeeLostAoeEquiv = ((nonC1Gold / cfg.aoePieceGold) + (nonC1Orbs / cfg.aoePieceOrbs)) * MARKET_ITEM_TAX;
    const liquidAoeEquiv = ownedPieces + goldAoeEquiv + orbsAoeEquiv;
    const totalAoeEquiv = liquidAoeEquiv + totalDropsAoeEquiv;
    const netAfterTransferAoeEquiv = Math.max(0, totalAoeEquiv - transferFeeLostAoeEquiv);

    const missingPiecesPhysical = Math.max(0, cfg.targetPieces - ownedPieces);
    const missingAfterLiquid = Math.max(0, cfg.targetPieces - liquidAoeEquiv);
    const missingAfterAll = Math.max(0, cfg.targetPieces - totalAoeEquiv);

    const goldNeededAfterAll = Math.round(missingAfterAll * cfg.aoePieceGold);
    const orbsNeededAfterAll = Math.ceil(missingAfterAll * cfg.aoePieceOrbs);

    const dailyHuntGold = totalGoldH * 24;
    const totalDailyGold = dailyHuntGold + cfg.extraGoldPerDay;
    const etaDays = missingAfterAll <= 0
      ? 0
      : (totalDailyGold > 0 ? Math.round((goldNeededAfterAll / totalDailyGold) * 10) / 10 : null);

    const clampPct = (v) => Math.max(0, Math.min(100, Math.round(v * 10) / 10));
    const pctOwned = clampPct((ownedPieces / cfg.targetPieces) * 100);
    const pctGold = clampPct((goldAoeEquiv / cfg.targetPieces) * 100);
    const pctOrbs = clampPct((orbsAoeEquiv / cfg.targetPieces) * 100);
    const pctDrops = clampPct((totalDropsAoeEquiv / cfg.targetPieces) * 100);
    const pctTotal = clampPct((totalAoeEquiv / cfg.targetPieces) * 100);

    const stockSummary = [...stockByItemId.values()]
      .map((s) => ({
        id: s.rule.id,
        nome: s.rule.nome,
        qty: s.qty,
        bestCurrency: s.rule.bestCurrency,
        advantagePct: s.rule.advantagePct,
        netOrbsTotal: Math.round(s.qty * s.rule.netOrbs),
        netGoldTotal: Math.round(s.qty * s.rule.netGold),
        aoeEquiv: Math.round(s.qty * s.rule.bestAoeEquiv * 100) / 100,
        accounts: s.accounts,
      }))
      .sort((a, b) => b.aoeEquiv - a.aoeEquiv);

    return {
      config: cfg,
      aoeImpliedRate,
      ownedPieces,
      targetPieces: cfg.targetPieces,
      missingPiecesPhysical,
      totalGold,
      totalOrbs,
      totalGoldH,
      dailyHuntGold,
      totalDailyGold,
      goldAoeEquiv: Math.round(goldAoeEquiv * 100) / 100,
      orbsAoeEquiv: Math.round(orbsAoeEquiv * 100) / 100,
      dropsAoeEquiv: Math.round(totalDropsAoeEquiv * 100) / 100,
      transferFeeLostAoeEquiv: Math.round(transferFeeLostAoeEquiv * 100) / 100,
      netAfterTransferAoeEquiv: Math.round(netAfterTransferAoeEquiv * 100) / 100,
      dropsOrbsNet: Math.round(totalDropsOrbsNet),
      dropsGoldNet: Math.round(totalDropsGoldNet),
      liquidAoeEquiv: Math.round(liquidAoeEquiv * 100) / 100,
      totalAoeEquiv: Math.round(totalAoeEquiv * 100) / 100,
      missingAfterLiquid: Math.round(missingAfterLiquid * 100) / 100,
      missingAfterAll: Math.round(missingAfterAll * 100) / 100,
      goldNeededAfterAll,
      orbsNeededAfterAll,
      etaDays,
      pctOwned,
      pctGold,
      pctOrbs,
      pctDrops,
      pctTotal,
      perAccount,
      stockSummary,
      dropRules,
      buyNowAlerts,
    };
  }

  return {
    AOE_PIECE_ITEM_ID,
    AOE_DISK_ITEM_ID,
    MARKET_ITEM_TAX,
    TRACKED_DROP_ITEMS,
    ALL_TRACKED_ITEM_IDS,
    DEFAULT_AOE_GOAL_CONFIG,
    parseGoldShort,
    formatGoldShort,
    normalizarConfigMetaAoe,
    extrairItensMetaAoe,
    analisarMelhorMoedaDrop,
    avaliarMetaAoe,
  };
});
