'use strict';

const fs = require('fs');
const path = require('path');
const optimizer = require('./pvp-optimizer');
const memMod = require('./pvp-agent-memory');
const aiBridge = require('./pvp-ai-bridge');

class PvpAgentService {
  constructor({ dataDir, getPokedexMap, sendCasasToGame, fetchJson = null, onStateChange = null }) {
    this.dataDir = dataDir;
    this.memoryFile = path.join(dataDir, 'memory.json');
    this.playbookFile = path.join(dataDir, 'playbook.md');
    this.top200File = path.join(dataDir, 'top200-cache.json');
    this.getPokedexMap = getPokedexMap;
    this.sendCasasToGame = sendCasasToGame;
    this.fetchJson = fetchJson || defaultFetchJson;
    this.onStateChange = onStateChange || (() => {});

    this.config = optimizer.normalizarConfigAgente(optimizer.DEFAULT_AGENT_CONFIG);
    this.apiKeys = { claude: '', codex: '', gemini: '' };
    this.memory = memMod.createEmptyMemory('sucodesaco');

    this.top200Cache = { fetchedAt: 0, top200: null, tier: null, error: null };
    this.metaIndex = null;

    this.live = {
      connected: false,
      nick: 'sucodesaco',
      pvpTimeIds: [],
      pvpCasas: {},
      pokemons: [],
      rank: null,
      emFila: false,
      pvpAutoFila: null,
      lastSaveStatus: null,
      pendingApplyCasas: null,
      pendingApplyMeta: null,
    };

    this.log = [];
    this.aiBusy = false;
    this.lastDecision = null;
    this.ollamaModels = [];

    this.loadFromDisk();
  }

  ensureDir() {
    fs.mkdirSync(this.dataDir, { recursive: true });
  }

  loadFromDisk() {
    try {
      this.ensureDir();
      if (fs.existsSync(this.memoryFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.memoryFile, 'utf8'));
        this.memory = memMod.normalizeMemory(parsed, this.live.nick);
      }
      if (fs.existsSync(this.top200File)) {
        const cached = JSON.parse(fs.readFileSync(this.top200File, 'utf8'));
        if (cached && cached.top200) {
          this.top200Cache = cached;
          this.metaIndex = optimizer.analisarMetaTop200(cached.top200, cached.tier || null);
        }
      }
    } catch {}
    this.persistPlaybook();
  }

  saveMemory() {
    try {
      this.ensureDir();
      fs.writeFileSync(this.memoryFile, JSON.stringify(this.memory, null, 2), 'utf8');
      this.persistPlaybook();
    } catch {}
  }

  persistPlaybook() {
    try {
      this.ensureDir();
      const members = this.getMembers();
      const topSummary = this.getTop200MemberSummary(members);
      const md = memMod.renderPlaybookMarkdown(this.memory, {
        rank: this.live.rank,
        members,
        top200Summary: topSummary,
      });
      fs.writeFileSync(this.playbookFile, md, 'utf8');
    } catch {}
  }

  appendLog(text, level = 'info') {
    const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    this.log.unshift({ hora, text: String(text || ''), level });
    if (this.log.length > 35) this.log.pop();
  }

  setConfig(nextConfig = {}, nextApiKeys = null) {
    this.config = optimizer.normalizarConfigAgente({ ...this.config, ...(nextConfig || {}) });
    if (nextApiKeys && typeof nextApiKeys === 'object') {
      for (const k of ['claude', 'codex', 'gemini']) {
        if (typeof nextApiKeys[k] === 'string') {
          this.apiKeys[k] = nextApiKeys[k].trim();
        }
      }
    }
    this.memory.goalRank = this.config.goalRank;
    this.saveMemory();
    this.onStateChange();
    return this.buildSnapshot();
  }

  hasSyncedTeam() {
    return this.live.pvpTimeIds.length > 0;
  }

  getMembers() {
    const dex = this.getPokedexMap ? (this.getPokedexMap() || {}) : {};
    return optimizer.resolverMembrosTime(
      this.live.pvpTimeIds,
      this.live.pokemons,
      dex,
      this.live.pvpCasas,
    );
  }

  getTop200MemberSummary(members = this.getMembers()) {
    if (!this.metaIndex || !members.length) return [];
    return members.map((m) => {
      const pref = optimizer.preferenciaCasasParaMembro(m, this.metaIndex);
      const top = pref.exactTop.slice(0, 3).map((x) => `c${x.casa}(F${optimizer.CASAS_TABULEIRO[x.casa]?.fileira})`).join(', ');
      const tier = this.metaIndex.tierBySpecies.get(m.speciesId) || this.metaIndex.tierBySpecies.get(m.familyId);
      return `${m.nome}${tier ? ` [Tier ${tier}]` : ''}: ${top || 'sem amostra exata (usa alcance)'}`;
    });
  }

  async refreshTop200(force = false) {
    const maxAgeMs = (this.config.top200RefreshHours || 6) * 3600 * 1000;
    if (!force && this.top200Cache.fetchedAt && Date.now() - this.top200Cache.fetchedAt < maxAgeMs && this.metaIndex) {
      return { ok: true, cached: true, total: this.metaIndex.totalFormacoes };
    }
    try {
      const [top200, tier] = await Promise.all([
        this.fetchJson(optimizer.TOP200_URL),
        this.fetchJson(optimizer.TIER_URL).catch(() => null),
      ]);
      if (!top200 || !Array.isArray(top200.jogadores)) {
        throw new Error('JSON Top 200 inválido.');
      }
      this.top200Cache = { fetchedAt: Date.now(), top200, tier, error: null };
      this.metaIndex = optimizer.analisarMetaTop200(top200, tier);
      this.ensureDir();
      fs.writeFileSync(this.top200File, JSON.stringify(this.top200Cache), 'utf8');
      this.appendLog(`Top 200 atualizado (${this.metaIndex.totalFormacoes} formações · semana ${this.metaIndex.semana || '--'}).`);
      this.persistPlaybook();
      this.onStateChange();
      return { ok: true, cached: false, total: this.metaIndex.totalFormacoes };
    } catch (e) {
      this.top200Cache.error = e?.message || 'Falha ao buscar posicionamento Top 200.';
      this.appendLog(`Erro ao atualizar Top 200: ${this.top200Cache.error}`, 'error');
      this.onStateChange();
      return { ok: false, error: this.top200Cache.error };
    }
  }

  async refreshOllamaModels() {
    const r = await aiBridge.listOllamaModels(this.config.ollamaUrl);
    if (r.ok) {
      this.ollamaModels = r.models;
    }
    this.onStateChange();
    return r;
  }

  updateLiveState(patch = {}) {
    if (typeof patch.connected === 'boolean') this.live.connected = patch.connected;
    if (patch.nick) {
      this.live.nick = String(patch.nick).trim();
      this.memory.nick = this.live.nick;
    }
    if (Array.isArray(patch.pokemons)) this.live.pokemons = patch.pokemons;
    if (Array.isArray(patch.pvpTimeIds) && patch.pvpTimeIds.length) {
      this.live.pvpTimeIds = patch.pvpTimeIds;
    }
    if (patch.pvpCasas && typeof patch.pvpCasas === 'object' && Object.keys(patch.pvpCasas).length) {
      this.live.pvpCasas = { ...patch.pvpCasas };
    }
    if (patch.rank && typeof patch.rank === 'object') {
      this.live.rank = { ...(this.live.rank || {}), ...patch.rank };
    }
    if (typeof patch.emFila === 'boolean') {
      const saiuDaFila = this.live.emFila && !patch.emFila;
      this.live.emFila = patch.emFila;
      if (saiuDaFila && this.live.pendingApplyCasas) {
        this.flushPendingApply();
      }
    }
    if (typeof patch.pvpAutoFila === 'boolean') {
      this.live.pvpAutoFila = patch.pvpAutoFila;
    }

    const members = this.getMembers();
    if (members.length && Object.keys(this.live.pvpCasas).length) {
      memMod.syncActiveTeamAndLayout(this.memory, members, this.live.pvpCasas);
      this.saveMemory();
    }
    this.onStateChange();
  }

  ingestTrackerPayload(trackerData) {
    if (!trackerData || typeof trackerData !== 'object') return { addedCount: 0 };
    if (trackerData.jogador?.nick) {
      this.live.nick = String(trackerData.jogador.nick);
      this.memory.nick = this.live.nick;
    }
    if (trackerData.rank) {
      this.live.rank = { ...(this.live.rank || {}), ...trackerData.rank };
    }

    const members = this.getMembers();
    const partidas = Array.isArray(trackerData.partidas) ? [...trackerData.partidas].reverse() : [];
    let addedCount = 0;
    let lastIngested = null;
    for (const p of partidas) {
      const res = memMod.ingestMatchResult(this.memory, p, members, this.live.pvpCasas);
      if (res.added) {
        addedCount++;
        lastIngested = res.match;
      }
    }

    if (addedCount > 0) {
      this.saveMemory();
      if (lastIngested) {
        const zTxt = lastIngested.zeroDmgNomes?.length ? ` · 0 dano: ${lastIngested.zeroDmgNomes.join(', ')}` : '';
        this.appendLog(
          `Partida ${lastIngested.venci ? 'Vitória' : 'Derrota'} (${lastIngested.delta >= 0 ? '+' : ''}${lastIngested.delta} PR) vs ${lastIngested.oponente}${zTxt}`,
          lastIngested.venci ? 'win' : 'loss',
        );
      }
      if (this.config.enabled) {
        this.evaluateAndMaybeApply('match_finished').catch(() => {});
        this.maybeTriggerAiOnMatch().catch(() => {});
      }
      this.onStateChange();
    }
    return { addedCount };
  }

  async evaluateAndMaybeApply(trigger = 'manual', { forceApply = false } = {}) {
    const members = this.getMembers();
    if (!members.length) {
      return { ok: false, error: 'Time PvP ainda não sincronizado do jogo.' };
    }

    const decision = optimizer.decidirProximoPosicionamento({
      members,
      currentCasas: this.live.pvpCasas,
      memory: this.memory,
      metaIndex: this.metaIndex,
      config: this.config,
    });
    this.lastDecision = decision;

    const shouldApplyNow = forceApply || (this.config.enabled && this.config.autoApply && decision.shouldChange);
    if (shouldApplyNow && decision.bestCandidate) {
      const applyRes = this.applyCandidate(decision.bestCandidate, decision.reason || trigger);
      this.onStateChange();
      return { ok: applyRes.ok, decision, applied: applyRes.ok, error: applyRes.error || null };
    }

    this.onStateChange();
    return { ok: true, decision, applied: false };
  }

  applyCandidate(candidate, reason = 'manual') {
    const members = this.getMembers();
    if (!members.length) return { ok: false, error: 'Time PvP não carregado.' };
    const check = optimizer.validarListaCasasStrict(members, candidate.casas);
    if (!check.ok) return { ok: false, error: check.error };

    const entry = memMod.ensureFormationEntry(this.memory, {
      id: candidate.id,
      name: candidate.name,
      source: candidate.source || 'optimizer',
      createdByModel: candidate.createdByModel || '',
      members,
      casas: check.casas,
      rationale: candidate.rationale || '',
    });

    if (this.live.emFila) {
      this.live.pendingApplyCasas = check.casas;
      this.live.pendingApplyMeta = { entryId: entry?.id || null, name: candidate.name, reason };
      this.appendLog(`Na fila PvP: alteração '${candidate.name}' aguardando fim da partida para aplicar.`);
      this.saveMemory();
      this.onStateChange();
      return { ok: true, queued: true };
    }

    const expectedIds = members.map((m) => m.id);
    const sent = this.sendCasasToGame ? this.sendCasasToGame(expectedIds, check.casas) : { ok: false, error: 'Sem ponte WebSocket.' };
    if (!sent?.ok) {
      this.live.lastSaveStatus = { ok: false, error: sent?.error || 'Falha ao enviar.', ts: Date.now() };
      this.appendLog(`Erro ao aplicar '${candidate.name}': ${this.live.lastSaveStatus.error}`, 'error');
      this.onStateChange();
      return { ok: false, error: this.live.lastSaveStatus.error };
    }

    this.memory.lastAppliedAt = Date.now();
    if (entry) this.memory.currentFormationId = entry.id;
    this.live.pvpCasas = { ...check.casas };
    this.live.pendingApplyCasas = null;
    this.live.pendingApplyMeta = null;
    const layoutStr = members.map((m) => `${m.nome.split(' ').pop()}@c${check.casas[m.idStr]}`).join(' ');
    this.appendLog(`Aplicado [${candidate.name}] (${reason}): ${layoutStr}`, 'apply');
    this.saveMemory();
    this.onStateChange();
    return { ok: true, casas: check.casas };
  }

  flushPendingApply() {
    if (!this.live.pendingApplyCasas) return;
    const casas = this.live.pendingApplyCasas;
    const meta = this.live.pendingApplyMeta || { name: 'Pendente', reason: 'pos-fila' };
    this.live.pendingApplyCasas = null;
    this.live.pendingApplyMeta = null;
    this.applyCandidate({ id: meta.entryId, name: meta.name, casas, source: 'queued' }, meta.reason);
  }

  onGameSaveResult(res = {}) {
    this.live.lastSaveStatus = {
      ok: !!res.ok,
      error: res.error || null,
      ts: res.ts || Date.now(),
    };
    if (res.ok && res.casas && typeof res.casas === 'object') {
      this.live.pvpCasas = { ...res.casas };
      const members = this.getMembers();
      if (members.length) {
        memMod.syncActiveTeamAndLayout(this.memory, members, this.live.pvpCasas);
        this.saveMemory();
      }
    } else if (!res.ok && res.error) {
      this.appendLog(`Servidor PvP: ${res.error}`, 'error');
    }
    this.onStateChange();
  }

  async maybeTriggerAiOnMatch() {
    if (this.aiBusy) return;
    const cfg = this.config;
    if (cfg.aiProvider === 'local' || cfg.aiTrigger === 'manual') return;

    const members = this.getMembers();
    const curForm = this.memory.formations.find((f) => f.id === this.memory.currentFormationId);
    const totalMatches = this.memory.matchHistory.length;

    let shouldTrigger = false;
    if (cfg.aiTrigger === 'loss_streak') {
      const streak = curForm?.stats?.streakLosses || 0;
      shouldTrigger = streak >= cfg.lossStreakTrigger;
    } else if (cfg.aiTrigger === 'every_n') {
      shouldTrigger = totalMatches > 0 && totalMatches % cfg.aiEveryNMatches === 0;
    }

    if (!shouldTrigger) return;
    await this.consultAi({ manual: false, autoApplyIfEnabled: cfg.autoApply });
  }

  async consultAi({ manual = true, autoApplyIfEnabled = false } = {}) {
    if (this.aiBusy) return { ok: false, error: 'Consulta de IA já em andamento.' };
    const members = this.getMembers();
    if (!members.length) {
      const error = 'Time PvP ainda não sincronizado.';
      if (manual) {
        this.appendLog(`IA: ${error}`, 'error');
        this.onStateChange();
      }
      return { ok: false, error };
    }

    this.aiBusy = true;
    this.onStateChange();
    try {
      const res = await aiBridge.consultAiOptimizer({
        memory: this.memory,
        config: this.config,
        apiKeys: this.apiKeys,
        members,
        currentCasas: this.live.pvpCasas,
        metaIndex: this.metaIndex,
        rank: this.live.rank,
        manual,
      });

      if (!res.ok) {
        if (res.tokensEst > 0) {
          memMod.recordAiCall(this.memory, {
            provider: res.provider || this.config.aiProvider,
            model: res.model || this.config.aiModel,
            tokensEst: res.tokensEst,
            promptTokensEst: res.promptTokensEst || 0,
            advice: null,
          });
          this.saveMemory();
        }
        if (!res.blocked || manual) {
          this.appendLog(`IA (${this.config.aiProvider}): ${res.error}`, 'error');
        }
        return res;
      }

      const modelTag = `${res.provider}:${res.model}`;
      const candidate = {
        id: `ai-${res.provider}-${Date.now().toString(36)}`,
        name: `Sugestão ${res.provider.toUpperCase()} (${res.model})`,
        source: `ai-${res.provider}`,
        createdByModel: modelTag,
        casas: res.casas,
        rationale: res.motivo || res.regra || '',
      };

      const entry = memMod.ensureFormationEntry(this.memory, {
        ...candidate,
        members,
      });
      if (res.regra) {
        memMod.addLearning(this.memory, {
          model: modelTag,
          rule: res.regra,
          formationId: entry?.id || null,
        });
      }
      memMod.recordAiCall(this.memory, {
        provider: res.provider,
        model: res.model,
        tokensEst: res.tokensEst,
        promptTokensEst: res.promptTokensEst || 0,
        advice: {
          ts: Date.now(),
          provider: res.provider,
          model: res.model,
          casas: res.casas,
          regra: res.regra,
          motivo: res.motivo,
          tokensEst: res.tokensEst,
        },
      });
      this.saveMemory();
      this.appendLog(`IA ${modelTag} (~${res.tokensEst} tok): ${res.motivo || res.regra || 'Nova formação gerada'}`);

      if (autoApplyIfEnabled || (manual && this.config.autoApply)) {
        this.applyCandidate(candidate, `ia-${res.provider}`);
      }
      return { ok: true, ...res, candidate };
    } finally {
      this.aiBusy = false;
      this.onStateChange();
    }
  }

  applyExternalAiJson(rawText, modelLabel = 'externo-chat') {
    const members = this.getMembers();
    if (!members.length) return { ok: false, error: 'Time PvP ainda não sincronizado.' };
    const parsed = aiBridge.parseAiRecommendation(rawText, members);
    if (!parsed.ok) return parsed;

    const candidate = {
      id: `ai-ext-${Date.now().toString(36)}`,
      name: `Importado (${modelLabel})`,
      source: 'ai-external',
      createdByModel: String(modelLabel || 'externo-chat'),
      casas: parsed.casas,
      rationale: parsed.motivo || parsed.regra || '',
    };
    const entry = memMod.ensureFormationEntry(this.memory, { ...candidate, members });
    if (parsed.regra) {
      memMod.addLearning(this.memory, {
        model: modelLabel,
        rule: parsed.regra,
        formationId: entry?.id || null,
      });
    }
    this.saveMemory();
    const applied = this.applyCandidate(candidate, `colado-${modelLabel}`);
    return { ok: applied.ok, error: applied.error || null, parsed };
  }

  resetAiBudget() {
    memMod.resetAiBudget(this.memory);
    this.saveMemory();
    this.appendLog('Contador diário de tokens/chamadas de IA zerado.');
    this.onStateChange();
    return this.buildSnapshot();
  }

  getCompactPromptDigest() {
    const members = this.getMembers();
    return aiBridge.buildCompactPrompt({
      memory: this.memory,
      members,
      currentCasas: this.live.pvpCasas,
      metaIndex: this.metaIndex,
      rank: this.live.rank,
    });
  }

  buildSnapshot() {
    const members = this.getMembers();
    const curCasas = optimizer.normalizarCasasParaTime(members, this.live.pvpCasas);
    const teamSig = optimizer.assinaturaTime(members);
    const formations = (this.memory.formations || [])
      .filter((f) => !teamSig || f.teamSignature === teamSig)
      .slice(0, 10);

    let candidates = [];
    try {
      candidates = members.length
        ? optimizer.gerarFormacoesCandidatas({
            members,
            metaIndex: this.metaIndex,
            telemetryBySpecies: this.memory.speciesTelemetry || {},
            currentCasas: curCasas,
          })
        : [];
    } catch {}

    const promptInfo = members.length ? this.getCompactPromptDigest() : { prompt: '', tokensEst: 0 };
    const budgetStatus = aiBridge.computeBudgetStatus(this.memory, this.config);

    return {
      updatedAt: Date.now(),
      config: { ...this.config },
      apiKeysConfigured: {
        claude: !!this.apiKeys.claude,
        codex: !!this.apiKeys.codex,
        gemini: !!this.apiKeys.gemini,
      },
      ollamaModels: this.ollamaModels,
      aiBusy: this.aiBusy,
      budgetStatus,
      live: {
        connected: this.live.connected,
        nick: this.live.nick,
        emFila: this.live.emFila,
        pvpAutoFila: this.live.pvpAutoFila,
        rank: this.live.rank,
        pvpTimeIds: [...this.live.pvpTimeIds],
        pvpCasas: curCasas,
        lastSaveStatus: this.live.lastSaveStatus,
        hasPendingApply: !!this.live.pendingApplyCasas,
      },
      members: members.map((m) => {
        const spTel = this.memory.speciesTelemetry?.[String(m.speciesId)] || this.memory.speciesTelemetry?.[m.nome] || null;
        return {
          ...m,
          casa: curCasas[m.idStr] ?? m.casa,
          telemetry: spTel && spTel.entries > 0
            ? {
                entries: spTel.entries,
                avgDmg: Math.round(spTel.dmgSum / spTel.entries),
                survPct: Math.round((spTel.survSum / spTel.entries) * 100),
                zeroDmg: spTel.zeroDmg,
              }
            : null,
        };
      }),
      top200: {
        fetchedAt: this.top200Cache.fetchedAt || 0,
        semana: this.metaIndex?.semana || null,
        totalFormacoes: this.metaIndex?.totalFormacoes || 0,
        error: this.top200Cache.error || null,
        memberHints: this.getTop200MemberSummary(members),
      },
      memory: {
        currentFormationId: this.memory.currentFormationId,
        formations,
        learnings: this.memory.learnings.slice(0, 10),
        matchCount: this.memory.matchHistory.length,
        recentMatches: this.memory.matchHistory.slice(0, 6),
        aiBudget: this.memory.aiBudget,
        memoryFile: this.memoryFile,
        playbookFile: this.playbookFile,
      },
      candidates,
      lastDecision: this.lastDecision
        ? {
            shouldChange: !!this.lastDecision.shouldChange,
            reason: this.lastDecision.reason,
            bestCandidateName: this.lastDecision.bestCandidate?.name || null,
          }
        : null,
      promptPreview: promptInfo.prompt,
      promptTokensEst: promptInfo.tokensEst,
      log: this.log.slice(0, 20),
    };
  }
}

async function defaultFetchJson(url) {
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

module.exports = { PvpAgentService };
