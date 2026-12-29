'use strict';

/**
 * Estudo de Posicionamento PvP (100% MANUAL & 100% ToS-Safe)
 * - ZERO automação, ZERO injeção, ZERO comandos enviados para pokeidle.io.
 * - Lê apenas o Tracker PvP público oficial + JSON público do Top 200 (0 tokens)
 *   e mantém memória compartilhada multi-modelo em data/pvp-agent/{memory.json, playbook.md}.
 * - Trava inviolável: NUNCA altera os 5 Pokémon escalados — estuda apenas as casas (0..29).
 */

const fs = require('fs');
const path = require('path');
const optimizer = require('./pvp-optimizer');
const memMod = require('./pvp-agent-memory');

class PvpStudyService {
  constructor({ dataDir, pokedex = {} } = {}) {
    this.dataDir = dataDir || path.join(__dirname, '..', 'data', 'pvp-agent');
    this.memoryFile = path.join(this.dataDir, 'memory.json');
    this.playbookFile = path.join(this.dataDir, 'playbook.md');
    this.top200File = path.join(this.dataDir, 'top200-cache.json');
    this.pokedex = pokedex || {};

    this.memory = this.loadMemory();
    this.top200Cache = this.loadTop200Cache();
    this.metaIndex = this.top200Cache?.top200
      ? optimizer.analisarMetaTop200(this.top200Cache.top200, this.top200Cache.tier)
      : null;

    this.live = {
      nick: this.memory.nick || 'sucodesaco',
      rank: null,
      counters: [],
      trackerLoaded: false,
      members: [], // 5 Pokémon detectados do último Tracker público (somente leitura)
      activeCasas: {}, // Formação que o usuário marcou como "Em Uso" no jogo
      previewCasas: {}, // Formação sendo visualizada/editada no tabuleiro de estudo
      previewName: 'Atual em Uso',
      lastMatches: [],
    };

    this.bootstrapMembersFromMemory();
    this.ensureRodizioState();
  }

  ensureDir() {
    try { fs.mkdirSync(this.dataDir, { recursive: true }); } catch {}
  }

  loadMemory() {
    try {
      if (fs.existsSync(this.memoryFile)) {
        return memMod.normalizeMemory(JSON.parse(fs.readFileSync(this.memoryFile, 'utf8')));
      }
    } catch {}
    return memMod.createEmptyMemory();
  }

  saveMemory() {
    this.ensureDir();
    this.memory.updatedAt = Date.now();
    fs.writeFileSync(this.memoryFile, JSON.stringify(this.memory, null, 2), 'utf8');
  }

  loadTop200Cache() {
    try {
      if (fs.existsSync(this.top200File)) {
        return JSON.parse(fs.readFileSync(this.top200File, 'utf8'));
      }
    } catch {}
    return { fetchedAt: 0, top200: null, tier: null, error: null };
  }

  /**
   * Hidrata os 5 membros a partir da última formação salva em memory.json
   * até que o Tracker público atualize a última partida.
   */
  bootstrapMembersFromMemory() {
    if (Array.isArray(this.memory.lastMembers) && this.memory.lastMembers.length === 5) {
      this.live.members = this.memory.lastMembers.map((m, idx) => this.enrichMember({
        instanceId: m.id || `sp_${m.speciesId || idx}`,
        speciesId: Number(m.speciesId) || 0,
        nome: m.nome || '',
        nivel: m.nivel || 0,
        alc: m.alc,
      }, idx));
      if (this.memory.rodizio?.activeSlot) {
        this.syncActiveCasasFromRodizioSlot(this.memory.rodizio.activeSlot, false);
        return;
      }
    }
    const forms = Array.isArray(this.memory.formations) ? this.memory.formations : [];
    const sameTeamForms = this.memory.teamSignature
      ? forms.filter((f) => f && f.teamSignature === this.memory.teamSignature)
      : forms;
    const pool = sameTeamForms.length ? sameTeamForms : forms;
    const curForm = pool.find((f) => f && f.id === this.memory.currentFormationId)
      || [...pool].sort((a, b) => (b?.stats?.lastUsedAt || b?.createdAt || 0) - (a?.stats?.lastUsedAt || a?.createdAt || 0))[0];
    if (!curForm) return;
    const rawLayout = Array.isArray(curForm.layout) && curForm.layout.length ? curForm.layout : [];
    if (rawLayout.length) {
      this.live.members = rawLayout.slice(0, 5).map((m, idx) => this.enrichMember({
        instanceId: m.id || `sp_${m.speciesId || idx}`,
        speciesId: Number(m.speciesId) || 0,
        nome: m.nome || '',
        alc: m.alc,
      }, idx));
    }
    if (curForm.casas && typeof curForm.casas === 'object') {
      this.live.activeCasas = optimizer.normalizarCasasParaTime(this.live.members, curForm.casas);
      this.live.previewCasas = { ...this.live.activeCasas };
      this.live.previewName = curForm.name || 'Atual em Uso';
    }
  }

  enrichMember(raw, slotIdx) {
    const spId = Number(raw.speciesId || raw.id) || 0;
    const esp = this.pokedex[String(spId)] || null;
    const idStr = String(raw.instanceId || raw.idStr || `sp_${spId || slotIdx}`);
    const famId = optimizer.familiaSpeciesId(spId);
    return {
      id: idStr,
      idStr,
      slot: slotIdx,
      speciesId: spId,
      familyId: famId,
      spriteId: famId > 0 && famId <= 1025 ? famId : spId,
      nome: String(raw.nome || esp?.name || esp?.nome || `#${spId}`),
      nivel: Number(raw.nivel || raw.level || 0),
      alc: optimizer.alcanceNormalizado(esp?.alc || raw.alc || 1),
      tipos: esp ? [esp.t1, esp.t2].filter(Boolean) : (raw.tipos || []),
      pasNome: esp?.pasNome || raw.passiva || raw.pasNome || null,
    };
  }

  enrichCounter(c) {
    const spId = Number(c.id) || 0;
    const esp = this.pokedex[String(spId)] || null;
    const famId = optimizer.familiaSpeciesId(spId);
    const alc = optimizer.alcanceNormalizado(esp?.alc || 1);
    const tipos = Array.isArray(c.tipos) && c.tipos.length ? c.tipos : (esp ? [esp.t1, esp.t2].filter(Boolean) : []);
    const pas = String(esp?.pasNome || '').toLowerCase();
    let tacticalTip = '';
    if (alc >= 3) {
      tacticalTip = `Alcance ${alc}🏹/AoE — zere pares colados (dist > 1,5) e alterne flancos no Rodízio.`;
    } else if (/leech|poison/i.test(pas)) {
      tacticalTip = `Passiva ${esp?.pasNome} mira o mais longe — deixe 1 isca resistente no fundo (F3/F4).`;
    } else if (alc === 2) {
      tacticalTip = 'Alcance 2🏹 — pressione com melees nos dois flancos (0/5 ou 1/4) p/ furar a frente.';
    } else {
      tacticalTip = 'Dive corpo-a-corpo (1🗡️) — use âncora em F0 p/ puxar foco (diag 1,5) e proteja carries em F1/F2.';
    }
    return {
      id: spId,
      spriteId: famId > 0 && famId <= 1025 ? famId : spId,
      nome: String(c.nome || esp?.name || '?'),
      alc,
      tipos,
      partidas: Number(c.partidas) || 0,
      winrate: Number(c.winrate) || 0,
      tacticalTip,
    };
  }

  /**
   * Ingere payload público do Tracker PvP oficial (https://pokeidle.io/tracker/api/jogador).
   * 100% fora do jogo, somente leitura.
   */
  ingestTrackerPayload(trackerData) {
    if (!trackerData || typeof trackerData !== 'object') return { addedCount: 0 };
    if (trackerData.jogador?.nick) {
      this.live.nick = String(trackerData.jogador.nick);
      this.memory.nick = this.live.nick;
    }
    if (trackerData.rank) {
      this.live.rank = { ...trackerData.rank };
    }
    if (Array.isArray(trackerData.counters)) {
      this.live.counters = trackerData.counters.slice(0, 8).map((c) => this.enrichCounter(c));
    }

    const partidas = Array.isArray(trackerData.partidas) ? trackerData.partidas : [];
    // Detecta os 5 Pokémon reais a partir da última partida ranqueada do Tracker público
    const pLatest = partidas[0];
    if (pLatest && Array.isArray(pLatest.eu?.pks) && pLatest.eu.pks.length) {
      const prevBySp = new Map(this.live.members.map((m) => [m.speciesId, m]));
      const nextMembers = pLatest.eu.pks.slice(0, 5).map((p, idx) => {
        const spId = Number(p.id) || 0;
        const prev = prevBySp.get(spId);
        return this.enrichMember({
          instanceId: prev ? prev.idStr : `sp_${spId}`,
          speciesId: spId,
          nome: p.nome,
          nivel: p.nivel,
          passiva: p.passiva,
        }, idx);
      });
      // Preserva casas já atribuídas por speciesId se o time for o mesmo
      const oldCasasBySp = new Map();
      for (const m of this.live.members) {
        const c = optimizer.casaValida(this.live.activeCasas?.[m.idStr]);
        if (c != null) oldCasasBySp.set(m.speciesId, c);
      }
      this.live.members = nextMembers;
      this.live.trackerLoaded = true;
      this.memory.lastMembers = nextMembers.map((m) => ({
        id: m.idStr,
        speciesId: m.speciesId,
        nome: m.nome,
        nivel: m.nivel,
        alc: m.alc,
      }));
      const mappedActive = {};
      for (const m of nextMembers) {
        if (oldCasasBySp.has(m.speciesId)) mappedActive[m.idStr] = oldCasasBySp.get(m.speciesId);
      }
      this.live.activeCasas = optimizer.normalizarCasasParaTime(nextMembers, mappedActive);
      if (!Object.keys(this.live.previewCasas || {}).length) {
        this.live.previewCasas = { ...this.live.activeCasas };
      } else {
        this.live.previewCasas = optimizer.normalizarCasasParaTime(nextMembers, this.live.previewCasas);
      }
      memMod.syncActiveTeamAndLayout(this.memory, nextMembers, this.live.activeCasas);
      this.ensureRodizioState();
    }

    // Registra partidas novas na memória compartilhada atribuindo à formação marcada como "Em Uso"
    const cronologicas = [...partidas].reverse();
    let addedCount = 0;
    for (const p of cronologicas) {
      const res = memMod.ingestMatchResult(this.memory, p, this.live.members, this.live.activeCasas);
      if (res.added) addedCount++;
    }

    this.live.lastMatches = partidas.slice(0, 10).map((p) => ({
      em: p.em || null,
      venci: !!p.venci,
      delta: Number(p.delta) || 0,
      oponente: String(p.oponente?.nick || '?'),
      opPontos: Number(p.oponente?.pontos) || 0,
      duracaoMs: Number(p.duracaoMs) || 0,
      zeroDmg: (p.eu?.pks || []).filter((x) => (Number(x.dano) || 0) <= 0).map((x) => x.nome),
      mvp: [...(p.eu?.pks || [])].sort((a, b) => (b.dano || 0) - (a.dano || 0))[0]?.nome || '',
    }));

    if (addedCount > 0 || pLatest) {
      this.saveMemory();
      this.persistPlaybook();
    }
    return { addedCount };
  }

  async refreshTop200(force = false) {
    const maxAgeMs = 6 * 3600 * 1000;
    if (!force && this.top200Cache?.fetchedAt && Date.now() - this.top200Cache.fetchedAt < maxAgeMs && this.metaIndex) {
      return { ok: true, cached: true, total: this.metaIndex.totalFormacoes };
    }
    try {
      const fetchJson = async (url) => {
        const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      };
      const [top200, tier] = await Promise.all([
        fetchJson(optimizer.TOP200_URL),
        fetchJson(optimizer.TIER_URL).catch(() => null),
      ]);
      if (!top200 || !Array.isArray(top200.jogadores)) throw new Error('JSON Top 200 inválido.');
      this.top200Cache = { fetchedAt: Date.now(), top200, tier, error: null };
      this.metaIndex = optimizer.analisarMetaTop200(top200, tier);
      this.ensureDir();
      fs.writeFileSync(this.top200File, JSON.stringify(this.top200Cache), 'utf8');
      this.persistPlaybook();
      return { ok: true, cached: false, total: this.metaIndex.totalFormacoes };
    } catch (e) {
      this.top200Cache.error = e?.message || 'Falha ao baixar Top 200';
      return { ok: false, error: this.top200Cache.error };
    }
  }

  persistPlaybook() {
    try {
      this.ensureDir();
      const membersWithCasa = this.live.members.map((m) => ({
        ...m,
        casa: this.live.activeCasas?.[m.idStr],
      }));
      const top200Summary = this.metaIndex && this.metaIndex.totalFormacoes > 0
        ? this.live.members.map((m) => {
            const p = optimizer.preferenciaCasasParaMembro(m, this.metaIndex);
            const list = p.exactTop.length ? p.exactTop : (p.familyTop?.length ? p.familyTop : p.bestHints || []);
            const tag = p.exactTop.length ? '' : (p.familyTop?.length ? '[família] ' : '[alcance] ');
            const tops = list.slice(0, 3).map((x) => `c${x.casa}(${x.pct ?? 0}%)`).join(', ');
            return `${m.nome}: ${tops ? `${tag}${tops}` : 'sem amostra'}`;
          })
        : null;
      const md = memMod.renderPlaybookMarkdown(this.memory, {
        rank: this.live.rank,
        members: membersWithCasa,
        top200Summary,
      });
      fs.writeFileSync(this.playbookFile, md, 'utf8');
    } catch {}
  }

  getCandidateFormations() {
    const members = this.live.members;
    if (!members.length) return [];
    const raw = optimizer.gerarFormacoesCandidatas({
      members,
      metaIndex: this.metaIndex,
      telemetryBySpecies: this.memory.speciesTelemetry || {},
      currentCasas: this.live.activeCasas,
    });
    const activeSig = optimizer.assinaturaCasas(members, this.live.activeCasas);
    const forms = Array.isArray(this.memory.formations) ? this.memory.formations : [];
    return raw.map((c) => {
      const entry = forms.find((f) => f && f.sig === c.sig) || null;
      const analysis = optimizer.analisarFormacaoV1588(members, c.casas, this.metaIndex, this.memory.speciesTelemetry);
      const wins = Number(entry?.stats?.wins) || 0;
      const losses = Number(entry?.stats?.losses) || 0;
      const games = wins + losses;
      const wr = games > 0 ? Math.round((wins / games) * 1000) / 10 : null;
      return {
        ...c,
        isActive: c.sig === activeSig,
        casasList: members.map((m) => c.casas[m.idStr]),
        analysis,
        stats: { wins, losses, games, wr },
      };
    }).sort((a, b) => (b.analysis.score - a.analysis.score));
  }

  /**
   * Gerenciador 100% Manual dos 5 Slots do Rodízio Oficial do Jogo (Modo Winrate / Fixo / Aleatório).
   * - Não envia nada ao jogo: espelha suas Formações 1 a 5 ("Só você vê"), diagnostica slots ruins
   *   e sugere substitutas inéditas sem repetir casas dos outros slots.
   */
  ensureRodizioState() {
    const members = this.live.members;
    if (!members.length) return;

    const spIds = new Set(members.map((m) => Number(m.speciesId)));
    const teamSpeciesKey = [...spIds].sort((a, b) => a - b).join(',');
    const isCurrentMainTeam = [36, 192, 237, 248, 323].every((id) => spIds.has(id));

    const needsInit = !this.memory.rodizio
      || !Array.isArray(this.memory.rodizio.slots)
      || this.memory.rodizio.slots.length !== 5
      || (this.live.trackerLoaded && this.memory.rodizio.teamSpeciesKey !== teamSpeciesKey);

    if (needsInit) {
      if (isCurrentMainTeam) {
        // Pré-carrega exatamente as 5 formações e placares reais do Rodízio atual do jogador
        this.memory.rodizio = {
          teamSpeciesKey,
          mode: 'winrate',
          lossesToSwitch: 2,
          activeSlot: 3,
          slots: [
            { slot: 1, label: 'Bloco Recuado F2–F4', wins: 44, losses: 37, editedAt: 0, casasBySpecies: { 36: 16, 192: 26, 237: 22, 248: 17, 323: 27 } },
            { slot: 2, label: 'Pinça Flancos (60% WR)', wins: 34, losses: 23, editedAt: 0, casasBySpecies: { 36: 0, 192: 15, 237: 5, 248: 6, 323: 20 } },
            { slot: 3, label: 'Frente Hitm + Dupla F3', wins: 24, losses: 20, editedAt: 0, casasBySpecies: { 36: 22, 192: 9, 237: 2, 248: 23, 323: 10 } },
            { slot: 4, label: 'Spread Antigo (1v5 Frente)', wins: 11, losses: 21, editedAt: 0, casasBySpecies: { 36: 17, 192: 15, 237: 1, 248: 22, 323: 20 } },
            { slot: 5, label: 'Trio Colado F0 + Sunf F4', wins: 27, losses: 26, editedAt: 0, casasBySpecies: { 36: 2, 192: 29, 237: 3, 248: 1, 323: 17 } },
          ],
        };
        memMod.addLearning(this.memory, {
          model: 'empirical-rodizio',
          rule: 'Rodízio real (267j): Pinça F0/F1 [Clef:0,Hitm:5,Tyra:6 + Sunf:15,Came:20] bateu 60% WR (34V-23D); deixar 1 melee só na frente + Tyra em F3 (Formação 4) caiu p/ 34% WR (11V-21D).',
        });
      } else {
        const cands = this.getCandidateFormations();
        const slots = [];
        for (let i = 0; i < 5; i++) {
          const c = cands[i] || cands[0];
          const bySp = {};
          members.forEach((m) => {
            bySp[m.speciesId] = c ? c.casas[m.idStr] : (i + m.slot);
          });
          slots.push({
            slot: i + 1,
            label: c ? c.name.slice(0, 28) : `Formação ${i + 1}`,
            wins: 0,
            losses: 0,
            editedAt: 0,
            casasBySpecies: bySp,
          });
        }
        this.memory.rodizio = {
          teamSpeciesKey,
          mode: 'winrate',
          lossesToSwitch: 2,
          activeSlot: 1,
          slots,
        };
      }
      this.syncActiveCasasFromRodizioSlot(this.memory.rodizio.activeSlot, false);
      this.saveMemory();
      this.persistPlaybook();
    }
  }

  resolveSlotCasasMap(slotEntry) {
    const members = this.live.members;
    const raw = {};
    for (const m of members) {
      const c = optimizer.casaValida(slotEntry?.casasBySpecies?.[m.speciesId] ?? slotEntry?.casasBySpecies?.[String(m.speciesId)]);
      if (c != null) raw[m.idStr] = c;
    }
    return optimizer.normalizarCasasParaTime(members, raw);
  }

  syncActiveCasasFromRodizioSlot(slotNum, persist = true) {
    const rod = this.memory.rodizio;
    if (!rod || !Array.isArray(rod.slots)) return;
    const found = rod.slots.find((s) => Number(s.slot) === Number(slotNum));
    if (!found) return;
    rod.activeSlot = Number(found.slot);
    const map = this.resolveSlotCasasMap(found);
    this.live.activeCasas = map;
    this.live.previewCasas = { ...map };
    this.live.previewName = `Formação ${found.slot}${found.label ? ` · ${found.label}` : ''}`;
    if (persist) {
      this.saveMemory();
      this.persistPlaybook();
    }
  }

  pickUniqueReplacementForSlot(slotNum, candidates = []) {
    const members = this.live.members;
    const rod = this.memory.rodizio;
    if (!members.length || !candidates.length) return null;
    const usedSigsOtherSlots = new Set();
    let thisSlotSig = '';
    for (const sl of (rod?.slots || [])) {
      const sig = optimizer.assinaturaCasas(members, this.resolveSlotCasasMap(sl));
      if (Number(sl.slot) === Number(slotNum)) thisSlotSig = sig;
      else usedSigsOtherSlots.add(sig);
    }
    return candidates.find((c) => !usedSigsOtherSlots.has(c.sig) && c.sig !== thisSlotSig)
      || candidates.find((c) => c.sig !== thisSlotSig)
      || candidates[0];
  }

  buildRodizioSnapshot(candidates = []) {
    this.ensureRodizioState();
    const members = this.live.members;
    const rod = this.memory.rodizio;
    if (!members.length || !rod || !Array.isArray(rod.slots)) return null;

    const now = Date.now();
    const activeSlot = Math.max(1, Math.min(5, Number(rod.activeSlot) || 1));
    const lossesToSwitch = Math.max(1, Math.min(5, Number(rod.lossesToSwitch) || 2));
    const nextSlotInOrder = (activeSlot % 5) + 1;

    let totalWins = 0;
    let totalLosses = 0;

    const slotsView = rod.slots.map((sl) => {
      const slotNum = Number(sl.slot);
      const casasMap = this.resolveSlotCasasMap(sl);
      const casasList = members.map((m) => casasMap[m.idStr]);
      const sig = optimizer.assinaturaCasas(members, casasMap);
      const analysis = optimizer.analisarFormacaoV1588(members, casasMap, this.metaIndex, this.memory.speciesTelemetry);
      const wins = Math.max(0, Number(sl.wins) || 0);
      const losses = Math.max(0, Number(sl.losses) || 0);
      const games = wins + losses;
      totalWins += wins;
      totalLosses += losses;
      const wrPct = games > 0 ? Math.round((wins / games) * 100) : null;
      const netWins = wins - losses;

      let verdict = { code: 'testing', label: 'NOVA / EM TESTE', badgeCls: '', reason: 'Acumule ~15–20 partidas para validar o Winrate.' };
      if (games >= 10 && wrPct < 45) {
        verdict = {
          code: 'replace_now',
          label: 'TROCAR URGENTE',
          badgeCls: 'err',
          reason: `Drenando pontos (${wins}V·${losses}D, saldo ${netWins})! Sempre que a Formação ${slotNum === 1 ? 5 : slotNum - 1} perde ${lossesToSwitch} seguidas, o Rodízio cai aqui.`,
        };
      } else if ((games >= 20 && wrPct <= 51) || (games >= 8 && wrPct < 50) || (games === 0 && analysis.score < 62)) {
        verdict = {
          code: 'weak',
          label: 'MELHORAR (2ª PRIO)',
          badgeCls: 'warn',
          reason: games > 0
            ? `Winrate baixo (${wrPct}% em ${games}j) e nota tática ${analysis.score}/100 — vale substituir após corrigir o pior slot.`
            : `Nota geométrica baixa (${analysis.score}/100).`,
        };
      } else if (games >= 15 && wrPct >= 57) {
        verdict = {
          code: 'elite',
          label: 'ELITE · MANTER',
          badgeCls: 'ok',
          reason: `Melhor formação comprovada (+${netWins} vitórias de saldo em ${games}j). Não mexa nas casas dela!`,
        };
      } else if (games > 0) {
        verdict = {
          code: 'solid',
          label: 'ESTÁVEL',
          badgeCls: 'ok',
          reason: `Saldo positivo (+${netWins}V) em ${games} partidas.`,
        };
      }

      const editCooldownMinLeft = sl.editedAt && (now - sl.editedAt < 30 * 60_000)
        ? Math.max(1, Math.ceil((30 * 60_000 - (now - sl.editedAt)) / 60_000))
        : 0;

      const rep = this.pickUniqueReplacementForSlot(slotNum, candidates);

      return {
        slot: slotNum,
        label: sl.label || `Formação ${slotNum}`,
        isActive: slotNum === activeSlot,
        isNext: slotNum === nextSlotInOrder,
        wins,
        losses,
        games,
        wrPct,
        netWins,
        casasMap,
        casasList,
        sig,
        tacticalScore: analysis.score,
        alerts: analysis.alerts.slice(0, 2),
        notes: analysis.notes.slice(0, 1),
        verdict,
        editCooldownMinLeft,
        suggestedReplacement: rep ? {
          name: rep.name,
          score: rep.analysis?.score ?? 0,
          casas: rep.casas,
          casasList: rep.casasList,
          rationale: rep.rationale,
        } : null,
      };
    });

    const nextSlotObj = slotsView.find((s) => s.slot === nextSlotInOrder) || null;
    const worstSlot = [...slotsView].sort((a, b) => (a.wrPct ?? 55) - (b.wrPct ?? 55) || a.tacticalScore - b.tacticalScore)[0] || null;
    const bestSlot = [...slotsView].filter((s) => s.games >= 10).sort((a, b) => (b.wrPct ?? 0) - (a.wrPct ?? 0))[0] || null;
    const totalGames = totalWins + totalLosses;

    return {
      mode: rod.mode || 'winrate',
      lossesToSwitch,
      activeSlot,
      nextSlotInOrder,
      nextIsDanger: nextSlotObj?.verdict?.code === 'replace_now' || nextSlotObj?.verdict?.code === 'weak',
      totalWins,
      totalLosses,
      overallWrPct: totalGames > 0 ? Math.round((totalWins / totalGames) * 1000) / 10 : null,
      worstSlotNum: worstSlot?.verdict?.code === 'replace_now' || worstSlot?.verdict?.code === 'weak' ? worstSlot.slot : null,
      bestSlotNum: bestSlot?.slot || null,
      slots: slotsView,
    };
  }

  previewRodizioSlot(slotNum) {
    this.ensureRodizioState();
    const rod = this.memory.rodizio;
    const sl = rod?.slots?.find((s) => Number(s.slot) === Number(slotNum));
    if (!sl) return { ok: false, error: 'Slot inválido (use 1 a 5).' };
    this.live.previewCasas = this.resolveSlotCasasMap(sl);
    this.live.previewName = `Formação ${sl.slot}${sl.label ? ` · ${sl.label}` : ''}`;
    return { ok: true, state: this.getSnapshot() };
  }

  suggestReplacementForRodizioSlot(slotNum) {
    this.ensureRodizioState();
    const n = Number(slotNum);
    if (!(n >= 1 && n <= 5)) return { ok: false, error: 'Slot inválido.' };
    const cands = this.getCandidateFormations();
    const rep = this.pickUniqueReplacementForSlot(n, cands);
    if (!rep) return { ok: false, error: 'Nenhuma formação substituta disponível.' };
    this.live.previewCasas = { ...rep.casas };
    this.live.previewName = `Nova p/ Formação ${n} · ${rep.name}`;
    return { ok: true, suggested: rep, slot: n, state: this.getSnapshot() };
  }

  savePreviewIntoRodizioSlot(slotNum, { casas = null, label = '', resetStats = true, markActive = false } = {}) {
    this.ensureRodizioState();
    const members = this.live.members;
    const rod = this.memory.rodizio;
    const sl = rod?.slots?.find((s) => Number(s.slot) === Number(slotNum));
    if (!sl || !members.length) return { ok: false, error: 'Slot inválido ou time ainda não carregado.' };

    let nextMap = this.live.previewCasas;
    if (casas) {
      if (Array.isArray(casas)) {
        const v = optimizer.validarListaCasasStrict(members, casas);
        if (!v.ok) return { ok: false, error: v.error };
        nextMap = v.casas;
      } else {
        nextMap = optimizer.normalizarCasasParaTime(members, casas);
      }
    } else {
      nextMap = optimizer.normalizarCasasParaTime(members, nextMap);
    }

    const bySp = {};
    for (const m of members) {
      bySp[m.speciesId] = nextMap[m.idStr];
    }
    sl.casasBySpecies = bySp;
    const cleanLbl = String(label || this.live.previewName || '').replace(/^Nova p\/ Formação \d+\s*·\s*/i, '').replace(/^Formação \d+\s*·\s*/i, '').trim();
    if (cleanLbl) sl.label = cleanLbl.slice(0, 34);
    if (resetStats) {
      sl.wins = 0;
      sl.losses = 0;
      sl.editedAt = Date.now();
    }
    if (markActive || rod.activeSlot === sl.slot) {
      rod.activeSlot = sl.slot;
      this.live.activeCasas = { ...nextMap };
    }
    this.live.previewCasas = { ...nextMap };
    this.live.previewName = `Formação ${sl.slot} · ${sl.label}`;
    this.saveMemory();
    this.persistPlaybook();
    return { ok: true, slot: sl.slot, state: this.getSnapshot() };
  }

  updateRodizioSlotStats(slotNum, { wins, losses, label, setActive } = {}) {
    this.ensureRodizioState();
    const rod = this.memory.rodizio;
    const sl = rod?.slots?.find((s) => Number(s.slot) === Number(slotNum));
    if (!sl) return { ok: false, error: 'Slot inválido.' };
    if (wins != null && Number.isFinite(Number(wins))) sl.wins = Math.max(0, Math.round(Number(wins)));
    if (losses != null && Number.isFinite(Number(losses))) sl.losses = Math.max(0, Math.round(Number(losses)));
    if (typeof label === 'string' && label.trim()) sl.label = label.trim().slice(0, 34);
    if (setActive) {
      this.syncActiveCasasFromRodizioSlot(sl.slot, false);
    }
    this.saveMemory();
    this.persistPlaybook();
    return { ok: true, state: this.getSnapshot() };
  }

  updateRodizioConfig({ mode, lossesToSwitch, activeSlot } = {}) {
    this.ensureRodizioState();
    const rod = this.memory.rodizio;
    if (!rod) return { ok: false, error: 'Rodízio não inicializado.' };
    if (mode && ['winrate', 'fixo', 'aleatorio'].includes(String(mode))) rod.mode = String(mode);
    if (lossesToSwitch != null) rod.lossesToSwitch = Math.max(1, Math.min(10, Math.round(Number(lossesToSwitch) || 2)));
    if (activeSlot != null && Number(activeSlot) >= 1 && Number(activeSlot) <= 5) {
      this.syncActiveCasasFromRodizioSlot(Number(activeSlot), false);
    }
    this.saveMemory();
    this.persistPlaybook();
    return { ok: true, state: this.getSnapshot() };
  }

  mirrorPreviewFormation() {
    const members = this.live.members;
    if (!members.length) return { ok: false, error: 'Aguarde o Tracker carregar seus 5 Pokémon.' };
    this.live.previewCasas = optimizer.espelharFormacaoHorizontal(members, this.live.previewCasas);
    const baseName = String(this.live.previewName || 'Manual').replace(/\s*·\s*Espelho$/i, '');
    this.live.previewName = `${baseName} · Espelho`;
    return { ok: true, state: this.getSnapshot() };
  }

  resetPreviewToActive() {
    const members = this.live.members;
    if (!members.length) return { ok: false, error: 'Aguarde o Tracker carregar seus 5 Pokémon.' };
    this.live.previewCasas = optimizer.normalizarCasasParaTime(members, this.live.activeCasas);
    this.live.previewName = 'Atual em Uso';
    return { ok: true, state: this.getSnapshot() };
  }

  buildRodizioKit(candidates = []) {
    const members = this.live.members;
    if (!members.length || !candidates.length) return [];
    const primary = candidates[0];
    const mirroredCasas = optimizer.espelharFormacaoHorizontal(members, primary.casas);
    const mirrorSig = optimizer.assinaturaCasas(members, mirroredCasas);
    const mirrorAnalysis = optimizer.analisarFormacaoV1588(members, mirroredCasas, this.metaIndex, this.memory.speciesTelemetry);

    const kit = [
      {
        slotLabel: 'Tabuleiro 1 · Principal',
        name: primary.name,
        casas: primary.casas,
        casasList: members.map((m) => primary.casas[m.idStr]),
        score: primary.analysis?.score ?? 0,
        rationale: primary.rationale || 'Melhor pontuação geométrica v1.588 para sua equipe.',
      },
    ];

    if (mirrorSig !== primary.sig) {
      kit.push({
        slotLabel: 'Tabuleiro 2 · Espelho Anti-Snipe',
        name: `${primary.name} (Espelhado)`,
        casas: mirroredCasas,
        casasList: members.map((m) => mirroredCasas[m.idStr]),
        score: mirrorAnalysis.score,
        rationale: 'Inverte esquerda/direita mantendo a mesma geometria p/ impedir counter fixo no Rodízio.',
      });
    }

    const usedSigs = new Set([primary.sig, mirrorSig]);
    const third = candidates.find((c) => !usedSigs.has(c.sig));
    if (third) {
      kit.push({
        slotLabel: `Tabuleiro ${kit.length + 1} · Variação Tática`,
        name: third.name,
        casas: third.casas,
        casasList: members.map((m) => third.casas[m.idStr]),
        score: third.analysis?.score ?? 0,
        rationale: third.rationale || 'Alternativa complementar para variar ângulos de entrada.',
      });
    }
    return kit.slice(0, 3);
  }

  getTop200Explorers() {
    const members = this.live.members;
    if (!members.length || !this.metaIndex || !Array.isArray(this.metaIndex.formations)) return [];
    const myRanges = members.map((m) => m.alc).sort((a, b) => a - b);
    const myFamilies = new Set(members.map((m) => m.familyId));

    return this.metaIndex.formations
      .filter((f) => Array.isArray(f.pks) && f.pks.length === members.length)
      .map((f) => {
        const fRanges = f.pks.map((p) => p.alcance).sort((a, b) => a - b);
        let rangeDiff = 0;
        for (let i = 0; i < myRanges.length; i++) rangeDiff += Math.abs(myRanges[i] - fRanges[i]);
        const sharedPks = f.pks.filter((p) => myFamilies.has(p.familyId));
        const score = sharedPks.length * 5 - rangeDiff * 2.5 + Math.max(0, (200 - f.pos) / 90) + (f.wr || 0.5) * 2;
        return { f, score, sharedNames: sharedPks.map((p) => p.nome) };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map(({ f, sharedNames }) => {
        // Adapta as 5 casas do jogador Top 200 para os 5 Pokémon do nosso time respeitando família e alcance
        const rem = [...f.pks];
        const used = new Set();
        const adapted = {};
        const sortedM = [...members].sort((a, b) => (b.alc - a.alc) || (a.slot - b.slot));
        const left = [];
        for (const m of sortedM) {
          const ix = rem.findIndex((t) => t.familyId === m.familyId && !used.has(t.casa) && !(m.alc >= 3 && t.casa <= 13));
          if (ix >= 0) {
            const pick = rem.splice(ix, 1)[0];
            adapted[m.idStr] = pick.casa;
            used.add(pick.casa);
          } else {
            left.push(m);
          }
        }
        for (const m of left) {
          rem.sort((a, b) => Math.abs(a.alcance - m.alc) - Math.abs(b.alcance - m.alc));
          const pick = rem.find((t) => !used.has(t.casa) && !(m.alc >= 3 && t.casa <= 13)) || rem.find((t) => !used.has(t.casa));
          if (pick) {
            adapted[m.idStr] = pick.casa;
            used.add(pick.casa);
          }
        }
        const normAdapted = optimizer.normalizarCasasParaTime(members, adapted);
        return {
          pos: f.pos,
          nick: f.nick,
          pontos: f.pontos,
          wrPct: Math.round((f.wr || 0) * 1000) / 10,
          sharedNames,
          pks: f.pks.map((p) => {
            const fam = optimizer.familiaSpeciesId(p.speciesId);
            return {
              speciesId: p.speciesId,
              spriteId: fam > 0 && fam <= 1025 ? fam : p.speciesId,
              nome: p.nome,
              casa: p.casa,
              alc: p.alcance,
            };
          }),
          adaptedCasas: normAdapted,
          adaptedCasasList: members.map((m) => normAdapted[m.idStr]),
        };
      });
  }

  setPreviewFormation(casasListOrObj, name = 'Prévia Manual') {
    const members = this.live.members;
    if (!members.length) return { ok: false, error: 'Aguarde o Tracker carregar seus 5 Pokémon.' };
    if (Array.isArray(casasListOrObj)) {
      const v = optimizer.validarListaCasasStrict(members, casasListOrObj);
      if (!v.ok) return { ok: false, error: v.error };
      this.live.previewCasas = v.casas;
    } else {
      this.live.previewCasas = optimizer.normalizarCasasParaTime(members, casasListOrObj);
    }
    this.live.previewName = String(name || 'Prévia Manual');
    return { ok: true, state: this.getSnapshot() };
  }

  /**
   * Marca manualmente qual formação você colocou no jogo para rastrear Winrate real via Tracker!
   * NÃO envia nada ao jogo (100% manual e seguro).
   */
  markFormationActive(casasListOrObj, name = 'Formação Manual') {
    const members = this.live.members;
    if (!members.length) return { ok: false, error: 'Aguarde o Tracker carregar seus 5 Pokémon.' };
    let nextMap = {};
    if (Array.isArray(casasListOrObj)) {
      const v = optimizer.validarListaCasasStrict(members, casasListOrObj);
      if (!v.ok) return { ok: false, error: v.error };
      nextMap = v.casas;
    } else {
      nextMap = optimizer.normalizarCasasParaTime(members, casasListOrObj);
    }
    this.live.activeCasas = nextMap;
    this.live.previewCasas = { ...nextMap };
    this.live.previewName = String(name || 'Formação em Uso');

    const sig = optimizer.assinaturaCasas(members, nextMap);
    const id = `manual_${sig.replace(/[^0-9_]/g, '').slice(0, 32)}`;
    const entry = memMod.ensureFormationEntry(this.memory, {
      id,
      name: this.live.previewName,
      source: 'manual',
      casas: nextMap,
      members,
    });
    if (entry) {
      entry.name = this.live.previewName;
      if (entry.stats) entry.stats.lastUsedAt = Date.now();
      this.memory.currentFormationId = entry.id;
    }
    this.saveMemory();
    this.persistPlaybook();
    return { ok: true, state: this.getSnapshot() };
  }

  importJsonSuggestion(rawText) {
    const members = this.live.members;
    if (!members.length) return { ok: false, error: 'Aguarde o Tracker carregar seus 5 Pokémon.' };
    const m = String(rawText || '').match(/\{[\s\S]*\}/);
    if (!m) return { ok: false, error: 'Cole um JSON válido: {"casas":[...],"regra":"...","motivo":"..."}' };
    let parsed;
    try {
      parsed = JSON.parse(m[0]);
    } catch {
      return { ok: false, error: 'JSON inválido.' };
    }
    const v = optimizer.validarListaCasasStrict(members, parsed.casas);
    if (!v.ok) return { ok: false, error: v.error };
    this.live.previewCasas = v.casas;
    this.live.previewName = String(parsed.motivo || 'Sugestão IA (Manual)').slice(0, 48);
    if (parsed.regra && String(parsed.regra).trim()) {
      memMod.addLearning(this.memory, {
        model: 'manual-json',
        rule: String(parsed.regra).trim(),
        formationId: this.memory.currentFormationId,
      });
      this.saveMemory();
      this.persistPlaybook();
    }
    return { ok: true, casas: members.map((mb) => v.casas[mb.idStr]), state: this.getSnapshot() };
  }

  addManualLearning(ruleText) {
    const clean = String(ruleText || '').trim();
    if (!clean) return { ok: false, error: 'Digite uma lição curta.' };
    memMod.addLearning(this.memory, {
      model: 'manual',
      rule: clean,
      formationId: this.memory.currentFormationId,
    });
    this.saveMemory();
    this.persistPlaybook();
    return { ok: true, state: this.getSnapshot() };
  }

  buildCompactPrompt() {
    const members = this.live.members;
    const rankStr = this.live.rank
      ? `#${this.live.rank.posicao} · ${this.live.rank.pontos} PR · WR ${((this.live.rank.winrate || 0) * 100).toFixed(1)}%`
      : 'sem rank';
    const teamLines = members.map((m, idx) => {
      const c = this.live.activeCasas?.[m.idStr];
      const f = c != null ? `F${optimizer.CASAS_TABULEIRO[c]?.fileira}` : '?';
      const tel = this.memory.speciesTelemetry?.[String(m.speciesId)] || this.memory.speciesTelemetry?.[m.nome];
      const dmg = tel && tel.entries ? Math.round(tel.dmgSum / tel.entries) : 0;
      const z = tel ? tel.zeroDmg : 0;
      const top200 = this.metaIndex
        ? optimizer.preferenciaCasasParaMembro(m, this.metaIndex).exactTop.slice(0, 3).map((x) => `c${x.casa}`).join(',')
        : '';
      return `${idx + 1}.${m.nome}(alc=${m.alc}${m.pasNome ? `,${m.pasNome}` : ''}):c${c ?? '?'}(${f}) dmg=${dmg} z=${z}${top200 ? ` top200=[${top200}]` : ''}`;
    }).join('\n');
    const counters = this.live.counters.slice(0, 4).map((c) => `${c.nome}(${Math.round(c.winrate * 100)}%)`).join(', ');
    return [
      `PokeIdle PvP v1.588 (diag=1.5, Poison/Leech=mais longe) · ${this.live.nick} (${rankStr})`,
      `REGRA: NÃO trocar os 5 Pokémon. Retorne APENAS JSON {"casas":[c1,c2,c3,c4,c5],"regra":"...","motivo":"..."} com 5 casas únicas 0..29 (F0:0-5,F1:6-13,F2:14-21,F3:22-25,F4:26-29).`,
      `TIME:\n${teamLines}`,
      counters ? `COUNTERS: ${counters}` : '',
    ].filter(Boolean).join('\n');
  }

  getSnapshot() {
    const members = this.live.members;
    const previewCasas = optimizer.normalizarCasasParaTime(members, this.live.previewCasas);
    const activeCasas = optimizer.normalizarCasasParaTime(members, this.live.activeCasas);
    const previewAnalysis = optimizer.analisarFormacaoV1588(members, previewCasas, this.metaIndex, this.memory.speciesTelemetry);
    const candidates = this.getCandidateFormations();

    const membersView = members.map((m) => {
      const tel = this.memory.speciesTelemetry?.[String(m.speciesId)] || this.memory.speciesTelemetry?.[m.nome] || null;
      const pref = this.metaIndex ? optimizer.preferenciaCasasParaMembro(m, this.metaIndex) : null;
      const hm = optimizer.calcularHeatmapTop200(m, this.metaIndex);
      const hints = pref ? (pref.bestHints || []).slice(0, 4) : [];
      const entries = tel?.entries || 0;
      const zeroDmg = tel ? (tel.zeroDmg || 0) : 0;
      return {
        ...m,
        activeCasa: activeCasas[m.idStr],
        previewCasa: previewCasas[m.idStr],
        top200Casas: hints.map((x) => x.casa),
        top200Hints: hints,
        top200Source: pref?.hintSource || 'none',
        heatmap: hm.heat,
        heatmapLabel: hm.sourceLabel,
        entries,
        avgDmg: entries > 0 ? Math.round(tel.dmgSum / entries) : 0,
        survPct: entries > 0 ? Math.round((tel.survSum / entries) * 100) : null,
        zeroDmg,
        zeroRatePct: entries > 0 ? Math.round((zeroDmg / entries) * 100) : 0,
      };
    });

    const globalHm = optimizer.calcularHeatmapTop200(null, this.metaIndex);
    const rodizioKit = this.buildRodizioKit(candidates);
    const rodizio = this.buildRodizioSnapshot(candidates);
    const top200Explorers = this.getTop200Explorers();

    const trackedFormations = (Array.isArray(this.memory.formations) ? this.memory.formations : [])
      .filter((f) => f && ((f.stats?.wins || 0) + (f.stats?.losses || 0)) > 0)
      .sort((a, b) => ((b.stats?.wins || 0) + (b.stats?.losses || 0)) - ((a.stats?.wins || 0) + (a.stats?.losses || 0)))
      .slice(0, 8)
      .map((f) => {
        const wins = Number(f.stats?.wins) || 0;
        const losses = Number(f.stats?.losses) || 0;
        const games = wins + losses;
        return {
          id: f.id,
          name: f.name,
          wins,
          losses,
          games,
          wr: Math.round((wins / Math.max(1, games)) * 1000) / 10,
          isCurrent: f.id === this.memory.currentFormationId,
        };
      });

    return {
      manualOnly: true,
      nick: this.live.nick,
      rank: this.live.rank,
      members: membersView,
      activeCasas,
      previewCasas,
      previewName: this.live.previewName,
      previewAnalysis,
      candidates,
      rodizio,
      rodizioKit,
      top200Explorers,
      globalHeatmap: globalHm.heat,
      globalHeatmapLabel: globalHm.sourceLabel,
      trackedFormations,
      counters: this.live.counters,
      lastMatches: this.live.lastMatches,
      learnings: (this.memory.learnings || []).slice(0, 12),
      top200: {
        loaded: !!(this.metaIndex && this.metaIndex.totalFormacoes > 0),
        totalFormacoes: this.metaIndex?.totalFormacoes || 0,
        semana: this.metaIndex?.semana || null,
        fetchedAt: this.top200Cache?.fetchedAt || 0,
        error: this.top200Cache?.error || null,
      },
      fileiras: optimizer.FILEIRAS.map((f) => ({
        id: f.fileira,
        nome: `F${f.fileira}`,
        label: f.label,
        casas: optimizer.CASAS_TABULEIRO
          .filter((c) => c.fileira === f.fileira)
          .map((c) => c.casa),
      })),
      casasMeta: optimizer.CASAS_TABULEIRO,
    };
  }
}

module.exports = { PvpStudyService };
