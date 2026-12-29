(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PokeIdlePvpOptimizer = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TOP200_URL = 'https://iampiscis.github.io/pokepocketferramentas/posicionamento/posicionamento.json';
  const TIER_URL = 'https://iampiscis.github.io/pokepocketferramentas/tier/tier.json';

  const FILEIRAS = Object.freeze([
    Object.freeze({ fileira: 0, cy: 13, de: 12, ate: 17, label: 'Frente' }),
    Object.freeze({ fileira: 1, cy: 14, de: 11, ate: 18, label: 'Meio-Frente' }),
    Object.freeze({ fileira: 2, cy: 15, de: 11, ate: 18, label: 'Meio' }),
    Object.freeze({ fileira: 3, cy: 16, de: 13, ate: 16, label: 'Fundo' }),
    Object.freeze({ fileira: 4, cy: 17, de: 13, ate: 16, label: 'Recuado' }),
  ]);

  const CASAS_TABULEIRO = Object.freeze((() => {
    const list = [];
    FILEIRAS.forEach((f) => {
      for (let cx = f.de; cx <= f.ate; cx++) {
        list.push(Object.freeze({
          casa: list.length,
          fileira: f.fileira,
          coluna: cx - f.de,
          cx,
          cy: f.cy,
          zona: f.fileira === 0 ? 'frente' : (f.fileira <= 2 ? 'meio' : 'fundo'),
        }));
      }
    });
    return list;
  })());

  const TOTAL_CASAS = CASAS_TABULEIRO.length; // 30

  const F0 = [2, 3, 1, 4, 0, 5];
  const F1 = [9, 10, 8, 11, 7, 12, 6, 13];
  const F2_MIOLO = [17, 18, 16, 19];
  const F2_LADOS = [15, 20];
  const F2_PONTAS = [14, 21];
  const F2 = [...F2_MIOLO, ...F2_LADOS, ...F2_PONTAS];
  const F3 = [23, 24, 22, 25];
  const F4 = [27, 28, 26, 29];

  const PRIORIDADE_POR_ALCANCE = Object.freeze({
    1: Object.freeze([...F0, ...F1, ...F2, ...F3, ...F4]),
    2: Object.freeze([...F1, ...F2, ...F0, ...F3, ...F4]),
    3: Object.freeze([...F2_MIOLO, ...F3, ...F2_LADOS, ...F4, ...F2_PONTAS, ...F1, ...F0]),
    4: Object.freeze([...F3, ...F2, ...F4, ...F1, ...F0]),
  });

  const DEFAULT_AGENT_CONFIG = Object.freeze({
    enabled: false,
    autoApply: false,
    goalRank: 500,
    minMatchesBeforeSwitch: 3,
    lossStreakTrigger: 2,
    earlyAbortZeroDmgCount: 2,
    saveCooldownSec: 20,
    top200RefreshHours: 6,
    aiProvider: 'local', // 'local' | 'ollama' | 'claude' | 'codex' | 'gemini'
    aiModel: '',
    aiMode: 'api', // 'api' | 'cli'
    aiTrigger: 'manual', // 'manual' | 'loss_streak' | 'every_n'
    aiEveryNMatches: 10,
    aiMaxCallsPerDay: 5,
    aiMaxTokensPerDay: 25000,
    aiMinIntervalMin: 30,
    ollamaUrl: 'http://127.0.0.1:11434',
  });

  function normalizarConfigAgente(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    const providers = new Set(['local', 'ollama', 'claude', 'codex', 'gemini']);
    const triggers = new Set(['manual', 'loss_streak', 'every_n']);
    const provider = providers.has(String(s.aiProvider || '').toLowerCase())
      ? String(s.aiProvider).toLowerCase()
      : DEFAULT_AGENT_CONFIG.aiProvider;
    const trigger = triggers.has(String(s.aiTrigger || '').toLowerCase())
      ? String(s.aiTrigger).toLowerCase()
      : DEFAULT_AGENT_CONFIG.aiTrigger;
    return {
      enabled: !!s.enabled,
      autoApply: !!s.autoApply,
      goalRank: clampInt(s.goalRank, 1, 5000, DEFAULT_AGENT_CONFIG.goalRank),
      minMatchesBeforeSwitch: clampInt(s.minMatchesBeforeSwitch, 1, 20, DEFAULT_AGENT_CONFIG.minMatchesBeforeSwitch),
      lossStreakTrigger: clampInt(s.lossStreakTrigger, 1, 10, DEFAULT_AGENT_CONFIG.lossStreakTrigger),
      earlyAbortZeroDmgCount: clampInt(s.earlyAbortZeroDmgCount, 1, 10, DEFAULT_AGENT_CONFIG.earlyAbortZeroDmgCount),
      saveCooldownSec: clampInt(s.saveCooldownSec, 5, 300, DEFAULT_AGENT_CONFIG.saveCooldownSec),
      top200RefreshHours: clampInt(s.top200RefreshHours, 1, 48, DEFAULT_AGENT_CONFIG.top200RefreshHours),
      aiProvider: provider,
      aiModel: String(s.aiModel || '').trim().slice(0, 80),
      aiMode: s.aiMode === 'cli' ? 'cli' : 'api',
      aiTrigger: trigger,
      aiEveryNMatches: clampInt(s.aiEveryNMatches, 3, 100, DEFAULT_AGENT_CONFIG.aiEveryNMatches),
      aiMaxCallsPerDay: clampInt(s.aiMaxCallsPerDay, 0, 50, DEFAULT_AGENT_CONFIG.aiMaxCallsPerDay),
      aiMaxTokensPerDay: clampInt(s.aiMaxTokensPerDay, 0, 1000000, DEFAULT_AGENT_CONFIG.aiMaxTokensPerDay),
      aiMinIntervalMin: clampInt(s.aiMinIntervalMin, 5, 1440, DEFAULT_AGENT_CONFIG.aiMinIntervalMin),
      ollamaUrl: String(s.ollamaUrl || DEFAULT_AGENT_CONFIG.ollamaUrl).trim().replace(/\/+$/, ''),
    };
  }

  function clampInt(val, min, max, fallback) {
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function casaValida(v) {
    if (typeof v === 'string' && v.trim() !== '') v = Number(v);
    return Number.isInteger(v) && v >= 0 && v < TOTAL_CASAS ? v : null;
  }

  function alcanceNormalizado(alc) {
    const n = Math.floor(Number(alc) || 1);
    return Math.max(1, Math.min(4, n));
  }

  function familiaSpeciesId(speciesId) {
    const id = Number(speciesId) || 0;
    // Megas X/Z (9000+), Galar/Hisui (5000+), Alola (4000+) e Megas padrão (3000+)
    if (id >= 9000 && id < 10000) return id - 9000;
    if (id >= 5000 && id < 6000) return id - 5000;
    if (id >= 4000 && id < 5000) return id - 4000;
    if (id >= 3000 && id < 4000) return id - 3000;
    return id;
  }

  function espelharCasaHorizontal(casa) {
    const c = casaValida(casa);
    if (c == null) return null;
    const cell = CASAS_TABULEIRO[c];
    const mirrorCx = 29 - cell.cx;
    const found = CASAS_TABULEIRO.find((x) => x.cy === cell.cy && x.cx === mirrorCx);
    return found ? found.casa : c;
  }

  function espelharFormacaoHorizontal(teamMembers = [], casasMap = {}) {
    const norm = normalizarCasasParaTime(teamMembers, casasMap);
    const mirrored = {};
    for (const m of (Array.isArray(teamMembers) ? teamMembers.slice(0, 5) : [])) {
      const key = String(m.id);
      const mc = espelharCasaHorizontal(norm[key]);
      if (mc != null) mirrored[key] = mc;
    }
    return normalizarCasasParaTime(teamMembers, mirrored);
  }

  function assinaturaTime(teamMembers = []) {
    return (Array.isArray(teamMembers) ? teamMembers : [])
      .map((m) => `${String(m.id)}:${Number(m.speciesId) || 0}`)
      .sort()
      .join('|');
  }

  function assinaturaCasas(teamMembers = [], casasMap = {}) {
    return (Array.isArray(teamMembers) ? teamMembers : [])
      .map((m) => `${Number(m.speciesId) || 0}@${casaValida(casasMap?.[String(m.id)]) ?? '?'}`)
      .sort()
      .join('|');
  }

  /**
   * Garante um mapa de casas válido (0..29, sem duplicatas) apenas para os pokemonIds fornecidos.
   * Nunca altera ou adiciona IDs fora do time atual.
   */
  function normalizarCasasParaTime(teamMembers = [], candidateCasas = {}) {
    const out = {};
    const used = new Set();
    const list = Array.isArray(teamMembers) ? teamMembers.slice(0, 5) : [];

    for (const m of list) {
      const key = String(m.id);
      const c = casaValida(candidateCasas?.[key]);
      if (c != null && !used.has(c)) {
        out[key] = c;
        used.add(c);
      }
    }

    for (const m of list) {
      const key = String(m.id);
      if (out[key] != null) continue;
      const alc = alcanceNormalizado(m.alc);
      const pref = PRIORIDADE_POR_ALCANCE[alc] || PRIORIDADE_POR_ALCANCE[1];
      const free = pref.find((c) => !used.has(c));
      if (free != null) {
        out[key] = free;
        used.add(free);
      }
    }
    return out;
  }

  function validarListaCasasStrict(teamMembers = [], rawCasas) {
    const list = Array.isArray(teamMembers) ? teamMembers.slice(0, 5) : [];
    if (!list.length) return { ok: false, error: 'Time PvP vazio.' };

    const map = {};
    if (Array.isArray(rawCasas)) {
      if (rawCasas.length !== list.length) {
        return { ok: false, error: `Esperadas ${list.length} casas, recebidas ${rawCasas.length}.` };
      }
      for (let i = 0; i < list.length; i++) {
        map[String(list[i].id)] = rawCasas[i];
      }
    } else if (rawCasas && typeof rawCasas === 'object') {
      for (const m of list) {
        const key = String(m.id);
        map[key] = rawCasas[key];
      }
    } else {
      return { ok: false, error: 'Formato de casas inválido.' };
    }

    const used = new Set();
    const clean = {};
    for (const m of list) {
      const key = String(m.id);
      const c = casaValida(map[key]);
      if (c == null) return { ok: false, error: `Casa inválida para ${m.nome || key}.` };
      if (used.has(c)) return { ok: false, error: `Casa duplicada (${c}).` };
      used.add(c);
      clean[key] = c;
    }
    return { ok: true, casas: clean };
  }

  function distanciaManhattanCasas(c1, c2) {
    const a = CASAS_TABULEIRO[casaValida(c1)];
    const b = CASAS_TABULEIRO[casaValida(c2)];
    if (!a || !b) return 99;
    return Math.abs(a.cx - b.cx) + Math.abs(a.cy - b.cy);
  }

  /**
   * Resolve os 5 membros do time PvP combinando pvpTime IDs, inventário e pokedex.
   */
  function resolverMembrosTime(pvpIds = [], pokemons = [], pokedexMap = {}, currentCasas = {}) {
    const invById = new Map((Array.isArray(pokemons) ? pokemons : []).map((p) => [String(p.id), p]));
    const members = [];
    for (let i = 0; i < Math.min(5, pvpIds.length); i++) {
      const rawId = pvpIds[i];
      const idStr = String(rawId);
      const pk = invById.get(idStr) || {};
      const spId = Number(pk.speciesId) || 0;
      const esp = spId ? (pokedexMap?.[String(spId)] || pokedexMap?.[spId] || null) : null;
      const alc = alcanceNormalizado(esp?.alc ?? pk.alc ?? 1);
      members.push({
        slot: i,
        id: pk.id != null ? pk.id : rawId,
        idStr,
        speciesId: spId,
        familyId: familiaSpeciesId(spId),
        nome: pk.nome || esp?.name || `Poke #${idStr}`,
        shiny: !!pk.shiny,
        level: Number(pk.level) || 0,
        potencia: Number(pk.potencia) || 1,
        quality: Number(pk.quality) || 1,
        ivs: pk.ivs || null,
        iv: pk.iv ?? null,
        ivSum: pk.ivSum ?? null,
        refino: pk.refino || null,
        tmElemental: pk.tmElemental || null,
        tmAoe: !!pk.tmAoe,
        alc,
        t1: esp?.t1 || null,
        t2: esp?.t2 || null,
        pasNome: esp?.pasNome || null,
        casa: casaValida(currentCasas?.[idStr]),
      });
    }
    return members;
  }

  /**
   * Extrai estatísticas do Top 200 (posicionamento.json) sem gastar tokens.
   */
  function analisarMetaTop200(top200Data, tierData = null) {
    const jogadores = Array.isArray(top200Data?.jogadores) ? top200Data.jogadores : [];
    const outros = Array.isArray(top200Data?.outros) ? top200Data.outros : [];
    const todas = [...jogadores, ...outros].filter((j) => Array.isArray(j?.pks) && j.pks.length);

    const tierBySpecies = new Map();
    const dia = tierData?.janelas?.dia;
    if (dia) {
      for (const g of dia.tiers || []) {
        for (const it of g.itens || []) tierBySpecies.set(Number(it.speciesId), g.tier);
      }
      for (const it of dia.foraDoMeta || []) {
        if (!tierBySpecies.has(Number(it.speciesId)) && it.tier) tierBySpecies.set(Number(it.speciesId), it.tier);
      }
    }

    const bySpecies = new Map();
    const byFamily = new Map();
    const byRange = { 1: new Map(), 2: new Map(), 3: new Map(), 4: new Map() };
    const formations = [];

    for (const j of todas) {
      const pos = Number(j.pos) || 250;
      const games = (Number(j.vitorias) || 0) + (Number(j.derrotas) || 0);
      const wr = games > 0 ? (Number(j.vitorias) || 0) / games : 0.5;
      const rankWeight = Math.max(0.25, (230 - Math.min(220, pos)) / 200) * (0.7 + wr);

      const pks = j.pks.slice(0, 5).map((p) => ({
        speciesId: Number(p.speciesId) || 0,
        familyId: familiaSpeciesId(p.speciesId),
        nome: String(p.nome || ''),
        casa: casaValida(p.casa),
        alcance: alcanceNormalizado(p.alcance),
        tier: tierBySpecies.get(Number(p.speciesId)) || null,
      })).filter((p) => p.casa != null);

      if (pks.length) {
        formations.push({
          nick: String(j.nick || ''),
          pos,
          pontos: Number(j.pontos) || 0,
          wr: Number(wr.toFixed(3)),
          weight: rankWeight,
          rangeSig: pks.map((p) => p.alcance).sort((a, b) => a - b).join(','),
          pks,
        });
      }

      for (const p of pks) {
        addWeight(bySpecies, p.speciesId, p.casa, rankWeight);
        addWeight(byFamily, p.familyId, p.casa, rankWeight);
        addWeight(byRange[p.alcance], 'all', p.casa, rankWeight);
      }
    }

    formations.sort((a, b) => a.pos - b.pos);

    return {
      totalFormacoes: formations.length,
      semana: top200Data?.semana || null,
      geradoEm: top200Data?.geradoEm || null,
      bySpecies,
      byFamily,
      byRange,
      formations,
      tierBySpecies,
    };
  }

  function addWeight(map, key, casa, weight) {
    if (casa == null) return;
    let bucket = map.get(key);
    if (!bucket) {
      bucket = new Map();
      map.set(key, bucket);
    }
    bucket.set(casa, (bucket.get(casa) || 0) + weight);
  }

  function topCasasDeBucket(bucket, limit = 6) {
    if (!bucket) return [];
    let total = 0;
    for (const v of bucket.values()) total += v;
    if (total <= 0) return [];
    return [...bucket.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([casa, score]) => ({
        casa: Number(casa),
        score: Number(score.toFixed(2)),
        pct: Math.max(1, Math.round((score / total) * 100)),
      }));
  }

  function calcularHeatmapTop200(member, metaIndex) {
    const heat = new Array(TOTAL_CASAS).fill(0);
    if (!metaIndex || !metaIndex.totalFormacoes) {
      return { heat, source: 'none', sourceLabel: 'Top 200 não carregado' };
    }
    if (!member) {
      for (let alc = 1; alc <= 4; alc++) {
        const b = metaIndex.byRange?.[alc]?.get('all');
        if (!b) continue;
        for (const [casa, w] of b.entries()) {
          if (casa >= 0 && casa < TOTAL_CASAS) heat[casa] += w;
        }
      }
      const maxW = Math.max(...heat, 0.001);
      return {
        heat: heat.map((v) => Math.round((v / maxW) * 100)),
        source: 'global',
        sourceLabel: `Densidade geral (${metaIndex.totalFormacoes} times Top 200)`,
      };
    }

    const exactB = metaIndex.bySpecies?.get(member.speciesId);
    const famB = metaIndex.byFamily?.get(member.familyId || familiaSpeciesId(member.speciesId));
    const rangeB = metaIndex.byRange?.[alcanceNormalizado(member.alc)]?.get('all');

    let source = 'range';
    let sourceLabel = `Perfil Alcance ${member.alc} no Top 200`;
    if (exactB && exactB.size > 0) {
      source = 'species';
      sourceLabel = `${member.nome} exato no Top 200`;
    } else if (famB && famB.size > 0) {
      source = 'family';
      sourceLabel = `Família / Mega de ${member.nome} no Top 200`;
    }

    for (let c = 0; c < TOTAL_CASAS; c++) {
      if (member.alc >= 3 && c <= 13) continue;
      const wExact = exactB?.get(c) || 0;
      const wFam = famB?.get(c) || 0;
      const wRange = rangeB?.get(c) || 0;
      heat[c] = wExact * 3.2 + wFam * 1.8 + wRange * (wExact || wFam ? 0.25 : 1.0);
    }
    const maxW = Math.max(...heat, 0.001);
    return {
      heat: heat.map((v) => Math.round((v / maxW) * 100)),
      source,
      sourceLabel,
    };
  }

  function preferenciaCasasParaMembro(member, metaIndex) {
    const exact = topCasasDeBucket(metaIndex?.bySpecies?.get(member.speciesId), 10);
    const fam = topCasasDeBucket(metaIndex?.byFamily?.get(member.familyId || familiaSpeciesId(member.speciesId)), 10);
    const byRange = topCasasDeBucket(metaIndex?.byRange?.[member.alc]?.get('all'), 12);

    const scoreMap = new Map();
    exact.forEach((x) => scoreMap.set(x.casa, (scoreMap.get(x.casa) || 0) + x.score * 3.0));
    fam.forEach((x) => scoreMap.set(x.casa, (scoreMap.get(x.casa) || 0) + x.score * 1.6));
    byRange.forEach((x) => scoreMap.set(x.casa, (scoreMap.get(x.casa) || 0) + x.score * 0.45));

    const ranked = [...scoreMap.entries()]
      .filter(([casa]) => !(member.alc >= 3 && Number(casa) <= 13))
      .sort((a, b) => b[1] - a[1])
      .map(([casa, score]) => ({ casa: Number(casa), score: Number(score.toFixed(2)) }));

    const fallbackOrder = PRIORIDADE_POR_ALCANCE[member.alc] || PRIORIDADE_POR_ALCANCE[1];
    const ordered = [...ranked.map((r) => r.casa)];
    for (const c of fallbackOrder) {
      if (!ordered.includes(c)) ordered.push(c);
    }
    const exactFiltered = exact.filter((x) => !(member.alc >= 3 && x.casa <= 13)).slice(0, 4);
    const famFiltered = fam.filter((x) => !(member.alc >= 3 && x.casa <= 13)).slice(0, 4);
    const rangeFiltered = byRange.filter((x) => !(member.alc >= 3 && x.casa <= 13)).slice(0, 4);
    const bestHints = exactFiltered.length ? exactFiltered : (famFiltered.length ? famFiltered : rangeFiltered);
    const hintSource = exactFiltered.length ? 'species' : (famFiltered.length ? 'family' : 'range');

    return {
      ranked,
      ordered,
      exactTop: exactFiltered,
      familyTop: famFiltered,
      rangeTop: rangeFiltered,
      bestHints,
      hintSource,
    };
  }

  function atribuirSemConflito(members, rankedListsByMember) {
    const out = {};
    const used = new Set();
    // Aloca primeiro quem tem menos flexibilidade (alcance 1 e maior peso no meta)
    const order = [...members].sort((a, b) => (a.alc - b.alc) || (a.slot - b.slot));
    for (const m of order) {
      const prefs = rankedListsByMember.get(m.idStr) || PRIORIDADE_POR_ALCANCE[m.alc] || PRIORIDADE_POR_ALCANCE[1];
      const chosen = prefs.find((c) => !used.has(c));
      if (chosen != null) {
        out[m.idStr] = chosen;
        used.add(chosen);
      }
    }
    return normalizarCasasParaTime(members, out);
  }

  /**
   * Gera formações candidatas determinísticas (0 tokens) baseadas no Top 200 e telemetria real.
   */
  function gerarFormacoesCandidatas({ members = [], metaIndex = null, telemetryBySpecies = {}, currentCasas = {} }) {
    if (!members.length) return [];
    const candidates = [];
    const seenSigs = new Set();

    const addCandidate = (id, name, source, casasRaw, rationale) => {
      const casas = normalizarCasasParaTime(members, casasRaw);
      const sig = assinaturaCasas(members, casas);
      if (seenSigs.has(sig)) return;
      seenSigs.add(sig);
      candidates.push({ id, name, source, casas, sig, rationale });
    };

    // 1. Consenso por espécie/família no Top 200
    if (metaIndex && metaIndex.totalFormacoes > 0) {
      const prefMap = new Map();
      for (const m of members) {
        prefMap.set(m.idStr, preferenciaCasasParaMembro(m, metaIndex).ordered);
      }
      addCandidate(
        'top200-consensus',
        'Consenso Top 200 (Espécie + Alcance)',
        'top200-consensus',
        atribuirSemConflito(members, prefMap),
        'Casas mais usadas pelo Top 200 para suas espécies/famílias.',
      );

      // 2. Clonar as top 2 formações de jogadores do Top 200 com perfil de alcance mais próximo
      const myRanges = members.map((m) => m.alc).sort((a, b) => a - b);
      const scoredTemplates = metaIndex.formations
        .filter((f) => f.pks.length === members.length)
        .map((f) => {
          const fRanges = f.pks.map((p) => p.alcance).sort((a, b) => a - b);
          let rangeDiff = 0;
          for (let i = 0; i < myRanges.length; i++) rangeDiff += Math.abs(myRanges[i] - fRanges[i]);
          const famOverlap = f.pks.filter((p) => members.some((m) => m.familyId === p.familyId)).length;
          const score = famOverlap * 4 - rangeDiff * 3 + Math.max(0, (200 - f.pos) / 100) + f.wr * 2;
          return { f, score };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);

      scoredTemplates.forEach(({ f }, idx) => {
        const mapped = mapearTemplateParaTime(members, f.pks);
        addCandidate(
          `top200-clone-${idx + 1}`,
          `Espelho Top #${f.pos} (${f.nick})`,
          'top200-template',
          mapped,
          `Adaptado da formação real de ${f.nick} (#${f.pos}, ${Math.round(f.wr * 100)}% WR).`,
        );
      });
    }

    // 3. Pinça Flanco Esquerdo (padrão validado 60% WR · 34V-23D) + Espelho Direito Anti-Snipe
    const antiAoe = gerarVarianteAntiAoe(members, metaIndex);
    addCandidate(
      'pinca-flanco-esq',
      'Pinça Flanco Esquerdo (Padrão 60% WR)',
      'heuristic-anti-aoe',
      antiAoe,
      'Padrão validado em 60% WR: divide os melees nos flancos F0/F1 (0, 5 e 6) e protege alc=2 em F2 (15 e 20).',
    );
    addCandidate(
      'pinca-flanco-dir',
      'Pinça Flanco Direito (Espelho 60% WR)',
      'heuristic-mirror-60',
      espelharFormacaoHorizontal(members, antiAoe),
      'Espelho simétrico da formação de 60% WR — ideal p/ substituir slot fraco no Rodízio e evitar counter fixo.',
    );

    // 4. Pinça Diagonal Assimétrica (0 vizinhos colados + 3 melees ativos em F0/F1)
    const pincaDiag = gerarVariantePincaAssimetrica(members, telemetryBySpecies, false);
    addCandidate(
      'pinca-assimetrica-a',
      'Pinça Diagonal Assimétrica',
      'heuristic-pincer-asym',
      pincaDiag,
      'Mantém linha de frente ativa em F0/F1 sem nenhum par colado (nem diagonal 1,5 entre os tanks) e carries em F2.',
    );
    addCandidate(
      'pinca-assimetrica-b',
      'Pinça Diagonal Invertida',
      'heuristic-pincer-asym-b',
      espelharFormacaoHorizontal(members, pincaDiag),
      'Variação invertida da Pinça Diagonal para alternar ângulos de entrada no Rodízio Winrate.',
    );

    // 5. Tridente Âncora Central F1 + Flancos Abertos F0
    const tridente = gerarVarianteTridenteAncora(members, telemetryBySpecies);
    addCandidate(
      'tridente-ancora-f1',
      'Tridente Âncora F1 + Pontas F0',
      'heuristic-trident',
      tridente,
      'Tank âncora puxa foco no miolo F1 (diag 1,5) enquanto os 2 carries melee entram livres pelas pontas 0 e 5.',
    );

    // 6. Pinça Cruzada (inverte os carries entre esquerda/direita)
    const pincaSwap = gerarVariantePincaAssimetrica(members, telemetryBySpecies, true);
    addCandidate(
      'pinca-cruzada',
      'Pinça Cruzada Anti-Counter',
      'heuristic-pincer-swap',
      pincaSwap,
      'Troca o lado dos carries principais mantendo a frente dupla ativa e alc>=2 seguros em F2.',
    );

    // 7. Padrão clássico equilibrado por alcance
    const classic = {};
    const classicOrder = new Map();
    for (const m of members) classicOrder.set(m.idStr, PRIORIDADE_POR_ALCANCE[m.alc] || PRIORIDADE_POR_ALCANCE[1]);
    Object.assign(classic, atribuirSemConflito(members, classicOrder));
    addCandidate(
      'alcance-padrao',
      'Padrão por Alcance',
      'heuristic-default',
      classic,
      'Distribuição clássica por fileira ideal de alcance (1=F0, 2=F1/F2, 3=F2/F3, 4=F3).',
    );

    return candidates;
  }

  function mapearTemplateParaTime(members, templatePks) {
    const remaining = [...templatePks];
    const usedCasas = new Set();
    const out = {};

    // Primeiro casa exata por espécie/família (sem jogar alc>=3 na frente), depois por menor distância de alcance
    const orderedMembers = [...members].sort((a, b) => (b.alc - a.alc) || (a.slot - b.slot));
    const unmatched = [];
    for (const m of orderedMembers) {
      const idx = remaining.findIndex((t) =>
        t.familyId === m.familyId &&
        !usedCasas.has(t.casa) &&
        !(m.alc >= 3 && t.casa <= 13)
      );
      if (idx >= 0) {
        const chosen = remaining.splice(idx, 1)[0];
        out[m.idStr] = chosen.casa;
        usedCasas.add(chosen.casa);
      } else {
        unmatched.push(m);
      }
    }
    for (const m of unmatched) {
      remaining.sort((a, b) => Math.abs(a.alcance - m.alc) - Math.abs(b.alcance - m.alc));
      const next = remaining.find((t) => !usedCasas.has(t.casa) && !(m.alc >= 3 && t.casa <= 13));
      if (next) {
        out[m.idStr] = next.casa;
        usedCasas.add(next.casa);
      }
    }
    return normalizarCasasParaTime(members, out);
  }

  function gerarVarianteAntiAoe(members, metaIndex) {
    const out = {};
    const used = new Set();
    const melees = members.filter((m) => m.alc === 1);
    const mids = members.filter((m) => m.alc === 2);
    const rangeds = members.filter((m) => m.alc >= 3);

    const meleeSlots = melees.length >= 2 ? [0, 5, 6, 13, 1, 4] : [1, 4, 0, 5, 2, 3];
    const midSlots = [7, 12, 15, 20, 8, 11];
    const rangedSlots = [22, 25, 27, 28, 15, 20, 23, 24];

    const pick = (m, slots) => {
      const metaPrefs = metaIndex ? preferenciaCasasParaMembro(m, metaIndex).exactTop.map((x) => x.casa) : [];
      const merged = [...slots, ...metaPrefs, ...(PRIORIDADE_POR_ALCANCE[m.alc] || [])];
      const free = merged.find((c) => !used.has(c) && !temVizinhoAdjacente(c, used));
      const fallback = merged.find((c) => !used.has(c));
      const chosen = free != null ? free : fallback;
      if (chosen != null) {
        out[m.idStr] = chosen;
        used.add(chosen);
      }
    };

    melees.forEach((m) => pick(m, meleeSlots));
    mids.forEach((m) => pick(m, midSlots));
    rangeds.forEach((m) => pick(m, rangedSlots));
    return normalizarCasasParaTime(members, out);
  }

  function temVizinhoAdjacente(casa, usedSet) {
    for (const u of usedSet) {
      if (distanciaManhattanCasas(casa, u) <= 1) return true;
    }
    return false;
  }

  function contarParesAdjacentes(members = [], casas = {}) {
    const coords = members.map((m) => casaValida(casas?.[m.idStr])).filter((c) => c != null);
    let pairs = 0;
    for (let i = 0; i < coords.length; i++) {
      for (let j = i + 1; j < coords.length; j++) {
        if (distanciaManhattanCasas(coords[i], coords[j]) <= 1) pairs++;
      }
    }
    return pairs;
  }

  function avaliarQualidadeLayout(members = [], casas = {}) {
    const adjPairs = contarParesAdjacentes(members, casas);
    let rangedInFront = 0;
    for (const m of members) {
      const c = casaValida(casas?.[m.idStr]);
      if (c != null && m.alc >= 3 && c <= 13) rangedInFront++;
    }
    return { adjPairs, rangedInFront };
  }

  function gerarVariantePincaAssimetrica(members, telemetryBySpecies = {}, swapSides = false) {
    const out = {};
    const used = new Set();
    const rangeds = members.filter((m) => m.alc >= 3);
    const mids = members.filter((m) => m.alc === 2);
    const melees = members.filter((m) => m.alc === 1);

    // Ordena melees por dano médio p/ dar flancos desobstruídos aos maiores carries
    const sortedMelees = [...melees].sort((a, b) => {
      const ta = telemetryBySpecies[String(a.speciesId)] || telemetryBySpecies[a.nome];
      const tb = telemetryBySpecies[String(b.speciesId)] || telemetryBySpecies[b.nome];
      const da = ta && ta.entries > 0 ? ta.dmgSum / ta.entries : 40000;
      const db = tb && tb.entries > 0 ? tb.dmgSum / tb.entries : 40000;
      return swapSides ? (da - db) : (db - da);
    });

    const meleeSlots = swapSides
      ? [[4, 5, 12], [1, 0, 7], [6, 13, 10], [13, 6, 9]]
      : [[1, 0, 7], [4, 5, 12], [13, 6, 10], [6, 13, 9]];

    sortedMelees.forEach((m, idx) => {
      const pool = meleeSlots[idx] || [0, 5, 6, 13];
      const chosen = pool.find((c) => !used.has(c) && !temVizinhoAdjacente(c, used))
        ?? pool.find((c) => !used.has(c));
      if (chosen != null) {
        out[m.idStr] = chosen;
        used.add(chosen);
      }
    });

    const midPool = swapSides ? [20, 15, 19, 16, 21, 14] : [14, 20, 15, 21, 16, 19];
    for (const m of mids) {
      const chosen = midPool.find((c) => !used.has(c) && !temVizinhoAdjacente(c, used))
        ?? midPool.find((c) => !used.has(c));
      if (chosen != null) {
        out[m.idStr] = chosen;
        used.add(chosen);
      }
    }

    const rangedPool = [22, 25, 27, 28, 23, 24];
    for (const m of rangeds) {
      const chosen = rangedPool.find((c) => !used.has(c) && !temVizinhoAdjacente(c, used))
        ?? rangedPool.find((c) => !used.has(c));
      if (chosen != null) {
        out[m.idStr] = chosen;
        used.add(chosen);
      }
    }
    return normalizarCasasParaTime(members, out);
  }

  function gerarVarianteTridenteAncora(members, telemetryBySpecies = {}) {
    const out = {};
    const used = new Set();
    const rangeds = members.filter((m) => m.alc >= 3);
    const mids = members.filter((m) => m.alc === 2);
    const melees = members.filter((m) => m.alc === 1);

    // O melee de menor dano médio atua como âncora central em F1 (casa 9 ou 10) enquanto os carries entram pelas pontas 0 e 5
    const byDmgAsc = [...melees].sort((a, b) => {
      const ta = telemetryBySpecies[String(a.speciesId)] || telemetryBySpecies[a.nome];
      const tb = telemetryBySpecies[String(b.speciesId)] || telemetryBySpecies[b.nome];
      const da = ta && ta.entries > 0 ? ta.dmgSum / ta.entries : 30000;
      const db = tb && tb.entries > 0 ? tb.dmgSum / tb.entries : 30000;
      return da - db;
    });

    const tridentPools = [
      [9, 10, 2, 3],     // Âncora central em F1 (sem colar com 0, 5, 15, 20!)
      [0, 1, 6],         // Carry melee #1: ponta esquerda F0
      [5, 4, 13],        // Carry melee #2: ponta direita F0
      [6, 13, 14, 21],   // Extra melee se houver 4
    ];
    byDmgAsc.forEach((m, idx) => {
      const pool = tridentPools[idx] || [6, 13, 1, 4];
      const chosen = pool.find((c) => !used.has(c) && !temVizinhoAdjacente(c, used))
        ?? pool.find((c) => !used.has(c));
      if (chosen != null) {
        out[m.idStr] = chosen;
        used.add(chosen);
      }
    });

    const midPool = [15, 20, 14, 21, 16, 19];
    for (const m of mids) {
      const chosen = midPool.find((c) => !used.has(c) && !temVizinhoAdjacente(c, used))
        ?? midPool.find((c) => !used.has(c));
      if (chosen != null) {
        out[m.idStr] = chosen;
        used.add(chosen);
      }
    }

    const rangedPool = [22, 25, 27, 28];
    for (const m of rangeds) {
      const chosen = rangedPool.find((c) => !used.has(c) && !temVizinhoAdjacente(c, used))
        ?? rangedPool.find((c) => !used.has(c));
      if (chosen != null) {
        out[m.idStr] = chosen;
        used.add(chosen);
      }
    }
    return normalizarCasasParaTime(members, out);
  }

  /**
   * Decisão local (0 tokens) via UCB1 + detecção de streak de derrota / 0-dano.
   */
  function decidirProximoPosicionamento({
    members = [],
    currentCasas = {},
    memory = null,
    metaIndex = null,
    config = DEFAULT_AGENT_CONFIG,
    nowMs = Date.now(),
  }) {
    if (!members.length) {
      return { shouldChange: false, reason: 'no_team', candidates: [] };
    }

    const cfg = normalizarConfigAgente(config);
    const normalizedCurrent = normalizarCasasParaTime(members, currentCasas);
    const currentSig = assinaturaCasas(members, normalizedCurrent);

    const formations = Array.isArray(memory?.formations) ? memory.formations : [];
    const teamSig = assinaturaTime(members);
    const sameTeamFormations = formations.filter((f) => f.teamSignature === teamSig);

    const generated = gerarFormacoesCandidatas({
      members,
      metaIndex,
      telemetryBySpecies: memory?.speciesTelemetry || {},
      currentCasas: normalizedCurrent,
    });

    // Mescla formações já testadas (incluindo as sugeridas por IA!) + candidatas novas
    const poolBySig = new Map();
    for (const f of sameTeamFormations) {
      const casas = normalizarCasasParaTime(members, f.casas || {});
      const sig = assinaturaCasas(members, casas);
      poolBySig.set(sig, {
        id: f.id,
        name: f.name,
        source: f.source || 'memory',
        casas,
        sig,
        rationale: f.rationale || '',
        stats: f.stats || { matches: 0, wins: 0, losses: 0, prDeltaSum: 0, streakLosses: 0, zeroDmgMatches: 0 },
      });
    }
    for (const c of generated) {
      if (!poolBySig.has(c.sig)) {
        poolBySig.set(c.sig, {
          ...c,
          stats: { matches: 0, wins: 0, losses: 0, prDeltaSum: 0, streakLosses: 0, zeroDmgMatches: 0 },
        });
      }
    }

    const pool = [...poolBySig.values()];
    const activeEntry = pool.find((p) => p.sig === currentSig) || null;
    const activeStats = activeEntry?.stats || { matches: 0, wins: 0, losses: 0, prDeltaSum: 0, streakLosses: 0, zeroDmgMatches: 0 };

    const totalMatches = pool.reduce((acc, p) => acc + (p.stats.matches || 0), 0);
    const rankedPool = pool.map((p) => {
      const m = p.stats.matches || 0;
      const wr = m > 0 ? (p.stats.wins || 0) / m : 0.54;
      const avgDelta = m > 0 ? (p.stats.prDeltaSum || 0) / m : 0;
      const q = avaliarQualidadeLayout(members, p.casas);
      // Bônus leve para Top 200 consensus/template, Spread anti-AoE ou sugestões da IA antes de serem testadas
      const priorBonus = m === 0
        ? (p.source === 'heuristic-spread' ? 0.27 : p.source === 'top200-consensus' ? 0.24 : p.source.startsWith('ai-') ? 0.26 : p.source === 'top200-template' ? 0.18 : 0.14)
        : 0;
      const exploreTerm = m > 0 ? 0.35 * Math.sqrt(Math.log(Math.max(2, totalMatches + 1)) / m) : 0.45;
      const streakPenalty = (p.stats.streakLosses || 0) >= cfg.lossStreakTrigger ? -0.18 : 0;
      const rangePenalty = q.rangedInFront * -0.25;
      const clumpPenalty = Math.max(0, q.adjPairs - 1) * -0.04;
      const staleCeilingPenalty = m >= 15 && wr < 0.54 ? -0.05 : 0;
      const ucbScore = wr + Math.max(-0.15, Math.min(0.15, avgDelta / 40)) + priorBonus + exploreTerm + streakPenalty + rangePenalty + clumpPenalty + staleCeilingPenalty;
      return {
        ...p,
        wr,
        avgDelta,
        layoutQuality: q,
        ucbScore: Number(ucbScore.toFixed(4)),
      };
    }).sort((a, b) => b.ucbScore - a.ucbScore);

    const lastSaveAt = Number(memory?.lastAppliedAt) || 0;
    const cooldownMs = cfg.saveCooldownSec * 1000;
    if (lastSaveAt && nowMs - lastSaveAt < cooldownMs) {
      return {
        shouldChange: false,
        reason: 'cooldown',
        activeEntry,
        bestCandidate: rankedPool[0] || null,
        candidates: rankedPool,
      };
    }

    const activeSamples = activeStats.matches || 0;
    const hitLossStreak = (activeStats.streakLosses || 0) >= cfg.lossStreakTrigger;
    const hitZeroDmgAbort = (activeStats.zeroDmgMatches || 0) >= cfg.earlyAbortZeroDmgCount && activeStats.wins === 0;
    const finishedEvalWindow = activeSamples >= cfg.minMatchesBeforeSwitch;
    const activeWr = activeSamples > 0 ? (activeStats.wins || 0) / activeSamples : 0;

    // Só troca se:
    // a) está num layout inédito fora do pool e ainda sem dados? Não — testa primeiro se já está em uma candidata,
    //    OU se bateu gatilho de derrota/janela mínima e há opção com UCB superior!
    const bestOther = rankedPool.find((p) => p.sig !== currentSig) || null;
    if (!bestOther) {
      return { shouldChange: false, reason: 'no_alternative', activeEntry, bestCandidate: activeEntry, candidates: rankedPool };
    }

    const shouldExploreOrSwitch =
      hitLossStreak ||
      hitZeroDmgAbort ||
      (finishedEvalWindow && (activeWr < 0.58 || bestOther.ucbScore > (activeEntry?.ucbScore ?? 0) + 0.04));

    if (!activeEntry && totalMatches === 0 && bestOther) {
      return {
        shouldChange: true,
        reason: 'initial_top200_bootstrap',
        activeEntry: null,
        bestCandidate: bestOther,
        candidates: rankedPool,
      };
    }

    if (!shouldExploreOrSwitch) {
      return {
        shouldChange: false,
        reason: activeSamples < cfg.minMatchesBeforeSwitch ? 'evaluating_current' : 'current_is_best',
        activeEntry,
        bestCandidate: bestOther,
        candidates: rankedPool,
      };
    }

    return {
      shouldChange: true,
      reason: hitZeroDmgAbort ? 'zero_dmg_abort' : (hitLossStreak ? 'loss_streak' : 'ucb_upgrade'),
      activeEntry,
      bestCandidate: bestOther,
      candidates: rankedPool,
    };
  }

  /**
   * Distância oficial v1.588 (Temporada de Janeiro):
   * passo ortogonal = 1, passo diagonal = 1,5 (max(dx,dy) + 0.5 * min(dx,dy)).
   */
  function distanciaV1588(casaA, casaB) {
    const a = CASAS_TABULEIRO[casaValida(casaA)];
    const b = CASAS_TABULEIRO[casaValida(casaB)];
    if (!a || !b) return 99;
    const dx = Math.abs(a.cx - b.cx);
    const dy = Math.abs(a.cy - b.cy);
    return Math.max(dx, dy) + 0.5 * Math.min(dx, dy);
  }

  /**
   * Diagnóstico geométrico completo para estudo manual nas regras v1.588:
   * - Diagonal = 1,5 (3 na frente concentra foco no do meio; empate vai de frente)
   * - Proteção de alc>=2 e de passivas Leech Seed / Poison (que miram o inimigo mais longe!)
   * - Separação contra dano em área (adjacência <= 1.5)
   */
  function analisarFormacaoV1588(members = [], casas = {}, metaIndex = null, telemetryBySpecies = {}) {
    const qual = avaliarQualidadeLayout(members, casas);
    const notes = [];
    const alerts = [];
    let score = 70;

    // 1. Pares colados ortogonais (dist=1) e diagonais próximos (dist=1.5)
    let diagClosePairs = 0;
    const closeLinks = [];
    const coords = members.map((m) => ({ m, c: casaValida(casas?.[m.idStr]) })).filter((x) => x.c != null);
    for (let i = 0; i < coords.length; i++) {
      for (let j = i + 1; j < coords.length; j++) {
        const d = distanciaV1588(coords[i].c, coords[j].c);
        if (d <= 1.5) {
          diagClosePairs++;
          closeLinks.push({
            aCasa: coords[i].c,
            bCasa: coords[j].c,
            aNome: coords[i].m.nome,
            bNome: coords[j].m.nome,
            dist: d,
          });
        }
      }
    }
    let antiAoePts = 25;
    if (qual.adjPairs === 0) {
      score += 12;
      if (diagClosePairs === 0) {
        score += 3;
        notes.push('Separação máxima Anti-AoE (nenhum par em dist ≤ 1,5).');
      } else {
        notes.push('Boa separação contra AoE (0 vizinhos colados ortogonalmente).');
      }
    } else {
      const adjPen = Math.min(28, qual.adjPairs * 8 + (qual.adjPairs >= 2 ? 4 : 0));
      score -= adjPen;
      antiAoePts = Math.max(4, 25 - qual.adjPairs * 7);
      alerts.push(`${qual.adjPairs} par(es) colados (dist 1,0) — alto risco de cleave/AoE 3×3.`);
    }

    // 2. Proteção de alcance >= 2, carry de Leech Seed / Poison e melees presos no fundo
    let alcancePts = 25;
    let sinergiaPts = 25;
    const backMelees = [];
    const midMelees = [];

    for (const { m, c } of coords) {
      const cell = CASAS_TABULEIRO[c];
      const tel = telemetryBySpecies?.[String(m.speciesId)] || telemetryBySpecies?.[m.nome];
      const pas = String(m.pasNome || m.passiva || '').toLowerCase();
      const zeroRate = tel && tel.entries >= 3 ? tel.zeroDmg / tel.entries : 0;

      if (m.alc >= 3 && cell.fileira <= 1) {
        score -= 18;
        alcancePts = Math.max(0, alcancePts - 14);
        alerts.push(`${m.nome} (${m.alc}🏹) exposto em F${cell.fileira} — recue p/ F2–F4.`);
      } else if (m.alc === 2 && cell.fileira === 0) {
        score -= 10;
        alcancePts = Math.max(0, alcancePts - 9);
        alerts.push(`${m.nome} (2🏹) na linha F0 — em F1/F2 bate livre atrás do tank.`);
      } else if (m.alc === 2 && cell.fileira >= 4) {
        score -= 11;
        alcancePts = Math.max(0, alcancePts - 9);
        alerts.push(`${m.nome} (2🏹) muito recuado em F4 (casa ${c}) — perde turno andando; suba p/ F2.`);
      } else if (m.alc >= 2 && cell.fileira >= 1 && cell.fileira <= 3) {
        score += 5;
      }

      if (m.alc === 1 && cell.fileira >= 3) {
        backMelees.push({ m, c, zeroRate });
      } else if (m.alc === 1 && cell.fileira === 2) {
        midMelees.push({ m, c });
      }

      if (/leech|poison/i.test(pas)) {
        if (cell.fileira >= 2 && cell.fileira <= 3) {
          score += 7;
          notes.push(`${m.nome} (${m.pasNome || 'DoT'}) seguro em F${cell.fileira}: v1.588 mira o inimigo mais longe.`);
        } else if (cell.fileira < 2) {
          score -= 8;
          sinergiaPts = Math.max(0, sinergiaPts - 8);
          alerts.push(`${m.nome} tem ${m.pasNome || 'DoT'} (mira o mais longe) — proteja em F2 para durar.`);
        }
      }

      if (zeroRate >= 0.18) {
        if (cell.fileira === 0 && (cell.coluna === 2 || cell.coluna === 3)) {
          score -= 8;
          sinergiaPts = Math.max(0, sinergiaPts - 7);
          alerts.push(`${m.nome} tem ${Math.round(zeroRate * 100)}% de 0-dano — evite miolo F0 (use flanco 0/5 ou F1 6/13).`);
        }
      }
    }

    if (backMelees.length >= 1) {
      const pen = 12 + (backMelees.length - 1) * 10;
      score -= pen;
      alcancePts = Math.max(0, alcancePts - pen);
      alerts.push(`${backMelees.map((x) => x.m.nome).join(', ')} (1🗡️) preso(s) em F3/F4 atrasa(m) o 1º ataque e toma(m) AoE caminhando — suba p/ flanco F0/F1.`);
    }

    // 3. Regra empírica v1.588 (60% WR vs 34% WR): nunca isolar 1 único melee na frente quando o time tem 2+ melees!
    const totalMelees = coords.filter((x) => x.m.alc === 1).length;
    const frontMelees = coords.filter((x) => CASAS_TABULEIRO[x.c].fileira <= 1 && x.m.alc === 1);
    const frontCount = frontMelees.length;

    if (totalMelees >= 2 && frontCount === 1) {
      const soloPen = totalMelees >= 3 ? 26 : 18;
      score -= soloPen;
      sinergiaPts = Math.max(2, sinergiaPts - (totalMelees >= 3 ? 18 : 13));
      alerts.push(`Perigo 1v5 (padrão de 34% WR): apenas ${frontMelees[0].m.nome} em F0/F1 com ${totalMelees} melees no time — suba +1 melee no flanco oposto p/ dividir foco!`);
    } else if (frontCount >= 2) {
      const hasLeft = frontMelees.some((x) => CASAS_TABULEIRO[x.c].cx <= 14);
      const hasRight = frontMelees.some((x) => CASAS_TABULEIRO[x.c].cx >= 15);
      if (hasLeft && hasRight && qual.adjPairs === 0) {
        score += 11;
        notes.push(`Pinça de flancos opostos (${frontCount} melees em F0/F1): divide foco inimigo sem tomar AoE (padrão 60% WR).`);
      } else {
        score += 6;
        notes.push(`${frontCount} melees ativos em F0/F1 dividindo foco inicial (diagonal = 1,5).`);
      }
    } else if (frontCount === 1) {
      score += 6;
      notes.push(`1 âncora melee em F0/F1 absorvendo foco inicial.`);
    } else if (coords.some((x) => x.m.alc >= 2)) {
      score -= 12;
      sinergiaPts = Math.max(0, sinergiaPts - 10);
      alerts.push('Nenhum melee em F0/F1 — linha de trás vai receber o foco direto logo no início.');
    }

    // 4. Alinhamento Top 200 (espécie exata, família Mega ou perfil de alcance)
    let metaPts = 18;
    if (metaIndex && metaIndex.totalFormacoes > 0) {
      let exactHits = 0;
      let roleHits = 0;
      for (const { m, c } of coords) {
        const pref = preferenciaCasasParaMembro(m, metaIndex);
        if (pref.exactTop.some((t) => t.casa === c) || pref.familyTop?.some((t) => t.casa === c)) {
          exactHits++;
        } else if (pref.bestHints?.some((t) => t.casa === c)) {
          roleHits++;
        }
      }
      if (exactHits > 0 || roleHits > 0) {
        score += exactHits * 3 + roleHits * 1.5;
        metaPts = Math.min(25, 14 + exactHits * 3 + roleHits * 2);
        notes.push(`${exactHits + roleHits}/${coords.length} em casas quentes do Top 200${exactHits ? ` (${exactHits} exatas/família)` : ''}.`);
      }
    }

    return {
      score: Math.max(0, Math.min(100, Math.round(score))),
      adjPairs: qual.adjPairs,
      diagClosePairs,
      rangedInFront: qual.rangedInFront,
      closeLinks,
      pillars: {
        antiAoe: Math.round((antiAoePts / 25) * 100),
        alcance: Math.round((alcancePts / 25) * 100),
        sinergia: Math.round((sinergiaPts / 25) * 100),
        meta: Math.round((metaPts / 25) * 100),
      },
      notes,
      alerts,
    };
  }

  return {
    TOP200_URL,
    TIER_URL,
    FILEIRAS,
    CASAS_TABULEIRO,
    TOTAL_CASAS,
    PRIORIDADE_POR_ALCANCE,
    DEFAULT_AGENT_CONFIG,
    normalizarConfigAgente,
    casaValida,
    alcanceNormalizado,
    distanciaV1588,
    familiaSpeciesId,
    espelharCasaHorizontal,
    espelharFormacaoHorizontal,
    assinaturaTime,
    assinaturaCasas,
    normalizarCasasParaTime,
    validarListaCasasStrict,
    resolverMembrosTime,
    analisarMetaTop200,
    calcularHeatmapTop200,
    preferenciaCasasParaMembro,
    avaliarQualidadeLayout,
    analisarFormacaoV1588,
    gerarFormacoesCandidatas,
    decidirProximoPosicionamento,
  };
}));
