(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PokeIdleEvaluator = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const EXPO_QUALIDADE = { hp: 0.95, atk: 0.8, def: 0.8, spAtk: 0.8, spDef: 0.8, speed: 0.95 };
  const POT_MULT = [1, 1.05, 1.1, 1.25, 2];
  const SHINY_MULT = 3;
  const LENDARIO_MULT = 4;
  const ARENA_NIVEL_CHEIO = 150;
  const ARENA_EXPO_GINASIO = 0.45;
  const GINASIO_ESCALA_FORCA = 1e7;
  const STAT_KEYS = ['hp', 'atk', 'def', 'spAtk', 'spDef', 'speed'];

  function multNascenca(potencia, shiny, lendario) {
    const idx = Math.max(1, Math.min(5, Math.round(Number(potencia) || 1))) - 1;
    return POT_MULT[idx] * (shiny ? SHINY_MULT : 1) * (lendario ? LENDARIO_MULT : 1);
  }

  function nivelPvp(level) {
    const n = Math.max(1, Math.floor(Number(level) || 1));
    if (n <= ARENA_NIVEL_CHEIO) return n;
    return Math.max(ARENA_NIVEL_CHEIO, Math.round(ARENA_NIVEL_CHEIO * Math.pow(n / ARENA_NIVEL_CHEIO, ARENA_EXPO_GINASIO)));
  }

  function resolverIvs(pk) {
    if (pk && Array.isArray(pk.ivs) && pk.ivs.length >= 6) {
      return {
        hp: Number(pk.ivs[0]) || 1,
        atk: Number(pk.ivs[1]) || 1,
        def: Number(pk.ivs[2]) || 1,
        spAtk: Number(pk.ivs[3]) || 1,
        spDef: Number(pk.ivs[4]) || 1,
        speed: Number(pk.ivs[5]) || 1,
      };
    }
    if (pk && pk.ivs && typeof pk.ivs === 'object') {
      return {
        hp: Number(pk.ivs.hp) || 1,
        atk: Number(pk.ivs.atk) || 1,
        def: Number(pk.ivs.def) || 1,
        spAtk: Number(pk.ivs.spAtk) || 1,
        spDef: Number(pk.ivs.spDef) || 1,
        speed: Number(pk.ivs.speed ?? pk.ivs.spd) || 1,
      };
    }
    const total = Math.max(6, Math.min(192, Math.round(Number(pk?.iv ?? pk?.ivTotal) || 96)));
    const med = Math.floor(total / 6);
    const rest = total - med * 6;
    const out = {};
    STAT_KEYS.forEach((k, i) => { out[k] = med + (i < rest ? 1 : 0); });
    return out;
  }

  function calcularStatsNoNivel(pk, esp, nivelBruto) {
    if (!esp) return null;
    const nivel = Math.max(1, Math.floor(Number(nivelBruto) || 1));
    const q = Math.max(0.8, Math.min(1.8, Number(pk?.quality ?? pk?.qualidade) || 1));
    const pot = Math.max(1, Math.min(5, Math.round(Number(pk?.potencia) || 1)));
    const mult = multNascenca(pot, !!pk?.shiny, !!esp.lendario);
    const ivs = resolverIvs(pk);
    const ref = pk?.refino || {};

    const out = {};
    for (const k of STAT_KEYS) {
      const base = (Number(esp[k]) || 50) + (k !== 'speed' ? (Number(ref[k]) || 0) : 0);
      out[k] = Math.round((base + 2 * ivs[k]) * (nivel / 100) * Math.pow(q, EXPO_QUALIDADE[k]) * mult);
    }
    return out;
  }

  function descontoSpeedPct(speedBase, ivSpeed) {
    const base = Math.max(0, Number(speedBase) || 0);
    const iv = Math.max(0, Math.min(32, Number(ivSpeed) || 0));
    const potencial = base <= 120 ? (base / 20) : Math.min(7, 6 + (base - 120) / 40);
    return Number(((potencial * iv) / 32).toFixed(2));
  }

  function normalizarRefino(ref) {
    const src = ref && typeof ref === 'object' ? ref : {};
    return {
      hp: Math.max(0, Math.floor(Number(src.hp) || 0)),
      atk: Math.max(0, Math.floor(Number(src.atk) || 0)),
      def: Math.max(0, Math.floor(Number(src.def) || 0)),
      spAtk: Math.max(0, Math.floor(Number(src.spAtk) || 0)),
      spDef: Math.max(0, Math.floor(Number(src.spDef) || 0)),
      speed: 0,
    };
  }

  function getEspById(pokedexMap, speciesId) {
    if (!pokedexMap) return null;
    const id = Number(speciesId) || 0;
    if (!id) return null;
    return pokedexMap[id] || pokedexMap[String(id)] || null;
  }

  function calcularPoderPvpDetalhado(pk, esp, levelOverride = null, withZMoveOverride = null) {
    if (!esp) return null;
    const levelRaw = Math.max(1, Math.floor(Number(levelOverride ?? pk?.level ?? 150) || 1));
    const nvEf = nivelPvp(levelRaw);
    const st = calcularStatsNoNivel(pk, esp, nvEf);
    if (!st) return null;
    const ivs = resolverIvs(pk);
    const useZ = typeof withZMoveOverride === 'boolean' ? withZMoveOverride : !!pk?.tmElemental;
    const baseMove = (esp.bestMove && Number(esp.bestMove.power) >= 100 && Number(esp.bestMove.power) < 600)
      ? { power: Number(esp.bestMove.power), cooldownMs: Math.max(400, Number(esp.bestMove.cooldownMs) || 60000) }
      : { power: 600, cooldownMs: 60000 };
    const move = useZ ? { power: 1800, cooldownMs: 60000 } : baseMove;

    const atkOff = Math.max(st.atk, st.spAtk);
    const defMedia = (st.def + st.spDef) / 2;
    const recargaBaseSeg = Math.max(0.4, move.cooldownMs / 1000);
    const dps = (((2 * nvEf) / 5 + 2) * move.power * atkOff) / 50 / recargaBaseSeg;
    const hpCombate = Math.max(24, Math.round(st.hp * 12));
    const poder = Math.max(1, Math.round((dps * hpCombate * defMedia) / GINASIO_ESCALA_FORCA));

    const speedDiscountPct = descontoSpeedPct(esp.speed, ivs.speed);
    const recargaComSpeedSeg = Number((recargaBaseSeg * (1 - speedDiscountPct / 100)).toFixed(2));
    const dpsComSpeed = (((2 * nvEf) / 5 + 2) * move.power * atkOff) / 50 / Math.max(0.4, recargaComSpeedSeg);
    const poderComSpeed = Math.max(1, Math.round((dpsComSpeed * hpCombate * defMedia) / GINASIO_ESCALA_FORCA));

    return {
      level: levelRaw,
      nivelPvp: nvEf,
      stats: { ...st, hpCombate, defMedia },
      forcaGolpe: move.power,
      recargaBaseSeg,
      speedDiscountPct,
      recargaComSpeedSeg,
      dps,
      poder,
      poderComSpeed,
    };
  }

  function calcularPoderPvp(pk, esp, levelOverride = null) {
    const det = calcularPoderPvpDetalhado(pk, esp, levelOverride, null);
    return det ? det.poder : 0;
  }

  function listarDestinosEvolucao(speciesId, pokedexMap) {
    const esp = getEspById(pokedexMap, speciesId);
    if (!esp) return [];

    const out = [];
    const seen = new Set();
    const pushEntry = (targetEsp, extra = {}) => {
      if (!targetEsp || seen.has(targetEsp.id)) return;
      seen.add(targetEsp.id);
      out.push({
        id: targetEsp.id,
        name: targetEsp.name,
        kind: extra.kind || (targetEsp.mega ? 'mega' : 'final'),
        isSelf: !!extra.isSelf,
        isFinal: !!extra.isFinal,
        isMega: !!targetEsp.mega,
        baseFinalId: extra.baseFinalId ?? null,
        alc: targetEsp.alc ?? 1,
        t1: targetEsp.t1 || null,
        t2: targetEsp.t2 || null,
        tipos: [targetEsp.t1, targetEsp.t2].filter(Boolean),
        pasNome: targetEsp.pasNome || null,
        bst: Number(targetEsp.bst) || 0,
        bestMove: targetEsp.bestMove || null,
        esp: targetEsp,
      });
    };

    const evoFinaisIds = Array.isArray(esp.evoFinais) ? esp.evoFinais : [];
    pushEntry(esp, {
      isSelf: true,
      isFinal: !esp.mega && evoFinaisIds.length === 0,
      kind: esp.mega ? 'mega' : (evoFinaisIds.length > 0 ? 'base' : 'final'),
    });

    const finalForms = [];
    for (const fid of evoFinaisIds) {
      const fe = getEspById(pokedexMap, fid);
      if (fe) {
        finalForms.push(fe);
        pushEntry(fe, { isFinal: !fe.mega, kind: fe.mega ? 'mega' : 'final' });
      }
    }

    // Mega evoluções da própria espécie (se já for forma final)
    if (Array.isArray(esp.megaIds)) {
      for (const mid of esp.megaIds) {
        const me = getEspById(pokedexMap, mid);
        if (me) pushEntry(me, { isFinal: false, kind: 'mega', baseFinalId: esp.id });
      }
    }

    // Mega evoluções de cada evolução final alcançável
    for (const fe of finalForms) {
      if (Array.isArray(fe.megaIds)) {
        for (const mid of fe.megaIds) {
          const me = getEspById(pokedexMap, mid);
          if (me) pushEntry(me, { isFinal: false, kind: 'mega', baseFinalId: fe.id });
        }
      }
    }

    return out;
  }

  function resolverBaseDeMega(megaId, pokedexMap) {
    const id = Number(megaId) || 0;
    if (!id || !pokedexMap) return null;
    for (const e of Object.values(pokedexMap)) {
      if (Array.isArray(e?.megaIds) && e.megaIds.includes(id)) return e;
    }
    return null;
  }

  function calcularCustoPedrasEvolucao(fromSpeciesId, targetSpeciesId, isShiny, flipCatalog, bagItems = null, pokedexMap = null) {
    const fromId = Number(fromSpeciesId) || 0;
    const rawTargetId = Number(targetSpeciesId) || 0;
    if (!fromId || !rawTargetId) return null;

    const targetEsp = getEspById(pokedexMap, rawTargetId);
    let needsMegaStone = !!targetEsp?.mega;
    let evoTargetId = rawTargetId;
    if (needsMegaStone) {
      const baseEsp = resolverBaseDeMega(rawTargetId, pokedexMap);
      if (baseEsp) evoTargetId = baseEsp.id;
    }

    const edges = flipCatalog?.edges && typeof flipCatalog.edges === 'object' ? flipCatalog.edges : null;
    let pathEdges = [];
    if (fromId !== evoTargetId && edges) {
      // BFS curto (máx 4 passos evolutivos) para encontrar o caminho até a evolução alvo
      const queue = [[fromId, []]];
      const visited = new Set([fromId]);
      while (queue.length) {
        const [curId, acc] = queue.shift();
        const nextList = Array.isArray(edges[String(curId)]) ? edges[String(curId)] : [];
        for (const ed of nextList) {
          const nid = Number(ed?.toId) || 0;
          if (!nid) continue;
          const nextAcc = [...acc, ed];
          if (nid === evoTargetId) {
            pathEdges = nextAcc;
            queue.length = 0;
            break;
          }
          if (!visited.has(nid) && nextAcc.length < 4) {
            visited.add(nid);
            queue.push([nid, nextAcc]);
          }
        }
      }
    }

    const bag = bagItems && typeof bagItems === 'object' ? bagItems : null;
    const readBag = (id) => {
      if (!bag || id == null) return null;
      const v = bag[id] ?? bag[String(id)];
      return Number.isFinite(Number(v)) ? Math.max(0, Math.floor(Number(v))) : 0;
    };

    const normalMap = new Map();
    const shinyMap = new Map();
    for (const ed of pathEdges) {
      if (ed.stoneId) {
        const k = String(ed.stoneId);
        const cur = normalMap.get(k) || { stoneId: Number(ed.stoneId), stoneName: ed.stoneName || `Pedra #${ed.stoneId}`, count: 0 };
        cur.count += 1;
        normalMap.set(k, cur);
      }
      if (isShiny && ed.shinyStoneId) {
        const k = String(ed.shinyStoneId);
        const cur = shinyMap.get(k) || { stoneId: Number(ed.shinyStoneId), stoneName: ed.shinyStoneName || `Shiny Stone #${ed.shinyStoneId}`, count: 0 };
        cur.count += 1;
        shinyMap.set(k, cur);
      }
    }

    const finalize = (m) => [...m.values()].map((s) => {
      const owned = readBag(s.stoneId);
      return {
        ...s,
        bagOwned: owned,
        missing: owned == null ? null : Math.max(0, s.count - owned),
      };
    });

    const normalStones = finalize(normalMap);
    const shinyStones = finalize(shinyMap);
    const totalNormal = normalStones.reduce((sum, s) => sum + s.count, 0);
    const totalShiny = shinyStones.reduce((sum, s) => sum + s.count, 0);
    const minEvoLevel = pathEdges.reduce((mx, e) => Math.max(mx, Number(e.level) || 0), 0);

    const parts = [];
    if (shinyStones.length) {
      parts.push(shinyStones.map((s) => `${s.count}× ${s.stoneName}${s.missing != null ? (s.missing > 0 ? ` (faltam ${s.missing})` : ' ✓') : ''}`).join(' + '));
    } else if (normalStones.length) {
      parts.push(normalStones.map((s) => `${s.count}× ${s.stoneName}${s.missing != null ? (s.missing > 0 ? ` (faltam ${s.missing})` : ' ✓') : ''}`).join(' + '));
    }
    if (needsMegaStone) {
      parts.push(isShiny ? '1× MEGA Shiny Stone' : '1× MEGA Stone');
    }

    return {
      fromSpeciesId: fromId,
      targetSpeciesId: rawTargetId,
      stepsCount: pathEdges.length + (needsMegaStone ? 1 : 0),
      evoStepsCount: pathEdges.length,
      minEvoLevel,
      needsMegaStone,
      usesShinyStones: !!isShiny && shinyStones.length > 0,
      totalNormal,
      totalShiny,
      normalStones,
      shinyStones,
      summaryText: parts.length ? parts.join(' + ') : (fromId === rawTargetId ? 'Já está nesta forma' : 'Sem dados de pedras para esta rota'),
    };
  }

  function simularEvolucaoPvp(fichaOuPk, targetSpeciesId, targetLevel, optsOrDex, maybeDex) {
    const hasOpts = maybeDex !== undefined;
    const opts = hasOpts && optsOrDex && typeof optsOrDex === 'object' ? optsOrDex : {};
    const pokedexMap = hasOpts ? maybeDex : optsOrDex;
    if (!pokedexMap) return null;

    const rawPk = fichaOuPk?.ficha || fichaOuPk || {};
    const sourceSpeciesId = Number(rawPk.speciesId) || Number(targetSpeciesId) || 0;
    const sourceEsp = getEspById(pokedexMap, sourceSpeciesId);
    const targetId = Number(targetSpeciesId) || sourceSpeciesId;
    const targetEsp = getEspById(pokedexMap, targetId) || sourceEsp;
    if (!targetEsp) return null;

    const lvAlvo = Math.max(1, Math.floor(Number(targetLevel ?? rawPk.level ?? 1500) || 1));
    const pot = Math.max(1, Math.min(5, Math.round(Number(rawPk.potencia) || 1)));
    const quality = Math.max(0.8, Math.min(1.8, Number(rawPk.quality ?? rawPk.qualidade) || 1));
    const shiny = !!rawPk.shiny;
    const ivs = resolverIvs(rawPk);
    const ivSum = STAT_KEYS.reduce((s, k) => s + ivs[k], 0);
    const refino = normalizarRefino(opts.refino !== undefined ? opts.refino : rawPk.refino);
    const withZMove = typeof opts.withZMove === 'boolean' ? opts.withZMove : !!rawPk.tmElemental;
    const tmElemental = withZMove ? (rawPk.tmElemental || targetEsp.t1 || 'Z-MOVE') : null;

    const pkSim = {
      speciesId: targetEsp.id,
      nome: targetEsp.name,
      level: lvAlvo,
      potencia: pot,
      quality,
      shiny,
      ivs,
      refino,
      tmElemental,
      tmAoe: !!rawPk.tmAoe,
    };

    const detSemZ = calcularPoderPvpDetalhado(pkSim, targetEsp, lvAlvo, false);
    const detComZ = calcularPoderPvpDetalhado(pkSim, targetEsp, lvAlvo, true);
    const detAtivo = withZMove ? detComZ : detSemZ;
    const statsBrutos = calcularStatsNoNivel(pkSim, targetEsp, lvAlvo);
    const atkOutland1521 = calcularAtkOutland(pkSim, targetEsp, 1521);
    const pwr1500 = calcularPoderPvpDetalhado(pkSim, targetEsp, 1500, withZMove)?.poder || 0;
    const cdInvestidaSeg = Number(((2000 - ivs.speed * 10) / 1000).toFixed(2));

    const statOfensivo = detAtivo.stats.spAtk >= detAtivo.stats.atk ? 'spAtk' : 'atk';
    const rotuloStatOfensivo = statOfensivo === 'spAtk' ? 'SP.ATK' : 'ATK';

    // Análise de perda de Poder (%) por IVs baixos nos stats relevantes da espécie alvo (HP, Ofensivo, DEF, SP.DEF)
    const relevantKeys = [
      { key: 'hp', label: 'HP' },
      { key: statOfensivo, label: rotuloStatOfensivo },
      { key: 'def', label: 'DEF' },
      { key: 'spDef', label: 'SP.DEF' },
    ];
    const ivs25All = { ...ivs };
    const ivs32All = { ...ivs };
    for (const item of relevantKeys) {
      ivs25All[item.key] = Math.max(ivs[item.key], 25);
      ivs32All[item.key] = 32;
    }
    const pwrIv25 = calcularPoderPvpDetalhado({ ...pkSim, ivs: ivs25All }, targetEsp, lvAlvo, withZMove)?.poder || detAtivo.poder;
    const pwrIv32 = calcularPoderPvpDetalhado({ ...pkSim, ivs: ivs32All }, targetEsp, lvAlvo, withZMove)?.poder || detAtivo.poder;
    const calcLossPct = (cur, ref) => (ref > 0 && ref > cur ? Number((((ref - cur) / ref) * 100).toFixed(1)) : 0);

    const perStatLoss = [];
    const ivWarnings = [];
    for (const item of relevantKeys) {
      const ivVal = ivs[item.key];
      const p25 = ivVal < 25
        ? calcularPoderPvpDetalhado({ ...pkSim, ivs: { ...ivs, [item.key]: 25 } }, targetEsp, lvAlvo, withZMove)?.poder || detAtivo.poder
        : detAtivo.poder;
      const p32 = ivVal < 32
        ? calcularPoderPvpDetalhado({ ...pkSim, ivs: { ...ivs, [item.key]: 32 } }, targetEsp, lvAlvo, withZMove)?.poder || detAtivo.poder
        : detAtivo.poder;
      const loss25Pct = calcLossPct(detAtivo.poder, p25);
      const loss32Pct = calcLossPct(detAtivo.poder, p32);
      const entry = {
        key: item.key,
        label: item.label,
        iv: ivVal,
        loss25Pct,
        loss32Pct,
        diff25: Math.max(0, p25 - detAtivo.poder),
        diff32: Math.max(0, p32 - detAtivo.poder),
      };
      perStatLoss.push(entry);
      if ((item.key === 'hp' || item.key === statOfensivo) && ivVal < 16) {
        ivWarnings.push(`${item.label} IV ${ivVal} baixo: perde ${loss25Pct}% de Poder vs IV 25 (${loss32Pct}% vs IV 32)`);
      } else if ((item.key === 'def' || item.key === 'spDef') && ivVal < 12) {
        ivWarnings.push(`${item.label} IV ${ivVal} baixo: perde ${loss25Pct}% vs IV 25 (${loss32Pct}% vs IV 32)`);
      }
    }

    const ivLoss = {
      pwrIv25,
      pwrIv32,
      vs25Pct: calcLossPct(detAtivo.poder, pwrIv25),
      vs32Pct: calcLossPct(detAtivo.poder, pwrIv32),
      stats: perStatLoss,
      warnings: ivWarnings,
    };

    const evolutionCost = opts.flipCatalog
      ? calcularCustoPedrasEvolucao(sourceSpeciesId, targetEsp.id, shiny, opts.flipCatalog, opts.bagItems || null, pokedexMap)
      : null;

    // Comparação direta contra o time PvP atual (somente leitura)
    let teamComparison = null;
    if (Array.isArray(opts.pvpTeamMembers) && opts.pvpTeamMembers.length) {
      const entries = [];
      for (const m of opts.pvpTeamMembers) {
        if (!m) continue;
        const mEsp = getEspById(pokedexMap, m.speciesId);
        if (!mEsp) continue;
        const mLv = Math.max(1, Number(m.level) || 1);
        const mDet = calcularPoderPvpDetalhado(m, mEsp, mLv, !!m.tmElemental);
        if (!mDet) continue;
        entries.push({
          id: m.id ?? m.idStr ?? null,
          speciesId: mEsp.id,
          nome: m.nome || mEsp.name,
          level: mLv,
          nivelPvp: mDet.nivelPvp,
          alc: mEsp.alc ?? m.alc ?? 1,
          shiny: !!m.shiny,
          hasZMove: !!m.tmElemental,
          poder: mDet.poder,
          hasExactIvs: !!(m.ivs && (Array.isArray(m.ivs) ? m.ivs.length >= 6 : typeof m.ivs === 'object')),
        });
      }
      if (entries.length) {
        entries.sort((a, b) => b.poder - a.poder);
        const weakest = entries[entries.length - 1];
        const strongerCount = entries.filter((e) => e.poder > detAtivo.poder).length;
        const beatsCount = entries.filter((e) => detAtivo.poder > e.poder).length;
        const rank = strongerCount + 1;
        const diffVsWeakest = detAtivo.poder - weakest.poder;
        const pctVsWeakest = weakest.poder > 0 ? Number(((diffVsWeakest / weakest.poder) * 100).toFixed(1)) : 0;
        teamComparison = {
          rank,
          totalTeam: entries.length,
          beatsCount,
          weakest,
          diffVsWeakest,
          pctVsWeakest,
          entries,
        };
      }
    }

    const preco = Math.max(0, Number(opts.preco ?? rawPk.preco) || 0);
    const moeda = opts.moeda || rawPk.moeda || 'orb';
    const cb = calcularCustoBeneficio(pwr1500, preco, moeda);
    const hasAnyRefino = STAT_KEYS.some((k) => refino[k] > 0);

    const summaryForCompare = {
      anuncioId: rawPk.anuncioId ?? null,
      vendedor: rawPk.vendedor ?? '',
      preco,
      moeda,
      speciesId: targetEsp.id,
      nome: targetEsp.name,
      sourceSpeciesId,
      sourceName: sourceEsp ? sourceEsp.name : (rawPk.nome || `#${sourceSpeciesId}`),
      isSimulatedEvo: sourceSpeciesId !== targetEsp.id,
      level: lvAlvo,
      nivelPvp: detAtivo.nivelPvp,
      potencia: pot,
      quality,
      shiny,
      nota: rawPk.nota != null ? Number(rawPk.nota) : null,
      tmElemental,
      tmAoe: !!rawPk.tmAoe,
      ivs,
      refino: hasAnyRefino ? refino : null,
      ivSum,
      alc: targetEsp.alc ?? 1,
      pas: targetEsp.pasNome || null,
      bst: targetEsp.bst ?? 0,
      tipos: [targetEsp.t1, targetEsp.t2].filter(Boolean),
      outland: !!targetEsp.outland,
      mega: !!targetEsp.mega,
      pwrAtual: detAtivo.poder,
      pwrSemZMove: detSemZ.poder,
      pwrComZMove: detComZ.poder,
      pwrComSpeed: detAtivo.poderComSpeed,
      pwr1500,
      atk1521: atkOutland1521,
      cdInvestidaSeg,
      custoBeneficio: cb.valor,
      custoBeneficioTxt: cb.texto,
    };

    return {
      sourceSpeciesId,
      sourceName: sourceEsp ? sourceEsp.name : (rawPk.nome || `#${sourceSpeciesId}`),
      targetSpeciesId: targetEsp.id,
      targetName: targetEsp.name,
      targetEsp,
      isEvolved: sourceSpeciesId !== targetEsp.id,
      isMega: !!targetEsp.mega,
      level: lvAlvo,
      nivelPvp: detAtivo.nivelPvp,
      potencia: pot,
      quality,
      shiny,
      lendario: !!targetEsp.lendario,
      ivs,
      ivSum,
      refino,
      alc: targetEsp.alc ?? 1,
      tipos: [targetEsp.t1, targetEsp.t2].filter(Boolean),
      pasNome: targetEsp.pasNome || null,
      bst: Number(targetEsp.bst) || 0,
      bestMove: targetEsp.bestMove || null,
      statOfensivo,
      rotuloStatOfensivo,
      stats: detAtivo.stats,
      statsBrutos,
      atkOutland1521,
      cdInvestidaSeg,
      withZMove,
      recargaBaseSeg: detAtivo.recargaBaseSeg,
      speedDiscountPct: detAtivo.speedDiscountPct,
      recargaComSpeedSeg: detAtivo.recargaComSpeedSeg,
      poderSemZMove: detSemZ.poder,
      poderComZMove: detComZ.poder,
      poderAtivo: detAtivo.poder,
      poderSemZMoveComSpeed: detSemZ.poderComSpeed,
      poderComZMoveComSpeed: detComZ.poderComSpeed,
      poderAtivoComSpeed: detAtivo.poderComSpeed,
      poder1500: pwr1500,
      ivLoss,
      evolutionCost,
      teamComparison,
      summaryForCompare,
    };
  }

  function calcularAtkOutland(pk, esp, levelAlvo = 1521) {
    const st = calcularStatsNoNivel(pk, esp, levelAlvo);
    return st ? st.atk : 0;
  }

  // ── Calculadora de Tempo p/ Nível (Curva Oficial de XP & Eventos) ─────────
  const OUTLAND_TIER_LEVELS = new Map([
    [150, 1], [500, 2], [750, 3], [1000, 4], [1250, 5], [1500, 6],
    [1800, 7], [2000, 8], [2250, 9], [2500, 10], [3000, 11], [3250, 12],
    [3500, 13], [4000, 14], [5000, 15], [6000, 16], [7500, 17], [10000, 18],
  ]);

  /**
   * Curva oficial exata de XP acumulado no PokeIdle (idêntica para Treinador e Pokémon):
   * xpTotal(L) = round((50 / 3) * (L^3 - 6L^2 + 17L - 12))
   */
  function xpTotalParaNivel(level) {
    const L = Math.max(1, Math.floor(Number(level) || 1));
    if (L <= 1) return 0;
    return Math.round((50 / 3) * (L ** 3 - 6 * L ** 2 + 17 * L - 12));
  }

  /**
   * Inversa exata de `xpTotalParaNivel(L)`: dado um XP acumulado total, retorna nível e progresso na barra.
   */
  function nivelParaXpTotal(xpTotal) {
    const xp = Math.max(0, Number(xpTotal) || 0);
    if (xp < xpTotalParaNivel(2)) {
      const faixa = xpTotalParaNivel(2);
      return {
        level: 1,
        xpNivel: 0,
        xpProximo: faixa,
        dentro: xp,
        faixa,
        pct: faixa > 0 ? Math.min(100, Number(((xp / faixa) * 100).toFixed(1))) : 0,
      };
    }
    let lo = 1;
    let hi = Math.max(10, Math.ceil(Math.cbrt((3 * xp) / 50)) + 12);
    while (xpTotalParaNivel(hi) <= xp) hi *= 2;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (xpTotalParaNivel(mid) <= xp) lo = mid;
      else hi = mid;
    }
    const xpNivel = xpTotalParaNivel(lo);
    const xpProximo = xpTotalParaNivel(lo + 1);
    const dentro = Math.max(0, xp - xpNivel);
    const faixa = Math.max(1, xpProximo - xpNivel);
    return {
      level: lo,
      xpNivel,
      xpProximo,
      dentro,
      faixa,
      pct: Math.min(100, Number(((dentro / faixa) * 100).toFixed(1))),
    };
  }

  /**
   * Interpreta taxas de XP digitadas em formatos naturais ("450M", "1.2B", "850K", "1,5 bi", "350000000")
   * e converte para XP/hora conforme a unidade ('hour' | 'min' | 'sec').
   */
  function parseTaxaXp(raw, unit = 'hour') {
    let val = 0;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      val = Math.max(0, raw);
    } else {
      const s = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, '');
      if (!s) return 0;
      const m = s.match(/^([0-9]+(?:[.,][0-9]+)?)\s*(t|tri|b|bi|m|mi|k|mil)?$/i);
      if (m) {
        const base = parseFloat(m[1].replace(',', '.'));
        if (!Number.isFinite(base)) return 0;
        const suf = (m[2] || '').toLowerCase();
        const mult = (suf === 't' || suf === 'tri') ? 1e12
          : (suf === 'b' || suf === 'bi') ? 1e9
            : (suf === 'm' || suf === 'mi') ? 1e6
              : (suf === 'k' || suf === 'mil') ? 1e3
                : 1;
        val = Math.max(0, base * mult);
      } else {
        // Número formatado com separador de milhar (ex.: 1.250.000 ou 1,250,000)
        const digits = s.replace(/[^\d]/g, '');
        val = digits ? Math.max(0, Number(digits)) : 0;
      }
    }
    if (!(val > 0)) return 0;
    const u = String(unit || 'hour').toLowerCase();
    const scale = u === 'sec' || u === 's' ? 3600 : (u === 'min' || u === 'm' ? 60 : 1);
    return Math.round(val * scale);
  }

  /**
   * Calcula XP/hora recente usando janela deslizante de amostras `{ at, xp }` (padrão 3 min, mín 15s).
   * Evita que um evento recém-iniciado (ex: +250% XP) fique diluído pela média antiga da sessão.
   */
  function calcularXpHRecente(samples, nowMs = Date.now(), windowMs = 3 * 60_000, minSpanMs = 15_000) {
    if (!Array.isArray(samples) || samples.length < 2) {
      return { xpH: null, spanMs: 0, sampleCount: Array.isArray(samples) ? samples.length : 0 };
    }
    const cutoff = nowMs - Math.max(30_000, Number(windowMs) || 180_000);
    const valid = samples.filter((s) => s && Number.isFinite(s.at) && Number.isFinite(s.xp) && s.at >= cutoff);
    if (valid.length < 2) {
      return { xpH: null, spanMs: 0, sampleCount: valid.length };
    }
    const first = valid[0];
    const last = valid[valid.length - 1];
    const spanMs = Math.max(0, last.at - first.at);
    if (spanMs < minSpanMs) {
      return { xpH: null, spanMs, sampleCount: valid.length };
    }
    const deltaXp = Math.max(0, last.xp - first.xp);
    return {
      xpH: Math.round(deltaXp / (spanMs / 3_600_000)),
      spanMs,
      sampleCount: valid.length,
    };
  }

  /**
   * Calcula tempo exato para atingir um nível alvo usando a taxa de XP atual e eventos do servidor.
   * No PokeIdle, eventos de XP (ex: +250% = 3,5×) multiplicam sobre todos os outros boosts (VIP, Twitch/Kick, Guild).
   */
  function calcularTempoParaNivelXp({
    currentLevel = 1,
    currentXp = null,
    targetLevel = 1000,
    xpRatePerHour = 0,
    eventBonusPct = 0,
    rateIncludesEvent = true,
    eventRemainingHours = 0,
    simEventBonusPct = null,
    nowMs = Date.now(),
  } = {}) {
    const curLv = Math.max(1, Math.floor(Number(currentLevel) || 1));
    const tgtLv = Math.max(1, Math.floor(Number(targetLevel) || curLv));
    const xpCurFloor = xpTotalParaNivel(curLv);
    const xpCurNext = xpTotalParaNivel(curLv + 1);
    const rawXpNum = Number(currentXp);
    const currentXpUsed = (currentXp != null && Number.isFinite(rawXpNum) && rawXpNum >= xpCurFloor)
      ? Math.round(rawXpNum)
      : xpCurFloor;
    const curProgress = nivelParaXpTotal(currentXpUsed);
    const effectiveCurLv = Math.max(curLv, curProgress.level);
    const xpTarget = xpTotalParaNivel(tgtLv);
    const xpMissing = Math.max(0, xpTarget - currentXpUsed);
    const levelsMissing = Math.max(0, tgtLv - effectiveCurLv);
    const alreadyReached = xpMissing === 0;

    const rateIn = Math.max(0, Number(xpRatePerHour) || 0);
    const evPct = Math.max(0, Number(eventBonusPct) || 0);
    const evMult = 1 + evPct / 100;
    const remEventH = Math.max(0, Number(eventRemainingHours) || 0);
    const hasSimOverride = simEventBonusPct !== null && simEventBonusPct !== undefined && simEventBonusPct !== '' && Number.isFinite(Number(simEventBonusPct));
    const simPct = hasSimOverride ? Math.max(0, Number(simEventBonusPct)) : null;

    // Taxa base sem evento (0%) e taxa com o evento efetivo escolhido
    const baseXpPerHour = rateIn > 0
      ? (rateIncludesEvent && evPct > 0 ? rateIn / evMult : rateIn)
      : 0;
    const activeEventXpPerHour = baseXpPerHour * evMult;
    const effectiveEventPct = simPct !== null ? simPct : evPct;
    const effectiveMult = 1 + effectiveEventPct / 100;
    const effectiveXpPerHour = simPct !== null
      ? baseXpPerHour * effectiveMult
      : (rateIncludesEvent ? rateIn : activeEventXpPerHour);

    const nextLevelXpMissing = Math.max(0, xpTotalParaNivel(effectiveCurLv + 1) - currentXpUsed);
    const nextLevelHours = effectiveXpPerHour > 0 ? nextLevelXpMissing / effectiveXpPerHour : null;

    const constantHours = alreadyReached
      ? 0
      : (effectiveXpPerHour > 0 ? xpMissing / effectiveXpPerHour : null);
    const constantEtaAt = constantHours != null ? Math.round(nowMs + constantHours * 3_600_000) : null;
    const levelsPerHour = constantHours != null && constantHours > 0
      ? Number((levelsMissing / constantHours).toFixed(2))
      : null;

    const noEventHours = alreadyReached
      ? 0
      : (baseXpPerHour > 0 ? xpMissing / baseXpPerHour : null);
    const noEventEtaAt = noEventHours != null ? Math.round(nowMs + noEventHours * 3_600_000) : null;

    // Cenário realista combinando o tempo restante do evento + pós-evento no ritmo base (0%)
    let eventSplit = null;
    if (effectiveEventPct > 0 && remEventH > 0 && effectiveXpPerHour > 0 && baseXpPerHour > 0) {
      const xpDuringEvent = effectiveXpPerHour * remEventH;
      const endState = nivelParaXpTotal(currentXpUsed + xpDuringEvent);
      const levelsGainedInEvent = Math.max(0, endState.level - effectiveCurLv);
      if (alreadyReached) {
        eventSplit = {
          eventPct: effectiveEventPct,
          eventRemainingHours: remEventH,
          xpDuringEvent: Math.round(xpDuringEvent),
          levelAtEventEnd: endState.level,
          pctAtEventEnd: endState.pct,
          levelsGainedInEvent,
          reachesDuringEvent: true,
          realisticHours: 0,
          realisticEtaAt: nowMs,
          hoursAfterEvent: 0,
          hoursSavedVsNoEvent: 0,
        };
      } else if (xpDuringEvent >= xpMissing) {
        const realisticHours = xpMissing / effectiveXpPerHour;
        const hoursSavedVsNoEvent = noEventHours != null ? Math.max(0, noEventHours - realisticHours) : 0;
        eventSplit = {
          eventPct: effectiveEventPct,
          eventRemainingHours: remEventH,
          xpDuringEvent: Math.round(xpDuringEvent),
          levelAtEventEnd: endState.level,
          pctAtEventEnd: endState.pct,
          levelsGainedInEvent,
          reachesDuringEvent: true,
          realisticHours,
          realisticEtaAt: Math.round(nowMs + realisticHours * 3_600_000),
          hoursAfterEvent: 0,
          hoursSavedVsNoEvent,
        };
      } else {
        const xpAfterEvent = xpMissing - xpDuringEvent;
        const hoursAfterEvent = xpAfterEvent / baseXpPerHour;
        const realisticHours = remEventH + hoursAfterEvent;
        const hoursSavedVsNoEvent = noEventHours != null ? Math.max(0, noEventHours - realisticHours) : 0;
        eventSplit = {
          eventPct: effectiveEventPct,
          eventRemainingHours: remEventH,
          xpDuringEvent: Math.round(xpDuringEvent),
          levelAtEventEnd: endState.level,
          pctAtEventEnd: endState.pct,
          levelsGainedInEvent,
          reachesDuringEvent: false,
          realisticHours,
          realisticEtaAt: Math.round(nowMs + realisticHours * 3_600_000),
          hoursAfterEvent,
          hoursSavedVsNoEvent,
        };
      }
    }

    // Marcos úteis (próximos degraus + Tiers Outland + nível alvo)
    const presetCandidates = [
      effectiveCurLv + 10,
      effectiveCurLv + 50,
      effectiveCurLv + 100,
      500, 1000, 1500, 1800, 2000, 2250, 2500, 3000, 3250, 3500, 4000, 5000, 6000, 7500, 10000,
      tgtLv,
    ];
    const uniq = [...new Set(presetCandidates.filter((l) => l > effectiveCurLv))].sort((a, b) => a - b);
    // Mantém o alvo sempre incluso e limita a 7 marcos mais relevantes próximos
    const picked = [];
    for (const lv of uniq) {
      if (lv === tgtLv || picked.length < 6) {
        if (!picked.includes(lv)) picked.push(lv);
      }
    }
    if (tgtLv > effectiveCurLv && !picked.includes(tgtLv)) {
      picked[picked.length - 1] = tgtLv;
    }
    picked.sort((a, b) => a - b);

    const milestones = picked.map((lv) => {
      const need = Math.max(0, xpTotalParaNivel(lv) - currentXpUsed);
      const constH = effectiveXpPerHour > 0 ? need / effectiveXpPerHour : null;
      let realH = constH;
      if (eventSplit && effectiveXpPerHour > 0 && baseXpPerHour > 0) {
        const xpEv = effectiveXpPerHour * remEventH;
        realH = need <= xpEv ? (need / effectiveXpPerHour) : (remEventH + (need - xpEv) / baseXpPerHour);
      }
      return {
        level: lv,
        xpMissing: need,
        constantHours: constH,
        realisticHours: realH,
        isTarget: lv === tgtLv,
        outlandTier: OUTLAND_TIER_LEVELS.get(lv) || null,
      };
    });

    return {
      currentLevel: effectiveCurLv,
      targetLevel: tgtLv,
      currentXpUsed,
      xpCurFloor,
      xpCurNext,
      currentPct: curProgress.pct,
      xpTarget,
      xpMissing,
      levelsMissing,
      alreadyReached,
      eventBonusPct: evPct,
      eventMult: evMult,
      rateIncludesEvent: !!rateIncludesEvent,
      eventRemainingHours: remEventH,
      effectiveEventPct,
      effectiveMult,
      baseXpPerHour: Math.round(baseXpPerHour),
      activeEventXpPerHour: Math.round(activeEventXpPerHour),
      effectiveXpPerHour: Math.round(effectiveXpPerHour),
      nextLevelXpMissing,
      nextLevelHours,
      constantHours,
      constantEtaAt,
      levelsPerHour,
      noEventHours,
      noEventEtaAt,
      eventSplit,
      milestones,
    };
  }

  function calcularCustoBeneficio(pwr1500, preco, moeda) {
    const p = Number(preco) || 0;
    if (p <= 0 || !pwr1500) return { valor: 0, texto: '' };
    if (moeda === 'orb') {
      const v = Math.round(pwr1500 / p);
      return { valor: v, texto: `${v} PvP/💎` };
    }
    const milhoes = p / 1e6;
    if (milhoes <= 0) return { valor: 0, texto: '' };
    const v = Math.round(pwr1500 / milhoes);
    return { valor: v, texto: `${v} PvP/1M🪙` };
  }

  function resumoFicha(anuncio, pokedexMap) {
    const pk = anuncio?.ficha || anuncio || {};
    const speciesId = Number(pk.speciesId || 0);
    const esp = pokedexMap?.[speciesId] || pokedexMap?.[String(speciesId)] || null;
    const ivs = resolverIvs(pk);
    const ivSum = STAT_KEYS.reduce((s, k) => s + ivs[k], 0);
    const q = Number(pk.quality ?? pk.qualidade) || 1;
    const pot = Math.max(1, Math.min(5, Math.round(Number(pk.potencia) || 1)));
    const lv = Number(pk.level) || 1;
    const preco = Number(anuncio?.preco) || 0;
    const moeda = anuncio?.moeda || 'gold';
    const nome = pk.nome || pk.name || esp?.name || `#${speciesId}`;

    const pwrAtual = calcularPoderPvp(pk, esp, lv);
    const pwr1500 = calcularPoderPvp(pk, esp, 1500);
    const atk1521 = calcularAtkOutland(pk, esp, 1521);
    const cdInvestidaSeg = Number(((2000 - ivs.speed * 10) / 1000).toFixed(2));
    const cb = calcularCustoBeneficio(pwr1500, preco, moeda);

    return {
      anuncioId: anuncio?.id ?? null,
      vendedor: anuncio?.vendedor ?? '',
      preco,
      moeda,
      speciesId,
      nome,
      level: lv,
      potencia: pot,
      quality: q,
      shiny: !!pk.shiny,
      nota: pk.nota != null ? Number(pk.nota) : null,
      tmElemental: pk.tmElemental || null,
      tmAoe: !!pk.tmAoe,
      ivs,
      refino: pk.refino || null,
      ivSum,
      alc: esp?.alc ?? 1,
      pas: esp?.pasNome || null,
      bst: esp?.bst ?? 0,
      tipos: esp ? [esp.t1, esp.t2].filter(Boolean) : (pk.tipos || []),
      outland: !!esp?.outland,
      mega: !!esp?.mega,
      pwrAtual,
      pwr1500,
      atk1521,
      cdInvestidaSeg,
      custoBeneficio: cb.valor,
      custoBeneficioTxt: cb.texto,
    };
  }

  function compararFichas(a, b) {
    if (!a || !b) return null;
    const pct = (va, vb) => {
      if (!va && !vb) return 0;
      if (!va) return 100;
      return Number((((vb - va) / va) * 100).toFixed(1));
    };
    return {
      pwrAtualDiff: (b.pwrAtual || 0) - (a.pwrAtual || 0),
      pwrAtualPct: pct(a.pwrAtual || 0, b.pwrAtual || 0),
      pwr1500Diff: (b.pwr1500 || 0) - (a.pwr1500 || 0),
      pwr1500Pct: pct(a.pwr1500 || 0, b.pwr1500 || 0),
      atk1521Diff: (b.atk1521 || 0) - (a.atk1521 || 0),
      atk1521Pct: pct(a.atk1521 || 0, b.atk1521 || 0),
      alcDiff: (b.alc || 1) - (a.alc || 1),
      ivSumDiff: (b.ivSum || 0) - (a.ivSum || 0),
      cdDiffSeg: Number(((b.cdInvestidaSeg || 0) - (a.cdInvestidaSeg || 0)).toFixed(2)),
    };
  }

  function normalizarTexto(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function anuncioBateRegra(resumo, regra) {
    if (!regra || regra.ativa === false) return false;
    if (regra.apenasShiny && !resumo.shiny) return false;
    if (regra.apenasMega && !resumo.mega) return false;
    if (regra.apenasZMove && !resumo.tmElemental) return false;
    if (regra.apenasAoe && !resumo.tmAoe) return false;
    if (regra.semOutland && resumo.outland) return false;
    if (regra.potMin && resumo.potencia < Number(regra.potMin)) return false;
    if (regra.qualMin && resumo.quality < Number(regra.qualMin)) return false;
    if (regra.notaMin && (resumo.nota == null || resumo.nota < Number(regra.notaMin))) return false;
    if (regra.ivTotalMin && resumo.ivSum < Number(regra.ivTotalMin)) return false;
    if (regra.ivAtkMin && resumo.ivs.atk < Number(regra.ivAtkMin)) return false;
    if (regra.ivSpAtkMin && resumo.ivs.spAtk < Number(regra.ivSpAtkMin)) return false;
    if (regra.ivSpdMin && resumo.ivs.speed < Number(regra.ivSpdMin)) return false;
    if (regra.alcMin && resumo.alc < Number(regra.alcMin)) return false;
    if (regra.pwr1500Min && resumo.pwr1500 < Number(regra.pwr1500Min)) return false;
    if (regra.nvMin && resumo.level < Number(regra.nvMin)) return false;
    if (regra.nvMax && resumo.level > Number(regra.nvMax)) return false;
    if (regra.apenasComPassiva && !resumo.pas) return false;

    if (regra.moeda && regra.moeda !== 'todas' && resumo.moeda !== regra.moeda) return false;
    if (regra.moeda === 'orb' && regra.precoMaxOrb > 0 && resumo.preco > Number(regra.precoMaxOrb)) return false;
    if (regra.moeda === 'gold' && regra.precoMaxGold > 0 && resumo.preco > Number(regra.precoMaxGold)) return false;
    if (regra.moeda === 'todas') {
      if (resumo.moeda === 'orb' && regra.precoMaxOrb > 0 && resumo.preco > Number(regra.precoMaxOrb)) return false;
      if (resumo.moeda === 'gold' && regra.precoMaxGold > 0 && resumo.preco > Number(regra.precoMaxGold)) return false;
    }

    const filtroEspecies = normalizarTexto(regra.especies);
    if (filtroEspecies) {
      const alvos = filtroEspecies.split(',').map(x => x.trim()).filter(Boolean);
      const nomeNorm = normalizarTexto(resumo.nome);
      const bate = alvos.some(a => nomeNorm.includes(a) || String(resumo.speciesId) === a);
      if (!bate) return false;
    }
    return true;
  }

  function avaliarAnuncio(anuncio, regras, pokedexMap) {
    const resumo = resumoFicha(anuncio, pokedexMap);
    const matched = (regras || []).filter(r => anuncioBateRegra(resumo, r));
    return { resumo, matched };
  }

  const ABAS_MERCADO_ANUNCIOS_ABERTOS = new Set(['vitrine', 'favoritos']);

  /**
   * Filtra pacotes `t: 'market'` garantindo apenas anúncios Pokémon abertos e com preço válido.
   * Rejeita Histórico de Compras/Vendas, Tabela de Preços, Meus Anúncios, Agrupar Espécies e Leilão.
   */
  function filtrarLinhasMercadoAbertas(packet, meuNick = '') {
    if (!packet || !Array.isArray(packet.linhas)) return [];
    const aba = packet.aba != null ? String(packet.aba) : '';
    if (aba && !ABAS_MERCADO_ANUNCIOS_ABERTOS.has(aba)) return [];

    const nickNorm = normalizarTexto(meuNick);
    return packet.linhas.filter((a) => {
      if (!a || a.tipo !== 'pokemon') return false;
      if (!a.ficha || typeof a.ficha !== 'object' || Number(a.ficha.speciesId) <= 0) return false;
      if (aba ? (a.estado && a.estado !== 'aberto') : a.estado !== 'aberto') return false;
      if (!(Number(a.preco) > 0)) return false;
      if (a.moeda !== 'orb' && a.moeda !== 'gold') return false;
      if (nickNorm && a.vendedor && normalizarTexto(a.vendedor) === nickNorm) return false;
      return true;
    });
  }

  // Tabela oficial de efetividade do PokeIdle (shared__tipo-efetividade.mjs)
  const DIAGONAL_DE_TIPOS = {
    FIRE: 0.5, WATER: 0.5, ELECTRIC: 0.5, GRASS: 0.5, ICE: 0.5,
    POISON: 0.5, PSYCHIC: 0.5, DARK: 0.5, STEEL: 0.5, GHOST: 2, DRAGON: 2,
  };
  const TABELA_TIPOS = {
    NORMAL: { ROCK: 0.5, STEEL: 0.5, GHOST: 0 },
    FIRE: { WATER: 0.5, GRASS: 2, ICE: 2, BUG: 2, ROCK: 0.5, DRAGON: 0.5, STEEL: 2 },
    WATER: { FIRE: 2, GRASS: 0.5, GROUND: 2, ROCK: 2, DRAGON: 0.5 },
    ELECTRIC: { WATER: 2, GRASS: 0.5, GROUND: 0, FLYING: 2, DRAGON: 0.5 },
    GRASS: { FIRE: 0.5, WATER: 2, POISON: 0.5, GROUND: 2, FLYING: 0.5, BUG: 0.5, ROCK: 2, DRAGON: 0.5, STEEL: 0.5 },
    ICE: { FIRE: 0.5, WATER: 0.5, GRASS: 2, GROUND: 2, FLYING: 2, DRAGON: 2, STEEL: 0.5 },
    FIGHTING: { NORMAL: 2, ICE: 2, POISON: 0.5, FLYING: 0.5, PSYCHIC: 0.5, BUG: 0.5, ROCK: 2, GHOST: 0, DARK: 2, STEEL: 2, FAIRY: 0.5 },
    POISON: { GRASS: 2, GROUND: 0.5, ROCK: 0.5, GHOST: 0.5, STEEL: 0, FAIRY: 2 },
    GROUND: { FIRE: 2, ELECTRIC: 2, GRASS: 0.5, POISON: 2, FLYING: 0, BUG: 0.5, ROCK: 2, STEEL: 2 },
    FLYING: { ELECTRIC: 0.5, GRASS: 2, FIGHTING: 2, BUG: 2, ROCK: 0.5, STEEL: 0.5 },
    PSYCHIC: { FIGHTING: 2, POISON: 2, DARK: 0, STEEL: 0.5 },
    BUG: { FIRE: 0.5, GRASS: 2, FIGHTING: 0.5, POISON: 0.5, FLYING: 0.5, PSYCHIC: 2, GHOST: 0.5, DARK: 2, STEEL: 0.5, FAIRY: 0.5 },
    ROCK: { FIRE: 2, ICE: 2, FIGHTING: 0.5, GROUND: 0.5, FLYING: 2, BUG: 2, STEEL: 0.5 },
    GHOST: { NORMAL: 0, PSYCHIC: 2, DARK: 0.5 },
    DRAGON: { STEEL: 0.5, FAIRY: 0 },
    DARK: { FIGHTING: 0.5, PSYCHIC: 2, GHOST: 2, FAIRY: 0.5 },
    STEEL: { FIRE: 0.5, WATER: 0.5, ELECTRIC: 0.5, ICE: 2, ROCK: 2, FAIRY: 2 },
    FAIRY: { FIRE: 0.5, FIGHTING: 2, POISON: 0.5, DRAGON: 2, DARK: 2, STEEL: 0.5 },
  };

  function multTipo(atq, def) {
    const a = String(atq || '').toUpperCase();
    const d = String(def || '').toUpperCase();
    if (!a || !d) return 1;
    if (d === a) return DIAGONAL_DE_TIPOS[a] ?? 1;
    const val = TABELA_TIPOS[a]?.[d];
    return val !== undefined ? val : 1;
  }

  function efetividadeTipo(atq, def1, def2) {
    let v = multTipo(atq, def1);
    if (def2 && def2 !== def1) v *= multTipo(atq, def2);
    return v;
  }

  function parseNumPt(s) {
    const cleaned = String(s || '').replace(/\s+/g, '').replace(/,/g, (m, idx, full) => {
      // "1,318" (milhar) vs "1,045" (decimal): em fichas do PokeIdle Nv/HP usam vírgula de milhar e ponto decimal
      return /\d,\d{3}$/.test(full) && !full.includes('.') ? '' : '.';
    });
    return Number(cleaned);
  }

  function parseFichaTexto(texto, pokedexMap) {
    const raw = String(texto || '').trim();
    if (!raw) return null;

    let speciesId = 0;
    const idMatch = raw.match(/\(#(\d+)\)/) || raw.match(/Esp[ée]cie:\s*#?(\d+)/i);
    if (idMatch) speciesId = Number(idMatch[1]);

    let nome = '';
    const espLine = raw.match(/Esp[ée]cie:\s*([^\(#\r\n]+)/i) || raw.match(/^#\s*([^\n—\-]+)/m);
    if (espLine) nome = espLine[1].trim();

    if ((!speciesId || !pokedexMap?.[speciesId]) && pokedexMap && nome) {
      const nNorm = normalizarTexto(nome);
      const found = Object.values(pokedexMap).find((e) => normalizarTexto(e.name) === nNorm);
      if (found) speciesId = found.id;
    }
    const esp = pokedexMap?.[speciesId] || null;
    if (!esp && !speciesId) return null;

    const lvMatch = raw.match(/N[íi]vel:\s*([\d.,]+)/i) || raw.match(/\bNv\.?\s*([\d.,]+)/i);
    const level = lvMatch ? Math.max(1, Math.round(Number(lvMatch[1].replace(/[.,](?=\d{3}\b)/g, '').replace(',', '.')) || 1)) : 1000;

    const potMatch = raw.match(/Pot[êe]ncia:\s*P?([1-5])/i) || raw.match(/\bP([1-5])\b/);
    const potencia = potMatch ? Number(potMatch[1]) : 1;

    const qualMatch = raw.match(/Qualidade:\s*([0-9]+[.,][0-9]+)/i);
    const quality = qualMatch ? Math.max(0.8, Math.min(1.8, Number(qualMatch[1].replace(',', '.')) || 1)) : 1;

    const shiny = /Shiny:\s*(sim|yes|true|✨)|✨/i.test(raw);
    const notaMatch = raw.match(/Nota da Calculadora:\s*([0-9]+[.,][0-9]+)/i);
    const nota = notaMatch ? Number(notaMatch[1].replace(',', '.')) : null;
    const tmAoe = /TM AoE:\s*(sim|yes|true)/i.test(raw);
    const zMatch = raw.match(/Z-Move:\s*([^\r\n(]+)/i);
    const tmElemental = zMatch && !/nenhum|sem|none/i.test(zMatch[1]) ? zMatch[1].trim() : null;

    const ivs = { hp: 16, atk: 16, def: 16, spAtk: 16, spDef: 16, speed: 16 };
    const refino = { hp: 0, atk: 0, def: 0, spAtk: 0, spDef: 0, speed: 0 };
    let temRefino = false;

    const linhas = raw.split(/\r?\n/);
    let idxRefino = -1;
    let idxIv = -1;
    let idxAtual = -1;

    for (const linha of linhas) {
      if (!linha.trim().startsWith('|')) continue;
      const cells = linha.split('|').slice(1, -1).map((c) => c.trim());
      if (cells.length < 3) continue;

      // Cabeçalho da tabela de stats (detecta dinamicamente se existe coluna Refino antes de IV)
      if (/^stat$/i.test(cells[0]) || cells.some((c) => /^iv\b/i.test(c))) {
        idxRefino = cells.findIndex((c) => /refin/i.test(c));
        idxIv = cells.findIndex((c) => /^iv\b/i.test(c));
        idxAtual = cells.findIndex((c) => /atual|current/i.test(c));
        continue;
      }
      if (/^-+$/.test(cells[0])) continue;

      const statRaw = cells[0].toUpperCase().replace(/\s+/g, '');
      const statKey = statRaw === 'HP' ? 'hp'
        : statRaw === 'ATK' ? 'atk'
          : statRaw === 'DEF' ? 'def'
            : statRaw === 'SP.ATK' || statRaw === 'SPATK' ? 'spAtk'
              : statRaw === 'SP.DEF' || statRaw === 'SPDEF' ? 'spDef'
                : statRaw === 'SPD' ? 'speed'
                  : null;
      if (!statKey) continue;

      const parseNumCel = (txt) => Number(String(txt || '').replace(/^\+/, '').replace(/,/g, ''));

      // Se detectamos pelo cabeçalho os índices exatos, usa direto; caso contrário infere pelo total de colunas
      const colRef = idxRefino >= 0 ? idxRefino : (cells.length >= 5 ? 2 : -1);
      const colIv = idxIv >= 0 ? idxIv : (colRef >= 0 ? 3 : 2);

      if (colRef >= 0 && cells[colRef] !== undefined) {
        const rv = parseNumCel(cells[colRef]);
        if (Number.isFinite(rv) && rv > 0) {
          refino[statKey] = rv;
          temRefino = true;
        }
      }
      if (colIv >= 0 && colIv < cells.length && colIv !== idxAtual) {
        const ivVal = parseNumCel(cells[colIv]);
        if (Number.isFinite(ivVal) && ivVal >= 1 && ivVal <= 32) {
          ivs[statKey] = Math.round(ivVal);
        }
      }
    }

    return {
      speciesId: esp ? esp.id : speciesId,
      nome: esp ? esp.name : nome,
      level,
      potencia,
      quality,
      shiny,
      nota,
      tmElemental,
      tmAoe,
      ivs,
      refino: temRefino ? refino : null,
    };
  }

  const PERFIL_TIME_PADRAO = {
    nick: 'sucodesaco',
    posicao: 601,
    winratePct: 51.6,
    meleeCount: 4,
    objetivo: 'Mega Meta (Ttar / Zard Y / Blast) com Z-Move/AoE para Top 500',
    blastoisePwr1500: 38630,
    timeResumo: 'Shiny Whiscash 1🗡️ | Shiny Infernape 1🗡️ | Shiny Abomasnow 1🗡️ | Shiny Clefable 1🗡️ | Shiny Magnezone 4🏹',
    counters: ['Mega Charizard X (27.0% WR)', 'Mega Charizard Y (36.2% WR)', 'Mega Blastoise (39.7% WR)'],
    tiposJaNoTime: ['WATER', 'GROUND', 'FIRE', 'FIGHTING', 'GRASS', 'ICE', 'FAIRY', 'ELECTRIC', 'STEEL'],
  };

  function analisarParaTime(resumoOuPk, perfilArg, pokedexMap) {
    const perfil = { ...PERFIL_TIME_PADRAO, ...(perfilArg || {}) };
    const resumo = resumoOuPk && resumoOuPk.pwr1500 !== undefined
      ? resumoOuPk
      : resumoFicha(resumoOuPk, pokedexMap);
    const espAtual = pokedexMap?.[resumo.speciesId] || null;
    if (!espAtual) {
      return {
        notaEncaixe: '?',
        veredito: 'Espécie desconhecida',
        pros: [],
        contras: ['Espécie não encontrada na Pokédex local.'],
        pwr1500Final: resumo.pwr1500,
        pwr1500IdealIvs: resumo.pwr1500,
        perdaIvsPct: 0,
      };
    }

    const finalId = Array.isArray(espAtual.evoFinais) && espAtual.evoFinais.length
      ? espAtual.evoFinais[0]
      : espAtual.id;
    const espFinal = pokedexMap?.[finalId] || espAtual;
    const megaId = Array.isArray(espFinal.megaIds) && espFinal.megaIds.length ? espFinal.megaIds[0] : null;
    const espMega = megaId ? pokedexMap?.[megaId] : null;

    const pkBase = {
      speciesId: espFinal.id,
      level: 1500,
      potencia: resumo.potencia,
      quality: resumo.quality,
      shiny: resumo.shiny,
      tmElemental: resumo.tmElemental,
      ivs: resumo.ivs,
      refino: resumo.refino || null,
    };
    const pwr1500Final = calcularPoderPvp(pkBase, espFinal, 1500);
    const st1500Final = calcularStatsNoNivel(pkBase, espFinal, 1500);
    const pwr1500Mega = espMega ? calcularPoderPvp({ ...pkBase, speciesId: espMega.id }, espMega, 1500) : null;

    const move = espFinal.bestMove || { category: 'PHYSICAL', type: espFinal.t1 };
    const statOfensivo = move.category === 'SPECIAL' ? 'spAtk' : 'atk';
    const rotuloStatOfensivo = move.category === 'SPECIAL' ? 'SP.ATK' : 'ATK';
    const ivOfensivo = resumo.ivs[statOfensivo];
    const ivsIdeais = {
      ...resumo.ivs,
      [statOfensivo]: 31,
      def: Math.max(resumo.ivs.def, 20),
      spDef: Math.max(resumo.ivs.spDef, 20),
    };
    const pwr1500IdealIvs = calcularPoderPvp({ ...pkBase, ivs: ivsIdeais }, espFinal, 1500);
    const perdaIvsPct = pwr1500IdealIvs > 0
      ? Math.max(0, Number((((pwr1500IdealIvs - pwr1500Final) / pwr1500IdealIvs) * 100).toFixed(1)))
      : 0;

    const pros = [];
    const contras = [];
    let score = 50;

    // 1. Alcance PvP (destacando quando a pré-evolução é Ranged mas a evolução vira Melee!)
    if (espFinal.alc >= 3) {
      pros.push(`Alcance ${espFinal.alc}🏹 (seguro atrás dos melees)`);
      score += 20;
    } else if (espFinal.alc === 2) {
      pros.push('Alcance 2🏹 (médio alcance)');
      score += 10;
    } else if (espAtual.id !== espFinal.id && espAtual.alc >= 2) {
      contras.push(`${espAtual.name} é ${espAtual.alc}🏹, mas ao evoluir p/ ${espFinal.name} vira 1🗡️ Melee (ficariam ${perfil.meleeCount + 1}/5 melees)`);
      score -= 35;
    } else {
      contras.push(`Melee (1🗡️): com ${perfil.meleeCount} melees já no time, deixa o time todo na linha de frente`);
      score -= 35;
    }

    // 2. Poder PvP vs Blastoise atual
    const refPwr = Number(perfil.blastoisePwr1500) || 38630;
    if (pwr1500Final >= refPwr * 2) {
      pros.push(`PvP Nv 1.500 = ${pwr1500Final.toLocaleString('pt-BR')} (${(pwr1500Final / refPwr).toFixed(1)}× o Blastoise atual)`);
      score += 18;
    } else if (pwr1500Final >= refPwr) {
      pros.push(`PvP Nv 1.500 = ${pwr1500Final.toLocaleString('pt-BR')} (acima do Blastoise atual)`);
      score += 8;
    } else {
      contras.push(`PvP Nv 1.500 = ${pwr1500Final.toLocaleString('pt-BR')} (abaixo do Blastoise atual ${refPwr.toLocaleString('pt-BR')})`);
      score -= 22;
    }

    // 3. Alinhamento IV x Categoria do Golpe + Defesas
    if (ivOfensivo < 10) {
      contras.push(`${rotuloStatOfensivo} IV ${ivOfensivo} em golpe ${move.category} (perde ${perdaIvsPct}% vs IV ideal)`);
      score -= 24;
    } else if (ivOfensivo >= 22) {
      pros.push(`${rotuloStatOfensivo} IV ${ivOfensivo} ótimo para golpe ${move.category}`);
      score += 10;
    }

    if ((espFinal.spDef <= 55 && resumo.ivs.spDef < 12) || resumo.ivs.spDef <= 5) {
      contras.push(`SP.DEF frágil (${st1500Final.spDef} no Nv 1.500, base ${espFinal.spDef} + IV ${resumo.ivs.spDef})`);
      score -= 16;
    }
    if ((espFinal.def <= 65 && resumo.ivs.def < 10) || resumo.ivs.def <= 5) {
      contras.push(`DEF baixa (${st1500Final.def} no Nv 1.500, IV ${resumo.ivs.def})`);
      score -= 12;
    }

    // 4. Matchup específico contra Charizard / Mega Zard X / Garchomp (Tracker!)
    const hitZardY = Math.max(
      efetividadeTipo(move.type, 'FIRE', 'FLYING'),
      efetividadeTipo(espFinal.t1, 'FIRE', 'FLYING'),
      espFinal.t2 ? efetividadeTipo(espFinal.t2, 'FIRE', 'FLYING') : 0,
    );
    const hitZardX = Math.max(
      efetividadeTipo(move.type, 'FIRE', 'DRAGON'),
      efetividadeTipo(espFinal.t1, 'FIRE', 'DRAGON'),
      espFinal.t2 ? efetividadeTipo(espFinal.t2, 'FIRE', 'DRAGON') : 0,
    );
    const takeFire = efetividadeTipo('FIRE', espFinal.t1, espFinal.t2);

    if (hitZardY >= 2 && hitZardX >= 2) {
      pros.push(`Forte contra os 2 Charizards (${hitZardY}× no Zard/Y e ${hitZardX}× no Mega Zard X!)`);
      score += 18;
    } else if (hitZardY >= 2 && hitZardX < 1) {
      contras.push(`Bate ${hitZardY}× no Charizard/Y, mas Mega Charizard X resiste (${hitZardX}×)`);
      score -= 8;
    }
    if (takeFire <= 0.5) {
      pros.push(`Resiste Fogo (${takeFire}×)`);
      score += 6;
    } else if (takeFire >= 2) {
      contras.push(`Toma ${takeFire}× de Fogo`);
      score -= 18;
    } else if ((espFinal.t1 === 'WATER' && espFinal.t2 === 'ICE') || (espFinal.t1 === 'ICE' && espFinal.t2 === 'WATER')) {
      contras.push('ICE anula resistência a Fogo (toma 1× neutro) e já tem Abomasnow ICE');
      score -= 14;
    }

    // 5. Passiva & Qualidade/Potência
    if (espFinal.pasNome) {
      pros.push(`Passiva: ${espFinal.pasNome}`);
      score += 8;
    } else {
      contras.push('Sem passiva PvP');
    }
    if (resumo.shiny) score += 8;
    if (resumo.potencia >= 4) score += 8;
    const limitePrecoAltoOrb = resumo.shiny ? 2500 : 700;
    if (resumo.moeda === 'orb' && resumo.preco >= limitePrecoAltoOrb && score < 65) {
      contras.push(`Preço alto (${resumo.preco} 💎) para os pontos fracos acima`);
      score -= 10;
    }

    const notaEncaixe = score >= 80 ? 'S' : score >= 65 ? 'A' : score >= 45 ? 'B' : score >= 25 ? 'C' : 'D';
    const veredito = score >= 65
      ? 'Bom encaixe para o time!'
      : score >= 45
        ? 'Aceitável só se estiver barato'
        : 'Não encaixa bem no seu time';

    return {
      espAtual,
      espFinal,
      espMega,
      pwr1500Final,
      pwr1500Mega,
      pwr1500IdealIvs,
      perdaIvsPct,
      notaEncaixe,
      score,
      veredito,
      pros,
      contras,
    };
  }

  function gerarPromptEnxuto(resumo, analise, perfilArg, pokedexMap) {
    const perfil = { ...PERFIL_TIME_PADRAO, ...(perfilArg || {}) };
    const a = analise || analisarParaTime(resumo, perfil, pokedexMap);
    const esp = a.espAtual || pokedexMap?.[resumo.speciesId];
    const espF = a.espFinal || esp;
    const precoTxt = resumo.preco > 0
      ? (resumo.moeda === 'orb' ? `💎${resumo.preco}` : `🪙${resumo.preco}`)
      : 'sem preço';
    const evoTxt = espF && esp && espF.id !== esp.id ? `->${espF.name}(${espF.alc}🏹)` : `(${espF?.alc ?? resumo.alc}🏹)`;
    const megaTxt = a.espMega ? `|M:${a.espMega.name}(${a.espMega.alc}🏹,${a.pwr1500Mega})` : '';
    const passTxt = espF?.pasNome || 's/pas';
    const golpeTxt = espF?.bestMove ? `${espF.bestMove.category === 'SPECIAL' ? 'SpA' : 'ATK'}/${espF.bestMove.type}` : '?';
    const alertasTxt = a.contras.length ? a.contras.slice(0, 2).join('; ').slice(0, 110) : 'ok';
    const timeShort = String(perfil.timeResumo || '')
      .replace(/Shiny /g, '✨')
      .replace(/\s*\([^)]+\)/g, '');

    return [
      `Avalie PokeIdle (curto: Compro/Passo+pq):`,
      `TIME(${perfil.nick}#${perfil.posicao},vs ${perfil.counters.join('/')}): ${timeShort} | Meta:${perfil.objetivo}`,
      `CAND:${resumo.nome}${evoTxt} ${resumo.shiny ? '✨' : ''}P${resumo.potencia} Q${resumo.quality.toFixed(2)} Nv${resumo.level} ${precoTxt} ${passTxt} ${golpeTxt}${megaTxt}`,
      `IV(${resumo.ivSum}):${resumo.ivs.hp}/${resumo.ivs.atk}/${resumo.ivs.def}/${resumo.ivs.spAtk}/${resumo.ivs.spDef}/${resumo.ivs.speed} PvP1500=${a.pwr1500Final}(ideal=${a.pwr1500IdealIvs},Blast=${perfil.blastoisePwr1500})`,
      `REGRAS: Stat=(base+2IV)*(nv/100)*Q^exp*pot*shiny; Nv>150^0.45; SpA/ATK=golpe.`,
      `LOCAL(${a.notaEncaixe}): ${alertasTxt}`,
    ].join('\n');
  }

  const PRESETS_PADRAO = [
    {
      id: 'preset-lista-pvp-alvos',
      nome: 'Lista PvP Prioritária ✨ (Ttar · Zard Y · Blast · Meganium)',
      ativa: true,
      especies: 'mega tyranitar, mega charizard y, mega blastoise, mega meganium',
      apenasShiny: true,
      apenasMega: true,
      apenasZMove: false,
      apenasAoe: false,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 1,
      potMin: 1,
      qualMin: 1.1,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 21000,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-radar-mega-meta',
      nome: 'Mega Meta S+/S/A ✨ (Ttar · Zard Y · Blast · Meganium)',
      ativa: true,
      especies: 'mega tyranitar, mega charizard y, mega blastoise, mega meganium, mega swampert, mega garchomp, mega gyarados, mega dragonite, mega venusaur',
      apenasShiny: true,
      apenasMega: true,
      apenasZMove: false,
      apenasAoe: false,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 1,
      potMin: 1,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 15000,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-radar-zmove-aoe',
      nome: 'Carry Shiny c/ ⚡ Z-Move (<= 16.000 💎)',
      ativa: true,
      especies: '',
      apenasShiny: true,
      apenasMega: false,
      apenasZMove: true,
      apenasAoe: false,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 1,
      potMin: 1,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 16000,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-ranged-anti-zard',
      nome: 'Backline 3🏹+ ✨ Shiny (Top 500)',
      ativa: true,
      especies: 'omastar, omanyte, clawitzer, clauncher, gorebyss, clamperl, starmie, staryu, slowking, golduck, psyduck, wash rotom, pelipper, jynx, smoochum, psy jynx, porygon-z, porygon, porygon2, alakazam, kadabra, abra, ampharos, mareep, manectric, electrike, gengar, haunter, gastly, houndoom, houndour',
      apenasShiny: true,
      apenasMega: false,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 2,
      potMin: 1,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 4000,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-ranged-p4p5',
      nome: 'Backline 3🏹+ P4/P5 (Troca Blastoise)',
      ativa: true,
      especies: 'omastar, omanyte, clawitzer, clauncher, gorebyss, clamperl, starmie, staryu, slowking, golduck, psyduck, wash rotom, jynx, smoochum, psy jynx, porygon-z, porygon, porygon2, alakazam, kadabra, abra, gengar, haunter, gastly, houndoom, manectric',
      apenasShiny: false,
      apenasMega: false,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 2,
      potMin: 4,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 1800,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-mega-top500',
      nome: 'Mega Pronto Top 500 (<= 3.000 💎)',
      ativa: true,
      especies: 'mega venusaur, mega blastoise, mega alakazam, mega charizard y, mega ampharos, mega gengar, mega houndoom, mega steelix, mega tyranitar, mega garchomp, mega scizor, mega aggron, mega gyarados, mega salamence',
      apenasShiny: false,
      apenasMega: true,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 1,
      potMin: 2,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 3000,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-tank-passiva',
      nome: 'Tank / Passiva PvP (Troca Wormadam)',
      ativa: true,
      especies: 'bastiodon, golem, omastar, clawitzer, gorebyss, psy jynx, jynx, slowking, golduck, whiscash, revavroom, vileplume',
      apenasShiny: false,
      apenasMega: false,
      apenasComPassiva: true,
      semOutland: false,
      alcMin: 1,
      potMin: 4,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 2500,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-pechincha-shiny',
      nome: 'Snipe Shiny Abaixo do Piso (<= 850 💎)',
      ativa: true,
      especies: '',
      apenasShiny: true,
      apenasMega: false,
      apenasComPassiva: false,
      semOutland: true,
      alcMin: 1,
      potMin: 1,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 850,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-outland-conta2',
      nome: 'Outland P4/P5 (<= 500 💎 / 350M 🪙)',
      ativa: false,
      especies: 'rhyperior, rhydon, kingler, gyarados, golem',
      apenasShiny: false,
      apenasMega: false,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 1,
      potMin: 4,
      qualMin: 1.2,
      nvMax: 1526,
      moeda: 'todas',
      precoMaxOrb: 500,
      precoMaxGold: 350000000,
      buscaServidor: 'rhyperior',
      ordemServidor: 'baratos',
    },
  ];

  return {
    nivelPvp,
    descontoSpeedPct,
    calcularStatsNoNivel,
    calcularPoderPvp,
    calcularPoderPvpDetalhado,
    calcularAtkOutland,
    xpTotalParaNivel,
    nivelParaXpTotal,
    parseTaxaXp,
    calcularXpHRecente,
    calcularTempoParaNivelXp,
    listarDestinosEvolucao,
    calcularCustoPedrasEvolucao,
    simularEvolucaoPvp,
    resumoFicha,
    compararFichas,
    efetividadeTipo,
    parseFichaTexto,
    analisarParaTime,
    gerarPromptEnxuto,
    PERFIL_TIME_PADRAO,
    anuncioBateRegra,
    avaliarAnuncio,
    filtrarLinhasMercadoAbertas,
    PRESETS_PADRAO,
  };
}));
