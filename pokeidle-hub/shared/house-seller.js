/**
 * Casa XP → Auto-Venda Lv 1000 (Gold) — PokeIdle Hub.
 *
 * - Calcula tempo exato até o nível alvo (ex: Nv 1000) usando a curva real de XP do PokeIdle:
 *   xpTotal(L) = round((50 / 3) * (L^3 - 6*L^2 + 17*L - 12))
 * - Monitora uma Casa exclusiva (ex: #001703) e, ao atingir o nível alvo:
 *   1) Retira o Pokémon da Casa (xpshare.escolher -> pokemonId: null)
 *   2) Anuncia no Mercado por Gold (padrão 300M)
 *   3) Reduz o preço automaticamente a cada 12h até o piso configurado
 * - FILTRO DE PROTEÇÃO RÍGIDO (inviolável):
 *   NUNCA mexe em Shiny, Pokémon da Equipe (slot != null / activeId), Starter, PvP ou Equipados.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PokeIdleHouseSeller = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RARIDADES_CASA = Object.freeze({
    comum: { id: 'comum', rotulo: 'Comum', xpShare: 0.25, bonecos: 1 },
    incomum: { id: 'incomum', rotulo: 'Incomum', xpShare: 0.40, bonecos: 1 },
    rara: { id: 'rara', rotulo: 'Rara', xpShare: 0.75, bonecos: 1 },
    mitica: { id: 'mitica', rotulo: 'Mítica', xpShare: 1.00, bonecos: 1 },
    lendaria: { id: 'lendaria', rotulo: 'Lendária', xpShare: 1.00, bonecos: 2 },
  });

  const TAXA_VENDA_GOLD = 0.15;
  const TAXA_DIARIA_PADRAO = 100_000;
  const PENDING_TTL_MS = 45_000;
  const ERROR_BACKOFF_STEPS_MS = [120_000, 300_000, 900_000];
  const MAX_CONSECUTIVE_ERRORS = 3;

  const DEFAULT_HOUSE_SELLER_CONFIG = Object.freeze({
    enabled: false,
    accountId: 'c1',
    houseId: 1703, // Casa Comum #001703 (editável na UI)
    targetLevel: 1000,
    startPrice: 300_000_000, // 300M Gold
    dropStep: 20_000_000, // -20M a cada ciclo (editável)
    floorPrice: 100_000_000, // piso 100M Gold (editável)
    dropIntervalHours: 12, // a cada 12h
    listingDays: 10, // dias do anúncio (1–30)
  });

  function clampInt(val, min, max, fallback) {
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function numeroDaCasa(id) {
    const n = Math.max(0, Math.floor(Number(id) || 0));
    return `#${String(n).padStart(6, '0')}`;
  }

  function parsearNumeroCasa(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
    const digits = String(raw ?? '').replace(/\D/g, '');
    return digits ? Math.max(0, Math.floor(Number(digits))) : 0;
  }

  function metaRaridadeCasa(rar) {
    const key = String(rar || 'comum').trim().toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return RARIDADES_CASA[key] || RARIDADES_CASA.comum;
  }

  function parsearValorGold(raw, fallback = 0) {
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

  function formatarGoldCurto(v) {
    const n = Math.max(0, Math.round(Number(v) || 0));
    if (n >= 1e9) return `${(n / 1e9).toFixed(n % 1e9 === 0 ? 0 : 2)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(n % 1e6 === 0 ? 0 : 1)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(n % 1e3 === 0 ? 0 : 1)}K`;
    return String(n);
  }

  function formatarDuracaoHoras(hours) {
    if (!Number.isFinite(hours) || hours < 0) return '--';
    if (hours === 0) return 'Pronto!';
    const totalMin = Math.ceil(hours * 60);
    const dias = Math.floor(totalMin / 1440);
    const restoMin = totalMin % 1440;
    const h = Math.floor(restoMin / 60);
    const m = restoMin % 60;
    if (dias > 0) return `${dias}d ${h}h ${String(m).padStart(2, '0')}m`;
    if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
    return `${m}m`;
  }

  /**
   * Fórmula exata do cliente do PokeIdle (`xpTotalParaNivelCliente` em app.js).
   */
  function xpTotalParaNivel(level) {
    const L = Math.max(1, Math.floor(Number(level) || 1));
    if (L <= 1) return 0;
    return Math.round((50 / 3) * (L ** 3 - 6 * L ** 2 + 17 * L - 12));
  }

  /**
   * Calcula tempo restante até o nível alvo (padrão Nv 1000) para um Pokémon na Casa.
   * Usa `directPokemonXpPerHour` (se medido ao vivo no Pokémon) OU `huntXpPerHour * houseMeta.xpShare`.
   */
  function calcularTempoParaNivel({
    currentLevel = 1,
    currentXp = null,
    targetLevel = 1000,
    huntXpPerHour = 0,
    houseRarity = 'comum',
    directPokemonXpPerHour = 0,
    startPrice = DEFAULT_HOUSE_SELLER_CONFIG.startPrice,
    nowMs = Date.now(),
  } = {}) {
    const lvAtual = Math.max(1, Math.floor(Number(currentLevel) || 1));
    const lvAlvo = Math.max(2, Math.floor(Number(targetLevel) || 1000));
    const houseMeta = metaRaridadeCasa(houseRarity);

    const xpAlvoTotal = xpTotalParaNivel(lvAlvo);
    const xpPisoAtual = xpTotalParaNivel(lvAtual);
    const xpAtualReal = (currentXp != null && Number.isFinite(Number(currentXp)) && Number(currentXp) > xpPisoAtual)
      ? Math.floor(Number(currentXp))
      : xpPisoAtual;

    const xpRestante = Math.max(0, xpAlvoTotal - xpAtualReal);
    const progressoPct = xpAlvoTotal > 0 ? Math.min(100, (xpAtualReal / xpAlvoTotal) * 100) : 100;

    const huntRate = Math.max(0, Number(huntXpPerHour) || 0);
    const directRate = Math.max(0, Number(directPokemonXpPerHour) || 0);
    const projectedFromHunt = huntRate * houseMeta.xpShare;
    const effectiveXpPerHour = directRate > 0 ? directRate : projectedFromHunt;
    const rateSource = directRate > 0 ? 'direct' : (projectedFromHunt > 0 ? 'hunt' : 'none');

    const hoursRemaining = lvAtual >= lvAlvo
      ? 0
      : (effectiveXpPerHour > 0 ? xpRestante / effectiveXpPerHour : null);
    const hoursFromLv1 = effectiveXpPerHour > 0 ? xpAlvoTotal / effectiveXpPerHour : null;
    const etaTimestamp = hoursRemaining != null ? Math.round(nowMs + hoursRemaining * 3_600_000) : null;

    const grossGold = Math.max(0, Math.floor(Number(startPrice) || 0));
    const netGold = Math.round(grossGold * (1 - TAXA_VENDA_GOLD));
    const goldPerHourEquivalent = (hoursFromLv1 && hoursFromLv1 > 0 && netGold > 0)
      ? Math.round(netGold / hoursFromLv1)
      : null;

    return {
      currentLevel: lvAtual,
      targetLevel: lvAlvo,
      ready: lvAtual >= lvAlvo,
      houseRarity: houseMeta.id,
      houseRarityLabel: houseMeta.rotulo,
      houseXpSharePct: Math.round(houseMeta.xpShare * 100),
      xpCurrent: xpAtualReal,
      xpTargetTotal: xpAlvoTotal,
      xpRemaining: xpRestante,
      progressPct: Math.round(progressoPct * 100) / 100,
      huntXpPerHour: Math.round(huntRate),
      houseXpPerHour: Math.round(effectiveXpPerHour),
      rateSource,
      hoursRemaining,
      hoursRemainingFormatted: hoursRemaining != null ? formatarDuracaoHoras(hoursRemaining) : '--',
      hoursFromLv1,
      hoursFromLv1Formatted: hoursFromLv1 != null ? formatarDuracaoHoras(hoursFromLv1) : '--',
      etaTimestamp,
      grossGold,
      netGold,
      goldPerHourEquivalent,
    };
  }

  function normalizarConfigCasaVenda(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const startPrice = clampInt(parsearValorGold(src.startPrice, DEFAULT_HOUSE_SELLER_CONFIG.startPrice), 2, 100_000_000_000, DEFAULT_HOUSE_SELLER_CONFIG.startPrice);
    const floorPrice = clampInt(parsearValorGold(src.floorPrice, DEFAULT_HOUSE_SELLER_CONFIG.floorPrice), 2, startPrice, Math.min(startPrice, DEFAULT_HOUSE_SELLER_CONFIG.floorPrice));
    const dropStep = clampInt(parsearValorGold(src.dropStep, DEFAULT_HOUSE_SELLER_CONFIG.dropStep), 0, startPrice, Math.min(startPrice, DEFAULT_HOUSE_SELLER_CONFIG.dropStep));
    const parsedHouse = parsearNumeroCasa(src.houseId != null ? src.houseId : DEFAULT_HOUSE_SELLER_CONFIG.houseId);
    return {
      enabled: !!src.enabled,
      accountId: String(src.accountId || DEFAULT_HOUSE_SELLER_CONFIG.accountId).trim().toLowerCase() || 'c1',
      houseId: parsedHouse || DEFAULT_HOUSE_SELLER_CONFIG.houseId,
      targetLevel: clampInt(src.targetLevel, 2, 99999, DEFAULT_HOUSE_SELLER_CONFIG.targetLevel),
      startPrice,
      dropStep,
      floorPrice,
      dropIntervalHours: clampInt(src.dropIntervalHours, 1, 168, DEFAULT_HOUSE_SELLER_CONFIG.dropIntervalHours),
      listingDays: clampInt(src.listingDays, 1, 30, DEFAULT_HOUSE_SELLER_CONFIG.listingDays),
      maxRelistCycles: clampInt(src.maxRelistCycles ?? 3, 0, 20, 3),
    };
  }

  /**
   * Filtro inviolável de proteção:
   * NUNCA mexe em Shiny, Pokémon da Equipe (slot != null / activeId), Starter, Time PvP ou Equipados.
   */
  function checarProtecaoPokemonCasa(pk, { activeId = null, pvpIds = [], pokedexMap = null } = {}) {
    if (!pk || pk.id == null) return { ok: false, reason: 'invalido', label: 'Pokémon inválido' };
    if (pk.shiny === true) return { ok: false, reason: 'shiny_protegido', label: 'Shiny protegido' };
    if (pk.legendary === true || pk.mythical === true || pk.lendario === true) {
      return { ok: false, reason: 'lendario_protegido', label: 'Lendário protegido' };
    }
    if (pokedexMap) {
      const sid = Number(pk.speciesId) || 0;
      const sp = (pokedexMap instanceof Map ? pokedexMap.get(sid) : (pokedexMap[sid] || pokedexMap[String(sid)])) || null;
      if (sp && (sp.lendario || sp.legendary || sp.mythical)) {
        return { ok: false, reason: 'lendario_protegido', label: 'Lendário protegido' };
      }
    }
    const pot = Number(String(pk.potencia ?? pk.pot ?? 1).replace(/^P/i, '')) || 1;
    if (pot >= 5) return { ok: false, reason: 'p5_protegido', label: 'P5 protegido' };
    if (pk.tmElemental || pk.tmAoe) return { ok: false, reason: 'tm_protegido', label: 'Com TM/Z-Move (protegido)' };
    if (pk.refino && typeof pk.refino === 'object' && Object.values(pk.refino).some((v) => Number(v) > 0)) {
      return { ok: false, reason: 'refino_protegido', label: 'Com Refino (protegido)' };
    }
    if (pk.slot != null) return { ok: false, reason: 'na_equipe', label: 'Na Equipe (protegido)' };
    if (activeId != null && String(pk.id) === String(activeId)) {
      return { ok: false, reason: 'pokemon_ativo', label: 'Pokémon Ativo (protegido)' };
    }
    if (pk.starter === true) return { ok: false, reason: 'starter_protegido', label: 'Inicial (protegido)' };
    const pvpSet = pvpIds instanceof Set ? pvpIds : new Set((Array.isArray(pvpIds) ? pvpIds : []).map(String));
    if (pvpSet.has(String(pk.id))) return { ok: false, reason: 'time_pvp', label: 'Time PvP (protegido)' };
    if (pk.skinVestida) return { ok: false, reason: 'skin_vestida', label: 'Com Skin (protegido)' };
    if (pk.xpShareHeld) return { ok: false, reason: 'xpshare_equipado', label: 'Com XP Share (protegido)' };
    if (Number(pk.heldItemId) > 0) return { ok: false, reason: 'item_equipado', label: 'Com item equipado (protegido)' };
    return { ok: true, reason: null, label: 'Liberado p/ venda' };
  }

  function resolverNomePokemon(pk, pokedexMap) {
    if (!pk) return 'Pokémon';
    if (pk.nickname) return String(pk.nickname);
    if (pk.nome || pk.name) return String(pk.nome || pk.name);
    const sid = Number(pk.speciesId) || 0;
    const sp = pokedexMap?.[sid] || pokedexMap?.[String(sid)] || null;
    if (sp && (sp.name || sp.nome)) return String(sp.name || sp.nome);
    return `#${sid || '?'}`;
  }

  function assinaturaPokemonCasa(pk) {
    if (!pk || typeof pk !== 'object') return '';
    return `${Number(pk.speciesId) || 0}|${Number(pk.level) || 0}|${Number(pk.quality ?? pk.qualidade ?? 0).toFixed(3)}|${Number(pk.potencia ?? pk.pot ?? 1)}|${pk.shiny ? 1 : 0}`;
  }

  function createEmptyHouseSellerState() {
    return {
      readyQueue: {}, // pokemonId -> { pokemonId, nome, speciesId, level, houseId, signature, queuedAt, nextPrice, cyclesDone, failCount, backoffUntil, lastFailMsg, pausedAfterErrors }
      trackedListings: {}, // adId -> { adId, pokemonId, nome, speciesId, level, signature, price, lastDropAt, nextDropAt, cyclesDone, houseId }
      pending: {}, // key -> { kind, at }
      log: [],
    };
  }

  /**
   * Registra erro do servidor ao tentar anunciar/editar/retirar da Casa e aplica backoff exponencial
   * (2m -> 5m -> 15m -> pausa item após 3 falhas seguidas) para evitar loop infinito a cada 45s.
   */
  function registrarErroAcaoCasa(state, { kind = 'create', pokemonId = null, adId = null, error = '', serverNow = Date.now() } = {}) {
    if (!state || typeof state !== 'object') return state;
    const msg = String(error || 'Erro ao executar ação da Casa').slice(0, 180);
    if (state.pending && typeof state.pending === 'object') {
      if (pokemonId != null) delete state.pending[`${kind}:${pokemonId}`];
      if (adId != null) delete state.pending[`${kind}:${adId}`];
    }
    if (kind === 'create' && pokemonId != null && state.readyQueue?.[String(pokemonId)]) {
      const q = state.readyQueue[String(pokemonId)];
      const fails = Math.max(0, Number(q.failCount) || 0) + 1;
      const stepIdx = Math.min(ERROR_BACKOFF_STEPS_MS.length - 1, fails - 1);
      q.failCount = fails;
      q.lastFailMsg = msg;
      q.lastFailAt = serverNow;
      if (fails >= MAX_CONSECUTIVE_ERRORS) {
        q.pausedAfterErrors = true;
        q.backoffUntil = serverNow + 24 * 3_600_000;
      } else {
        q.backoffUntil = serverNow + ERROR_BACKOFF_STEPS_MS[stepIdx];
      }
    } else if (kind === 'edit' && adId != null && state.trackedListings?.[String(adId)]) {
      const tr = state.trackedListings[String(adId)];
      const fails = Math.max(0, Number(tr.failCount) || 0) + 1;
      const stepIdx = Math.min(ERROR_BACKOFF_STEPS_MS.length - 1, fails - 1);
      tr.failCount = fails;
      tr.lastFailMsg = msg;
      tr.backoffUntil = serverNow + ERROR_BACKOFF_STEPS_MS[stepIdx];
    }
    return state;
  }

  function limparBackoffCasa(state) {
    if (!state || typeof state !== 'object') return state;
    for (const q of Object.values(state.readyQueue || {})) {
      if (q && typeof q === 'object') {
        q.failCount = 0;
        q.backoffUntil = 0;
        q.pausedAfterErrors = false;
        q.lastFailMsg = null;
      }
    }
    for (const tr of Object.values(state.trackedListings || {})) {
      if (tr && typeof tr === 'object') {
        tr.failCount = 0;
        tr.backoffUntil = 0;
        tr.lastFailMsg = null;
      }
    }
    return state;
  }

  /**
   * Planejador puro da Casa XP → Auto-Venda Lv 1000:
   * - Retorna status da Casa escolhida, proteção dos ocupantes, fila pronta, anúncios rastreados e próxima ação segura.
   */
  function planejarCasaAutoVenda({
    config = DEFAULT_HOUSE_SELLER_CONFIG,
    state = createEmptyHouseSellerState(),
    houses = [],
    pokemons = [],
    myListings = [],
    myListingsSynced = false,
    mercadoMeta = {},
    gold = 0,
    activeId = null,
    pvpIds = [],
    postoIds = [],
    serverNow = Date.now(),
    pokedexMap = {},
  } = {}) {
    const cfg = normalizarConfigCasaVenda(config);
    const intervalMs = cfg.dropIntervalHours * 3_600_000;
    const taxaDiaria = Math.max(0, Number(mercadoMeta?.taxaDiaria) || TAXA_DIARIA_PADRAO);
    const maxSlotsServer = Math.max(0, Number(mercadoMeta?.maxAnunciosPokemon ?? mercadoMeta?.maxAnuncios) || 20);
    const pkMap = new Map((Array.isArray(pokemons) ? pokemons : []).filter((p) => p && p.id != null).map((p) => [String(p.id), p]));
    const pvpSet = new Set((Array.isArray(pvpIds) ? pvpIds : [...(pvpIds || [])]).map(String));
    const postoSet = new Set((Array.isArray(postoIds) ? postoIds : [...(postoIds || [])]).map(String));
    const houseList = Array.isArray(houses) ? houses : [];

    // Limpa pendências expiradas
    const pending = {};
    for (const [k, v] of Object.entries(state?.pending || {})) {
      if (v && serverNow - Number(v.at || 0) < PENDING_TTL_MS) pending[k] = v;
    }

    const readyQueue = {};
    for (const [k, v] of Object.entries(state?.readyQueue || {})) {
      if (v && typeof v === 'object') readyQueue[String(k)] = { ...v };
    }
    const trackedListings = {};
    for (const [k, v] of Object.entries(state?.trackedListings || {})) {
      if (v && typeof v === 'object') trackedListings[String(k)] = { ...v };
    }

    // Reconcilia anúncios ativos no mercado (myListings) com trackedListings & readyQueue
    const activeAds = Array.isArray(myListings) ? myListings : [];
    const activeAdMap = new Map(activeAds.filter((a) => a && a.id != null).map((a) => [String(a.id), a]));

    if (myListingsSynced) {
      // 1) Adota anúncios recém-criados para Pokémon que estavam na readyQueue
      for (const ad of activeAds) {
        if (!ad || ad.id == null || ad.tipo !== 'pokemon' || ad.moeda !== 'gold') continue;
        if (ad.ficha?.shiny) continue; // NUNCA toca em Shiny
        const adIdStr = String(ad.id);
        if (trackedListings[adIdStr]) {
          trackedListings[adIdStr].price = Number(ad.preco) || trackedListings[adIdStr].price;
          continue;
        }
        const adPkId = ad.pokemonId != null ? String(ad.pokemonId) : (ad.ficha?.id != null ? String(ad.ficha.id) : null);
        const adSig = ad.ficha ? assinaturaPokemonCasa(ad.ficha) : '';
        let matchedKey = null;
        if (adPkId && readyQueue[adPkId]) {
          matchedKey = adPkId;
        } else if (adSig) {
          for (const [qId, qItem] of Object.entries(readyQueue)) {
            if (qItem.signature && qItem.signature === adSig && !pkMap.has(qId)) {
              matchedKey = qId;
              break;
            }
          }
        }
        if (matchedKey) {
          const qItem = readyQueue[matchedKey];
          delete readyQueue[matchedKey];
          const criadoEm = Number(ad.criadoEm) || serverNow;
          const prevDropAt = Number(qItem.lastDropAt) || criadoEm;
          trackedListings[adIdStr] = {
            adId: ad.id,
            pokemonId: qItem.pokemonId,
            nome: qItem.nome || resolverNomePokemon(ad.ficha, pokedexMap),
            speciesId: Number(ad.ficha?.speciesId ?? qItem.speciesId) || 0,
            level: Number(ad.ficha?.level ?? qItem.level) || cfg.targetLevel,
            signature: qItem.signature || adSig,
            price: Number(ad.preco) || cfg.startPrice,
            lastDropAt: prevDropAt,
            nextDropAt: prevDropAt + intervalMs,
            cyclesDone: Number(qItem.cyclesDone) || 0,
            houseId: qItem.houseId || cfg.houseId,
          };
        }
      }

      // 2) Anúncios rastreados que sumiram de myListings: ou venderam OU expiraram e voltaram pro depósito
      for (const [adIdStr, tr] of Object.entries(trackedListings)) {
        if (activeAdMap.has(adIdStr)) continue;
        const pkBack = tr.pokemonId != null ? pkMap.get(String(tr.pokemonId)) : null;
        if (pkBack) {
          const guard = checarProtecaoPokemonCasa(pkBack, { activeId, pvpIds: pvpSet, pokedexMap });
          const nextCycles = (Number(tr.cyclesDone) || 0) + 1;
          if (guard.ok && !postoSet.has(String(pkBack.id)) && nextCycles <= cfg.maxRelistCycles) {
            const nextPrice = Math.max(cfg.floorPrice, (Number(tr.price) || cfg.startPrice) - cfg.dropStep);
            readyQueue[String(pkBack.id)] = {
              pokemonId: pkBack.id,
              nome: resolverNomePokemon(pkBack, pokedexMap),
              speciesId: Number(pkBack.speciesId) || 0,
              level: Number(pkBack.level) || cfg.targetLevel,
              houseId: tr.houseId || cfg.houseId,
              signature: assinaturaPokemonCasa(pkBack),
              queuedAt: serverNow,
              nextPrice,
              lastDropAt: serverNow,
              cyclesDone: nextCycles,
              relistAfterExpire: true,
            };
          }
        }
        delete trackedListings[adIdStr];
      }
    }

    // Limpa da readyQueue itens que não existem mais no inventário (já foram vendidos/listados ou removidos) ou que viraram protegidos
    for (const [qId, qItem] of Object.entries(readyQueue)) {
      const pk = pkMap.get(qId);
      if (!pk) {
        // Mantém por 2 min para aguardar market.meus adotar após criar
        if (serverNow - Number(qItem.queuedAt || 0) > 120_000) delete readyQueue[qId];
        continue;
      }
      const guard = checarProtecaoPokemonCasa(pk, { activeId, pvpIds: pvpSet });
      if (!guard.ok) {
        delete readyQueue[qId];
      }
    }

    // Inspeciona a casa exclusiva selecionada
    const selectedHouse = houseList.find((c) => Number(c.id) === Number(cfg.houseId)) || null;
    const occupants = [];
    if (selectedHouse && Array.isArray(selectedHouse.postos)) {
      for (let slotIdx = 0; slotIdx < selectedHouse.postos.length; slotIdx++) {
        const rawPkId = selectedHouse.postos[slotIdx];
        if (rawPkId == null) continue;
        const pk = pkMap.get(String(rawPkId));
        if (!pk) continue;
        const guard = checarProtecaoPokemonCasa(pk, { activeId, pvpIds: pvpSet });
        const level = Number(pk.level) || 1;
        const reached = level >= cfg.targetLevel;
        occupants.push({
          slot: slotIdx,
          pokemonId: pk.id,
          speciesId: Number(pk.speciesId) || 0,
          nome: resolverNomePokemon(pk, pokedexMap),
          level,
          xp: pk.xp != null ? Number(pk.xp) : null,
          shiny: !!pk.shiny,
          reachedTarget: reached,
          protection: guard,
        });
      }
    }

    // Escolhe a próxima ação segura (no máximo 1 por tick)
    let action = null;
    let actionBlockedReason = null;

    // Prioridade 1: Reduzir preço a cada 12h nos anúncios rastreados da Casa
    if (myListingsSynced) {
      const dueEdits = [];
      for (const [adIdStr, tr] of Object.entries(trackedListings)) {
        const ad = activeAdMap.get(adIdStr);
        if (!ad || ad.tipo !== 'pokemon' || ad.moeda !== 'gold') continue;
        if (ad.ficha?.shiny) continue; // Trava absoluta contra Shiny
        const curPrice = Number(ad.preco) || Number(tr.price) || cfg.startPrice;
        if (curPrice <= cfg.floorPrice) continue;
        if (pending[`edit:${adIdStr}`]) continue;
        if (Number(tr.backoffUntil) > serverNow) continue;

        const editavelEm = Number(ad.editavelEm) || 0;
        if (editavelEm > serverNow) continue;

        const anchor = Number(tr.lastDropAt) || Number(ad.criadoEm) || serverNow;
        const elapsed = serverNow - anchor;
        if (elapsed < intervalMs) continue;

        const cyclesDue = Math.max(1, Math.floor(elapsed / intervalMs));
        const nextPrice = Math.max(cfg.floorPrice, curPrice - cyclesDue * cfg.dropStep);
        if (nextPrice >= curPrice) continue;

        dueEdits.push({
          kind: 'edit',
          adId: ad.id,
          pokemonId: tr.pokemonId,
          nome: tr.nome || resolverNomePokemon(ad.ficha, pokedexMap),
          level: tr.level || Number(ad.ficha?.level) || cfg.targetLevel,
          oldPrice: curPrice,
          preco: nextPrice,
          moeda: 'gold',
          cyclesDue,
          newAnchorAt: anchor + cyclesDue * intervalMs,
        });
      }
      if (dueEdits.length) {
        dueEdits.sort((a, b) => a.newAnchorAt - b.newAnchorAt);
        action = dueEdits[0];
      }
    }

    // Prioridade 2: Anunciar Pokémon da fila pronta que já saiu da Casa e está no Depósito
    if (!action && myListingsSynced) {
      const freeSlots = Math.max(0, maxSlotsServer - activeAds.length);
      const listingFee = taxaDiaria * cfg.listingDays;
      for (const [qId, qItem] of Object.entries(readyQueue)) {
        if (pending[`create:${qId}`]) continue;
        if (qItem.pausedAfterErrors) {
          actionBlockedReason = `${qItem.nome || '#' + qId} pausado após ${qItem.failCount || MAX_CONSECUTIVE_ERRORS} erros (${qItem.lastFailMsg || 'recusado pelo servidor'}). Clique "Sincronizar" ou "1x Agora" para tentar novamente.`;
          continue;
        }
        if (Number(qItem.backoffUntil) > serverNow) {
          const waitMin = Math.max(1, Math.ceil((Number(qItem.backoffUntil) - serverNow) / 60_000));
          actionBlockedReason = `${qItem.nome || '#' + qId} em pausa (${waitMin}m) após erro: ${qItem.lastFailMsg || 'aguardando servidor'}.`;
          continue;
        }
        const pk = pkMap.get(qId);
        if (!pk) continue;
        if (postoSet.has(qId)) continue; // ainda dentro da casa
        const guard = checarProtecaoPokemonCasa(pk, { activeId, pvpIds: pvpSet });
        if (!guard.ok) continue;
        if ((Number(pk.level) || 1) < cfg.targetLevel) continue;
        if (freeSlots <= 0) {
          actionBlockedReason = `Sem slots livres no mercado (${activeAds.length}/${maxSlotsServer}).`;
          break;
        }
        if (Number(gold) < listingFee) {
          actionBlockedReason = `Ouro insuficiente para taxa de anúncio (${formatarGoldCurto(listingFee)}).`;
          break;
        }
        const preco = Math.max(cfg.floorPrice, Math.min(cfg.startPrice, Number(qItem.nextPrice) || cfg.startPrice));
        action = {
          kind: 'create',
          pokemonId: pk.id,
          nome: resolverNomePokemon(pk, pokedexMap),
          speciesId: Number(pk.speciesId) || 0,
          level: Number(pk.level) || cfg.targetLevel,
          preco,
          moeda: 'gold',
          dias: cfg.listingDays,
          houseId: qItem.houseId || cfg.houseId,
        };
        break;
      }
    }

    // Prioridade 3: Retirar da Casa exclusiva o Pokémon que atingiu Lv >= targetLevel (e NÃO é Shiny/Equipe/PvP/Equipado)
    if (!action && selectedHouse) {
      for (const occ of occupants) {
        if (!occ.reachedTarget) continue;
        if (!occ.protection.ok) {
          actionBlockedReason = `${occ.nome} Nv${occ.level} bloqueado pelo filtro (${occ.protection.label}).`;
          continue;
        }
        if (pending[`unassign:${occ.pokemonId}`]) continue;
        action = {
          kind: 'unassign',
          casaId: Number(selectedHouse.id),
          slot: Number(occ.slot),
          pokemonId: occ.pokemonId,
          nome: occ.nome,
          speciesId: occ.speciesId,
          level: occ.level,
          signature: assinaturaPokemonCasa(pkMap.get(String(occ.pokemonId))),
        };
        break;
      }
    }

    const trackedList = Object.values(trackedListings).map((tr) => {
      const ad = activeAdMap.get(String(tr.adId));
      const curPrice = Number(ad?.preco ?? tr.price) || cfg.startPrice;
      const anchor = Number(tr.lastDropAt) || Number(ad?.criadoEm) || serverNow;
      const nextDropAt = curPrice > cfg.floorPrice ? anchor + intervalMs : null;
      return {
        ...tr,
        price: curPrice,
        atFloor: curPrice <= cfg.floorPrice,
        nextDropAt,
        msToNextDrop: nextDropAt != null ? Math.max(0, nextDropAt - serverNow) : null,
      };
    }).sort((a, b) => (a.nextDropAt || Infinity) - (b.nextDropAt || Infinity));

    return {
      config: cfg,
      selectedHouse: selectedHouse ? {
        id: Number(selectedHouse.id),
        numero: numeroDaCasa(selectedHouse.id),
        rar: String(selectedHouse.rar || 'comum'),
        rarLabel: metaRaridadeCasa(selectedHouse.rar).rotulo,
        xpSharePct: Math.round(metaRaridadeCasa(selectedHouse.rar).xpShare * 100),
        emUso: selectedHouse.emUso !== false,
      } : null,
      occupants,
      readyQueue,
      trackedListings,
      trackedList,
      pending,
      action,
      actionBlockedReason,
      freeSlots: Math.max(0, maxSlotsServer - activeAds.length),
      maxSlots: maxSlotsServer,
    };
  }

  return {
    RARIDADES_CASA,
    TAXA_VENDA_GOLD,
    TAXA_DIARIA_PADRAO,
    DEFAULT_HOUSE_SELLER_CONFIG,
    numeroDaCasa,
    parsearNumeroCasa,
    metaRaridadeCasa,
    parsearValorGold,
    formatarGoldCurto,
    formatarDuracaoHoras,
    xpTotalParaNivel,
    calcularTempoParaNivel,
    normalizarConfigCasaVenda,
    checarProtecaoPokemonCasa,
    resolverNomePokemon,
    assinaturaPokemonCasa,
    createEmptyHouseSellerState,
    registrarErroAcaoCasa,
    limparBackoffCasa,
    planejarCasaAutoVenda,
  };
});
