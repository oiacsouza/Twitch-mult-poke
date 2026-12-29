(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./pvp-optimizer'));
  } else {
    root.PokeIdlePvpMemory = factory(root.PokeIdlePvpOptimizer);
  }
}(typeof self !== 'undefined' ? self : this, function (optimizer) {
  'use strict';

  const SCHEMA_VERSION = 1;
  const MAX_MATCH_HISTORY = 60;
  const MAX_LEARNINGS = 16;
  const MAX_FORMATIONS = 30;

  function createEmptyMemory(nick = 'sucodesaco') {
    return {
      schemaVersion: SCHEMA_VERSION,
      nick: String(nick || 'sucodesaco'),
      goalRank: 500,
      updatedAt: 0,
      teamSignature: '',
      currentFormationId: null,
      lastAppliedAt: 0,
      processedMatchKeys: [],
      formations: [],
      matchHistory: [],
      speciesTelemetry: {},
      learnings: [],
      lastMembers: [],
      rodizio: null,
      aiBudget: {
        dayKey: dayKeyBrt(),
        callsToday: 0,
        tokensEstToday: 0,
        promptTokensToday: 0,
        tokensByProvider: {},
        recentCalls: [],
        lastCallAt: 0,
        lastProvider: 'local',
        lastModel: '',
        lastAdvice: null,
      },
    };
  }

  function dayKeyBrt(nowMs = Date.now()) {
    const brt = new Date(Number(nowMs) - 3 * 3600 * 1000);
    return brt.toISOString().slice(0, 10);
  }

  function normalizeMemory(raw, fallbackNick = 'sucodesaco') {
    const base = createEmptyMemory(fallbackNick);
    if (!raw || typeof raw !== 'object') return base;
    const today = dayKeyBrt();
    const rawBudget = raw.aiBudget && typeof raw.aiBudget === 'object' ? raw.aiBudget : {};
    const sameDay = rawBudget.dayKey === today;

    return {
      schemaVersion: SCHEMA_VERSION,
      nick: String(raw.nick || base.nick),
      goalRank: Number(raw.goalRank) || 500,
      updatedAt: Number(raw.updatedAt) || 0,
      teamSignature: String(raw.teamSignature || ''),
      currentFormationId: raw.currentFormationId ? String(raw.currentFormationId) : null,
      lastAppliedAt: Number(raw.lastAppliedAt) || 0,
      processedMatchKeys: Array.isArray(raw.processedMatchKeys) ? raw.processedMatchKeys.slice(-150) : [],
      formations: Array.isArray(raw.formations) ? raw.formations.slice(0, MAX_FORMATIONS) : [],
      matchHistory: Array.isArray(raw.matchHistory) ? raw.matchHistory.slice(0, MAX_MATCH_HISTORY) : [],
      speciesTelemetry: raw.speciesTelemetry && typeof raw.speciesTelemetry === 'object' ? { ...raw.speciesTelemetry } : {},
      learnings: Array.isArray(raw.learnings) ? raw.learnings.slice(0, MAX_LEARNINGS) : [],
      lastMembers: Array.isArray(raw.lastMembers) ? raw.lastMembers.slice(0, 5) : [],
      rodizio: raw.rodizio && typeof raw.rodizio === 'object' ? JSON.parse(JSON.stringify(raw.rodizio)) : null,
      aiBudget: {
        dayKey: today,
        callsToday: sameDay ? (Number(rawBudget.callsToday) || 0) : 0,
        tokensEstToday: sameDay ? (Number(rawBudget.tokensEstToday) || 0) : 0,
        promptTokensToday: sameDay ? (Number(rawBudget.promptTokensToday) || 0) : 0,
        tokensByProvider: sameDay && rawBudget.tokensByProvider && typeof rawBudget.tokensByProvider === 'object' ? { ...rawBudget.tokensByProvider } : {},
        recentCalls: sameDay && Array.isArray(rawBudget.recentCalls) ? rawBudget.recentCalls.slice(0, 12) : [],
        lastCallAt: Number(rawBudget.lastCallAt) || 0,
        lastProvider: String(rawBudget.lastProvider || 'local'),
        lastModel: String(rawBudget.lastModel || ''),
        lastAdvice: rawBudget.lastAdvice || null,
      },
    };
  }

  function ensureFormationEntry(memory, { id, name, source, members, casas, rationale = '', createdByModel = '' }) {
    if (!members || !members.length) return null;
    const teamSig = optimizer.assinaturaTime(members);
    const cleanCasas = optimizer.normalizarCasasParaTime(members, casas);
    const sig = optimizer.assinaturaCasas(members, cleanCasas);

    let existing = memory.formations.find((f) => f.teamSignature === teamSig && f.sig === sig);
    if (existing) {
      if (name && existing.source === 'observed') existing.name = name;
      if (rationale && !existing.rationale) existing.rationale = rationale;
      return existing;
    }

    const entry = {
      id: id || `form-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: String(name || `Formação ${memory.formations.length + 1}`),
      source: String(source || 'observed'),
      createdByModel: String(createdByModel || ''),
      teamSignature: teamSig,
      sig,
      casas: cleanCasas,
      layout: members.map((m) => ({
        id: m.idStr,
        speciesId: m.speciesId,
        nome: m.nome,
        alc: m.alc,
        casa: cleanCasas[m.idStr],
      })),
      rationale: String(rationale || ''),
      createdAt: Date.now(),
      stats: {
        matches: 0,
        wins: 0,
        losses: 0,
        prDeltaSum: 0,
        streakLosses: 0,
        zeroDmgMatches: 0,
        lastUsedAt: 0,
      },
    };

    memory.formations.unshift(entry);
    if (memory.formations.length > MAX_FORMATIONS) {
      // Preserva as melhores/mais usadas e remove excedentes sem amostra
      memory.formations.sort((a, b) => (b.stats?.matches || 0) - (a.stats?.matches || 0) || (b.createdAt || 0) - (a.createdAt || 0));
      memory.formations = memory.formations.slice(0, MAX_FORMATIONS);
    }
    return entry;
  }

  function syncActiveTeamAndLayout(memory, members = [], currentCasas = {}) {
    if (!members.length) return null;
    const teamSig = optimizer.assinaturaTime(members);
    memory.teamSignature = teamSig;
    const entry = ensureFormationEntry(memory, {
      id: `obs-${Date.now().toString(36)}`,
      name: 'Formação Atual em Uso',
      source: 'observed',
      members,
      casas: currentCasas,
    });
    if (entry) {
      memory.currentFormationId = entry.id;
    }
    return entry;
  }

  function matchKeyOf(match) {
    if (!match) return '';
    if (match.id != null) return `id:${match.id}`;
    const em = match.em || match.criadoEm || '';
    const op = match.oponente?.nick || match.oponente || '';
    const d = match.delta ?? 0;
    return `ts:${em}|${op}|${d}`;
  }

  /**
   * Registra partidas novas na memória compartilhada sem duplicar e atualiza estatísticas
   * da formação ativa + telemetria por Pokémon (0 dano, golpes, sobrevivência).
   */
  function ingestMatchResult(memory, match, members = [], currentCasas = {}) {
    const key = matchKeyOf(match);
    if (!key) return { added: false, reason: 'missing_key' };
    if (memory.processedMatchKeys.includes(key)) {
      return { added: false, reason: 'duplicate' };
    }

    memory.processedMatchKeys.push(key);
    if (memory.processedMatchKeys.length > 150) {
      memory.processedMatchKeys = memory.processedMatchKeys.slice(-150);
    }

    const activeForm = members.length
      ? syncActiveTeamAndLayout(memory, members, currentCasas)
      : (memory.formations.find((f) => f.id === memory.currentFormationId) || null);

    const venci = !!(match.venci ?? match.vitoria ?? match.ganhou);
    const delta = Number(match.delta ?? match.deltaPontos ?? 0) || 0;
    const euPks = Array.isArray(match.eu?.pks) ? match.eu.pks : [];
    const elePks = Array.isArray(match.ele?.pks) ? match.ele.pks : [];

    const zeroDmgNomes = [];
    const lowHitsNomes = [];
    for (const pk of euPks) {
      const dmg = Number(pk.dano) || 0;
      const hits = Number(pk.golpes) || 0;
      const died = Number(pk.caiu) > 0;
      const spKey = String(pk.id || pk.speciesId || pk.nome || '');
      if (spKey) {
        const cur = memory.speciesTelemetry[spKey] || {
          nome: String(pk.nome || spKey),
          entries: 0,
          wins: 0,
          dmgSum: 0,
          takenSum: 0,
          hitsSum: 0,
          zeroDmg: 0,
          survSum: 0,
        };
        cur.nome = String(pk.nome || cur.nome);
        cur.entries += 1;
        if (venci) cur.wins += 1;
        cur.dmgSum += dmg;
        cur.takenSum += Number(pk.recebido) || 0;
        cur.hitsSum += hits;
        if (dmg === 0) cur.zeroDmg += 1;
        cur.survSum += died ? 0 : 1;
        memory.speciesTelemetry[spKey] = cur;
      }
      if (dmg === 0) zeroDmgNomes.push(String(pk.nome || '?'));
      else if (hits > 0 && hits <= 4 && died) lowHitsNomes.push(String(pk.nome || '?'));
    }

    if (activeForm) {
      const st = activeForm.stats;
      st.matches += 1;
      if (venci) {
        st.wins += 1;
        st.streakLosses = 0;
      } else {
        st.losses += 1;
        st.streakLosses += 1;
      }
      st.prDeltaSum += delta;
      if (zeroDmgNomes.length > 0) st.zeroDmgMatches += 1;
      st.lastUsedAt = Date.now();
    }

    const compact = {
      key,
      em: match.em || match.criadoEm || new Date().toISOString(),
      venci,
      delta,
      motivo: String(match.motivo || ''),
      duracaoMs: Number(match.duracaoMs) || 0,
      oponente: String(match.oponente?.nick || match.oponente || '?'),
      oponentePontos: Number(match.oponente?.pontos) || null,
      formationId: activeForm?.id || null,
      formationName: activeForm?.name || 'Atual',
      zeroDmgNomes,
      lowHitsNomes,
      mvpEu: match.eu?.maior ? `${match.eu.maior.pokemon}:${Math.round((Number(match.eu.maior.valor) || 0) / 1000)}k` : '',
      mvpRival: match.ele?.maior ? `${match.ele.maior.pokemon}:${Math.round((Number(match.ele.maior.valor) || 0) / 1000)}k` : '',
      rivalComp: elePks.slice(0, 5).map((p) => p.nome).filter(Boolean),
    };

    memory.matchHistory.unshift(compact);
    if (memory.matchHistory.length > MAX_MATCH_HISTORY) {
      memory.matchHistory = memory.matchHistory.slice(0, MAX_MATCH_HISTORY);
    }

    // Regra automática local (0 tokens) se detectar falha recorrente clara
    if (!venci && zeroDmgNomes.length) {
      addLearning(memory, {
        model: 'local-heuristic',
        rule: `${zeroDmgNomes.join(', ')} deu 0 dano vs ${compact.oponente}${compact.mvpRival ? ` (${compact.mvpRival})` : ''}: evitar linha de frente/centro.`,
        formationId: activeForm?.id || null,
      });
    }

    memory.updatedAt = Date.now();
    return { added: true, match: compact, formation: activeForm };
  }

  function addLearning(memory, { model = 'local', rule = '', formationId = null }) {
    const clean = String(rule || '').trim().replace(/\s+/g, ' ').slice(0, 180);
    if (!clean) return;
    if (memory.learnings.some((l) => l.rule.toLowerCase() === clean.toLowerCase())) return;
    memory.learnings.unshift({
      ts: new Date().toISOString(),
      model: String(model || 'local'),
      rule: clean,
      formationId: formationId || null,
    });
    if (memory.learnings.length > MAX_LEARNINGS) {
      memory.learnings = memory.learnings.slice(0, MAX_LEARNINGS);
    }
  }

  function recordAiCall(memory, { provider, model, tokensEst = 0, promptTokensEst = 0, advice = null }) {
    const today = dayKeyBrt();
    if (memory.aiBudget.dayKey !== today) {
      memory.aiBudget.dayKey = today;
      memory.aiBudget.callsToday = 0;
      memory.aiBudget.tokensEstToday = 0;
      memory.aiBudget.promptTokensToday = 0;
      memory.aiBudget.tokensByProvider = {};
      memory.aiBudget.recentCalls = [];
    }
    const provKey = String(provider || 'local');
    const tok = Math.max(0, Math.round(Number(tokensEst) || 0));
    const pTok = Math.max(0, Math.round(Number(promptTokensEst) || 0));
    memory.aiBudget.callsToday += 1;
    memory.aiBudget.tokensEstToday += tok;
    memory.aiBudget.promptTokensToday = (memory.aiBudget.promptTokensToday || 0) + pTok;
    if (!memory.aiBudget.tokensByProvider || typeof memory.aiBudget.tokensByProvider !== 'object') {
      memory.aiBudget.tokensByProvider = {};
    }
    memory.aiBudget.tokensByProvider[provKey] = (memory.aiBudget.tokensByProvider[provKey] || 0) + tok;
    if (!Array.isArray(memory.aiBudget.recentCalls)) memory.aiBudget.recentCalls = [];
    memory.aiBudget.recentCalls.unshift({
      ts: Date.now(),
      provider: provKey,
      model: String(model || ''),
      tokensEst: tok,
      promptTokensEst: pTok,
    });
    if (memory.aiBudget.recentCalls.length > 12) {
      memory.aiBudget.recentCalls = memory.aiBudget.recentCalls.slice(0, 12);
    }
    memory.aiBudget.lastCallAt = Date.now();
    memory.aiBudget.lastProvider = provKey;
    memory.aiBudget.lastModel = String(model || '');
    if (advice) memory.aiBudget.lastAdvice = advice;
    memory.updatedAt = Date.now();
  }

  function resetAiBudget(memory) {
    memory.aiBudget.dayKey = dayKeyBrt();
    memory.aiBudget.callsToday = 0;
    memory.aiBudget.tokensEstToday = 0;
    memory.aiBudget.promptTokensToday = 0;
    memory.aiBudget.tokensByProvider = {};
    memory.aiBudget.recentCalls = [];
    memory.updatedAt = Date.now();
  }

  /**
   * Gera o resumo Markdown portável (playbook.md) lido igualmente por
   * Antigravity/Gemini, Claude, Codex ou Ollama sem perder contexto ao trocar de modelo.
   */
  function renderPlaybookMarkdown(memory, { rank = null, members = [], top200Summary = null } = {}) {
    const lines = [];
    lines.push(`# PvP Top ${memory.goalRank || 500} · Memória Compartilhada (${memory.nick})`);
    lines.push(`Atualizado: ${new Date(memory.updatedAt || Date.now()).toISOString()}`);
    if (rank) {
      const wr = rank.winrate != null ? `${(Number(rank.winrate) * 100).toFixed(1)}%` : '--';
      lines.push(`Rank atual: #${rank.posicao ?? '?'} · ${rank.pontos ?? '?'} PR · WR ${wr} (${rank.vitorias ?? 0}V/${rank.derrotas ?? 0}D)`);
    }
    lines.push('');

    if (members.length) {
      lines.push('## Time Atual (Apenas casas 0–29 podem mudar)');
      for (const m of members) {
        const casaInfo = m.casa != null ? `casa ${m.casa} (F${optimizer.CASAS_TABULEIRO[m.casa]?.fileira ?? '?'})` : 'casa ?';
        const spTel = memory.speciesTelemetry[String(m.speciesId)] || memory.speciesTelemetry[m.nome] || null;
        const telStr = spTel && spTel.entries > 0
          ? ` | avgDmg=${Math.round(spTel.dmgSum / spTel.entries)} surv=${Math.round((spTel.survSum / spTel.entries) * 100)}% zero=${spTel.zeroDmg}`
          : '';
        lines.push(`- ${m.nome} (id=${m.idStr}, sp=${m.speciesId}, alc=${m.alc}): ${casaInfo}${telStr}`);
      }
      lines.push('');
    }

    if (Array.isArray(memory.rodizio?.slots) && memory.rodizio.slots.length) {
      lines.push(`## Rodízio Oficial do Jogo (Modo ${memory.rodizio.mode || 'winrate'} · troca após ${memory.rodizio.lossesToSwitch || 2}D seguidas)`);
      for (const sl of memory.rodizio.slots) {
        const g = (Number(sl.wins) || 0) + (Number(sl.losses) || 0);
        const wr = g > 0 ? `${Math.round(((Number(sl.wins) || 0) / g) * 100)}% (${sl.wins}V/${sl.losses}D)` : '0V/0D (nova)';
        const mapStr = sl.casasBySpecies
          ? Object.entries(sl.casasBySpecies).map(([sp, c]) => {
              const mb = members.find((x) => String(x.speciesId) === String(sp));
              return `${mb ? mb.nome : `#${sp}`}@${c}`;
            }).join(', ')
          : '';
        lines.push(`- Formação ${sl.slot}${sl.slot === memory.rodizio.activeSlot ? ' [EM CAMPO]' : ''} (${sl.label || ''}): ${wr} -> ${mapStr}`);
      }
      lines.push('');
    }

    const forms = (memory.formations || [])
      .filter((f) => !memory.teamSignature || f.teamSignature === memory.teamSignature)
      .slice(0, 8);
    if (forms.length) {
      lines.push('## Formações Testadas (Mesma equipe)');
      for (const f of forms) {
        const st = f.stats || {};
        const m = st.matches || 0;
        const wr = m > 0 ? `${Math.round(((st.wins || 0) / m) * 100)}%` : 'sem jogos';
        const dPr = m > 0 ? `${st.prDeltaSum >= 0 ? '+' : ''}${st.prDeltaSum}PR` : '';
        const casasStr = (f.layout || []).map((x) => `${x.nome}@${x.casa}`).join(', ');
        lines.push(`- [${f.source}${f.createdByModel ? `/${f.createdByModel}` : ''}] ${f.name}: ${wr} (${st.wins || 0}V-${st.losses || 0}D ${dPr}) -> ${casasStr}`);
      }
      lines.push('');
    }

    if (top200Summary?.length) {
      lines.push('## Referência Top 200 (PokePocket)');
      for (const s of top200Summary) lines.push(`- ${s}`);
      lines.push('');
    }

    if (memory.learnings?.length) {
      lines.push('## Lições Aprendidas (Multi-Modelo)');
      for (const l of memory.learnings.slice(0, 10)) {
        lines.push(`- [${l.model}] ${l.rule}`);
      }
      lines.push('');
    }

    if (memory.matchHistory?.length) {
      lines.push('## Últimas Partidas');
      for (const p of memory.matchHistory.slice(0, 8)) {
        const warn = p.zeroDmgNomes?.length ? ` | 0dmg:[${p.zeroDmgNomes.join(',')}]` : '';
        lines.push(`- ${p.venci ? 'V' : 'D'} (${p.delta >= 0 ? '+' : ''}${p.delta}) vs ${p.oponente} | ${p.formationName} | MVP:${p.mvpEu} vs ${p.mvpRival}${warn}`);
      }
    }

    return lines.join('\n') + '\n';
  }

  return {
    SCHEMA_VERSION,
    createEmptyMemory,
    normalizeMemory,
    dayKeyBrt,
    ensureFormationEntry,
    syncActiveTeamAndLayout,
    ingestMatchResult,
    addLearning,
    recordAiCall,
    resetAiBudget,
    renderPlaybookMarkdown,
  };
}));
