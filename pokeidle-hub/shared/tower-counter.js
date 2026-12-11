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
  const ESPERA_TROCA_ATIVO_MS = 3800; // 3000ms do jogo + 800ms folga de rede

  const DEFAULT_TOWER_CONFIG = Object.freeze({
    enabled: false,
    allowDepot: true,
    prioritizeDefense: true,
    minLevel: 0,
    minGainPct: 18,
    accountId: 'c1',
  });

  // Fallback de espécies especiais de Torre que podem não estar na pokedex padrão (ex: Andar 100)
  const EXTRA_SPECIES_FALLBACK = {
    'eternatus eternamax': { id: 890, name: 'Eternatus Eternamax', t1: 'POISON', t2: 'DRAGON', bestMove: { type: 'DRAGON', category: 'SPECIAL', power: 160 } },
    eternatus: { id: 890, name: 'Eternatus', t1: 'POISON', t2: 'DRAGON', bestMove: { type: 'DRAGON', category: 'SPECIAL', power: 160 } },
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
    return {
      enabled: !!src.enabled,
      allowDepot: src.allowDepot !== false,
      prioritizeDefense: src.prioritizeDefense !== false,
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
    // Remove prefixos eventuais de prefixo/título (ex: "Brave Blastoise", "Hard Golem")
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
    if (pk?.tmElemental) {
      const zmType = String(pk.tmElemental).toUpperCase().replace(/^Z-?MOVE\s*/i, '').trim();
      if (zmType) tiposAtaque.add(zmType);
    }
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
    return 0.12; // 0x imunidade
  }

  function fatorDefensivo(mult, prioritizeDefense = true) {
    if (mult === 0) return prioritizeDefense ? 1.50 : 1.30;
    if (mult <= 0.25) return prioritizeDefense ? 1.40 : 1.22;
    if (mult <= 0.5) return prioritizeDefense ? 1.24 : 1.12;
    if (mult <= 1) return 1.0;
    if (mult <= 2) return prioritizeDefense ? 0.58 : 0.72;
    return prioritizeDefense ? 0.28 : 0.45; // 4x fraqueza pesada
  }

  /**
   * Calcula poder real PvE/Torre do Pokémon no seu nível atual × multiplicadores de tipo ofensivo/defensivo.
   */
  function pontuarPokemonNaTorre(pk, enemyEsp, pokedexMap, opts = {}) {
    const pkEsp = pokedexMap?.[pk.speciesId] || pokedexMap?.[String(pk.speciesId)] || null;
    if (!pkEsp) return null;

    const st = evaluator.calcularStatsNoNivel(pk, pkEsp, pk.level || 1);
    if (!st) return null;

    const atk = Math.max(st.atk, st.spAtk);
    const def = (st.def + st.spDef) / 2;
    const hpC = Math.max(24, st.hp * 12);
    const temZMove = !!(pk.tmElemental || pk.tm_elemental);
    const temAoe = !!(pk.tmAoe || pk.tm_aoe || (Array.isArray(opts.towerAoeIds) && opts.towerAoeIds.includes(pk.id)));
    const multZ = temZMove ? 1.55 : 1.0;
    const multAoe = temAoe && (Number(opts.livingMobsCount) || 1) >= 2 ? 1.22 : 1.0;

    // Poder real escalado em raiz cúbica para equilibrar dano + resistência sem explodir números
    const rawPower = Math.pow(Math.max(1, atk * def * hpC), 1 / 3) * multZ * multAoe;
    const of = melhorMultiplicadorOfensivo(pk, pkEsp, enemyEsp);
    const df = piorMultiplicadorDefensivo(pkEsp, enemyEsp);

    const score = rawPower * fatorOfensivo(of.mult) * fatorDefensivo(df.mult, opts.prioritizeDefense !== false);
    return {
      id: String(pk.id),
      rawId: pk.id,
      speciesId: Number(pk.speciesId),
      nome: String(pk.nome || pk.name || pkEsp.name || `#${pk.speciesId}`),
      level: Number(pk.level) || 1,
      shiny: !!pk.shiny,
      slot: pk.slot ?? null,
      inTeam: pk.slot != null,
      tipos: [pkEsp.t1, pkEsp.t2].filter(Boolean),
      atkMult: of.mult,
      atkTipo: of.tipo,
      defMult: df.mult,
      defTipo: df.tipo,
      rawPower: Math.round(rawPower),
      score: Math.round(score),
      temZMove,
      temAoe,
    };
  }

  /**
   * Decide se deve trocar de Pokémon (na Equipe ou puxando do Depot) para enfrentar o inimigo atual da Torre.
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

    const postoSet = new Set((Array.isArray(postoIds) ? postoIds : [...(postoIds || [])]).map(String));
    const activeIdStr = activeId != null ? String(activeId) : null;
    const activeRaw = pokemons.find((p) => p && String(p.id) === activeIdStr) || null;
    const activeAlive = !!activeRaw && (activeRaw.hp == null || Number(activeRaw.hp) > 0) && podeUsarPokemon(trainerLevel, activeRaw);

    const eligible = [];
    for (const pk of Array.isArray(pokemons) ? pokemons : []) {
      if (!pk || pk.id == null) continue;
      if (postoSet.has(String(pk.id))) continue;
      if (!podeUsarPokemon(trainerLevel, pk)) continue;
      if (pk.hp != null && Number(pk.hp) <= 0) continue;
      if (!cfg.allowDepot && pk.slot == null) continue;
      if (cfg.minLevel > 0 && (Number(pk.level) || 1) < cfg.minLevel && String(pk.id) !== activeIdStr) continue;

      const evaluated = pontuarPokemonNaTorre(pk, enemyEsp, pokedexMap, {
        prioritizeDefense: cfg.prioritizeDefense,
        towerAoeIds,
        livingMobsCount,
      });
      if (evaluated) eligible.push(evaluated);
    }

    eligible.sort((a, b) => (b.score - a.score) || (Number(b.inTeam) - Number(a.inTeam)) || (b.level - a.level));
    const best = eligible[0] || null;
    const activeEval = activeRaw
      ? (eligible.find((e) => e.id === activeIdStr) || pontuarPokemonNaTorre(activeRaw, enemyEsp, pokedexMap, { prioritizeDefense: cfg.prioritizeDefense, towerAoeIds, livingMobsCount }))
      : null;

    if (!best) {
      return { shouldSwap: false, reason: 'no_eligible_pokemon', enemyInfo, best: null, activeEval, topCandidates: [] };
    }

    if (activeIdStr && best.id === activeIdStr && activeAlive) {
      return { shouldSwap: false, reason: 'already_optimal', enemyInfo, best, activeEval, topCandidates: eligible.slice(0, 4) };
    }

    // Respeita cooldown de troca do servidor (3s + folga) enquanto o ativo ainda está vivo
    if (activeAlive && nowMs - (Number(lastSwapAt) || 0) < ESPERA_TROCA_ATIVO_MS) {
      return { shouldSwap: false, reason: 'cooldown', enemyInfo, best, activeEval, topCandidates: eligible.slice(0, 4) };
    }

    // Histerese anti-oscilação: só troca se ativo caiu, está em desvantagem clara, ou o candidato é >= +minGainPct melhor
    const activeBadMatchup = activeEval && (activeEval.defMult >= 2 || activeEval.atkMult < 1);
    const minRatio = activeBadMatchup ? 1.08 : (1 + cfg.minGainPct / 100);
    if (activeAlive && activeEval && best.score < activeEval.score * minRatio) {
      return { shouldSwap: false, reason: 'hysteresis_keep_active', enemyInfo, best, activeEval, topCandidates: eligible.slice(0, 4) };
    }

    // Planeja ação exata de troca (direto na equipe OU Depot ↔ Equipe sem nunca zerar a equipe)
    const teamNow = pokemons.filter((p) => p && p.slot != null);
    const usedSlots = new Set(teamNow.map((p) => Number(p.slot)));
    let freeSlot = null;
    for (let i = 0; i < MAX_EQUIPE; i++) {
      if (!usedSlots.has(i)) { freeSlot = i; break; }
    }

    let action = null;
    if (best.inTeam) {
      action = {
        kind: 'activate',
        targetId: best.rawId,
        targetName: best.nome,
        targetSlot: best.slot,
      };
    } else if (freeSlot != null) {
      action = {
        kind: 'depot-to-free-slot',
        targetId: best.rawId,
        targetName: best.nome,
        targetSlot: freeSlot,
      };
    } else {
      // Equipe cheia (5/5): escolhe o membro NÃO-ativo com menor pontuação contra este inimigo para voltar ao depot
      const removable = teamNow
        .filter((p) => String(p.id) !== activeIdStr)
        .map((p) => ({
          pk: p,
          ev: eligible.find((e) => e.id === String(p.id)) || { score: 0 },
        }))
        .sort((a, b) => (a.ev.score - b.ev.score) || (Number(a.pk.level || 0) - Number(b.pk.level || 0)));

      const victim = removable[0]?.pk || null;
      if (!victim) {
        return { shouldSwap: false, reason: 'no_removable_team_slot', enemyInfo, best, activeEval, topCandidates: eligible.slice(0, 4) };
      }
      action = {
        kind: 'depot-swap-slot',
        removeId: victim.id,
        removeName: String(victim.nome || victim.name || `#${victim.speciesId}`),
        targetId: best.rawId,
        targetName: best.nome,
        targetSlot: Number(victim.slot),
      };
    }

    return {
      shouldSwap: true,
      reason: activeAlive ? (activeBadMatchup ? 'escape_weakness' : 'better_counter') : 'active_fainted',
      enemyInfo,
      best,
      activeEval,
      action,
      topCandidates: eligible.slice(0, 4),
    };
  }

  return {
    MAX_EQUIPE,
    FOLGA_NIVEL_POKEMON,
    ESPERA_TROCA_ATIVO_MS,
    DEFAULT_TOWER_CONFIG,
    normalizarConfigTorre,
    podeUsarPokemon,
    resolverEspeciePorNome,
    selecionarInimigoPrioritario,
    melhorMultiplicadorOfensivo,
    piorMultiplicadorDefensivo,
    pontuarPokemonNaTorre,
    planejarTrocaTorre,
  };
}));
