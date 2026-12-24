/**
 * Motor Estratégico Unificado — PokeIdle Hub.
 *
 * Consolida com dados reais do Deck (PC Principal + Mini-PC) e regras oficiais do jogo:
 * 1. Planejador de Objetivos (Z-Move ROCK Tyranitar, Bicicletas, Shiny Farmers, Metas de Nível, Mega pós-Z-Move)
 * 2. Otimizador de XP (comparativo C1–C4, detecção de farm abaixo do esperado, melhor zona liberada e ETA)
 * 3. Radar de Compras Estratégicas (Z-Move #59194, Bicicletas #70080–70084 & #70013, Shiny Farmers com histórico real)
 * 4. Planejador de Outland (avaliação crítica do evento de farm +20%+, tiers oficiais e decisão Entrar / Esperar / Sair)
 *
 * Princípios:
 * - Zero invenção de preços, disponibilidade ou ganhos: cada métrica informa origem (ao_vivo, cache, referencia, estimativa, sem_dados).
 * - Nunca altera o time PvP nem dispara compras automáticas sem regra explícita do usuário.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PokeIdleStrategy = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MARKET_TAX = 0.15;
  const STALE_MARKET_MS = 2 * 3_600_000; // >2h sem refresh = marcado como desatualizado
  const STALE_ACCOUNT_MS = 10 * 60_000;

  // IDs oficiais verificados em app.js / shared/bicicletas.mjs / shared/tm-elemental.mjs
  const ITEM_IDS = Object.freeze({
    ZMOVE_FRAG: 59194,
    AOE_PIECE: 40530,
    AOE_DISK: 40575,
    BOSS_TOKEN: 70000,
    KEY_FRAG: 70011,
    SHINY_STONE_FRAG: 70012,
    BIKE_FRAG: 70013,
    MEGA_FRAG: 70014,
    MEGA_SHINY_FRAG: 70015,
    BIKE_COMUM: 70080,
    BIKE_INCOMUM: 70081,
    BIKE_RARA: 70082,
    BIKE_MITICA: 70083,
    BIKE_LENDARIA: 70084,
  });

  // Tabela oficial de Bicicletas (shared/bicicletas.mjs + shared/casas.mjs)
  const BIKE_RARITIES = Object.freeze([
    { id: 'comum', itemId: 70080, rotulo: 'Bicicleta Comum', shortLabel: 'Comum', speedBonusPct: 100, stepFactor: 2.0, craftChancePct: 74.5 },
    { id: 'incomum', itemId: 70081, rotulo: 'Bicicleta Incomum', shortLabel: 'Incomum', speedBonusPct: 120, stepFactor: 2.2, craftChancePct: 20.0 },
    { id: 'rara', itemId: 70082, rotulo: 'Bicicleta Rara', shortLabel: 'Rara', speedBonusPct: 160, stepFactor: 2.6, craftChancePct: 5.0 },
    { id: 'mitica', itemId: 70083, rotulo: 'Bicicleta Mítica', shortLabel: 'Mítica', speedBonusPct: 200, stepFactor: 3.0, craftChancePct: 0.5 },
    { id: 'lendaria', itemId: 70084, rotulo: 'Bicicleta Lendária', shortLabel: 'Lendária', speedBonusPct: 250, stepFactor: 3.5, craftChancePct: 0.005 },
  ]);

  const BIKE_BY_ID = Object.freeze(Object.fromEntries(BIKE_RARITIES.map((b) => [b.id, b])));
  const BIKE_BY_ITEM_ID = Object.freeze(Object.fromEntries(BIKE_RARITIES.map((b) => [b.itemId, b])));

  // Tabela oficial de Tiers da Outland (shared/outland-tiers.mjs)
  const OUTLAND_TIERS = Object.freeze([
    { tier: 1, minLevel: 150, mult: 1.0 },
    { tier: 2, minLevel: 500, mult: 1.1 },
    { tier: 3, minLevel: 750, mult: 1.15 },
    { tier: 4, minLevel: 1000, mult: 1.25 },
    { tier: 5, minLevel: 1250, mult: 1.3 },
    { tier: 6, minLevel: 1500, mult: 1.5 },
    { tier: 7, minLevel: 1800, mult: 1.65 },
    { tier: 8, minLevel: 2000, mult: 1.85 },
    { tier: 9, minLevel: 2250, mult: 2.0 },
    { tier: 10, minLevel: 2500, mult: 2.15 },
    { tier: 11, minLevel: 3000, mult: 2.3 },
    { tier: 12, minLevel: 3250, mult: 2.45 },
    { tier: 13, minLevel: 3500, mult: 2.6 },
    { tier: 14, minLevel: 4000, mult: 2.75 },
    { tier: 15, minLevel: 5000, mult: 3.0 },
    { tier: 16, minLevel: 6000, mult: 3.25 },
    { tier: 17, minLevel: 7500, mult: 3.5 },
    { tier: 18, minLevel: 10000, mult: 4.0 },
  ]);

  // Taxas base oficiais da Outland 1 (pokepedia.mjs / shared/outland.mjs)
  const OUTLAND_BASE_DROP_RATES = Object.freeze({
    [ITEM_IDS.KEY_FRAG]: 0.000004,         // 1 / 250.000
    [ITEM_IDS.SHINY_STONE_FRAG]: 0.000004, // 1 / 250.000
    [ITEM_IDS.BIKE_FRAG]: 0.000004,        // 1 / 250.000
    [ITEM_IDS.BOSS_TOKEN]: 0.0001,         // 1 / 10.000
  });

  // Fallback SOMENTE de referência (print do mercado de 13/12/2026) — SEMPRE sinalizado como referência se faltar cotação ao vivo.
  // Bicicletas prontas (70080–70084) NÃO têm fallback inventado: exigem cotação ao vivo de market.itens.
  const REFERENCE_ITEM_PRICES = Object.freeze({
    [ITEM_IDS.ZMOVE_FRAG]: { nome: 'Frag. de Z-Move', gold: 1_720_000_000, orbs: 280, refDate: '13/12' },
    [ITEM_IDS.AOE_PIECE]: { nome: 'AoE TM Disk Piece', gold: 3_600_000_000, orbs: 484, refDate: '13/12' },
    [ITEM_IDS.KEY_FRAG]: { nome: 'Frag. de Chave', gold: 788_000_000, orbs: 126, refDate: '13/12' },
    [ITEM_IDS.SHINY_STONE_FRAG]: { nome: 'Frag. de Shiny Stone', gold: 318_000_000, orbs: 52, refDate: '13/12' },
    [ITEM_IDS.BIKE_FRAG]: { nome: 'Frag. de Bicicleta', gold: 697_000_000, orbs: 101, refDate: '13/12' },
    [ITEM_IDS.MEGA_FRAG]: { nome: 'Frag. de MEGA Stone', gold: 760_000_000, orbs: 98, refDate: '13/12' },
    [ITEM_IDS.MEGA_SHINY_FRAG]: { nome: 'Frag. de MEGA Shiny', gold: 3_920_000_000, orbs: 609, refDate: '13/12' },
  });

  // Espécies recomendadas para Shiny Farmer (sem inventar preços — preços vêm do cache real de vendas + vitrine ao vivo)
  const SHINY_FARMER_LINES = Object.freeze([
    {
      key: 'volcarona',
      finalId: 637,
      finalName: 'Volcarona',
      preEvoIds: [636],
      preEvoNames: ['Larvesta'],
      types: ['BUG', 'FIRE'],
      offStatName: 'SP.ATK',
      offStatBase: 135,
      speedBase: 100,
      bst: 550,
      role: 'Melhor custo-benefício DPS Especial',
      stoneNeededPreEvo: 'Shiny Stone (Bug/Fire)',
    },
    {
      key: 'infernape',
      finalId: 392,
      finalName: 'Infernape',
      preEvoIds: [390, 391],
      preEvoNames: ['Chimchar', 'Monferno'],
      types: ['FIRE', 'FIGHTING'],
      offStatName: 'ATK/SP.ATK',
      offStatBase: 104,
      speedBase: 108,
      bst: 534,
      role: 'Misto veloz · ótimo custo de entrada via Chimchar',
      stoneNeededPreEvo: 'Shiny Stone (Fire/Fighting)',
    },
    {
      key: 'alakazam',
      finalId: 65,
      finalName: 'Alakazam',
      preEvoIds: [63, 64],
      preEvoNames: ['Abra', 'Kadabra'],
      types: ['PSYCHIC'],
      offStatName: 'SP.ATK',
      offStatBase: 135,
      speedBase: 120,
      bst: 500,
      role: 'CD no teto (Spd 120) · alto Sp.Atk, papel contra Dark',
      stoneNeededPreEvo: 'Shiny Stone (Psychic)',
    },
    {
      key: 'dragonite',
      finalId: 149,
      finalName: 'Dragonite',
      preEvoIds: [147, 148],
      preEvoNames: ['Dratini', 'Dragonair'],
      types: ['DRAGON', 'FLYING'],
      offStatName: 'ATK',
      offStatBase: 134,
      speedBase: 80,
      bst: 600,
      role: 'Pseudo-lendário resistente (BST 600) p/ hunts altas',
      stoneNeededPreEvo: 'Shiny Stone (Dragon/Flying)',
    },
    {
      key: 'blaziken',
      finalId: 257,
      finalName: 'Blaziken',
      preEvoIds: [255, 256],
      preEvoNames: ['Torchic', 'Combusken'],
      types: ['FIRE', 'FIGHTING'],
      offStatName: 'ATK',
      offStatBase: 120,
      speedBase: 80,
      bst: 530,
      role: 'Forte DPS físico Fire/Fighting (entry via Torchic)',
      stoneNeededPreEvo: 'Shiny Stone (Fire/Fighting)',
    },
    {
      key: 'gyarados',
      finalId: 130,
      finalName: 'Gyarados',
      preEvoIds: [129],
      preEvoNames: ['Magikarp'],
      types: ['WATER', 'FLYING'],
      offStatName: 'ATK',
      offStatBase: 125,
      speedBase: 81,
      bst: 540,
      role: 'Boa sobrevivência + entrada barata via Magikarp',
      stoneNeededPreEvo: 'Shiny Stone (Water)',
    },
    {
      key: 'garchomp',
      finalId: 445,
      finalName: 'Garchomp',
      preEvoIds: [443, 444],
      preEvoNames: ['Gible', 'Gabite'],
      types: ['DRAGON', 'GROUND'],
      offStatName: 'ATK',
      offStatBase: 130,
      speedBase: 102,
      bst: 600,
      role: 'Top tier BST 600 + Spd 102 (mais caro, altíssima liquidez)',
      stoneNeededPreEvo: 'Shiny Stone (Dragon/Ground)',
    },
    {
      key: 'sceptile',
      finalId: 254,
      finalName: 'Sceptile',
      preEvoIds: [252, 253],
      preEvoNames: ['Treecko', 'Grovyle'],
      types: ['GRASS'],
      offStatName: 'SP.ATK',
      offStatBase: 105,
      speedBase: 120,
      bst: 530,
      role: 'Spd 120 (ótimo desconto CD) p/ hunts Water/Ground',
      stoneNeededPreEvo: 'Shiny Stone (Grass)',
    },
  ]);

  const ALL_SHINY_FARMER_SPECIES_IDS = Object.freeze(
    SHINY_FARMER_LINES.flatMap((l) => [l.finalId, ...l.preEvoIds]),
  );

  const DEFAULT_STRATEGY_CONFIG = Object.freeze({
    goals: {
      zmove_tyra: { enabled: true, priority: 1, targetPieces: 10, maxGold: 18_000_000_000, maxOrbs: 3000 },
      bicicletas: { enabled: true, priority: 2, targetCount: 4, maxGold: 6_500_000_000, maxOrbs: 950, minRarity: 'comum' },
      xp_levels: { enabled: true, priority: 3, targets: { c1: 4000, c2: 2000, c3: 2000, c4: 2000 } },
      shiny_farmers: { enabled: true, priority: 4, targetAccounts: ['c2', 'c3', 'c4'], maxGold: 12_000_000_000, maxOrbs: 1800, minNota: 4.5 },
      mega_tyra: { enabled: false, priority: 5, targetPieces: 10, maxGold: 40_000_000_000, maxOrbs: 6200 },
    },
    outland: {
      minFarmEventPct: 20, // Regra do usuário (+20%), avaliada criticamente por conta
      ignoreIfXpEventHigher: true,
      assumedKillsPerHour: 2400, // Fallback transparente quando a conta não tem taxa medida
      accountMinFarmPct: { c1: 50, c2: 20, c3: 20, c4: 25 },
    },
    buyRadar: {
      zmoveMaxUnitGold: 1_750_000_000,
      zmoveMaxUnitOrbs: 280,
      bikeMaxGold: 6_000_000_000,
      bikeMaxOrbs: 880,
      shinyMaxOrbs: 1800,
      shinyMaxGold: 12_000_000_000,
      shinyMinNota: 4.5,
      shinyIncludePreEvo: true,
      pollShinyEnabled: true,
    },
  });

  function parseValorCurto(raw, fallback = 0) {
    if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.round(raw));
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

  function formatGoldCurto(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '--';
    const abs = Math.abs(n);
    const sign = n < 0 ? '-' : '';
    if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
    if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(1)}M`;
    if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
    return `${sign}${Math.round(abs)}`;
  }

  function formatDuracaoHoras(h) {
    if (h == null || !Number.isFinite(Number(h)) || Number(h) < 0) return '--';
    const hrs = Number(h);
    if (hrs === 0) return 'Alcançado';
    if (hrs < 1) return `${Math.max(1, Math.round(hrs * 60))}m`;
    if (hrs < 48) return `${hrs.toFixed(1)}h`;
    const dias = Math.floor(hrs / 24);
    const rem = Math.round(hrs % 24);
    return rem > 0 ? `${dias}d ${rem}h` : `${dias}d`;
  }

  function clampNum(v, min, max, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  // Fórmulas oficiais do PokeIdle
  function xpDoNivel(level) {
    const lv = Math.max(1, Number(level) || 1);
    return Math.round(13500 * Math.pow(lv / 150, 1.25));
  }

  function ouroPorKillDoNivel(level) {
    const lv = Math.max(1, Number(level) || 1);
    return Math.round(36 * Math.pow(lv, 0.6006));
  }

  function xpTotalParaNivel(level) {
    const L = Math.max(1, Math.floor(Number(level) || 1));
    if (L <= 1) return 0;
    return Math.round((50 / 3) * (L ** 3 - 6 * L ** 2 + 17 * L - 12));
  }

  function descontoCooldownSpeedPct(baseSpeed, ivSpeed = 24) {
    const base = Math.max(1, Number(baseSpeed) || 50);
    const iv = clampNum(ivSpeed, 1, 32, 24);
    const pot = Math.min(7, base <= 120 ? (base / 20) : (6 + (base - 120) / 40));
    return Math.round((pot * (iv / 32)) * 100) / 100;
  }

  function tierOutlandDoNivel(level) {
    const lv = Math.max(1, Math.floor(Number(level) || 1));
    let cur = OUTLAND_TIERS[0];
    let next = null;
    for (let i = 0; i < OUTLAND_TIERS.length; i++) {
      if (lv >= OUTLAND_TIERS[i].minLevel) {
        cur = OUTLAND_TIERS[i];
        next = OUTLAND_TIERS[i + 1] || null;
      } else {
        next = OUTLAND_TIERS[i];
        break;
      }
    }
    const levelsToNext = next ? Math.max(0, next.minLevel - lv) : 0;
    const nextGainPct = next ? Math.round(((next.mult / cur.mult) - 1) * 1000) / 10 : 0;
    return {
      tier: cur.tier,
      minLevel: cur.minLevel,
      mult: cur.mult,
      nextTier: next ? next.tier : null,
      nextMinLevel: next ? next.minLevel : null,
      nextMult: next ? next.mult : null,
      levelsToNext,
      nextGainPct,
    };
  }

  function normalizarConfigEstrategia(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const d = DEFAULT_STRATEGY_CONFIG;
    const gIn = src.goals && typeof src.goals === 'object' ? src.goals : {};
    const oIn = src.outland && typeof src.outland === 'object' ? src.outland : {};
    const bIn = src.buyRadar && typeof src.buyRadar === 'object' ? src.buyRadar : {};

    const targetsIn = gIn.xp_levels?.targets && typeof gIn.xp_levels.targets === 'object' ? gIn.xp_levels.targets : {};
    const accMinIn = oIn.accountMinFarmPct && typeof oIn.accountMinFarmPct === 'object' ? oIn.accountMinFarmPct : {};

    return {
      goals: {
        zmove_tyra: {
          enabled: gIn.zmove_tyra?.enabled !== false,
          priority: Math.round(clampNum(gIn.zmove_tyra?.priority, 1, 5, d.goals.zmove_tyra.priority)),
          targetPieces: Math.round(clampNum(gIn.zmove_tyra?.targetPieces, 1, 50, d.goals.zmove_tyra.targetPieces)),
          maxGold: parseValorCurto(gIn.zmove_tyra?.maxGold, d.goals.zmove_tyra.maxGold),
          maxOrbs: Math.round(clampNum(gIn.zmove_tyra?.maxOrbs, 0, 100000, d.goals.zmove_tyra.maxOrbs)),
        },
        bicicletas: {
          enabled: gIn.bicicletas?.enabled !== false,
          priority: Math.round(clampNum(gIn.bicicletas?.priority, 1, 5, d.goals.bicicletas.priority)),
          targetCount: Math.round(clampNum(gIn.bicicletas?.targetCount, 1, 4, d.goals.bicicletas.targetCount)),
          maxGold: parseValorCurto(gIn.bicicletas?.maxGold, d.goals.bicicletas.maxGold),
          maxOrbs: Math.round(clampNum(gIn.bicicletas?.maxOrbs, 0, 100000, d.goals.bicicletas.maxOrbs)),
          minRarity: BIKE_BY_ID[String(gIn.bicicletas?.minRarity || 'comum')] ? String(gIn.bicicletas.minRarity) : 'comum',
        },
        xp_levels: {
          enabled: gIn.xp_levels?.enabled !== false,
          priority: Math.round(clampNum(gIn.xp_levels?.priority, 1, 5, d.goals.xp_levels.priority)),
          targets: {
            c1: Math.round(clampNum(targetsIn.c1, 100, 99999, d.goals.xp_levels.targets.c1)),
            c2: Math.round(clampNum(targetsIn.c2, 100, 99999, d.goals.xp_levels.targets.c2)),
            c3: Math.round(clampNum(targetsIn.c3, 100, 99999, d.goals.xp_levels.targets.c3)),
            c4: Math.round(clampNum(targetsIn.c4, 100, 99999, d.goals.xp_levels.targets.c4)),
          },
        },
        shiny_farmers: {
          enabled: gIn.shiny_farmers?.enabled !== false,
          priority: Math.round(clampNum(gIn.shiny_farmers?.priority, 1, 5, d.goals.shiny_farmers.priority)),
          targetAccounts: Array.isArray(gIn.shiny_farmers?.targetAccounts) && gIn.shiny_farmers.targetAccounts.length
            ? gIn.shiny_farmers.targetAccounts.map((x) => String(x).toLowerCase()).filter((x) => ['c1', 'c2', 'c3', 'c4'].includes(x))
            : [...d.goals.shiny_farmers.targetAccounts],
          maxGold: parseValorCurto(gIn.shiny_farmers?.maxGold, d.goals.shiny_farmers.maxGold),
          maxOrbs: Math.round(clampNum(gIn.shiny_farmers?.maxOrbs, 0, 100000, d.goals.shiny_farmers.maxOrbs)),
          minNota: Math.round(clampNum(gIn.shiny_farmers?.minNota, 1, 9.5, d.goals.shiny_farmers.minNota) * 10) / 10,
        },
        mega_tyra: {
          enabled: !!gIn.mega_tyra?.enabled,
          priority: Math.round(clampNum(gIn.mega_tyra?.priority, 1, 5, d.goals.mega_tyra.priority)),
          targetPieces: Math.round(clampNum(gIn.mega_tyra?.targetPieces, 1, 50, d.goals.mega_tyra.targetPieces)),
          maxGold: parseValorCurto(gIn.mega_tyra?.maxGold, d.goals.mega_tyra.maxGold),
          maxOrbs: Math.round(clampNum(gIn.mega_tyra?.maxOrbs, 0, 100000, d.goals.mega_tyra.maxOrbs)),
        },
      },
      outland: {
        minFarmEventPct: Math.round(clampNum(oIn.minFarmEventPct, 0, 300, d.outland.minFarmEventPct)),
        ignoreIfXpEventHigher: oIn.ignoreIfXpEventHigher !== false,
        assumedKillsPerHour: Math.round(clampNum(oIn.assumedKillsPerHour, 400, 12000, d.outland.assumedKillsPerHour)),
        accountMinFarmPct: {
          c1: Math.round(clampNum(accMinIn.c1, 0, 300, d.outland.accountMinFarmPct.c1)),
          c2: Math.round(clampNum(accMinIn.c2, 0, 300, d.outland.accountMinFarmPct.c2)),
          c3: Math.round(clampNum(accMinIn.c3, 0, 300, d.outland.accountMinFarmPct.c3)),
          c4: Math.round(clampNum(accMinIn.c4, 0, 300, d.outland.accountMinFarmPct.c4)),
        },
      },
      buyRadar: {
        zmoveMaxUnitGold: parseValorCurto(bIn.zmoveMaxUnitGold, d.buyRadar.zmoveMaxUnitGold),
        zmoveMaxUnitOrbs: Math.round(clampNum(bIn.zmoveMaxUnitOrbs, 1, 100000, d.buyRadar.zmoveMaxUnitOrbs)),
        bikeMaxGold: parseValorCurto(bIn.bikeMaxGold, d.buyRadar.bikeMaxGold),
        bikeMaxOrbs: Math.round(clampNum(bIn.bikeMaxOrbs, 1, 100000, d.buyRadar.bikeMaxOrbs)),
        shinyMaxOrbs: Math.round(clampNum(bIn.shinyMaxOrbs, 1, 100000, d.buyRadar.shinyMaxOrbs)),
        shinyMaxGold: parseValorCurto(bIn.shinyMaxGold, d.buyRadar.shinyMaxGold),
        shinyMinNota: Math.round(clampNum(bIn.shinyMinNota, 1, 9.5, d.buyRadar.shinyMinNota) * 10) / 10,
        shinyIncludePreEvo: bIn.shinyIncludePreEvo !== false,
        pollShinyEnabled: bIn.pollShinyEnabled !== false,
      },
    };
  }

  /**
   * Resolve preço real de um item (Gold e Gemas), marcando claramente se veio de `market.itens` ao vivo,
   * cache antigo (stale), referência 13/12 ou sem dados.
   */
  function resolverPrecoItem(itemId, marketItemPrices = {}, nowMs = Date.now(), { allowRefFallback = true } = {}) {
    const id = Number(itemId);
    const live = marketItemPrices?.[id] || marketItemPrices?.[String(id)] || null;
    const ref = allowRefFallback ? (REFERENCE_ITEM_PRICES[id] || null) : null;

    const liveGold = Number(live?.minGold ?? live?.refGold ?? live?.mediaGold ?? 0) || null;
    const liveMediaGold = Number(live?.mediaGold ?? 0) || null;
    const liveOrb = Number(live?.minOrb ?? live?.refOrb ?? live?.mediaOrb ?? 0) || null;
    const liveMediaOrb = Number(live?.mediaOrb ?? 0) || null;
    const updatedAt = Number(live?.updatedAt || 0) || null;
    const ageMs = updatedAt ? Math.max(0, nowMs - updatedAt) : null;
    const stale = updatedAt ? ageMs > STALE_MARKET_MS : true;

    if (liveGold != null || liveOrb != null) {
      return {
        itemId: id,
        nome: live?.nome || ref?.nome || BIKE_BY_ITEM_ID[id]?.rotulo || `Item #${id}`,
        gold: liveGold ?? (ref?.gold ?? null),
        mediaGold: liveMediaGold,
        orbs: liveOrb ?? (ref?.orbs ?? null),
        mediaOrbs: liveMediaOrb,
        anuncios: live?.anuncios != null ? Number(live.anuncios) : null,
        unidades: live?.unidades != null ? Number(live.unidades) : null,
        source: stale ? 'cache_antigo' : 'ao_vivo',
        sourceLabel: stale ? `Cache (${Math.round(ageMs / 3_600_000)}h)` : 'Ao vivo',
        updatedAt,
        stale,
      };
    }

    if (ref) {
      return {
        itemId: id,
        nome: ref.nome,
        gold: ref.gold,
        mediaGold: null,
        orbs: ref.orbs,
        mediaOrbs: null,
        anuncios: null,
        unidades: null,
        source: 'referencia',
        sourceLabel: `Ref. ${ref.refDate} (desatual.)`,
        updatedAt: null,
        stale: true,
      };
    }

    return {
      itemId: id,
      nome: BIKE_BY_ITEM_ID[id]?.rotulo || `Item #${id}`,
      gold: null,
      mediaGold: null,
      orbs: null,
      mediaOrbs: null,
      anuncios: null,
      unidades: null,
      source: 'sem_dados',
      sourceLabel: 'Sem cotação',
      updatedAt: null,
      stale: true,
    };
  }

  function calcularMediana(arr) {
    if (!Array.isArray(arr) || !arr.length) return null;
    const sorted = [...arr].filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
    if (!sorted.length) return null;
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  }

  function calcularPercentil(arr, p) {
    if (!Array.isArray(arr) || !arr.length) return null;
    const sorted = [...arr].filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
    if (!sorted.length) return null;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
    return sorted[idx];
  }

  function ehZonaOutland(zone, huntObj = null) {
    if (huntObj && String(huntObj.area || huntObj.regiao || '').toLowerCase() === 'outland') return true;
    const z = String(zone || '').trim().toLowerCase();
    if (!z) return false;
    return /^outland/.test(z) || /^(brave|tribal|ancient|war|furious|enigmatic|charged|magnetic|evil|freezing|psy|heavy|dark|fierce|shadow|crimson|iron|toxic|wild|elder|savage)_/.test(z);
  }

  function acharZonaOutlandCatalogo(huntsCatalog = []) {
    const list = Array.isArray(huntsCatalog) ? huntsCatalog : [];
    const realOutland = list.find((h) => h && h.slug && String(h.slug) !== 'outland_1' && String(h.area || h.regiao || '').toLowerCase() === 'outland');
    if (realOutland) return String(realOutland.slug);
    const anyOutland = list.find((h) => h && h.slug && String(h.area || h.regiao || '').toLowerCase() === 'outland');
    return anyOutland ? String(anyOutland.slug) : 'brave_blastoise';
  }

  function extrairAtivoConta(acc) {
    const party = Array.isArray(acc?.partyProgress) && acc.partyProgress.length
      ? acc.partyProgress
      : (Array.isArray(acc?.partyPokemons) ? acc.partyPokemons : []);
    return party.find((p) => p && p.active) || party[0] || null;
  }

  function extrairBicicletaConta(acc) {
    const b = acc?.bicicleta && typeof acc.bicicleta === 'object' ? acc.bicicleta : null;
    if (!b) return { known: false, equipped: false, rarity: null, meta: null, ownedCount: 0 };
    const rar = b.equipadaRar && BIKE_BY_ID[b.equipadaRar] ? b.equipadaRar : null;
    return {
      known: true,
      equipped: !!(b.equipada || rar),
      rarity: rar,
      meta: rar ? BIKE_BY_ID[rar] : null,
      ownedCount: Math.max(0, Number(b.qtd ?? (Array.isArray(b.lista) ? b.lista.length : 0)) || 0),
    };
  }

  function normalizarContas(accounts = []) {
    const byId = new Map();
    for (const a of Array.isArray(accounts) ? accounts : []) {
      if (a && a.id) byId.set(String(a.id).toLowerCase(), a);
    }
    return ['c1', 'c2', 'c3', 'c4'].map((id) => byId.get(id) || {
      id,
      label: id.toUpperCase(),
      connected: false,
      source: 'offline',
      level: 0,
      gold: 0,
      orbs: 0,
      xpH: null,
      goldH: null,
      zone: '',
      aoeItems: {},
    });
  }

  function resumirVendasShiny(speciesId, salesBySpecies = {}, nowMs = Date.now()) {
    const list = Array.isArray(salesBySpecies?.[String(speciesId)]) ? salesBySpecies[String(speciesId)] : [];
    const shinySales = list.filter((s) => s && s.shiny && (Number(s.potencia) || 1) <= 3);
    const orbPrices = shinySales.filter((s) => s.moeda === 'orb' && s.preco > 0).map((s) => Number(s.preco));
    const goldPrices = shinySales.filter((s) => s.moeda === 'gold' && s.preco > 0).map((s) => Number(s.preco));
    const latestEm = shinySales.reduce((mx, s) => Math.max(mx, Number(s.em) || 0), 0) || null;
    const ageDays = latestEm ? Math.round(((nowMs - latestEm) / 86_400_000) * 10) / 10 : null;
    return {
      countTotal: shinySales.length,
      orbCount: orbPrices.length,
      orbP25: calcularPercentil(orbPrices, 0.25),
      orbMedian: calcularMediana(orbPrices),
      goldCount: goldPrices.length,
      goldP25: calcularPercentil(goldPrices, 0.25),
      goldMedian: calcularMediana(goldPrices),
      latestEm,
      ageDays,
      stale: ageDays != null ? ageDays > 14 : true,
    };
  }

  // =========================================================================
  // 1. PLANEJADOR DE OBJETIVOS ESTRATÉGICOS
  // =========================================================================
  function avaliarObjetivosEstrategicos({
    accounts = [],
    marketItemPrices = {},
    salesBySpecies = {},
    config = DEFAULT_STRATEGY_CONFIG,
    nowMs = Date.now(),
  } = {}) {
    const cfg = normalizarConfigEstrategia(config);
    const accs = normalizarContas(accounts);

    const qZmove = resolverPrecoItem(ITEM_IDS.ZMOVE_FRAG, marketItemPrices, nowMs);
    const qBikeFrag = resolverPrecoItem(ITEM_IDS.BIKE_FRAG, marketItemPrices, nowMs);
    const qBikeComum = resolverPrecoItem(ITEM_IDS.BIKE_COMUM, marketItemPrices, nowMs, { allowRefFallback: false });
    const qMegaShiny = resolverPrecoItem(ITEM_IDS.MEGA_SHINY_FRAG, marketItemPrices, nowMs);
    const qKey = resolverPrecoItem(ITEM_IDS.KEY_FRAG, marketItemPrices, nowMs);
    const qShinyFrag = resolverPrecoItem(ITEM_IDS.SHINY_STONE_FRAG, marketItemPrices, nowMs);

    let totalGold = 0;
    let totalOrbs = 0;
    let totalGoldH = 0;
    let zmoveFrags = 0;
    let bikeFrags = 0;
    let megaShinyFrags = 0;
    let rareStockGoldNet = 0;
    let rareStockOrbsNet = 0;

    const accountsWithBike = [];
    const accountsWithoutBike = [];
    const accountsUnknownBike = [];
    const accountsNeedingShiny = [];
    const accountsWithShiny = [];
    const perAccountResources = [];

    for (const acc of accs) {
      const items = acc.aoeItems && typeof acc.aoeItems === 'object' ? acc.aoeItems : {};
      const gold = Math.max(0, Number(acc.gold) || 0);
      const orbs = Math.max(0, Number(acc.orbs) || 0);
      const goldH = Math.max(0, Number(acc.goldH) || 0);
      const zm = Math.max(0, Math.floor(Number(items[ITEM_IDS.ZMOVE_FRAG] ?? items[String(ITEM_IDS.ZMOVE_FRAG)] ?? 0)));
      const bf = Math.max(0, Math.floor(Number(items[ITEM_IDS.BIKE_FRAG] ?? items[String(ITEM_IDS.BIKE_FRAG)] ?? 0)));
      const ms = Math.max(0, Math.floor(Number(items[ITEM_IDS.MEGA_SHINY_FRAG] ?? items[String(ITEM_IDS.MEGA_SHINY_FRAG)] ?? 0)));
      const kf = Math.max(0, Math.floor(Number(items[ITEM_IDS.KEY_FRAG] ?? items[String(ITEM_IDS.KEY_FRAG)] ?? 0)));
      const sf = Math.max(0, Math.floor(Number(items[ITEM_IDS.SHINY_STONE_FRAG] ?? items[String(ITEM_IDS.SHINY_STONE_FRAG)] ?? 0)));

      totalGold += gold;
      totalOrbs += orbs;
      totalGoldH += goldH;
      zmoveFrags += zm;
      bikeFrags += bf;
      megaShinyFrags += ms;

      // Estoque vendável (Chave + Shiny Stone Frag + Bike Frag se não guardar)
      if (kf > 0 && qKey.gold) rareStockGoldNet += kf * qKey.gold * (1 - MARKET_TAX);
      if (kf > 0 && qKey.orbs) rareStockOrbsNet += kf * qKey.orbs * (1 - MARKET_TAX);
      if (sf > 0 && qShinyFrag.gold) rareStockGoldNet += sf * qShinyFrag.gold * (1 - MARKET_TAX);
      if (sf > 0 && qShinyFrag.orbs) rareStockOrbsNet += sf * qShinyFrag.orbs * (1 - MARKET_TAX);

      const bike = extrairBicicletaConta(acc);
      if (!bike.known) accountsUnknownBike.push(acc.id);
      else if (bike.equipped) accountsWithBike.push({ id: acc.id, rarity: bike.rarity, label: bike.meta?.shortLabel || bike.rarity });
      else accountsWithoutBike.push(acc.id);

      const activePk = extrairAtivoConta(acc);
      if (cfg.goals.shiny_farmers.targetAccounts.includes(acc.id)) {
        if (activePk) {
          if (activePk.shiny) accountsWithShiny.push({ id: acc.id, name: activePk.nome, level: activePk.level });
          else accountsNeedingShiny.push({ id: acc.id, name: activePk.nome, level: activePk.level });
        }
      }

      perAccountResources.push({
        id: acc.id,
        nick: acc.nick || acc.label || acc.id.toUpperCase(),
        connected: !!acc.connected,
        source: acc.source || 'offline',
        level: Number(acc.level) || 0,
        gold,
        orbs,
        goldH,
        zmoveFrags: zm,
        bikeFrags: bf,
        bike,
        activePk: activePk ? { nome: activePk.nome, level: activePk.level, shiny: !!activePk.shiny, tmAoe: !!activePk.tmAoe, tmElemental: activePk.tmElemental || null } : null,
      });
    }

    // ---- Objetivo 1: Z-Move ROCK Tyranitar ----
    const zmCfg = cfg.goals.zmove_tyra;
    const zmNeed = Math.max(0, zmCfg.targetPieces - zmoveFrags);
    const zmUnitGold = qZmove.gold;
    const zmUnitOrbs = qZmove.orbs;
    const zmTotalGold = zmUnitGold ? zmNeed * zmUnitGold : null;
    const zmTotalOrbs = zmUnitOrbs ? zmNeed * zmUnitOrbs : null;
    const zmEquivGold = zmUnitGold ? totalGold / zmUnitGold : 0;
    const zmEquivOrbs = zmUnitOrbs ? totalOrbs / zmUnitOrbs : 0;
    const zmProgressEquiv = Math.min(zmCfg.targetPieces, zmoveFrags + zmEquivGold + zmEquivOrbs);
    const zmPct = Math.round((zmProgressEquiv / zmCfg.targetPieces) * 1000) / 10;
    const zmCanBuyNowOrbs = zmUnitOrbs ? Math.floor(totalOrbs / zmUnitOrbs) : 0;
    const zmCanBuyNowGold = zmUnitGold ? Math.floor(totalGold / zmUnitGold) : 0;
    const zmImpliedGoldPerOrb = (zmUnitGold && zmUnitOrbs) ? Math.round(zmUnitGold / zmUnitOrbs) : null;
    const zmOverBudget = (zmTotalGold != null && zmCfg.maxGold > 0 && zmTotalGold > zmCfg.maxGold)
      || (zmTotalOrbs != null && zmCfg.maxOrbs > 0 && zmTotalOrbs > zmCfg.maxOrbs);

    const zmNextAction = zmNeed === 0
      ? 'Você já tem 10× Frag. de Z-Move — fabrique o Z-Move ROCK (Físico) e aplique no Shiny Tyranitar!'
      : (zmCanBuyNowOrbs > 0 || zmCanBuyNowGold > 0)
        ? `Você já consegue comprar ${Math.max(zmCanBuyNowOrbs, zmCanBuyNowGold)}× Frag. de Z-Move agora (${zmCanBuyNowOrbs > 0 ? `${totalOrbs} 💎` : formatGoldCurto(totalGold) + ' Gold'}). Confira a menor cotação no Radar de Compras.`
        : `Faltam ${zmNeed} peças (${zmTotalGold ? formatGoldCurto(zmTotalGold) : '--'} Gold ou ${zmTotalOrbs ?? '--'} 💎). Mantenha C1 na melhor hunt XP/Gold + Casa #001703 Nv1000 e venda drops das alts em Gemas.`;

    // ---- Objetivo 2: Bicicletas (C1–C4) ----
    const bkCfg = cfg.goals.bicicletas;
    const bikesOwned = accountsWithBike.length;
    const bikesMissing = Math.max(0, bkCfg.targetCount - bikesOwned);
    const bikeCraftGold = qBikeFrag.gold ? qBikeFrag.gold * 10 : null;
    const bikeCraftOrbs = qBikeFrag.orbs ? qBikeFrag.orbs * 10 : null;
    const bikeUnitGold = qBikeComum.gold ?? bikeCraftGold;
    const bikeUnitOrbs = qBikeComum.orbs ?? bikeCraftOrbs;
    const bikeUnitSource = qBikeComum.source !== 'sem_dados' ? qBikeComum.source : qBikeFrag.source;
    const bikeUnitLabel = qBikeComum.source !== 'sem_dados'
      ? `Bike Comum (${qBikeComum.sourceLabel})`
      : `Craft 10× Frag (${qBikeFrag.sourceLabel})`;
    const bikePct = accountsUnknownBike.length === 4
      ? 0
      : Math.round((Math.min(bkCfg.targetCount, bikesOwned) / bkCfg.targetCount) * 1000) / 10;
    const bikeNextAction = accountsUnknownBike.length === 4
      ? 'Conecte as contas (PC ou Mini-PC atualizado) para detectar quais contas já têm Bicicleta equipada.'
      : bikesMissing === 0
        ? 'Todas as contas-alvo já têm Bicicleta equipada! Priorize Z-Move antes de fazer upgrade de raridade.'
        : `Prioridade de bike: ${accountsWithoutBike.map((x) => x.toUpperCase()).join(', ') || 'contas sem bike'}. Comum (+100% / 2× passo) dá o maior retorno por moeda — só compre se ficar abaixo do craft (${bikeCraftGold ? formatGoldCurto(bikeCraftGold) : '--'} / ${bikeCraftOrbs ?? '--'} 💎).`;

    // ---- Objetivo 3: Metas de Nível (XP) ----
    const xpCfg = cfg.goals.xp_levels;
    let xpDoneCount = 0;
    let xpPctSum = 0;
    const xpDetails = [];
    for (const acc of accs) {
      const target = xpCfg.targets[acc.id] || 2000;
      const lv = Number(acc.level) || 0;
      const pct = lv > 0 ? Math.min(100, Math.round((lv / target) * 1000) / 10) : 0;
      if (lv >= target) xpDoneCount++;
      xpPctSum += pct;
      xpDetails.push({ id: acc.id, level: lv, target, pct, missingLevels: Math.max(0, target - lv) });
    }
    const xpPct = Math.round((xpPctSum / accs.length) * 10) / 10;
    const lowestGapAcc = [...xpDetails].filter((x) => x.level > 0 && x.missingLevels > 0).sort((a, b) => a.missingLevels - b.missingLevels)[0];
    const xpNextAction = xpDoneCount === 4
      ? 'Todas as 4 contas atingiram a meta de nível atual — eleve as metas para o próximo tier de Outland!'
      : lowestGapAcc
        ? `${lowestGapAcc.id.toUpperCase()} está a ${lowestGapAcc.missingLevels} níveis da meta (${lowestGapAcc.level} → ${lowestGapAcc.target}). Veja a melhor zona liberada no Otimizador de XP.`
        : 'Conecte as contas para calcular distância exata e ETA de nível.';

    // ---- Objetivo 4: Shiny Farmers (Alts) ----
    const shCfg = cfg.goals.shiny_farmers;
    const topBenchmarks = SHINY_FARMER_LINES.map((line) => {
      const finalSales = resumirVendasShiny(line.finalId, salesBySpecies, nowMs);
      const preSales = line.preEvoIds.map((pid) => ({ id: pid, ...resumirVendasShiny(pid, salesBySpecies, nowMs) }));
      const cheapestPreOrb = preSales.map((p) => p.orbMedian).filter((n) => n > 0).sort((a, b) => a - b)[0] || null;
      return {
        key: line.key,
        name: line.finalName,
        orbMedian: finalSales.orbMedian,
        preOrbMedian: cheapestPreOrb,
        sampleCount: finalSales.orbCount + preSales.reduce((s, p) => s + p.orbCount, 0),
      };
    }).filter((b) => b.orbMedian || b.preOrbMedian);

    const cheapestFarmerOrbs = topBenchmarks
      .map((b) => Math.min(b.orbMedian || 1e9, b.preOrbMedian || 1e9))
      .filter((n) => n < 1e9)
      .sort((a, b) => a - b)[0] || null;
    const shTargetTotal = Math.max(1, shCfg.targetAccounts.length);
    const shPct = Math.round((Math.min(shTargetTotal, accountsWithShiny.length) / shTargetTotal) * 1000) / 10;
    const shNextAction = accountsNeedingShiny.length === 0 && accountsWithShiny.length > 0
      ? `Alts-alvo já possuem Shiny ativo (${accountsWithShiny.map((a) => `${a.id.toUpperCase()}: ${a.name}`).join(', ')}).`
      : `Faltam Shiny Farmers em: ${accountsNeedingShiny.length ? accountsNeedingShiny.map((a) => a.id.toUpperCase()).join(', ') : shCfg.targetAccounts.map((x) => x.toUpperCase()).join(', ')}. ${cheapestFarmerOrbs ? `Mediana observada a partir de ~${cheapestFarmerOrbs} 💎 (pré-evo + Shiny Stone).` : 'Sincronize histórico no mercado para cotar.'} Mantenha abaixo da prioridade do Z-Move.`;

    // ---- Objetivo 5: Mega Shiny Tyranitar (pós-Z-Move) ----
    const mgCfg = cfg.goals.mega_tyra;
    const mgNeed = Math.max(0, mgCfg.targetPieces - megaShinyFrags);
    const mgTotalGold = qMegaShiny.gold ? mgNeed * qMegaShiny.gold : null;
    const mgTotalOrbs = qMegaShiny.orbs ? mgNeed * qMegaShiny.orbs : null;
    const mgPct = Math.round((Math.min(mgCfg.targetPieces, megaShinyFrags) / mgCfg.targetPieces) * 1000) / 10;

    const goalsList = [
      {
        id: 'zmove_tyra',
        title: 'Z-Move ROCK · Shiny Tyranitar',
        badge: 'Prioridade PvP + Hunt',
        enabled: zmCfg.enabled,
        priority: zmCfg.priority,
        progressPct: zmPct,
        progressLabel: `${zmoveFrags}/${zmCfg.targetPieces} peças (+${(zmEquivGold + zmEquivOrbs).toFixed(1)} em saldo)`,
        ownedLabel: `${zmoveFrags} peça(s) na mochila`,
        estCostGold: zmTotalGold,
        estCostOrbs: zmTotalOrbs,
        unitGold: zmUnitGold,
        unitOrbs: zmUnitOrbs,
        impliedGoldPerOrb: zmImpliedGoldPerOrb,
        maxGold: zmCfg.maxGold,
        maxOrbs: zmCfg.maxOrbs,
        overBudget: zmOverBudget,
        priceSource: qZmove.source,
        priceSourceLabel: qZmove.sourceLabel,
        nextAction: zmNextAction,
        alternatives: [
          'Enquanto junta para o Z-Move: manter Tyranitar (já com AoE 11×11) farmando XP/Gold na melhor hunt liberada.',
          'Garantir 1 Bicicleta Comum por conta que ainda não tiver (dobra a velocidade de passos na hunt).',
          'Subir C2/C3/C4 até Nv 2000–2250 (Tier 8–9 de Outland: ×1,85–×2,0 permanente).',
        ],
      },
      {
        id: 'bicicletas',
        title: 'Bicicletas (C1–C4)',
        badge: '2× Velocidade Hunt',
        enabled: bkCfg.enabled,
        priority: bkCfg.priority,
        progressPct: bikePct,
        progressLabel: accountsUnknownBike.length === 4
          ? 'Aguardando sync de contas'
          : `${bikesOwned}/${bkCfg.targetCount} equipadas (${bikeFrags} frag. na bolsa)`,
        ownedLabel: accountsWithBike.length
          ? accountsWithBike.map((b) => `${b.id.toUpperCase()}: ${b.label}`).join(' · ')
          : (accountsUnknownBike.length === 4 ? 'Sem leitura ao vivo' : 'Nenhuma equipada'),
        estCostGold: bikeUnitGold ? bikeUnitGold * bikesMissing : null,
        estCostOrbs: bikeUnitOrbs ? bikeUnitOrbs * bikesMissing : null,
        unitGold: bikeUnitGold,
        unitOrbs: bikeUnitOrbs,
        maxGold: bkCfg.maxGold,
        maxOrbs: bkCfg.maxOrbs,
        overBudget: !!(bikeUnitGold && bkCfg.maxGold && bikeUnitGold > bkCfg.maxGold),
        priceSource: bikeUnitSource,
        priceSourceLabel: bikeUnitLabel,
        nextAction: bikeNextAction,
      },
      {
        id: 'xp_levels',
        title: 'Farm de XP · Metas de Nível',
        badge: 'Tiers Permanentes',
        enabled: xpCfg.enabled,
        priority: xpCfg.priority,
        progressPct: xpPct,
        progressLabel: `${xpDoneCount}/4 contas na meta (${xpDetails.map((d) => `${d.id.toUpperCase()} ${d.level || '--'}/${d.target}`).join(' · ')})`,
        ownedLabel: `Média ${xpPct}%`,
        estCostGold: 0,
        estCostOrbs: 0,
        priceSource: 'ao_vivo',
        priceSourceLabel: 'Custo zero (tempo)',
        nextAction: xpNextAction,
        xpDetails,
      },
      {
        id: 'shiny_farmers',
        title: 'Shiny Farmers (Alts)',
        badge: '3× Stats · Hunts Altas',
        enabled: shCfg.enabled,
        priority: shCfg.priority,
        progressPct: shPct,
        progressLabel: `${accountsWithShiny.length}/${shTargetTotal} alts com Shiny ativo`,
        ownedLabel: accountsWithShiny.length ? accountsWithShiny.map((a) => `${a.id.toUpperCase()}: ${a.name}`).join(', ') : 'Nenhum detectado nas alts',
        estCostGold: null,
        estCostOrbs: cheapestFarmerOrbs ? cheapestFarmerOrbs * Math.max(1, shTargetTotal - accountsWithShiny.length) : null,
        maxGold: shCfg.maxGold,
        maxOrbs: shCfg.maxOrbs,
        overBudget: !!(cheapestFarmerOrbs && shCfg.maxOrbs && cheapestFarmerOrbs > shCfg.maxOrbs),
        priceSource: cheapestFarmerOrbs ? 'cache' : 'sem_dados',
        priceSourceLabel: cheapestFarmerOrbs ? 'Histórico real (cache)' : 'Sem histórico Shiny',
        nextAction: shNextAction,
      },
      {
        id: 'mega_tyra',
        title: 'Mega Shiny Tyranitar (Pós-Z-Move)',
        badge: 'Endgame Top 200',
        enabled: mgCfg.enabled,
        priority: mgCfg.priority,
        progressPct: mgPct,
        progressLabel: `${megaShinyFrags}/${mgCfg.targetPieces} Frag. Mega Shiny`,
        ownedLabel: `${megaShinyFrags} peça(s)`,
        estCostGold: mgTotalGold,
        estCostOrbs: mgTotalOrbs,
        unitGold: qMegaShiny.gold,
        unitOrbs: qMegaShiny.orbs,
        maxGold: mgCfg.maxGold,
        maxOrbs: mgCfg.maxOrbs,
        overBudget: false,
        priceSource: qMegaShiny.source,
        priceSourceLabel: qMegaShiny.sourceLabel,
        nextAction: mgCfg.enabled
          ? `Faltam ${mgNeed} Frag. de MEGA Shiny (#70015). Só iniciar compra após fechar Z-Move ROCK.`
          : 'Pausado até concluir o Z-Move ROCK do Tyranitar (ative quando quiser acompanhar).',
      },
    ].sort((a, b) => (Number(b.enabled) - Number(a.enabled)) || (a.priority - b.priority));

    const activeTopGoal = goalsList.find((g) => g.enabled && g.progressPct < 100) || goalsList[0];

    const missingData = [];
    if (qZmove.source !== 'ao_vivo') missingData.push('Cotação ao vivo de Frag. de Z-Move (#59194) — sincronize market.itens com C1 conectada.');
    if (qBikeComum.source === 'sem_dados') missingData.push('Cotação ao vivo de Bicicletas prontas (#70080–70084) — sincronize market.itens.');
    if (accountsUnknownBike.length > 0) missingData.push(`Status de Bicicleta das contas offline/desatualizadas: ${accountsUnknownBike.map((x) => x.toUpperCase()).join(', ')}.`);

    return {
      updatedAt: nowMs,
      resources: {
        totalGold,
        totalOrbs,
        totalGoldH,
        zmoveFrags,
        bikeFrags,
        megaShinyFrags,
        rareStockGoldNet: Math.round(rareStockGoldNet),
        rareStockOrbsNet: Math.round(rareStockOrbsNet),
        perAccount: perAccountResources,
      },
      topRecommendation: activeTopGoal ? {
        goalId: activeTopGoal.id,
        title: activeTopGoal.title,
        action: activeTopGoal.nextAction,
      } : null,
      goals: goalsList,
      missingData,
    };
  }

  // =========================================================================
  // 2. OTIMIZADOR DE XP (C1–C4)
  // =========================================================================
  function acharMelhorZonaXpCatalogo(level, huntsCatalog = []) {
    const lv = Math.max(1, Math.floor(Number(level) || 1));
    const list = Array.isArray(huntsCatalog) ? huntsCatalog : [];
    const eligible = list.filter((h) => {
      if (!h || !h.slug) return false;
      const area = String(h.area || h.regiao || '').toLowerCase();
      if (area === 'outland' || ehZonaOutland(h.slug)) return false;
      const hLv = Number(h.nivel) || 1;
      return hLv <= lv;
    });
    if (!eligible.length) return null;
    eligible.sort((a, b) => (Number(b.nivel) || 0) - (Number(a.nivel) || 0));
    return eligible[0];
  }

  function avaliarOtimizadorXp({
    accounts = [],
    huntsCatalog = [],
    config = DEFAULT_STRATEGY_CONFIG,
    nowMs = Date.now(),
  } = {}) {
    const cfg = normalizarConfigEstrategia(config);
    const accs = normalizarContas(accounts);
    const huntBySlug = new Map();
    for (const h of Array.isArray(huntsCatalog) ? huntsCatalog : []) {
      if (h && h.slug) huntBySlug.set(String(h.slug), h);
    }

    const rows = [];
    let totalXpH = 0;

    for (const acc of accs) {
      const lv = Math.max(0, Math.floor(Number(acc.level) || 0));
      const targetLv = cfg.goals.xp_levels.targets[acc.id] || 2000;
      const zoneSlug = String(acc.zone || '').trim();
      const curHunt = zoneSlug ? huntBySlug.get(zoneSlug) : null;
      const inOutland = ehZonaOutland(zoneSlug, curHunt);
      const curZoneLv = inOutland ? 150 : (Number(curHunt?.nivel) || 0);
      const extBestSlug = String(acc.extBestXpSlug || '').trim();
      const extBestHunt = extBestSlug ? huntBySlug.get(extBestSlug) : null;
      const catalogBestHunt = lv > 0 ? acharMelhorZonaXpCatalogo(lv, huntsCatalog) : null;
      const bestHunt = extBestHunt || catalogBestHunt;
      const bestSource = extBestHunt ? 'ext_hunt_viavel' : (catalogBestHunt ? 'catalogo_nivel' : 'sem_dados');

      const bike = extrairBicicletaConta(acc);
      const activePk = extrairAtivoConta(acc);
      const hasVip = !!acc.vip?.ativo;
      const hasAoe = !!activePk?.tmAoe;
      const xpH = acc.xpH != null && Number.isFinite(Number(acc.xpH)) ? Math.max(0, Number(acc.xpH)) : null;
      if (xpH != null) totalXpH += xpH;

      // Benchmark conservador de XP/h esperado na zona atual (para detectar farm abaixo do esperado)
      // Base: ~1.500 kills/h sem bike, ×1.55 com bike Comum+, ×1.45 com AoE, ×1.5 com VIP
      const bikeFactor = bike.equipped ? Math.min(1.9, 1 + (bike.meta?.speedBonusPct || 100) / 180) : 1.0;
      const aoeFactor = hasAoe ? 1.45 : 1.0;
      const vipFactor = hasVip ? 1.5 : 1.0;
      const estKillsH = Math.round(1500 * bikeFactor * aoeFactor);

      const curXpKill = curZoneLv > 0 ? xpDoNivel(curZoneLv) : null;
      const bestXpKill = bestHunt ? xpDoNivel(Number(bestHunt.nivel) || 1) : null;
      const expectedCurXpH = curXpKill ? Math.round(curXpKill * estKillsH * vipFactor) : null;
      const potentialBestXpH = bestXpKill ? Math.round(bestXpKill * estKillsH * vipFactor) : null;

      // Distância exata e ETA para nível alvo
      const xpTarget = xpTotalParaNivel(targetLv);
      const xpNow = (acc.xp != null && Number(acc.xp) > xpTotalParaNivel(lv)) ? Number(acc.xp) : (lv > 0 ? xpTotalParaNivel(lv) : 0);
      const xpMissing = lv > 0 ? Math.max(0, xpTarget - xpNow) : null;
      const etaHours = (xpMissing != null && xpMissing === 0)
        ? 0
        : (xpMissing != null && xpH && xpH > 0 ? xpMissing / xpH : null);

      const paceRatio = (xpH != null && expectedCurXpH && expectedCurXpH > 0) ? (xpH / expectedCurXpH) : null;
      const potentialGainX = (curXpKill && bestXpKill && curXpKill > 0) ? Math.round((bestXpKill / curXpKill) * 10) / 10 : null;

      let status = 'offline';
      let statusLabel = 'Offline';
      let advice = 'Conecte a conta no PC ou Mini-PC para medir XP/h real.';

      if (acc.connected) {
        if (acc.noCentro) {
          status = 'atencao';
          statusLabel = 'No Centro';
          advice = 'Conta parada no Centro Pokémon — envie para a melhor hunt liberada.';
        } else if (acc.inTower) {
          status = 'ok';
          statusLabel = 'Na Torre';
          advice = 'Subindo Torre Eterna (XP/h de hunt pausado temporariamente).';
        } else if (inOutland) {
          status = 'outland';
          statusLabel = 'Na Outland';
          advice = bestHunt
            ? `Na Outland (Nv 150 = ${xpDoNivel(150).toLocaleString('pt-BR')} XP/kill). Em ${bestHunt.nome} (Nv ${bestHunt.nivel}) renderia ~${potentialGainX}× mais XP/kill.`
            : 'Farmando Outland (Nv 150) — XP de nível muito baixo comparado a hunts normais.';
        } else if (xpH == null) {
          status = 'coletando';
          statusLabel = 'Medindo XP/h';
          advice = 'Aguardando 15–60s de batalhas para consolidar XP/h real.';
        } else if (xpH === 0) {
          status = 'falha';
          statusLabel = 'XP Parado';
          advice = 'Sem ganho de XP observado — verifique se o Pokémon está vivo/auto-revive ou se travou.';
        } else if (potentialGainX && potentialGainX >= 1.5 && bestHunt && bestHunt.slug !== zoneSlug) {
          status = 'atencao';
          statusLabel = 'Zona Subótima';
          advice = `Trocar p/ ${bestHunt.nome} (Nv ${bestHunt.nivel}) pode render até ${potentialGainX}× XP/kill${bestSource === 'catalogo_nivel' ? ' (confirme sobrevivência no /hunt)' : ' (confirmado viável no /hunt)'}.`;
        } else if (paceRatio != null && paceRatio < 0.6) {
          status = 'atencao';
          statusLabel = 'Abaixo do Esperado';
          advice = `XP/h atual (${formatGoldCurto(xpH)}/h) está ${Math.round((1 - paceRatio) * 100)}% abaixo do benchmark estimado (${formatGoldCurto(expectedCurXpH)}/h). Cheque poções, fraqueza de tipo ou se o Pokémon está morrendo.`;
        } else {
          status = 'ok';
          statusLabel = 'Ótimo Ritmo';
          advice = etaHours != null
            ? `Ritmo saudável. Previsão de Nv ${targetLv}: ${formatDuracaoHoras(etaHours)}${!bike.equipped && bike.known ? ' (uma Bike Comum quase dobraria a velocidade!)' : ''}.`
            : 'Ritmo saudável na zona atual.';
        }
      }

      rows.push({
        id: acc.id,
        nick: acc.nick || acc.label || acc.id.toUpperCase(),
        connected: !!acc.connected,
        source: acc.source || 'offline',
        level: lv,
        targetLevel: targetLv,
        zoneSlug,
        zoneDisplay: acc.zoneDisplay || curHunt?.nome || zoneSlug || '--',
        zoneLevel: curZoneLv || null,
        inOutland,
        xpH,
        goldH: acc.goldH != null ? Number(acc.goldH) : null,
        expectedCurXpH,
        paceRatio: paceRatio != null ? Math.round(paceRatio * 100) : null,
        bestZone: bestHunt ? {
          slug: bestHunt.slug,
          nome: bestHunt.nome,
          nivel: Number(bestHunt.nivel) || 1,
          xpPerKill: bestXpKill,
          source: bestSource,
        } : null,
        potentialBestXpH,
        potentialGainX,
        xpMissing,
        etaHours,
        etaLabel: formatDuracaoHoras(etaHours),
        bike,
        hasAoe,
        activeName: activePk?.nome || '',
        status,
        statusLabel,
        advice,
      });
    }

    const rankingByXpH = [...rows]
      .filter((r) => r.xpH != null && r.xpH > 0)
      .sort((a, b) => (b.xpH || 0) - (a.xpH || 0))
      .map((r, i) => ({ rank: i + 1, id: r.id, nick: r.nick, xpH: r.xpH }));

    const underperforming = rows.filter((r) => r.status === 'atencao' || r.status === 'falha');

    return {
      updatedAt: nowMs,
      totalXpH: Math.round(totalXpH),
      catalogCount: Array.isArray(huntsCatalog) ? huntsCatalog.length : 0,
      underperformingCount: underperforming.length,
      rankingByXpH,
      accounts: rows,
      missingData: [
        ...(huntsCatalog.length === 0 ? ['Catálogo de hunts (/hunt) ainda não sincronizado — conecte 1 conta para baixar as 1.049 hunts.'] : []),
        ...rows.filter((r) => r.connected && r.xpH == null).map((r) => `XP/h de ${r.id.toUpperCase()} ainda em medição inicial.`),
      ],
    };
  }

  // =========================================================================
  // 3. PLANEJADOR DE OUTLAND (EVENTO DE FARM +20%+)
  // =========================================================================
  function avaliarPlanejadorOutland({
    accounts = [],
    evento = null,
    huntsCatalog = [],
    marketItemPrices = {},
    config = DEFAULT_STRATEGY_CONFIG,
    nowMs = Date.now(),
  } = {}) {
    const cfg = normalizarConfigEstrategia(config);
    const accs = normalizarContas(accounts);

    const farmPct = Math.max(0, Number(evento?.farmPct) || 0);
    const xpTrPct = Math.max(0, Number(evento?.xpTreinadorPct) || 0);
    const xpPkPct = Math.max(0, Number(evento?.xpPokemonPct) || 0);
    const eventActive = farmPct > 0 || xpTrPct > 0 || xpPkPct > 0;

    const qKey = resolverPrecoItem(ITEM_IDS.KEY_FRAG, marketItemPrices, nowMs);
    const qShiny = resolverPrecoItem(ITEM_IDS.SHINY_STONE_FRAG, marketItemPrices, nowMs);
    const qBike = resolverPrecoItem(ITEM_IDS.BIKE_FRAG, marketItemPrices, nowMs);
    const pricesAreLive = qKey.source === 'ao_vivo' && qShiny.source === 'ao_vivo' && qBike.source === 'ao_vivo';

    // Valor médio líquido (já descontando 15% taxa) esperado por 1 kill na Outland 1 (sem bônus)
    const fragEvBaseGold = (
      (qKey.gold || 0) * OUTLAND_BASE_DROP_RATES[ITEM_IDS.KEY_FRAG] +
      (qShiny.gold || 0) * OUTLAND_BASE_DROP_RATES[ITEM_IDS.SHINY_STONE_FRAG] +
      (qBike.gold || 0) * OUTLAND_BASE_DROP_RATES[ITEM_IDS.BIKE_FRAG]
    ) * (1 - MARKET_TAX);
    const outlandKillGoldBase = ouroPorKillDoNivel(150); // 730 Gold
    const outlandKillXp = xpDoNivel(150); // 13.508 XP

    // Avaliação crítica da regra "+20% de evento de farm"
    const testBonusPct = cfg.outland.minFarmEventPct;
    const baseGuildExample = 15; // Guild 15% padrão (sem Loot Boost)
    const liftSemBoostPct = Math.round(((testBonusPct / (100 + baseGuildExample)) * 1000)) / 10;
    const liftComLootBoostPct = Math.round(((testBonusPct / (100 + baseGuildExample + 50)) * 1000)) / 10;

    const ruleCritique = {
      configuredMinPct: testBonusPct,
      netLiftWithoutLootBoostPct: liftSemBoostPct,
      netLiftWithLootBoostPct: liftComLootBoostPct,
      verdict: testBonusPct <= 20
        ? `+${testBonusPct}% soma de forma ADITIVA ao bônus de Guild/Loot Boost — rende apenas +${liftSemBoostPct}% líquidos sem Loot Boost (ou +${liftComLootBoostPct}% com Loot Boost). Para alts Nv 1500–2000+ (Tier 6–8), +20% já compensa SE NÃO houver evento de XP maior; para C1 (Nv 3000+), o sacrifício de XP/Gold normal é alto demais em +20%.`
        : `+${testBonusPct}% entrega +${liftSemBoostPct}% líquidos (sem Loot Boost) / +${liftComLootBoostPct}% (com Loot Boost) — filtro mais seletivo que preserva o farm de XP nas contas.`,
    };

    const huntBySlug = new Map();
    for (const h of Array.isArray(huntsCatalog) ? huntsCatalog : []) {
      if (h && h.slug) huntBySlug.set(String(h.slug), h);
    }
    const defaultOutlandSlug = acharZonaOutlandCatalogo(huntsCatalog);

    const perAccount = [];
    for (const acc of accs) {
      const lv = Math.max(0, Math.floor(Number(acc.level) || 0));
      const tier = tierOutlandDoNivel(lv || 150);
      const curZoneSlug = String(acc.zone || '').trim();
      const curHunt = curZoneSlug ? huntBySlug.get(curZoneSlug) : null;
      const inOutland = ehZonaOutland(curZoneSlug, curHunt);
      const bestXpHunt = lv > 0 ? acharMelhorZonaXpCatalogo(lv, huntsCatalog) : null;
      const bestXpLv = Number(bestXpHunt?.nivel) || (lv >= 3000 ? 3000 : (lv >= 1500 ? 1500 : Math.max(150, lv)));
      const xpRatioLoss = Math.round((xpDoNivel(bestXpLv) / outlandKillXp) * 10) / 10;
      const normalGoldKill = ouroPorKillDoNivel(bestXpLv);

      const guildPct = Math.max(0, Number(acc.guildBonusPct) || 0);
      const bike = extrairBicicletaConta(acc);
      const killsBase = cfg.outland.assumedKillsPerHour;
      const killsPerHour = bike.equipped ? Math.round(killsBase * Math.min(1.8, 1 + (bike.meta?.speedBonusPct || 100) / 200)) : killsBase;

      const multBase = tier.mult * (1 + guildPct / 100);
      const multNow = tier.mult * (1 + (guildPct + farmPct) / 100);
      const multAtConfigured = tier.mult * (1 + (guildPct + testBonusPct) / 100);

      // Ganhos estimados/h na Outland (Gold direto + EV líquido dos 3 fragmentos principais)
      const outlandEvNowPerH = Math.round(killsPerHour * (outlandKillGoldBase * (1 + (guildPct + farmPct) / 100) + fragEvBaseGold * multNow));
      const outlandEvAtMinPerH = Math.round(killsPerHour * (outlandKillGoldBase * (1 + (guildPct + testBonusPct) / 100) + fragEvBaseGold * multAtConfigured));
      const normalGoldEstPerH = acc.goldH && !inOutland && acc.goldH > 0
        ? Math.round(acc.goldH)
        : Math.round(killsPerHour * normalGoldKill * (1 + (guildPct + farmPct) / 100));
      const normalGoldSource = (acc.goldH && !inOutland && acc.goldH > 0) ? 'ao_vivo' : 'estimativa';

      const accMinPct = Math.max(cfg.outland.minFarmEventPct, Number(cfg.outland.accountMinFarmPct?.[acc.id] ?? cfg.outland.minFarmEventPct));
      const xpDominates = cfg.outland.ignoreIfXpEventHigher && xpTrPct > farmPct;
      const nearPermanentTier = tier.nextMinLevel != null && tier.levelsToNext > 0 && tier.levelsToNext <= 150;

      // Recomendação inteligente por conta (Entrar / Esperar / Sair)
      let decision = 'ESPERAR';
      let reason = '';

      if (acc.id === 'c1') {
        if (farmPct >= accMinPct && !xpDominates) {
          decision = inOutland ? 'MANTER' : 'ENTRAR';
          reason = `Evento de Farm forte (+${farmPct}% >= +${accMinPct}%). Só fique durante o evento e volte à hunt normal ao terminar.`;
        } else {
          decision = inOutland ? 'SAIR' : 'ESPERAR';
          reason = inOutland
            ? `C1 perde ~${xpRatioLoss}× XP/kill na Outland. Volte para hunt XP normal (só vale Outland com Farm >= +${accMinPct}%).`
            : `Fique em hunt XP normal (Nv ${bestXpLv}): Outland sacrifica ${xpRatioLoss}× XP/kill e o Gold normal já compete com o EV de drops.`;
        }
      } else if (xpDominates) {
        decision = inOutland ? 'SAIR' : 'ESPERAR';
        reason = `Evento atual favorece XP (+${xpTrPct}% XP vs +${farmPct}% Farm). Aproveite para subir nível em hunt normal (próximo Tier ${tier.nextTier ?? tier.tier} no Nv ${tier.nextMinLevel ?? '--'}).`;
      } else if (farmPct >= accMinPct) {
        decision = inOutland ? 'MANTER' : 'ENTRAR';
        reason = `Evento +${farmPct}% Farm atingiu seu mínimo (+${accMinPct}%). Tier ${tier.tier} (×${tier.mult}) + evento eleva EV estimado p/ ~${formatGoldCurto(outlandEvNowPerH)}/h.`;
      } else if (nearPermanentTier && farmPct < accMinPct) {
        decision = inOutland ? 'SAIR' : 'ESPERAR';
        reason = `Faltam só ${tier.levelsToNext} níveis para o Tier ${tier.nextTier} (+${tier.nextGainPct}% drops PERMANENTES no Nv ${tier.nextMinLevel}). Suba de nível primeiro!`;
      } else if (inOutland) {
        decision = 'SAIR';
        reason = `Sem evento de Farm >= +${accMinPct}% (atual: +${farmPct}%). Sair para farmar XP acelera o próximo Tier permanente (Nv ${tier.nextMinLevel ?? '--'}).`;
      } else {
        decision = 'ESPERAR';
        reason = `Aguardando evento >= +${accMinPct}% Farm (atual: +${farmPct}%). Continue no XP até o evento ou até bater Nv ${tier.nextMinLevel ?? '--'}.`;
      }

      // Mínimo recomendado baseado no perfil real da conta
      const recommendedMinPct = acc.id === 'c1'
        ? 50
        : (lv < 1800 ? 30 : (lv < 2000 ? 25 : 20));

      perAccount.push({
        id: acc.id,
        nick: acc.nick || acc.label || acc.id.toUpperCase(),
        connected: !!acc.connected,
        level: lv,
        inOutland,
        outlandSlug: defaultOutlandSlug,
        zoneDisplay: acc.zoneDisplay || acc.zone || '--',
        tier,
        guildPct,
        accMinPct,
        recommendedMinPct,
        xpRatioLoss,
        killsPerHourEst: killsPerHour,
        outlandEvNowPerH,
        outlandEvAtMinPerH,
        normalGoldEstPerH,
        normalGoldSource,
        outlandAdvantageNowPct: normalGoldEstPerH > 0 ? Math.round(((outlandEvNowPerH / normalGoldEstPerH) - 1) * 100) : null,
        evPriceSource: pricesAreLive ? 'ao_vivo' : 'referencia',
        decision, // ENTRAR | MANTER | ESPERAR | SAIR
        reason,
        nearPermanentTier,
      });
    }

    return {
      updatedAt: nowMs,
      evento: {
        active: eventActive,
        farmPct,
        xpTreinadorPct: xpTrPct,
        xpPokemonPct: xpPkPct,
        terminaEm: Number(evento?.terminaEm) || 0,
      },
      pricesAreLive,
      ruleCritique,
      accounts: perAccount,
      missingData: [
        ...(!pricesAreLive ? ['EV de drops usa preços de referência 13/12 para Chave/Shiny/Bike até sincronizar market.itens ao vivo.'] : []),
        'Kills/hora exatas na Outland são estimadas (não enviadas separadamente pelo jogo); ajuste assumedKillsPerHour se necessário.',
      ],
    };
  }

  // =========================================================================
  // 4. RADAR DE COMPRAS ESTRATÉGICAS (Z-MOVE · BICICLETAS · SHINY FARMERS)
  // =========================================================================
  function avaliarRadarCompras({
    accounts = [],
    marketItemPrices = {},
    itemListingsByItemId = {},
    shinyListings = [],
    salesBySpecies = {},
    pokedexMap = {},
    config = DEFAULT_STRATEGY_CONFIG,
    nowMs = Date.now(),
  } = {}) {
    const cfg = normalizarConfigEstrategia(config);
    const br = cfg.buyRadar;
    const accs = normalizarContas(accounts);
    const accountsWithoutBike = accs.filter((a) => {
      const b = extrairBicicletaConta(a);
      return b.known && !b.equipped;
    }).map((a) => a.id.toUpperCase());

    // 4.1) Z-MOVE (#59194)
    const qZmove = resolverPrecoItem(ITEM_IDS.ZMOVE_FRAG, marketItemPrices, nowMs);
    const zmoveGoldOk = qZmove.gold != null && qZmove.gold <= br.zmoveMaxUnitGold;
    const zmoveOrbOk = qZmove.orbs != null && qZmove.orbs <= br.zmoveMaxUnitOrbs;
    const zmoveImplied = (qZmove.gold && qZmove.orbs) ? Math.round(qZmove.gold / qZmove.orbs) : null;
    const zmoveOpenListings = Array.isArray(itemListingsByItemId?.[ITEM_IDS.ZMOVE_FRAG]) ? itemListingsByItemId[ITEM_IDS.ZMOVE_FRAG] : [];

    const zmoveSection = {
      itemId: ITEM_IDS.ZMOVE_FRAG,
      nome: 'Fragmento de Z-Move',
      quote: qZmove,
      budgetGold: br.zmoveMaxUnitGold,
      budgetOrbs: br.zmoveMaxUnitOrbs,
      withinBudgetGold: zmoveGoldOk,
      withinBudgetOrbs: zmoveOrbOk,
      impliedGoldPerOrb: zmoveImplied,
      set10Gold: qZmove.gold ? qZmove.gold * 10 : null,
      set10Orbs: qZmove.orbs ? qZmove.orbs * 10 : null,
      reason: qZmove.source === 'sem_dados'
        ? 'Sem cotação sincronizada — clique em Sincronizar Mercado.'
        : (zmoveGoldOk || zmoveOrbOk)
          ? `Dentro do seu teto (${zmoveOrbOk ? `${qZmove.orbs} <= ${br.zmoveMaxUnitOrbs} 💎` : ''}${zmoveOrbOk && zmoveGoldOk ? ' · ' : ''}${zmoveGoldOk ? `${formatGoldCurto(qZmove.gold)} <= ${formatGoldCurto(br.zmoveMaxUnitGold)}` : ''}).`
          : `Acima do teto atual (${qZmove.orbs ?? '--'} 💎 / ${formatGoldCurto(qZmove.gold)}). Aguarde recuo ou ajuste o orçamento.`,
      openOffers: zmoveOpenListings.slice(0, 6),
      openDealPayload: { tipo: 'item', itemId: ITEM_IDS.ZMOVE_FRAG, nome: 'Fragmento de Z-Move', sourceAccountId: 'c1' },
    };

    // 4.2) BICICLETAS (#70080–70084 + Craft 10× #70013)
    const qBikeFrag = resolverPrecoItem(ITEM_IDS.BIKE_FRAG, marketItemPrices, nowMs);
    const craft10Gold = qBikeFrag.gold ? qBikeFrag.gold * 10 : null;
    const craft10Orbs = qBikeFrag.orbs ? qBikeFrag.orbs * 10 : null;

    const bikesList = BIKE_RARITIES.map((b) => {
      const q = resolverPrecoItem(b.itemId, marketItemPrices, nowMs, { allowRefFallback: false });
      const cheaperThanCraftGold = (q.gold != null && craft10Gold != null) ? q.gold < craft10Gold : null;
      const cheaperThanCraftOrbs = (q.orbs != null && craft10Orbs != null) ? q.orbs < craft10Orbs : null;
      const withinBudget = (q.gold != null && q.gold <= br.bikeMaxGold) || (q.orbs != null && q.orbs <= br.bikeMaxOrbs);
      const goldPer10PctSpeed = q.gold != null ? Math.round(q.gold / (b.speedBonusPct / 10)) : null;
      const orbsPer10PctSpeed = q.orbs != null ? Math.round((q.orbs / (b.speedBonusPct / 10)) * 10) / 10 : null;
      const isBargain = withinBudget && (b.id === 'comum' ? (cheaperThanCraftGold || cheaperThanCraftOrbs || withinBudget) : true);

      let reason = '';
      if (q.source === 'sem_dados') {
        reason = 'Sem cotação ao vivo (sincronize market.itens com C1 online).';
      } else if (b.id === 'comum') {
        reason = cheaperThanCraftGold || cheaperThanCraftOrbs
          ? `MAIS BARATA QUE CRAFTAR (10× Frag = ${craft10Gold ? formatGoldCurto(craft10Gold) : '--'} / ${craft10Orbs ?? '--'} 💎) — ótimo custo-benefício (+100% vel).`
          : `Acima do craft de 10× Frag (${craft10Gold ? formatGoldCurto(craft10Gold) : '--'} / ${craft10Orbs ?? '--'} 💎); só compre se cair abaixo do craft.`;
      } else if (b.id === 'incomum') {
        reason = `Apenas +10% mais rápida que a Comum (2,2× vs 2,0×). Só compensa se custar no máximo ~15% acima da Comum.`;
      } else {
        reason = `Velocidade ${b.stepFactor}× (+${b.speedBonusPct}%). Custo-benefício inferior à Comum enquanto ainda faltam Z-Move e bikes nas alts.`;
      }

      return {
        ...b,
        quote: q,
        goldPer10PctSpeed,
        orbsPer10PctSpeed,
        cheaperThanCraftGold,
        cheaperThanCraftOrbs,
        withinBudget,
        isBargain: q.source !== 'sem_dados' && isBargain,
        reason,
        openDealPayload: { tipo: 'item', itemId: b.itemId, nome: b.rotulo, sourceAccountId: 'c1' },
      };
    });

    // 4.3) SHINY FARMERS (Benchmark real de vendas fechadas + ofertas abertas ao vivo)
    const lineBySpeciesId = new Map();
    for (const line of SHINY_FARMER_LINES) {
      lineBySpeciesId.set(line.finalId, { line, isPreEvo: false });
      for (const pid of line.preEvoIds) lineBySpeciesId.set(pid, { line, isPreEvo: true });
    }

    const shinySpeciesGuide = SHINY_FARMER_LINES.map((line) => {
      const finalSales = resumirVendasShiny(line.finalId, salesBySpecies, nowMs);
      const preEvoStats = line.preEvoIds.map((pid, idx) => ({
        speciesId: pid,
        name: line.preEvoNames[idx] || pokedexMap?.[pid]?.name || `#${pid}`,
        ...resumirVendasShiny(pid, salesBySpecies, nowMs),
      }));
      const bestPre = preEvoStats
        .filter((p) => p.orbMedian != null || p.goldMedian != null)
        .sort((a, b) => (a.orbMedian || 1e9) - (b.orbMedian || 1e9))[0] || null;
      const cdDiscountPct = descontoCooldownSpeedPct(line.speedBase, 24);
      const bestEntryOrbs = Math.min(finalSales.orbMedian || 1e9, bestPre?.orbMedian || 1e9);
      const hasData = finalSales.countTotal > 0 || preEvoStats.some((p) => p.countTotal > 0);
      return {
        ...line,
        cdDiscountPct,
        finalSales,
        bestPre,
        bestEntryOrbs: bestEntryOrbs < 1e9 ? bestEntryOrbs : null,
        hasData,
        withinBudget: bestEntryOrbs < 1e9 && bestEntryOrbs <= br.shinyMaxOrbs,
        openDealPayload: { tipo: 'pokemon', anuncioId: 0, nome: bestPre?.name || line.finalName, speciesId: bestPre?.speciesId || line.finalId, sourceAccountId: 'c1' },
      };
    }).sort((a, b) => {
      if (a.withinBudget !== b.withinBudget) return Number(b.withinBudget) - Number(a.withinBudget);
      return (a.bestEntryOrbs || 1e9) - (b.bestEntryOrbs || 1e9);
    });

    const shinyOffers = [];
    for (const raw of Array.isArray(shinyListings) ? shinyListings : []) {
      if (!raw || !raw.shiny || raw.id == null) continue;
      const sid = Number(raw.speciesId) || 0;
      const match = lineBySpeciesId.get(sid);
      if (!match) continue;
      if (match.isPreEvo && !br.shinyIncludePreEvo) continue;
      const moeda = raw.moeda === 'orb' ? 'orb' : (raw.moeda === 'gold' ? 'gold' : null);
      const preco = Number(raw.preco) || 0;
      if (!moeda || !(preco > 0)) continue;
      const nota = raw.nota != null && Number.isFinite(Number(raw.nota)) ? Number(raw.nota) : null;
      if (nota != null && nota < br.shinyMinNota) continue;

      const sales = resumirVendasShiny(sid, salesBySpecies, nowMs);
      const refMedian = moeda === 'orb' ? sales.orbMedian : sales.goldMedian;
      const discountPct = refMedian && refMedian > 0 ? Math.round(((refMedian - preco) / refMedian) * 100) : null;
      const withinBudget = moeda === 'orb' ? preco <= br.shinyMaxOrbs : preco <= br.shinyMaxGold;
      const isGoodDeal = withinBudget && (discountPct == null ? true : discountPct >= 5);

      const reasons = [];
      reasons.push(match.isPreEvo ? `Pré-evo de ${match.line.finalName} (requer ${match.line.stoneNeededPreEvo})` : `${match.line.finalName} pronto (${match.line.offStatName} ${match.line.offStatBase} · Spd ${match.line.speedBase})`);
      if (discountPct != null) {
        reasons.push(discountPct >= 0 ? `${discountPct}% abaixo da mediana observada (${moeda === 'orb' ? `${refMedian} 💎` : formatGoldCurto(refMedian)})` : `${Math.abs(discountPct)}% acima da mediana (${moeda === 'orb' ? `${refMedian} 💎` : formatGoldCurto(refMedian)})`);
      } else {
        reasons.push('Sem vendas Shiny suficientes no cache para calcular desconto exato');
      }
      if (!withinBudget) reasons.push('Acima do seu orçamento configurado');

      shinyOffers.push({
        anuncioId: Number(raw.id),
        speciesId: sid,
        nome: String(raw.nome || pokedexMap?.[sid]?.name || `#${sid}`),
        finalName: match.line.finalName,
        isPreEvo: match.isPreEvo,
        level: Number(raw.level) || 1,
        nota,
        potencia: Number(raw.potencia) || 1,
        moeda,
        preco,
        refMedian,
        discountPct,
        withinBudget,
        isGoodDeal,
        reason: reasons.join(' · '),
        seenAt: raw.seenAt || nowMs,
        openDealPayload: {
          tipo: 'pokemon',
          anuncioId: Number(raw.id),
          nome: String(raw.nome || pokedexMap?.[sid]?.name || ''),
          speciesId: sid,
          sourceAccountId: 'c1',
        },
      });
    }

    shinyOffers.sort((a, b) => {
      if (a.withinBudget !== b.withinBudget) return Number(b.withinBudget) - Number(a.withinBudget);
      return (b.discountPct ?? -999) - (a.discountPct ?? -999) || a.preco - b.preco;
    });

    return {
      updatedAt: nowMs,
      autoBuyPolicy: 'SOMENTE ALERTA — zero compra automática (respeita regra de segurança).',
      accountsWithoutBike,
      zmove: zmoveSection,
      bikes: {
        fragQuote: qBikeFrag,
        craft10Gold,
        craft10Orbs,
        budgetGold: br.bikeMaxGold,
        budgetOrbs: br.bikeMaxOrbs,
        items: bikesList,
      },
      shinyFarmers: {
        budgetOrbs: br.shinyMaxOrbs,
        budgetGold: br.shinyMaxGold,
        minNota: br.shinyMinNota,
        offers: shinyOffers.slice(0, 20),
        guide: shinySpeciesGuide,
      },
      missingData: [
        ...(qZmove.source !== 'ao_vivo' ? ['Frag. de Z-Move (#59194) sem cotação ao vivo — clique em "Sincronizar Mercado".'] : []),
        ...(bikesList.every((b) => b.quote.source === 'sem_dados') ? ['Bicicletas (#70080–70084) aguardando 1ª sincronização de market.itens ao vivo.'] : []),
        ...(shinyOffers.length === 0 ? ['Nenhuma oferta Shiny aberta dos farmers-alvo varrida ainda — clique em "Varrer Ofertas Shiny" com C1 conectada.'] : []),
      ],
    };
  }

  return {
    MARKET_TAX,
    ITEM_IDS,
    BIKE_RARITIES,
    BIKE_BY_ID,
    BIKE_BY_ITEM_ID,
    OUTLAND_TIERS,
    OUTLAND_BASE_DROP_RATES,
    REFERENCE_ITEM_PRICES,
    SHINY_FARMER_LINES,
    ALL_SHINY_FARMER_SPECIES_IDS,
    DEFAULT_STRATEGY_CONFIG,
    parseValorCurto,
    formatGoldCurto,
    formatDuracaoHoras,
    xpDoNivel,
    ouroPorKillDoNivel,
    xpTotalParaNivel,
    descontoCooldownSpeedPct,
    tierOutlandDoNivel,
    normalizarConfigEstrategia,
    resolverPrecoItem,
    avaliarObjetivosEstrategicos,
    avaliarOtimizadorXp,
    avaliarPlanejadorOutland,
    avaliarRadarCompras,
  };
});
