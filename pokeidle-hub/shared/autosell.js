/**
 * Auto-Venda PokeIdle Hub — planejador puro de venda automática em Gold.
 * UMD compatível com Node (main process / testes) e browser (renderer UI).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PokeIdleAutoSell = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ALLOWED_AUTOSELL_ACCOUNTS = Object.freeze(['c2', 'c3']);
  const ALLOWED_ACCOUNT_SET = new Set(ALLOWED_AUTOSELL_ACCOUNTS);
  const PENDING_TTL_MS = 45_000;
  const CURRENT_RULE_VERSION = 2;

  function ehContaPermitidaAutoVenda(accountId) {
    return ALLOWED_ACCOUNT_SET.has(String(accountId || '').trim().toLowerCase());
  }

  const DEFAULT_AUTOSELL_RULE = {
    ruleVersion: CURRENT_RULE_VERSION,
    ruleUpdatedAt: 0,
    enabled: false,
    startPrice: 50_000_000,
    dropStep: 5_000_000,
    floorPrice: 5_000_000,
    dropIntervalHours: 24,
    listingDays: 10,
    maxSlots: 0, // 0 = usar todos os slots disponíveis do servidor
    onlyOutland: true,
    excludeP5: true,
    excludeLegendary: true,
    excludeEquipped: true,
    excludeTeamSlots: true,
    maxLevel: 150,
    skipIds: [],
  };

  const PRECO_MIN_GOLD = 2;
  const TAXA_DIARIA_PADRAO = 100_000;
  const TAXA_VENDA_GOLD = 0.15;
  const STAT_KEYS = ['hp', 'atk', 'def', 'spAtk', 'spDef', 'speed'];
  const EXPO_QUALIDADE = { hp: 0.95, atk: 0.8, def: 0.8, spAtk: 0.8, spDef: 0.8, speed: 0.95 };
  const BONUS_POTENCIA = [0, 0.05, 0.1, 0.25, 1];
  const QUALIDADE_MIN = 0.8;
  const QUALIDADE_MAX = 1.8;

  function clampNum(val, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  function clampInt(val, min, max, fallback) {
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function ivsDeSomaNota(soma) {
    const s = Math.round(clampNum(soma, 6, 192));
    const med = Math.floor(s / 6);
    const rest = s - med * 6;
    const ivs = {};
    for (let i = 0; i < STAT_KEYS.length; i++) {
      ivs[STAT_KEYS[i]] = med + (i < rest ? 1 : 0);
    }
    return ivs;
  }

  function normalizarBasesEspecie(esp, refino) {
    const e = esp || {};
    const r = refino && typeof refino === 'object' ? refino : {};
    return {
      hp: (Number(e.hp ?? e.baseHp) || 80) + (Number(r.hp) || 0),
      atk: (Number(e.atk ?? e.baseAtk) || 80) + (Number(r.atk) || 0),
      def: (Number(e.def ?? e.baseDef) || 80) + (Number(r.def) || 0),
      spAtk: (Number(e.spAtk ?? e.baseSpAtk) || 80) + (Number(r.spAtk) || 0),
      spDef: (Number(e.spDef ?? e.baseSpDef) || 80) + (Number(r.spDef) || 0),
      speed: Number(e.speed ?? e.baseSpeed) || 80,
    };
  }

  function somaStatsNascimento({ ivSum, ivs, qualidade, potencia, shiny, bases }) {
    const resolvedIvs = ivs && typeof ivs === 'object' ? ivs : ivsDeSomaNota(ivSum ?? 6);
    const q = clampNum(qualidade || 1, QUALIDADE_MIN, QUALIDADE_MAX);
    const p = clampInt(potencia, 1, 5, 1);
    const mult = (1 + (BONUS_POTENCIA[p - 1] ?? 0)) * (shiny ? 3 : 1);
    let soma = 0;
    for (const k of STAT_KEYS) {
      const ivVal = k === 'speed'
        ? Number(resolvedIvs.speed ?? resolvedIvs.spd ?? resolvedIvs.spe ?? 1)
        : Number(resolvedIvs[k] ?? 1);
      soma += Math.round((bases[k] + 2 * clampNum(ivVal, 1, 32)) * (q ** EXPO_QUALIDADE[k]) * mult);
    }
    return soma;
  }

  function notaDeForcaRef(soma, refMin, refMax) {
    const s = clampNum(soma, refMin, refMax);
    const lo = Math.log(Math.max(1, refMin));
    const hi = Math.log(Math.max(refMin + 1, refMax));
    const bruta = 10 * (Math.log(Math.max(1, s)) - lo) / (hi - lo);
    return Math.round(clampNum(bruta, 0, 10) * 1000) / 1000;
  }

  /**
   * Espelha `notaDePokemon` de `shared/nota-pokemon.mjs` para casos em que o pacote
   * do servidor traz apenas os stats/IVs brutos sem o campo pré-calculado `nota`.
   */
  function calcularNotaMercado(pk, pokedexMap) {
    if (!pk || typeof pk !== 'object') return null;
    if (Number.isFinite(pk.nota)) return Number(pk.nota);
    const ivSum = pk.iv ?? pk.ivTotal ?? (pk.ivs || Number.isFinite(pk.ivSum) ? somaIvsPokemon(pk) : null);
    if (ivSum == null || !Number.isFinite(Number(ivSum)) || Number(ivSum) <= 0) return null;
    const sp = resolverEspeciePokedex(pk.speciesId, pokedexMap);
    const basesRef = normalizarBasesEspecie(null, null);
    const bases = normalizarBasesEspecie(sp, pk.refino);
    const basesLim = normalizarBasesEspecie(sp, null);

    const refMin = somaStatsNascimento({ ivSum: 6, qualidade: QUALIDADE_MIN, potencia: 1, shiny: false, bases: basesRef });
    const refMax = somaStatsNascimento({ ivSum: 192, qualidade: QUALIDADE_MAX, potencia: 5, shiny: true, bases: basesRef });
    const score = notaDeForcaRef(
      somaStatsNascimento({
        ivSum,
        ivs: Array.isArray(pk.ivs) ? ivsDeSomaNota(ivSum) : pk.ivs,
        qualidade: pk.quality ?? pk.qualidade ?? 1,
        potencia: resolverPotenciaNum(pk.potencia ?? pk.pot),
        shiny: !!pk.shiny,
        bases,
      }),
      refMin,
      refMax
    ) / 10;

    const minScore = notaDeForcaRef(
      somaStatsNascimento({ ivSum: 6, qualidade: QUALIDADE_MIN, potencia: 1, shiny: false, bases: basesLim }),
      refMin,
      refMax
    ) / 10;
    const maxScore = notaDeForcaRef(
      somaStatsNascimento({ ivSum: 192, qualidade: QUALIDADE_MAX, potencia: 5, shiny: true, bases: basesLim }),
      refMin,
      refMax
    ) / 10;

    if (maxScore <= minScore) return 0;
    const s = clampNum(score, minScore, maxScore);
    return Math.round(((10 * (s - minScore)) / (maxScore - minScore)) * 1000) / 1000;
  }

  function resolverPotenciaNum(pot) {
    if (typeof pot === 'number' && Number.isFinite(pot)) {
      return clampInt(pot, 1, 5, 1);
    }
    if (typeof pot === 'string') {
      const m = pot.trim().toUpperCase().match(/^P?([1-5])$/);
      if (m) return Number(m[1]);
    }
    return 1;
  }

  function somaIvsPokemon(pk) {
    if (!pk || typeof pk !== 'object') return 0;
    if (Number.isFinite(pk.ivSum)) return Math.round(pk.ivSum);
    if (Number.isFinite(pk.ivsTotal)) return Math.round(pk.ivsTotal);
    const raw = pk.ivs;
    if (Array.isArray(raw)) {
      return raw.reduce((acc, v) => acc + (Number(v) || 0), 0);
    }
    if (raw && typeof raw === 'object') {
      return (
        (Number(raw.hp) || 0) +
        (Number(raw.atk) || 0) +
        (Number(raw.def) || 0) +
        (Number(raw.spAtk ?? raw.spa ?? raw.spatk) || 0) +
        (Number(raw.spDef ?? raw.spd_sp ?? raw.spdef) || 0) +
        (Number(raw.speed ?? raw.spd ?? raw.spe) || 0)
      );
    }
    return 0;
  }

  function resolverEspeciePokedex(speciesId, pokedexMap) {
    if (!pokedexMap || speciesId == null) return null;
    const keyNum = Number(speciesId);
    if (typeof pokedexMap.get === 'function') {
      return pokedexMap.get(keyNum) || pokedexMap.get(String(speciesId)) || null;
    }
    if (Array.isArray(pokedexMap)) {
      return pokedexMap.find((s) => Number(s?.id) === keyNum) || null;
    }
    if (Array.isArray(pokedexMap.species)) {
      return pokedexMap.species.find((s) => Number(s?.id) === keyNum) || null;
    }
    return pokedexMap[keyNum] || pokedexMap[String(speciesId)] || null;
  }

  function ehOutlandSpeciesId(sid) {
    const n = Number(sid);
    if (!Number.isFinite(n)) return false;
    return (n >= 2001 && n < 3000) || (n >= 10501 && n < 10548);
  }

  function ehOutlandPokemon(pk, pokedexMap) {
    if (!pk) return false;
    if (pk.outland === true) return true;
    const sid = Number(pk.speciesId);
    const sp = resolverEspeciePokedex(sid, pokedexMap);
    if (sp && typeof sp.outland === 'boolean') return sp.outland;
    return ehOutlandSpeciesId(sid);
  }

  function ehLendarioOuMitico(pk, pokedexMap) {
    if (!pk) return false;
    if (pk.legendary === true || pk.mythical === true || pk.lendario === true) return true;
    const sp = resolverEspeciePokedex(pk.speciesId, pokedexMap);
    return !!(sp && (sp.lendario || sp.legendary || sp.mythical));
  }

  function resolverNomePokemon(pk, pokedexMap) {
    if (!pk) return 'Pokémon';
    if (pk.nickname) return String(pk.nickname);
    if (pk.nome || pk.name) return String(pk.nome || pk.name);
    const sp = resolverEspeciePokedex(pk.speciesId, pokedexMap);
    if (sp && (sp.name || sp.nome)) return String(sp.name || sp.nome);
    return `#${pk.speciesId || '?'}`;
  }

  function assinaturaPokemon(pk) {
    if (!pk || typeof pk !== 'object') return '';
    const sid = Number(pk.speciesId) || 0;
    const lvl = Number(pk.level) || 0;
    const q = Number(pk.quality ?? pk.qualidade ?? 0).toFixed(3);
    const pot = resolverPotenciaNum(pk.potencia ?? pk.pot);
    const ivs = somaIvsPokemon(pk);
    const shiny = pk.shiny ? 1 : 0;
    return `${sid}|${lvl}|${q}|${pot}|${ivs}|${shiny}`;
  }

  function normalizarRegra(rawRule, mercadoMeta) {
    const r = Object.assign({}, DEFAULT_AUTOSELL_RULE, rawRule || {});
    const diasMin = clampInt(mercadoMeta?.diasMin, 1, 30, 1);
    const diasMax = clampInt(mercadoMeta?.diasMax, diasMin, 30, 30);

    r.ruleVersion = Math.max(CURRENT_RULE_VERSION, Math.floor(Number(r.ruleVersion) || CURRENT_RULE_VERSION));
    r.ruleUpdatedAt = Math.max(0, Math.floor(Number(r.ruleUpdatedAt) || 0));
    r.enabled = !!r.enabled;
    r.startPrice = Math.max(PRECO_MIN_GOLD, Math.floor(Number(r.startPrice) || DEFAULT_AUTOSELL_RULE.startPrice));
    r.dropStep = Math.max(0, Math.floor(Number(r.dropStep) ?? DEFAULT_AUTOSELL_RULE.dropStep));
    r.floorPrice = Math.max(PRECO_MIN_GOLD, Math.floor(Number(r.floorPrice) || DEFAULT_AUTOSELL_RULE.floorPrice));
    if (r.floorPrice > r.startPrice) r.floorPrice = r.startPrice;
    r.dropIntervalHours = Math.max(1, Number(r.dropIntervalHours) || DEFAULT_AUTOSELL_RULE.dropIntervalHours);
    r.listingDays = clampInt(r.listingDays, diasMin, diasMax, 10);
    r.maxSlots = clampInt(r.maxSlots, 0, 50, DEFAULT_AUTOSELL_RULE.maxSlots);
    // Trava estrita: somente Outland pode ser vendido pela automação
    r.onlyOutland = true;
    r.excludeP5 = r.excludeP5 !== false;
    r.excludeLegendary = r.excludeLegendary !== false;
    r.excludeEquipped = r.excludeEquipped !== false;
    r.excludeTeamSlots = r.excludeTeamSlots !== false;
    r.maxLevel = Math.max(0, Math.floor(Number(r.maxLevel) || 0));
    r.skipIds = Array.isArray(r.skipIds) ? r.skipIds.map(String) : [];
    return r;
  }

  /**
   * Migra regras v1 que vinham travadas no antigo padrão maxSlots=5 para maxSlots=0 ("todos do servidor").
   */
  function migrarRegraLegada(rawRule) {
    if (!rawRule || typeof rawRule !== 'object') {
      return normalizarRegra(DEFAULT_AUTOSELL_RULE);
    }
    const ver = Number(rawRule.ruleVersion) || 1;
    const copy = { ...rawRule };
    if (ver < CURRENT_RULE_VERSION && Number(copy.maxSlots) === 5) {
      copy.maxSlots = 0;
    }
    copy.ruleVersion = CURRENT_RULE_VERSION;
    return normalizarRegra(copy);
  }

  /**
   * Avalia se um Pokémon do depósito pode e deve ser anunciado para venda em Gold.
   * Espelha as travas reais do servidor (`pokemonForaDaFaixa` + `pokemonSoEmGemas` + guardas).
   */
  function avaliarElegibilidadeVenda(pk, invContext, rule, pokedexMap) {
    if (!pk || !pk.id) {
      return { eligible: false, reason: 'invalid', isOutland: false };
    }

    const r = normalizarRegra(rule, invContext?.mercado);
    const speciesInfo = resolverEspeciePokedex(pk.speciesId, pokedexMap);
    const isOutland = ehOutlandPokemon(pk, pokedexMap);
    const isLegendary = ehLendarioOuMitico(pk, pokedexMap);
    const pot = resolverPotenciaNum(pk.potencia ?? pk.pot);
    const pvpSet = new Set((invContext?.pvpIds || []).map(String));
    const postoSet = new Set((invContext?.postoIds || []).map(String));
    const skipSet = new Set(r.skipIds || []);
    const pkIdStr = String(pk.id);

    if (invContext?.activeId != null && String(invContext.activeId) === pkIdStr) {
      return { eligible: false, reason: 'active', isOutland, speciesInfo };
    }
    if (r.excludeTeamSlots && pk.slot != null) {
      return { eligible: false, reason: 'team_slot', isOutland, speciesInfo };
    }
    if (pk.starter === true) {
      return { eligible: false, reason: 'starter', isOutland, speciesInfo };
    }
    if (pvpSet.has(pkIdStr)) {
      return { eligible: false, reason: 'pvp', isOutland, speciesInfo };
    }
    if (postoSet.has(pkIdStr)) {
      return { eligible: false, reason: 'house', isOutland, speciesInfo };
    }
    if (pk.skinVestida) {
      return { eligible: false, reason: 'skin', isOutland, speciesInfo };
    }
    if (pk.tmElemental || pk.tmAoe) {
      return { eligible: false, reason: 'tm_protected', isOutland, speciesInfo };
    }
    if (pk.refino && typeof pk.refino === 'object' && Object.values(pk.refino).some((v) => Number(v) > 0)) {
      return { eligible: false, reason: 'refined_protected', isOutland, speciesInfo };
    }
    if (r.excludeEquipped && (Number(pk.heldItemId) > 0 || pk.xpShareHeld)) {
      return { eligible: false, reason: 'equipped', isOutland, speciesInfo };
    }
    if (pk.shiny) {
      return { eligible: false, reason: 'shiny_blocked', isOutland, speciesInfo };
    }
    if (!isOutland) {
      return { eligible: false, reason: 'not_outland', isOutland, speciesInfo };
    }

    const minCfg = invContext?.mercado?.pokemonMin || {};
    const minLevel = Number(minCfg.level ?? 50);
    const minNota = Number(minCfg.nota ?? 3.5);
    const lvl = Number(pk.level ?? 1);
    const notaCalc = calcularNotaMercado(pk, pokedexMap);
    const nota = notaCalc ?? (pk.nota != null ? Number(pk.nota) : NaN);

    if (pot < 5 && !isLegendary) {
      if (lvl < minLevel || (Number.isFinite(nota) && nota < minNota - 1e-9)) {
        return { eligible: false, reason: 'below_market_min', isOutland, speciesInfo, nota: notaCalc };
      }
    }

    if (skipSet.has(pkIdStr)) {
      return { eligible: false, reason: 'manual_skip', isOutland, speciesInfo, nota: notaCalc };
    }
    if (r.excludeP5 && pot >= 5) {
      return { eligible: false, reason: 'p5_protected', isOutland, speciesInfo, nota: notaCalc };
    }
    if (r.excludeLegendary && isLegendary) {
      return { eligible: false, reason: 'legendary_protected', isOutland, speciesInfo, nota: notaCalc };
    }
    if (r.maxLevel > 0 && lvl > r.maxLevel) {
      return { eligible: false, reason: 'above_max_level', isOutland, speciesInfo, nota: notaCalc };
    }

    return { eligible: true, reason: null, isOutland, speciesInfo, nota: notaCalc };
  }

  function filtrarElegiveisVenda(inventory, rule, pokedexMap) {
    const pokemons = Array.isArray(inventory?.pokemons) ? inventory.pokemons : [];
    const eligible = [];
    const excluded = [];
    const excludedCounts = {};

    for (const pk of pokemons) {
      const check = avaliarElegibilidadeVenda(pk, inventory, rule, pokedexMap);
      const enriched = {
        pk,
        nome: resolverNomePokemon(pk, pokedexMap),
        isOutland: check.isOutland,
        potencia: resolverPotenciaNum(pk.potencia ?? pk.pot),
        ivSum: somaIvsPokemon(pk),
        nota: check.nota,
        sig: assinaturaPokemon(pk),
        reason: check.reason,
      };
      if (check.eligible) {
        eligible.push(enriched);
      } else {
        excluded.push(enriched);
        if (check.reason) {
          excludedCounts[check.reason] = (excludedCounts[check.reason] || 0) + 1;
        }
      }
    }

    // Ordena menor nível e menor nota primeiro
    eligible.sort((a, b) => {
      if (a.isOutland !== b.isOutland) return a.isOutland ? -1 : 1;
      const lvlDiff = (Number(a.pk.level) || 0) - (Number(b.pk.level) || 0);
      if (lvlDiff !== 0) return lvlDiff;
      const notaDiff = (Number(a.nota ?? a.pk.nota) || 0) - (Number(b.nota ?? b.pk.nota) || 0);
      if (notaDiff !== 0) return notaDiff;
      return String(a.pk.id).localeCompare(String(b.pk.id));
    });

    return { eligible, excluded, excludedCounts };
  }

  function calcularPrecoAposPassos(precoAtual, steps, rule) {
    const r = normalizarRegra(rule);
    const current = Math.floor(Number(precoAtual) || r.startPrice);
    if (current <= r.floorPrice) return r.floorPrice;
    const count = Math.max(1, Math.floor(Number(steps) || 1));
    return Math.max(PRECO_MIN_GOLD, r.floorPrice, current - r.dropStep * count);
  }

  function calcularProximoPreco(precoAtual, rule) {
    return calcularPrecoAposPassos(precoAtual, 1, rule);
  }

  function formatarGoldCurto(val) {
    const n = Number(val) || 0;
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2).replace(/\.00$/, '')}B`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
    return String(Math.round(n));
  }

  function parsearValorGold(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) return Math.floor(raw);
    const s = String(raw || '').trim().toLowerCase().replace(/\s+/g, '').replace(/,/g, '.');
    if (!s) return NaN;
    const m = s.match(/^(\d+(?:\.\d+)?)([kmb])?$/);
    if (!m) {
      const digits = Number(String(raw).replace(/[^\d]/g, ''));
      return Number.isFinite(digits) && digits > 0 ? Math.floor(digits) : NaN;
    }
    const base = Number(m[1]);
    const mult = m[2] === 'b' ? 1e9 : m[2] === 'm' ? 1e6 : m[2] === 'k' ? 1e3 : 1;
    return Math.floor(base * mult);
  }

  /**
   * Correlaciona anúncios ativos de `market.meus` com o histórico persistido em `tracker`
   * (por `adId`, `pokemonId`, `pending` ou adoção automática de Outlands não-Shiny em Gold).
   */
  function reconciliarTrackerComAnuncios(myListings, tracker, nowMs, pokedexMap, opts = {}) {
    const autoAdopt = opts.autoAdopt !== false;
    const prevAds = tracker?.ads || {};
    const prevPks = tracker?.pks || {};
    const pending = Array.isArray(tracker?.pending) ? [...tracker.pending] : [];
    const nextAds = {};
    const nextPks = Object.assign({}, prevPks);
    const activeListings = (Array.isArray(myListings) ? myListings : []).filter(
      (a) => a && a.tipo === 'pokemon'
    );
    const activePkIds = new Set();

    for (const ad of activeListings) {
      const adId = String(ad.id);
      const ficha = ad.ficha || {};
      // Trava estrita: nunca rastreia nem mexe em anúncios Shiny ou não-Outland
      if (ficha.shiny || !ehOutlandPokemon(ficha, pokedexMap)) {
        continue;
      }
      const sig = assinaturaPokemon(ficha);
      const rawPkId = ad.pokemonId || ficha.id || prevAds[adId]?.pokemonId || null;
      let matched = prevAds[adId] ? Object.assign({}, prevAds[adId]) : null;

      if (!matched && rawPkId && prevPks[String(rawPkId)]) {
        matched = {
          adId,
          pokemonId: String(rawPkId),
          sig,
          nome: prevPks[String(rawPkId)].nome || resolverNomePokemon(ficha, pokedexMap),
          createdAt: prevPks[String(rawPkId)].createdAt || prevPks[String(rawPkId)].lastActionAt || nowMs,
          lastAdjustedAt: prevPks[String(rawPkId)].lastAdjustedAt || prevPks[String(rawPkId)].lastActionAt || nowMs,
          price: Number(ad.preco) || prevPks[String(rawPkId)].lastPrice || 0,
        };
      }

      if (!matched && pending.length) {
        const pIdx = pending.findIndex(
          (p) => (rawPkId && String(p.pokemonId) === String(rawPkId)) || (sig && p.sig === sig)
        );
        if (pIdx >= 0) {
          const p = pending.splice(pIdx, 1)[0];
          matched = {
            adId,
            pokemonId: String(p.pokemonId),
            sig: sig || p.sig,
            nome: p.nome || resolverNomePokemon(ficha, pokedexMap),
            createdAt: p.createdAt || nowMs,
            lastAdjustedAt: p.lastAdjustedAt || p.createdAt || nowMs,
            price: Number(ad.preco) || p.price || 0,
          };
        }
      }

      // Adota automaticamente anúncios Outland não-Shiny em Gold criados manualmente ou em outro PC
      if (!matched && autoAdopt && (!ad.moeda || ad.moeda === 'gold')) {
        const srvCreated = Number(ad.criadoEm);
        const startTs = Number.isFinite(srvCreated) && srvCreated > 1e12 ? srvCreated : nowMs;
        matched = {
          adId,
          pokemonId: rawPkId ? String(rawPkId) : null,
          sig,
          nome: resolverNomePokemon(ficha, pokedexMap),
          createdAt: startTs,
          lastAdjustedAt: startTs,
          price: Number(ad.preco) || 0,
          adopted: true,
        };
      }

      if (matched) {
        matched.adId = adId;
        matched.price = Number(ad.preco) || matched.price;
        matched.sig = matched.sig || sig;
        if (!matched.nome) matched.nome = resolverNomePokemon(ficha, pokedexMap);
        if (rawPkId && !matched.pokemonId) matched.pokemonId = String(rawPkId);
        nextAds[adId] = matched;

        if (matched.pokemonId) {
          const pkKey = String(matched.pokemonId);
          activePkIds.add(pkKey);
          nextPks[pkKey] = Object.assign({}, nextPks[pkKey], {
            pokemonId: pkKey,
            sig: matched.sig,
            nome: matched.nome,
            createdAt: nextPks[pkKey]?.createdAt || matched.createdAt || nowMs,
            lastPrice: matched.price,
            lastAdjustedAt: matched.lastAdjustedAt,
            lastActionAt: nowMs,
          });
        }
      }
    }

    // Expira pendências antigas (> 45 segundos sem confirmação em market.meus)
    const remainingPending = pending.filter((p) => nowMs - (p.createdAt || 0) < PENDING_TTL_MS);

    return {
      ads: nextAds,
      pks: nextPks,
      pending: remainingPending,
      activePkIds,
      allPokemonListings: activeListings,
    };
  }

  /**
   * Planeja as próximas ações da automação (`edit` para queda diária, `create` para novas listagens).
   */
  function planejarAcoesAutoVenda({
    accountId,
    inventory,
    myListings,
    tracker,
    rule,
    nowMs = Date.now(),
    serverNowMs,
    pokedexMap,
    myListingsSynced = true,
  }) {
    const r = normalizarRegra(rule, inventory?.mercado);
    if (!ehContaPermitidaAutoVenda(accountId)) {
      r.enabled = false;
      const safeTracker = {
        ads: Object.assign({}, tracker?.ads),
        pks: Object.assign({}, tracker?.pks),
        pending: Array.isArray(tracker?.pending) ? [...tracker.pending] : [],
      };
      return {
        rule: r,
        actions: [],
        eligible: [],
        excluded: [],
        trackedViews: [],
        reconciledTracker: safeTracker,
        summary: {
          usedSlots: 0,
          effectiveCap: r.maxSlots,
          freeSlots: 0,
          upfrontFee: 0,
          taxaDiaria: TAXA_DIARIA_PADRAO,
          eligibleCount: 0,
          trackedCount: 0,
          excludedCounts: {},
          blockedReason: 'account_blocked',
        },
      };
    }

    const srvNow = Number.isFinite(serverNowMs) ? serverNowMs : nowMs;
    const dropIntervalMs = r.dropIntervalHours * 3600 * 1000;
    const reconciled = reconciliarTrackerComAnuncios(myListings, tracker, nowMs, pokedexMap, {
      autoAdopt: r.enabled,
    });
    const { eligible, excluded, excludedCounts } = filtrarElegiveisVenda(inventory, r, pokedexMap);
    const actions = [];
    const trackedViews = [];

    for (const ad of reconciled.allPokemonListings) {
      if (ad.moeda !== 'gold') continue;
      const adId = String(ad.id);
      const tracked = reconciled.ads[adId];
      if (!tracked) continue;

      const currentPrice = Math.floor(Number(ad.preco) || 0);
      const baseRef = tracked.lastAdjustedAt || tracked.createdAt || nowMs;
      const elapsedMs = Math.max(0, nowMs - baseRef);
      const stepsDue = dropIntervalMs > 0 ? Math.floor(elapsedMs / dropIntervalMs) : 0;
      const editCooldownOk = !ad.editavelEm || srvNow >= Number(ad.editavelEm);
      const nextStepPrice = calcularProximoPreco(currentPrice, r);
      const multiStepPrice = stepsDue >= 1
        ? calcularPrecoAposPassos(currentPrice, stepsDue, r)
        : nextStepPrice;
      const canDrop = multiStepPrice < currentPrice && stepsDue >= 1 && editCooldownOk;

      trackedViews.push({
        adId,
        pokemonId: tracked.pokemonId || null,
        nome: tracked.nome || ad.ficha?.nome || 'Pokémon',
        price: currentPrice,
        nextPrice: canDrop ? multiStepPrice : nextStepPrice,
        stepsDue,
        atFloor: currentPrice <= r.floorPrice,
        nextDropInMs: nextStepPrice < currentPrice ? Math.max(0, dropIntervalMs - elapsedMs) : null,
        editCooldownMs: ad.editavelEm ? Math.max(0, Number(ad.editavelEm) - srvNow) : 0,
        expiraEm: ad.expiraEm || null,
      });

      if (canDrop) {
        actions.push({
          kind: 'edit',
          adId,
          pokemonId: tracked.pokemonId || null,
          nome: tracked.nome || ad.ficha?.nome || 'Pokémon',
          oldPrice: currentPrice,
          newPrice: multiStepPrice,
          steps: stepsDue,
          nextAdjustedAt: baseRef + stepsDue * dropIntervalMs,
        });
      }
    }

    const taxaDiaria = Number(inventory?.mercado?.taxaDiaria ?? TAXA_DIARIA_PADRAO);
    const upfrontFee = taxaDiaria * r.listingDays;
    const maxServerSlots = Number(inventory?.mercado?.maxAnunciosPokemon);
    const localCap = r.maxSlots > 0 ? r.maxSlots : Infinity;
    const fallbackCap = r.maxSlots > 0 ? r.maxSlots : 20;
    const effectiveCap =
      Number.isFinite(maxServerSlots) && maxServerSlots > 0
        ? Math.min(localCap, maxServerSlots)
        : fallbackCap;
    const usedSlots = reconciled.allPokemonListings.length;
    let freeSlots = Math.max(0, effectiveCap - usedSlots);
    let remainingGold = Number(inventory?.gold ?? 0);
    let blockedReason = !myListingsSynced ? 'listings_pending' : null;

    if (r.enabled && myListingsSynced && freeSlots > 0) {
      const pendingPkIds = new Set(reconciled.pending.map((p) => String(p.pokemonId)));
      for (const item of eligible) {
        if (freeSlots <= 0) break;
        const pkId = String(item.pk.id);
        if (reconciled.activePkIds.has(pkId) || pendingPkIds.has(pkId)) continue;

        if (remainingGold < upfrontFee) {
          blockedReason = 'insufficient_gold';
          break;
        }

        const prevPk = reconciled.pks[pkId];
        let listPrice = r.startPrice;
        let anchorAdjustedAt = nowMs;
        if (prevPk && Number.isFinite(prevPk.lastPrice) && prevPk.lastPrice > 0) {
          const prevRef = prevPk.lastAdjustedAt || prevPk.lastActionAt || 0;
          const prevElapsed = prevRef > 0 ? Math.max(0, nowMs - prevRef) : 0;
          const prevSteps = prevRef > 0 && dropIntervalMs > 0 ? Math.floor(prevElapsed / dropIntervalMs) : 0;
          if (prevSteps >= 1) {
            listPrice = calcularPrecoAposPassos(prevPk.lastPrice, prevSteps, r);
            anchorAdjustedAt = prevRef + prevSteps * dropIntervalMs;
          } else {
            listPrice = Math.max(r.floorPrice, Math.floor(prevPk.lastPrice));
            if (prevRef > 0) anchorAdjustedAt = prevRef;
          }
        }

        actions.push({
          kind: 'create',
          pokemonId: pkId,
          nome: item.nome,
          sig: item.sig,
          price: listPrice,
          anchorAdjustedAt,
          dias: r.listingDays,
          upfrontFee,
        });
        freeSlots -= 1;
        remainingGold -= upfrontFee;
      }
    }

    return {
      rule: r,
      actions,
      eligible,
      excluded,
      trackedViews,
      reconciledTracker: {
        ads: reconciled.ads,
        pks: reconciled.pks,
        pending: reconciled.pending,
      },
      summary: {
        usedSlots,
        maxServerSlots: Number.isFinite(maxServerSlots) && maxServerSlots > 0 ? maxServerSlots : null,
        effectiveCap,
        freeSlots: Math.max(0, effectiveCap - usedSlots),
        upfrontFee,
        taxaDiaria,
        eligibleCount: eligible.length,
        trackedCount: trackedViews.length,
        excludedCounts,
        myListingsSynced: !!myListingsSynced,
        blockedReason,
      },
    };
  }

  /**
   * Mescla estado persistido entre PC Principal e Mini-PC mantendo o mais recente sem jamais liberar C1/C4.
   */
  function mesclarContaAutoVenda(accId, localEntry, remoteEntry, nowMs = Date.now()) {
    if (!ehContaPermitidaAutoVenda(accId)) {
      return {
        rule: normalizarRegra({ enabled: false }),
        tracker: { ads: {}, pks: {}, pending: [] },
        log: [],
      };
    }

    const loc = localEntry && typeof localEntry === 'object' ? localEntry : {};
    const rem = remoteEntry && typeof remoteEntry === 'object' ? remoteEntry : {};

    const locRule = migrarRegraLegada(loc.rule);
    const remRule = migrarRegraLegada(rem.rule);
    let chosenRule = locRule;
    if (remRule.ruleUpdatedAt > locRule.ruleUpdatedAt) {
      chosenRule = remRule;
    } else if (remRule.ruleUpdatedAt === locRule.ruleUpdatedAt && !locRule.enabled && remRule.enabled) {
      chosenRule = remRule;
    }

    const mergedAds = {};
    const allAdKeys = new Set([
      ...Object.keys(loc.tracker?.ads || {}),
      ...Object.keys(rem.tracker?.ads || {}),
    ]);
    for (const k of allAdKeys) {
      const a = loc.tracker?.ads?.[k];
      const b = rem.tracker?.ads?.[k];
      if (!a && !b) continue;
      if (a && !b) { mergedAds[k] = { ...a }; continue; }
      if (!a && b) { mergedAds[k] = { ...b }; continue; }
      const aAdj = Number(a.lastAdjustedAt || a.createdAt || 0);
      const bAdj = Number(b.lastAdjustedAt || b.createdAt || 0);
      const base = bAdj > aAdj ? { ...b } : { ...a };
      const cA = Number(a.createdAt) || Infinity;
      const cB = Number(b.createdAt) || Infinity;
      const minCreated = Math.min(cA, cB);
      if (Number.isFinite(minCreated)) base.createdAt = minCreated;
      mergedAds[k] = base;
    }

    const mergedPks = {};
    const allPkKeys = new Set([
      ...Object.keys(loc.tracker?.pks || {}),
      ...Object.keys(rem.tracker?.pks || {}),
    ]);
    for (const k of allPkKeys) {
      const a = loc.tracker?.pks?.[k];
      const b = rem.tracker?.pks?.[k];
      if (!a && !b) continue;
      if (a && !b) { mergedPks[k] = { ...a }; continue; }
      if (!a && b) { mergedPks[k] = { ...b }; continue; }
      const aTs = Math.max(Number(a.lastAdjustedAt || 0), Number(a.lastActionAt || 0));
      const bTs = Math.max(Number(b.lastAdjustedAt || 0), Number(b.lastActionAt || 0));
      const base = bTs > aTs ? { ...b } : { ...a };
      const cA = Number(a.createdAt) || Infinity;
      const cB = Number(b.createdAt) || Infinity;
      const minCreated = Math.min(cA, cB);
      if (Number.isFinite(minCreated)) base.createdAt = minCreated;
      mergedPks[k] = base;
    }

    const pendingMap = new Map();
    for (const p of [...(loc.tracker?.pending || []), ...(rem.tracker?.pending || [])]) {
      if (!p || !p.pokemonId || nowMs - (p.createdAt || 0) >= PENDING_TTL_MS) continue;
      const key = String(p.pokemonId);
      const cur = pendingMap.get(key);
      if (!cur || (p.createdAt || 0) > (cur.createdAt || 0)) {
        pendingMap.set(key, { ...p });
      }
    }

    const locLog = Array.isArray(loc.log) ? loc.log : [];
    const remLog = Array.isArray(rem.log) ? rem.log : [];
    const log = (remRule.ruleUpdatedAt > locRule.ruleUpdatedAt && remLog.length ? remLog : (locLog.length ? locLog : remLog)).slice(0, 35);

    return {
      rule: chosenRule,
      tracker: {
        ads: mergedAds,
        pks: mergedPks,
        pending: [...pendingMap.values()],
      },
      log,
    };
  }

  return {
    ALLOWED_AUTOSELL_ACCOUNTS,
    CURRENT_RULE_VERSION,
    DEFAULT_AUTOSELL_RULE,
    PRECO_MIN_GOLD,
    TAXA_DIARIA_PADRAO,
    TAXA_VENDA_GOLD,
    ehContaPermitidaAutoVenda,
    ehOutlandSpeciesId,
    resolverPotenciaNum,
    somaIvsPokemon,
    resolverEspeciePokedex,
    ehOutlandPokemon,
    ehLendarioOuMitico,
    resolverNomePokemon,
    assinaturaPokemon,
    calcularNotaMercado,
    normalizarRegra,
    migrarRegraLegada,
    avaliarElegibilidadeVenda,
    filtrarElegiveisVenda,
    calcularPrecoAposPassos,
    calcularProximoPreco,
    formatarGoldCurto,
    parsearValorGold,
    reconciliarTrackerComAnuncios,
    planejarAcoesAutoVenda,
    mesclarContaAutoVenda,
  };
});
