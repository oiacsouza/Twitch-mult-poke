(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./evaluator'));
  } else {
    root.PokeIdleTowerCounter = factory(root.PokeIdleEvaluator);
  }
}(typeof self !== 'undefined' ? self : this, function (evaluator) {
  'use strict';

  const MAX_EQUIPE = 5;
  const FOLGA_NIVEL_POKEMON = 5;
  const ESPERA_TROCA_ATIVO_MS = 3500; // 3000ms do jogo + 500ms folga de rede

  // Regras reais de combate/recarga do PokeIdle.io (verificadas em shared/*.mjs)
  const COOLDOWN_600_MS = 60000;
  const ZMOVE_POWER_PVE = 2800;
  const ZMOVE_COOLDOWN_MS = 60000;
  const ZMOVE_INICIAL_FATOR = 0.7;
  const INVESTIDA_POWER = 30;
  const INVESTIDA_CD_MS = 2000;
  const GAP_JOGADOR_MS = 900;
  const PISO_CD_MS = 400;
  const MS_POR_IV_SPD = 10;
  const AMPLIACAO_TORRE = 1.5;
  const RAND_MEDIO = 0.925;
  const STAB_MULT = 1.5;

  // Janela tática de decisão de rotação (8s cobre despejo de burst vs tempo de troca)
  const ROTATION_WINDOW_MS = 8000;
  const SWAP_PENALTY_MS = 1200; // custo efetivo de latência + retarget ao trocar para um banco

  const DEFAULT_TOWER_CONFIG = Object.freeze({
    enabled: false,
    prioritizeDefense: true,
    rotationEnabled: true,
    retreatHpPct: 22,
    minLevel: 0,
    minGainPct: 18,
    accountId: 'c1',
  });

  // Golpes especiais de Poder 600 injetados pelo jogo (shared/golpes-especiais.mjs)
  const GOLPE_600_POR_TIPO = {
    GRASS: { name: 'Petal Bloom', power: 600, type: 'GRASS', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    WATER: { name: 'Cyclonic Tide', power: 600, type: 'WATER', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    FIRE: { name: 'Ignition Point', power: 600, type: 'FIRE', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    FLYING: { name: 'Massive Hurricane', power: 600, type: 'FLYING', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    BUG: { name: 'Hive Crush', power: 600, type: 'BUG', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    POISON: { name: 'Toxic Deluge', power: 600, type: 'POISON', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    ELECTRIC: { name: 'Static Overload', power: 600, type: 'ELECTRIC', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    GROUND: { name: 'Crossing Fissure', power: 600, type: 'GROUND', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    FIGHTING: { name: 'Meteor Fists', power: 600, type: 'FIGHTING', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    PSYCHIC: { name: 'Mental Singularity', power: 600, type: 'PSYCHIC', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    ROCK: { name: 'Crumbling Rain', power: 600, type: 'ROCK', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    GHOST: { name: 'Untold Nightmare', power: 600, type: 'GHOST', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    ICE: { name: 'Ice Time', power: 600, type: 'ICE', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    DARK: { name: 'Endless Hollow', power: 600, type: 'DARK', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    STEEL: { name: 'Alloy Breaker', power: 600, type: 'STEEL', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    DRAGON: { name: 'Eternal Dragon', power: 600, type: 'DRAGON', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    FAIRY: { name: 'Starlight Charm', power: 600, type: 'FAIRY', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    NORMAL: { name: 'Ultimate Force', power: 600, type: 'NORMAL', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
  };

  const GOLPE_600_POR_TIPO_B = {
    NORMAL: { name: 'Giga Impact', power: 600, type: 'NORMAL', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    FIRE: { name: 'Blast Burn', power: 600, type: 'FIRE', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    WATER: { name: 'Hydro Cannon', power: 600, type: 'WATER', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    GRASS: { name: 'Frenzy Plant', power: 600, type: 'GRASS', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    ELECTRIC: { name: 'Bolt Strike', power: 600, type: 'ELECTRIC', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    ICE: { name: 'Glacial Lance', power: 600, type: 'ICE', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    FIGHTING: { name: 'Meteor Assault', power: 600, type: 'FIGHTING', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    POISON: { name: 'Gunk Shot', power: 600, type: 'POISON', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    GROUND: { name: 'Precipice Blades', power: 600, type: 'GROUND', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    FLYING: { name: 'Sky Attack', power: 600, type: 'FLYING', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    PSYCHIC: { name: 'Prismatic Laser', power: 600, type: 'PSYCHIC', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    BUG: { name: 'Megahorn', power: 600, type: 'BUG', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    ROCK: { name: 'Rock Wrecker', power: 600, type: 'ROCK', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    GHOST: { name: 'Astral Barrage', power: 600, type: 'GHOST', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    DRAGON: { name: 'Roar of Time', power: 600, type: 'DRAGON', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    DARK: { name: 'Wicked Blow', power: 600, type: 'DARK', category: 'PHYSICAL', cooldownMs: COOLDOWN_600_MS },
    STEEL: { name: 'Steel Beam', power: 600, type: 'STEEL', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
    FAIRY: { name: 'Light of Ruin', power: 600, type: 'FAIRY', category: 'SPECIAL', cooldownMs: COOLDOWN_600_MS },
  };

  // Fallback de espécies especiais de Torre que podem não estar na pokedex padrão (ex: Andar 100)
  const EXTRA_SPECIES_FALLBACK = {
    'eternatus eternamax': {
      id: 890, name: 'Eternatus Eternamax', t1: 'POISON', t2: 'DRAGON',
      hp: 255, atk: 115, def: 250, spAtk: 125, spDef: 250, speed: 130,
      bestMove: { type: 'DRAGON', category: 'SPECIAL', power: 600 },
    },
    eternatus: {
      id: 890, name: 'Eternatus', t1: 'POISON', t2: 'DRAGON',
      hp: 140, atk: 85, def: 95, spAtk: 145, spDef: 95, speed: 130,
      bestMove: { type: 'DRAGON', category: 'SPECIAL', power: 600 },
    },
  };

  function normalizarTexto(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/^shiny\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizarConfigTorre(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const retreatRaw = src.retreatHpPct == null ? DEFAULT_TOWER_CONFIG.retreatHpPct : Number(src.retreatHpPct);
    return {
      enabled: !!src.enabled,
      prioritizeDefense: src.prioritizeDefense !== false,
      rotationEnabled: src.rotationEnabled !== false,
      retreatHpPct: Number.isFinite(retreatRaw) ? Math.max(0, Math.min(60, Math.floor(retreatRaw))) : DEFAULT_TOWER_CONFIG.retreatHpPct,
      minLevel: Math.max(0, Math.min(99999, Math.floor(Number(src.minLevel) || 0))),
      minGainPct: Math.max(5, Math.min(100, Math.floor(Number(src.minGainPct) || 18))),
      accountId: String(src.accountId || 'c1').toLowerCase(),
    };
  }

  function podeUsarPokemon(nvTreinador, pk) {
    if (!pk) return false;
    if (pk.starter) return true;
    const nvTr = Number(nvTreinador) || 0;
    if (nvTr <= 0) return true;
    return (Number(pk.level) || 1) <= nvTr + FOLGA_NIVEL_POKEMON;
  }

  function resolverEspeciePorNome(nome, pokedexMap) {
    const n = normalizarTexto(nome);
    if (!n) return null;
    if (EXTRA_SPECIES_FALLBACK[n]) return EXTRA_SPECIES_FALLBACK[n];
    const entries = Object.values(pokedexMap || {});
    let exact = entries.find((e) => normalizarTexto(e?.name) === n);
    if (exact) return exact;
    const words = n.split(' ');
    if (words.length >= 2) {
      const tail = words.slice(1).join(' ');
      exact = entries.find((e) => normalizarTexto(e?.name) === tail);
      if (exact) return exact;
    }
    return entries.find((e) => {
      const en = normalizarTexto(e?.name);
      return en && (n.includes(en) || en.includes(n));
    }) || null;
  }

  // ---- Regras de cooldown e dano PvE/Torre ------------------------------------------------------

  function cooldownDoPoder(power) {
    const p = Math.max(15, Number(power) || 15);
    const s = p <= 100
      ? 10 + ((p - 15) * 20) / 85
      : 30 + ((p - 100) * 30) / 500;
    return Math.round(s * 10) * 100;
  }

  function cooldownGolpeComSpeed(baseMs, baseSpeed, ivSpeed) {
    const cd = Math.max(PISO_CD_MS, Number(baseMs) || 10000);
    const spd = Math.max(0, Number(baseSpeed) || 0);
    const potencial = Math.min(7, spd <= 120 ? spd / 20 : 6 + (spd - 120) / 40);
    const iv = Math.min(32, Math.max(1, Math.round(Number(ivSpeed) || 16)));
    const descontoPct = (potencial * iv) / 32;
    return Math.max(PISO_CD_MS, Math.round(cd * (1 - descontoPct / 100)));
  }

  function amplificarEfetividadeTorre(mult, fator = AMPLIACAO_TORRE) {
    const v = Number(mult);
    if (!Number.isFinite(v)) return 1;
    if (v === 0 || v === 1) return v;
    return v > 1 ? 1 + (v - 1) * fator : v / fator;
  }

  function calcularDanoGolpePvE(level, power, atkStat, defStat, stab, efetAmp) {
    const lv = Math.max(1, Number(level) || 1);
    const pw = Math.max(1, Number(power) || 15);
    const base = (((2 * lv) / 5 + 2) * pw * Math.max(1, atkStat)) / Math.max(1, defStat) / 50 + 2;
    return base * (stab ? STAB_MULT : 1) * Math.max(0, efetAmp) * RAND_MEDIO;
  }

  function normalizarTipoTm(tmElemental) {
    if (!tmElemental) return null;
    const tp = String(tmElemental).toUpperCase().replace(/^Z-?MOVE\s*/i, '').trim();
    return tp || null;
  }

  function montarGolpesPokemon(pk, pkEsp, speciesAttacks = null) {
    if (!pk || !pkEsp) return [];
    const level = Math.max(1, Number(pk.level) || 1);
    const baseSpeed = Number(pkEsp.speed ?? pkEsp.baseSpeed) || 60;
    const ivSpeed = Number(pk.ivs?.speed ?? pk.ivSpeed) || 16;
    const comSpeed = (cd) => cooldownGolpeComSpeed(cd, baseSpeed, ivSpeed);
    const t1 = pkEsp.t1 ? String(pkEsp.t1).toUpperCase() : 'NORMAL';
    const t2 = pkEsp.t2 ? String(pkEsp.t2).toUpperCase() : null;
    const baseAtk = Number(pkEsp.atk ?? pkEsp.baseAtk) || 80;
    const baseSpAtk = Number(pkEsp.spAtk ?? pkEsp.baseSpAtk) || 80;
    const catAssinatura = baseAtk >= baseSpAtk ? 'PHYSICAL' : 'SPECIAL';

    const golpes = [];
    const seen = new Set();

    if (Array.isArray(speciesAttacks) && speciesAttacks.length) {
      for (const a of speciesAttacks) {
        if (!a || !a.name) continue;
        if ((Number(a.learnLevel) || 1) > level) continue;
        const pw = Number(a.power) || 0;
        if (pw <= 0) continue;
        const key = String(a.name).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const cdBase = Number(a.cooldownMs) > 0 ? Number(a.cooldownMs) : (pw >= 600 ? COOLDOWN_600_MS : cooldownDoPoder(pw));
        golpes.push({
          name: String(a.name),
          power: pw,
          type: String(a.type || t1).toUpperCase(),
          category: String(a.category || catAssinatura).toUpperCase() === 'SPECIAL' ? 'SPECIAL' : 'PHYSICAL',
          cooldownMs: comSpeed(cdBase),
          isZMove: !!a.isZMove,
        });
      }
    }

    // Injeta golpes 600 da espécie caso não tenham vindo na lista (mesma regra de golpes-especiais.mjs)
    const elegivel600 = (Number(pkEsp.bestMove?.power) || 0) >= 600 || (Array.isArray(pkEsp.evoFinais) && pkEsp.evoFinais.length === 0);
    if (elegivel600) {
      const tipos = [t1, t2].filter((t, i, arr) => t && arr.indexOf(t) === i);
      for (const tp of tipos) {
        const jaTemTipo600 = golpes.some((g) => !g.isZMove && g.power >= 600 && g.type === tp);
        const tmpl = GOLPE_600_POR_TIPO[tp];
        if (!jaTemTipo600 && tmpl && !seen.has(tmpl.name.toLowerCase())) {
          seen.add(tmpl.name.toLowerCase());
          golpes.push({
            name: tmpl.name,
            power: 600,
            type: tp,
            category: catAssinatura,
            cooldownMs: comSpeed(COOLDOWN_600_MS),
            isZMove: false,
          });
        }
      }
      const qtd600 = golpes.filter((g) => !g.isZMove && g.power >= 600).length;
      if (qtd600 === 1) {
        const tp0 = golpes.find((g) => !g.isZMove && g.power >= 600)?.type || t1;
        const b = GOLPE_600_POR_TIPO_B[tp0];
        if (b && !seen.has(b.name.toLowerCase())) {
          seen.add(b.name.toLowerCase());
          golpes.push({
            name: b.name,
            power: 600,
            type: tp0,
            category: catAssinatura,
            cooldownMs: comSpeed(COOLDOWN_600_MS),
            isZMove: false,
          });
        }
      }
    }

    // Se veio sem a lista real de golpes comuns da espécie, cria kit médio fiel para simular janela vs cooldown
    const comuns = golpes.filter((g) => !g.isZMove && g.power < 600);
    if (!comuns.length) {
      const midMoves = [
        { name: `${t1} Signature`, power: 140, type: t1, category: catAssinatura },
        { name: `${t2 || t1} Strike`, power: 120, type: t2 || t1, category: catAssinatura },
        { name: `${t1} Slash`, power: 96, type: t1, category: catAssinatura },
        { name: `${t2 || t1} Hit`, power: 72, type: t2 || t1, category: catAssinatura },
      ];
      for (const m of midMoves) {
        golpes.push({
          ...m,
          cooldownMs: comSpeed(cooldownDoPoder(m.power)),
          isZMove: false,
        });
      }
    }

    // Z-Move (TM Elemental): Power 2800 no PvE/Torre, área 3x3, cooldown 60s
    const zmType = normalizarTipoTm(pk.tmElemental || pk.tm_elemental);
    if (zmType && !golpes.some((g) => g.isZMove)) {
      const zmBaseCd = pk.zmoveInicial === true ? Math.round(ZMOVE_COOLDOWN_MS * ZMOVE_INICIAL_FATOR) : ZMOVE_COOLDOWN_MS;
      const zmCat = pk.tmFisico === true ? 'PHYSICAL' : (pk.tmFisico === false ? 'SPECIAL' : catAssinatura);
      golpes.push({
        name: `Z-Move ${zmType}`,
        power: ZMOVE_POWER_PVE,
        type: zmType,
        category: zmCat,
        cooldownMs: comSpeed(zmBaseCd),
        isZMove: true,
      });
    }

    return golpes;
  }

  /**
   * Calcula quanto tempo de cooldown ainda resta (em ms) para cada golpe de um Pokémon,
   * descontando o tempo decorrido desde `syncedAt` porque NA TORRE os cooldowns do banco
   * continuam correndo em paralelo (`correndo`).
   */
  function resolverCooldownsAtuais(pkId, cooldownsByPokemon, nowMs = Date.now(), cooldownsSyncedAt = 0) {
    if (!cooldownsByPokemon || typeof cooldownsByPokemon !== 'object') return {};
    const entry = cooldownsByPokemon[String(pkId)] ?? cooldownsByPokemon[pkId];
    if (!entry || typeof entry !== 'object') return {};
    const isWrapped = entry.moves && typeof entry.moves === 'object';
    const rawMap = isWrapped ? entry.moves : entry;
    const syncedAt = isWrapped
      ? (Number(entry.syncedAt) || Number(cooldownsSyncedAt) || nowMs)
      : (Number(cooldownsSyncedAt) || nowMs);
    const elapsed = Math.max(0, (Number(nowMs) || Date.now()) - syncedAt);
    const out = {};
    for (const [moveName, rem] of Object.entries(rawMap)) {
      const v = Number(rem) || 0;
      const left = Math.max(0, v - elapsed);
      if (left > 0) out[moveName] = Math.round(left);
    }
    return out;
  }

  function lookupMoveCooldownMs(move, remMap) {
    if (!remMap || !move) return 0;
    if (remMap[move.name] != null) return Math.max(0, Number(remMap[move.name]) || 0);
    const targetLower = String(move.name || '').toLowerCase();
    for (const [k, v] of Object.entries(remMap)) {
      const kl = String(k || '').toLowerCase();
      if (kl === targetLower) return Math.max(0, Number(v) || 0);
      if (move.isZMove && (kl.startsWith('z-move') || kl.startsWith('zmove') || kl.includes('tm elemental'))) {
        return Math.max(0, Number(v) || 0);
      }
    }
    return 0;
  }

  function statsInimigoTorre(enemyEsp, enemyLevel) {
    const lv = Math.max(1, Number(enemyLevel) || 100);
    const iv = 16;
    const defBase = Number(enemyEsp?.def ?? enemyEsp?.baseDef) || 80;
    const spDefBase = Number(enemyEsp?.spDef ?? enemyEsp?.baseSpDef) || 80;
    return {
      def: Math.max(1, ((defBase + 2 * iv) * lv) / 100),
      spDef: Math.max(1, ((spDefBase + 2 * iv) * lv) / 100),
    };
  }

  /**
   * Simula exatamente o dano efetivo que este Pokémon vai causar na próxima janela tática (`ROTATION_WINDOW_MS`),
   * respeitando cooldown individual de cada golpe, intervalo global (`gapMs`), Investida fallback,
   * STAB, efetividade amplificada da Torre (1.5x), AoE/Z-Move e penalidade de tempo de troca para bancos.
   */
  function simularJanelaDanoTorre({
    pk,
    pkEsp,
    st,
    enemyEsp,
    enemyLevel = 1000,
    livingMobsCount = 1,
    temAoe = false,
    isActive = false,
    speciesAttacks = null,
    remainingCdMap = null,
    horizonMs = ROTATION_WINDOW_MS,
    swapPenaltyMs = SWAP_PENALTY_MS,
  }) {
    const golpes = montarGolpesPokemon(pk, pkEsp, speciesAttacks);
    const t1 = pkEsp.t1 ? String(pkEsp.t1).toUpperCase() : 'NORMAL';
    const t2 = pkEsp.t2 ? String(pkEsp.t2).toUpperCase() : null;
    const ivSpd = Math.min(32, Math.max(1, Math.round(Number(pk.ivs?.speed ?? pk.ivSpeed) || 16)));
    const gapMs = Math.max(PISO_CD_MS, GAP_JOGADOR_MS - ivSpd * MS_POR_IV_SPD);
    const invCdMs = Math.max(PISO_CD_MS, INVESTIDA_CD_MS - ivSpd * MS_POR_IV_SPD);
    const enemyStats = statsInimigoTorre(enemyEsp, enemyLevel);
    const mobs = Math.max(1, Number(livingMobsCount) || 1);

    const prepared = golpes.map((g) => {
      const atkStat = g.category === 'SPECIAL' ? st.spAtk : st.atk;
      const defStat = g.category === 'SPECIAL' ? enemyStats.spDef : enemyStats.def;
      const stab = g.isZMove || g.type === t1 || (t2 && g.type === t2);
      const efRaw = evaluator.efetividadeTipo(g.type, enemyEsp.t1, enemyEsp.t2);
      const efAmp = amplificarEfetividadeTorre(efRaw, AMPLIACAO_TORRE);
      const singleDmg = calcularDanoGolpePvE(pk.level || 1, g.power, atkStat, defStat, stab, efAmp);
      let aoeMult = 1;
      if (mobs >= 2) {
        if (temAoe) aoeMult = Math.min(2.35, 1 + 0.50 * (Math.min(mobs, 4) - 1));
        else if (g.isZMove) aoeMult = Math.min(1.90, 1 + 0.38 * (Math.min(mobs, 3) - 1));
      }
      const remMs = lookupMoveCooldownMs(g, remainingCdMap);
      return {
        ...g,
        efRaw,
        efAmp,
        singleDmg,
        effDmg: singleDmg * aoeMult,
        remMs,
      };
    });

    // Investida (fallback de Poder 30 quando tudo está em recarga)
    const invType = (t2 && evaluator.efetividadeTipo(t1, enemyEsp.t1, enemyEsp.t2) === 0) ? t2 : t1;
    const invCat = st.atk >= st.spAtk ? 'PHYSICAL' : 'SPECIAL';
    const invEfAmp = amplificarEfetividadeTorre(evaluator.efetividadeTipo(invType, enemyEsp.t1, enemyEsp.t2), AMPLIACAO_TORRE);
    const invSingleDmg = calcularDanoGolpePvE(
      pk.level || 1,
      INVESTIDA_POWER,
      invCat === 'SPECIAL' ? st.spAtk : st.atk,
      invCat === 'SPECIAL' ? enemyStats.spDef : enemyStats.def,
      true,
      invEfAmp,
    );
    const invAoeMult = temAoe && mobs >= 2 ? Math.min(2.35, 1 + 0.50 * (Math.min(mobs, 4) - 1)) : 1;
    const invEffDmg = invSingleDmg * invAoeMult;

    // Métricas instantâneas dos golpes de burst (>= 500 de poder: Z-Move e 600) e golpes fortes (>= 100)
    let readyBurstMoves = 0;
    let readyHighMoves = 0;
    let nextBurstReadyMs = Infinity;
    let nextHighReadyMs = Infinity;
    let bestReadyMove = null;
    const readyThresholdMs = isActive ? 800 : Math.max(1200, (Number(swapPenaltyMs) || 1200) + 300);
    for (const m of prepared) {
      if (m.effDmg <= 0) continue;
      if (m.power >= 500) {
        if (m.remMs <= readyThresholdMs) readyBurstMoves++;
        if (m.remMs < nextBurstReadyMs) nextBurstReadyMs = m.remMs;
      }
      if (m.power >= 100) {
        if (m.remMs <= readyThresholdMs) readyHighMoves++;
        if (m.remMs < nextHighReadyMs) nextHighReadyMs = m.remMs;
      }
      if (m.remMs <= readyThresholdMs && (!bestReadyMove || m.effDmg > bestReadyMove.effDmg)) {
        bestReadyMove = { name: m.name, power: m.power, type: m.type, effDmg: Math.round(m.effDmg), isZMove: !!m.isZMove };
      }
    }
    if (!Number.isFinite(nextBurstReadyMs)) nextBurstReadyMs = 0;
    if (!Number.isFinite(nextHighReadyMs)) nextHighReadyMs = 0;

    // Micro-simulação discreta da janela [startT, horizonMs]
    const startT = isActive ? 0 : Math.max(0, Number(swapPenaltyMs) || 0);
    const readyAt = prepared.map((m) => m.remMs);
    let invReadyAt = 0;
    let t = startT;
    let totalDmg = 0;
    let singleTargetTwoHitsDmg = 0;
    let hits = 0;
    let fillerHits = 0;
    let idleMs = startT;

    while (t < horizonMs && hits < 24) {
      let bestIdx = -1;
      for (let i = 0; i < prepared.length; i++) {
        if (prepared[i].effDmg <= 0) continue;
        if (readyAt[i] <= t) {
          if (bestIdx === -1 || prepared[i].effDmg > prepared[bestIdx].effDmg) bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        const m = prepared[bestIdx];
        totalDmg += m.effDmg;
        if (hits < 2) singleTargetTwoHitsDmg += m.singleDmg;
        readyAt[bestIdx] = t + m.cooldownMs;
        t += gapMs;
        hits++;
      } else if (invReadyAt <= t) {
        totalDmg += invEffDmg;
        if (hits < 2) singleTargetTwoHitsDmg += invSingleDmg;
        invReadyAt = t + invCdMs;
        t += gapMs;
        hits++;
        fillerHits++;
      } else {
        let nextT = invReadyAt;
        for (let i = 0; i < prepared.length; i++) {
          if (prepared[i].effDmg > 0 && readyAt[i] < nextT) nextT = readyAt[i];
        }
        if (nextT >= horizonMs) {
          idleMs += Math.max(0, horizonMs - t);
          break;
        }
        idleMs += Math.max(0, nextT - t);
        t = nextT;
      }
    }

    // Dano de referência com todos os golpes prontos (burst cheio) para detectar se está em "seca de cooldown"
    let fullBurstReadyDmg = 0;
    const sortedFull = [...prepared].filter((m) => m.effDmg > 0).sort((a, b) => b.effDmg - a.effDmg);
    const maxHitsInWindow = Math.max(1, Math.floor(horizonMs / gapMs));
    for (let i = 0; i < Math.min(maxHitsInWindow, sortedFull.length); i++) {
      fullBurstReadyDmg += sortedFull[i].effDmg;
    }

    const windowDps = totalDmg / Math.max(1, horizonMs / 1000);
    const fullBurstDps = Math.max(invEffDmg, fullBurstReadyDmg) / Math.max(1, horizonMs / 1000);
    const burstAvailability = Math.min(1, windowDps / Math.max(1, fullBurstDps));
    const fillerRatio = hits > 0 ? fillerHits / hits : 1;

    return {
      windowDamage: Math.round(totalDmg),
      windowDps: Math.round(windowDps),
      fullBurstDps: Math.round(fullBurstDps),
      burstAvailability: Number(burstAvailability.toFixed(2)),
      fillerRatio: Number(fillerRatio.toFixed(2)),
      idleMs: Math.round(idleMs),
      readyBurstMoves,
      readyHighMoves,
      nextBurstReadyMs: Math.round(nextBurstReadyMs),
      nextHighReadyMs: Math.round(nextHighReadyMs),
      bestReadyMove,
      finishInTwoHitsDmg: Math.round(singleTargetTwoHitsDmg),
    };
  }

  /**
   * Seleciona o inimigo prioritário vivo no andar atual da Torre.
   * Ordem: Guardião/Chefe vivo -> Alvo focado pelo jogador -> Mob vivo com maior HP/nível.
   */
  function selecionarInimigoPrioritario(mobs = [], alvoSlot = null) {
    const vivos = (Array.isArray(mobs) ? mobs : []).filter((m) =>
      m && !m.morto && !m.ehTreinador && !m.ehBoneco && !m.emTreino && (m.hp == null || Number(m.hp) > 0) && (m.nome || m.speciesId)
    );
    if (!vivos.length) return null;

    const chefe = vivos.find((m) => m.chefeTorre);
    if (chefe) return chefe;

    if (alvoSlot != null) {
      const focado = vivos.find((m) => String(m.slot) === String(alvoSlot));
      if (focado) return focado;
    }

    return [...vivos].sort((a, b) => (Number(b.maxHp || b.hp || 0) - Number(a.maxHp || a.hp || 0)) || (Number(b.level || 0) - Number(a.level || 0)))[0];
  }

  function melhorMultiplicadorOfensivo(pk, pkEsp, enemyEsp) {
    if (!pkEsp || !enemyEsp) return { mult: 1, tipo: null };
    const tiposAtaque = new Set();
    if (pkEsp.t1) tiposAtaque.add(String(pkEsp.t1).toUpperCase());
    if (pkEsp.t2) tiposAtaque.add(String(pkEsp.t2).toUpperCase());
    if (pkEsp.bestMove?.type) tiposAtaque.add(String(pkEsp.bestMove.type).toUpperCase());
    const zmType = normalizarTipoTm(pk?.tmElemental || pk?.tm_elemental);
    if (zmType) tiposAtaque.add(zmType);
    let bestMult = 0;
    let bestTipo = null;
    for (const tp of tiposAtaque) {
      const m = evaluator.efetividadeTipo(tp, enemyEsp.t1, enemyEsp.t2);
      if (m > bestMult) {
        bestMult = m;
        bestTipo = tp;
      }
    }
    return { mult: tiposAtaque.size ? bestMult : 1, tipo: bestTipo };
  }

  function piorMultiplicadorDefensivo(pkEsp, enemyEsp) {
    if (!pkEsp || !enemyEsp) return { mult: 1, tipo: null };
    const tiposInimigo = new Set();
    if (enemyEsp.t1) tiposInimigo.add(String(enemyEsp.t1).toUpperCase());
    if (enemyEsp.t2) tiposInimigo.add(String(enemyEsp.t2).toUpperCase());
    if (enemyEsp.bestMove?.type) tiposInimigo.add(String(enemyEsp.bestMove.type).toUpperCase());

    let worst = 0;
    let worstTipo = null;
    for (const tp of tiposInimigo) {
      const m = evaluator.efetividadeTipo(tp, pkEsp.t1, pkEsp.t2);
      if (m > worst) {
        worst = m;
        worstTipo = tp;
      }
    }
    return { mult: tiposInimigo.size ? worst : 1, tipo: worstTipo };
  }

  function fatorOfensivo(mult) {
    if (mult >= 4) return 2.55;
    if (mult >= 2) return 1.75;
    if (mult > 1) return 1.25;
    if (mult === 1) return 1.0;
    if (mult >= 0.5) return 0.55;
    if (mult > 0) return 0.30;
    return 0.12;
  }

  function fatorDefensivo(mult, prioritizeDefense = true) {
    if (mult === 0) return prioritizeDefense ? 1.50 : 1.30;
    if (mult <= 0.25) return prioritizeDefense ? 1.40 : 1.22;
    if (mult <= 0.5) return prioritizeDefense ? 1.24 : 1.12;
    if (mult <= 1) return 1.0;
    if (mult <= 2) return prioritizeDefense ? 0.58 : 0.72;
    return prioritizeDefense ? 0.28 : 0.45;
  }

  function fatorSobrevivenciaHp(hpPct, defMult, retreatHpPct = 22) {
    if (hpPct == null || !Number.isFinite(hpPct)) return 1.0;
    const lim = Math.max(0, Number(retreatHpPct) || 0) / 100;
    if (lim <= 0) return 1.0;
    if (hpPct <= lim) {
      return defMult >= 2 ? 0.22 : (defMult <= 0.5 ? 0.60 : 0.40);
    }
    if (hpPct <= lim + 0.15 && defMult >= 2) {
      return 0.72;
    }
    return 1.0;
  }

  /**
   * Calcula pontuação PvE/Torre do Pokémon:
   * - Sem cooldowns ao vivo (ou rotação desligada): usa poder real + multiplicadores de tipo + sobrevivência.
   * - Com cooldowns ao vivo + rotação ligada: simula dano efetivo na janela de 8s (considerando recarga
   *   individual de cada golpe, Z-Move/600 prontos, desconto de Speed e penalidade de troca) × defesa × HP.
   */
  function pontuarPokemonNaTorre(pk, enemyEsp, pokedexMap, opts = {}) {
    const pkEsp = (pk.speciesId ? (pokedexMap?.[pk.speciesId] || pokedexMap?.[String(pk.speciesId)]) : null)
      || resolverEspeciePorNome(pk.nome || pk.name, pokedexMap)
      || null;
    if (!pkEsp) return null;

    const st = evaluator.calcularStatsNoNivel(pk, pkEsp, pk.level || 1);
    if (!st) return null;

    const atk = Math.max(st.atk, st.spAtk);
    const def = (st.def + st.spDef) / 2;
    const hpC = Math.max(24, st.hp * 12);
    const maxHpRef = Number(pk.maxHp) > 0 ? Number(pk.maxHp) : Math.round(hpC);
    const hpPct = pk.hp != null && maxHpRef > 0 ? Math.max(0, Math.min(1, Number(pk.hp) / maxHpRef)) : 1;

    const temZMove = !!(pk.tmElemental || pk.tm_elemental);
    const temAoe = !!(pk.tmAoe || pk.tm_aoe || (Array.isArray(opts.towerAoeIds) && opts.towerAoeIds.includes(pk.id)));
    const multZ = temZMove ? 1.55 : 1.0;
    const multAoe = temAoe && (Number(opts.livingMobsCount) || 1) >= 2 ? 1.22 : 1.0;

    const rawPower = Math.pow(Math.max(1, atk * def * hpC), 1 / 3) * multZ * multAoe;
    const of = melhorMultiplicadorOfensivo(pk, pkEsp, enemyEsp);
    const df = piorMultiplicadorDefensivo(pkEsp, enemyEsp);
    const defFactor = fatorDefensivo(df.mult, opts.prioritizeDefense !== false);
    const survFactor = fatorSobrevivenciaHp(hpPct, df.mult, opts.retreatHpPct ?? DEFAULT_TOWER_CONFIG.retreatHpPct);
    const staticScore = rawPower * fatorOfensivo(of.mult) * defFactor * survFactor;

    const useRotation = opts.rotationEnabled !== false && opts.hasLiveCooldowns === true;
    const sim = simularJanelaDanoTorre({
      pk,
      pkEsp,
      st,
      enemyEsp,
      enemyLevel: opts.enemyLevel || 1000,
      livingMobsCount: opts.livingMobsCount || 1,
      temAoe,
      isActive: !!opts.isActive,
      speciesAttacks: opts.speciesAttacks || null,
      remainingCdMap: opts.remainingCdMap || null,
      horizonMs: opts.horizonMs || ROTATION_WINDOW_MS,
      swapPenaltyMs: opts.swapPenaltyMs ?? SWAP_PENALTY_MS,
    });

    // No modo de rotação por cooldown, combina DPS efetivo da janela de 8s com fator defensivo,
    // robustez (raiz leve de def*hp para não mandar papel morrer) e fator de sobrevivência de HP.
    let score = staticScore;
    if (useRotation) {
      const bulkBonus = Math.pow(Math.max(1, (def * hpC) / 1e8), 0.14);
      const bossSurvBoost = opts.isBoss ? Math.pow(defFactor, 1.15) : defFactor;
      score = sim.windowDps * bossSurvBoost * bulkBonus * survFactor;
    }

    return {
      id: String(pk.id),
      rawId: pk.id,
      speciesId: Number(pk.speciesId) || Number(pkEsp.id) || 0,
      nome: String(pk.nome || pk.name || pkEsp.name || `#${pk.speciesId || pkEsp.id || '?'}`),
      level: Number(pk.level) || 1,
      shiny: !!pk.shiny,
      slot: pk.slot ?? null,
      inTeam: pk.slot != null,
      tipos: [pkEsp.t1, pkEsp.t2].filter(Boolean),
      hp: pk.hp != null ? Number(pk.hp) : null,
      maxHp: maxHpRef,
      hpPct: Math.round(hpPct * 100),
      atkMult: of.mult,
      atkTipo: of.tipo,
      defMult: df.mult,
      defTipo: df.tipo,
      rawPower: Math.round(rawPower),
      staticScore: Math.round(staticScore),
      score: Math.round(score),
      temZMove,
      temAoe,
      windowDps: sim.windowDps,
      windowDamage: sim.windowDamage,
      fullBurstDps: sim.fullBurstDps,
      burstAvailability: sim.burstAvailability,
      fillerRatio: sim.fillerRatio,
      readyBurstMoves: sim.readyBurstMoves,
      readyHighMoves: sim.readyHighMoves,
      nextBurstReadyMs: sim.nextBurstReadyMs,
      nextHighReadyMs: sim.nextHighReadyMs,
      bestReadyMove: sim.bestReadyMove,
      finishInTwoHitsDmg: sim.finishInTwoHitsDmg,
    };
  }

  /**
   * Decide se deve trocar o Pokémon ativo entre os 5 membros da Equipe atual (`team.active`)
   * para maximizar dano efetivo com rotação de cooldowns, evitar tempo ocioso em Investida
   * e preservar Pokémon com HP baixo (sem Auto-Revive na Torre). Nunca mexe no Depot.
   */
  function planejarTrocaTorre({
    inTower = false,
    noCentro = false,
    trainerLevel = 0,
    activeId = null,
    pokemons = [],
    postoIds = [],
    enemy = null,
    livingMobsCount = 1,
    towerAoeIds = [],
    pokedexMap = {},
    attacksBySpecies = null,
    cooldownsByPokemon = null,
    cooldownsSyncedAt = 0,
    config = DEFAULT_TOWER_CONFIG,
    nowMs = Date.now(),
    lastSwapAt = 0,
  } = {}) {
    const cfg = normalizarConfigTorre(config);
    if (!inTower || noCentro || !enemy) {
      return { shouldSwap: false, reason: !inTower ? 'not_in_tower' : (noCentro ? 'in_center' : 'no_enemy'), enemyInfo: null, best: null, activeEval: null, topCandidates: [] };
    }

    const enemyEsp = enemy.speciesId
      ? (pokedexMap?.[enemy.speciesId] || pokedexMap?.[String(enemy.speciesId)] || resolverEspeciePorNome(enemy.nome, pokedexMap))
      : resolverEspeciePorNome(enemy.nome, pokedexMap);
    if (!enemyEsp) {
      return { shouldSwap: false, reason: 'unknown_enemy_species', enemyInfo: { nome: enemy.nome || '?', level: enemy.level || 0, tipos: [], chefeTorre: !!enemy.chefeTorre }, best: null, activeEval: null, topCandidates: [] };
    }

    const enemyInfo = {
      slot: enemy.slot ?? null,
      speciesId: enemyEsp.id || 0,
      nome: enemy.nome || enemyEsp.name,
      level: Number(enemy.level) || 0,
      hp: enemy.hp ?? null,
      maxHp: enemy.maxHp ?? null,
      chefeTorre: !!enemy.chefeTorre,
      tipos: [enemyEsp.t1, enemyEsp.t2].filter(Boolean),
    };

    const hasLiveCooldowns = !!(cfg.rotationEnabled && cooldownsByPokemon && typeof cooldownsByPokemon === 'object');
    const activeIdStr = activeId != null ? String(activeId) : null;
    const activeRaw = pokemons.find((p) => p && String(p.id) === activeIdStr) || null;
    const activeAlive = !!activeRaw && (activeRaw.hp == null || Number(activeRaw.hp) > 0) && podeUsarPokemon(trainerLevel, activeRaw);

    const eligible = [];
    for (const pk of Array.isArray(pokemons) ? pokemons : []) {
      if (!pk || pk.id == null) continue;
      // Regra da Torre: só pode alternar entre os 5 Pokémon que já estão na Equipe (slot != null)
      if (pk.slot == null) continue;
      if (!podeUsarPokemon(trainerLevel, pk)) continue;
      if (pk.hp != null && Number(pk.hp) <= 0) continue;
      if (cfg.minLevel > 0 && (Number(pk.level) || 1) < cfg.minLevel && String(pk.id) !== activeIdStr) continue;

      const spId = Number(pk.speciesId) || 0;
      const speciesAttacks = attacksBySpecies ? (attacksBySpecies[spId] || attacksBySpecies[String(spId)] || null) : null;
      const remainingCdMap = hasLiveCooldowns
        ? resolverCooldownsAtuais(pk.id, cooldownsByPokemon, nowMs, cooldownsSyncedAt)
        : null;

      const evaluated = pontuarPokemonNaTorre(pk, enemyEsp, pokedexMap, {
        prioritizeDefense: cfg.prioritizeDefense,
        rotationEnabled: cfg.rotationEnabled,
        retreatHpPct: cfg.retreatHpPct,
        hasLiveCooldowns,
        towerAoeIds,
        livingMobsCount,
        enemyLevel: enemyInfo.level || 1000,
        isBoss: enemyInfo.chefeTorre,
        isActive: activeIdStr != null && String(pk.id) === activeIdStr,
        speciesAttacks,
        remainingCdMap,
      });
      if (evaluated) eligible.push(evaluated);
    }

    eligible.sort((a, b) => (b.score - a.score) || (b.staticScore - a.staticScore) || (b.level - a.level));
    const best = eligible[0] || null;
    const activeEval = activeRaw
      ? (eligible.find((e) => e.id === activeIdStr) || pontuarPokemonNaTorre(activeRaw, enemyEsp, pokedexMap, {
        prioritizeDefense: cfg.prioritizeDefense,
        rotationEnabled: cfg.rotationEnabled,
        retreatHpPct: cfg.retreatHpPct,
        hasLiveCooldowns,
        towerAoeIds,
        livingMobsCount,
        enemyLevel: enemyInfo.level || 1000,
        isBoss: enemyInfo.chefeTorre,
        isActive: true,
        speciesAttacks: attacksBySpecies ? (attacksBySpecies[Number(activeRaw.speciesId) || 0] || attacksBySpecies[String(activeRaw.speciesId)] || null) : null,
        remainingCdMap: hasLiveCooldowns ? resolverCooldownsAtuais(activeRaw.id, cooldownsByPokemon, nowMs, cooldownsSyncedAt) : null,
      }))
      : null;

    if (!best) {
      return { shouldSwap: false, reason: 'no_eligible_pokemon', enemyInfo, best: null, activeEval, topCandidates: [] };
    }

    // 1. Ativo desmaiou -> troca imediata (sem cooldown de 3s no jogo!)
    if (!activeAlive) {
      return {
        shouldSwap: true,
        reason: 'active_fainted',
        enemyInfo,
        best,
        activeEval,
        action: { kind: 'activate', targetId: best.rawId, targetName: best.nome, targetSlot: Number(best.slot) },
        topCandidates: eligible.slice(0, MAX_EQUIPE),
      };
    }

    // 2. Respeita cooldown de troca do servidor (3s + folga) enquanto ativo está vivo
    if (nowMs - (Number(lastSwapAt) || 0) < ESPERA_TROCA_ATIVO_MS) {
      return { shouldSwap: false, reason: 'cooldown', enemyInfo, best, activeEval, topCandidates: eligible.slice(0, MAX_EQUIPE) };
    }

    // 3. Recuo protetor por HP crítico (na Torre não existe Auto-Revive!)
    if (cfg.retreatHpPct > 0 && activeEval && activeEval.hp != null && activeEval.hpPct <= cfg.retreatHpPct) {
      const safer = eligible.find((c) =>
        c.id !== activeIdStr
        && c.hpPct >= Math.min(95, activeEval.hpPct + 15)
        && c.hpPct > cfg.retreatHpPct
        && (c.defMult < 4 || activeEval.defMult >= 2)
      );
      if (safer) {
        return {
          shouldSwap: true,
          reason: 'low_hp_retreat',
          enemyInfo,
          best: safer,
          activeEval,
          action: { kind: 'activate', targetId: safer.rawId, targetName: safer.nome, targetSlot: Number(safer.slot) },
          topCandidates: eligible.slice(0, MAX_EQUIPE),
        };
      }
    }

    // 4. Já está no melhor candidato
    if (activeIdStr && best.id === activeIdStr) {
      return { shouldSwap: false, reason: 'already_optimal', enemyInfo, best, activeEval, topCandidates: eligible.slice(0, MAX_EQUIPE) };
    }

    // 5. Guarda contra desperdício de troca em mob comum quase morto (não aplica em Chefe nem em fraqueza grave)
    const activeBadMatchup = activeEval && (activeEval.defMult >= 2 || activeEval.atkMult < 1);
    if (!enemyInfo.chefeTorre && !activeBadMatchup && enemyInfo.hp != null && enemyInfo.maxHp > 0 && activeEval) {
      const enemyHpFrac = Number(enemyInfo.hp) / Math.max(1, Number(enemyInfo.maxHp));
      const almostDead = enemyHpFrac <= 0.25 && (Number(enemyInfo.hp) <= activeEval.finishInTwoHitsDmg || enemyHpFrac <= 0.14);
      const multiMobAoeOverride = livingMobsCount >= 3 && (best.temAoe || (best.bestReadyMove && best.bestReadyMove.isZMove));
      if (almostDead && !multiMobAoeOverride) {
        return { shouldSwap: false, reason: 'finish_off_target', enemyInfo, best, activeEval, topCandidates: eligible.slice(0, MAX_EQUIPE) };
      }
    }

    // 6. Histerese anti-oscilação inteligente:
    //    - Se o ativo está em desvantagem elemental -> sai rápido (+8%)
    //    - Se rotação está ativa e o banco NÃO tem nenhum golpe forte (>= 100) nem burst (>= 500) pronto
    //      na chegada (<= 1.5s), não antecipa troca à toa só porque um golpe vai carregar daqui 5s!
    //    - Se o ativo AINDA tem Power 600 / Z-Move pronto -> exige ganho forte (+35%) para não cortar o burst.
    //    - Se nenhum dos dois tem 600/Z-Move pronto (só golpes médios) -> exige +35% para evitar ping-pong.
    let minRatio = activeBadMatchup ? 1.08 : (1 + cfg.minGainPct / 100);
    if (hasLiveCooldowns && !activeBadMatchup && activeEval) {
      if (best.readyBurstMoves === 0 && best.readyHighMoves === 0) {
        return { shouldSwap: false, reason: 'wait_bench_cooldown', enemyInfo, best, activeEval, topCandidates: eligible.slice(0, MAX_EQUIPE) };
      }
      if (activeEval.readyBurstMoves >= 1) {
        minRatio = Math.max(minRatio, 1 + Math.max(35, Math.round(cfg.minGainPct * 1.8)) / 100);
      } else if (best.readyBurstMoves === 0) {
        minRatio = Math.max(minRatio, 1 + Math.max(35, Math.round(cfg.minGainPct * 1.8)) / 100);
      }
    }

    if (activeEval && best.score < activeEval.score * minRatio) {
      return { shouldSwap: false, reason: 'hysteresis_keep_active', enemyInfo, best, activeEval, topCandidates: eligible.slice(0, MAX_EQUIPE) };
    }

    // 7. Classifica o motivo claro para telemetria/log
    let reason = 'better_counter';
    if (activeBadMatchup) {
      reason = 'escape_weakness';
    } else if (hasLiveCooldowns && activeEval) {
      const activeDry = activeEval.readyBurstMoves === 0 && (activeEval.burstAvailability < 0.65 || activeEval.fillerRatio >= 0.35);
      const bestHasBurst = best.readyBurstMoves >= 1;
      if (bestHasBurst && best.staticScore >= activeEval.staticScore * 1.02) {
        reason = 'burst_return';
      } else if (activeDry && bestHasBurst) {
        reason = 'cooldown_rotation';
      } else if (activeDry) {
        reason = 'cooldown_rotation';
      }
    }

    return {
      shouldSwap: true,
      reason,
      enemyInfo,
      best,
      activeEval,
      action: {
        kind: 'activate',
        targetId: best.rawId,
        targetName: best.nome,
        targetSlot: Number(best.slot),
      },
      topCandidates: eligible.slice(0, MAX_EQUIPE),
    };
  }

  return {
    MAX_EQUIPE,
    FOLGA_NIVEL_POKEMON,
    ESPERA_TROCA_ATIVO_MS,
    COOLDOWN_600_MS,
    ZMOVE_POWER_PVE,
    ZMOVE_COOLDOWN_MS,
    ROTATION_WINDOW_MS,
    SWAP_PENALTY_MS,
    DEFAULT_TOWER_CONFIG,
    GOLPE_600_POR_TIPO,
    GOLPE_600_POR_TIPO_B,
    normalizarConfigTorre,
    podeUsarPokemon,
    resolverEspeciePorNome,
    cooldownDoPoder,
    cooldownGolpeComSpeed,
    amplificarEfetividadeTorre,
    calcularDanoGolpePvE,
    montarGolpesPokemon,
    resolverCooldownsAtuais,
    simularJanelaDanoTorre,
    selecionarInimigoPrioritario,
    melhorMultiplicadorOfensivo,
    piorMultiplicadorDefensivo,
    pontuarPokemonNaTorre,
    planejarTrocaTorre,
  };
}));
