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
  const ESPERA_TROCA_ATIVO_MS = 3100; // 3000ms do jogo (folga servidor 250ms) + 100ms segurança

  // Regras reais da Torre Eterna (verificadas em shared/torre.mjs)
  const TORRE_CURA_PCT = 15;
  const TORRE_REVIVE_PCT = 5;
  const TORRE_BONUS_DANO_PCT = 10;
  const TORRE_BONUS_DEFESA_PCT = 10;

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
  const STEADY_WINDOW_MS = 30000; // janela longa sem viés de recarga momentânea p/ escolha estável do andar
  const SWAP_PENALTY_MS = 1200; // custo efetivo de latência + retarget ao trocar para um banco
  const REENTRY_LOCK_MS = 12000; // bloqueio anti ping-pong após sair de um Pokémon (exceto emergência/fraqueza)
  const BENCH_REENTRY_HP_BUFFER = 14; // folga acima do limiar de recuo antes de puxar o Pokémon do banco de volta

  const CHOICE_POLICIES = Object.freeze(['smart', 'prefer_aoe', 'prefer_heal', 'manual']);

  const DEFAULT_TOWER_CONFIG = Object.freeze({
    enabled: false,
    prioritizeDefense: true,
    rotationEnabled: true,
    autoChoiceEnabled: true,
    choicePolicy: 'smart',
    retreatHpPct: 28,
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
    const policyRaw = String(src.choicePolicy || DEFAULT_TOWER_CONFIG.choicePolicy).toLowerCase();
    return {
      enabled: !!src.enabled,
      prioritizeDefense: src.prioritizeDefense !== false,
      rotationEnabled: src.rotationEnabled !== false,
      autoChoiceEnabled: src.autoChoiceEnabled !== false,
      choicePolicy: CHOICE_POLICIES.includes(policyRaw) ? policyRaw : DEFAULT_TOWER_CONFIG.choicePolicy,
      retreatHpPct: Number.isFinite(retreatRaw) ? Math.max(0, Math.min(65, Math.floor(retreatRaw))) : DEFAULT_TOWER_CONFIG.retreatHpPct,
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
        // Regra real de shared/golpes-especiais.mjs: golpes >= 600 sem categoriaFixa usam catAssinatura da espécie
        // (corrige ex.: Alloy Breaker no Magnezone usar SP.ATK 130 em vez de ATK 70!)
        const rawCat = String(a.category || catAssinatura).toUpperCase() === 'SPECIAL' ? 'SPECIAL' : 'PHYSICAL';
        const effCat = (pw >= 600 && !a.isZMove && !a.categoriaFixa) ? catAssinatura : rawCat;
        golpes.push({
          name: String(a.name),
          power: pw,
          type: String(a.type || t1).toUpperCase(),
          category: effCat,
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
        if (temAoe) aoeMult = Math.min(2.75, 1 + 0.58 * (Math.min(mobs, 4) - 1));
        else if (g.isZMove) aoeMult = Math.min(2.05, 1 + 0.42 * (Math.min(mobs, 3) - 1));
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
    const invAoeMult = temAoe && mobs >= 2 ? Math.min(2.75, 1 + 0.58 * (Math.min(mobs, 4) - 1)) : 1;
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

  function fatorSobrevivenciaHp(hpPct, defMult, retreatHpPct = 30) {
    if (hpPct == null || !Number.isFinite(hpPct)) return 1.0;
    const lim = Math.max(0, Number(retreatHpPct) || 0) / 100;
    if (lim <= 0) return 1.0;
    const effLim = defMult >= 4
      ? Math.min(0.68, Math.max(0.50, lim + 0.22))
      : (defMult >= 2 ? Math.min(0.60, lim + 0.12) : lim);
    if (hpPct <= effLim) {
      return defMult >= 2 ? 0.18 : (defMult <= 0.5 ? 0.52 : 0.34);
    }
    if (hpPct <= effLim + 0.18) {
      return defMult >= 2 ? 0.66 : 0.86;
    }
    // Distribuição suave do pool de HP entre os 5 Pokémon para evitar que 1 carry sangre até morrer
    if (hpPct >= 0.82) return 1.08;
    if (hpPct >= 0.62) return 1.0;
    return 0.92;
  }

  function calcularHpEfetivoTorre(hp, maxHp, defMult) {
    const curHp = hp != null && Number.isFinite(Number(hp)) ? Math.max(0, Number(hp)) : Math.max(1, Number(maxHp) || 1);
    const mult = Math.max(0.25, amplificarEfetividadeTorre(defMult, AMPLIACAO_TORRE));
    return curHp / mult;
  }

  function calcularDefesaComEnxame(pkEsp, primaryEnemyEsp, otherEnemyEsps = []) {
    const primary = piorMultiplicadorDefensivo(pkEsp, primaryEnemyEsp);
    if (!Array.isArray(otherEnemyEsps) || !otherEnemyEsps.length) return primary;
    let worstSwarm = primary.mult;
    let worstTipo = primary.tipo;
    for (const esp of otherEnemyEsps) {
      if (!esp || esp === primaryEnemyEsp) continue;
      const d = piorMultiplicadorDefensivo(pkEsp, esp);
      if (d.mult > worstSwarm) {
        worstSwarm = d.mult;
        worstTipo = d.tipo;
      }
    }
    // Se outro mob vivo no enxame dá 4x ou 2x enquanto o alvo principal é neutro, pondera risco defensivo
    if (worstSwarm >= 4 && primary.mult < 2) {
      return { mult: 2.5, tipo: worstTipo };
    }
    if (worstSwarm >= 2 && primary.mult <= 1) {
      return { mult: Math.max(primary.mult, 1.45), tipo: worstTipo };
    }
    return primary;
  }

  function calcularLimiarRecuoDinamico(defMult, retreatHpPct = 28, isBoss = false, andar = 0) {
    const rawBase = Math.max(0, Number(retreatHpPct) || 0);
    if (rawBase <= 0) return 0;
    // Garante piso seguro de 26% (mesmo se config legado salvo tinha 20–22%)
    const base = Math.max(rawBase, 26);
    const bossExtra = isBoss ? 6 : 0;
    if (defMult >= 4) return Math.min(72, Math.max(52, base + 24 + bossExtra));
    if (defMult >= 2) return Math.min(64, base + 14 + bossExtra);
    return Math.min(55, base + (isBoss ? 4 : 0));
  }

  /**
   * Calcula o dano real esperado recebido pelo Pokémon contra TODAS as espécies vivas no andar atual
   * (usando golpes reais de cada espécie inimiga quando carregados, incluindo cobertura 4x como
   * Fighting em Registeel/Regice ou Grass em Moltres, e detectando imunidade 0x como Magnezone vs Garbodor).
   */
  function calcularDanoRecebidoCampo({
    pk,
    pkEsp,
    st,
    mobs = null,
    primaryEnemyEsp,
    enemyLevel = 1000,
    attacksBySpecies = null,
    pokedexMap = null,
  }) {
    const lv = Math.max(1, Number(enemyLevel) || 1000);
    const maxHpRef = Number(pk?.maxHp) > 0 ? Number(pk.maxHp) : Math.max(24, Math.round(st.hp * 12));
    const speciesCounts = new Map();

    const list = Array.isArray(mobs) && mobs.length
      ? mobs
      : [{ speciesId: primaryEnemyEsp?.id, nome: primaryEnemyEsp?.name, chefeTorre: false }];
    for (const m of list) {
      if (!m || m.morto || (m.hp != null && Number(m.hp) <= 0)) continue;
      const esp = m.speciesId
        ? (pokedexMap?.[m.speciesId] || pokedexMap?.[String(m.speciesId)] || resolverEspeciePorNome(m.nome, pokedexMap))
        : resolverEspeciePorNome(m.nome, pokedexMap);
      if (!esp) continue;
      const w = m.chefeTorre ? 2.5 : 1.0;
      const key = String(esp.id || esp.name);
      const cur = speciesCounts.get(key) || { esp, weight: 0 };
      cur.weight += w;
      speciesCounts.set(key, cur);
    }
    if (!speciesCounts.size && primaryEnemyEsp) {
      speciesCounts.set(String(primaryEnemyEsp.id || primaryEnemyEsp.name), { esp: primaryEnemyEsp, weight: 1 });
    }

    let sumAvgDmg = 0;
    let sumNeutral = 0;
    let sumWeight = 0;
    let worstDefMult = 0;
    let worstTipo = null;

    for (const { esp: eEsp, weight: spW } of speciesCounts.values()) {
      const iv = 16;
      const eAtk = Math.max(1, (((Number(eEsp.atk ?? eEsp.baseAtk) || 80) + 2 * iv) * lv) / 100);
      const eSpAtk = Math.max(1, (((Number(eEsp.spAtk ?? eEsp.baseSpAtk) || 80) + 2 * iv) * lv) / 100);
      const eT1 = eEsp.t1 ? String(eEsp.t1).toUpperCase() : 'NORMAL';
      const eT2 = eEsp.t2 ? String(eEsp.t2).toUpperCase() : null;
      const catSig = eAtk >= eSpAtk ? 'PHYSICAL' : 'SPECIAL';
      const eAttacks = attacksBySpecies && eEsp.id
        ? (attacksBySpecies[eEsp.id] || attacksBySpecies[String(eEsp.id)] || null)
        : null;

      const moves = [];
      if (Array.isArray(eAttacks) && eAttacks.length) {
        for (const a of eAttacks) {
          if (!a || (Number(a.power) || 0) <= 0 || (Number(a.learnLevel) || 1) > lv) continue;
          const pw = Number(a.power);
          const cd = Number(a.cooldownMs) > 0 ? Number(a.cooldownMs) : cooldownDoPoder(pw);
          const rawCat = String(a.category || catSig).toUpperCase() === 'SPECIAL' ? 'SPECIAL' : 'PHYSICAL';
          const cat = (pw >= 600 && !a.categoriaFixa) ? catSig : rawCat;
          moves.push({ power: pw, type: String(a.type || eT1).toUpperCase(), category: cat, cooldownMs: cd });
        }
      }
      if (!moves.length) {
        moves.push({ power: 100, type: eT1, category: catSig, cooldownMs: 30000 });
        if (eT2) moves.push({ power: 100, type: eT2, category: catSig, cooldownMs: 30000 });
        if ((Number(eEsp.bestMove?.power) || 0) >= 600) {
          moves.push({ power: 600, type: String(eEsp.bestMove?.type || eT1).toUpperCase(), category: catSig, cooldownMs: COOLDOWN_600_MS });
        }
      }

      let wDmg = 0;
      let wSum = 0;
      for (const m of moves) {
        const efRaw = evaluator.efetividadeTipo(m.type, pkEsp.t1, pkEsp.t2);
        const efAmp = amplificarEfetividadeTorre(efRaw, AMPLIACAO_TORRE);
        const stab = m.type === eT1 || (eT2 && m.type === eT2);
        const atkS = m.category === 'SPECIAL' ? eSpAtk : eAtk;
        const defS = m.category === 'SPECIAL' ? st.spDef : st.def;
        const dmg = calcularDanoGolpePvE(lv, m.power, atkS, defS, stab, efAmp);
        const w = (m.power / Math.max(4000, m.cooldownMs)) * (stab ? 1.6 : 1.0);
        wDmg += dmg * w;
        wSum += w;
        if (efRaw > worstDefMult && (stab || (m.power >= 100 && efRaw >= 2))) {
          worstDefMult = efRaw;
          worstTipo = m.type;
        }
      }

      const spAvg = wSum > 0 ? wDmg / wSum : 1;
      const spNeut = calcularDanoGolpePvE(lv, 110, Math.max(eAtk, eSpAtk), Math.max(1, (st.def + st.spDef) / 2), true, 1.0);
      sumAvgDmg += spAvg * spW;
      sumNeutral += spNeut * spW;
      sumWeight += spW;
    }

    const avgHitDmg = sumWeight > 0 ? sumAvgDmg / sumWeight : 1;
    const neutralHit = sumWeight > 0 ? sumNeutral / sumWeight : 1;
    const isImmune = avgHitDmg <= neutralHit * 0.06;
    const effIncomingDmg = isImmune ? Math.max(neutralHit * 0.012, avgHitDmg) : Math.max(neutralHit * 0.04, avgHitDmg);
    const hpLossFracPerHit = effIncomingDmg / Math.max(1, maxHpRef);

    return {
      avgHitDmg,
      hpLossFracPerHit,
      defMult: worstDefMult,
      defTipo: worstTipo,
      isImmune,
    };
  }

  /**
   * Calcula pontuação PvE/Torre V3 (Eficiência de Sobrevivência = Dano Causado por % de HP Perdido):
   * - `steadyScore`: usa DPS sustentado (30s sem viés de recarga momentânea) dividido pela taxa real
   *   de perda de HP contra todas as espécies vivas no andar. Elimina oscilações por golpes médios em CD.
   * - `burstScore`: usa DPS da janela imediata de 8s (com cooldowns ao vivo) para rotação tática de
   *   burst 600/Z-Move em Chefes sem nunca sacrificar defesa ou causar ping-pong.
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
    const hpPct100 = Math.round(hpPct * 100);

    const temZMove = !!(pk.tmElemental || pk.tm_elemental);
    const aoeSet = opts.towerAoeSet instanceof Set
      ? opts.towerAoeSet
      : new Set((Array.isArray(opts.towerAoeIds) ? opts.towerAoeIds : []).map(String));
    const temAoe = !!(pk.tmAoe || pk.tm_aoe || aoeSet.has(String(pk.id)));
    const multZ = temZMove ? 1.55 : 1.0;
    const multAoe = temAoe && (Number(opts.livingMobsCount) || 1) >= 2 ? 1.38 : 1.0;

    const rawPower = Math.pow(Math.max(1, atk * def * hpC), 1 / 3) * multZ * multAoe;
    const of = melhorMultiplicadorOfensivo(pk, pkEsp, enemyEsp);
    const inc = calcularDanoRecebidoCampo({
      pk,
      pkEsp,
      st,
      mobs: opts.mobs || null,
      primaryEnemyEsp: enemyEsp,
      enemyLevel: opts.enemyLevel || 1000,
      attacksBySpecies: opts.attacksBySpecies || null,
      pokedexMap,
    });
    const defMult = inc.defMult;
    const defTipo = inc.defTipo;

    const andar = Number(opts.andar) || 0;
    const ownRetreatPct = calcularLimiarRecuoDinamico(
      defMult,
      opts.retreatHpPct ?? DEFAULT_TOWER_CONFIG.retreatHpPct,
      !!opts.isBoss,
      andar,
    );
    const isBelowRetreat = ownRetreatPct > 0 && pk.hp != null && hpPct100 <= ownRetreatPct;
    const isBenchLocked = !opts.isActive && ownRetreatPct > 0 && pk.hp != null && hpPct100 <= ownRetreatPct + BENCH_REENTRY_HP_BUFFER;

    const defFactor = fatorDefensivo(defMult, opts.prioritizeDefense !== false);
    const survFactor = fatorSobrevivenciaHp(hpPct, defMult, ownRetreatPct);
    const staticScore = rawPower * fatorOfensivo(of.mult) * defFactor * survFactor;
    const effectiveHp = calcularHpEfetivoTorre(pk.hp, maxHpRef, defMult);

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
      remainingCdMap: opts.hasLiveCooldowns ? (opts.remainingCdMap || null) : null,
      horizonMs: opts.horizonMs || ROTATION_WINDOW_MS,
      swapPenaltyMs: opts.swapPenaltyMs ?? SWAP_PENALTY_MS,
    });
    const simSteady = simularJanelaDanoTorre({
      pk,
      pkEsp,
      st,
      enemyEsp,
      enemyLevel: opts.enemyLevel || 1000,
      livingMobsCount: opts.livingMobsCount || 1,
      temAoe,
      isActive: true,
      speciesAttacks: opts.speciesAttacks || null,
      remainingCdMap: null,
      horizonMs: STEADY_WINDOW_MS,
      swapPenaltyMs: 0,
    });

    // Eficiência de sobrevivência V3: dano por % de HP perdido no andar atual
    const floorDanger = andar > 0 && andar <= 10 ? 0.60 : (andar > 0 && andar <= 16 ? 1.00 : 1.20);
    const incFloor = inc.isImmune ? 0.00035 : 0.0015;
    const incPow = Math.pow(Math.max(incFloor, inc.hpLossFracPerHit), floorDanger);
    const prioritizeDef = opts.prioritizeDefense !== false;
    const defTierMult = inc.isImmune ? (prioritizeDef ? 3.20 : 2.20)
      : (defMult <= 0.25 ? (prioritizeDef ? 1.45 : 1.25)
      : (defMult <= 0.5 ? (prioritizeDef ? 1.25 : 1.12)
      : (defMult <= 1 ? 1.0
      : (defMult <= 2 ? (prioritizeDef ? 0.45 : 0.68) : (prioritizeDef ? 0.14 : 0.28)))));
    const hpWeight = inc.isImmune ? 1.0 : (isBelowRetreat ? 0.12 : (0.68 + 0.44 * hpPct));

    const steadyScore = (simSteady.windowDps / incPow) * hpWeight * defTierMult;
    const burstScore = (sim.windowDps / incPow) * hpWeight * defTierMult;
    const score = steadyScore;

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
      hpPct: hpPct100,
      effectiveHp: Math.round(effectiveHp),
      atkMult: of.mult,
      atkTipo: of.tipo,
      defMult,
      defTipo,
      isImmune: inc.isImmune,
      hpLossFracPerHit: Number(inc.hpLossFracPerHit.toFixed(5)),
      ownRetreatPct,
      isBelowRetreat,
      isBenchLocked,
      rawPower: Math.round(rawPower),
      staticScore: Math.round(staticScore),
      steadyScore: Math.round(steadyScore),
      burstScore: Math.round(burstScore),
      score: Math.round(score),
      temZMove,
      temAoe,
      windowDps: sim.windowDps,
      steadyDps: simSteady.windowDps,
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
   * usando Eficiência de Sobrevivência V3 (Dano por % de HP perdido) + travas rígidas anti ping-pong:
   * - Nunca puxa de volta um Pokémon recuado com HP baixo enquanto o ativo está seguro;
   * - Nunca troca de um ativo seguro (≤1×) para uma fraqueza 2×/4×;
   * - Explora imunidades 0× (ex.: Magnezone vs Poison, Whiscash vs Electric) com ~0% perda de HP;
   * - Rotaciona bursts 600/Z-Move em Chefes (ou com defesa igual/superior) sem desperdiçar swaps em mobs comuns.
   * Nunca mexe no Depot.
   */
  function planejarTrocaTorre({
    inTower = false,
    noCentro = false,
    trainerLevel = 0,
    activeId = null,
    pokemons = [],
    postoIds = [],
    enemy = null,
    mobs = null,
    livingMobsCount = 1,
    towerAoeIds = [],
    andar = 0,
    pokedexMap = {},
    attacksBySpecies = null,
    cooldownsByPokemon = null,
    cooldownsSyncedAt = 0,
    config = DEFAULT_TOWER_CONFIG,
    nowMs = Date.now(),
    lastSwapAt = 0,
    lastOutAtById = null,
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

    const towerAoeSet = new Set((Array.isArray(towerAoeIds) ? towerAoeIds : []).map(String));
    const floorNum = Number(andar) || 0;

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

    const hasLiveCooldowns = !!(cfg.rotationEnabled && cooldownsByPokemon && typeof cooldownsByPokemon === 'object' && Object.keys(cooldownsByPokemon).length > 0);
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
        towerAoeSet,
        mobs,
        livingMobsCount,
        enemyLevel: enemyInfo.level || 1000,
        andar: floorNum,
        isBoss: enemyInfo.chefeTorre,
        isActive: activeIdStr != null && String(pk.id) === activeIdStr,
        attacksBySpecies,
        speciesAttacks,
        remainingCdMap,
      });
      if (evaluated) {
        const lastOut = lastOutAtById ? (Number(lastOutAtById[evaluated.id]) || 0) : 0;
        evaluated.isRecentOut = evaluated.id !== activeIdStr && lastOut > 0 && (nowMs - lastOut) < REENTRY_LOCK_MS;
        eligible.push(evaluated);
      }
    }

    eligible.sort((a, b) => (b.steadyScore - a.steadyScore) || (b.burstScore - a.burstScore) || (b.level - a.level));
    const bestOverall = eligible[0] || null;
    const activeEval = activeRaw
      ? (eligible.find((e) => e.id === activeIdStr) || pontuarPokemonNaTorre(activeRaw, enemyEsp, pokedexMap, {
        prioritizeDefense: cfg.prioritizeDefense,
        rotationEnabled: cfg.rotationEnabled,
        retreatHpPct: cfg.retreatHpPct,
        hasLiveCooldowns,
        towerAoeIds,
        towerAoeSet,
        mobs,
        livingMobsCount,
        enemyLevel: enemyInfo.level || 1000,
        andar: floorNum,
        isBoss: enemyInfo.chefeTorre,
        isActive: true,
        attacksBySpecies,
        speciesAttacks: attacksBySpecies ? (attacksBySpecies[Number(activeRaw.speciesId) || 0] || attacksBySpecies[String(activeRaw.speciesId)] || null) : null,
        remainingCdMap: hasLiveCooldowns ? resolverCooldownsAtuais(activeRaw.id, cooldownsByPokemon, nowMs, cooldownsSyncedAt) : null,
      }))
      : null;

    if (!bestOverall) {
      return { shouldSwap: false, reason: 'no_eligible_pokemon', enemyInfo, best: null, activeEval, topCandidates: [] };
    }

    // 1. Ativo desmaiou -> troca imediata (sem cooldown de 3s no jogo!), priorizando saudáveis sem fraqueza 4x
    if (!activeAlive) {
      const healthyNon4x = eligible.filter((c) => !c.isBenchLocked && c.defMult < 4);
      const non4x = eligible.filter((c) => c.defMult < 4);
      const pick = healthyNon4x[0] || non4x[0] || bestOverall;
      return {
        shouldSwap: true,
        reason: 'active_fainted',
        enemyInfo,
        best: pick,
        activeEval,
        action: { kind: 'activate', targetId: pick.rawId, targetName: pick.nome, targetSlot: Number(pick.slot) },
        topCandidates: eligible.slice(0, MAX_EQUIPE),
      };
    }

    // 2. Respeita cooldown de troca do servidor (3s + folga) enquanto ativo está vivo
    if (nowMs - (Number(lastSwapAt) || 0) < ESPERA_TROCA_ATIVO_MS) {
      return { shouldSwap: false, reason: 'cooldown', enemyInfo, best: bestOverall, activeEval, topCandidates: eligible.slice(0, MAX_EQUIPE) };
    }

    // 3. Recuo protetor por HP crítico dinâmico: escolhe o melhor colega seguro NÃO-travado (sem rejeitar
    //    um carry 2x SE + AoE só porque o ativo resistia 0.5x!)
    if (activeEval && activeEval.isBelowRetreat) {
      const safeRetreats = eligible.filter((c) =>
        c.id !== activeIdStr
        && !c.isBenchLocked
        && c.hpPct >= activeEval.hpPct + 14
        && (c.defMult < 4 || activeEval.hpPct <= 12)
        && (c.defMult <= 1 || c.defMult <= activeEval.defMult || c.hpPct >= 62)
      );
      if (safeRetreats.length) {
        const safer = safeRetreats[0];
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

    // 4. Pool seguro de trocas proativas com TRAVAS RÍGIDAS anti ping-pong:
    //    - Nunca puxa de volta um Pokémon em `isBenchLocked` (recuado/HP baixo) enquanto o ativo está seguro
    //    - Nunca entra numa fraqueza 2x/4x vindo de um ativo seguro (<= 1x) com ataque válido
    //    - Nunca entra em fraqueza 4x vindo de um ativo não-4x
    //    - Nunca volta em < 12s para um Pokémon de quem acabamos de sair (exceto escapar fraqueza ou imunidade 0x)
    const activeSafeHp = activeEval && !activeEval.isBelowRetreat;
    const activeWeak = activeEval && activeEval.defMult >= 2;
    const safePool = eligible.filter((c) => {
      if (c.id === activeIdStr) return true;
      // Imunidade 0x real (ex.: Steel vs 100% Poison) não toma dano mesmo com HP baixo -> sempre liberado!
      if (activeSafeHp && c.isBenchLocked && !c.isImmune) return false;
      if (!activeWeak && activeEval && activeEval.atkMult > 0 && c.defMult >= 2) return false;
      if (activeEval && activeEval.defMult < 4 && c.defMult >= 4) return false;
      if (!activeWeak && c.isRecentOut && !c.isImmune) return false;
      return true;
    });

    const bestSteady = [...safePool].sort((a, b) => (b.steadyScore - a.steadyScore) || (b.level - a.level))[0] || bestOverall;

    // 5. Guarda contra desperdício de troca em mob comum quase morto (não aplica em Chefe nem em fraqueza)
    if (!enemyInfo.chefeTorre && !activeWeak && enemyInfo.hp != null && enemyInfo.maxHp > 0 && activeEval && bestSteady.id !== activeIdStr) {
      const enemyHpFrac = Number(enemyInfo.hp) / Math.max(1, Number(enemyInfo.maxHp));
      const almostDead = enemyHpFrac <= 0.28 && (Number(enemyInfo.hp) <= activeEval.finishInTwoHitsDmg || enemyHpFrac <= 0.16);
      if (almostDead && !bestSteady.isImmune) {
        return { shouldSwap: false, reason: 'finish_off_target', enemyInfo, best: bestSteady, activeEval, topCandidates: eligible.slice(0, MAX_EQUIPE) };
      }
    }

    // 6A. Escapar de fraqueza (2x/4x) para um matchup estritamente mais seguro
    if (activeWeak && bestSteady.id !== activeIdStr && bestSteady.defMult < activeEval.defMult && bestSteady.steadyScore >= activeEval.steadyScore * 1.05) {
      return {
        shouldSwap: true,
        reason: 'escape_weakness',
        enemyInfo,
        best: bestSteady,
        activeEval,
        action: { kind: 'activate', targetId: bestSteady.rawId, targetName: bestSteady.nome, targetSlot: Number(bestSteady.slot) },
        topCandidates: eligible.slice(0, MAX_EQUIPE),
      };
    }

    // 6B. Imunidade 0x ("andar grátis" sem perda de HP — ex.: Magnezone vs Garbodor, Whiscash vs Electrode)
    if (activeEval && bestSteady.id !== activeIdStr && bestSteady.isImmune && !activeEval.isImmune && bestSteady.steadyScore >= activeEval.steadyScore * 1.15) {
      return {
        shouldSwap: true,
        reason: 'better_counter',
        enemyInfo,
        best: bestSteady,
        activeEval,
        action: { kind: 'activate', targetId: bestSteady.rawId, targetName: bestSteady.nome, targetSlot: Number(bestSteady.slot) },
        topCandidates: eligible.slice(0, MAX_EQUIPE),
      };
    }

    // 6C. Melhor counter sustentado do andar (usa `steadyScore` para nunca oscilar por golpe comum em CD)
    const minSteadyRatio = floorNum > 0 && floorNum <= 10
      ? Math.max(1.55, 1 + (cfg.minGainPct * 2) / 100)
      : Math.max(1.28, 1 + cfg.minGainPct / 100);
    if (activeEval && bestSteady.id !== activeIdStr && bestSteady.steadyScore >= activeEval.steadyScore * minSteadyRatio) {
      return {
        shouldSwap: true,
        reason: 'better_counter',
        enemyInfo,
        best: bestSteady,
        activeEval,
        action: { kind: 'activate', targetId: bestSteady.rawId, targetName: bestSteady.nome, targetSlot: Number(bestSteady.slot) },
        topCandidates: eligible.slice(0, MAX_EQUIPE),
      };
    }

    // 6D. Rotação tática de Burst (600/Z-Move) APENAS onde gera ganho líquido real de HP/tempo:
    //     - Em CHEFES (`chefeTorre`): rotaciona 600/Z-Move entre colegas seguros (defMult <= 1, não-travados)
    //       quando o ativo está sem burst pronto por >= 8s.
    //     - Nunca troca em andar comum só p/ despejar single-target 600 perdendo defesa e tomando hits livres no swap!
    if (
      hasLiveCooldowns
      && enemyInfo.chefeTorre
      && activeEval
      && activeEval.readyBurstMoves === 0
      && activeEval.nextBurstReadyMs >= 8000
    ) {
      const burstCandidates = safePool
        .filter((c) => c.id !== activeIdStr && c.readyBurstMoves >= 1 && c.defMult <= Math.max(1, activeEval.defMult))
        .sort((a, b) => (b.burstScore - a.burstScore) || (b.steadyScore - a.steadyScore));
      const bestBurst = burstCandidates[0] || null;
      if (bestBurst && bestBurst.burstScore >= activeEval.burstScore * 1.55) {
        const isReturn = bestBurst.steadyScore >= activeEval.steadyScore * 1.02;
        return {
          shouldSwap: true,
          reason: isReturn ? 'burst_return' : 'cooldown_rotation',
          enemyInfo,
          best: bestBurst,
          activeEval,
          action: { kind: 'activate', targetId: bestBurst.rawId, targetName: bestBurst.nome, targetSlot: Number(bestBurst.slot) },
          topCandidates: eligible.slice(0, MAX_EQUIPE),
        };
      }
    }

    if (activeIdStr && bestSteady.id === activeIdStr) {
      return { shouldSwap: false, reason: 'already_optimal', enemyInfo, best: bestSteady, activeEval, topCandidates: eligible.slice(0, MAX_EQUIPE) };
    }
    return { shouldSwap: false, reason: 'hysteresis_keep_active', enemyInfo, best: bestSteady, activeEval, topCandidates: eligible.slice(0, MAX_EQUIPE) };
  }

  /**
   * Planeja automaticamente a escolha de benefício da Torre (shared/torre.mjs):
   * - Andares múltiplos de 10 (`tipo === 'chefe'`): `aoe` (3×3 permanente num Pokémon vivo),
   *   `cura` (+15% HP em TODOS os vivos) ou `reviver` (revive 1 caído com 5% HP).
   * - Andares comuns (`tipo === 'comum'`): `dano` (+10% dano causado no próximo andar)
   *   ou `defesa` (-10% dano recebido no próximo andar).
   */
  function planejarEscolhaTorre({
    andar = 0,
    alvo = 30,
    escolha = null,
    pokemons = [],
    towerAoeIds = [],
    pokedexMap = {},
    config = DEFAULT_TOWER_CONFIG,
  } = {}) {
    const cfg = normalizarConfigTorre(config);
    if (!escolha || typeof escolha !== 'object') {
      return { shouldChoose: false, reason: 'no_choice_pending' };
    }
    const tipo = String(escolha.tipo || '').toLowerCase();
    if (tipo !== 'chefe' && tipo !== 'comum') {
      return { shouldChoose: false, reason: 'unknown_choice_type' };
    }

    const team = (Array.isArray(pokemons) ? pokemons : [])
      .filter((p) => p && p.id != null && p.slot != null)
      .map((p) => {
        const esp = (p.speciesId ? (pokedexMap?.[p.speciesId] || pokedexMap?.[String(p.speciesId)]) : null)
          || resolverEspeciePorNome(p.nome || p.name, pokedexMap);
        const st = esp ? evaluator.calcularStatsNoNivel(p, esp, p.level || 1) : null;
        const maxHp = Number(p.maxHp) > 0 ? Number(p.maxHp) : (st ? Math.max(24, Math.round(st.hp * 12)) : 100);
        const hp = p.hp != null ? Math.max(0, Number(p.hp)) : maxHp;
        const hpPct = maxHp > 0 ? Math.max(0, Math.min(100, Math.round((hp / maxHp) * 100))) : 100;
        const rawPower = st
          ? Math.pow(Math.max(1, Math.max(st.atk, st.spAtk) * ((st.def + st.spDef) / 2) * maxHp), 1 / 3)
          : Math.max(1, Number(p.level) || 1);
        const temZMove = !!(p.tmElemental || p.tm_elemental);
        return {
          rawId: p.id,
          id: String(p.id),
          nome: String(p.nome || p.name || esp?.name || `#${p.speciesId || '?'}`),
          level: Number(p.level) || 1,
          hp,
          maxHp,
          hpPct,
          alive: hp > 0,
          rawPower,
          temZMove,
          tmAoe: !!(p.tmAoe || p.tm_aoe),
        };
      });

    const aoeSet = new Set((Array.isArray(towerAoeIds) ? towerAoeIds : []).map(String));
    const alive = team.filter((p) => p.alive);
    const fainted = team.filter((p) => !p.alive).sort((a, b) => (b.rawPower - a.rawPower) || (b.level - a.level));
    const avgAliveHpPct = alive.length
      ? Math.round(alive.reduce((s, p) => s + p.hpPct, 0) / alive.length)
      : 0;
    const minAliveHpPct = alive.length ? Math.min(...alive.map((p) => p.hpPct)) : 0;
    const lowHpCount = alive.filter((p) => p.hpPct < 55).length;
    const nextAndar = (Number(andar) || 0) + 1;
    const remainingFloors = Math.max(0, (Number(alvo) || 30) - (Number(andar) || 0));

    // Escolha de andar comum: Defesa (-10% dano recebido) supera Dano (+10%) a partir do andar 15
    // porque evita overkill desperdiçado com AoE e reduz 100% dos golpes recebidos até o Andar 30.
    if (tipo === 'comum') {
      const enteringBoss = nextAndar % 10 === 0;
      let opcao = 'dano';
      let reason = `Andar ${nextAndar}: início rápido (${avgAliveHpPct}% HP médio) → +${TORRE_BONUS_DANO_PCT}% dano.`;
      if (
        nextAndar >= 15
        || enteringBoss
        || avgAliveHpPct < 88
        || alive.length <= 4
        || minAliveHpPct < 60
      ) {
        opcao = 'defesa';
        reason = enteringBoss
          ? `Chefe no Andar ${nextAndar} (${avgAliveHpPct}% HP médio) → -${TORRE_BONUS_DEFESA_PCT}% dano recebido.`
          : `Andar ${nextAndar} (${alive.length} vivos, ${avgAliveHpPct}% HP médio) → -${TORRE_BONUS_DEFESA_PCT}% dano recebido p/ preservar HP.`;
      }
      return {
        shouldChoose: cfg.autoChoiceEnabled && cfg.choicePolicy !== 'manual',
        tipo,
        andar: Number(andar) || 0,
        opcao,
        pokemonId: null,
        pokemonName: '',
        reason,
        stats: { aliveCount: alive.length, faintedCount: fainted.length, avgAliveHpPct, minAliveHpPct },
      };
    }

    // Escolha de marco de 10 andares (`tipo === 'chefe'`): AoE 3×3 vs Cura (+15% todos) vs Reviver (1 c/ 5% HP)
    const aoeEligible = alive
      .filter((p) => !p.tmAoe && !aoeSet.has(p.id))
      .sort((a, b) => {
        const sa = a.rawPower * (a.temZMove ? 1.12 : 1) * (a.hpPct >= 45 ? 1 : 0.72);
        const sb = b.rawPower * (b.temZMove ? 1.12 : 1) * (b.hpPct >= 45 ? 1 : 0.72);
        return (sb - sa) || (b.level - a.level);
      });
    const aliveWithAoeCount = alive.filter((p) => p.tmAoe || aoeSet.has(p.id)).length;
    const bestAoe = aoeEligible[0] || null;
    const teamRankedByPower = [...team].sort((a, b) => b.rawPower - a.rawPower);
    const topCarryIds = new Set(teamRankedByPower.slice(0, 2).map((p) => p.id));
    const faintedTopCarry = fainted.find((p) => topCarryIds.has(p.id)) || null;
    const bestRevive = fainted[0] || null;

    let opcao = 'cura';
    let pokemonId = null;
    let pokemonName = '';
    let reason = `Cura +${TORRE_CURA_PCT}% em ${alive.length} Pokémon vivos (HP médio ${avgAliveHpPct}%).`;

    if (cfg.choicePolicy === 'prefer_aoe') {
      if (bestAoe && remainingFloors >= 1 && alive.length >= 2 && avgAliveHpPct >= 38) {
        opcao = 'aoe';
        pokemonId = bestAoe.rawId;
        pokemonName = bestAoe.nome;
        reason = `AoE 3×3 permanente em ${bestAoe.nome} Nv${bestAoe.level} (política Priorizar AoE).`;
      } else if (bestRevive && alive.length <= 2) {
        opcao = 'reviver';
        pokemonId = bestRevive.rawId;
        pokemonName = bestRevive.nome;
        reason = `Emergência (${alive.length} vivos): reviver ${bestRevive.nome} (5% HP).`;
      }
    } else if (cfg.choicePolicy === 'prefer_heal') {
      if (avgAliveHpPct >= 92 && bestAoe && remainingFloors >= 2) {
        opcao = 'aoe';
        pokemonId = bestAoe.rawId;
        pokemonName = bestAoe.nome;
        reason = `Equipe cheia (${avgAliveHpPct}% HP) → AoE 3×3 permanente em ${bestAoe.nome} em vez de desperdiçar cura.`;
      } else if (bestRevive && alive.length <= 2) {
        opcao = 'reviver';
        pokemonId = bestRevive.rawId;
        pokemonName = bestRevive.nome;
        reason = `Poucos vivos (${alive.length}) → reviver ${bestRevive.nome}.`;
      }
    } else {
      // Política padrão 'smart':
      // 1) 1º AoE 3×3 (ex: Andar 10) é o maior multiplicador de sobrevivência e velocidade
      //    porque limpa enxames 2–3× mais rápido nos próximos 10–20 andares.
      if (bestAoe && aliveWithAoeCount === 0 && remainingFloors >= 5 && alive.length >= 3 && avgAliveHpPct >= 48) {
        opcao = 'aoe';
        pokemonId = bestAoe.rawId;
        pokemonName = bestAoe.nome;
        reason = `1º AoE 3×3 permanente em ${bestAoe.nome} Nv${bestAoe.level} (${remainingFloors} andares restantes · limpa enxames muito mais rápido e reduz dano sofrido).`;
      } else if (bestAoe && aliveWithAoeCount === 1 && remainingFloors >= 8 && alive.length >= 4 && avgAliveHpPct >= 58) {
        // 2) 2º AoE 3×3 (ex: Andar 20) gera dupla limpeza de enxames nos andares 21–30 (provado superior à cura +15% quando HP >= 58%)
        opcao = 'aoe';
        pokemonId = bestAoe.rawId;
        pokemonName = bestAoe.nome;
        reason = `2º AoE 3×3 permanente em ${bestAoe.nome} Nv${bestAoe.level} (${avgAliveHpPct}% HP médio → dupla rotação AoE p/ Andares ${nextAndar}–${alvo}).`;
      } else if (bestAoe && avgAliveHpPct >= 92 && remainingFloors >= 2) {
        // Nunca desperdiçar cura em equipe quase 100% cheia
        opcao = 'aoe';
        pokemonId = bestAoe.rawId;
        pokemonName = bestAoe.nome;
        reason = `Equipe quase cheia (${avgAliveHpPct}% HP) → AoE 3×3 permanente em ${bestAoe.nome}.`;
      } else if (bestRevive && (alive.length <= 2 || (faintedTopCarry && alive.length <= 3 && avgAliveHpPct >= 70))) {
        const alvoRev = faintedTopCarry || bestRevive;
        opcao = 'reviver';
        pokemonId = alvoRev.rawId;
        pokemonName = alvoRev.nome;
        reason = `Reviver carry ${alvoRev.nome} (${TORRE_REVIVE_PCT}% HP — apenas ${alive.length} vivos restantes).`;
      } else {
        opcao = 'cura';
        pokemonId = null;
        pokemonName = '';
        reason = `Cura +${TORRE_CURA_PCT}% HP em ${alive.length} vivos (+${alive.length * TORRE_CURA_PCT}% HP total · média atual ${avgAliveHpPct}%).`;
      }
    }

    return {
      shouldChoose: cfg.autoChoiceEnabled && cfg.choicePolicy !== 'manual',
      tipo,
      andar: Number(andar) || 0,
      opcao,
      pokemonId,
      pokemonName,
      reason,
      stats: {
        aliveCount: alive.length,
        faintedCount: fainted.length,
        avgAliveHpPct,
        minAliveHpPct,
        aliveWithAoeCount,
      },
    };
  }

  return {
    MAX_EQUIPE,
    FOLGA_NIVEL_POKEMON,
    ESPERA_TROCA_ATIVO_MS,
    TORRE_CURA_PCT,
    TORRE_REVIVE_PCT,
    TORRE_BONUS_DANO_PCT,
    TORRE_BONUS_DEFESA_PCT,
    COOLDOWN_600_MS,
    ZMOVE_POWER_PVE,
    ZMOVE_COOLDOWN_MS,
    ROTATION_WINDOW_MS,
    STEADY_WINDOW_MS,
    SWAP_PENALTY_MS,
    REENTRY_LOCK_MS,
    BENCH_REENTRY_HP_BUFFER,
    CHOICE_POLICIES,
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
    calcularDanoRecebidoCampo,
    calcularHpEfetivoTorre,
    calcularLimiarRecuoDinamico,
    montarGolpesPokemon,
    resolverCooldownsAtuais,
    simularJanelaDanoTorre,
    selecionarInimigoPrioritario,
    melhorMultiplicadorOfensivo,
    piorMultiplicadorDefensivo,
    pontuarPokemonNaTorre,
    planejarTrocaTorre,
    planejarEscolhaTorre,
  };
}));
