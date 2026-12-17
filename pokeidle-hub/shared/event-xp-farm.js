(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PokeIdleEventXpFarm = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ALT_ACCOUNT_IDS = ['c2', 'c3', 'c4'];
  const RULE_MODES = new Set(['xp_gt_farm', 'xp_only', 'custom', 'any_xp']);
  const XP_METRICS = new Set(['trainer', 'pokemon', 'max']);
  const OVERRIDE_MODES = new Set(['auto', 'force_xp', 'force_farm']);
  const ACC_OVERRIDES = new Set(['inherit', 'force_xp', 'force_farm']);

  function normalizarSlug(raw) {
    const s = String(raw || '').trim();
    return s.replace(/[^a-zA-Z0-9_.\-]/g, '').slice(0, 80);
  }

  function createDefaultAccountConfig() {
    return {
      enabled: true,
      xpHuntMode: 'auto', // 'auto' | 'manual'
      xpHuntSlug: '',
      homeHuntSlug: '',
      autoRestoreHome: true,
      override: 'inherit', // 'inherit' | 'force_xp' | 'force_farm'
    };
  }

  const DEFAULT_EVENT_XP_CONFIG = {
    enabled: false,
    overrideMode: 'auto', // 'auto' | 'force_xp' | 'force_farm'
    ruleMode: 'xp_gt_farm', // 'xp_gt_farm' | 'xp_only' | 'custom' | 'any_xp'
    xpMetric: 'trainer', // 'trainer' | 'pokemon' | 'max'
    minXpPct: 20,
    maxFarmPct: 0,
    accounts: {
      c2: createDefaultAccountConfig(),
      c3: createDefaultAccountConfig(),
      c4: createDefaultAccountConfig(),
    },
  };

  function normalizarContaConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: src.enabled !== false,
      xpHuntMode: src.xpHuntMode === 'manual' ? 'manual' : 'auto',
      xpHuntSlug: normalizarSlug(src.xpHuntSlug),
      homeHuntSlug: normalizarSlug(src.homeHuntSlug),
      autoRestoreHome: src.autoRestoreHome !== false,
      override: ACC_OVERRIDES.has(src.override) ? src.override : 'inherit',
    };
  }

  function normalizarConfigEventoXp(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const accounts = {};
    for (const id of ALT_ACCOUNT_IDS) {
      accounts[id] = normalizarContaConfig(src.accounts?.[id]);
    }
    return {
      enabled: !!src.enabled,
      overrideMode: OVERRIDE_MODES.has(src.overrideMode) ? src.overrideMode : 'auto',
      ruleMode: RULE_MODES.has(src.ruleMode) ? src.ruleMode : 'xp_gt_farm',
      xpMetric: XP_METRICS.has(src.xpMetric) ? src.xpMetric : 'trainer',
      minXpPct: Math.max(0, Math.min(1000, Math.round(Number(src.minXpPct ?? 20) || 0))),
      maxFarmPct: Math.max(0, Math.min(1000, Math.round(Number(src.maxFarmPct ?? 0) || 0))),
      accounts,
    };
  }

  /**
   * Normaliza o objeto `estado.evento` enviado pelo PokeIdle.
   * No cliente oficial: { xpTreinadorPct, xpPokemonPct, farmPct, terminaEm, minutos }.
   */
  function normalizarEventoAtivo(ev, serverNowMs = Date.now()) {
    const now = Number(serverNowMs) || Date.now();
    if (!ev || typeof ev !== 'object') {
      return {
        active: false,
        xpTreinadorPct: 0,
        xpPokemonPct: 0,
        farmPct: 0,
        terminaEm: 0,
        restanteMs: 0,
        minutos: 0,
        label: 'Sem evento ativo',
      };
    }
    const terminaEm = Number(ev.terminaEm) || 0;
    const restanteMs = terminaEm > 0 ? Math.max(0, terminaEm - now) : 0;
    const xpTreinadorPct = Math.max(0, Number(ev.xpTreinadorPct) || 0);
    const xpPokemonPct = Math.max(0, Number(ev.xpPokemonPct) || 0);
    const farmPct = Math.max(0, Number(ev.farmPct) || 0);
    const temBonus = xpTreinadorPct > 0 || xpPokemonPct > 0 || farmPct > 0;
    const active = temBonus && (terminaEm === 0 || restanteMs > 0);

    if (!active) {
      return {
        active: false,
        xpTreinadorPct: 0,
        xpPokemonPct: 0,
        farmPct: 0,
        terminaEm: 0,
        restanteMs: 0,
        minutos: 0,
        label: 'Sem evento ativo',
      };
    }

    const partes = [];
    if (xpTreinadorPct && xpTreinadorPct === xpPokemonPct) {
      partes.push(`+${xpTreinadorPct}% XP`);
    } else {
      if (xpTreinadorPct) partes.push(`+${xpTreinadorPct}% XP Tr.`);
      if (xpPokemonPct) partes.push(`+${xpPokemonPct}% XP Pk.`);
    }
    if (farmPct) partes.push(`+${farmPct}% Farm`);

    return {
      active: true,
      xpTreinadorPct,
      xpPokemonPct,
      farmPct,
      terminaEm,
      restanteMs,
      minutos: Number(ev.minutos) || 0,
      label: partes.join(' · ') || 'Evento ativo',
    };
  }

  function extrairXpRelevanteEvento(eventoInfo, metric = 'trainer') {
    if (!eventoInfo || !eventoInfo.active) return 0;
    const tr = Number(eventoInfo.xpTreinadorPct) || 0;
    const pk = Number(eventoInfo.xpPokemonPct) || 0;
    if (metric === 'pokemon') return pk;
    if (metric === 'max') return Math.max(tr, pk);
    return tr > 0 ? tr : pk;
  }

  /**
   * Decide se uma conta alternativa (C2–C4) deve ficar em Farm de XP ('xp') ou Farm Padrão ('farm').
   */
  function avaliarDecisaoEvento({ config, accountId, eventoInfo, serverNowMs = Date.now() } = {}) {
    const id = String(accountId || '').toLowerCase();
    if (!ALT_ACCOUNT_IDS.includes(id)) {
      return { targetMode: 'keep', shouldUseXp: false, ruleMatched: false, xpPct: 0, farmPct: 0, reason: 'Somente contas alternativas (C2–C4).' };
    }

    const cfg = normalizarConfigEventoXp(config);
    const accCfg = cfg.accounts[id];
    const ev = eventoInfo && typeof eventoInfo.active === 'boolean'
      ? eventoInfo
      : normalizarEventoAtivo(eventoInfo, serverNowMs);

    const xpPct = extrairXpRelevanteEvento(ev, cfg.xpMetric);
    const farmPct = Number(ev.farmPct) || 0;

    // 1) Override por conta tem precedência máxima
    if (accCfg.override === 'force_xp') {
      return { targetMode: 'xp', shouldUseXp: true, ruleMatched: true, xpPct, farmPct, reason: 'Override manual da conta: Forçar Farm de XP.' };
    }
    if (accCfg.override === 'force_farm') {
      return { targetMode: 'farm', shouldUseXp: false, ruleMatched: false, xpPct, farmPct, reason: 'Override manual da conta: Manter no Farm Padrão.' };
    }

    // 2) Se conta está desmarcada da automação
    if (!accCfg.enabled) {
      return { targetMode: 'keep', shouldUseXp: false, ruleMatched: false, xpPct, farmPct, reason: 'Conta desativada na regra de Evento XP.' };
    }

    // 3) Override global do usuário
    if (cfg.overrideMode === 'force_xp') {
      return { targetMode: 'xp', shouldUseXp: true, ruleMatched: true, xpPct, farmPct, reason: 'Controle global: Forçar Farm de XP.' };
    }
    if (cfg.overrideMode === 'force_farm') {
      return { targetMode: 'farm', shouldUseXp: false, ruleMatched: false, xpPct, farmPct, reason: 'Controle global: Manter no Farm Padrão.' };
    }

    // 4) Automação desligada -> não altera hunts
    if (!cfg.enabled) {
      return { targetMode: 'keep', shouldUseXp: false, ruleMatched: false, xpPct, farmPct, reason: 'Automação de Evento XP pausada.' };
    }

    // 5) Avaliação automática pelo evento ativo no servidor
    if (!ev.active) {
      return { targetMode: 'farm', shouldUseXp: false, ruleMatched: false, xpPct: 0, farmPct: 0, reason: 'Sem evento ativo — manter Farm Padrão.' };
    }

    if (xpPct < cfg.minXpPct) {
      return {
        targetMode: 'farm',
        shouldUseXp: false,
        ruleMatched: false,
        xpPct,
        farmPct,
        reason: `XP do evento (+${xpPct}%) abaixo do mínimo (${cfg.minXpPct}%) — manter no Farm.`,
      };
    }

    if (cfg.ruleMode === 'xp_only') {
      const ok = farmPct === 0;
      return {
        targetMode: ok ? 'xp' : 'farm',
        shouldUseXp: ok,
        ruleMatched: ok,
        xpPct,
        farmPct,
        reason: ok
          ? `Evento puro de XP (+${xpPct}% XP · 0% Farm) — ativar Farm de XP.`
          : `Evento tem +${farmPct}% Farm (regra "Só XP puro") — manter no Farm.`,
      };
    }

    if (cfg.ruleMode === 'xp_gt_farm') {
      const ok = xpPct > farmPct;
      return {
        targetMode: ok ? 'xp' : 'farm',
        shouldUseXp: ok,
        ruleMatched: ok,
        xpPct,
        farmPct,
        reason: ok
          ? `+${xpPct}% XP > +${farmPct}% Farm — compensa subir nível no Farm de XP.`
          : `+${xpPct}% XP vs +${farmPct}% Farm (Farm >= XP) — manter no Farm Padrão.`,
      };
    }

    if (cfg.ruleMode === 'custom') {
      const ok = farmPct <= cfg.maxFarmPct;
      return {
        targetMode: ok ? 'xp' : 'farm',
        shouldUseXp: ok,
        ruleMatched: ok,
        xpPct,
        farmPct,
        reason: ok
          ? `+${xpPct}% XP e +${farmPct}% Farm <= máx ${cfg.maxFarmPct}% — ativar Farm de XP.`
          : `+${farmPct}% Farm acima do limite (${cfg.maxFarmPct}%) — manter no Farm Padrão.`,
      };
    }

    // any_xp
    return {
      targetMode: 'xp',
      shouldUseXp: true,
      ruleMatched: true,
      xpPct,
      farmPct,
      reason: `Evento com +${xpPct}% XP (regra Qualquer XP >= ${cfg.minXpPct}%) — ativar Farm de XP.`,
    };
  }

  function ehHuntOutland(h) {
    if (!h) return false;
    const area = String(h.area || '').toLowerCase();
    const reg = String(h.regiao || '').toLowerCase();
    return area === 'outland' || reg === 'outland';
  }

  /**
   * Escolhe a hunt de Farm de XP para uma conta:
   * - Em modo 'manual', respeita o slug configurado pelo usuário.
   * - Em modo 'auto', prioriza a melhor hunt não-Outland calculada pela extensão /hunt (quando disponível e liberada)
   *   ou faz fallback determinístico para a hunt não-Outland liberada de maior nível no catálogo do servidor.
   */
  function resolverHuntXp({ accConfig, huntsCatalog = [], trainerLevel = 1, extBestSlug = '', lastAutoXpSlug = '' } = {}) {
    const cfg = normalizarContaConfig(accConfig);
    const lv = Math.max(1, Number(trainerLevel) || 1);
    const list = Array.isArray(huntsCatalog) ? huntsCatalog : [];
    const bySlug = new Map(list.map((h) => [String(h.slug), h]));

    if (cfg.xpHuntMode === 'manual' && cfg.xpHuntSlug) {
      const info = bySlug.get(cfg.xpHuntSlug) || null;
      if (info && (Number(info.nivel) || 1) > lv) {
        return { slug: '', source: 'manual_locked', hunt: info, error: `Hunt ${info.nome || cfg.xpHuntSlug} requer Nv ${info.nivel} (atual ${lv}).` };
      }
      return { slug: cfg.xpHuntSlug, source: 'manual', hunt: info, error: null };
    }

    const candidatesExt = [normalizarSlug(extBestSlug), normalizarSlug(lastAutoXpSlug)].filter(Boolean);
    for (const s of candidatesExt) {
      const h = bySlug.get(s);
      if (list.length === 0) {
        return { slug: s, source: 'ext_hunt', hunt: null, error: null };
      }
      if (h && !ehHuntOutland(h) && (Number(h.nivel) || 1) <= lv) {
        return { slug: h.slug, source: 'ext_hunt', hunt: h, error: null };
      }
    }

    const unlockedNormal = list
      .filter((h) => h && h.slug && !ehHuntOutland(h) && (Number(h.nivel) || 1) <= lv)
      .sort((a, b) => (Number(b.nivel) || 0) - (Number(a.nivel) || 0));

    if (unlockedNormal.length > 0) {
      return { slug: unlockedNormal[0].slug, source: 'auto_level', hunt: unlockedNormal[0], error: null };
    }

    return { slug: '', source: 'none', hunt: null, error: list.length ? 'Nenhuma hunt normal liberada para este nível.' : 'Catálogo de hunts ainda sincronizando.' };
  }

  /**
   * Planejador puro da ação de troca/restauração para uma conta conectada.
   */
  function planejarAcaoContaEventoXp({
    accountId,
    config,
    runtime = {},
    eventoInfo,
    huntsCatalog = [],
    nowMs = Date.now(),
    switchCooldownMs = 18_000,
  } = {}) {
    const id = String(accountId || '').toLowerCase();
    if (!ALT_ACCOUNT_IDS.includes(id)) {
      return { action: 'none', targetMode: 'keep', decision: null, xpPick: null, reason: 'Conta fora do escopo (apenas C2–C4).' };
    }

    const cfg = normalizarConfigEventoXp(config);
    const accCfg = cfg.accounts[id];
    const decision = avaliarDecisaoEvento({ config: cfg, accountId: id, eventoInfo, serverNowMs: nowMs });
    const currentSlug = normalizarSlug(runtime.huntSlug);
    const trainerLevel = Number(runtime.level) || 1;
    const xpPick = resolverHuntXp({
      accConfig: accCfg,
      huntsCatalog,
      trainerLevel,
      extBestSlug: runtime.extBestXpSlug || '',
      lastAutoXpSlug: runtime.lastAutoXpSlug || '',
    });

    const homeSlug = accCfg.homeHuntSlug || normalizarSlug(runtime.rememberedHomeSlug) || '';

    if (!runtime.connected || !runtime.wsReady) {
      return { action: 'none', targetMode: decision.targetMode, decision, xpPick, homeSlug, reason: 'Aguardando WebSocket conectado.' };
    }

    if (runtime.inTower || runtime.inSafari || runtime.inBoss || runtime.inMistico) {
      return { action: 'none', targetMode: decision.targetMode, decision, xpPick, homeSlug, reason: 'Conta em Torre/Boss/Safari — aguardando terminar.' };
    }

    const cooldownActive = (Number(nowMs) - (Number(runtime.lastSwitchAt) || 0)) < switchCooldownMs;

    if (decision.targetMode === 'keep') {
      // Automação pausada ou conta desmarcada: só memoriza hunt atual como padrão se ainda não tiver
      if (currentSlug && currentSlug !== xpPick.slug && !runtime.swappedToXp && !accCfg.homeHuntSlug) {
        return {
          action: 'remember_home',
          targetMode: 'keep',
          rememberSlug: currentSlug,
          homeSlug: currentSlug,
          decision,
          xpPick,
          reason: `Memorizada hunt padrão (${currentSlug}).`,
        };
      }
      return { action: 'none', targetMode: 'keep', decision, xpPick, homeSlug, reason: decision.reason };
    }

    if (decision.targetMode === 'xp') {
      if (!xpPick.slug) {
        return { action: 'none', targetMode: 'xp', decision, xpPick, homeSlug, reason: xpPick.error || 'Defina uma Hunt de XP para esta conta.' };
      }
      // Antes de sair do farm padrão, memoriza a hunt atual caso ainda não tenha home salva (e não seja a própria hunt de XP)
      const nextRemember = (!runtime.swappedToXp && currentSlug && currentSlug !== xpPick.slug)
        ? currentSlug
        : (homeSlug && homeSlug !== xpPick.slug ? homeSlug : '');

      if (currentSlug === xpPick.slug) {
        return {
          action: 'none',
          targetMode: 'xp',
          rememberSlug: nextRemember || undefined,
          homeSlug: accCfg.homeHuntSlug || nextRemember || homeSlug,
          decision,
          xpPick,
          reason: `Já em Farm de XP (${xpPick.slug}).`,
        };
      }
      if (cooldownActive) {
        return {
          action: 'none',
          targetMode: 'xp',
          rememberSlug: nextRemember || undefined,
          homeSlug: accCfg.homeHuntSlug || nextRemember || homeSlug,
          decision,
          xpPick,
          reason: 'Aguardando cooldown de troca de hunt...',
        };
      }
      return {
        action: 'switch_xp',
        targetMode: 'xp',
        targetSlug: xpPick.slug,
        rememberSlug: nextRemember || undefined,
        homeSlug: accCfg.homeHuntSlug || nextRemember || homeSlug,
        decision,
        xpPick,
        reason: decision.reason,
      };
    }

    // decision.targetMode === 'farm'
    const resolvedHome = accCfg.homeHuntSlug || normalizarSlug(runtime.rememberedHomeSlug) || '';
    if (!accCfg.autoRestoreHome || !resolvedHome) {
      // Ainda em farm padrão — memoriza currentSlug
      if (currentSlug && currentSlug !== xpPick.slug && !runtime.swappedToXp) {
        return {
          action: 'remember_home',
          targetMode: 'farm',
          rememberSlug: currentSlug,
          homeSlug: currentSlug,
          decision,
          xpPick,
          reason: decision.reason,
        };
      }
      return { action: 'none', targetMode: 'farm', decision, xpPick, homeSlug: resolvedHome, reason: decision.reason };
    }

    // Só volta automaticamente para homeSlug se estiver atualmente fora dela (ex.: estava na hunt de XP ou marcado como swappedToXp)
    const needsReturn = currentSlug && currentSlug !== resolvedHome && (runtime.swappedToXp || currentSlug === xpPick.slug);
    if (!needsReturn) {
      if (currentSlug && currentSlug !== xpPick.slug && currentSlug !== resolvedHome && !runtime.swappedToXp) {
        return {
          action: 'remember_home',
          targetMode: 'farm',
          rememberSlug: currentSlug,
          homeSlug: currentSlug,
          decision,
          xpPick,
          reason: decision.reason,
        };
      }
      return { action: 'none', targetMode: 'farm', decision, xpPick, homeSlug: resolvedHome, reason: `No Farm Padrão (${resolvedHome}).` };
    }

    if (cooldownActive) {
      return { action: 'none', targetMode: 'farm', homeSlug: resolvedHome, decision, xpPick, reason: 'Aguardando cooldown p/ voltar ao Farm Padrão...' };
    }

    return {
      action: 'switch_home',
      targetMode: 'farm',
      targetSlug: resolvedHome,
      homeSlug: resolvedHome,
      decision,
      xpPick,
      reason: `Voltando p/ Farm Padrão (${resolvedHome}): ${decision.reason}`,
    };
  }

  return {
    ALT_ACCOUNT_IDS,
    DEFAULT_EVENT_XP_CONFIG,
    createDefaultAccountConfig,
    normalizarConfigEventoXp,
    normalizarEventoAtivo,
    extrairXpRelevanteEvento,
    avaliarDecisaoEvento,
    ehHuntOutland,
    resolverHuntXp,
    planejarAcaoContaEventoXp,
  };
}));
