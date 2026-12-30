(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PokeIdleRoutines = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Constantes oficiais verificadas em https://pokeidle.io/shared/passe-batalha.mjs
  const PASSE_DIAS = 30;
  const PASSE_NIVEL_MIN = 10;
  const PASSE_FUSO_MS = 3 * 60 * 60_000; // 03:00 UTC = 00:00 BRT
  const DIA_MS = 24 * 60 * 60_000;
  const VIP_PERMANENTE_MS = 4_000_000_000_000; // > ano 2096

  // IDs conhecidos de poções/revives/itens no PokeIdle (verificados em app.js + POKEIDLE_ITEMS_DB)
  const DEFAULT_HEAL_IDS = [201, 202, 203, 204, 70070];
  const DEFAULT_REVIVE_IDS = [205, 206];
  // Pedras comuns de evolução ("pedrões") — excluídas do filtro padrão de Loot Raro de Outland
  const COMMON_STONE_IDS = new Set([2, 23, 28, 31, 40, 45, 49, 53, 66, 71, 76, 87, 106, 109, 133, 139, 142, 209]);
  // Loots raros reais de Outland/Hunt (Chaves, Frag de Bike, Frag Shiny, Boss Token, Mega, TMs, Casas, Bikes, Boxes)
  const OUTLAND_RARE_LOOT_IDS = new Set([
    70000, // Bronze Boss Token
    70001, // PvP Ficha
    70011, // Key Fragment (Frag. de Chave)
    70012, // Shiny Stone Fragment
    70013, // Bicycle Fragment (Frag. de Bike)
    70014,
    70015, // Mega Stone Fragment
    40530, // AoE TM Disk Piece
    40575, // AoE TM Disk
    59194, // TM Disk Piece (Z-Move)
    70040, 70041, 70042, 70043, 70044, // Casas / Chaves
    70060, 70061, // Boxes
    70080, 70081, 70082, 70083, 70084, // Bicicletas
  ]);

  const DEFAULT_ITEM_NAMES = {
    201: 'Potion',
    202: 'Super Potion',
    203: 'Hyper Potion',
    204: 'Max Potion',
    205: 'Revive',
    206: 'Max Revive',
    40530: 'AoE TM Disk Piece',
    40575: 'AoE TM Disk',
    59194: 'TM Disk Piece (Z-Move)',
    70000: 'Bronze Boss Token',
    70001: 'Ficha PvP',
    70010: 'Escape Rope',
    70011: 'Key Fragment (Chave)',
    70012: 'Shiny Stone Fragment',
    70013: 'Bicycle Fragment (Bike)',
    70015: 'Mega Stone Fragment',
    70040: 'Common House',
    70041: 'Uncommon House',
    70042: 'Rare House',
    70043: 'Mythic House',
    70044: 'Legendary House',
    70060: 'Founder Box',
    70061: 'Co-Founder Box',
    70070: 'Golden Potion',
    70080: 'Common Bicycle',
    70081: 'Uncommon Bicycle',
    70082: 'Rare Bicycle',
    70083: 'Mythic Bicycle',
    70084: 'Legendary Bicycle',
  };

  function ehPedraComumEvolucao(itemId, nome = '', category = '') {
    const id = Number(itemId) || 0;
    if (COMMON_STONE_IDS.has(id)) return true;
    const n = String(nome || '').trim();
    if (/shiny\s*stone|mega\s*stone|fragment|frag\b/i.test(n)) return false;
    if (String(category || '').toLowerCase() === 'stone' && !(id >= 70020 && id <= 70039)) return true;
    if (/^(ancient|cocoon|crystal|darkness|earth|enigma|feather|fire|heart|ice|leaf|metal|punch|rock|sun|thunder|venom|water)\s+stone$/i.test(n)) return true;
    if (/^pedra\b/i.test(n) && !/shiny|mega|frag/i.test(n)) return true;
    return false;
  }

  /**
   * Identifica se um item é loot valioso de Outland (Chave, Frag de Bike, Frag Shiny/Mega, Boss Token, TM/AoE, Casa, Box)
   * excluindo pedras comuns de evolução ("pedrões"), poções, revives e pokébolas comuns.
   */
  function ehItemLootOutland({ itemId = 0, nome = '', category = '' } = {}) {
    const id = Number(itemId) || 0;
    const cat = String(category || '').toLowerCase();
    if (DEFAULT_HEAL_IDS.includes(id) || DEFAULT_REVIVE_IDS.includes(id)) return false;
    if (cat === 'heal' || cat === 'revive' || cat === 'ball') return false;
    if (ehPedraComumEvolucao(id, nome, cat)) return false;
    if (OUTLAND_RARE_LOOT_IDS.has(id)) return true;
    if (id >= 59200 && id <= 59260) return true; // TMs Elementais
    if (id >= 70020 && id <= 70039) return true; // Shiny Stones
    if (cat === 'rare_loot' || cat === 'tm' || cat === 'casa' || cat === 'bicicleta' || cat === 'box') return true;
    return /chave|key|bicicl|bike|frag|piece|token|disk|mega|box|bau|baú|caixa|shiny\s*stone|ovo|egg/i.test(String(nome || ''));
  }

  /**
   * Calcula progresso de XP e XP/h de um Pokémon específico da equipe (alinhado com progressoDeXp em app.js).
   */
  function calcularProgressoXpPokemon(pk, baseline = null, nowMs = Date.now()) {
    if (!pk || typeof pk !== 'object') return null;
    const xp = Number(pk.xp);
    const xpNivel = Number(pk.xpNivel);
    const xpProximo = Number(pk.xpProximo);
    const hasBar = Number.isFinite(xp) && Number.isFinite(xpNivel) && Number.isFinite(xpProximo) && xpProximo > xpNivel;
    const dentro = hasBar ? Math.max(0, xp - xpNivel) : 0;
    const faixa = hasBar ? Math.max(1, xpProximo - xpNivel) : 1;
    const pct = hasBar ? Math.min(100, Number(((dentro / faixa) * 100).toFixed(1))) : 0;

    let xpGanho = 0;
    let xpH = null;
    let etaMs = null;
    if (baseline && Number.isFinite(baseline.startXp) && Number.isFinite(xp)) {
      xpGanho = Math.max(0, xp - baseline.startXp);
      const elapsedMs = Math.max(0, nowMs - (Number(baseline.startAt) || nowMs));
      if (elapsedMs >= 15000) {
        xpH = xpGanho / (elapsedMs / 3600_000);
        const falta = hasBar ? Math.max(0, xpProximo - xp) : 0;
        if (xpH > 0 && falta > 0) etaMs = (falta / xpH) * 3600_000;
      }
    }
    return {
      id: String(pk.id ?? ''),
      speciesId: Number(pk.speciesId) || 0,
      nome: String(pk.nome || pk.name || `#${pk.speciesId || '?'}`),
      level: Number(pk.level) || 1,
      slot: pk.slot ?? null,
      active: !!pk.active,
      shiny: !!pk.shiny,
      xpShareHeld: !!pk.xpShareHeld,
      tmAoe: !!pk.tmAoe,
      tmElemental: pk.tmElemental || null,
      xp: Number.isFinite(xp) ? xp : 0,
      xpNivel: Number.isFinite(xpNivel) ? xpNivel : 0,
      xpProximo: Number.isFinite(xpProximo) ? xpProximo : 0,
      dentro,
      faixa,
      pct,
      xpGanho,
      xpH,
      etaMs,
    };
  }

  const OUTLAND_ACCOUNT_IDS = new Set(['c2', 'c3']);
  const STATUS_LABELS = {
    concluido: 'Concluído',
    pendente: 'Pendente',
    falha: 'Falha',
    atencao: 'Atenção',
  };

  function normalizarStatus(st) {
    const s = String(st || '').toLowerCase();
    if (s === 'concluido' || s === 'pendente' || s === 'falha' || s === 'atencao') return s;
    return 'pendente';
  }

  function diaDoPasse(ms) {
    return Math.floor((Number(ms) - PASSE_FUSO_MS) / DIA_MS);
  }

  function inicioDoDiaDoPasse(dia) {
    return Number(dia) * DIA_MS + PASSE_FUSO_MS;
  }

  function ehVipPermanente(vipAte, nowMs = Date.now()) {
    const ate = Number(vipAte) || 0;
    return ate >= VIP_PERMANENTE_MS || (ate > 0 && ate - nowMs > 10 * 365 * DIA_MS);
  }

  /**
   * Garante a regra de negócio: Kick é permitido APENAS na conta C1; no Mini-PC fica bloqueado por padrão
   * e só é liberado em C1 quando o Modo Viagem (`allowMiniKickTravel`) é ativado explicitamente pelo usuário.
   */
  function podeUsarKickNaConta({ isMini = false, accountId = '', allowMiniKickTravel = false } = {}) {
    if (String(accountId || '').trim().toLowerCase() !== 'c1') return false;
    if (isMini && !allowMiniKickTravel) return false;
    return true;
  }

  /**
   * Avalia o estado diário do Passe de Batalha de uma conta (alinhado com passe-batalha.mjs).
   */
  function avaliarPasseBatalha({
    connected = false,
    wsReady = false,
    level = 0,
    passe = null,
    serverNowMs = Date.now(),
    lastClaimResult = null,
  } = {}) {
    const now = Number(serverNowMs) || Date.now();
    const hoje = diaDoPasse(now);
    const viradaEm = inicioDoDiaDoPasse(hoje + 1);

    if (!connected || !wsReady) {
      return {
        status: 'pendente',
        podeResgatar: false,
        jaPegouHoje: false,
        vipAtivo: false,
        vipPendenteHoje: false,
        degrau: 0,
        hoje,
        viradaEm,
        detalhe: 'Conta desconectada ou aguardando WebSocket.',
      };
    }

    if (Number(level || 0) < PASSE_NIVEL_MIN && !passe) {
      return {
        status: 'atencao',
        podeResgatar: false,
        jaPegouHoje: false,
        vipAtivo: false,
        vipPendenteHoje: false,
        degrau: 0,
        hoje,
        viradaEm,
        detalhe: `Nível mínimo para o passe: ${PASSE_NIVEL_MIN}.`,
      };
    }

    const p = passe && typeof passe === 'object' ? passe : {};
    const ultimo = p.ultimo != null && Number.isFinite(Number(p.ultimo)) ? Number(p.ultimo) : null;
    const degrauSalvo = Number(p.degrau) || 0;

    let degrau = 1;
    let jaPegouHoje = false;
    if (ultimo != null && degrauSalvo >= 1) {
      if (ultimo === hoje) {
        degrau = degrauSalvo;
        jaPegouHoje = true;
      } else if (ultimo === hoje - 1) {
        degrau = degrauSalvo >= PASSE_DIAS ? 1 : degrauSalvo + 1;
      }
    }

    const vipAte = Number(p.vipAte) || 0;
    const vipAtivo = vipAte > now;
    const ultimoVip = p.ultimoVip != null && Number.isFinite(Number(p.ultimoVip)) ? Number(p.ultimoVip) : null;
    const vipPendenteHoje = vipAtivo && jaPegouHoje && ultimoVip !== hoje;
    const podeResgatar = (!jaPegouHoje || vipPendenteHoje) && Number(level || 0) >= PASSE_NIVEL_MIN;

    if (!podeResgatar && jaPegouHoje) {
      return {
        status: 'concluido',
        podeResgatar: false,
        jaPegouHoje: true,
        vipAtivo,
        vipPendenteHoje: false,
        degrau,
        hoje,
        viradaEm,
        detalhe: `Dia ${degrau}/${PASSE_DIAS} resgatado hoje.`,
      };
    }

    if (lastClaimResult && lastClaimResult.hoje === hoje && lastClaimResult.ok === false && lastClaimResult.error) {
      return {
        status: 'falha',
        podeResgatar: true,
        jaPegouHoje,
        vipAtivo,
        vipPendenteHoje,
        degrau,
        hoje,
        viradaEm,
        detalhe: `Falha ao resgatar dia ${degrau}: ${lastClaimResult.error}`,
      };
    }

    return {
      status: 'pendente',
      podeResgatar,
      jaPegouHoje,
      vipAtivo,
      vipPendenteHoje,
      degrau,
      hoje,
      viradaEm,
      detalhe: vipPendenteHoje
        ? `Prêmio VIP do dia ${degrau} disponível para resgate.`
        : `Dia ${degrau}/${PASSE_DIAS} disponível para resgate.`,
    };
  }

  /**
   * Avalia o estado do voto no IdleHub a partir de /idlehub/me e eventos votoCreditado.
   */
  function avaliarVotoIdleHub({
    connected = false,
    wsReady = false,
    voteData = null,
    lastError = null,
    lastCreditedAt = 0,
    nowMs = Date.now(),
  } = {}) {
    if (!connected || !wsReady) {
      return {
        status: 'pendente',
        podeVotar: false,
        esperaMs: 0,
        url: '',
        votos: 0,
        diamantes: 0,
        progressoPar: '0/0',
        detalhe: 'Conecte a conta para verificar o voto no IdleHub.',
      };
    }

    if (lastError && !voteData) {
      return {
        status: 'falha',
        podeVotar: false,
        esperaMs: 0,
        url: '',
        votos: 0,
        diamantes: 0,
        progressoPar: '0/0',
        detalhe: `Erro ao consultar IdleHub: ${lastError}`,
      };
    }

    if (!voteData || typeof voteData !== 'object') {
      return {
        status: 'pendente',
        podeVotar: false,
        esperaMs: 0,
        url: '',
        votos: 0,
        diamantes: 0,
        progressoPar: '0/0',
        detalhe: 'Clique em verificar para consultar o status do voto.',
      };
    }

    if (voteData.ativo === false) {
      return {
        status: 'atencao',
        podeVotar: false,
        esperaMs: 0,
        url: String(voteData.url || ''),
        votos: Number(voteData.votos) || 0,
        diamantes: Number(voteData.diamantes) || 0,
        progressoPar: `${Number(voteData.noPar) || 0}/${Number(voteData.votosPorDiamante) || 0}`,
        detalhe: 'Votação IdleHub temporariamente desativada no servidor.',
      };
    }

    const fetchedAt = Number(voteData.fetchedAt) || nowMs;
    const elapsed = Math.max(0, nowMs - fetchedAt);
    const esperaMs = Math.max(0, (Number(voteData.esperaMs) || 0) - elapsed);
    const votos = Number(voteData.votos) || 0;
    const diamantes = Number(voteData.diamantes) || 0;
    const noPar = Number(voteData.noPar) || 0;
    const porPar = Number(voteData.votosPorDiamante) || 0;
    const url = String(voteData.url || '');

    if (esperaMs > 0 || (lastCreditedAt && nowMs - lastCreditedAt < 12 * 3600_000)) {
      return {
        status: 'concluido',
        podeVotar: false,
        esperaMs,
        url,
        votos,
        diamantes,
        progressoPar: `${noPar}/${porPar}`,
        detalhe: esperaMs > 0
          ? `Voto computado · próximo em ${formatarDuracaoCurta(esperaMs)}`
          : 'Voto creditado recentemente.',
      };
    }

    return {
      status: lastError ? 'falha' : 'pendente',
      podeVotar: true,
      esperaMs: 0,
      url,
      votos,
      diamantes,
      progressoPar: `${noPar}/${porPar}`,
      detalhe: lastError
        ? `Falha no voto: ${lastError}`
        : 'Voto disponível no IdleHub (abre site oficial; requer confirmação/CAPTCHA do usuário).',
    };
  }

  /**
   * Avalia poções, revives e configurações de Auto-Poção / Auto-Revive por conta.
   */
  function avaliarPocoesERevive({
    connected = false,
    wsReady = false,
    automation = null,
    items = null,
    itemCatalog = null,
    minPotions = 30,
    minRevives = 15,
  } = {}) {
    if (!connected || !wsReady || !items) {
      return {
        status: 'pendente',
        autoPotion: null,
        autoRevive: null,
        autoVoltarHunt: null,
        hpLimiar: null,
        potionsSelectedQty: 0,
        potionsTotalQty: 0,
        revivesSelectedQty: 0,
        revivesTotalQty: 0,
        potionsList: [],
        revivesList: [],
        alertas: [],
        detalhe: 'Aguardando sincronização de inventário e automações.',
      };
    }

    const auto = automation && typeof automation === 'object' ? automation : {};
    const autoPotion = typeof auto.autoPotion === 'boolean' ? auto.autoPotion : null;
    const autoRevive = typeof auto.autoRevive === 'boolean' ? auto.autoRevive : null;
    const autoVoltarHunt = typeof auto.autoVoltarHunt === 'boolean' ? auto.autoVoltarHunt : null;
    const hpLimiar = auto.hpLimiar != null ? Number(auto.hpLimiar) : null;
    const potionIdsSel = Array.isArray(auto.potionIds) ? auto.potionIds.map(Number).filter(Number.isFinite) : [];
    const reviveIdsSel = Array.isArray(auto.reviveIds) ? auto.reviveIds.map(Number).filter(Number.isFinite) : [];

    const catalogArr = Array.isArray(itemCatalog) ? itemCatalog : Object.values(itemCatalog || {});
    const catById = new Map();
    for (const c of catalogArr) {
      if (c && c.id != null) catById.set(Number(c.id), c);
    }

    const healIds = new Set(DEFAULT_HEAL_IDS);
    const reviveIds = new Set(DEFAULT_REVIVE_IDS);
    for (const c of catalogArr) {
      const id = Number(c?.id);
      if (!Number.isFinite(id)) continue;
      const cat = String(c.category || c.categoria || '').toLowerCase();
      if (cat === 'heal') healIds.add(id);
      else if (cat === 'revive') reviveIds.add(id);
    }
    for (const id of potionIdsSel) healIds.add(id);
    for (const id of reviveIdsSel) reviveIds.add(id);

    const buildList = (idSet, selectedArr) => {
      const selSet = new Set(selectedArr);
      const out = [];
      for (const id of idSet) {
        const qty = Number(items[id] ?? items[String(id)] ?? 0) || 0;
        const meta = catById.get(id);
        const nome = String(meta?.nome || meta?.name || DEFAULT_ITEM_NAMES[id] || `Item #${id}`);
        if (qty > 0 || selSet.has(id) || id === 203 || id === 205 || id === 206) {
          out.push({ id, nome, qty, selected: selSet.has(id) });
        }
      }
      out.sort((a, b) => (b.selected - a.selected) || (b.qty - a.qty) || (a.id - b.id));
      return out;
    };

    const potionsList = buildList(healIds, potionIdsSel);
    const revivesList = buildList(reviveIds, reviveIdsSel);

    const potionsTotalQty = potionsList.reduce((s, x) => s + x.qty, 0);
    const revivesTotalQty = revivesList.reduce((s, x) => s + x.qty, 0);
    const potionsSelectedQty = potionIdsSel.length
      ? potionsList.filter((x) => x.selected).reduce((s, x) => s + x.qty, 0)
      : potionsTotalQty;
    const revivesSelectedQty = reviveIdsSel.length
      ? revivesList.filter((x) => x.selected).reduce((s, x) => s + x.qty, 0)
      : revivesTotalQty;

    const alertas = [];
    if (autoRevive === false) alertas.push('Auto-Revive desligado');
    if (autoRevive === true && reviveIdsSel.length === 0) alertas.push('Auto-Revive sem item marcado');
    if (revivesSelectedQty <= 0) alertas.push('Sem Revives no estoque');
    else if (revivesSelectedQty < minRevives) alertas.push(`Revives baixos (${revivesSelectedQty}/${minRevives})`);

    if (autoPotion === false) alertas.push('Auto-Poção desligada');
    if (autoPotion === true && potionIdsSel.length === 0) alertas.push('Auto-Poção sem poção marcada');
    if (potionsSelectedQty <= 0) alertas.push('Sem Poções no estoque');
    else if (potionsSelectedQty < minPotions) alertas.push(`Poções baixas (${potionsSelectedQty}/${minPotions})`);

    const status = alertas.length > 0 ? 'atencao' : 'concluido';
    return {
      status,
      autoPotion,
      autoRevive,
      autoVoltarHunt,
      hpLimiar,
      potionIdsSel,
      reviveIdsSel,
      potionsSelectedQty,
      potionsTotalQty,
      revivesSelectedQty,
      revivesTotalQty,
      potionsList,
      revivesList,
      alertas,
      detalhe: alertas.length
        ? alertas.join(' · ')
        : `Poções: ${potionsSelectedQty} (ON) · Revives: ${revivesSelectedQty} (ON)`,
    };
  }

  /**
   * Avalia vencimento do VIP e dispara alerta configurável antes de expirar.
   */
  function avaliarVipConta({
    connected = false,
    wsReady = false,
    vip = null,
    passeVipAte = 0,
    warnHours = 48,
    nowMs = Date.now(),
  } = {}) {
    const thresholdHours = Math.max(1, Math.min(720, Number(warnHours) || 48));
    const thresholdMs = thresholdHours * 3600_000;

    if (!connected || !wsReady || !vip) {
      return {
        status: 'pendente',
        ativo: false,
        permanente: false,
        vipAte: 0,
        restanteMs: 0,
        passeVipAtivo: false,
        passeVipAte: 0,
        passeVipRestanteMs: 0,
        warnHours: thresholdHours,
        expirandoEmBreve: false,
        detalhe: 'Aguardando status VIP da conta.',
      };
    }

    const vipAte = Number(vip.vipAte) || 0;
    const permanente = !!vip.ativo && ehVipPermanente(vipAte, nowMs);
    const restanteMs = permanente ? Number.MAX_SAFE_INTEGER : Math.max(0, vipAte - nowMs);
    const ativo = !!vip.ativo && (permanente || restanteMs > 0);

    const pvAte = Number(passeVipAte) || 0;
    const passeVipRestanteMs = Math.max(0, pvAte - nowMs);
    const passeVipAtivo = passeVipRestanteMs > 0;

    if (!ativo) {
      return {
        status: 'atencao',
        ativo: false,
        permanente: false,
        vipAte,
        restanteMs: 0,
        passeVipAtivo,
        passeVipAte: pvAte,
        passeVipRestanteMs,
        warnHours: thresholdHours,
        expirandoEmBreve: false,
        detalhe: 'VIP inativo ou expirado.',
      };
    }

    if (permanente) {
      return {
        status: 'concluido',
        ativo: true,
        permanente: true,
        vipAte,
        restanteMs,
        passeVipAtivo,
        passeVipAte: pvAte,
        passeVipRestanteMs,
        warnHours: thresholdHours,
        expirandoEmBreve: false,
        detalhe: 'VIP Permanente ativo.',
      };
    }

    const expirandoEmBreve = restanteMs <= thresholdMs;
    const tempoTxt = formatarDuracaoCurta(restanteMs);
    return {
      status: expirandoEmBreve ? 'atencao' : 'concluido',
      ativo: true,
      permanente: false,
      vipAte,
      restanteMs,
      passeVipAtivo,
      passeVipAte: pvAte,
      passeVipRestanteMs,
      warnHours: thresholdHours,
      expirandoEmBreve,
      detalhe: expirandoEmBreve
        ? `VIP acaba em ${tempoTxt} (aviso <= ${thresholdHours}h)`
        : `VIP ativo · restam ${tempoTxt}`,
    };
  }

  /**
   * Identifica se uma conta/zona pertence a Outland.
   */
  function ehContaOuZonaOutland(accountId, zone = '') {
    if (OUTLAND_ACCOUNT_IDS.has(String(accountId || '').toLowerCase())) return true;
    return /outland/i.test(String(zone || ''));
  }

  /**
   * Registra drops de itens (especialmente Outland) em estrutura leve sem vazamento de memória.
   */
  function registrarDropsItens(store, dropsList, ctx = {}) {
    const base = store && typeof store === 'object' ? store : { recent: [], totalsByAccount: {} };
    if (!Array.isArray(base.recent)) base.recent = [];
    if (!base.totalsByAccount || typeof base.totalsByAccount !== 'object') base.totalsByAccount = {};

    const accountId = String(ctx.accountId || 'c1').toLowerCase();
    const accountLabel = String(ctx.accountLabel || accountId.toUpperCase());
    const zone = String(ctx.zone || '');
    const inventoryItems = ctx.inventoryItems && typeof ctx.inventoryItems === 'object' ? ctx.inventoryItems : null;
    const isOutland = ctx.isOutland != null ? !!ctx.isOutland : ehContaOuZonaOutland(accountId, zone);
    const now = Number(ctx.nowMs) || Date.now();

    if (!base.totalsByAccount[accountId]) base.totalsByAccount[accountId] = {};
    const accMap = base.totalsByAccount[accountId];

    for (const raw of Array.isArray(dropsList) ? dropsList : []) {
      if (!raw) continue;
      const itemId = Number(raw.itemId || raw.id) || 0;
      const nome = String(raw.nome || raw.name || DEFAULT_ITEM_NAMES[itemId] || (itemId ? `Item #${itemId}` : 'Item')).trim();
      const qtd = Math.max(1, Number(raw.qtd || raw.qty || 1));
      const collected = raw.collected !== false;
      const estadoColeta = collected ? 'coletado' : 'pendente';
      const isRareOutlandLoot = ehItemLootOutland({ itemId, nome, category: raw.category || '' });
      const key = itemId > 0 ? `id:${itemId}` : `n:${nome.toLowerCase()}`;
      const invQty = inventoryItems && itemId > 0 ? Number(inventoryItems[itemId] ?? inventoryItems[String(itemId)] ?? 0) : null;

      const prev = accMap[key] || {
        key,
        accountId,
        accountLabel,
        itemId,
        nome,
        qtdSessao: 0,
        qtdInventario: invQty,
        estadoColeta,
        isOutland,
        isRareOutlandLoot,
        zone,
        lastDropAt: 0,
      };
      prev.accountLabel = accountLabel;
      prev.nome = nome;
      prev.qtdSessao = (Number(prev.qtdSessao) || 0) + qtd;
      if (invQty != null) prev.qtdInventario = invQty;
      prev.estadoColeta = estadoColeta;
      prev.isOutland = prev.isOutland || isOutland;
      prev.isRareOutlandLoot = prev.isRareOutlandLoot || isRareOutlandLoot;
      if (zone) prev.zone = zone;
      prev.lastDropAt = now;
      accMap[key] = prev;

      base.recent.unshift({
        id: `${now}-${accountId}-${key}-${Math.random().toString(36).slice(2, 6)}`,
        accountId,
        accountLabel,
        itemId,
        nome,
        qtd,
        qtdInventario: invQty,
        estadoColeta,
        isOutland,
        isRareOutlandLoot,
        zone,
        ts: now,
      });
    }

    if (base.recent.length > 150) base.recent.length = 150;
    return base;
  }

  /**
   * Sincroniza contagens atuais de inventário sobre os itens já rastreados + adiciona itens relevantes de Outland do inventário.
   */
  function sincronizarInventarioDrops(store, { accountId, accountLabel, zone = '', items = null, itemCatalog = null, nowMs = Date.now() } = {}) {
    const base = store && typeof store === 'object' ? store : { recent: [], totalsByAccount: {} };
    if (!Array.isArray(base.recent)) base.recent = [];
    if (!base.totalsByAccount || typeof base.totalsByAccount !== 'object') base.totalsByAccount = {};
    const accId = String(accountId || '').toLowerCase();
    if (!accId || !items || typeof items !== 'object') return base;

    if (!base.totalsByAccount[accId]) base.totalsByAccount[accId] = {};
    const accMap = base.totalsByAccount[accId];
    const isOutlandAcc = ehContaOuZonaOutland(accId, zone);

    // Atualiza quantidade em estoque dos itens já dropados na sessão (zera se saiu da mochila)
    for (const entry of Object.values(accMap)) {
      if (entry.itemId > 0) {
        entry.qtdInventario = items[entry.itemId] !== undefined ? (Number(items[entry.itemId]) || 0) : 0;
      }
    }

    // Em contas Outland, espelha SOMENTE loots raros reais (Chave, Frag de Bike, Frag Shiny/Mega, Boss Token, TMs, Casas, Bikes) — nunca pedrões comuns!
    if (isOutlandAcc) {
      const catById = new Map();
      for (const c of Array.isArray(itemCatalog) ? itemCatalog : Object.values(itemCatalog || {})) {
        if (c && c.id != null) catById.set(Number(c.id), c);
      }
      for (const [idStr, qtyRaw] of Object.entries(items)) {
        const itemId = Number(idStr);
        const qty = Number(qtyRaw) || 0;
        if (!Number.isFinite(itemId) || qty <= 0) continue;
        const meta = catById.get(itemId);
        const cat = String(meta?.category || meta?.categoria || '').toLowerCase();
        const nome = String(meta?.nome || meta?.name || DEFAULT_ITEM_NAMES[itemId] || `Item #${itemId}`);
        if (!ehItemLootOutland({ itemId, nome, category: cat })) continue;
        const key = `id:${itemId}`;
        if (!accMap[key]) {
          accMap[key] = {
            key,
            accountId: accId,
            accountLabel: String(accountLabel || accId.toUpperCase()),
            itemId,
            nome,
            qtdSessao: 0,
            qtdInventario: qty,
            estadoColeta: 'em_estoque',
            isOutland: true,
            isRareOutlandLoot: true,
            zone,
            lastDropAt: 0,
            syncedAt: nowMs,
          };
        } else {
          accMap[key].qtdInventario = qty;
          accMap[key].isRareOutlandLoot = true;
          accMap[key].syncedAt = nowMs;
        }
      }
    }

    return base;
  }

  /**
   * Controle de deduplicação para resgates Twitch e Kick.
   */
  function chaveLedgerResgate({ platform, accountId, channel, bonusId }) {
    return [
      String(platform || '').toLowerCase(),
      String(accountId || '').toLowerCase(),
      String(channel || '').toLowerCase(),
      String(bonusId || '').toLowerCase(),
    ].join(':');
  }

  function jaResgatadoRecentemente(ledger, entry, cooldownMs = 45 * 60_000, nowMs = Date.now()) {
    const map = ledger && typeof ledger === 'object' ? ledger : {};
    const key = chaveLedgerResgate(entry);
    const prev = map[key];
    if (!prev) return false;
    if (prev.status !== 'concluido') return false;
    return nowMs - (Number(prev.ts) || 0) < cooldownMs;
  }

  function registrarResgateLedger(ledger, entry, nowMs = Date.now()) {
    const map = ledger && typeof ledger === 'object' ? { ...ledger } : {};
    const key = chaveLedgerResgate(entry);
    map[key] = {
      key,
      accountId: String(entry.accountId || '').toLowerCase(),
      platform: String(entry.platform || '').toLowerCase(),
      channel: String(entry.channel || '').toLowerCase(),
      bonusId: String(entry.bonusId || ''),
      bonusName: String(entry.bonusName || entry.bonusId || ''),
      cost: Number(entry.cost) || 0,
      status: normalizarStatus(entry.status),
      error: entry.error ? String(entry.error).slice(0, 180) : null,
      ts: nowMs,
    };
    // Limita o histórico em disco para manter consumo de RAM mínimo
    const entries = Object.values(map);
    if (entries.length > 200) {
      entries.sort((a, b) => (b.ts || 0) - (a.ts || 0));
      const trimmed = {};
      for (const e of entries.slice(0, 160)) trimmed[e.key] = e;
      return trimmed;
    }
    return map;
  }

  /**
   * Avalia a saúde operacional em tempo real de uma conta (Local ou Mini-PC),
   * detectando tela de Login, CAPTCHA/Turnstile, queda de WebSocket, travamento
   * e estado da Fila Automática PvP na Conta 1.
   */
  function avaliarSaudeConta({
    accountId = 'c1',
    connected = false,
    wsReady = false,
    nick = '',
    videoMode = 'headless',
    connectedAt = 0,
    lastWsMsgAt = 0,
    lastProgressAt = 0,
    updatedAt = 0,
    loginRequired = false,
    captchaRequired = false,
    sessionTaken = false,
    ipLimitReached = false,
    loadingBoot = false,
    wsCloseCode = 0,
    socketAlertText = '',
    pageUrl = '',
    pvpAutoFila = null,
    pvpEmFila = null,
    zone = '',
    nowMs = Date.now(),
  } = {}) {
    const id = String(accountId || 'c1').toLowerCase();
    const now = Number(nowMs) || Date.now();
    const connAt = Number(connectedAt) || 0;
    const msgAt = Number(lastWsMsgAt) || 0;
    const refSignalAt = msgAt || Number(updatedAt) || connAt;
    const lastSignalAgeSec = refSignalAt > 0 ? Math.max(0, Math.floor((now - refSignalAt) / 1000)) : null;
    const cleanZone = String(zone || '');

    const make = (state, status, ok, loggedIn, badge, detail) => ({
      state,
      status: normalizarStatus(status),
      ok: !!ok,
      loggedIn: !!loggedIn,
      badge,
      detail,
      videoMode: String(videoMode || 'headless'),
      pvpAutoFila: typeof pvpAutoFila === 'boolean' ? pvpAutoFila : null,
      pvpEmFila: typeof pvpEmFila === 'boolean' ? pvpEmFila : null,
      zone: cleanZone,
      pageUrl: String(pageUrl || ''),
      lastSignalAgeSec,
      lastProgressAt: Number(lastProgressAt) || 0,
      needsAttention: status === 'falha' || status === 'atencao',
    });

    if (!connected) {
      return make('offline', 'pendente', false, false, 'Offline', 'Conta desconectada.');
    }
    if (captchaRequired) {
      return make(
        'captcha_required',
        'falha',
        false,
        false,
        'CAPTCHA',
        'Verificação Turnstile/CAPTCHA aberta — abra Ver ou Print para concluir manualmente.',
      );
    }
    if (sessionTaken && !wsReady) {
      return make(
        'session_taken',
        'falha',
        false,
        true,
        'Sessão Tomada',
        `Conta aberta em outra aba/aparelho (código ${Number(wsCloseCode) || 4001}) — feche a outra aba e clique em Voltar p/ Mini-PC.`,
      );
    }
    if (ipLimitReached && !wsReady) {
      return make(
        'ip_limit',
        'falha',
        false,
        true,
        'Limite de IP',
        socketAlertText || 'Limite de contas online no mesmo IP atingido — feche outra aba na mesma rede.',
      );
    }
    if (loginRequired && !loadingBoot) {
      return make(
        'need_login',
        'falha',
        false,
        false,
        'Precisa Login',
        socketAlertText
          ? `Sessão encerrada (${socketAlertText}) — abra Ver/Print no Mini-PC para entrar novamente.`
          : 'Conta parada na tela de login — abra Ver/Print para entrar ou puxe p/ Aqui.',
      );
    }
    if (loadingBoot && !wsReady) {
      return make('connecting', 'pendente', false, false, 'Carregando...', 'Carregando catálogos e conectando WebSocket do jogo...');
    }
    if (!wsReady || !String(nick || '').trim()) {
      const ageConn = connAt > 0 ? Math.max(0, now - connAt) : 30_000;
      if (ageConn < 25_000) {
        return make('connecting', 'pendente', false, false, 'Conectando...', 'Aguardando login e WebSocket do jogo...');
      }
      return make(
        'ws_offline',
        'falha',
        false,
        false,
        'Sem WebSocket',
        'Sem WebSocket/personagem há mais de 25s (pode estar deslogada ou sem rede).',
      );
    }
    if (msgAt > 0 && now - msgAt >= 120_000) {
      return make(
        'stalled',
        'atencao',
        false,
        true,
        'Sem sinal',
        `Sem eventos do WebSocket há ${formatarDuracaoCurta(now - msgAt)} — verifique se a aba travou.`,
      );
    }
    if (id === 'c1' && pvpAutoFila === false) {
      return make(
        'pvp_auto_off',
        'atencao',
        true,
        true,
        'Fila PvP OFF',
        'Conta conectada, mas a Fila Automática PvP está desligada.',
      );
    }
    const okDetail = id === 'c1' && pvpAutoFila === true
      ? (pvpEmFila ? 'WebSocket OK · Na fila PvP' : 'WebSocket OK · Fila PvP ON')
      : (cleanZone ? `WebSocket OK · ${cleanZone}` : 'WebSocket e farm ativos');
    return make('healthy', 'concluido', true, true, 'Rodando OK', okDetail);
  }

  /**
   * Gera lista enxuta e priorizada de alertas sem poluir a tela.
   */
  function construirAlertasPrioritarios({ accounts = [], redemptions = [], maxItems = 6 } = {}) {
    const alerts = [];
    const seen = new Set();
    const push = (priority, status, scope, text, extra = null) => {
      const k = `${status}|${scope}|${text}`;
      if (seen.has(k)) return;
      seen.add(k);
      alerts.push({
        priority,
        status: normalizarStatus(status),
        scope,
        text,
        ...(extra && typeof extra === 'object' ? extra : {}),
      });
    };

    for (const acc of accounts) {
      const code = String(acc.id || '').toUpperCase();
      const hostTag = acc.source === 'mini-pc' ? 'Mini-PC' : 'PC';
      const h = acc.health;
      if (acc.connected && h && (h.state === 'captcha_required' || h.state === 'need_login' || h.state === 'session_taken' || h.state === 'ip_limit' || h.state === 'ws_offline')) {
        push(0, 'falha', `${code}·${hostTag}`, h.detail, {
          accountId: String(acc.id || '').toLowerCase(),
          source: acc.source || 'local',
          healthState: h.state,
          jumpTab: acc.source === 'mini-pc' ? 'minipc' : 'rotina',
        });
      } else if (acc.connected && h && h.state === 'stalled') {
        push(1, 'atencao', `${code}·${hostTag}`, h.detail, {
          accountId: String(acc.id || '').toLowerCase(),
          source: acc.source || 'local',
          healthState: h.state,
          jumpTab: acc.source === 'mini-pc' ? 'minipc' : 'rotina',
        });
      } else if (acc.connected && h && h.state === 'pvp_auto_off') {
        push(1, 'atencao', `${code}·${hostTag}`, 'Fila Automática PvP desligada — clique para verificar/ativar.', {
          accountId: String(acc.id || '').toLowerCase(),
          source: acc.source || 'local',
          healthState: h.state,
          jumpTab: acc.source === 'mini-pc' ? 'minipc' : 'pvpagent',
        });
      }
      if (acc.vip?.expirandoEmBreve) {
        push(1, 'atencao', code, `VIP: ${acc.vip.detalhe}`);
      } else if (acc.connected && acc.wsReady && acc.vip && !acc.vip.ativo) {
        push(2, 'atencao', code, 'VIP inativo/expirado');
      }
      if (acc.potions?.status === 'atencao' && acc.potions.alertas?.length) {
        push(2, 'atencao', code, acc.potions.alertas.slice(0, 2).join(' · '));
      }
      if (acc.battlePass?.status === 'falha') {
        push(2, 'falha', code, acc.battlePass.detalhe);
      } else if (acc.battlePass?.podeResgatar) {
        push(4, 'pendente', code, `Passe dia ${acc.battlePass.degrau} pronto p/ resgatar`);
      }
      if (acc.idleHubVote?.status === 'falha') {
        push(3, 'falha', code, acc.idleHubVote.detalhe);
      } else if (acc.idleHubVote?.podeVotar) {
        push(5, 'pendente', code, 'Voto IdleHub disponível');
      }
    }

    for (const r of Array.isArray(redemptions) ? redemptions : []) {
      if (r.status === 'falha') {
        push(2, 'falha', `${String(r.accountId || '').toUpperCase()}·${r.platform}`, `${r.bonusName || 'Bônus'}: ${r.error || 'falhou'}`);
      } else if (r.status === 'atencao') {
        push(3, 'atencao', `${String(r.accountId || '').toUpperCase()}·${r.platform}`, r.error || r.bonusName || 'Requer atenção');
      }
    }

    alerts.sort((a, b) => a.priority - b.priority);
    return alerts.slice(0, Math.max(1, Number(maxItems) || 6));
  }

  function formatarDuracaoCurta(ms) {
    const seg = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const d = Math.floor(seg / 86400);
    const h = Math.floor((seg % 86400) / 3600);
    const m = Math.floor((seg % 3600) / 60);
    if (d >= 1) return `${d}d ${h}h`;
    if (h >= 1) return `${h}h ${m}m`;
    if (m >= 1) return `${m}m`;
    return `${seg}s`;
  }

  return {
    PASSE_DIAS,
    PASSE_NIVEL_MIN,
    PASSE_FUSO_MS,
    DIA_MS,
    DEFAULT_HEAL_IDS,
    DEFAULT_REVIVE_IDS,
    COMMON_STONE_IDS,
    OUTLAND_RARE_LOOT_IDS,
    DEFAULT_ITEM_NAMES,
    OUTLAND_ACCOUNT_IDS,
    STATUS_LABELS,
    ehPedraComumEvolucao,
    ehItemLootOutland,
    calcularProgressoXpPokemon,
    normalizarStatus,
    diaDoPasse,
    inicioDoDiaDoPasse,
    ehVipPermanente,
    podeUsarKickNaConta,
    avaliarPasseBatalha,
    avaliarVotoIdleHub,
    avaliarPocoesERevive,
    avaliarVipConta,
    avaliarSaudeConta,
    ehContaOuZonaOutland,
    registrarDropsItens,
    sincronizarInventarioDrops,
    chaveLedgerResgate,
    jaResgatadoRecentemente,
    registrarResgateLedger,
    construirAlertasPrioritarios,
    formatarDuracaoCurta,
  };
}));
