(() => {
  'use strict';

  const ev = window.PokeIdleEvaluator;
  const rtMod = window.PokeIdleRoutines;
  const hsMod = window.PokeIdleHouseSeller;
  const aoeMod = window.PokeIdleAoeGoal;
  const stratMod = window.PokeIdleStrategy;
  const evXpMod = window.PokeIdleEventXpFarm;
  const pvpOptMod = window.PokeIdlePvpOptimizer;
  const hub = window.pokeidleHub;

  let pokedex = {};
  let dexByName = new Map();
  let flipCatalogData = null;
  let config = {
    regras: JSON.parse(JSON.stringify(ev.PRESETS_PADRAO)),
    intervaloMs: 25000,
    notify: true,
    sound: true,
    pauseOnModal: true,
    alertaShiny: true,
    alertaToken: true,
    alertaBoss: false,
    autoReloadOnUpdate: true,
    huntExtEnabled: true,
    rotomExtEnabled: true,
    radarExtEnabled: true,
    trackerNick: 'sucodesaco',
    targetLevel: 3100,
    lastPvpPlayedAt: 0,
    notes: '',
  };

  let editingRuleId = null;
  let feedMatches = [];
  let feedAll = [];
  let seenDealKeys = new Set();
  let feedView = 'matches';
  let feedFilter = 'all';
  let feedSearch = '';
  let radarTimer = null;
  let ruleCursor = 0;

  let currentVideoMode = 'normal';
  let currentMuted = false;
  let lowPowerMode = false;
  let overlayVisible = false;
  let routinesState = { accounts: [], drops: { recent: [], totalsByAccount: {} }, alerts: [], settings: { vipWarnHours: 48, minPotions: 30, minRevives: 15, autoClaimBattlePass: true } };
  let bonusState = { twitch: { accounts: {} }, kick: { allowed: true, liveChannels: [] }, ledger: [] };
  let towerState = { inTower: false, config: { enabled: false, prioritizeDefense: true, minLevel: 0 }, enemyInfo: null, best: null, activeEval: null, topCandidates: [], log: [] };
  let eventXpState = null;
  let evxpLastCatalogLen = -1;
  let houseSellerState = null;
  let pvpAgentState = null;
  let flipState = null;
  let strategyState = null;
  let strategySubTab = 'goals';
  let flipRankFilter = 'all';
  let flipOppFilter = 'all';
  let flipOppSearch = '';
  let flipOppSort = 'score';
  let sharedAudioCtx = null;
  let toastTimer = null;
  const htmlSigCache = new WeakMap();
  let pvpAiLastError = '';
  let houseCalcAutoFilledOnce = false;
  let dropsScope = 'outland';
  let dropsMode = 'grouped';
  let metricsTimer = null;
  let wasRadarAutoBeforeLowPower = false;

  function createEmptyAccountState() {
    return {
      player: {
        nick: '',
        level: 0,
        gold: 0,
        orbs: 0,
        diamonds: 0,
        xp: 0,
        xpNivel: 0,
        xpProximo: 0,
      },
      pvpLive: { tierId: null, pontos: null, posicao: null, decaiEm: null, corteFinal: null },
      wsReady: false,
      loaded: false,
      ecoActive: false,
      decayNotifiedFor: 0,
      farmSession: {
        anchored: false,
        startAt: 0,
        startXp: 0,
        startGold: 0,
        startLevel: 0,
        shinies: 0,
        bosses: 0,
        tokens: 0,
        events: [],
        xpSamples: [],
      },
    };
  }

  let activeAccountId = 'c1';
  let accountsMeta = { activeAccountId: 'c1', ultraLightEnabled: true, accounts: [] };
  let lastMobileInfo = { running: false, url: '', remoteUrl: '', localRemoteUrl: '', remoteHost: '', token: '', maskedToken: '', port: 4789 };
  const accountStates = {
    c1: createEmptyAccountState(),
    c2: createEmptyAccountState(),
    c3: createEmptyAccountState(),
    c4: createEmptyAccountState(),
  };

  function getAccState(accId = activeAccountId) {
    if (!accountStates[accId]) accountStates[accId] = createEmptyAccountState();
    return accountStates[accId];
  }

  function getAccMeta(accId = activeAccountId) {
    return (accountsMeta.accounts || []).find((a) => a.id === accId) || null;
  }

  let slotA = null;
  let slotB = null;
  let currentCalcSummary = null;
  let currentCalcAnalysis = null;
  let currentCalcSim = null;
  let currentCalcRefino = null;
  let calcLastSourceSpeciesId = 0;
  let calcTargetLvMode = 'actual'; // 'actual' | '1500' | '3000' | '4000' | '5000' | 'custom'
  let calcSubTab = 'pvp'; // 'pvp' | 'xp'
  let xpCalcState = {
    sourceKey: 'acc:c1',
    rateMode: 'recent', // 'recent' | 'session'
    simEventPct: null,  // null = usar evento atual; number = simular % fixo
    liveExactXp: null,
    userEditedRate: false,
    userEditedLevel: false,
    userEditedEvent: false,
  };
  let teamProfile = { ...ev.PERFIL_TIME_PADRAO };

  const $ = (s) => document.querySelector(s);

  function fmtNum(n) {
    return Number(n || 0).toLocaleString('pt-BR');
  }

  function fmtCompact(n) {
    const v = Number(n || 0);
    if (Math.abs(v) >= 1e9) return (v / 1e9).toFixed(2) + ' bi';
    if (Math.abs(v) >= 1e6) return (v / 1e6).toFixed(2) + ' mi';
    if (Math.abs(v) >= 1e3) return (v / 1e3).toFixed(1) + ' k';
    return fmtNum(Math.round(v));
  }

  function fmtDuracao(ms) {
    const seg = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(seg / 3600);
    const m = Math.floor((seg % 3600) / 60);
    if (h >= 1) return `${h}h ${m}m`;
    if (m >= 1) return `${m}m`;
    return `${seg}s`;
  }

  function escHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));
  }

  function setHtmlIfChanged(el, html) {
    if (!el) return;
    if (htmlSigCache.get(el) === html) return;
    htmlSigCache.set(el, html);
    el.innerHTML = html;
  }

  function isTabActive(tabId) {
    return !!$(`#tab-${tabId}`)?.classList.contains('active');
  }

  function showDeckToast(msg, kind = 'info', ms = 2600) {
    const el = $('#deck-toast');
    const txt = $('#deck-toast-txt');
    if (!el || !txt) return;
    if (toastTimer) clearTimeout(toastTimer);
    el.className = `deck-toast show ${kind}`;
    txt.textContent = String(msg || '');
    toastTimer = setTimeout(() => {
      toastTimer = null;
      el.classList.remove('show');
    }, ms);
  }

  function updateTabDots() {
    const sDot = $('#dot-tab-strategy');
    if (sDot) {
      const under = strategyState?.xpOptimizer?.underperformingCount || 0;
      const evActive = !!strategyState?.outland?.evento?.active;
      const deals = (strategyState?.buyRadar?.shinyFarmers?.offers || []).filter((o) => o.isGoodDeal).length
        + (strategyState?.buyRadar?.bikes?.items || []).filter((b) => b.isBargain).length
        + (strategyState?.buyRadar?.zmove?.withinBudgetOrbs || strategyState?.buyRadar?.zmove?.withinBudgetGold ? 1 : 0);
      sDot.className = 'tab-dot' + (under > 0 ? ' show err' : (deals > 0 || evActive ? ' show ok' : ''));
      sDot.title = under > 0 ? `${under} conta(s) com XP abaixo do esperado` : (deals > 0 ? `${deals} oportunidade(s) no Radar de Compras` : '');
    }
    const fDot = $('#dot-tab-flip');
    if (fDot) {
      const ins = flipState?.insanoCount || 0;
      const ach = flipState?.achadinhosCount || 0;
      fDot.className = 'tab-dot' + (ins > 0 ? ' show ok' : (ach > 0 ? ' show' : ''));
      fDot.title = ins > 0 ? `${ins} achadinho(s) INSANO!` : (ach > 0 ? `${ach} achadinho(s)` : '');
    }
    const rDot = $('#dot-tab-rotina');
    if (rDot) {
      const alerts = Array.isArray(routinesState?.alerts) ? routinesState.alerts : [];
      const hasErr = alerts.some((a) => a.status === 'falha');
      rDot.className = 'tab-dot' + (hasErr ? ' show err' : (alerts.length ? ' show' : ''));
      rDot.title = alerts.length ? `${alerts.length} alerta(s) pendente(s)` : '';
    }
    const vDot = $('#dot-tab-venda');
    if (vDot) {
      const hasErr = !!houseSellerState?.lastError;
      const hasAct = !!houseSellerState?.nextAction;
      vDot.className = 'tab-dot' + (hasErr ? ' show err' : (hasAct ? ' show ok' : ''));
    }
    const mDot = $('#dot-tab-minipc');
    if (mDot) {
      const miniOnline = !!(routinesState?.remoteMiniOnline || miniRemoteState?.ok);
      const mobActive = !!lastMobileInfo?.running;
      mDot.className = 'tab-dot' + (miniOnline || mobActive ? ' show ok' : '');
      mDot.title = miniOnline ? 'Mini-PC conectado' : (mobActive ? 'Painel Móvel ativo' : '');
    }
  }

  function playBeep() {
    try {
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) return;
      if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
        sharedAudioCtx = new AudioCtor();
      }
      if (sharedAudioCtx.state === 'suspended') {
        sharedAudioCtx.resume().catch(() => {});
      }
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(880, sharedAudioCtx.currentTime);
      osc.frequency.setValueAtTime(1174, sharedAudioCtx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.12, sharedAudioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, sharedAudioCtx.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);
      osc.start();
      osc.stop(sharedAudioCtx.currentTime + 0.26);
    } catch {}
  }

  async function saveConfig() {
    await hub.saveConfig(config);
  }

  function sendToGame(cmd, args = {}, accountId = activeAccountId) {
    hub.sendGameCommand(cmd, args, accountId);
  }

  function syncGameBounds() {
    const pane = $('#game-pane');
    if (!pane) return;
    const r = pane.getBoundingClientRect();
    hub.setGameBounds({
      x: Math.round(r.left),
      y: Math.round(r.top),
      width: Math.max(100, Math.round(r.width)),
      height: Math.max(100, Math.round(r.height)),
    });
  }

  function setPerfButtons(videoMode, muted, connected = true) {
    currentVideoMode = videoMode === 'headless' ? 'headless' : 'normal';
    currentMuted = !!muted;
    $('#btn-mode-normal').classList.toggle('active', currentVideoMode === 'normal');
    $('#btn-mode-headless').classList.toggle('active', currentVideoMode === 'headless');
    $('#btn-mute').textContent = currentMuted ? 'Mudo' : 'Som';
    $('#btn-mute').classList.toggle('active', currentMuted);
    const hl = $('#headless-panel');
    const hint = $('#loading-hint');
    const mostrarPainel = currentVideoMode === 'headless' || !connected;
    if (hl) hl.style.display = mostrarPainel ? 'flex' : 'none';
    if (hint) hint.style.display = mostrarPainel ? 'none' : 'block';
    const btnRestore = $('#btn-restore-video');
    if (btnRestore) {
      btnRestore.textContent = connected
        ? 'Voltar ao Vídeo (Esta Conta)'
        : `Conectar ${activeAccountId.toUpperCase()} Aqui`;
    }
  }

  function applyAccountsState(state) {
    if (!state || typeof state !== 'object') return;
    if (state.activeAccountId) activeAccountId = state.activeAccountId;
    accountsMeta = {
      activeAccountId,
      ultraLightEnabled: state.ultraLightEnabled ?? state.ultraLight ?? accountsMeta.ultraLightEnabled,
      lowPowerMode: typeof state.lowPowerMode === 'boolean' ? state.lowPowerMode : lowPowerMode,
      accounts: Array.isArray(state.accounts) ? state.accounts : accountsMeta.accounts,
    };
    applyLowPowerUi(accountsMeta.lowPowerMode);

    // Mantém config sincronizado com o backend sem sobrescrever ao salvar regras
    config.ultraLightEnabled = !!accountsMeta.ultraLightEnabled;
    if (accountsMeta.accounts.length) {
      config.enabledAccounts = accountsMeta.accounts.filter((a) => a.connected).map((a) => a.id);
      const modes = {};
      for (const a of accountsMeta.accounts) {
        modes[a.id] = a.videoMode;
        const t = a.telemetry;
        if (a.connected && t) {
          const stAcc = getAccState(a.id);
          if (typeof t.wsReady === 'boolean') stAcc.wsReady = t.wsReady;
          if (t.player && typeof t.player === 'object' && t.player.nick && !stAcc.player.nick) {
            for (const k of ['nick', 'level', 'gold', 'diamonds', 'orbs', 'xp', 'xpNivel', 'xpProximo']) {
              if (t.player[k] !== undefined && t.player[k] !== null) stAcc.player[k] = t.player[k];
            }
          }
          if (t.farmSession?.anchored && !stAcc.farmSession.anchored) {
            stAcc.farmSession.anchored = true;
            stAcc.farmSession.startAt = t.farmSession.startAt || Date.now();
            stAcc.farmSession.startXp = Number(t.farmSession.startXp) || 0;
            stAcc.farmSession.startGold = Number(t.farmSession.startGold) || 0;
            stAcc.farmSession.shinies = Number(t.farmSession.shinies) || 0;
            stAcc.farmSession.bosses = Number(t.farmSession.bosses) || 0;
            stAcc.farmSession.tokens = Number(t.farmSession.tokens) || 0;
          }
        }
      }
      config.accountVideoModes = modes;
    }

    const activeMeta = getAccMeta(activeAccountId);
    const st = getAccState(activeAccountId);
    if (activeMeta) {
      setPerfButtons(activeMeta.videoMode, activeMeta.muted, activeMeta.connected);
    }

    const ultraBtn = $('#btn-ultra-light');
    if (ultraBtn) ultraBtn.classList.toggle('active', !!accountsMeta.ultraLightEnabled);
    $('#btn-eco-jogo').classList.toggle('active', !!st.ecoActive);

    $('#ws-dot').className = 'dot ' + (st.wsReady ? 'online' : 'wait');
    $('#ws-txt').textContent = !activeMeta?.connected
      ? 'Desconectada'
      : (st.wsReady ? 'Online' : (st.loaded ? 'Reconectando' : 'Carregando...'));
    const hlWs = $('#hl-ws-status');
    if (hlWs) {
      hlWs.textContent = !activeMeta?.connected
        ? '⚪ Desconectada aqui'
        : (st.wsReady ? '🟢 WebSocket Online' : '🟡 Reconectando...');
    }

    const hlTitle = $('#hl-title');
    if (hlTitle && activeMeta) {
      hlTitle.textContent = activeMeta.connected
        ? `Modo Sem Vídeo — ${activeMeta.id.toUpperCase()} (${st.player.nick || activeMeta.label})`
        : `${activeMeta.id.toUpperCase()} (${activeMeta.label}) Desconectada Aqui`;
    }

    renderAccountBar();
    updatePlayerBar();
    if (isTabActive('farm') || currentVideoMode === 'headless') renderFarmPanel();
    renderHeadlessPartyXpAndPvp();
    if (isTabActive('pvp')) updateDecayBanner();
    if (isTabActive('minipc')) renderMiniPcPanel();
    if (isTabActive('autosell')) renderAutoSellPanel();
  }

  function calcAccRates(st) {
    const p = st.player;
    const sess = st.farmSession;
    const dentro = Math.max(0, Number(p.xp || 0) - Number(p.xpNivel || 0));
    const faixa = Math.max(1, Number(p.xpProximo || 1) - Number(p.xpNivel || 0));
    const pct = p.xpProximo > p.xpNivel ? Math.min(100, (dentro / faixa) * 100) : 0;
    const elapsedMs = sess.anchored ? Math.max(1, Date.now() - sess.startAt) : 0;
    const xpGanho = sess.anchored ? Math.max(0, Number(p.xp || 0) - sess.startXp) : 0;
    const goldDelta = sess.anchored ? (Number(p.gold || 0) - sess.startGold) : 0;

    let xpH = null;
    let goldH = null;
    let xpHStr = '--';
    let goldHStr = '--';
    let etaStr = '--';
    const now = Date.now();
    const recent = ev.calcularXpHRecente(sess.xpSamples, now, 3 * 60_000, 15_000);
    const recentXpH = recent.xpH;
    const recentXpSpanMs = recent.spanMs;
    if (sess.anchored && elapsedMs >= 15000) {
      const horas = elapsedMs / 3600000;
      xpH = xpGanho / horas;
      goldH = goldDelta / horas;
      xpHStr = fmtCompact(xpH);
      goldHStr = (goldH >= 0 ? '+' : '') + fmtCompact(goldH);
      const effectiveXpH = (recentXpH != null && recentXpH > 0) ? recentXpH : xpH;
      const faltaXp = Math.max(0, Number(p.xpProximo || 0) - Number(p.xp || 0));
      if (effectiveXpH > 0 && faltaXp > 0) etaStr = fmtDuracao((faltaXp / effectiveXpH) * 3600000);
      else if (faltaXp === 0 && p.nick) etaStr = 'Pronto';
    }
    return { dentro, faixa, pct, elapsedMs, xpH, recentXpH, recentXpSpanMs, goldH, xpHStr, goldHStr, etaStr };
  }

  let accountBarDelegated = false;
  function renderAccountBar() {
    const host = $('#account-tabs');
    if (!host) return;
    const list = accountsMeta.accounts || [];
    if (!list.length) return;
    if (!accountBarDelegated) {
      accountBarDelegated = true;
      host.addEventListener('click', async (ev) => {
        const closeEl = ev.target.closest('.acc-close');
        const btn = ev.target.closest('.acc-card-tab[data-slot]');
        if (!btn) return;
        const accId = btn.dataset.slot;
        const mode = btn.dataset.mode;
        if (closeEl && mode === 'local') {
          ev.stopPropagation();
          const r = await hub.disconnectAccount(accId);
          applyAccountsState(r);
          syncGameBounds();
          return;
        }
        if (mode === 'offline') {
          const r = await hub.connectAccount(accId, { videoMode: 'normal', makeActive: true });
          applyAccountsState(r);
          syncGameBounds();
        } else if (mode === 'mini') {
          switchTab('minipc');
          refreshMiniState(false);
        } else {
          const r = await hub.switchAccount(accId);
          applyAccountsState(r);
          syncGameBounds();
        }
      });
    }
    const routById = new Map((routinesState?.accounts || []).map((a) => [a.id, a]));
    const now = Date.now();
    const parts = [];

    for (const acc of list) {
      const st = getAccState(acc.id);
      const rt = routById.get(acc.id) || null;
      const onMini = !acc.connected && rt?.source === 'mini-pc' && !!rt?.connected;
      const code = acc.id.toUpperCase();
      const nick = st.player.nick || rt?.nick || acc.label;
      const lv = Number(st.player.level || rt?.level || 0);
      const rates = calcAccRates(st);
      const goldHVal = acc.connected ? rates.goldH : (rt?.goldH ?? null);
      const xpHVal = acc.connected ? rates.xpH : (rt?.xpH ?? null);
      const lastProg = Number(acc.telemetry?.lastProgressAt || rt?.lastProgressAt || rt?.health?.lastProgressAt || 0);
      const freshProg = lastProg > 0 && (now - lastProg) <= 90_000;
      const hState = acc.health?.state || rt?.health?.state || '';

      let farmCls = 'off';
      let dotCls = '';
      let farmTxt = 'Offline';
      if (acc.connected || onMini) {
        if (hState === 'need_login' || hState === 'captcha_required' || hState === 'ws_offline') {
          farmCls = 'bad';
          dotCls = 'bad';
          farmTxt = hState === 'captcha_required' ? 'CAPTCHA' : (hState === 'need_login' ? 'Login' : 'Parada');
        } else if (freshProg) {
          farmCls = 'ok';
          dotCls = 'on';
          farmTxt = 'Farmando';
        } else if (st.wsReady || rt?.wsReady) {
          farmCls = 'wait';
          dotCls = 'wait';
          farmTxt = lastProg > 0 ? 'Sem prog.' : 'Aguardando';
        } else {
          farmCls = 'wait';
          dotCls = 'wait';
          farmTxt = 'Conectando';
        }
      }

      const hostBadge = acc.connected
        ? `<span class="acc-host-tag local">${acc.videoMode === 'headless' ? 'Oculto' : 'Ao vivo'}</span>`
        : (onMini ? '<span class="acc-host-tag mini">Mini-PC</span>' : '<span class="acc-host-tag">Offline</span>');
      const metricTxt = (acc.connected || onMini)
        ? `${lv > 0 ? `Nv ${fmtNum(lv)}` : ''}${goldHVal != null ? ` · 🪙${fmtCompact(goldHVal)}/h` : (xpHVal != null ? ` · ${fmtCompact(xpHVal)} XP/h` : (rt?.zoneDisplay ? ` · ${rt.zoneDisplay}` : ''))}`.replace(/^\s*·\s*/, '')
        : acc.role;

      const modeAttr = !acc.connected && !onMini ? 'offline' : (onMini ? 'mini' : 'local');
      const cls = 'acc-card-tab'
        + (acc.id === activeAccountId && acc.connected ? ' active' : '')
        + (!acc.connected && !onMini ? ' offline' : '')
        + (onMini ? ' remote-mini' : '');
      const closeHtml = acc.connected && acc.id !== 'c1' ? '<span class="acc-close" title="Desconectar">✕</span>' : '';
      const title = acc.connected
        ? `${code}: ${nick} (${farmTxt}) — clique para focar`
        : (onMini ? `${code}: rodando no Mini-PC (${nick}) — clique para abrir aba Mini-PC` : `Conectar ${code} (${acc.label}) nesta janela`);
      parts.push(`
        <button type="button" data-slot="${escHtml(acc.id)}" data-mode="${modeAttr}" class="${cls}" title="${escHtml(title)}">
          <div class="acc-card-top">
            <span class="acc-card-id">
              <span class="acc-slot-tag">${code}</span>
              <span class="acc-card-nick">${escHtml(nick)}</span>
            </span>
            <span class="acc-card-right">${hostBadge}${closeHtml}</span>
          </div>
          <div class="acc-card-bottom">
            <span class="acc-farm-state ${farmCls}"><span class="acc-dot ${dotCls}"></span>${escHtml(farmTxt)}</span>
            <span class="acc-card-metrics">${escHtml(metricTxt || acc.role)}</span>
          </div>
        </button>
      `);
    }
    setHtmlIfChanged(host, parts.join(''));
  }

  let overviewDelegated = false;
  function renderAccountsOverview() {
    const hlHost = $('#hl-accounts-overview');
    const farmHost = $('#farm-accounts-list');
    const totalEl = $('#farm-total-rate');
    const list = accountsMeta.accounts || [];
    if (!list.length) return;

    const showHl = !!hlHost && currentVideoMode === 'headless';
    const showFarm = !!farmHost && isTabActive('farm');
    if (!showHl && !showFarm && !totalEl) return;

    if (!overviewDelegated) {
      overviewDelegated = true;
      if (hlHost) {
        hlHost.addEventListener('click', async (ev) => {
          const card = ev.target.closest('.acc-mini-card[data-acc]');
          if (!card) return;
          const accId = card.dataset.acc;
          if (card.dataset.mode === 'mini') {
            switchTab('minipc');
            refreshMiniState(false);
            return;
          }
          const r = card.dataset.mode === 'local'
            ? await hub.switchAccount(accId)
            : await hub.connectAccount(accId, { videoMode: 'headless', makeActive: true });
          applyAccountsState(r);
          syncGameBounds();
        });
      }
      if (farmHost) {
        farmHost.addEventListener('click', async (ev) => {
          const btn = ev.target.closest('.acc-act[data-act]');
          if (!btn) return;
          const accId = btn.dataset.acc;
          const act = btn.dataset.act;
          let r = null;
          if (act === 'connect') r = await hub.connectAccount(accId, { videoMode: 'headless', makeActive: false });
          else if (act === 'focus') r = await hub.switchAccount(accId);
          else if (act === 'toggle-video') {
            const cur = getAccMeta(accId);
            const nextMode = cur?.videoMode === 'headless' ? 'normal' : 'headless';
            r = await hub.setPerfMode({ accountId: accId, videoMode: nextMode, muted: nextMode === 'headless' });
          }
          if (r) { applyAccountsState(r); syncGameBounds(); }
        });
      }
    }

    let totalGoldH = 0;
    let connectedCount = 0;
    const hlParts = [];
    const farmParts = [];

    const routById = new Map((routinesState?.accounts || []).map((a) => [a.id, a]));
    const now = Date.now();
    for (const acc of list) {
      const st = getAccState(acc.id);
      const rt = routById.get(acc.id) || null;
      const onMini = !acc.connected && rt?.source === 'mini-pc' && !!rt?.connected;
      const rates = calcAccRates(st);
      const code = acc.id.toUpperCase();
      if (acc.connected || onMini) {
        connectedCount++;
        const gH = acc.connected ? rates.goldH : (rt?.goldH ?? null);
        if (gH !== null) totalGoldH += gH;
      }

      if (showHl) {
        const lastProg = Number(acc.telemetry?.lastProgressAt || rt?.lastProgressAt || rt?.health?.lastProgressAt || 0);
        const fresh = lastProg > 0 && (now - lastProg) <= 90_000;
        const cls = 'acc-mini-card' + (acc.id === activeAccountId && acc.connected ? ' active' : '') + (!acc.connected && !onMini ? ' offline' : '');
        const modeAttr = onMini ? 'mini' : (acc.connected ? 'local' : 'offline');
        const statusStr = onMini
          ? (fresh ? '🟢 Mini-PC · Farmando' : '🟡 Mini-PC')
          : (!acc.connected
            ? '⚪ Offline'
            : (acc.videoMode === 'headless' ? (fresh ? '🟢 Oculto · Farmando' : '🙈 Sem Vídeo') : '🖥️ Ao Vivo'));
        const nickDisp = st.player.nick || rt?.nick || acc.label;
        const lvDisp = Number(st.player.level || rt?.level || 0);
        const gStr = acc.connected ? rates.goldHStr : (rt?.goldH != null ? fmtCompact(rt.goldH) : '--');
        hlParts.push(`
          <div class="${cls}" data-acc="${escHtml(acc.id)}" data-mode="${modeAttr}">
            <div class="row between">
              <b>${code} · ${escHtml(nickDisp)}</b>
              <span class="muted">${statusStr}</span>
            </div>
            <div class="muted" style="margin-top:3px;">
              ${(acc.connected || onMini)
                ? `Nv ${fmtNum(lvDisp)} · 🪙/h: <b>${gStr}</b>${rt?.zoneDisplay ? ` · ${escHtml(rt.zoneDisplay)}` : ` · ✨${st.farmSession.shinies} 🥉${st.farmSession.tokens}`}`
                : `${escHtml(acc.role)} · Clique para conectar`}
            </div>
          </div>
        `);
      }

      if (showFarm) {
        const actionBtn = !acc.connected
          ? `<button class="sm primary acc-act" data-acc="${escHtml(acc.id)}" data-act="connect">Conectar (Sem Vídeo)</button>`
          : `<button class="sm acc-act" data-acc="${escHtml(acc.id)}" data-act="focus">Ver</button><button class="sm acc-act" data-acc="${escHtml(acc.id)}" data-act="toggle-video">${acc.videoMode === 'headless' ? '🖥️ Vídeo' : '🙈 Ocultar'}</button>`;
        farmParts.push(`
          <div class="rule-item${!acc.connected ? ' off' : ''}">
            <div class="row between">
              <span><b>${code}</b> · ${escHtml(st.player.nick || acc.label)} <span class="muted">(${escHtml(acc.role)})</span></span>
              <div class="row">${actionBtn}</div>
            </div>
            <div class="muted" style="margin-top:3px;">
              ${acc.connected
                ? `${st.wsReady ? '🟢' : '🟡'} Nv <b>${fmtNum(st.player.level)}</b> · XP/h: <b>${rates.xpHStr}</b> · 🪙/h: <b>${rates.goldHStr}</b> · ✨${st.farmSession.shinies} · 🥉${st.farmSession.tokens}`
                : 'Desconectada (sessão salva preservada)'}
            </div>
          </div>
        `);
      }
    }

    if (showHl) setHtmlIfChanged(hlHost, hlParts.join(''));
    if (showFarm) setHtmlIfChanged(farmHost, farmParts.join(''));

    if (totalEl) {
      const sign = totalGoldH >= 0 ? '+' : '';
      totalEl.textContent = `${connectedCount}/4 on · 🪙/h soma: ${sign}${fmtCompact(totalGoldH)}`;
    }
  }

  // ── Telemetria do Treinador & Farm XP/h ───────────────────────────────────
  function resetFarmSession(accId = activeAccountId) {
    const st = getAccState(accId);
    st.farmSession = {
      anchored: !!st.player.nick && Number.isFinite(st.player.xp),
      startAt: Date.now(),
      startXp: Number(st.player.xp) || 0,
      startGold: Number(st.player.gold) || 0,
      startLevel: Number(st.player.level) || 0,
      shinies: 0,
      bosses: 0,
      tokens: 0,
      events: [],
      xpSamples: Number(st.player.xp) > 0 ? [{ at: Date.now(), xp: Number(st.player.xp) }] : [],
    };
    renderFarmPanel();
  }

  function addFarmEvent(kind, text, accId = activeAccountId) {
    const st = getAccState(accId);
    const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    st.farmSession.events.unshift({ kind, text, hora });
    if (st.farmSession.events.length > 50) st.farmSession.events.pop();
    scheduleFarmPanelRender();
  }

  let farmRenderTimer = null;
  let lastFarmRenderAt = 0;
  let pendingHiddenUiRefresh = false;
  let lastHiddenAccountsState = null;
  function scheduleFarmPanelRender() {
    if (!isTabActive('farm') && currentVideoMode !== 'headless') return;
    const now = Date.now();
    if (now - lastFarmRenderAt >= 1000) {
      lastFarmRenderAt = now;
      renderFarmPanel();
      return;
    }
    if (farmRenderTimer) return;
    farmRenderTimer = setTimeout(() => {
      farmRenderTimer = null;
      if (isTabActive('farm') || currentVideoMode === 'headless') {
        lastFarmRenderAt = Date.now();
        renderFarmPanel();
      }
    }, Math.max(200, 1000 - (now - lastFarmRenderAt)));
  }

  function handlePlayerUpdate(accountId, payload, isWelcome) {
    if (!payload || typeof payload !== 'object') return;
    const accId = accountId || activeAccountId;
    const st = getAccState(accId);
    const oldNick = st.player.nick;
    for (const k of ['nick', 'level', 'gold', 'diamonds', 'orbs', 'xp', 'xpNivel', 'xpProximo']) {
      if (payload[k] !== undefined && payload[k] !== null) st.player[k] = payload[k];
    }
    if (payload.pvp && typeof payload.pvp === 'object') {
      st.pvpLive = { ...st.pvpLive, ...payload.pvp };
    }

    const now = Date.now();
    if (st.player.nick && (!st.farmSession.anchored || (isWelcome && oldNick && oldNick !== st.player.nick))) {
      st.farmSession.anchored = true;
      st.farmSession.startAt = now;
      st.farmSession.startXp = Number(st.player.xp) || 0;
      st.farmSession.startGold = Number(st.player.gold) || 0;
      st.farmSession.startLevel = Number(st.player.level) || 0;
      st.farmSession.xpSamples = [];
    }
    const curXpVal = Number(st.player.xp);
    if (st.player.nick && Number.isFinite(curXpVal) && curXpVal > 0) {
      if (!Array.isArray(st.farmSession.xpSamples)) st.farmSession.xpSamples = [];
      const arr = st.farmSession.xpSamples;
      const last = arr[arr.length - 1];
      if (last && curXpVal < last.xp) {
        arr.length = 0;
        arr.push({ at: now, xp: curXpVal });
      } else if (!last || (now - last.at) >= 5000) {
        arr.push({ at: now, xp: curXpVal });
        const cutoff = now - 5 * 60_000;
        while (arr.length > 2 && arr[0].at < cutoff) arr.shift();
        if (arr.length > 60) arr.splice(0, arr.length - 60);
      } else if (curXpVal !== last.xp) {
        last.at = now;
        last.xp = curXpVal;
      }
    }

    if (document.hidden) {
      pendingHiddenUiRefresh = true;
      return;
    }
    if (accId === activeAccountId) updatePlayerBar();
    if (isWelcome || !oldNick) renderAccountBar();
    scheduleFarmPanelRender();
    if (isTabActive('calc') && calcSubTab === 'xp' && xpCalcState.sourceKey === `acc:${accId}`) {
      syncXpCalcFromLive(false);
    }
    if (accId === 'c1' && isTabActive('pvp')) updateDecayBanner();
  }

  function handleBattleEvents(accountId, evs) {
    if (!Array.isArray(evs)) return;
    const accId = accountId || activeAccountId;
    const st = getAccState(accId);
    const tag = accId.toUpperCase();
    const who = st.player.nick ? `${tag} · ${st.player.nick}` : tag;

    for (const e of evs) {
      const tipo = e.tipo || e.ev;
      if (tipo === 'capturado' && e.pokemon) {
        if (e.pokemon.shiny) {
          st.farmSession.shinies++;
          const msg = `✨ Shiny capturado: ${e.pokemon.nome} Nv ${fmtNum(e.pokemon.level)} (Q ${Number(e.pokemon.quality || 1).toFixed(2)})`;
          addFarmEvent('shiny', msg, accId);
          if (config.alertaShiny) {
            hub.notifyDeal({ title: `[${who}] ✨ Shiny Capturado!`, body: msg, accountId: accId });
            if (config.sound) playBeep();
          }
        }
      } else if (tipo === 'bossMorto') {
        st.farmSession.bosses++;
        const dropsTxt = Array.isArray(e.drops) && e.drops.length
          ? e.drops.map((d) => `${d.nome || 'Item #' + d.itemId}×${d.qtd || 1}`).join(', ')
          : 'sem drop';
        const msg = `💀 Boss ${e.nome || ''}: ${dropsTxt}`;
        addFarmEvent('boss', msg, accId);
        if (config.alertaBoss) {
          hub.notifyDeal({ title: `[${who}] 💀 Boss ${e.nome || ''} derrotado!`, body: dropsTxt, accountId: accId });
        }
      } else if (tipo === 'morte' && Array.isArray(e.drops)) {
        for (const d of e.drops) {
          const isToken = Number(d.itemId) === 70000 || /token|fragmento|osso|shiny/i.test(String(d.nome || ''));
          if (isToken) {
            st.farmSession.tokens += Number(d.qtd || 1);
            const msg = `🥉 Drop raro: ${d.nome || 'Token'} ×${d.qtd || 1}`;
            addFarmEvent('token', msg, accId);
            if (config.alertaToken) {
              hub.notifyDeal({ title: `[${who}] 🥉 Drop Raro no Farm!`, body: msg, accountId: accId });
            }
          }
        }
      } else if (tipo === 'levelup' && e.quem === 'treinador') {
        addFarmEvent('info', `🆙 Treinador subiu para o Nível ${fmtNum(e.level)}!`, accId);
      }
    }
    scheduleFarmPanelRender();
  }

  let lastPlayerBarTxt = '';
  function updatePlayerBar() {
    const st = getAccState(activeAccountId);
    const p = st.player;
    const code = activeAccountId.toUpperCase();
    const txt = !p.nick
      ? `[${code}] Faça login no jogo`
      : `[${code}] ${p.nick} · Nv ${fmtNum(p.level)} · 🪙 ${fmtCompact(p.gold)} · 💎 ${fmtNum(p.orbs)}`;
    if (txt === lastPlayerBarTxt) return;
    lastPlayerBarTxt = txt;
    $('#pill-player').textContent = txt;
  }

  function renderFarmPanel() {
    const st = getAccState(activeAccountId);
    const p = st.player;
    const sess = st.farmSession;
    const meta = getAccMeta(activeAccountId);
    const code = activeAccountId.toUpperCase();
    const { dentro, faixa, pct, elapsedMs, xpH, recentXpH, xpHStr, goldHStr, etaStr } = calcAccRates(st);

    const accTitle = $('#farm-acc-title');
    if (accTitle) accTitle.textContent = `Farm Sessão — ${code} (${p.nick || meta?.label || 'Conta'})`;

    $('#farm-xp-fill').style.width = `${pct.toFixed(1)}%`;
    $('#hl-xp-fill').style.width = `${pct.toFixed(1)}%`;

    const xpTxt = p.nick
      ? `${fmtCompact(dentro)} / ${fmtCompact(faixa)} XP (${pct.toFixed(1)}%)`
      : 'Aguardando login';
    $('#farm-xp-txt').textContent = xpTxt;
    $('#hl-xp-txt').textContent = xpTxt;

    $('#farm-elapsed').textContent = sess.anchored ? fmtDuracao(elapsedMs) : '0m';

    const displayXpH = (recentXpH != null && recentXpH > 0) ? fmtCompact(recentXpH) : xpHStr;
    $('#f-xp-h').textContent = displayXpH;
    $('#f-xp-h').title = recentXpH != null && xpH != null
      ? `Agora (últ. 3m): ${fmtCompact(recentXpH)}/h · Média sessão: ${fmtCompact(xpH)}/h`
      : '';
    $('#hl-xp-h').textContent = displayXpH;
    $('#f-gold-h').textContent = goldHStr;
    $('#hl-gold-h').textContent = goldHStr;
    $('#f-eta-lv').textContent = etaStr;
    $('#hl-eta-txt').textContent = `ETA próx. nível: ${etaStr}`;

    $('#f-shinies').textContent = String(sess.shinies);
    $('#hl-shinies').textContent = String(sess.shinies);
    $('#f-bosses').textContent = String(sess.bosses);
    $('#hl-bosses').textContent = String(sess.bosses);
    $('#f-tokens').textContent = String(sess.tokens);
    $('#hl-tokens').textContent = String(sess.tokens);

    const target = Math.max(1, Number(config.targetLevel) || 3100);
    const faltaLv = p.level > 0 ? Math.max(0, target - Number(p.level)) : null;
    const rateNow = (recentXpH != null && recentXpH > 0) ? recentXpH : xpH;
    let metaEtaTxt = '';
    if (faltaLv > 0 && rateNow > 0) {
      const metaCalc = ev.calcularTempoParaNivelXp({
        currentLevel: p.level,
        currentXp: p.xp,
        targetLevel: target,
        xpRatePerHour: rateNow,
      });
      if (metaCalc.constantHours != null) metaEtaTxt = ` · ~${fmtHoursLong(metaCalc.constantHours)}`;
    }
    $('#f-meta-status').textContent = faltaLv === null
      ? 'Faltam -- níveis'
      : faltaLv === 0
        ? `🎉 Meta Nv ${fmtNum(target)} alcançada!`
        : `Faltam ${fmtNum(faltaLv)} nv${metaEtaTxt}`;
    $('#hl-meta-left').textContent = faltaLv === null ? '--' : (faltaLv === 0 ? 'Meta OK!' : `${fmtNum(faltaLv)} Nv`);
    $('#hl-trainer-line').textContent = p.nick
      ? `[${code}] ${p.nick} · Nv ${fmtNum(p.level)} · 🪙 ${fmtCompact(p.gold)} · 💎 ${fmtNum(p.orbs)}`
      : `Faça login na conta ${code} em Vídeo Normal e depois alterne para Sem Vídeo.`;

    const evHost = $('#farm-events-list');
    if (evHost && isTabActive('farm')) {
      const evHtml = !sess.events.length
        ? `<div class="muted">Capturas shiny, Bronze Boss Tokens e derrotas de boss (${code}) aparecerão aqui.</div>`
        : sess.events.slice(0, 25).map((item) =>
            `<div class="event-row ${item.kind === 'shiny' ? 'shiny' : item.kind === 'boss' ? 'boss' : ''}"><span>${escHtml(item.text)}</span><span class="muted">${escHtml(item.hora)}</span></div>`
          ).join('');
      setHtmlIfChanged(evHost, evHtml);
    }

    renderAccountsOverview();
  }

  // ── Radar de Mercado ──────────────────────────────────────────────────────
  function processMarketPacket(accountId, m) {
    const accId = accountId || 'c1';
    const ownNick = getAccState(accId).player.nick || getAccState('c1').player.nick;
    const pokes = ev.filtrarLinhasMercadoAbertas(m, ownNick);
    if (!pokes.length) return;

    const batch = [];
    for (const a of pokes) {
      const { resumo, matched } = ev.avaliarAnuncio(a, config.regras, pokedex);
      resumo.sourceAccountId = accId;
      batch.push({ resumo, matched, em: Date.now() });

      if (matched.length > 0) {
        const key = `${resumo.anuncioId || resumo.nome}:${resumo.preco}:${resumo.moeda}`;
        if (!seenDealKeys.has(key)) {
          seenDealKeys.add(key);
          feedMatches.unshift({ resumo, matched, em: Date.now() });
          if (feedMatches.length > 100) feedMatches.pop();

          const precoStr = resumo.moeda === 'orb' ? `${fmtNum(resumo.preco)} gemas` : `${fmtNum(resumo.preco)} ouro`;
          const titulo = `🎯 Oferta: ${resumo.shiny ? '✨ ' : ''}${resumo.nome} (${precoStr})`;
          const corpo = `P${resumo.potencia} · Q ${resumo.quality.toFixed(2)} · Nv ${fmtNum(resumo.level)} · PvP 1500: ${fmtNum(resumo.pwr1500)} (${resumo.alc}🏹)`;
          $('#hl-last-deal').textContent = `Último alerta: ${titulo} — ${corpo}`;
          if (config.notify) {
            hub.notifyDeal({
              title: titulo,
              body: corpo,
              accountId: accId,
              deal: { anuncioId: resumo.anuncioId, nome: resumo.nome, speciesId: resumo.speciesId },
            });
          }
          if (config.sound) playBeep();
        }
      }
    }

    feedAll = batch.slice(0, 40);
    if (isTabActive('radar')) renderFeed();
  }

  function runNextScan() {
    const ativas = config.regras.filter((r) => r.ativa !== false);
    if (!ativas.length) {
      $('#radar-status').textContent = 'Nenhuma regra ativa para escanear.';
      return;
    }
    const regra = ativas[ruleCursor % ativas.length];
    ruleCursor++;

    const targetAcc = getAccState('c1').wsReady ? 'c1' : activeAccountId;
    sendToGame('scan-market', {
      busca: regra.buscaServidor || '',
      moeda: regra.moeda || 'orb',
      ordem: regra.ordemServidor || 'baratos',
      soShiny: !!regra.apenasShiny,
      soMega: !!regra.apenasMega,
      soP5: Number(regra.potMin) === 5,
      semOutland: !!regra.semOutland,
      nivelMax: regra.nvMax || '',
      potenciaMin: regra.potMin > 1 ? regra.potMin : '',
      pausarSeAberto: config.pauseOnModal,
    }, targetAcc);
  }

  function restartRadarTimer() {
    if (radarTimer) clearInterval(radarTimer);
    radarTimer = null;
    if ($('#chk-radar-auto').checked) {
      const ms = Math.max(10000, Number($('#sel-radar-interval').value) || 25000);
      config.intervaloMs = ms;
      radarTimer = setInterval(runNextScan, ms);
      runNextScan();
      $('#radar-status').textContent = `Radar ativo: consultando Mercado a cada ${Math.round(ms / 1000)}s.`;
    } else {
      $('#radar-status').textContent = 'Radar em pausa (analisa passivamente tudo que você abrir no Mercado).';
    }
  }

  function openRuleForm(rule = null) {
    const fold = $('#fold-rules');
    if (fold) fold.open = true;
    editingRuleId = rule ? rule.id : null;
    $('#r-nome').value = rule?.nome || '';
    $('#r-especies').value = rule?.especies || '';
    $('#r-busca').value = rule?.buscaServidor || '';
    $('#r-moeda').value = rule?.moeda || 'orb';
    $('#r-max-orb').value = String(rule?.precoMaxOrb ?? 15000);
    $('#r-max-gold').value = String(rule?.precoMaxGold ?? 0);
    $('#r-pot').value = String(rule?.potMin ?? 1);
    $('#r-qual').value = String(rule?.qualMin ?? 0);
    $('#r-nota').value = String(rule?.notaMin ?? 0);
    $('#r-pwr1500').value = String(rule?.pwr1500Min ?? 0);
    $('#r-nvmax').value = String(rule?.nvMax ?? 0);
    $('#r-alc').value = String(rule?.alcMin ?? 1);
    $('#r-shiny').checked = !!rule?.apenasShiny;
    $('#r-mega').checked = !!rule?.apenasMega;
    if ($('#r-zmove')) $('#r-zmove').checked = !!rule?.apenasZMove;
    if ($('#r-aoe')) $('#r-aoe').checked = !!rule?.apenasAoe;
    $('#r-passiva').checked = !!rule?.apenasComPassiva;
    $('#new-rule-box').style.display = 'block';
  }

  function renderRules() {
    const host = $('#rule-list');
    const activeCount = (config.regras || []).filter((r) => r.ativa !== false).length;
    const badgeEl = $('#rules-active-badge');
    if (badgeEl) badgeEl.textContent = `${activeCount} ativa${activeCount === 1 ? '' : 's'}`;
    host.innerHTML = '';
    if (!config.regras.length) {
      host.innerHTML = '<div class="muted">Sem regras. Clique "+ Nova Regra" ou "Presets Meta".</div>';
      return;
    }
    for (const r of config.regras) {
      const el = document.createElement('div');
      el.className = 'rule-item' + (r.ativa === false ? ' off' : '');
      const moedaLabel = r.moeda === 'orb'
        ? `💎 <= ${r.precoMaxOrb ? fmtNum(r.precoMaxOrb) : '∞'}`
        : r.moeda === 'gold'
          ? `🪙 <= ${fmtNum(r.precoMaxGold) || '∞'}`
          : '💎/🪙';
      const extras = [
        r.apenasShiny ? 'Shiny' : '',
        r.apenasMega ? 'Mega' : '',
        r.apenasZMove ? 'Z-Move' : '',
        r.apenasAoe ? 'AoE' : '',
        r.potMin > 1 ? `P${r.potMin}+` : '',
        r.qualMin > 0 ? `Q>=${r.qualMin}` : '',
        r.notaMin > 0 ? `N>=${r.notaMin}` : '',
        r.pwr1500Min > 0 ? `PvP1500>=${fmtCompact(r.pwr1500Min)}` : '',
        r.alcMin >= 2 ? `Alc ${r.alcMin}+` : '',
        r.nvMax > 0 ? `Nv<=${r.nvMax}` : '',
        r.apenasComPassiva ? 'Passiva' : '',
      ].filter(Boolean).join(' · ');

      el.innerHTML = `
        <div class="row between">
          <b>${escHtml(r.nome)}</b>
          <div class="row">
            <button class="sm ghost edit-rule" title="Editar regra">✎</button>
            <button class="sm toggle-rule">${r.ativa === false ? 'Ligar' : 'Pausar'}</button>
            <button class="sm danger del-rule">✕</button>
          </div>
        </div>
        <div class="muted" style="margin-top:3px;">${escHtml(moedaLabel)}${extras ? ' · ' + escHtml(extras) : ''}</div>
        <div class="muted">${r.especies ? 'Alvos: ' + escHtml(r.especies) : 'Qualquer espécie'}</div>
      `;
      el.querySelector('.edit-rule').onclick = () => openRuleForm(r);
      el.querySelector('.toggle-rule').onclick = () => {
        r.ativa = r.ativa === false;
        saveConfig();
        renderRules();
      };
      el.querySelector('.del-rule').onclick = () => {
        config.regras = config.regras.filter((x) => x.id !== r.id);
        saveConfig();
        renderRules();
      };
      host.appendChild(el);
    }
  }

  async function openDealInMarket(r) {
    if (!r) return;
    const nome = String(r.nome || '').trim();
    if (nome) hub.copyText(nome);
    const payload = {
      sourceAccountId: r.sourceAccountId || 'c1',
      anuncioId: Number(r.anuncioId) || 0,
      nome,
      speciesId: Number(r.speciesId) || 0,
      tipo: String(r.tipo || 'pokemon').toLowerCase(),
      itemId: Number(r.itemId) || 0,
    };
    if (typeof hub.openMarketDeal === 'function') {
      const res = await hub.openMarketDeal(payload).catch((err) => ({ ok: false, error: err?.message || 'Erro ao abrir anúncio.' }));
      if (res?.accountsState) applyAccountsState(res.accountsState);
      syncGameBounds();
      requestAnimationFrame(() => syncGameBounds());
      setTimeout(() => syncGameBounds(), 180);
      if (!res?.ok) {
        showDeckToast(res?.error || 'Não foi possível abrir o achadinho no PokeIdle.', 'err', 4800);
        return res;
      }
      if (res.note) {
        showDeckToast(res.note, res.queued ? 'warn' : 'ok', 3600);
      } else {
        showDeckToast(`Abrindo ${nome || (payload.anuncioId ? `#${payload.anuncioId}` : 'anúncio')} na conta ${(res.accountId || payload.sourceAccountId).toUpperCase()}...`, 'ok', 2200);
      }
      return res;
    }
    const targetAcc = payload.sourceAccountId;
    if (targetAcc !== activeAccountId || !getAccMeta(targetAcc)?.connected) {
      const sw = await hub.switchAccount(targetAcc);
      applyAccountsState(sw);
    }
    if (currentVideoMode === 'headless') {
      await setVideoMode('normal', targetAcc);
    }
    syncGameBounds();
    sendToGame('open-market-deal', payload, targetAcc);
    return { ok: true };
  }

  function renderFeed() {
    $('#cnt-matches').textContent = String(feedMatches.length);
    $('#cnt-all').textContent = String(feedAll.length);
    $('#btn-view-matches').classList.toggle('active', feedView === 'matches');
    $('#btn-view-all').classList.toggle('active', feedView === 'all');

    const baseLista = feedView === 'matches' ? feedMatches : feedAll;
    const q = feedSearch.trim().toLowerCase();
    const lista = baseLista.filter((item) => {
      const r = item?.resumo;
      if (!r) return false;
      if (feedFilter === 'mega' && !r.mega) return false;
      if (feedFilter === 'zmove' && !r.tmElemental) return false;
      if (feedFilter === 'aoe' && !r.tmAoe) return false;
      if (feedFilter === 'shiny' && !r.shiny) return false;
      if (q) {
        const hay = `${r.nome || ''} ${r.vendedor || ''} ${r.tmElemental || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const host = $('#feed-list');
    host.innerHTML = '';

    if (!lista.length) {
      host.innerHTML = `<div class="muted">${
        baseLista.length
          ? 'Nenhum anúncio bate com o filtro atual.'
          : (feedView === 'matches'
            ? 'Nenhum alerta ainda. Abra o Mercado no jogo ou clique em Escanear.'
            : 'Abra ou escaneie o Mercado para ver os anúncios analisados.')
      }</div>`;
      return;
    }

    for (const item of lista) {
      const r = item.resumo;
      const analise = ev.analisarParaTime(r, teamProfile, pokedex);
      const el = document.createElement('div');
      el.className = 'deal-card clickable' + (item.matched?.length ? ' match' : '');
      el.title = 'Clique para abrir este Pokémon no Mercado do jogo';
      const precoCls = r.moeda === 'orb' ? 'price-orb' : 'price-gold';
      const precoTxt = r.moeda === 'orb' ? `💎 ${fmtNum(r.preco)}` : `🪙 ${fmtCompact(r.preco)}`;
      const alcBadge = r.alc >= 2 ? `<span class="badge rng">Alc ${r.alc}</span>` : `<span class="badge">Melee</span>`;
      const megaBadge = r.mega ? '<span class="badge mega">MEGA</span>' : '';
      const zBadge = r.tmElemental ? `<span class="badge zmove">Z-${escHtml(r.tmElemental)}</span>` : '';
      const aoeBadge = r.tmAoe ? '<span class="badge aoe">AoE</span>' : '';
      const pasBadge = r.pas ? `<span class="badge pas">${escHtml(r.pas)}</span>` : '';
      const cbBadge = r.custoBeneficioTxt ? `<span class="badge cb">${escHtml(r.custoBeneficioTxt)}</span>` : '';
      const gradeBadge = `<span class="grade-badge grade-${escHtml(analise.notaEncaixe)}" title="${escHtml(analise.veredito)}">Time ${escHtml(analise.notaEncaixe)}</span>`;

      el.innerHTML = `
        <div class="row between nowrap" style="gap:6px;">
          <div class="row" style="gap:4px; min-width:0;">
            ${r.shiny ? '<span class="badge shiny">SHINY</span>' : ''}
            ${megaBadge}
            <span class="badge ${r.potencia === 5 ? 'p5' : r.potencia === 4 ? 'p4' : ''}">P${r.potencia}</span>
            <b style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escHtml(r.nome)}</b>
            <span class="muted">Nv ${fmtNum(r.level)}</span>
          </div>
          <span class="${precoCls}" style="white-space:nowrap; flex-shrink:0;">${precoTxt}</span>
        </div>
        <div class="row" style="gap:4px;">
          ${gradeBadge}
          ${zBadge}
          ${aoeBadge}
          ${alcBadge}
          ${pasBadge}
          ${cbBadge}
          <span class="badge">Q ${r.quality.toFixed(3)}</span>
          ${r.nota != null ? `<span class="badge">N ${r.nota.toFixed(2)}</span>` : ''}
          <span class="muted">IV ${r.ivSum}</span>
        </div>
        <div class="row between muted" style="padding-top:2px; border-top:1px solid var(--border);">
          <span>PvP <b>${fmtNum(r.pwrAtual)}</b> · Nv1500 <b>${fmtNum(r.pwr1500)}</b></span>
          <div class="row nowrap" style="gap:3px;">
            <button class="sm primary btn-open-market" title="Abrir este anúncio no Mercado">Abrir</button>
            <button class="sm ghost btn-ai" title="Copiar prompt enxuto com seu time">IA</button>
            <button class="sm ghost btn-a" title="Fixar no Slot A">A</button>
            <button class="sm ghost btn-b" title="Fixar no Slot B">B</button>
            <button class="sm ghost btn-calc">Calc</button>
          </div>
        </div>
        ${item.matched?.length ? `<div class="muted" style="color:#6ee7b7">Regra: ${item.matched.map((m) => escHtml(m.nome)).join(', ')}</div>` : ''}
      `;
      el.onclick = (clickEv) => {
        if (clickEv.target.closest('button')) return;
        openDealInMarket(r);
      };
      el.querySelector('.btn-open-market').onclick = (clickEv) => {
        clickEv.stopPropagation();
        openDealInMarket(r);
      };
      el.querySelector('.btn-ai').onclick = (clickEv) => {
        clickEv.stopPropagation();
        hub.copyText(ev.gerarPromptEnxuto(r, analise, teamProfile, pokedex));
        const btn = clickEv.currentTarget;
        btn.textContent = '✓';
        setTimeout(() => { btn.textContent = 'IA'; }, 1200);
      };
      el.querySelector('.btn-a').onclick = (clickEv) => {
        clickEv.stopPropagation();
        slotA = r;
        renderComparison();
        setCalcSubTab('pvp');
        switchTab('calc');
      };
      el.querySelector('.btn-b').onclick = (clickEv) => {
        clickEv.stopPropagation();
        slotB = r;
        renderComparison();
        setCalcSubTab('pvp');
        switchTab('calc');
      };
      el.querySelector('.btn-calc').onclick = (clickEv) => {
        clickEv.stopPropagation();
        loadInCalc(r, { fromRadar: true });
        setCalcSubTab('pvp');
        switchTab('calc');
      };
      host.appendChild(el);
    }
  }

  // ── Calculadora PvP / Outland, Simulador de Evolução & Comparador A x B ──
  function setCalcRefinoInputs(ref) {
    const r = ref && typeof ref === 'object' ? ref : {};
    const map = [
      ['#c-ref-hp', Number(r.hp) || 0],
      ['#c-ref-atk', Number(r.atk) || 0],
      ['#c-ref-def', Number(r.def) || 0],
      ['#c-ref-spa', Number(r.spAtk) || 0],
      ['#c-ref-spd2', Number(r.spDef) || 0],
    ];
    let total = 0;
    for (const [sel, val] of map) {
      const el = $(sel);
      const clean = Math.max(0, Math.floor(val));
      if (el) el.value = String(clean);
      total += clean;
    }
    const badge = $('#calc-ref-badge');
    if (badge) badge.textContent = `+${total}`;
    currentCalcRefino = total > 0
      ? { hp: map[0][1], atk: map[1][1], def: map[2][1], spAtk: map[3][1], spDef: map[4][1], speed: 0 }
      : null;
  }

  function readCalcRefinoFromInputs() {
    const hp = Math.max(0, Math.floor(Number($('#c-ref-hp')?.value) || 0));
    const atk = Math.max(0, Math.floor(Number($('#c-ref-atk')?.value) || 0));
    const def = Math.max(0, Math.floor(Number($('#c-ref-def')?.value) || 0));
    const spAtk = Math.max(0, Math.floor(Number($('#c-ref-spa')?.value) || 0));
    const spDef = Math.max(0, Math.floor(Number($('#c-ref-spd2')?.value) || 0));
    const total = hp + atk + def + spAtk + spDef;
    const badge = $('#calc-ref-badge');
    if (badge) badge.textContent = `+${total}`;
    currentCalcRefino = total > 0 ? { hp, atk, def, spAtk, spDef, speed: 0 } : null;
    return currentCalcRefino;
  }

  function updateCalcLvPresetButtons() {
    document.querySelectorAll('#calc-lv-presets .calc-lv-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.lvPreset === calcTargetLvMode);
    });
  }

  function populateCalcEvolutionSelect(sourceEsp, preferredTargetId = null) {
    const sel = $('#c-evo-target');
    if (!sel) return [];
    const dests = sourceEsp ? ev.listarDestinosEvolucao(sourceEsp.id, pokedex) : [];
    if (!dests.length) {
      sel.innerHTML = '<option value="">--</option>';
      return [];
    }
    const prevVal = Number(preferredTargetId || sel.value || 0);
    sel.innerHTML = dests.map((d) => {
      const kindTag = d.isSelf
        ? (d.isMega ? 'Mega atual' : (d.isFinal ? 'Forma atual' : 'Pré-evo atual'))
        : (d.isMega ? 'MEGA' : 'Final');
      return `<option value="${d.id}">${escHtml(d.name)} (${kindTag} · ${alcTag(d.alc)})</option>`;
    }).join('');

    const hasPrev = dests.some((d) => d.id === prevVal);
    if (preferredTargetId && hasPrev) {
      sel.value = String(prevVal);
    } else if (!preferredTargetId && calcLastSourceSpeciesId === sourceEsp.id && hasPrev) {
      sel.value = String(prevVal);
    } else {
      // Ao mudar de espécie: se há evolução final, pré-seleciona automaticamente (1 única final -> ela; várias -> 1ª final)
      const finals = dests.filter((d) => !d.isSelf && d.isFinal);
      if (finals.length === 1) {
        sel.value = String(finals[0].id);
      } else if (finals.length > 1) {
        sel.value = String(finals[0].id);
      } else {
        sel.value = String(sourceEsp.id);
      }
    }
    calcLastSourceSpeciesId = sourceEsp.id;
    return dests;
  }

  function loadInCalc(r, opts = {}) {
    calcLastSourceSpeciesId = 0; // força recalcular opções de evolução para a nova espécie
    $('#c-busca').value = r.nome;
    $('#c-lv').value = r.level;
    $('#c-pot').value = r.potencia;
    $('#c-qual').value = Number(r.quality || 1).toFixed(3);
    $('#c-shiny').value = r.shiny ? '1' : '0';
    if ($('#c-zmove')) $('#c-zmove').checked = !!r.tmElemental;
    $('#c-iv-hp').value = r.ivs.hp;
    $('#c-iv-atk').value = r.ivs.atk;
    $('#c-iv-def').value = r.ivs.def;
    $('#c-iv-spa').value = r.ivs.spAtk;
    $('#c-iv-spd2').value = r.ivs.spDef;
    $('#c-iv-vel').value = r.ivs.speed;
    setCalcRefinoInputs(r.refino || null);
    if (r.preco != null) $('#c-preco').value = String(r.preco || 0);
    if (r.moeda === 'orb' || r.moeda === 'gold') $('#c-moeda').value = r.moeda;

    // Preserva nível alvo fixado (ex.: 3000) ao enviar do Radar ou colar outra ficha; se estava em 'Atual', acompanha r.level
    if (calcTargetLvMode === 'actual') {
      if ($('#c-target-lv')) $('#c-target-lv').value = String(r.level || 1500);
    } else if (opts.resetTargetToActual) {
      calcTargetLvMode = 'actual';
      if ($('#c-target-lv')) $('#c-target-lv').value = String(r.level || 1500);
    }
    updateCalcLvPresetButtons();
    updateCalc();
  }

  function alcTag(alc) {
    return Number(alc) >= 2 ? `${alc}🏹` : '1🗡️';
  }

  function renderTypeChipsHtml(tipos) {
    return (Array.isArray(tipos) ? tipos : []).filter(Boolean).map((t) => {
      const low = String(t).toLowerCase();
      return `<span class="type-chip type-${escHtml(low)}">${escHtml(t)}</span>`;
    }).join('');
  }

  function getCalcBagItemsC1() {
    const c1 = (routinesState?.accounts || []).find((a) => a && a.id === 'c1');
    if (c1?.items && typeof c1.items === 'object') return c1.items;
    return null;
  }

  function getCalcPvpTeamMembers() {
    const members = Array.isArray(pvpAgentState?.members) ? pvpAgentState.members : [];
    return members.filter((m) => m && Number(m.speciesId) > 0 && Number(m.level) > 0);
  }

  function renderLocalVerdict(resumo, analise) {
    const box = $('#local-verdict-box');
    if (!box) return;
    if (!resumo || !analise) {
      box.innerHTML = '<div class="muted">Selecione ou cole um Pokémon acima para análise local imediata (0 tokens).</div>';
      return;
    }
    const evoInfo = analise.espFinal && analise.espFinal.id !== analise.espAtual?.id
      ? `${escHtml(analise.espAtual.name)} (${alcTag(analise.espAtual.alc)}) → <b>${escHtml(analise.espFinal.name)}</b> (${alcTag(analise.espFinal.alc)}) Nv 1.500: <b>${fmtNum(analise.pwr1500Final)}</b>`
      : `Nv 1.500: <b>${fmtNum(analise.pwr1500Final)}</b>`;
    const megaInfo = analise.espMega
      ? ` · Mega: <b>${escHtml(analise.espMega.name)}</b> (${alcTag(analise.espMega.alc)}, ${fmtNum(analise.pwr1500Mega)})`
      : '';
    const prosHtml = analise.pros.map((p) => `<div class="pos">✅ ${escHtml(p)}</div>`).join('');
    const contrasHtml = analise.contras.map((c) => `<div class="neg">⚠️ ${escHtml(c)}</div>`).join('');
    box.innerHTML = `
      <div class="row between" style="margin-bottom:4px;">
        <span><span class="grade-badge grade-${escHtml(analise.notaEncaixe)}">Nota ${escHtml(analise.notaEncaixe)}</span> <b>${escHtml(analise.veredito)}</b></span>
      </div>
      <div class="muted" style="margin-bottom:5px;">${evoInfo}${megaInfo} · C/ IV ideal: <b>${fmtNum(analise.pwr1500IdealIvs)}</b></div>
      ${prosHtml}
      ${contrasHtml}
    `;
  }

  function updateCalc() {
    const q = $('#c-busca').value.trim().toLowerCase();
    const esp = dexByName.get(q) || Object.values(pokedex).find((e) => e.name.toLowerCase().includes(q));
    const host = $('#calc-result');
    if (!esp) {
      currentCalcSummary = null;
      currentCalcAnalysis = null;
      currentCalcSim = null;
      calcLastSourceSpeciesId = 0;
      if ($('#c-evo-target')) $('#c-evo-target').innerHTML = '<option value="">--</option>';
      host.innerHTML = '<div class="muted">Espécie não encontrada.</div>';
      renderLocalVerdict(null, null);
      return;
    }

    const dests = populateCalcEvolutionSelect(esp);
    const targetId = Number($('#c-evo-target')?.value) || esp.id;
    const curLv = Math.max(1, Math.floor(Number($('#c-lv').value) || 1));
    if (calcTargetLvMode === 'actual' && $('#c-target-lv')) {
      $('#c-target-lv').value = String(curLv);
    }
    const targetLv = Math.max(1, Math.floor(Number($('#c-target-lv')?.value) || curLv));
    const withZMove = !!$('#c-zmove')?.checked;
    const refino = readCalcRefinoFromInputs();
    const preco = Math.max(0, Number($('#c-preco')?.value) || 0);
    const moeda = $('#c-moeda')?.value || 'orb';

    const pk = {
      speciesId: esp.id,
      nome: esp.name,
      level: curLv,
      potencia: Math.max(1, Math.min(5, Number($('#c-pot').value) || 1)),
      quality: Math.max(0.8, Math.min(1.8, Number($('#c-qual').value) || 1)),
      shiny: $('#c-shiny').value === '1',
      tmElemental: withZMove ? (esp.t1 || 'Z-MOVE') : null,
      refino,
      ivs: {
        hp: Math.max(1, Math.min(32, Number($('#c-iv-hp').value) || 1)),
        atk: Math.max(1, Math.min(32, Number($('#c-iv-atk').value) || 1)),
        def: Math.max(1, Math.min(32, Number($('#c-iv-def').value) || 1)),
        spAtk: Math.max(1, Math.min(32, Number($('#c-iv-spa').value) || 1)),
        spDef: Math.max(1, Math.min(32, Number($('#c-iv-spd2').value) || 1)),
        speed: Math.max(1, Math.min(32, Number($('#c-iv-vel').value) || 1)),
      },
    };

    const sim = ev.simularEvolucaoPvp(pk, targetId, targetLv, {
      withZMove,
      refino,
      preco,
      moeda,
      flipCatalog: flipCatalogData,
      bagItems: getCalcBagItemsC1(),
      pvpTeamMembers: getCalcPvpTeamMembers(),
    }, pokedex);

    currentCalcSim = sim;
    currentCalcSummary = sim ? sim.summaryForCompare : ev.resumoFicha({ preco, moeda, ficha: pk }, pokedex);
    currentCalcAnalysis = ev.analisarParaTime(currentCalcSummary, teamProfile, pokedex);
    renderLocalVerdict(currentCalcSummary, currentCalcAnalysis);
    if (!sim) return;

    const evoTagHtml = sim.isEvolved
      ? `<span class="badge on">${escHtml(sim.sourceName)} → ${escHtml(sim.targetName)}</span>`
      : '';
    const megaBadge = sim.isMega ? '<span class="badge mega">MEGA</span>' : '';
    const zBadge = sim.withZMove ? '<span class="badge zmove">⚡ Z-Move</span>' : '';
    const secondaryZTxt = sim.withZMove
      ? `Sem Z-Move: <b>${fmtNum(sim.poderSemZMove)}</b>`
      : `Com Z-Move (3×): <b style="color:#a5f3fc;">${fmtNum(sim.poderComZMove)}</b>`;

    // Mini-tabela comparativa quando houver múltiplas evoluções ou Megas
    let multiEvoHtml = '';
    if (dests.length > 1) {
      const rows = dests.map((d) => {
        const s = ev.simularEvolucaoPvp(pk, d.id, targetLv, { withZMove, refino }, pokedex);
        return { d, s };
      }).filter((x) => x.s).sort((a, b) => {
        if (a.d.isSelf !== b.d.isSelf && !a.d.isFinal && !a.d.isMega) return 1;
        if (a.d.isSelf !== b.d.isSelf && !b.d.isFinal && !b.d.isMega) return -1;
        return b.s.poderSemZMove - a.s.poderSemZMove;
      });
      multiEvoHtml = `
        <div class="calc-section-title">
          <span>Evoluções &amp; Megas no Nv ${fmtNum(targetLv)} (N=${sim.nivelPvp})</span>
          <span>clique p/ selecionar</span>
        </div>
        <table class="cmp-table calc-evo-table">
          <thead>
            <tr>
              <th>Forma</th>
              <th style="text-align:center;">Alc</th>
              <th style="text-align:right;">PvP</th>
              <th style="text-align:right;">c/ Z-Move</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(({ d, s }) => `
              <tr class="calc-evo-row${d.id === sim.targetSpeciesId ? ' selected' : ''}" data-evo-pick="${d.id}">
                <td>${d.isMega ? '<span class="badge mega" style="margin-right:3px;">M</span>' : ''}${escHtml(d.name)}</td>
                <td style="text-align:center;">${alcTag(d.alc)}</td>
                <td class="num">${fmtNum(s.poderSemZMove)}</td>
                <td class="num" style="color:#a5f3fc;">${fmtNum(s.poderComZMove)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    }

    // Perda por IVs + Custo de Pedras
    const ivWarnHtml = sim.ivLoss.warnings.length
      ? sim.ivLoss.warnings.map((w) => `<div class="neg" style="margin-top:2px;">⚠️ ${escHtml(w)}</div>`).join('')
      : `<div class="pos" style="margin-top:2px;">✅ IVs relevantes bem equilibrados para ${escHtml(sim.targetName)} (${sim.rotuloStatOfensivo} IV ${sim.ivs[sim.statOfensivo]}, HP IV ${sim.ivs.hp}).</div>`;
    const stonesHtml = sim.evolutionCost && sim.evolutionCost.stepsCount > 0
      ? `<div class="muted" style="margin-top:4px; border-top:1px solid var(--border); padding-top:4px;">💎 Evolução: <b style="color:var(--text);">${escHtml(sim.evolutionCost.summaryText)}</b>${sim.evolutionCost.minEvoLevel ? ` · Nv mín. ${sim.evolutionCost.minEvoLevel}` : ''}</div>`
      : '';

    // Comparação com meu time PvP atual (somente leitura)
    let teamCmpHtml = '';
    if (sim.teamComparison) {
      const tc = sim.teamComparison;
      const diffCls = tc.diffVsWeakest >= 0 ? 'pos' : 'neg';
      const diffSign = tc.diffVsWeakest >= 0 ? '+' : '';
      const combinedList = [
        ...tc.entries.map((e) => ({ ...e, isSim: false })),
        {
          nome: `${sim.targetName} (Simulado)`,
          level: sim.level,
          alc: sim.alc,
          shiny: sim.shiny,
          hasZMove: sim.withZMove,
          poder: sim.poderAtivo,
          isSim: true,
        },
      ].sort((a, b) => b.poder - a.poder);
      teamCmpHtml = `
        <div class="calc-section-title">
          <span>Comparação c/ Meu Time PvP (${tc.totalTeam} titulares)</span>
          <span class="${diffCls}">Entraria em #${tc.rank}</span>
        </div>
        <div class="muted" style="margin-bottom:5px;">
          vs mais fraco (<b>${escHtml(tc.weakest.nome)}</b> Nv ${fmtNum(tc.weakest.level)} · ${fmtNum(tc.weakest.poder)}):
          <span class="${diffCls}">${diffSign}${fmtNum(tc.diffVsWeakest)} (${diffSign}${tc.pctVsWeakest}%)</span>
        </div>
        ${combinedList.map((row, idx) => `
          <div class="calc-team-row${row.isSim ? ' sim-entry' : ''}">
            <span><b>#${idx + 1}</b> ${row.shiny ? '✨ ' : ''}${escHtml(row.nome)} ${row.hasZMove ? '⚡' : ''}<span class="muted">Nv ${fmtNum(row.level)} · ${alcTag(row.alc)}</span></span>
            <b>${fmtNum(row.poder)}</b>
          </div>
        `).join('')}
      `;
    } else {
      teamCmpHtml = `<div class="muted" style="margin-top:7px;">Time PvP atual ainda não sincronizado na sessão (abra C1 ou a aba PvP IA para comparar com seus 5 titulares).</div>`;
    }

    host.innerHTML = `
      <div class="calc-hero-box">
        <div class="row" style="gap:4px; margin-bottom:5px; flex-wrap:wrap;">
          <b>#${sim.targetSpeciesId} ${escHtml(sim.targetName)}</b>
          ${evoTagHtml}
          ${megaBadge}
          ${zBadge}
          ${renderTypeChipsHtml(sim.tipos)}
          <span class="badge ${sim.alc >= 2 ? 'rng' : ''}">${alcTag(sim.alc)}</span>
          ${sim.pasNome ? `<span class="badge pas">${escHtml(sim.pasNome)}</span>` : ''}
        </div>
        <div class="row between" style="align-items:baseline; gap:6px;">
          <div class="calc-hero-pwr">${fmtNum(sim.poderAtivo)}</div>
          <span class="muted">Nv <b>${fmtNum(sim.level)}</b> · PvP <b>N=${sim.nivelPvp}</b></span>
        </div>
        <div class="calc-hero-sub">
          <span>${secondaryZTxt}</span>
          <span class="muted">c/ Speed (−${sim.speedDiscountPct.toFixed(2)}%): <b>${fmtNum(sim.poderAtivoComSpeed)}</b></span>
        </div>
      </div>

      <div class="stat-box">
        <div class="stat-mini"><b>${fmtNum(sim.stats.hp)}</b><span>HP (Comb ${fmtCompact(sim.stats.hpCombate)})</span></div>
        <div class="stat-mini"><b>${fmtNum(sim.stats.atk)}</b><span>ATK (N=${sim.nivelPvp})</span></div>
        <div class="stat-mini"><b>${fmtNum(sim.stats.def)}</b><span>DEF (N=${sim.nivelPvp})</span></div>
        <div class="stat-mini"><b>${fmtNum(sim.stats.spAtk)}</b><span>SP.ATK (N=${sim.nivelPvp})</span></div>
        <div class="stat-mini"><b>${fmtNum(sim.stats.spDef)}</b><span>SP.DEF (Méd ${fmtNum(Math.round(sim.stats.defMedia))})</span></div>
        <div class="stat-mini"><b>${fmtNum(sim.stats.speed)}</b><span>SPD (−${sim.speedDiscountPct.toFixed(2)}% CD)</span></div>
        <div class="stat-mini"><b>${fmtNum(sim.atkOutland1521)}</b><span>ATK Outland 1521</span></div>
        <div class="stat-mini"><b>${sim.cdInvestidaSeg.toFixed(2)}s</b><span>CD Investida</span></div>
        <div class="stat-mini"><b>${sim.bst}</b><span>BST Base</span></div>
      </div>

      <div class="calc-iv-box">
        <div class="row between">
          <span>Impacto dos IVs (${sim.ivSum}/192)</span>
          <span class="muted">vs IV 25: <b>−${sim.ivLoss.vs25Pct}%</b> · vs IV 32: <b>−${sim.ivLoss.vs32Pct}%</b></span>
        </div>
        ${ivWarnHtml}
        ${stonesHtml}
      </div>

      ${multiEvoHtml}
      ${teamCmpHtml}
    `;

    host.querySelectorAll('.calc-evo-row[data-evo-pick]').forEach((tr) => {
      tr.onclick = () => {
        const picked = tr.dataset.evoPick;
        if (picked && $('#c-evo-target')) {
          $('#c-evo-target').value = picked;
          updateCalc();
        }
      };
    });
  }

  function applyPastedFicha(rawText) {
    const parsed = ev.parseFichaTexto(rawText, pokedex);
    if (!parsed) return false;
    loadInCalc(parsed);
    return true;
  }

  function fmtDiff(diff, pct, invertGood = false) {
    if (diff === 0) return '<span class="muted">0</span>';
    const good = invertGood ? diff < 0 : diff > 0;
    const cls = good ? 'pos' : 'neg';
    const sign = diff > 0 ? '+' : '';
    const pctStr = pct !== null ? ` (${diff > 0 ? '+' : ''}${pct}%)` : '';
    return `<span class="${cls}">${sign}${fmtNum(diff)}${pctStr}</span>`;
  }

  function renderComparison() {
    const box = $('#cmp-ab-box');
    if (!slotA && !slotB) {
      box.innerHTML = '<div class="muted">Fixe um Pokémon em A (ex: seu time atual) e outro em B (ou clique A / B nos cards do Radar).</div>';
      return;
    }
    const label = (s) => {
      if (!s) return '<i>Vazio</i>';
      const nameTxt = s.isSimulatedEvo && s.sourceName
        ? `${escHtml(s.sourceName)} → ${escHtml(s.nome)}`
        : escHtml(s.nome);
      const zTag = s.tmElemental ? ' ⚡Z' : '';
      return `${s.shiny ? '✨ ' : ''}${nameTxt}${zTag} P${s.potencia} (Nv ${fmtNum(s.level)})`;
    };
    if (!slotA || !slotB) {
      box.innerHTML = `
        <div class="muted">Slot A: <b>${label(slotA)}</b></div>
        <div class="muted" style="margin-top:4px;">Slot B: <b>${label(slotB)}</b></div>
        <div class="muted" style="margin-top:6px;">Fixe o outro slot para ver a comparação lado a lado.</div>
      `;
      return;
    }
    const cmp = ev.compararFichas(slotA, slotB);
    const aSemZ = slotA.pwrSemZMove ?? (slotA.tmElemental ? Math.round((slotA.pwrAtual || 0) / 3) : (slotA.pwrAtual || 0));
    const bSemZ = slotB.pwrSemZMove ?? (slotB.tmElemental ? Math.round((slotB.pwrAtual || 0) / 3) : (slotB.pwrAtual || 0));
    const semZDiff = bSemZ - aSemZ;
    const semZPct = aSemZ > 0 ? Number(((semZDiff / aSemZ) * 100).toFixed(1)) : 0;
    const aComZ = slotA.pwrComZMove ?? (slotA.tmElemental ? (slotA.pwrAtual || 0) : aSemZ * 3);
    const bComZ = slotB.pwrComZMove ?? (slotB.tmElemental ? (slotB.pwrAtual || 0) : bSemZ * 3);
    const comZDiff = bComZ - aComZ;
    const comZPct = aComZ > 0 ? Number(((comZDiff / aComZ) * 100).toFixed(1)) : 0;
    box.innerHTML = `
      <div class="row between muted" style="margin-bottom:4px; gap:6px;">
        <span><b>A:</b> ${label(slotA)}</span>
        <span><b>B:</b> ${label(slotB)}</span>
      </div>
      <table class="cmp-table">
        <thead><tr><th>Métrica</th><th style="text-align:right">A</th><th style="text-align:right">B</th><th style="text-align:right">Δ (B − A)</th></tr></thead>
        <tbody>
          <tr><td><b>PvP Alvo</b></td><td class="num"><b>${fmtNum(slotA.pwrAtual)}</b></td><td class="num"><b>${fmtNum(slotB.pwrAtual)}</b></td><td class="num">${fmtDiff(cmp.pwrAtualDiff, cmp.pwrAtualPct)}</td></tr>
          <tr><td>Sem Z-Move</td><td class="num">${fmtNum(aSemZ)}</td><td class="num">${fmtNum(bSemZ)}</td><td class="num">${fmtDiff(semZDiff, semZPct)}</td></tr>
          <tr><td>Com Z-Move</td><td class="num">${fmtNum(aComZ)}</td><td class="num">${fmtNum(bComZ)}</td><td class="num">${fmtDiff(comZDiff, comZPct)}</td></tr>
          <tr><td>PvP Nv 1.500</td><td class="num">${fmtNum(slotA.pwr1500)}</td><td class="num">${fmtNum(slotB.pwr1500)}</td><td class="num">${fmtDiff(cmp.pwr1500Diff, cmp.pwr1500Pct)}</td></tr>
          <tr><td>Outland ATK</td><td class="num">${fmtNum(slotA.atk1521)}</td><td class="num">${fmtNum(slotB.atk1521)}</td><td class="num">${fmtDiff(cmp.atk1521Diff, cmp.atk1521Pct)}</td></tr>
          <tr><td>Alcance PvP</td><td class="num">${alcTag(slotA.alc)}</td><td class="num">${alcTag(slotB.alc)}</td><td class="num">${fmtDiff(cmp.alcDiff, null)}</td></tr>
          <tr><td>IV Somado</td><td class="num">${slotA.ivSum}</td><td class="num">${slotB.ivSum}</td><td class="num">${fmtDiff(cmp.ivSumDiff, null)}</td></tr>
          <tr><td>CD Investida</td><td class="num">${slotA.cdInvestidaSeg.toFixed(2)}s</td><td class="num">${slotB.cdInvestidaSeg.toFixed(2)}s</td><td class="num">${cmp.cdDiffSeg === 0 ? '<span class="muted">0s</span>' : `<span class="${cmp.cdDiffSeg < 0 ? 'pos' : 'neg'}">${cmp.cdDiffSeg > 0 ? '+' : ''}${cmp.cdDiffSeg}s</span>`}</td></tr>
        </tbody>
      </table>
    `;
  }

  // ── Calculadora de Tempo p/ Nível (XP Atual & Eventos do Servidor) ────────
  function fmtHoursLong(hours) {
    if (hours == null || !Number.isFinite(Number(hours)) || Number(hours) < 0) return '--';
    const hVal = Number(hours);
    if (hVal === 0) return 'Alcançado!';
    if (hVal < (1 / 60)) return `${Math.max(1, Math.round(hVal * 3600))}s`;
    const totalMin = Math.max(1, Math.ceil(hVal * 60 - 1e-6));
    const days = Math.floor(totalMin / 1440);
    const remMin = totalMin % 1440;
    const h = Math.floor(remMin / 60);
    const m = remMin % 60;
    if (days >= 365) return `${(days / 365).toFixed(1)} anos`;
    if (days > 0) return `${days}d ${h}h ${String(m).padStart(2, '0')}m`;
    if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
    return `${m}m`;
  }

  function fmtArrivalDate(tsMs, nowMs = Date.now()) {
    if (!tsMs || !Number.isFinite(tsMs)) return '';
    const d = new Date(tsMs);
    const now = new Date(nowMs);
    const timeStr = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    if (sameDay) return `Hoje às ${timeStr}`;
    const tom = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const isTom = d.getFullYear() === tom.getFullYear() && d.getMonth() === tom.getMonth() && d.getDate() === tom.getDate();
    if (isTom) return `Amanhã às ${timeStr}`;
    const diffDays = (tsMs - nowMs) / 86_400_000;
    if (diffDays > 180) return d.toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' });
    const dateStr = d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
    return `${dateStr} às ${timeStr}`;
  }

  function fmtRateInputShort(xpPerHour, unit = 'hour') {
    const u = String(unit || 'hour');
    const div = u === 'sec' ? 3600 : (u === 'min' ? 60 : 1);
    const v = Number(xpPerHour || 0) / div;
    if (!(v > 0)) return '';
    if (v >= 1e12) return `${(v / 1e12).toFixed(2)}T`;
    if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
    if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
    return String(Math.round(v));
  }

  function setCalcSubTab(sub) {
    calcSubTab = sub === 'xp' ? 'xp' : 'pvp';
    document.querySelectorAll('#calc-subtabs .chip-filter[data-calc-sub]').forEach((b) => {
      b.classList.toggle('active', b.dataset.calcSub === calcSubTab);
    });
    const pvpPane = $('#calc-sub-pvp');
    const xpPane = $('#calc-sub-xp');
    if (pvpPane) pvpPane.classList.toggle('active', calcSubTab === 'pvp');
    if (xpPane) xpPane.classList.toggle('active', calcSubTab === 'xp');
    if (calcSubTab === 'xp') {
      populateXpCalcSources();
      syncXpCalcFromLive(false);
      updateXpCalc();
    } else {
      updateCalc();
    }
  }

  function getActiveServerEventForXpCalc(isPokemon = false) {
    const rawEv = eventXpState?.evento || null;
    if (!rawEv || !rawEv.active) {
      return { active: false, pct: 0, remainingHours: 0, label: 'Sem evento XP ativo' };
    }
    const pct = isPokemon
      ? (Number(rawEv.xpPokemonPct) || 0)
      : (Number(rawEv.xpTreinadorPct) || 0);
    const remMs = rawEv.terminaEm > 0
      ? Math.max(0, Number(rawEv.terminaEm) - Date.now())
      : Math.max(0, Number(rawEv.restanteMs) || 0);
    const remainingHours = remMs > 0 ? Number((remMs / 3_600_000).toFixed(2)) : 0;
    return {
      active: pct > 0 && (rawEv.terminaEm === 0 || remMs > 0),
      pct,
      remainingHours,
      remMs,
      label: rawEv.label || `+${pct}% XP`,
    };
  }

  function getXpCalcSourceSnapshot(sourceKey = xpCalcState.sourceKey) {
    const key = String(sourceKey || 'manual');
    if (key === 'manual') return { kind: 'manual', label: 'Manual', isPokemon: false };

    const routById = new Map((routinesState?.accounts || []).map((a) => [a.id, a]));
    if (key.startsWith('acc:')) {
      const accId = key.slice(4);
      const locSt = getAccState(accId);
      const locMeta = getAccMeta(accId);
      const rt = routById.get(accId) || null;
      const locConnected = !!locMeta?.connected && !!locSt?.player?.nick;
      const rates = calcAccRates(locSt);
      if (locConnected) {
        return {
          kind: 'account',
          accountId: accId,
          isPokemon: false,
          connected: true,
          host: 'PC',
          label: `${accId.toUpperCase()} · ${locSt.player.nick}`,
          level: Number(locSt.player.level) || 1,
          xp: Number(locSt.player.xp) || null,
          recentXpH: rates.recentXpH,
          recentXpSpanMs: rates.recentXpSpanMs,
          sessionXpH: rates.xpH,
        };
      }
      if (rt && rt.connected) {
        return {
          kind: 'account',
          accountId: accId,
          isPokemon: false,
          connected: true,
          host: rt.source === 'mini-pc' ? 'Mini-PC' : 'PC',
          label: `${accId.toUpperCase()} · ${rt.nick || rt.label || accId.toUpperCase()}`,
          level: Number(rt.level) || 1,
          xp: rt.xp != null ? Number(rt.xp) : null,
          recentXpH: rt.recentXpH != null ? Number(rt.recentXpH) : null,
          recentXpSpanMs: Number(rt.recentXpSpanMs) || 0,
          sessionXpH: rt.xpH != null ? Number(rt.xpH) : null,
        };
      }
      return {
        kind: 'account',
        accountId: accId,
        isPokemon: false,
        connected: false,
        host: 'Offline',
        label: `${accId.toUpperCase()} (offline)`,
        level: Number(rt?.level || locSt?.player?.level || 0) || null,
        xp: null,
        recentXpH: null,
        recentXpSpanMs: 0,
        sessionXpH: null,
      };
    }

    if (key.startsWith('pk:')) {
      const parts = key.split(':');
      const accId = parts[1];
      const pkId = parts.slice(2).join(':');
      const rt = routById.get(accId) || null;
      const pk = (rt?.partyProgress || []).find((p) => String(p.id) === pkId);
      if (pk) {
        return {
          kind: 'pokemon',
          accountId: accId,
          isPokemon: true,
          connected: !!rt?.connected,
          host: rt?.source === 'mini-pc' ? 'Mini-PC' : 'PC',
          label: `${accId.toUpperCase()} · ${pk.shiny ? '✨ ' : ''}${pk.nome}`,
          level: Number(pk.level) || 1,
          xp: Number(pk.xp) || null,
          recentXpH: pk.xpH != null ? Number(pk.xpH) : null,
          recentXpSpanMs: 0,
          sessionXpH: pk.xpH != null ? Number(pk.xpH) : null,
        };
      }
    }
    return { kind: 'manual', label: 'Manual', isPokemon: false };
  }

  function populateXpCalcSources() {
    const sel = $('#xpcalc-source');
    if (!sel) return;
    const prev = sel.value || xpCalcState.sourceKey || `acc:${activeAccountId}`;
    const routById = new Map((routinesState?.accounts || []).map((a) => [a.id, a]));
    const opts = [];

    for (const accId of ['c1', 'c2', 'c3', 'c4']) {
      const snap = getXpCalcSourceSnapshot(`acc:${accId}`);
      const lvTag = snap.level ? `Nv ${fmtNum(snap.level)}` : 'offline';
      const rateTag = snap.recentXpH > 0
        ? ` · ${fmtCompact(snap.recentXpH)}/h`
        : (snap.sessionXpH > 0 ? ` · ${fmtCompact(snap.sessionXpH)}/h` : '');
      opts.push(`<option value="acc:${accId}">${escHtml(snap.label)} (${snap.host} · ${lvTag}${rateTag})</option>`);
    }

    const activeRt = routById.get(activeAccountId) || routById.get('c1');
    const party = Array.isArray(activeRt?.partyProgress) ? activeRt.partyProgress : [];
    if (party.length) {
      opts.push('<optgroup label="Pokémon da Equipe (ao vivo)">');
      for (const pk of party) {
        const rateTag = pk.xpH > 0 ? ` · ${fmtCompact(pk.xpH)}/h` : '';
        opts.push(`<option value="pk:${escHtml(activeRt.id)}:${escHtml(pk.id)}">${pk.active ? '⚔️ ' : ''}${pk.shiny ? '✨ ' : ''}${escHtml(pk.nome)} (Nv ${fmtNum(pk.level)}${rateTag})</option>`);
      }
      opts.push('</optgroup>');
    }
    opts.push('<option value="manual">Manual (digitar tudo livre)</option>');

    const html = opts.join('');
    if (sel.dataset.sig !== html) {
      sel.dataset.sig = html;
      sel.innerHTML = html;
      if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
      else sel.value = `acc:${activeAccountId}`;
    }
    xpCalcState.sourceKey = sel.value;
  }

  function syncXpCalcFromLive(forceOverwrite = false) {
    const snap = getXpCalcSourceSnapshot(xpCalcState.sourceKey);
    const evInfo = getActiveServerEventForXpCalc(snap.isPokemon);

    const rateRow = $('#xpcalc-live-rate-row');
    const rateInfoEl = $('#xpcalc-live-rate-info');
    if (snap.kind !== 'manual' && (snap.recentXpH > 0 || snap.sessionXpH > 0)) {
      if (rateRow) rateRow.style.display = 'block';
      const parts = [];
      if (snap.recentXpH > 0) parts.push(`Agora: ${fmtCompact(snap.recentXpH)}/h`);
      if (snap.sessionXpH > 0) parts.push(`Sessão: ${fmtCompact(snap.sessionXpH)}/h`);
      if (rateInfoEl) rateInfoEl.textContent = parts.join(' · ');
    } else if (rateRow) {
      rateRow.style.display = 'none';
    }

    if (snap.kind !== 'manual') {
      if (snap.level && (forceOverwrite || !xpCalcState.userEditedLevel)) {
        if ($('#xpcalc-cur-lv')) $('#xpcalc-cur-lv').value = String(snap.level);
        xpCalcState.liveExactXp = snap.xp;
        const tgtEl = $('#xpcalc-tgt-lv');
        if (tgtEl && (forceOverwrite || Number(tgtEl.value) <= snap.level)) {
          const defTarget = snap.accountId === 'c1' && config.targetLevel > snap.level
            ? config.targetLevel
            : (Math.ceil((snap.level + 50) / 100) * 100);
          tgtEl.value = String(Math.max(snap.level + 10, defTarget));
        }
      }

      const preferredRate = xpCalcState.rateMode === 'session'
        ? (snap.sessionXpH > 0 ? snap.sessionXpH : snap.recentXpH)
        : (snap.recentXpH > 0 ? snap.recentXpH : snap.sessionXpH);
      if (preferredRate > 0 && (forceOverwrite || !xpCalcState.userEditedRate || !$('#xpcalc-rate')?.value.trim())) {
        const unit = $('#xpcalc-unit')?.value || 'hour';
        if ($('#xpcalc-rate')) $('#xpcalc-rate').value = fmtRateInputShort(preferredRate, unit);
      }
    }

    if (forceOverwrite || !xpCalcState.userEditedEvent) {
      if ($('#xpcalc-ev-pct')) $('#xpcalc-ev-pct').value = String(evInfo.active ? evInfo.pct : 0);
      if ($('#xpcalc-ev-hours')) $('#xpcalc-ev-hours').value = String(evInfo.active ? evInfo.remainingHours : 0);
      if ($('#xpcalc-rate-has-ev')) $('#xpcalc-rate-has-ev').checked = !!evInfo.active;
    }

    updateXpCalcRateModeButtons();
    updateXpCalc();
  }

  function updateXpCalcRateModeButtons() {
    document.querySelectorAll('#xpcalc-rate-mode-btns .calc-lv-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.rateMode === xpCalcState.rateMode);
    });
  }

  function updateXpCalcSimButtons() {
    const activeVal = xpCalcState.simEventPct === null ? 'current' : String(xpCalcState.simEventPct);
    document.querySelectorAll('#xpcalc-sim-chips .calc-lv-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.simEv === activeVal);
    });
  }

  function updateXpCalc() {
    const host = $('#xpcalc-result');
    if (!host) return;

    const snap = getXpCalcSourceSnapshot(xpCalcState.sourceKey);
    const evLive = getActiveServerEventForXpCalc(snap.isPokemon);
    const banner = $('#xpcalc-event-banner');
    if (banner) {
      if (evLive.active) {
        const remTxt = evLive.remMs > 0 ? ` · resta <b>${fmtDuracao(evLive.remMs)}</b>` : '';
        banner.className = 'xpcalc-ev-banner live';
        banner.innerHTML = `
          <span>🔥 <b>Evento ao vivo: +${evLive.pct}% XP</b>${remTxt}</span>
          <button type="button" class="sm ghost" id="btn-xpcalc-apply-ev">Aplicar</button>
        `;
        const btnApp = $('#btn-xpcalc-apply-ev');
        if (btnApp) {
          btnApp.onclick = () => {
            xpCalcState.userEditedEvent = false;
            xpCalcState.simEventPct = null;
            updateXpCalcSimButtons();
            syncXpCalcFromLive(true);
          };
        }
      } else {
        banner.className = 'xpcalc-ev-banner muted';
        banner.innerHTML = '<span>⚪ Sem evento XP ativo no servidor — use sua taxa atual ou simule +50%/+100%/+250% abaixo.</span>';
      }
    }

    const curLv = Math.max(1, Math.floor(Number($('#xpcalc-cur-lv')?.value) || 1));
    const tgtLv = Math.max(1, Math.floor(Number($('#xpcalc-tgt-lv')?.value) || curLv));
    const unit = $('#xpcalc-unit')?.value || 'hour';
    const rateRaw = $('#xpcalc-rate')?.value || '';
    const xpRatePerHour = ev.parseTaxaXp(rateRaw, unit);
    const eventBonusPct = Math.max(0, Number($('#xpcalc-ev-pct')?.value) || 0);
    const eventRemainingHours = Math.max(0, Number($('#xpcalc-ev-hours')?.value) || 0);
    const rateIncludesEvent = !!$('#xpcalc-rate-has-ev')?.checked;
    const currentXp = (!xpCalcState.userEditedLevel && xpCalcState.liveExactXp && xpCalcState.liveExactXp >= ev.xpTotalParaNivel(curLv) && xpCalcState.liveExactXp < ev.xpTotalParaNivel(curLv + 1))
      ? xpCalcState.liveExactXp
      : null;

    const calc = ev.calcularTempoParaNivelXp({
      currentLevel: curLv,
      currentXp,
      targetLevel: tgtLv,
      xpRatePerHour,
      eventBonusPct,
      rateIncludesEvent,
      eventRemainingHours,
      simEventBonusPct: xpCalcState.simEventPct,
      nowMs: Date.now(),
    });

    if (calc.alreadyReached) {
      host.innerHTML = `
        <div class="xpcalc-hero">
          <div class="xpcalc-hero-time" style="color:#6ee7b7;">🎉 Alcançado!</div>
          <div class="calc-hero-sub">Você já está no Nv <b>${fmtNum(calc.currentLevel)}</b> (alvo: Nv ${fmtNum(calc.targetLevel)}). Escolha um nível maior acima.</div>
        </div>
      `;
      return;
    }

    if (!(calc.effectiveXpPerHour > 0)) {
      host.innerHTML = `
        <div class="verdict-box">
          <div><b>XP faltante (Nv ${fmtNum(calc.currentLevel)} → ${fmtNum(calc.targetLevel)}):</b> ${fmtCompact(calc.xpMissing)} XP (${fmtNum(calc.levelsMissing)} níveis)</div>
          <div class="muted" style="margin-top:4px;">Digite o XP que você está ganhando agora (ex: <code>1.2B</code> / hora ou <code>20M</code> / min) ou clique em <b>📡 Usar ao vivo</b> após 15s de farm.</div>
        </div>
      `;
      return;
    }

    const evBadge = calc.effectiveEventPct > 0
      ? `<span class="badge on">+${calc.effectiveEventPct}% XP (${calc.effectiveMult.toFixed(2).replace(/\.?0+$/, '')}×)</span>`
      : '<span class="badge">Sem evento (1×)</span>';
    const simBadge = xpCalcState.simEventPct !== null
      ? '<span class="badge zmove">Simulado</span>'
      : '';
    const arrivalStr = fmtArrivalDate(calc.constantEtaAt);

    let splitHtml = '';
    if (calc.eventSplit) {
      const sp = calc.eventSplit;
      if (sp.reachesDuringEvent) {
        splitHtml = `
          <div class="xpcalc-split-box reached">
            <div>✅ <b>Bate o Nv ${fmtNum(calc.targetLevel)} DURANTE o evento (+${sp.eventPct}%)!</b></div>
            <div>Em <b>${fmtHoursLong(sp.eventRemainingHours)}</b> restantes de evento você ganharia <b>${fmtCompact(sp.xpDuringEvent)} XP</b> (chegaria até o <b>Nv ${fmtNum(sp.levelAtEventEnd)}</b> · ${sp.pctAtEventEnd}%).</div>
            <div>Economia vs sem evento: <b>${fmtHoursLong(sp.hoursSavedVsNoEvent)}</b> mais rápido!</div>
          </div>
        `;
      } else {
        splitHtml = `
          <div class="xpcalc-split-box">
            <div>⏳ <b>Cenário realista (com fim do evento em ${fmtHoursLong(sp.eventRemainingHours)}):</b></div>
            <div>• Até o evento de +${sp.eventPct}% acabar: ganha <b>${fmtCompact(sp.xpDuringEvent)} XP</b> → chega no <b>Nv ${fmtNum(sp.levelAtEventEnd)}</b> (${sp.pctAtEventEnd}%, +${fmtNum(sp.levelsGainedInEvent)} nv).</div>
            <div>• Depois volta ao ritmo base (0% = <b>${fmtCompact(calc.baseXpPerHour)}/h</b>) por mais <b>${fmtHoursLong(sp.hoursAfterEvent)}</b>.</div>
            <div style="margin-top:3px; color:#fff;">🏁 <b>Total Realista: ${fmtHoursLong(sp.realisticHours)}</b> (${escHtml(fmtArrivalDate(sp.realisticEtaAt))}) · economiza <b>${fmtHoursLong(sp.hoursSavedVsNoEvent)}</b>!</div>
          </div>
        `;
      }
    }

    const middleTile = calc.eventSplit
      ? `<div class="stat-mini"><b style="color:#fde68a;">${fmtHoursLong(calc.eventSplit.realisticHours)}</b><span>Realista c/ fim evento</span></div>`
      : `<div class="stat-mini"><b>${fmtHoursLong(calc.nextLevelHours)}</b><span>Próx. nível (Nv ${fmtNum(calc.currentLevel + 1)})</span></div>`;

    const milestonesHtml = calc.milestones.length ? `
      <div class="calc-section-title">
        <span>Marcos de Nível (clique p/ definir alvo)</span>
        <span>${calc.eventSplit ? 'Constante · Realista' : 'Ritmo Atual'}</span>
      </div>
      <table class="cmp-table">
        <thead>
          <tr>
            <th>Nível</th>
            <th style="text-align:right;">XP Faltante</th>
            <th style="text-align:right;">Ritmo Atual</th>
            ${calc.eventSplit ? '<th style="text-align:right;">Realista</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${calc.milestones.map((m) => `
            <tr class="xpcalc-ms-row${m.isTarget ? ' target' : ''}" data-xp-ms="${m.level}">
              <td>Nv ${fmtNum(m.level)}${m.outlandTier ? ` <span class="badge outland">T${m.outlandTier}</span>` : ''}</td>
              <td class="num">${fmtCompact(m.xpMissing)}</td>
              <td class="num">${fmtHoursLong(m.constantHours)}</td>
              ${calc.eventSplit ? `<td class="num" style="color:#fde68a;">${fmtHoursLong(m.realisticHours)}</td>` : ''}
            </tr>
          `).join('')}
        </tbody>
      </table>
    ` : '';

    host.innerHTML = `
      <div class="xpcalc-hero">
        <div class="row between" style="margin-bottom:4px; gap:4px;">
          <span class="row" style="gap:4px;"><b>Nv ${fmtNum(calc.currentLevel)} → Nv ${fmtNum(calc.targetLevel)}</b> ${evBadge} ${simBadge}</span>
          <span class="muted">+${fmtNum(calc.levelsMissing)} nv</span>
        </div>
        <div class="row between" style="align-items:baseline; gap:6px;">
          <div class="xpcalc-hero-time">${fmtHoursLong(calc.constantHours)}</div>
          <span class="muted">${escHtml(arrivalStr)}</span>
        </div>
        <div class="calc-hero-sub">
          <span>Taxa: <b>${fmtCompact(calc.effectiveXpPerHour)} XP/h</b></span>
          <span>Falta: <b>${fmtCompact(calc.xpMissing)} XP</b></span>
          ${calc.levelsPerHour ? `<span>Média: <b>${calc.levelsPerHour} nv/h</b></span>` : ''}
        </div>
      </div>

      <div class="stat-box">
        <div class="stat-mini"><b style="color:#6ee7b7;">${fmtHoursLong(calc.constantHours)}</b><span>No ritmo +${calc.effectiveEventPct}%</span></div>
        ${middleTile}
        <div class="stat-mini"><b>${fmtHoursLong(calc.noEventHours)}</b><span>Sem evento (${fmtCompact(calc.baseXpPerHour)}/h)</span></div>
      </div>

      ${splitHtml}
      ${milestonesHtml}
    `;

    host.querySelectorAll('.xpcalc-ms-row[data-xp-ms]').forEach((tr) => {
      tr.onclick = () => {
        const lv = Number(tr.dataset.xpMs);
        if (lv > 0 && $('#xpcalc-tgt-lv')) {
          $('#xpcalc-tgt-lv').value = String(lv);
          updateXpCalc();
        }
      };
    });
  }

  function openXpCalcForActiveAccount(targetLevelOverride = null) {
    xpCalcState.sourceKey = `acc:${activeAccountId}`;
    xpCalcState.userEditedRate = false;
    xpCalcState.userEditedLevel = false;
    xpCalcState.userEditedEvent = false;
    xpCalcState.simEventPct = null;
    updateXpCalcSimButtons();
    switchTab('calc');
    setCalcSubTab('xp');
    if ($('#xpcalc-source')) $('#xpcalc-source').value = xpCalcState.sourceKey;
    syncXpCalcFromLive(true);
    if (targetLevelOverride && Number(targetLevelOverride) > 0 && $('#xpcalc-tgt-lv')) {
      $('#xpcalc-tgt-lv').value = String(Math.floor(Number(targetLevelOverride)));
      updateXpCalc();
    }
  }

  // ── PvP & Decaimento ──────────────────────────────────────────────────────
  function updateDecayBanner() {
    const stC1 = getAccState('c1');
    const pvpLive = stC1.pvpLive;
    const liveEl = $('#pvp-live-box');
    if (pvpLive.tierId || pvpLive.posicao != null) {
      liveEl.innerHTML = `Tier: <b>${escHtml(pvpLive.tierId || '--')}</b> · Pontos: <b>${fmtNum(pvpLive.pontos)}</b> · Posição: <b>#${fmtNum(pvpLive.posicao ?? pvpLive.posicaoFinal ?? 0)}</b>`;
    }

    if (pvpLive.decaiEm && Number.isFinite(Number(pvpLive.decaiEm))) {
      const restMs = Number(pvpLive.decaiEm) - Date.now();
      if (restMs > 0) {
        const horas = restMs / 3600000;
        const msg = `Decaimento automático do servidor em <b>${fmtDuracao(restMs)}</b>.`;
        $('#pvp-decay-info').innerHTML = horas < 2
          ? `<span style="color:#ffa94d">⚠️ ${msg} Jogue 1 Ranqueado para segurar os pontos!</span>`
          : msg;
        $('#hl-pvp-decay').textContent = `Decaimento PvP: ${fmtDuracao(restMs)} restantes`;
        if (horas < 2 && stC1.decayNotifiedFor !== pvpLive.decaiEm) {
          stC1.decayNotifiedFor = pvpLive.decaiEm;
          hub.notifyDeal({ title: '⏳ PvP perto do decaimento!', body: `Faltam ${fmtDuracao(restMs)} para cair seus pontos.`, accountId: 'c1' });
        }
      } else {
        $('#pvp-decay-info').innerHTML = '<b style="color:#ff5c6c">Decaimento ativo! Jogue 1 partida Ranqueada.</b>';
        $('#hl-pvp-decay').textContent = 'Decaimento PvP: ATIVO (jogue 1 partida!)';
      }
      return;
    }

    if (!config.lastPvpPlayedAt) {
      $('#pvp-decay-info').textContent = 'Sem registro ainda — abra o PvP no jogo ou marque manualmente.';
      return;
    }
    const diffH = (Date.now() - config.lastPvpPlayedAt) / 3600000;
    const restH = Math.max(0, 24 - diffH);
    $('#pvp-decay-info').innerHTML = restH > 0
      ? `Última partida marcada há <b>${diffH.toFixed(1)}h</b>. Faltam <b>${restH.toFixed(1)}h</b> para completar 24h.`
      : `<b style="color:#ff5c6c">Atenção: já passaram ${diffH.toFixed(1)}h! Jogue 1 partida para evitar decaimento.</b>`;
    $('#hl-pvp-decay').textContent = restH > 0
      ? `Decaimento PvP (manual): faltam ${restH.toFixed(1)}h`
      : 'Decaimento PvP (manual): prazo de 24h vencido!';
  }

  // ── Tracker PvP Oficial ───────────────────────────────────────────────────
  function renderTracker(d) {
    const box = $('#tracker-box');
    if (!d || !d.jogador) {
      box.innerHTML = '<div class="muted">Sem dados no Tracker para este nick.</div>';
      return;
    }
    const j = d.jogador;
    const r = d.rank || {};
    const tot = d.totais || {};
    const wrPct = ((Number(r.winrate) || 0) * 100).toFixed(1);
    const seq = Number(r.sequencia || 0);
    const seqTxt = seq > 0 ? `+${seq}V` : seq < 0 ? `${seq}D` : '0';

    const pkRows = (d.pokemons || []).slice(0, 6).map((pk) => {
      const wr = ((pk.winrate || 0) * 100).toFixed(1);
      const fatia = ((pk.fatiaDano || 0) * 100).toFixed(0);
      const sob = ((pk.sobrevivencia || 0) * 100).toFixed(0);
      const sobCls = Number(sob) < 15 ? 'neg' : Number(sob) >= 40 ? 'pos' : '';
      return `<tr>
        <td><b>${escHtml(pk.nome)}</b></td>
        <td class="num">${wr}%</td>
        <td class="num">${fatia}%</td>
        <td class="num">${Number(pk.abatesPorEntrada || 0).toFixed(2)}</td>
        <td class="num"><span class="${sobCls}">${sob}%</span></td>
      </tr>`;
    }).join('');

    const countersHtml = (d.counters || []).slice(0, 4).map((c) =>
      `<span class="pill-mini" style="border-color:#9e3545">${escHtml(c.nome)}: <b class="neg">${((c.winrate || 0) * 100).toFixed(0)}%</b> (${c.partidas})</span>`
    ).join(' ');

    const vitimasHtml = (d.vitimas || []).slice(0, 4).map((v) =>
      `<span class="pill-mini" style="border-color:#26734a">${escHtml(v.nome)}: <b class="pos">${((v.winrate || 0) * 100).toFixed(0)}%</b> (${v.partidas})</span>`
    ).join(' ');

    const partidasHtml = (d.partidas || []).slice(0, 6).map((p) => {
      const cls = p.venci ? 'win' : 'loss';
      const deltaStr = `${p.delta > 0 ? '+' : ''}${p.delta ?? 0}`;
      const zeroDmg = (p.eu?.pks || []).filter((k) => Number(k.dano) === 0).map((k) => k.nome);
      const zeroWarn = zeroDmg.length ? ` · <span class="neg">0 dano: ${escHtml(zeroDmg.join(', '))}</span>` : '';
      const meuMvp = p.eu?.maior ? `${escHtml(p.eu.maior.pokemon)} (${fmtCompact(p.eu.maior.valor)})` : '--';
      const rivalMvp = p.ele?.maior ? `${escHtml(p.ele.maior.pokemon)} (${fmtCompact(p.ele.maior.valor)})` : '--';
      return `<div class="match-row ${cls}">
        <div class="row between">
          <span><b>${p.venci ? '✅ V' : '❌ D'} (${deltaStr})</b> vs ${escHtml(p.oponente?.nick || '?')} (${fmtNum(p.oponente?.pontos)})</span>
          <span class="muted">${Math.round((p.duracaoMs || 0) / 1000)}s</span>
        </div>
        <div class="muted">MVP: ${meuMvp} · Rival: ${rivalMvp}${zeroWarn}</div>
      </div>`;
    }).join('');

    box.innerHTML = `
      <div class="row between">
        <span><b>${escHtml(j.nick)}</b> Nv ${fmtNum(j.nivel)} · ${escHtml(r.rotulo || '--')}</span>
        <span class="badge">${r.posicao ? '#' + fmtNum(r.posicao) : 'Sem pos.'}</span>
      </div>
      <div class="tracker-grid">
        <div class="stat-mini"><b>${fmtNum(r.pontos)}</b><span>PR (Pico ${fmtNum(r.pico)})</span></div>
        <div class="stat-mini"><b>${wrPct}%</b><span>${fmtNum(r.vitorias)}V / ${fmtNum(r.derrotas)}D</span></div>
        <div class="stat-mini"><b>${seqTxt}</b><span>Dano méd ${fmtCompact(tot.danoMedio)}</span></div>
      </div>
      ${pkRows ? `<table class="cmp-table" style="margin-top:8px">
        <thead><tr><th>Time Tracker</th><th style="text-align:right">WR</th><th style="text-align:right">Dano</th><th style="text-align:right">K/Ent</th><th style="text-align:right">Vivo</th></tr></thead>
        <tbody>${pkRows}</tbody>
      </table>` : ''}
      ${countersHtml ? `<div style="margin-top:8px"><div class="muted" style="margin-bottom:3px"><b>Mais te counteram:</b></div><div class="row">${countersHtml}</div></div>` : ''}
      ${vitimasHtml ? `<div style="margin-top:6px"><div class="muted" style="margin-bottom:3px"><b>Melhores alvos:</b></div><div class="row">${vitimasHtml}</div></div>` : ''}
      ${partidasHtml ? `<div style="margin-top:8px"><div class="muted" style="margin-bottom:4px"><b>Últimas partidas:</b></div><div class="feed-list">${partidasHtml}</div></div>` : ''}
    `;

    const pvpC1 = getAccState('c1').pvpLive;
    if (r.posicao != null && !pvpC1.posicao) {
      pvpC1.posicao = r.posicao;
      pvpC1.pontos = pvpC1.pontos ?? r.pontos;
      pvpC1.tierId = pvpC1.tierId ?? r.tierId;
      updateDecayBanner();
    }

    // Sincroniza perfil do time PvP real do Tracker p/ analisador local e prompt enxuto
    const ultPks = d.partidas?.[0]?.eu?.pks;
    if (Array.isArray(ultPks) && ultPks.length) {
      let meleeCount = 0;
      const slotsTxt = ultPks.map((p) => {
        const esp = pokedex?.[p.id];
        const alc = esp?.alc ?? 1;
        if (alc < 2) meleeCount++;
        const alcStr = alc < 2 ? '1🗡️' : `${alc}🏹`;
        return `${p.shiny ? 'Shiny ' : ''}${p.nome} ${alcStr}`;
      }).join(' | ');
      teamProfile = {
        ...teamProfile,
        nick: j.nick || teamProfile.nick,
        posicao: r.posicao ?? teamProfile.posicao,
        winratePct: Number(((Number(r.winrate) || 0) * 100).toFixed(1)),
        meleeCount,
        timeResumo: slotsTxt,
        counters: (d.counters || []).slice(0, 2).map((c) => `${c.nome} (${((c.winrate || 0) * 100).toFixed(0)}% WR)`),
      };
      updateCalc();
      renderFeed();
    }
  }

  async function loadTracker(nickArg) {
    const nick = String(nickArg || $('#inp-tracker-nick').value || 'sucodesaco').trim();
    if (!nick) return;
    config.trackerNick = nick;
    saveConfig();
    $('#tracker-box').innerHTML = `<div class="muted">Consultando Tracker de ${escHtml(nick)}...</div>`;
    const res = await hub.fetchTracker(nick);
    if (!res?.ok) {
      $('#tracker-box').innerHTML = `<div class="neg">Tracker erro: ${escHtml(res?.error || 'indisponível')}</div>`;
      return;
    }
    renderTracker(res.data);
  }

  // ── Auto-Venda Outland (Gold com queda diária · Engine no Main + Mini-PC) ──
  const asMod = window.PokeIdleAutoSell;
  let autoSellViewAccId = 'c2';
  let autoSellFormAccountId = null;
  let localAutoSellState = { updatedAt: 0, accounts: {} };
  let miniAutoSellState = null;
  let miniAutoSellSyncedOnConnect = false;

  const EXCLUDED_LABELS = {
    below_market_min: 'nota < 3,5 / Nv < 50',
    above_max_level: 'acima Nv máx.',
    p5_protected: 'P5',
    legendary_protected: 'Lendário/Mítico',
    shiny_blocked: 'Shiny protegido',
    equipped: 'equipado',
    active: 'ativo',
    team_slot: 'na equipe',
    pvp: 'time PvP',
    house: 'em Casa',
    starter: 'inicial',
    skin: 'com Skin',
    not_outland: 'não-Outland',
    manual_skip: 'pulados',
  };

  function getRemoteMiniAcc(accId) {
    return (miniRemoteState?.ok && Array.isArray(miniRemoteState.accounts))
      ? (miniRemoteState.accounts.find((a) => a.id === accId) || null)
      : null;
  }

  function isUsingMiniAutoSell(accId) {
    const locAcc = getAccMeta(accId);
    const remAcc = getRemoteMiniAcc(accId);
    return !locAcc?.connected && !!remAcc?.connected && !!miniAutoSellState?.accounts?.[accId];
  }

  function getAutoSellViewSnap(accId = autoSellViewAccId) {
    if (isUsingMiniAutoSell(accId)) {
      return { source: 'mini', snap: miniAutoSellState.accounts[accId] };
    }
    const localSnap = localAutoSellState?.accounts?.[accId] || null;
    const locAcc = getAccMeta(accId);
    const remAcc = getRemoteMiniAcc(accId);
    const source = locAcc?.connected ? 'local' : (remAcc?.connected ? 'mini' : 'offline');
    return { source, snap: localSnap };
  }

  function formatDurationShort(ms) {
    if (ms == null) return '—';
    if (ms <= 0) return 'Pronto!';
    const totalMin = Math.ceil(ms / 60000);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }

  function syncAutoSellFormFromSnap(accId, snap, force = false) {
    const r = asMod.normalizarRegra(snap?.rule || asMod.DEFAULT_AUTOSELL_RULE);
    const setVal = (sel, val, isChk = false) => {
      const node = $(sel);
      if (!node) return;
      if (!force && document.activeElement === node) return;
      if (isChk) node.checked = !!val;
      else node.value = val;
    };
    setVal('#as-start-price', asMod.formatarGoldCurto(r.startPrice));
    setVal('#as-drop-step', asMod.formatarGoldCurto(r.dropStep));
    setVal('#as-floor-price', asMod.formatarGoldCurto(r.floorPrice));
    setVal('#as-drop-hours', r.dropIntervalHours);
    setVal('#as-listing-days', r.listingDays);
    setVal('#as-max-slots', r.maxSlots);
    setVal('#as-max-level', r.maxLevel);
    setVal('#as-exclude-p5', r.excludeP5, true);
    setVal('#as-exclude-equipped', r.excludeEquipped, true);
    autoSellFormAccountId = accId;
  }

  async function dispatchAutoSellCommand(payload) {
    const accId = payload?.accountId || autoSellViewAccId;
    if (!asMod.ehContaPermitidaAutoVenda(accId)) return;
    const useMini = isUsingMiniAutoSell(accId);
    if (useMini) {
      const { endpoint, token } = getMiniCreds();
      const remRes = await hub.lanCall({
        endpoint,
        token,
        route: '/api/autosell',
        method: 'POST',
        body: payload,
      });
      if (remRes?.ok && remRes.accounts) {
        miniAutoSellState = { ...(miniAutoSellState || {}), accounts: { ...(miniAutoSellState?.accounts || {}), ...remRes.accounts } };
        await hub.autoSellAction({ action: 'merge-state', accounts: remRes.accounts });
      }
      renderAutoSellPanel();
      return;
    }

    const res = await hub.autoSellAction(payload);
    if (res?.accounts) {
      localAutoSellState = { updatedAt: res.updatedAt || Date.now(), accounts: { ...(localAutoSellState?.accounts || {}), ...res.accounts } };
      if (miniRemoteState?.ok && (payload.action === 'set-rule' || payload.action === 'toggle-enabled' || payload.action === 'toggle-skip')) {
        const { endpoint, token } = getMiniCreds();
        const mergeAcc = localAutoSellState.accounts[accId];
        if (mergeAcc) {
          hub.lanCall({
            endpoint,
            token,
            route: '/api/autosell',
            method: 'POST',
            body: { action: 'merge-state', accounts: { [accId]: { rule: mergeAcc.rule, tracker: mergeAcc.tracker, log: mergeAcc.log } } },
          }).catch(() => {});
        }
      }
    }
    renderAutoSellPanel();
  }

  async function readAutoSellFormIntoRule(accId = autoSellViewAccId) {
    if (!asMod.ehContaPermitidaAutoVenda(accId)) return;
    const { snap } = getAutoSellViewSnap(accId);
    const curRule = asMod.normalizarRegra(snap?.rule || asMod.DEFAULT_AUTOSELL_RULE);
    const sp = asMod.parsearValorGold($('#as-start-price')?.value);
    const ds = asMod.parsearValorGold($('#as-drop-step')?.value);
    const fp = asMod.parsearValorGold($('#as-floor-price')?.value);
    const rawMaxSlots = $('#as-max-slots')?.value;
    const parsedMaxSlots = rawMaxSlots !== '' && rawMaxSlots != null ? Math.max(0, Math.floor(Number(rawMaxSlots))) : curRule.maxSlots;

    const nextRule = asMod.normalizarRegra({
      ...curRule,
      ruleVersion: asMod.CURRENT_RULE_VERSION,
      ruleUpdatedAt: Date.now(),
      startPrice: Number.isFinite(sp) ? sp : curRule.startPrice,
      dropStep: Number.isFinite(ds) ? ds : curRule.dropStep,
      floorPrice: Number.isFinite(fp) ? fp : curRule.floorPrice,
      dropIntervalHours: Number($('#as-drop-hours')?.value) || curRule.dropIntervalHours,
      listingDays: Number($('#as-listing-days')?.value) || curRule.listingDays,
      maxSlots: Number.isFinite(parsedMaxSlots) ? parsedMaxSlots : curRule.maxSlots,
      maxLevel: Math.max(0, Math.floor(Number($('#as-max-level')?.value) || 0)),
      onlyOutland: true,
      excludeP5: !!$('#as-exclude-p5')?.checked,
      excludeEquipped: !!$('#as-exclude-equipped')?.checked,
    });
    await dispatchAutoSellCommand({ action: 'set-rule', accountId: accId, rule: nextRule, ruleUpdatedAt: nextRule.ruleUpdatedAt });
  }

  function renderAutoSellLogList(logList) {
    const host = $('#autosell-log-list');
    if (!host) return;
    const items = Array.isArray(logList) ? logList : [];
    if (!items.length) {
      host.innerHTML = '<div class="muted">Sem ações registradas ainda.</div>';
      return;
    }
    host.innerHTML = items
      .map((l) => `<div class="event-row"><span>${escHtml(l.text)}</span><span class="muted">${escHtml(l.hora)}</span></div>`)
      .join('');
  }

  async function syncAutoSellWithMiniLan(pushLocalFirst = false) {
    if (!miniRemoteState?.ok) return;
    const { endpoint, token } = getMiniCreds();
    if (pushLocalFirst && localAutoSellState?.accounts) {
      const toSend = {};
      for (const id of ['c2', 'c3']) {
        const s = localAutoSellState.accounts[id];
        if (s) toSend[id] = { rule: s.rule, tracker: s.tracker, log: s.log };
      }
      if (Object.keys(toSend).length) {
        await hub.lanCall({
          endpoint,
          token,
          route: '/api/autosell',
          method: 'POST',
          body: { action: 'merge-state', accounts: toSend },
        }).catch(() => {});
      }
    }
    const rem = await hub.lanCall({ endpoint, token, route: '/api/autosell', method: 'GET' }).catch(() => null);
    if (rem?.ok && rem.accounts) {
      miniAutoSellState = rem;
      await hub.autoSellAction({ action: 'merge-state', accounts: rem.accounts });
      if ($('#tab-autosell')?.classList.contains('active')) renderAutoSellPanel();
    }
  }

  function renderAutoSellPanel() {
    if (!$('#tab-autosell')) return;
    const accId = asMod.ehContaPermitidaAutoVenda(autoSellViewAccId) ? autoSellViewAccId : 'c2';
    const topProtected = !asMod.ehContaPermitidaAutoVenda(activeAccountId);
    const { source, snap } = getAutoSellViewSnap(accId);
    const rule = asMod.normalizarRegra(snap?.rule || asMod.DEFAULT_AUTOSELL_RULE);
    const summary = snap?.summary || {};
    const myListings = snap?.myListings || [];
    const trackedViews = snap?.trackedViews || [];
    const eligible = snap?.eligible || [];
    const skipped = snap?.skipped || [];
    const logList = snap?.log || [];

    if (autoSellFormAccountId !== accId) {
      syncAutoSellFormFromSnap(accId, snap, true);
    }

    const selC2 = $('#btn-autosell-sel-c2');
    const selC3 = $('#btn-autosell-sel-c3');
    if (selC2) selC2.classList.toggle('primary', accId === 'c2');
    if (selC3) selC3.classList.toggle('primary', accId === 'c3');

    const hostBadge = $('#autosell-host-badge');
    if (hostBadge) {
      hostBadge.textContent = source === 'mini'
        ? '🐧 Rodando 24h no Mini-PC'
        : (source === 'local' ? '🖥️ Rodando neste PC' : '💾 Offline (conectar Local ou Mini-PC)');
    }

    const guardEl = $('#autosell-account-guard');
    const guardAccEl = $('#autosell-guard-acc');
    if (guardEl) guardEl.style.display = topProtected ? 'block' : 'none';
    if (guardAccEl) guardAccEl.textContent = activeAccountId.toUpperCase();

    const badgeEl = $('#autosell-acc-badge');
    if (badgeEl) {
      const nick = snap?.nick ? ` · ${snap.nick}` : '';
      badgeEl.textContent = `${accId.toUpperCase()}${nick}`;
    }

    const toggleBtn = $('#btn-autosell-toggle');
    const syncBtn = $('#btn-autosell-sync');
    const stepBtn = $('#btn-autosell-step');
    if (toggleBtn) {
      toggleBtn.textContent = rule.enabled ? '⏸ Pausar Auto-Venda' : '▶ Ativar Auto-Venda';
      toggleBtn.className = rule.enabled ? 'danger sm' : 'primary sm';
      toggleBtn.disabled = false;
    }
    if (syncBtn) syncBtn.disabled = source === 'offline';
    if (stepBtn) stepBtn.disabled = source === 'offline';

    const taxaDiaria = Number(summary.taxaDiaria ?? asMod.TAXA_DIARIA_PADRAO);
    const feeEl = $('#as-fee-preview');
    if (feeEl) {
      feeEl.textContent = `Taxa/anúncio: ${asMod.formatarGoldCurto(taxaDiaria * rule.listingDays)} (${rule.listingDays}d × ${asMod.formatarGoldCurto(taxaDiaria)})`;
    }

    const sumEl = $('#autosell-summary');
    const exclEl = $('#autosell-excluded-info');
    const adsHost = $('#autosell-listings-list');
    const candHost = $('#autosell-candidates-list');

    if (!snap || source === 'offline' || !snap.hasInventory) {
      if (sumEl) {
        sumEl.textContent = source === 'offline'
          ? `Status: ${rule.enabled ? '🟢 Ativa (regras salvas)' : '⏸ Pausada'} · Conecte ${accId.toUpperCase()} aqui ou no Mini-PC LAN para gerenciar o depósito.`
          : (snap?.wsReady
            ? 'Conectado — sincronizando depósito e "Meus Anúncios"...'
            : `Aguardando WebSocket de ${accId.toUpperCase()}...`);
      }
      if (exclEl) exclEl.textContent = '';
      if (adsHost) adsHost.innerHTML = '<div class="muted">Sem dados de anúncios carregados ainda.</div>';
      if (candHost) candHost.innerHTML = '<div class="muted">Sem dados do depósito carregados ainda.</div>';
      renderAutoSellLogList(logList);
      return;
    }

    if (sumEl) {
      const errTxt = snap.error ? ` · ⚠️ ${snap.error}` : '';
      const goldBlock = summary.blockedReason === 'insufficient_gold' ? ' · ⚠️ Gold insuficiente p/ taxa' : '';
      const waitListings = !snap.myListingsSynced ? ' · ⏳ Lendo anúncios...' : '';
      const capLabel = summary.maxServerSlots ? `${summary.effectiveCap} (srv máx: ${summary.maxServerSlots})` : `${summary.effectiveCap}`;
      sumEl.textContent =
        `Status: ${rule.enabled ? '🟢 Ativa' : '⏸ Pausada'} · ` +
        `Slots: ${summary.usedSlots ?? 0}/${capLabel} · ` +
        `Elegíveis: ${summary.eligibleCount ?? 0} · ` +
        `Gold: ${asMod.formatarGoldCurto(snap.gold || 0)}${goldBlock}${waitListings}${errTxt}`;
    }

    if (exclEl) {
      const counts = summary.excludedCounts || {};
      const parts = Object.entries(counts)
        .filter(([, n]) => n > 0)
        .map(([k, n]) => `${n} ${EXCLUDED_LABELS[k] || k}`);
      exclEl.textContent = parts.length ? `Fora da fila automática: ${parts.join(' · ')}` : '';
    }

    const goldCount = myListings.filter((a) => a.moeda === 'gold').length;
    if ($('#autosell-ads-count')) $('#autosell-ads-count').textContent = String(myListings.length);

    if (adsHost) {
      if (!myListings.length) {
        adsHost.innerHTML = '<div class="muted">Nenhum anúncio Pokémon ativo em "Meus Anúncios".</div>';
      } else {
        const trackedById = new Map(trackedViews.map((v) => [String(v.adId), v]));
        adsHost.innerHTML = myListings
          .map((ad) => {
            const adId = String(ad.id);
            const tracked = trackedById.get(adId);
            const ficha = ad.ficha || {};
            const nome = asMod.resolverNomePokemon(ficha, pokedex);
            const pot = asMod.resolverPotenciaNum(ficha.potencia ?? ficha.pot);
            const podeMexerAd = !ficha.shiny && asMod.ehOutlandPokemon(ficha, pokedex);
            const priceTxt = ad.moeda === 'gold'
              ? `<span class="price-gold">${asMod.formatarGoldCurto(ad.preco)} Gold</span>`
              : `<span class="price-orb">${fmtNum(ad.preco)} Gemas</span>`;
            const statusLine = !podeMexerAd
              ? `<span class="badge">${ficha.shiny ? '🚫 Shiny protegido' : '🔒 Não-Outland'}</span>`
              : tracked
                ? (tracked.atFloor
                  ? `<span class="badge pas">🤖 No piso</span>`
                  : `<span class="badge rng">🤖 ${asMod.formatarGoldCurto(tracked.nextPrice)} em ${formatDurationShort(tracked.nextDropInMs)}</span>`)
                : (ad.moeda === 'gold'
                  ? `<button class="sm" data-adopt-ad="${escHtml(adId)}" title="Passar a reduzir o preço deste anúncio automaticamente">🤖 Rastrear</button>`
                  : `<span class="badge">Gemas</span>`);
            return `
              <div class="autosell-row">
                <div>
                  <div><b>${escHtml(nome)}</b> ${ficha.shiny ? '<span class="badge shiny">Shiny</span>' : ''} <span class="badge">P${pot}</span> · ${priceTxt}</div>
                  <div class="autosell-meta">Nv ${fmtNum(ficha.level || 1)} · ${goldCount} em Gold</div>
                </div>
                <div class="row">
                  ${statusLine}
                  ${podeMexerAd ? `<button class="sm danger" data-cancel-ad="${escHtml(adId)}" title="Cancelar anúncio">✖</button>` : ''}
                </div>
              </div>
            `;
          })
          .join('');

        adsHost.querySelectorAll('[data-adopt-ad]').forEach((btn) => {
          btn.onclick = () => dispatchAutoSellCommand({ action: 'adopt-ad', accountId: accId, adId: btn.dataset.adoptAd });
        });

        adsHost.querySelectorAll('[data-cancel-ad]').forEach((btn) => {
          btn.onclick = () => dispatchAutoSellCommand({ action: 'cancel-ad', accountId: accId, adId: btn.dataset.cancelAd });
        });
      }
    }

    const allCand = [...eligible, ...skipped];
    if ($('#autosell-eligible-count')) $('#autosell-eligible-count').textContent = String(summary.eligibleCount ?? eligible.length);

    if (candHost) {
      if (!allCand.length) {
        candHost.innerHTML = '<div class="muted">Nenhum Pokémon no depósito atende aos filtros atuais.</div>';
      } else {
        candHost.innerHTML = allCand
          .slice(0, 80)
          .map((item) => {
            const pk = item.pk;
            const pkId = String(pk.id);
            const isSkipped = item.reason === 'manual_skip';
            const prevPk = snap.tracker?.pks?.[pkId];
            const targetPrice = prevPk?.lastPrice
              ? Math.max(rule.floorPrice, prevPk.lastPrice)
              : rule.startPrice;
            const qStr = Number(pk.quality ?? pk.qualidade ?? 1).toFixed(3);
            const nStr = item.nota != null ? `N ${Number(item.nota).toFixed(3)}` : '';
            return `
              <div class="autosell-row ${isSkipped ? 'skipped' : ''}">
                <div>
                  <div>
                    ${item.isOutland ? '<span class="badge outland">Outland</span> ' : ''}
                    <b>${escHtml(item.nome)}</b>
                    <span class="badge">P${item.potencia}</span>
                  </div>
                  <div class="autosell-meta">Nv ${fmtNum(pk.level || 1)} · Q ${qStr} · IV ${item.ivSum} ${nStr ? `· ${nStr}` : ''} · Alvo: <span class="price-gold">${asMod.formatarGoldCurto(targetPrice)}</span></div>
                </div>
                <div class="row">
                  ${isSkipped ? '' : `<button class="sm primary" data-sell-one="${escHtml(pkId)}" title="Anunciar este agora">⚡</button>`}
                  <button class="sm" data-toggle-skip="${escHtml(pkId)}">${isSkipped ? 'Incluir' : 'Pular'}</button>
                </div>
              </div>
            `;
          })
          .join('');

        candHost.querySelectorAll('[data-toggle-skip]').forEach((btn) => {
          btn.onclick = () => dispatchAutoSellCommand({ action: 'toggle-skip', accountId: accId, pokemonId: btn.dataset.toggleSkip });
        });

        candHost.querySelectorAll('[data-sell-one]').forEach((btn) => {
          btn.onclick = () => dispatchAutoSellCommand({ action: 'step', accountId: accId, pokemonId: btn.dataset.sellOne });
        });
      }
    }

    renderAutoSellLogList(logList);
  }

  const TAB_META = {
    strategy: ['Metas & Estratégia', 'Z-Move, XP C1–C4, Outland (+20%) e Compras'],
    radar: ['Radar de Mercado', 'Vitrine ao vivo, alertas e filtros'],
    flip: ['Achadinhos & Flip Lv 1000', 'Descontos reais, lucro líquido e abertura direta'],
    farm: ['Farm & Drops Outland', 'Sessão, drops, Torre e Evento XP'],
    rotina: ['Rotinas & Monitor PvP', 'Passe diário, IdleHub, poções, VIP e ranking'],
    bonus: ['Bônus Twitch & Kick', 'Auto-resgate por conta sem duplicação'],
    pvp: ['Agente PvP Top 500', 'Otimização de casas 0–29 (time protegido)'],
    autosell: ['Auto-Venda Gold', 'Casa Lv 1000 e depósito Outland (C2/C3)'],
    minipc: ['Mini-PC & Painel Celular', 'Controle LAN, confirmação real e viagem'],
    calc: ['Calculadora & Comparador', 'Simulador PvP, Tempo p/ Nível (XP) e A × B'],
  };

  function switchTab(tabId) {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabId));
    document.querySelectorAll('.tab-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabId}`));
    const [secTitle, secSub] = TAB_META[tabId] || ['PokéDeck', ''];
    if ($('#sidebar-section-title')) $('#sidebar-section-title').textContent = secTitle;
    if ($('#sidebar-section-sub')) $('#sidebar-section-sub').textContent = secSub;
    if (tabId === 'strategy') {
      renderStrategyPanel();
    } else if (tabId === 'autosell') {
      if (asMod.ehContaPermitidaAutoVenda(activeAccountId)) {
        autoSellViewAccId = activeAccountId;
      }
      dispatchAutoSellCommand({ action: 'sync', accountId: autoSellViewAccId });
      if (miniRemoteState?.ok) syncAutoSellWithMiniLan(false);
      renderAutoSellPanel();
      renderHouseSellerPanel();
    } else if (tabId === 'flip') {
      renderFlipPanel();
    } else if (tabId === 'radar') {
      renderFeed();
    } else if (tabId === 'calc') {
      if (calcSubTab === 'xp') {
        populateXpCalcSources();
        syncXpCalcFromLive(false);
      } else {
        updateCalc();
      }
    } else if (tabId === 'rotina') {
      renderRoutinesPanel();
    } else if (tabId === 'bonus') {
      renderBonusPanel();
    } else if (tabId === 'farm') {
      renderFarmPanel();
      renderAoeGoalPanel();
      renderTowerPanel();
      renderEventXpPanel();
      renderOutlandDropsPanel();
    } else if (tabId === 'minipc') {
      renderMiniPcPanel();
      if (config.miniEndpoint && config.miniToken) refreshMiniState(false);
    } else if (tabId === 'pvp') {
      updateDecayBanner();
      renderPvpAgentPanel();
      hub.pvpAgentGetState().then((snap) => {
        if (snap && !snap.error) {
          pvpAgentState = snap;
          if (isTabActive('pvp')) renderPvpAgentPanel();
        }
      }).catch(() => {});
    }
  }

  function renderTowerPanel() {
    const st = towerState || {};
    const cfg = st.config || {};
    const pill = $('#tower-status-pill');
    const toggleBtn = $('#btn-tower-toggle');
    const swapBtn = $('#btn-tower-swap-now');
    const liveBox = $('#tower-live-box');
    const logHost = $('#tower-log-list');

    if (pill) {
      if (st.inTower && st.torre) {
        pill.className = 'st-pill ' + (st.enemyInfo?.chefeTorre ? 'atencao' : 'concluido');
        pill.textContent = st.enemyInfo?.chefeTorre
          ? `Chefe · Andar ${st.torre.andar}/${st.torre.alvo}`
          : `Andar ${st.torre.andar}/${st.torre.alvo}`;
      } else {
        pill.className = 'st-pill pendente';
        pill.textContent = cfg.enabled ? 'Aguardando Torre' : 'Fora da Torre';
      }
    }
    if (toggleBtn) {
      toggleBtn.textContent = cfg.enabled ? 'Auto-Troca ON' : 'Ativar Auto-Troca';
      toggleBtn.classList.toggle('primary', !cfg.enabled);
      toggleBtn.classList.toggle('active', !!cfg.enabled);
    }
    if (swapBtn) swapBtn.disabled = !st.inTower;
    if ($('#chk-tower-rot')) $('#chk-tower-rot').checked = cfg.rotationEnabled !== false;
    if ($('#chk-tower-def')) $('#chk-tower-def').checked = cfg.prioritizeDefense !== false;
    if ($('#chk-tower-choice')) $('#chk-tower-choice').checked = cfg.autoChoiceEnabled !== false;
    if ($('#sel-tower-choice-policy') && document.activeElement !== $('#sel-tower-choice-policy')) {
      $('#sel-tower-choice-policy').value = String(cfg.choicePolicy || 'smart');
    }
    if ($('#inp-tower-retreat') && document.activeElement !== $('#inp-tower-retreat')) {
      $('#inp-tower-retreat').value = String(cfg.retreatHpPct ?? 30);
    }
    if ($('#inp-tower-minlv') && document.activeElement !== $('#inp-tower-minlv')) {
      $('#inp-tower-minlv').value = String(cfg.minLevel || 0);
    }

    if (liveBox) {
      if (!st.inTower) {
        liveBox.innerHTML = `<div class="muted">${cfg.enabled ? 'Auto-Rotação + Auto-Escolha armadas: ao entrar na Torre, alterna os 5 da Equipe por cooldown/fraqueza/HP e escolhe AoE 3×3, Cura +15% ou Defesa automaticamente.' : 'Entre em uma Torre e clique em "Ativar Auto-Troca" para rotacionar os 5 Pokémon da Equipe e escolher buffs (AoE 3×3 / Cura / Defesa).'}</div>`;
      } else if (!st.enemyInfo) {
        const ch = st.choicePlan;
        const chTxt = ch?.opcao ? `<div class="muted" style="margin-top:4px;color:var(--cyan);">Escolha do andar: <b>${escHtml(ch.opcao.toUpperCase())}${ch.pokemonName ? ` (${escHtml(ch.pokemonName)})` : ''}</b> — ${escHtml(ch.reason || '')}</div>` : '';
        liveBox.innerHTML = `<div class="muted">Dentro da Torre — aguardando próximo inimigo ou transição de andar...</div>${chTxt}`;
      } else {
        const e = st.enemyInfo;
        const tiposHtml = (e.tipos || []).map((tp) => `<span class="badge">${escHtml(tp)}</span>`).join(' ');
        const hpPct = e.hp != null && e.maxHp > 0 ? `${Math.round((e.hp / e.maxHp) * 100)}% HP` : '';
        const bonusTag = st.torre?.bonus?.andar === st.torre?.andar && st.torre?.bonus?.tipo
          ? `<span class="badge on">${st.torre.bonus.tipo === 'defesa' ? '🛡️ -10% Dano' : '⚔️ +10% Dano'}</span>`
          : '';
        const topHtml = (st.topCandidates || []).slice(0, 5).map((c, idx) => {
          const isAct = st.activeEval && st.activeEval.id === c.id;
          const slotLabel = c.slot != null ? `S${Number(c.slot) + 1}` : 'Eq';
          const aoeTag = c.temAoe ? '<span class="badge aoe">AoE</span>' : '';
          const burstTag = c.readyBurstMoves > 0
            ? `<span class="badge on" title="${escHtml(c.bestReadyMove?.name || 'Burst pronto')}">${c.bestReadyMove?.isZMove ? 'Z-Move' : `${c.readyBurstMoves}×600`}</span>`
            : (c.nextBurstReadyMs > 0
              ? `<span class="badge" title="Próximo golpe 600/Z-Move">CD ${Math.ceil(c.nextBurstReadyMs / 1000)}s</span>`
              : '');
          const hpTag = c.hpPct != null
            ? `<span class="${c.hpPct <= (cfg.retreatHpPct ?? 30) ? 'neg' : 'muted'}">${c.hpPct}%</span>`
            : '';
          return `
            <div class="row between" style="margin-top:4px; font-size:11px; gap:4px;">
              <span>${idx === 0 ? '★ ' : ''}${c.shiny ? '✨' : ''}<b>${escHtml(c.nome)}</b> <span class="badge">${slotLabel}</span>${isAct ? ' <span class="badge on">Ativo</span>' : ''} ${aoeTag} ${burstTag}</span>
              <span>${hpTag ? `${hpTag} · ` : ''}<span class="pos">${c.atkMult}×</span>/<span class="${c.defMult >= 2 ? 'neg' : 'muted'}">${c.defMult}×</span></span>
            </div>
          `;
        }).join('');
        liveBox.innerHTML = `
          <div class="row between" style="margin-bottom:4px;">
            <span><b>${e.chefeTorre ? '👑 ' : ''}${escHtml(e.nome)}</b> Nv ${fmtNum(e.level)} ${tiposHtml} ${bonusTag}</span>
            <span class="muted">${escHtml(hpPct)}</span>
          </div>
          ${topHtml || '<div class="muted">Nenhum Pokémon vivo/elegível na Equipe.</div>'}
        `;
      }
    }

    if (logHost) {
      const logs = Array.isArray(st.log) ? st.log : [];
      logHost.innerHTML = logs.slice(0, 6).map((l) => `
        <div class="event-row"><span>${escHtml(l.text)}</span><span class="muted">${escHtml(l.hora)}</span></div>
      `).join('');
    }
  }

  function fmtEtaDataHora(ts) {
    if (!ts || !Number.isFinite(Number(ts))) return '--';
    const d = new Date(Number(ts));
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${dd}/${mm} às ${hh}:${mi}`;
  }

  function fmtCountdownMs(ms) {
    if (ms == null || !Number.isFinite(Number(ms))) return '--';
    if (ms <= 0) return 'agora';
    const totalMin = Math.ceil(ms / 60_000);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
  }

  function renderHouseCalculator() {
    if (!hsMod) return;
    const lvNow = Math.max(1, Number($('#hc-lv-now')?.value) || 1);
    const lvTarget = Math.max(2, Number($('#hc-lv-target')?.value) || 1000);
    const huntXpRaw = $('#hc-hunt-xph')?.value || '';
    const huntXpPerHour = hsMod.parsearValorGold(huntXpRaw, 0);
    const houseRarity = $('#hc-house-rar')?.value || 'comum';
    const startPrice = hsMod.parsearValorGold($('#inp-house-start-price')?.value || '300M', 300_000_000);

    const calc = hsMod.calcularTempoParaNivel({
      currentLevel: lvNow,
      targetLevel: lvTarget,
      huntXpPerHour,
      houseRarity,
      startPrice,
      nowMs: Date.now(),
    });

    if ($('#house-calc-summary')) {
      $('#house-calc-summary').textContent = calc.ready
        ? 'Já atingiu!'
        : (calc.hoursRemaining != null ? `${calc.hoursRemainingFormatted} (${calc.houseXpSharePct}%)` : 'Informe XP/h');
    }
    if ($('#hc-xp-need')) {
      $('#hc-xp-need').textContent = `Faltam ${hsMod.formatarGoldCurto(calc.xpRemaining)} XP`;
    }
    const resEl = $('#house-calc-result');
    if (!resEl) return;
    if (!calc.ready && !(calc.houseXpPerHour > 0)) {
      resEl.innerHTML = '<div class="muted">Informe o XP/h da sua hunt (ex: <code>1.687B</code> da aba Sessão) ou clique em "Puxar da Casa ao vivo".</div>';
      return;
    }
    const prevTxt = calc.ready ? 'Pronto agora' : `${calc.hoursRemainingFormatted} · previsão ${fmtEtaDataHora(calc.etaTimestamp)}`;
    const goldHEq = calc.goldPerHourEquivalent ? `${hsMod.formatarGoldCurto(calc.goldPerHourEquivalent)} Gold/h` : '--';
    resEl.innerHTML = `
      <div class="row between" style="margin-bottom:4px;">
        <span><b>${calc.ready ? '✅ Nível atingido!' : `⏱️ ${escHtml(calc.hoursRemainingFormatted)}`}</b></span>
        <span class="badge on">${calc.progressPct.toFixed(1)}%</span>
      </div>
      <div class="xp-bar-wrap" style="margin-bottom:5px;"><div class="xp-bar-fill" style="width:${Math.min(100, calc.progressPct).toFixed(1)}%"></div></div>
      <div class="muted" style="font-size:11px; line-height:1.45;">
        <div>Previsão Nv ${fmtNum(calc.targetLevel)}: <b style="color:var(--text);">${escHtml(prevTxt)}</b></div>
        <div>XP na Casa (${calc.houseRarityLabel} ${calc.houseXpSharePct}%): <b style="color:var(--cyan);">${hsMod.formatarGoldCurto(calc.houseXpPerHour)}/h</b> · Do Nv 1→${fmtNum(calc.targetLevel)}: <b>${escHtml(calc.hoursFromLv1Formatted)}</b></div>
        <div>Venda ${hsMod.formatarGoldCurto(calc.grossGold)} → <b style="color:var(--green);">${hsMod.formatarGoldCurto(calc.netGold)} líquido</b> (−15% taxa · ~${escHtml(goldHEq)})</div>
      </div>
    `;
  }

  function renderHouseSellerPanel() {
    if (!hsMod) return;
    const st = houseSellerState || {};
    const cfg = st.config || hsMod.DEFAULT_HOUSE_SELLER_CONFIG;
    const pill = $('#house-status-pill');
    const toggleBtn = $('#btn-house-toggle');

    if (pill) {
      if (st.lastError) {
        pill.className = 'st-pill falha';
        pill.textContent = 'Atenção';
      } else if (st.nextAction) {
        pill.className = 'st-pill atencao';
        pill.textContent = st.nextAction.kind === 'edit' ? 'Queda pendente' : 'Pronto p/ Vender';
      } else if (cfg.enabled) {
        pill.className = 'st-pill concluido';
        pill.textContent = 'Auto ON';
      } else {
        pill.className = 'st-pill pendente';
        pill.textContent = 'Pausado';
      }
    }
    if (toggleBtn) {
      toggleBtn.textContent = cfg.enabled ? 'Auto-Venda Casa ON' : 'Ativar Auto-Venda Casa';
      toggleBtn.classList.toggle('primary', !cfg.enabled);
      toggleBtn.classList.toggle('active', !!cfg.enabled);
    }

    if ($('#sel-house-acc') && document.activeElement !== $('#sel-house-acc')) {
      $('#sel-house-acc').value = cfg.accountId || 'c1';
    }
    const selHouse = $('#sel-house-id');
    if (selHouse && document.activeElement !== selHouse) {
      const list = Array.isArray(st.houses) ? st.houses : [];
      const curId = Number(cfg.houseId) || 1703;
      const opts = list.map((h) => ({
        id: Number(h.id),
        label: `${h.numero} · ${h.rarLabel} (${h.xpSharePct}%) · ${h.occupantText}`,
      }));
      if (!opts.some((o) => o.id === curId)) {
        opts.unshift({ id: curId, label: `${hsMod.numeroDaCasa(curId)} (selecionada)` });
      }
      const sig = opts.map((o) => `${o.id}:${o.label}`).join('|');
      if (selHouse.dataset.sig !== sig) {
        selHouse.dataset.sig = sig;
        selHouse.innerHTML = opts.map((o) => `<option value="${o.id}">${escHtml(o.label)}</option>`).join('');
      }
      selHouse.value = String(curId);
    }

    const syncInput = (sel, val) => {
      const el = $(sel);
      if (el && document.activeElement !== el) el.value = String(val);
    };
    syncInput('#inp-house-target-lv', cfg.targetLevel || 1000);
    syncInput('#inp-house-start-price', hsMod.formatarGoldCurto(cfg.startPrice || 300_000_000));
    syncInput('#inp-house-drop-step', hsMod.formatarGoldCurto(cfg.dropStep || 20_000_000));
    syncInput('#inp-house-floor-price', hsMod.formatarGoldCurto(cfg.floorPrice || 100_000_000));
    syncInput('#inp-house-drop-hours', cfg.dropIntervalHours || 12);
    syncInput('#inp-house-days', cfg.listingDays || 10);

    // Preenche calculadora automaticamente 1x quando chegar dado real da Casa + Hunt
    if (!houseCalcAutoFilledOnce && st.occupants?.length) {
      const firstOcc = st.occupants[0];
      if (firstOcc.level > 0) $('#hc-lv-now').value = String(firstOcc.level);
      $('#hc-lv-target').value = String(cfg.targetLevel || 1000);
      if (st.selectedHouse?.rar) $('#hc-house-rar').value = st.selectedHouse.rar;
      if (st.liveHuntXpPerHour > 0) $('#hc-hunt-xph').value = hsMod.formatarGoldCurto(st.liveHuntXpPerHour);
      houseCalcAutoFilledOnce = true;
    }

    const liveBox = $('#house-live-box');
    if (liveBox) {
      if (!st.connected) {
        liveBox.innerHTML = `<div class="muted">Conta <b>${escHtml(String(cfg.accountId || 'c1').toUpperCase())}</b> desconectada. Conecte para monitorar a Casa <b>${hsMod.numeroDaCasa(cfg.houseId)}</b>.</div>`;
      } else if (!st.selectedHouse) {
        liveBox.innerHTML = `<div class="muted">Casa <b>${hsMod.numeroDaCasa(cfg.houseId)}</b> ainda não sincronizada — clique em <b>Sincronizar</b> ou escolha uma casa acima.</div>`;
      } else {
        const h = st.selectedHouse;
        const occs = Array.isArray(st.occupants) ? st.occupants : [];
        const occHtml = occs.length
          ? occs.map((o) => {
              const e = o.eta || {};
              const prot = o.protection || { ok: false, label: 'Protegido' };
              const protBadge = prot.ok
                ? `<span class="badge on">${o.reachedTarget ? 'Pronto p/ Vender' : 'Liberado p/ Venda'}</span>`
                : `<span class="badge" style="background:rgba(244,63,94,0.2);color:#fda4af;">🛡️ ${escHtml(prot.label)}</span>`;
              const rateTxt = e.houseXpPerHour > 0
                ? `${hsMod.formatarGoldCurto(e.houseXpPerHour)}/h (${e.rateSource === 'direct' ? 'real' : 'hunt'})`
                : 'calculando XP/h...';
              const etaTxt = o.reachedTarget
                ? 'Atingiu o alvo!'
                : (e.hoursRemaining != null ? `${e.hoursRemainingFormatted} (${fmtEtaDataHora(e.etaTimestamp)})` : 'aguardando ritmo de XP/h');
              return `
                <div style="margin-top:5px;">
                  <div class="row between" style="font-size:11.5px;">
                    <span>${o.shiny ? '✨ ' : ''}<b>${escHtml(o.nome)}</b> Nv ${fmtNum(o.level)} / ${fmtNum(cfg.targetLevel)}</span>
                    ${protBadge}
                  </div>
                  <div class="xp-bar-wrap" style="margin:4px 0;"><div class="xp-bar-fill" style="width:${Math.min(100, e.progressPct || 0).toFixed(1)}%"></div></div>
                  <div class="row between muted" style="font-size:10.5px;">
                    <span>${(e.progressPct || 0).toFixed(1)}% · ${escHtml(rateTxt)}</span>
                    <span>ETA: <b style="color:var(--text);">${escHtml(etaTxt)}</b></span>
                  </div>
                </div>
              `;
            }).join('')
          : '<div class="muted" style="margin-top:4px;">Casa vazia — coloque um Pokémon não-Shiny (fora da Equipe/PvP) para upar até o Nv ' + fmtNum(cfg.targetLevel) + '.</div>';

        const warnHtml = st.blockedReason
          ? `<div style="margin-top:5px; color:#fbbf24; font-size:11px;">⚠️ ${escHtml(st.blockedReason)}</div>`
          : (st.lastError ? `<div style="margin-top:5px; color:#fda4af; font-size:11px;">⚠️ ${escHtml(st.lastError)}</div>` : '');

        liveBox.innerHTML = `
          <div class="row between">
            <span>🏠 <b>Casa ${escHtml(h.rarLabel)} ${escHtml(h.numero)}</b> <span class="badge">${h.xpSharePct}% XP</span></span>
            <span class="muted">Slots mercado: ${st.freeSlots ?? '--'}/${st.maxSlots ?? '--'}</span>
          </div>
          ${occHtml}
          ${warnHtml}
        `;
      }
    }

    const ads = Array.isArray(st.trackedList) ? st.trackedList : [];
    const queue = Array.isArray(st.readyQueue) ? st.readyQueue : [];
    if ($('#house-ads-count')) $('#house-ads-count').textContent = String(ads.length + queue.length);
    const adsHost = $('#house-ads-list');
    if (adsHost) {
      if (!ads.length && !queue.length) {
        adsHost.innerHTML = '<div class="muted">Nenhum Pokémon da Casa anunciado ainda.</div>';
      } else {
        const qHtml = queue.map((q) => `
          <div class="event-row">
            <span>📦 <b>${escHtml(q.nome)}</b> Nv ${fmtNum(q.level)} · na fila p/ anunciar</span>
            <span class="badge">${hsMod.formatarGoldCurto(q.nextPrice || cfg.startPrice)}</span>
          </div>
        `).join('');
        const aHtml = ads.map((a) => `
          <div class="event-row">
            <span>🪙 <b>${escHtml(a.nome)}</b> Nv ${fmtNum(a.level)} · <b>${hsMod.formatarGoldCurto(a.price)}</b></span>
            <span class="muted">${a.atFloor ? 'No piso' : `−${hsMod.formatarGoldCurto(cfg.dropStep)} em ${fmtCountdownMs(a.msToNextDrop)}`}</span>
          </div>
        `).join('');
        adsHost.innerHTML = qHtml + aHtml;
      }
    }

    const logHost = $('#house-log-list');
    if (logHost) {
      const logs = Array.isArray(st.log) ? st.log : [];
      logHost.innerHTML = logs.length
        ? logs.slice(0, 8).map((l) => `<div class="event-row"><span>${escHtml(l.text)}</span><span class="muted">${escHtml(l.hora)}</span></div>`).join('')
        : '<div class="muted">Sem ações registradas ainda.</div>';
    }

    renderHouseCalculator();
  }

  function renderPvpAgentPanel() {
    const st = pvpAgentState;
    if (!st || !st.config) return;
    const cfg = st.config;
    const live = st.live || {};
    const mem = st.memory || {};
    const members = Array.isArray(st.members) ? st.members : [];

    if ($('#pvp-ag-goal-label')) $('#pvp-ag-goal-label').textContent = String(cfg.goalRank || 500);

    const pill = $('#pvp-ag-status-pill');
    if (pill) {
      if (st.aiBusy) {
        pill.className = 'st-pill atencao';
        pill.textContent = 'Consultando IA';
      } else if (!live.connected) {
        pill.className = 'st-pill pendente';
        pill.textContent = 'Offline';
      } else if (live.emFila) {
        pill.className = 'st-pill atencao';
        pill.textContent = 'Na Fila PvP';
      } else if (cfg.enabled && cfg.autoApply) {
        pill.className = 'st-pill concluido';
        pill.textContent = 'Auto ON';
      } else if (cfg.enabled) {
        pill.className = 'st-pill concluido';
        pill.textContent = 'Monitor ON';
      } else {
        pill.className = 'st-pill pendente';
        pill.textContent = 'Pausado';
      }
    }

    const btnToggle = $('#btn-pvp-ag-toggle');
    if (btnToggle) {
      btnToggle.textContent = cfg.enabled ? 'Agente ON (Pausar)' : 'Ativar Agente';
      btnToggle.classList.toggle('primary', !cfg.enabled);
      btnToggle.classList.toggle('active', !!cfg.enabled);
    }

    const syncField = (sel, val, isChk = false) => {
      const node = $(sel);
      if (!node || document.activeElement === node) return;
      if (isChk) node.checked = !!val;
      else node.value = val ?? '';
    };
    syncField('#chk-pvp-ag-autoapply', cfg.autoApply, true);
    syncField('#inp-pvp-ag-goal', cfg.goalRank);
    syncField('#inp-pvp-ag-min-matches', cfg.minMatchesBeforeSwitch);
    syncField('#inp-pvp-ag-streak', cfg.lossStreakTrigger);
    syncField('#inp-pvp-ag-cooldown', cfg.saveCooldownSec);
    syncField('#sel-pvp-ag-provider', cfg.aiProvider);
    syncField('#sel-pvp-ag-mode', cfg.aiMode);
    syncField('#inp-pvp-ag-model', cfg.aiModel);
    syncField('#sel-pvp-ag-trigger', cfg.aiTrigger);
    syncField('#inp-pvp-ag-maxcalls', cfg.aiMaxCallsPerDay);
    syncField('#inp-pvp-ag-maxtokens', cfg.aiMaxTokensPerDay);
    syncField('#inp-pvp-ag-everyn', cfg.aiEveryNMatches);
    syncField('#inp-pvp-ag-minint', cfg.aiMinIntervalMin);

    const provider = cfg.aiProvider || 'local';
    if ($('#sel-pvp-ag-mode')) $('#sel-pvp-ag-mode').disabled = (provider === 'local' || provider === 'ollama');
    const keyWrap = $('#wrap-pvp-ag-apikey');
    if (keyWrap) {
      const needsKey = cfg.aiMode === 'api' && ['claude', 'codex', 'gemini'].includes(provider);
      keyWrap.style.display = needsKey ? '' : 'none';
      if ($('#lbl-pvp-ag-key-provider')) $('#lbl-pvp-ag-key-provider').textContent = provider.toUpperCase();
      if ($('#lbl-pvp-ag-key-status')) {
        const hasKey = !!st.apiKeysConfigured?.[provider];
        $('#lbl-pvp-ag-key-status').textContent = hasKey ? '✓ salva' : 'não salva';
      }
    }

    const dl = $('#pvp-ag-model-list');
    if (dl) {
      const defaultsByProv = {
        local: ['ucb1-top200'],
        ollama: [...(st.ollamaModels || []), 'qwen2.5:7b', 'llama3.1:8b'],
        claude: ['claude-sonnet-4-6', 'claude-haiku-4-5'],
        codex: ['gpt-4o-mini', 'gpt-5.3-codex', 'o4-mini'],
        gemini: ['gemini-2.5-flash', 'gemini-2.5-pro'],
      };
      const opts = [...new Set(defaultsByProv[provider] || [])];
      dl.innerHTML = opts.map((m) => `<option value="${escHtml(m)}"></option>`).join('');
    }

    const rankEl = $('#pvp-ag-rank-summary');
    if (rankEl) {
      const rk = live.rank || {};
      const posTxt = rk.posicao != null ? `#${fmtNum(rk.posicao)}` : 'Sem rank';
      const prTxt = rk.pontos != null ? `${fmtNum(rk.pontos)} PR` : '-- PR';
      const wrTxt = rk.winrate != null ? `${(Number(rk.winrate) * 100).toFixed(1)}% WR` : '--';
      const gap = rk.posicao != null ? Math.max(0, Number(rk.posicao) - (cfg.goalRank || 500)) : null;
      const gapTxt = gap === 0 ? '🎯 Meta atingida!' : (gap != null ? `Faltam ${fmtNum(gap)} posições` : 'Sincronize para acompanhar');
      const saveWarn = live.lastSaveStatus && !live.lastSaveStatus.ok
        ? `<div class="neg" style="margin-top:3px;">⚠ ${escHtml(live.lastSaveStatus.error)}</div>`
        : '';
      const pendTxt = live.hasPendingApply ? '<div class="muted">⏳ Alteração pronta para aplicar ao sair da fila.</div>' : '';
      rankEl.innerHTML = `
        <div class="row between">
          <span><b>${escHtml(live.nick || 'C1')}</b> · ${posTxt} · ${prTxt}</span>
          <span class="badge">${escHtml(wrTxt)}</span>
        </div>
        <div class="muted" style="margin-top:2px;">${escHtml(gapTxt)} · Memória: <b>${mem.matchCount || 0}</b> partidas${st.lastDecision?.reason ? ` · Status: ${escHtml(st.lastDecision.reason)}` : ''}</div>
        ${pendTxt}${saveWarn}
      `;
    }

    if ($('#pvp-ag-top200-tag')) {
      const t2 = st.top200 || {};
      $('#pvp-ag-top200-tag').textContent = t2.totalFormacoes
        ? `${t2.totalFormacoes} formações (${t2.semana || '--'})`
        : (t2.error ? 'erro ao baixar' : 'carregando...');
    }

    const budget = mem.aiBudget || {};
    const bs = st.budgetStatus || {};
    if ($('#pvp-ag-budget-badge')) {
      const tokCapTxt = bs.isFree ? '0 pagos' : `${fmtNum(bs.tokensToday || 0)}/${bs.maxTokens ? fmtNum(bs.maxTokens) : '∞'} tok`;
      $('#pvp-ag-budget-badge').textContent = bs.isFree
        ? `${budget.callsToday || 0} chamadas · 0 pagos`
        : `${bs.callsToday || 0}/${bs.maxCalls || 0} · ${tokCapTxt}`;
      $('#pvp-ag-budget-badge').className = bs.warnLevel === 'blocked'
        ? 'st-pill falha'
        : (bs.warnLevel === 'warn' ? 'st-pill atencao' : 'badge');
    }

    const aqStatus = $('#pvp-ag-autoqueue-status');
    const aqBtn = $('#btn-pvp-ag-toggle-autoqueue');
    if (aqStatus && aqBtn) {
      if (live.pvpAutoFila === true) {
        aqStatus.innerHTML = 'Auto-Fila do jogo: <b style="color:var(--green);">LIGADA ✓</b>';
        aqBtn.textContent = 'Desligar Auto-Fila';
        aqBtn.className = 'sm ghost';
      } else if (live.pvpAutoFila === false) {
        aqStatus.innerHTML = 'Auto-Fila do jogo: <b style="color:var(--amber);">DESLIGADA ⚠️</b>';
        aqBtn.textContent = 'Ligar Auto-Fila';
        aqBtn.className = 'sm cyan';
      } else {
        aqStatus.textContent = 'Auto-Fila do jogo: aguardando sync';
        aqBtn.textContent = 'Ligar Auto-Fila';
        aqBtn.className = 'sm ghost';
      }
      aqBtn.disabled = !live.connected;
    }

    const tokBars = $('#pvp-ag-token-bars');
    const tokHist = $('#pvp-ag-token-history');
    if (tokBars) {
      if (bs.isFree) {
        tokBars.innerHTML = `<div class="muted">Provedor atual (<b>${escHtml(provider.toUpperCase())}</b>) não consome cota paga (${budget.callsToday || 0} execuções hoje · ~${fmtNum(budget.tokensEstToday || 0)} tok locais).</div>`;
      } else {
        const callsCls = bs.callsPct >= 100 ? 'blocked' : (bs.callsPct >= 75 ? 'warn' : '');
        const tokCls = bs.tokensPct >= 100 ? 'blocked' : (bs.tokensPct >= 75 ? 'warn' : '');
        const statusMsg = bs.warnLevel === 'blocked'
          ? '<div class="neg" style="margin-top:4px;">🛑 Limite atingido: chamadas automáticas bloqueadas (Motor Local 0-token continua ativo).</div>'
          : (bs.warnLevel === 'warn' ? '<div style="color:var(--amber); margin-top:4px;">⚠️ Acima de 75% do limite diário.</div>' : '');
        tokBars.innerHTML = `
          <div>
            <div class="row between"><span>Chamadas hoje</span><span><b>${bs.callsToday || 0} / ${bs.maxCalls || 0}</b> (${bs.callsPct || 0}%)</span></div>
            <div class="token-bar-wrap"><div class="token-bar-fill ${callsCls}" style="width:${bs.callsPct || 0}%"></div></div>
          </div>
          <div style="margin-top:6px;">
            <div class="row between"><span>Tokens hoje</span><span><b>${fmtNum(bs.tokensToday || 0)} / ${bs.maxTokens ? fmtNum(bs.maxTokens) : '∞'}</b>${bs.maxTokens ? ` (${bs.tokensPct || 0}%)` : ''}</span></div>
            ${bs.maxTokens ? `<div class="token-bar-wrap"><div class="token-bar-fill ${tokCls}" style="width:${bs.tokensPct || 0}%"></div></div>` : ''}
          </div>
          ${statusMsg}
        `;
      }
    }
    if (tokHist) {
      const rec = Array.isArray(budget.recentCalls) ? budget.recentCalls : [];
      tokHist.innerHTML = rec.length
        ? rec.slice(0, 5).map((c) => {
            const hh = new Date(c.ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
            return `<div class="event-row"><span><b>${escHtml(String(c.provider || '').toUpperCase())}</b> (${escHtml(c.model || '')})</span><span class="muted">${fmtNum(c.tokensEst || 0)} tok · ${hh}</span></div>`;
          }).join('')
        : '<div class="muted">Nenhuma chamada de IA registrada hoje.</div>';
    }
    if ($('#pvp-ag-prompt-tok')) {
      $('#pvp-ag-prompt-tok').textContent = String(st.promptTokensEst || 0);
    }
    const consultBtn = $('#btn-pvp-ag-consult-ai');
    if (consultBtn) {
      consultBtn.disabled = st.aiBusy || provider === 'local';
      consultBtn.innerHTML = st.aiBusy
        ? `⏳ Consultando ${escHtml(provider.toUpperCase())}...`
        : `Consultar IA (~<span id="pvp-ag-prompt-tok">${st.promptTokensEst || 0}</span> tok)`;
    }

    const aiFeedback = $('#pvp-ag-ai-feedback');
    if (aiFeedback) {
      const adv = budget.lastAdvice;
      if (st.aiBusy) {
        aiFeedback.innerHTML = `<span style="color:var(--cyan);">⏳ Consultando <b>${escHtml(provider.toUpperCase())}</b> (aguarde alguns segundos)...</span>`;
      } else if (pvpAiLastError) {
        aiFeedback.innerHTML = `<span class="neg">❌ ${escHtml(pvpAiLastError)}</span>`;
      } else if (adv && adv.casas) {
        const layoutStr = members.map((mb) => `${mb.nome.split(' ').pop()}@c${adv.casas?.[mb.idStr] ?? '?'}`).join(' · ');
        const matchedForm = (mem.formations || []).find((f) => {
          const sameAll = members.length && members.every((mb) => Number(f.casas?.[mb.idStr]) === Number(adv.casas?.[mb.idStr]));
          return sameAll;
        });
        const isAppliedNow = matchedForm && mem.currentFormationId === matchedForm.id;
        const applyBtnHtml = isAppliedNow
          ? '<span class="badge on">✓ Aplicada agora</span>'
          : (matchedForm ? `<button class="sm cyan" id="btn-pvp-ag-apply-advice" data-id="${escHtml(matchedForm.id)}">Aplicar no Tabuleiro</button>` : '');
        aiFeedback.innerHTML = `
          <div class="row between" style="margin-bottom:3px;">
            <span>✅ <b>${escHtml(adv.provider?.toUpperCase() || 'IA')}</b> (${escHtml(adv.model || '')}) · ~${fmtNum(adv.tokensEst || 0)} tok</span>
            ${applyBtnHtml}
          </div>
          <div><b>Casas:</b> ${escHtml(layoutStr)}</div>
          ${adv.motivo ? `<div class="muted"><b>Motivo:</b> ${escHtml(adv.motivo)}</div>` : ''}
          ${adv.regra ? `<div class="muted"><b>Regra:</b> ${escHtml(adv.regra)}</div>` : ''}
        `;
        const applyAdvBtn = $('#btn-pvp-ag-apply-advice');
        if (applyAdvBtn) {
          applyAdvBtn.onclick = async () => {
            const res = await hub.pvpAgentAction({ action: 'apply-candidate', candidateId: applyAdvBtn.dataset.id });
            if (res?.state) {
              pvpAgentState = res.state;
              renderPvpAgentPanel();
            }
          };
        }
      } else if (provider === 'local') {
        aiFeedback.innerHTML = 'Modo atual: <b>Motor Local (0 tokens)</b>. Escolha Ollama, Codex, Claude ou Gemini acima para consultar IA.';
      } else {
        aiFeedback.innerHTML = `Pronto para consultar <b>${escHtml(provider.toUpperCase())}</b> (~${st.promptTokensEst || 0} tok).`;
      }
    }

    // Tabuleiro visual 30 casas (F0..F4)
    const boardHost = $('#pvp-ag-board');
    if (boardHost && pvpOptMod) {
      const byCasa = new Map();
      for (const m of members) {
        if (m.casa != null) byCasa.set(Number(m.casa), m);
      }
      const rowsHtml = pvpOptMod.FILEIRAS.map((f) => {
        const tiles = [];
        for (let cx = f.de; cx <= f.ate; cx++) {
          const tileObj = pvpOptMod.CASAS_TABULEIRO.find((c) => c.fileira === f.fileira && c.cx === cx);
          const casaNum = tileObj ? tileObj.casa : 0;
          const pk = byCasa.get(casaNum);
          if (pk) {
            const shortName = String(pk.nome || '').replace(/^Mega\s+/i, 'M.').slice(0, 7);
            const alcStr = pk.alc < 2 ? '1🗡️' : `${pk.alc}🏹`;
            tiles.push(`
              <div class="pvp-tile occupied range-${pk.alc}" title="${escHtml(pk.nome)} · Casa ${casaNum} (${f.label}) · Alcance ${pk.alc}">
                <span class="pvp-tile-num">${casaNum}</span>
                <span class="pvp-tile-name">${escHtml(shortName)}</span>
                <span class="pvp-tile-alc">${alcStr}</span>
              </div>
            `);
          } else {
            tiles.push(`<div class="pvp-tile" title="Casa ${casaNum} (${f.label})"><span class="pvp-tile-num">${casaNum}</span></div>`);
          }
        }
        return `<div class="pvp-board-row"><span class="pvp-row-tag">F${f.fileira}</span>${tiles.join('')}</div>`;
      }).join('');
      boardHost.innerHTML = rowsHtml;
    }

    // Telemetria por Pokémon do time
    const statsHost = $('#pvp-ag-team-stats');
    if (statsHost) {
      if (!members.length) {
        statsHost.innerHTML = '<div class="muted">Time PvP não sincronizado. Clique em "Sync" ou abra o PvP no jogo.</div>';
      } else {
        statsHost.innerHTML = members.map((m) => {
          const t = m.telemetry;
          const telStr = t
            ? `Dano méd ${fmtCompact(t.avgDmg)} · Vivo ${t.survPct}%${t.zeroDmg ? ` · <span class="neg">${t.zeroDmg}× 0 dano</span>` : ''}`
            : 'sem histórico local ainda';
          return `<div class="event-row"><span><b>${escHtml(m.nome)}</b> <span class="badge">c${m.casa ?? '?'}</span></span><span class="muted">${telStr}</span></div>`;
        }).join('');
      }
    }

    // Dicas do Top 200 por espécie + Formações candidatas/testadas
    const hintsEl = $('#pvp-ag-top200-hints');
    if (hintsEl) {
      const hints = st.top200?.memberHints || [];
      hintsEl.innerHTML = hints.length
        ? `<b>Top 200 (PokePocket):</b><br>${hints.map((h) => escHtml(h)).join('<br>')}`
        : 'Baixe o cache Top 200 para ver onde os melhores posicionam seus Pokémon.';
    }

    const formsHost = $('#pvp-ag-formations-list');
    const mergedForms = [];
    const seenSig = new Set();
    for (const f of (mem.formations || [])) {
      seenSig.add(f.sig);
      mergedForms.push({ ...f, tested: true });
    }
    for (const c of (st.candidates || [])) {
      if (!seenSig.has(c.sig)) {
        seenSig.add(c.sig);
        mergedForms.push({ ...c, tested: false, stats: { matches: 0, wins: 0, losses: 0, prDeltaSum: 0 } });
      }
    }
    if ($('#pvp-ag-forms-count')) $('#pvp-ag-forms-count').textContent = String(mergedForms.length);

    if (formsHost) {
      if (!mergedForms.length) {
        formsHost.innerHTML = '<div class="muted">Aguardando time PvP para gerar formações.</div>';
      } else {
        formsHost.innerHTML = mergedForms.slice(0, 8).map((f) => {
          const isCur = mem.currentFormationId && f.id === mem.currentFormationId;
          const s = f.stats || {};
          const m = s.matches || 0;
          const wr = m > 0 ? `${Math.round((s.wins / m) * 100)}% (${s.wins}V-${s.losses}D · ${s.prDeltaSum >= 0 ? '+' : ''}${s.prDeltaSum}PR)` : 'Não testada';
          const layoutTxt = members.map((mb) => `${mb.nome.split(' ').pop()}@c${f.casas?.[mb.idStr] ?? '?'}`).join(' · ');
          const modelBadge = f.createdByModel ? `<span class="badge">${escHtml(f.createdByModel)}</span>` : '';
          return `
            <div class="pvp-form-item${isCur ? ' active' : ''}">
              <div class="row between">
                <span>${isCur ? '★ ' : ''}<b>${escHtml(f.name)}</b> ${modelBadge}</span>
                <button class="sm ${isCur ? 'ghost' : 'cyan'} btn-pvp-ag-apply" data-id="${escHtml(f.id)}">${isCur ? 'Em uso' : 'Aplicar'}</button>
              </div>
              <div class="muted">${escHtml(layoutTxt)}</div>
              <div class="row between muted"><span>${escHtml(wr)}</span><span>${escHtml(f.source || '')}</span></div>
            </div>
          `;
        }).join('');
        formsHost.querySelectorAll('.btn-pvp-ag-apply').forEach((btn) => {
          btn.onclick = () => {
            hub.pvpAgentAction({ action: 'apply-candidate', candidateId: btn.dataset.id });
          };
        });
      }
    }

    const learnHost = $('#pvp-ag-learnings-list');
    if (learnHost) {
      const learns = Array.isArray(mem.learnings) ? mem.learnings : [];
      learnHost.innerHTML = learns.length
        ? learns.slice(0, 6).map((l) => `<div class="event-row"><span><b>[${escHtml(l.model)}]</b> ${escHtml(l.rule)}</span></div>`).join('')
        : '<div class="muted">As regras aprendidas pelos modelos aparecerão aqui.</div>';
    }

    const logHost = $('#pvp-ag-log-list');
    if (logHost) {
      const logs = Array.isArray(st.log) ? st.log : [];
      logHost.innerHTML = logs.length
        ? logs.slice(0, 10).map((l) => `<div class="event-row"><span>${escHtml(l.text)}</span><span class="muted">${escHtml(l.hora)}</span></div>`).join('')
        : '<div class="muted">Sem ações registradas ainda.</div>';
    }
  }

  function fmtFlipGold(v) {
    if (v == null || !Number.isFinite(Number(v))) return '--';
    return hsMod ? hsMod.formatarGoldCurto(Math.round(Number(v))) : String(Math.round(Number(v)));
  }

  function parseFlipGoldField(sel, fallback) {
    const raw = $(sel)?.value ?? '';
    if (hsMod?.parsearValorGold) {
      const parsed = hsMod.parsearValorGold(raw, fallback);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
    }
    const n = Number(String(raw).replace(/[^\d]/g, ''));
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  }

  function renderFlipPanel() {
    updateTabDots();
    const st = flipState || {};
    const cfg = st.config || {};
    const sync = st.sync || {};
    const acc = st.account || {};
    const daily = st.dailySpend || {};

    const pill = $('#flip-status-pill');
    const toggleBtn = $('#btn-flip-autobuy-toggle');
    if (pill) {
      if (sync.rateLimitUntil && Date.now() < sync.rateLimitUntil) {
        pill.className = 'st-pill falha';
        pill.textContent = 'Freio WS';
      } else if (!acc.connected || !acc.wsReady) {
        pill.className = 'st-pill pendente';
        pill.textContent = 'C1 Offline';
      } else if (cfg.autoBuyEnabled) {
        pill.className = 'st-pill concluido';
        pill.textContent = 'Auto-Compra ON';
      } else {
        pill.className = 'st-pill atencao';
        pill.textContent = 'Só Radar';
      }
    }
    if (toggleBtn) {
      toggleBtn.textContent = cfg.autoBuyEnabled ? 'Auto-Compra ON (Segura)' : 'Ativar Auto-Compra';
      toggleBtn.classList.toggle('primary', !cfg.autoBuyEnabled);
      toggleBtn.classList.toggle('active', !!cfg.autoBuyEnabled);
    }

    const sumEl = $('#flip-sync-summary');
    if (sumEl) {
      const stoneCount = (st.stoneQuotes || []).filter((q) => q.refGold > 0).length;
      const xpTxt = acc.huntXpPerHour > 0 ? `${fmtFlipGold(acc.huntXpPerHour)}/h` : 'XP padrão';
      const activePoll = sync.lastPollSpecies ? ` · Sync: <b>${escHtml(sync.lastPollSpecies)}</b>` : '';
      sumEl.innerHTML = `Pedras: <b>${stoneCount}</b> · Ao vivo: <b>${sync.liveRankedCount || 0}/${sync.totalWatchCount || 0}</b> espécies (${sync.salesStoredCount || 0} vendas P1–P4) · Hunt: <b>${escHtml(xpTxt)}</b>${activePoll}`;
    }

    const budgetEl = $('#flip-budget-bar');
    if (budgetEl) {
      const achCount = st.achadinhosCount || 0;
      const insCount = st.insanoCount || 0;
      setHtmlIfChanged(budgetEl, `
        <div class="mini-stat"><span class="muted">Saldo C1</span><b>${escHtml(fmtFlipGold(acc.gold || 0))}</b></div>
        <div class="mini-stat"><span class="muted">Gasto Hoje</span><b>${escHtml(fmtFlipGold(daily.spentGold || 0))} / ${escHtml(fmtFlipGold(cfg.dailyBudgetGold || 0))}</b></div>
        <div class="mini-stat"><span class="muted">Compras / Fila</span><b>${daily.buysCount || 0}/${cfg.maxDailyBuys || 3} · ${acc.currentFlipStockCount || 0}/${cfg.maxFlipStock || 3}</b></div>
        <div class="mini-stat"><span class="muted">Achadinhos</span><b style="color:${insCount > 0 ? 'var(--gold)' : (achCount > 0 ? 'var(--green)' : 'var(--text)')};">${achCount}${insCount > 0 ? ` (${insCount} INSANO)` : ''}</b></div>
      `);
    }

    const syncVal = (sel, val) => {
      const el = $(sel);
      if (el && val != null && document.activeElement !== el) el.value = String(val);
    };
    syncVal('#inp-flip-min-nota', cfg.minNota ?? 3.7);
    syncVal('#sel-flip-nota-mode', cfg.notaMode || 'purchase');
    syncVal('#inp-flip-min-disc', cfg.minDiscountPct ?? 15);
    syncVal('#inp-flip-min-profit', fmtFlipGold(cfg.minNetProfitGold ?? 25_000_000));
    syncVal('#inp-flip-max-buy', fmtFlipGold(cfg.maxBuyPriceGold ?? 40_000_000));
    syncVal('#inp-flip-daily-budget', fmtFlipGold(cfg.dailyBudgetGold ?? 120_000_000));
    syncVal('#inp-flip-reserve', fmtFlipGold(cfg.reserveMinGold ?? 20_000_000));
    syncVal('#inp-flip-max-daily-buys', cfg.maxDailyBuys ?? 3);
    syncVal('#inp-flip-max-stock', cfg.maxFlipStock ?? 3);
    syncVal('#inp-flip-min-roi', cfg.minRoiPct ?? 35);
    syncVal('#inp-flip-min-liq', cfg.minSalesPerDay ?? 1.0);
    syncVal('#sel-flip-stone-mode', cfg.useBagStonesCostMode || 'market');
    syncVal('#inp-flip-days', cfg.listingDays ?? 10);
    syncVal('#inp-flip-max-lv', cfg.maxBuyLevel ?? 650);
    if ($('#chk-flip-poll')) $('#chk-flip-poll').checked = cfg.pollEnabled !== false;
    if ($('#chk-flip-final-low')) $('#chk-flip-final-low').checked = cfg.allowFinalLowLevel !== false;
    if ($('#chk-flip-retain')) $('#chk-flip-retain').checked = cfg.allowRetainedSnipe !== false;
    if ($('#chk-flip-allow-p5')) $('#chk-flip-allow-p5').checked = !!cfg.allowP5;

    if ($('#btn-flip-filter-all')) $('#btn-flip-filter-all').classList.toggle('active', flipRankFilter === 'all');
    if ($('#btn-flip-filter-live')) $('#btn-flip-filter-live').classList.toggle('active', flipRankFilter === 'live');
    if ($('#btn-flip-opp-all')) $('#btn-flip-opp-all').classList.toggle('active', flipOppFilter === 'all');
    if ($('#btn-flip-opp-deals')) $('#btn-flip-opp-deals').classList.toggle('active', flipOppFilter === 'deals');
    if ($('#btn-flip-opp-note')) $('#btn-flip-opp-note').classList.toggle('active', flipOppFilter === 'note');

    const oppCount = $('#flip-opp-count');
    let opps = Array.isArray(st.opportunities) ? [...st.opportunities] : [];
    const qNorm = flipOppSearch.trim().toLowerCase();
    if (qNorm) opps = opps.filter((o) => `${o.speciesName} ${o.finalName}`.toLowerCase().includes(qNorm));
    if (flipOppFilter === 'deals') {
      opps = opps.filter((o) => o.achadinho?.tier === 'INSANO' || o.achadinho?.tier === 'ACHADINHO' || o.achadinho?.tier === 'BOM');
    } else if (flipOppFilter === 'note') {
      opps = opps.filter((o) => o.passesNota);
    }
    opps.sort((a, b) => {
      if (flipOppSort === 'discount') return (b.achadinho?.effectiveDiscountPct ?? -999) - (a.achadinho?.effectiveDiscountPct ?? -999);
      if (flipOppSort === 'profit') return (b.netProfitGold ?? -1e18) - (a.netProfitGold ?? -1e18);
      if (flipOppSort === 'roi') return (b.roiPct ?? -999) - (a.roiPct ?? -999);
      return (b.achadinho?.score || 0) - (a.achadinho?.score || 0) || (b.netProfitGold ?? -1e18) - (a.netProfitGold ?? -1e18);
    });
    if (oppCount) oppCount.textContent = String(opps.length);

    const oppsEl = $('#flip-opps-list');
    if (oppsEl) {
      if (!opps.length) {
        setHtmlIfChanged(oppsEl, '<div class="muted">Nenhuma oferta compatível com este filtro agora.</div>');
      } else {
        setHtmlIfChanged(oppsEl, opps.slice(0, 20).map((o) => {
          const dec = o.decision || {};
          const ach = o.achadinho || {};
          const tier = String(ach.tier || 'SEM_REF').toLowerCase();
          const tierLbl = ach.tier === 'INSANO'
            ? `INSANO ${ach.effectiveDiscountPct != null ? `-${ach.effectiveDiscountPct}%` : ''}`
            : (ach.tier === 'ACHADINHO' ? `ACHADINHO ${ach.effectiveDiscountPct != null ? `-${ach.effectiveDiscountPct}%` : ''}`
              : (ach.tier === 'BOM' ? `-${ach.effectiveDiscountPct}%`
                : (ach.tier === 'SEM_REF' ? 'Sem ref' : `${ach.effectiveDiscountPct ?? 0}%`)));
          const cardCls = ach.tier === 'INSANO' ? 'ach-insano' : (ach.tier === 'ACHADINHO' ? 'ach-achadinho' : (ach.tier === 'BOM' ? 'ach-bom' : ''));
          const discWidth = Math.max(0, Math.min(100, (Number(ach.effectiveDiscountPct) || 0) * 2));
          const profitOk = (o.netProfitGold || 0) >= (cfg.minNetProfitGold || 0);
          const stonesCostTxt = o.stones?.effectiveCostGold != null ? fmtFlipGold(o.stones.effectiveCostGold) : 'Pedra s/ preço';
          const decCls = dec.action === 'buy_now' || dec.action === 'ready_manual' ? 'concluido' : (dec.action === 'schedule_retain' ? 'atencao' : 'pendente');
          const decTxt = dec.action === 'ready_manual' ? 'Aprovado' : (dec.action === 'buy_now' ? 'Comprando' : (dec.action === 'schedule_retain' ? 'Retenção 2m' : 'Filtrado'));
          const motivoTxt = o.motivoOportunidade || ach.motivo || '';
          const skipHint = dec.reasons?.length ? `<div class="muted" style="font-size:9.5px;color:#fda4af;">Bloqueio: ${escHtml(dec.reasons[0])}</div>` : '';
          return `
            <div class="feed-item ${cardCls}" style="flex-direction:column;align-items:stretch;gap:4px;">
              <div class="row between">
                <span><b>${escHtml(o.speciesName)}</b> → ${escHtml(o.finalName)} · Nv ${o.level} · N <b>${o.notaAtual?.toFixed(2) ?? '--'}</b></span>
                <div class="row nowrap" style="gap:4px;">
                  <span class="ach-pill ${escHtml(tier)}">${escHtml(tierLbl.trim())}</span>
                  <span class="st-pill ${decCls}">${escHtml(decTxt)}</span>
                </div>
              </div>
              <div class="disc-bar-wrap" title="Desconto real vs referência (${ach.effectiveRefSource || 'none'}) · Score ${ach.score || 0}/100">
                <div class="disc-bar-fill" style="width:${discWidth}%;"></div>
              </div>
              <div class="row between" style="font-size:10.5px;">
                <span>Compra: <b style="color:var(--cyan);">${escHtml(fmtFlipGold(o.buyPrice))}</b> + ${escHtml(stonesCostTxt)} · Venda: <b>${escHtml(fmtFlipGold(o.estimatedResalePrice))}</b></span>
                <span style="color:${profitOk && o.passesNota ? 'var(--green)' : 'var(--muted)'};font-weight:700;">Líq: ${escHtml(fmtFlipGold(o.netProfitGold))} (${o.roiPct != null ? `${o.roiPct}%` : '--'})</span>
              </div>
              <div class="muted" style="font-size:9.5px;line-height:1.35;">${escHtml(motivoTxt)}</div>
              ${skipHint}
              <div class="row between" style="margin-top:2px;">
                <span class="muted" style="font-size:9.5px;">#${o.anuncioId} · Score ${ach.score || 0} · Treino ${o.trainingHours ?? '--'}h · Máx rec: ${escHtml(fmtFlipGold(o.maxRecommendedBuy))}</span>
                <div class="row nowrap" style="gap:4px;">
                  <button class="sm cyan" data-flip-buy="${o.anuncioId}">Comprar</button>
                  <button class="sm ghost" data-flip-open="${o.anuncioId}" data-flip-name="${escHtml(o.speciesName)}" data-flip-sid="${o.speciesId || 0}">Ver</button>
                </div>
              </div>
            </div>
          `;
        }).join(''));
      }
    }

    const rankEl = $('#flip-ranking-list');
    if (rankEl) {
      let rows = Array.isArray(st.ranking) ? st.ranking : [];
      if (flipRankFilter === 'live') rows = rows.filter((r) => r.dataStatus === 'live');
      if (!rows.length) {
        setHtmlIfChanged(rankEl, '<div class="muted">Nenhuma linhagem com vendas ao vivo ainda. Aguarde o sync ou clique em Sincronizar.</div>');
      } else {
        setHtmlIfChanged(rankEl, rows.slice(0, 22).map((r) => {
          const isLive = r.dataStatus === 'live';
          const riskCls = r.riskLevel === 'baixo' ? 'concluido' : (r.riskLevel === 'medio' ? 'atencao' : (r.riskLevel === 'alto' ? 'falha' : 'pendente'));
          const riskTxt = r.riskLevel === 'sem_dados' ? 'Sem dados' : (r.riskLevel || 'pendente').toUpperCase();
          const reqBadge = r.requestedPriority ? '<span class="badge pedido" style="margin-left:4px;">Pedido</span>' : '';
          const routeTxt = r.bestEntryName && r.bestEntryName !== r.finalName ? `${r.bestEntryName} → ${r.finalName}` : r.finalName;
          const timeTxt = r.trainingHours != null
            ? `${r.trainingHours}h treino${r.expectedSellDays != null ? ` + ~${r.expectedSellDays}d venda` : ''}`
            : '--';
          const baseHint = !isLive && r.baselineRef?.coinsV30
            ? `<div class="muted" style="font-size:9.5px;margin-top:2px;">Ref. Nov/26: ${r.baselineRef.coinsV30}v/30d · med ${fmtFlipGold(r.baselineRef.coinsMed)} (aguardando sync ao vivo)</div>`
            : '';
          const entryLine = isLive
            ? `
              <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;margin-top:4px;font-size:10px;">
                <div><span class="muted">Máx Compra</span><br><b style="color:var(--cyan);">${escHtml(fmtFlipGold(r.maxBuyPriceGold))}</b></div>
                <div><span class="muted">Custo Total</span><br><b>${escHtml(fmtFlipGold(r.bestEntryTotalCost))}</b></div>
                <div><span class="muted">Venda Nv1000</span><br><b>${escHtml(fmtFlipGold(r.estimatedResalePrice))}</b></div>
                <div><span class="muted">Lucro Líq.</span><br><b style="color:var(--green);">${escHtml(fmtFlipGold(r.bestEntryNetProfit))}</b></div>
              </div>
              <div class="muted" style="font-size:9.5px;margin-top:3px;">
                ${escHtml(r.sourceLabel)} · Liq: ${r.salesPerDay ?? '--'}/d · ${escHtml(timeTxt)}${r.competitorFloor ? ` · Piso ${escHtml(fmtFlipGold(r.competitorFloor))}` : ''}
              </div>
            `
            : `${baseHint}<div class="muted" style="font-size:9.5px;margin-top:2px;">Treino até Nv1000: ${escHtml(timeTxt)} · ${escHtml(r.sourceLabel || 'Aguardando vendas ao vivo')}</div>`;

          return `
            <div class="feed-item" style="flex-direction:column;align-items:stretch;">
              <div class="row between">
                <span><b>${escHtml(routeTxt)}</b>${reqBadge}</span>
                <span class="st-pill ${riskCls}">${escHtml(riskTxt)}</span>
              </div>
              ${entryLine}
            </div>
          `;
        }).join(''));
      }
    }

    const evoCount = $('#flip-evolve-count');
    const evos = Array.isArray(st.readyToEvolve) ? st.readyToEvolve : [];
    if (evoCount) evoCount.textContent = String(evos.length);
    const evoEl = $('#flip-evolve-list');
    if (evoEl) {
      if (!evos.length) {
        setHtmlIfChanged(evoEl, '<div class="muted">Nenhum Pokémon Flip aguardando evolução por Pedra na C1.</div>');
      } else {
        setHtmlIfChanged(evoEl, evos.map((e) => `
          <div class="feed-item">
            <div style="flex:1;min-width:0;">
              <div><b>${escHtml(e.nome)}</b> → ${escHtml(e.nextName)} · Nv ${e.level}/${e.reqLevel} · N <b>${e.nota.toFixed(2)}</b></div>
              <div class="muted" style="font-size:9.5px;">Pedra: ${escHtml(e.stoneName)} (Mochila C1: ${e.bagOwned})</div>
            </div>
            <button class="sm ${e.canEvolveNow ? 'primary' : 'ghost'}" data-flip-evolve="${escHtml(e.pokemonId)}" data-alvo-id="${e.nextId}" data-stone-id="${e.stoneId}" data-req-lv="${e.reqLevel}" ${e.canEvolveNow ? '' : 'disabled'}>
              ${e.canEvolveNow ? 'Evoluir' : (e.level < e.reqLevel ? `Nv ${e.reqLevel}` : 'Sem Pedra')}
            </button>
          </div>
        `).join(''));
      }
    }

    const stonesEl = $('#flip-stones-strip');
    if (stonesEl) {
      const sq = (st.stoneQuotes || []).filter((q) => q.refGold > 0 || q.bagOwned > 0).slice(0, 12);
      setHtmlIfChanged(stonesEl, sq.length
        ? `<div style="font-size:10px;line-height:1.45;"><b>Pedras ao vivo:</b> ${sq.map((q) => `${escHtml(q.name.replace(' Stone', ''))}: <b>${escHtml(fmtFlipGold(q.refGold))}</b> (${q.bagOwned} bag)`).join(' · ')}</div>`
        : '<div class="muted" style="font-size:10px;">Cotações de Pedras ainda não sincronizadas (aguardando market.itens).</div>');
    }

    const logEl = $('#flip-log-list');
    if (logEl) {
      const logs = Array.isArray(st.decisionLog) ? st.decisionLog : [];
      setHtmlIfChanged(logEl, logs.length
        ? logs.slice(0, 24).map((l) => {
          const hr = l.ts ? new Date(l.ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
          const cls = l.level === 'buy' || l.level === 'evolve' || l.level === 'deal' ? 'concluido' : (l.level === 'wait' ? 'atencao' : (l.level === 'error' ? 'falha' : 'pendente'));
          return `<div class="event-row"><span><span class="st-pill ${cls}" style="margin-right:4px;">${escHtml(String(l.level || 'info').toUpperCase())}</span>${escHtml(l.summary)}</span><span class="muted">${escHtml(hr)}</span></div>`;
        }).join('')
        : '<div class="muted">Nenhuma decisão registrada ainda.</div>');
    }
  }

  function renderAoeGoalPanel() {
    if (!aoeMod) return;
    const g = routinesState?.aoeGoal || aoeMod.avaliarMetaAoe({ accounts: routinesState?.accounts || [] });
    const cfg = g.config || aoeMod.DEFAULT_AOE_GOAL_CONFIG;

    if ($('#aoe-goal-title')) $('#aoe-goal-title').textContent = `🎯 ${cfg.label || 'Meta AoE · Tyranitar'}`;
    const pill = $('#aoe-goal-pill');
    if (pill) {
      pill.className = 'st-pill ' + (g.missingAfterAll <= 0 ? 'concluido' : (g.buyNowAlerts?.length ? 'atencao' : 'pendente'));
      pill.textContent = `${g.ownedPieces}/${g.targetPieces} peças · ${g.totalAoeEquiv.toFixed(2)} eq.`;
    }

    const syncVal = (sel, val) => {
      const el = $(sel);
      if (el && document.activeElement !== el) el.value = String(val);
    };
    syncVal('#inp-aoe-target', cfg.targetPieces);
    syncVal('#inp-aoe-manual', cfg.extraManualPieces || 0);
    syncVal('#inp-aoe-gold', aoeMod.formatGoldShort(cfg.aoePieceGold));
    syncVal('#inp-aoe-orbs', cfg.aoePieceOrbs);
    syncVal('#inp-aoe-extra-day', aoeMod.formatGoldShort(cfg.extraGoldPerDay));

    const sumEl = $('#aoe-goal-summary');
    if (sumEl) {
      const wOwned = Math.min(100, g.pctOwned);
      const wGold = Math.min(100 - wOwned, g.pctGold);
      const wOrbs = Math.min(100 - wOwned - wGold, g.pctOrbs);
      const wDrops = Math.min(100 - wOwned - wGold - wOrbs, g.pctDrops);
      const etaTxt = g.missingAfterAll <= 0
        ? '✅ Meta batida!'
        : (g.etaDays != null ? `~${g.etaDays} dias (${aoeMod.formatGoldShort(g.totalDailyGold)}/dia)` : 'calculando ritmo...');
      const alertsHtml = (g.buyNowAlerts || []).map((msg) => `<div style="margin-top:4px; color:#4ade80; font-weight:600;">⚡ ${escHtml(msg)}</div>`).join('');

      sumEl.innerHTML = `
        <div class="row between" style="margin-bottom:4px;">
          <span><b>${g.totalAoeEquiv.toFixed(2)} / ${g.targetPieces}</b> peças equivalentes</span>
          <span class="badge on">${g.pctTotal.toFixed(1)}%</span>
        </div>
        <div style="display:flex; height:8px; width:100%; border-radius:99px; overflow:hidden; background:rgba(255,255,255,0.08); margin-bottom:6px;" title="Verde: Peças · Ouro: Gold · Rosa: Gemas · Âmbar: Drops">
          <div style="width:${wOwned}%; background:#22c55e;"></div>
          <div style="width:${wGold}%; background:#facc15;"></div>
          <div style="width:${wOrbs}%; background:#ec4899;"></div>
          <div style="width:${wDrops}%; background:#38bdf8;"></div>
        </div>
        <div class="muted" style="font-size:11px; line-height:1.45;">
          <div>🧩 No bolso: <b style="color:#4ade80;">${g.ownedPieces}</b> · 🪙 Gold: <b style="color:#facc15;">${aoeMod.formatGoldShort(g.totalGold)}</b> (+${g.goldAoeEquiv.toFixed(2)}) · 💎 Gemas: <b style="color:#f472b6;">${fmtNum(g.totalOrbs)}</b> (+${g.orbsAoeEquiv.toFixed(2)})</div>
          <div>📦 Drops em estoque (−15%): <b style="color:#38bdf8;">+${g.dropsAoeEquiv.toFixed(2)} peças</b> (${fmtNum(g.dropsOrbsNet)} 💎${g.dropsGoldNet > 0 ? ` + ${aoeMod.formatGoldShort(g.dropsGoldNet)}` : ''})</div>
          <div>⏱️ Faltam <b style="color:var(--text);">${g.missingAfterAll.toFixed(2)} peças</b> (${aoeMod.formatGoldShort(g.goldNeededAfterAll)} ou ${fmtNum(g.orbsNeededAfterAll)} 💎) · <b>${escHtml(etaTxt)}</b></div>
        </div>
        ${alertsHtml}
      `;
    }

    const accHost = $('#aoe-goal-accounts');
    if (accHost) {
      const rows = (g.perAccount || []).map((a) => {
        const tag = String(a.id || '').toUpperCase();
        const host = a.source === 'mini-pc' ? 'Mini' : (a.connected ? 'PC' : 'Off');
        const buyBadge = a.canBuyByOrbs > 0
          ? `<span class="badge on">Comprar ${a.canBuyByOrbs}× c/ 💎</span>`
          : (a.canBuyByGold > 0 ? `<span class="badge on">Comprar ${a.canBuyByGold}× c/ 🪙</span>` : '');
        return `
          <div class="event-row" style="font-size:11px;">
            <span><b>${escHtml(tag)}</b> <span class="muted">(${host})</span> · 🧩 ${a.pieces} · 🪙 ${aoeMod.formatGoldShort(a.gold)} · 💎 ${fmtNum(a.orbs)}${a.dropsCount ? ` · 📦 ${a.dropsCount} (+${a.dropsAoeEquiv.toFixed(2)})` : ''}</span>
            <span>${buyBadge}</span>
          </div>
        `;
      }).join('');
      accHost.innerHTML = rows || '<div class="muted">Nenhuma conta conectada.</div>';
    }

    const stock = g.stockSummary || [];
    const totalDropsQty = stock.reduce((s, x) => s + x.qty, 0);
    if ($('#aoe-goal-stock-tag')) {
      $('#aoe-goal-stock-tag').textContent = totalDropsQty > 0 ? `${totalDropsQty} em estoque (+${g.dropsAoeEquiv.toFixed(2)} AoE)` : 'Guia de venda';
    }
    const stockHost = $('#aoe-goal-stock-list');
    if (stockHost) {
      const stockHtml = stock.length
        ? stock.map((s) => {
            const moedaBadge = s.bestCurrency === 'orbs'
              ? `<span class="badge on">Vender em 💎 (+${s.advantagePct}%)</span>`
              : `<span class="badge">Vender em 🪙 (+${s.advantagePct}%)</span>`;
            const valTxt = s.bestCurrency === 'orbs' ? `${fmtNum(s.netOrbsTotal)} 💎 líq` : `${aoeMod.formatGoldShort(s.netGoldTotal)} líq`;
            return `
              <div class="event-row" style="font-size:11px;">
                <span><b>${s.qty}× ${escHtml(s.nome)}</b> · ${valTxt} (+${s.aoeEquiv.toFixed(2)} AoE)</span>
                ${moedaBadge}
              </div>
            `;
          }).join('')
        : (g.dropRules || []).slice(0, 6).map((r) => `
            <div class="event-row" style="font-size:11px;">
              <span>${escHtml(r.nome)} (${aoeMod.formatGoldShort(r.goldPrice)} / ${r.orbPrice} 💎)</span>
              <span class="badge ${r.bestCurrency === 'orbs' ? 'on' : ''}">${r.bestCurrency === 'orbs' ? `Vender em 💎 +${r.advantagePct}%` : `Vender em 🪙 +${r.advantagePct}%`}</span>
            </div>
          `).join('');
      stockHost.innerHTML = stockHtml;
    }
  }

  function srcTagHtml(source, label) {
    const cls = source === 'ao_vivo' ? 'live' : (source === 'sem_dados' ? 'miss' : 'ref');
    return `<span class="src-tag ${cls}">${escHtml(label || source || '--')}</span>`;
  }

  function setStrategySubTab(sub) {
    strategySubTab = sub || 'goals';
    document.querySelectorAll('#strat-subtabs .chip-filter').forEach((b) => b.classList.toggle('active', b.dataset.sub === strategySubTab));
    document.querySelectorAll('.strat-subpane').forEach((p) => p.classList.toggle('active', p.id === `strat-pane-${strategySubTab}`));
    renderStrategyPanel();
  }

  function renderStrategyPanel() {
    const st = strategyState;
    if (!st || !stratMod) return;
    const fg = stratMod.formatGoldCurto;

    const syncBadge = $('#strat-market-sync-badge');
    if (syncBadge) {
      if (st.scanStatus?.running) {
        syncBadge.className = 'badge on';
        syncBadge.textContent = `Varrendo ${st.scanStatus.progress}`;
      } else if (st.itemsSyncedAt) {
        const ageMin = Math.max(0, Math.round((Date.now() - st.itemsSyncedAt) / 60_000));
        syncBadge.className = ageMin > 120 ? 'badge' : 'badge on';
        syncBadge.textContent = ageMin < 1 ? 'Mercado ao vivo' : `Sync há ${ageMin}m`;
      } else {
        syncBadge.className = 'badge';
        syncBadge.textContent = 'Sem sync ao vivo';
      }
    }

    // Strip das 4 contas (PC + Mini-PC)
    const strip = $('#strat-accounts-strip');
    if (strip) {
      const xpAccs = st.xpOptimizer?.accounts || [];
      setHtmlIfChanged(strip, xpAccs.map((a) => {
        const cls = !a.connected ? '' : (a.status === 'falha' ? 'err' : (a.status === 'atencao' ? 'warn' : 'on'));
        const host = a.source === 'mini-pc' ? 'Mini' : (a.connected ? 'PC' : 'Off');
        const bikeIco = a.bike?.equipped ? ` · 🚲${a.bike.meta?.shortLabel?.[0] || ''}` : '';
        const xphTxt = a.xpH != null ? `${fg(a.xpH)}/h` : '--';
        return `
          <div class="strat-acc-pill ${cls}">
            <div class="row between">
              <b>${escHtml(a.id.toUpperCase())} ${a.level ? `Nv ${fmtNum(a.level)}` : ''}</b>
              <span class="muted">${host}${bikeIco}</span>
            </div>
            <div class="row between muted">
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:95px;" title="${escHtml(a.zoneDisplay)}">${escHtml(a.zoneDisplay)}</span>
              <b>${xphTxt}</b>
            </div>
          </div>
        `;
      }).join(''));
    }

    // Próxima ação recomendada
    const recBox = $('#strat-top-rec');
    if (recBox) {
      const top = st.goals?.topRecommendation;
      setHtmlIfChanged(recBox, top
        ? `<div><b>Próxima ação (#1 · ${escHtml(top.title)}):</b></div><div class="muted" style="margin-top:3px; line-height:1.4; color:var(--text-soft);">${escHtml(top.action)}</div>`
        : '<div class="muted">Sincronize as contas para receber recomendações.</div>');
    }

    // Sincronizar inputs de config sem roubar foco
    const syncVal = (sel, val) => {
      const el = $(sel);
      if (el && document.activeElement !== el) el.value = String(val);
    };
    const syncChk = (sel, val) => {
      const el = $(sel);
      if (el) el.checked = !!val;
    };
    const cfg = st.config || stratMod.DEFAULT_STRATEGY_CONFIG;
    syncVal('#inp-sg-zm-prio', cfg.goals.zmove_tyra.priority);
    syncVal('#inp-sg-zm-orbs', cfg.goals.zmove_tyra.maxOrbs);
    syncVal('#inp-sg-bk-prio', cfg.goals.bicicletas.priority);
    syncVal('#inp-sg-bk-gold', fg(cfg.goals.bicicletas.maxGold));
    syncVal('#inp-sg-xp-prio', cfg.goals.xp_levels.priority);
    syncVal('#inp-sg-sh-prio', cfg.goals.shiny_farmers.priority);
    syncVal('#inp-sg-lv-c1', cfg.goals.xp_levels.targets.c1);
    syncVal('#inp-sg-lv-c2', cfg.goals.xp_levels.targets.c2);
    syncVal('#inp-sg-lv-c3', cfg.goals.xp_levels.targets.c3);
    syncVal('#inp-sg-lv-c4', cfg.goals.xp_levels.targets.c4);
    syncChk('#chk-sg-mega-en', cfg.goals.mega_tyra.enabled);

    syncVal('#inp-so-min-farm', cfg.outland.minFarmEventPct);
    syncVal('#inp-so-min-c1', cfg.outland.accountMinFarmPct.c1);
    syncVal('#inp-so-kills', cfg.outland.assumedKillsPerHour);
    syncChk('#chk-so-xp-first', cfg.outland.ignoreIfXpEventHigher);

    syncVal('#inp-sb-zm-gold', fg(cfg.buyRadar.zmoveMaxUnitGold));
    syncVal('#inp-sb-zm-orbs', cfg.buyRadar.zmoveMaxUnitOrbs);
    syncVal('#inp-sb-bk-gold', fg(cfg.buyRadar.bikeMaxGold));
    syncVal('#inp-sb-bk-orbs', cfg.buyRadar.bikeMaxOrbs);
    syncVal('#inp-sb-sh-orbs', cfg.buyRadar.shinyMaxOrbs);
    syncVal('#inp-sb-sh-nota', cfg.buyRadar.shinyMinNota);
    syncChk('#chk-sb-sh-pre', cfg.buyRadar.shinyIncludePreEvo);

    // SUB-ABA 1: OBJETIVOS
    if (strategySubTab === 'goals') {
      const r = st.goals?.resources || {};
      if ($('#strat-res-goldh')) $('#strat-res-goldh').textContent = `${fg(r.totalGoldH || 0)}/h (4 contas)`;
      const resGrid = $('#strat-resources-grid');
      if (resGrid) {
        setHtmlIfChanged(resGrid, `
          <div class="stat-mini"><b>${fg(r.totalGold || 0)}</b><span>Gold Total</span></div>
          <div class="stat-mini"><b>${fmtNum(r.totalOrbs || 0)} 💎</b><span>Gemas Total</span></div>
          <div class="stat-mini"><b>${r.zmoveFrags || 0}/10</b><span>Frag. Z-Move</span></div>
          <div class="stat-mini"><b>${r.bikeFrags || 0}/10</b><span>Frag. Bike</span></div>
        `);
      }
      const gHost = $('#strat-goals-list');
      if (gHost) {
        const list = st.goals?.goals || [];
        setHtmlIfChanged(gHost, list.map((g, idx) => {
          const costParts = [];
          if (g.estCostGold > 0) costParts.push(`${fg(g.estCostGold)} Gold`);
          if (g.estCostOrbs > 0) costParts.push(`${fmtNum(g.estCostOrbs)} 💎`);
          const costStr = costParts.length ? `Faltam ~${costParts.join(' ou ')}` : 'Sem custo direto';
          const budgetWarn = g.overBudget ? ' <span class="src-tag miss">Acima do teto</span>' : '';
          const altsHtml = Array.isArray(g.alternatives) && idx === 0
            ? `<div class="muted" style="font-size:10px; border-top:1px solid var(--border); padding-top:4px; margin-top:2px;"><b>Alternativas enquanto junta:</b> ${g.alternatives.map(escHtml).join(' · ')}</div>`
            : '';
          return `
            <div class="strat-goal-card ${idx === 0 && g.enabled ? 'top-prio' : ''} ${!g.enabled ? 'muted-goal' : ''}">
              <div class="row between">
                <span><b>#${g.priority} ${escHtml(g.title)}</b></span>
                ${srcTagHtml(g.priceSource, g.priceSourceLabel)}
              </div>
              <div class="row between muted" style="font-size:10.5px;">
                <span>${escHtml(g.progressLabel)}</span>
                <b>${g.progressPct}%</b>
              </div>
              <div class="strat-bar-track"><div class="strat-bar-fill" style="width:${Math.min(100, Math.max(0, g.progressPct))}%"></div></div>
              <div class="muted" style="font-size:10.5px;">💰 ${costStr}${budgetWarn}</div>
              <div style="font-size:10.5px; color:var(--text-soft); line-height:1.38;">➜ ${escHtml(g.nextAction)}</div>
              ${altsHtml}
            </div>
          `;
        }).join(''));
      }
    }

    // SUB-ABA 2: OTIMIZADOR DE XP
    if (strategySubTab === 'xp') {
      const xp = st.xpOptimizer || {};
      if ($('#strat-xp-total-badge')) $('#strat-xp-total-badge').textContent = `${fg(xp.totalXpH || 0)} XP/h`;
      const rkEl = $('#strat-xp-ranking');
      if (rkEl) {
        const rk = xp.rankingByXpH || [];
        rkEl.textContent = rk.length
          ? `Ranking XP/h: ${rk.map((x) => `${x.rank}º ${x.id.toUpperCase()} (${fg(x.xpH)}/h)`).join(' · ')}`
          : 'Aguardando medição de XP/h nas contas conectadas.';
      }
      const xHost = $('#strat-xp-list');
      if (xHost) {
        setHtmlIfChanged(xHost, (xp.accounts || []).map((a) => {
          const pillCls = a.status === 'ok' ? 'concluido' : (a.status === 'falha' ? 'falha' : (a.status === 'atencao' ? 'atencao' : 'pendente'));
          const bestTxt = a.bestZone
            ? `${a.bestZone.nome} (Nv ${a.bestZone.nivel}${a.bestZone.source === 'ext_hunt_viavel' ? ' · /hunt ✓' : ' · catálogo'})`
            : 'Sem catálogo';
          const canApplyBest = a.connected && a.bestZone && a.bestZone.slug && a.bestZone.slug !== a.zoneSlug;
          return `
            <div class="strat-goal-card">
              <div class="row between">
                <span><b>${escHtml(a.id.toUpperCase())} · ${escHtml(a.nick)}</b> <span class="muted">Nv ${fmtNum(a.level)} → ${fmtNum(a.targetLevel)}</span></span>
                <span class="st-pill ${pillCls}">${escHtml(a.statusLabel)}</span>
              </div>
              <div class="row between muted" style="font-size:10.5px;">
                <span>Atual: <b>${escHtml(a.zoneDisplay)}</b> · XP/h: <b style="color:var(--text);">${a.xpH != null ? fg(a.xpH) : '--'}</b></span>
                <span>ETA Nv ${a.targetLevel}: <b>${escHtml(a.etaLabel)}</b></span>
              </div>
              <div class="row between muted" style="font-size:10.5px;">
                <span>Melhor zona: <b>${escHtml(bestTxt)}</b>${a.potentialGainX && a.potentialGainX > 1.1 ? ` (+${a.potentialGainX}× XP/kill)` : ''}</span>
                ${canApplyBest ? `<button class="sm ghost" data-strat-go-xp="${escHtml(a.id)}" data-strat-slug="${escHtml(a.bestZone.slug)}">Ir p/ Zona</button>` : ''}
              </div>
              <div style="font-size:10.5px; color:var(--text-soft); line-height:1.35;">${escHtml(a.advice)}</div>
            </div>
          `;
        }).join(''));
      }
    }

    // SUB-ABA 3: PLANEJADOR DE OUTLAND
    if (strategySubTab === 'outland') {
      const o = st.outland || {};
      const evPill = $('#strat-out-ev-pill');
      if (evPill) {
        if (o.evento?.active) {
          evPill.className = 'st-pill ' + (o.evento.farmPct >= cfg.outland.minFarmEventPct ? 'concluido' : 'atencao');
          evPill.textContent = `+${o.evento.farmPct}% Farm · +${o.evento.xpTreinadorPct}% XP`;
        } else {
          evPill.className = 'st-pill pendente';
          evPill.textContent = 'Sem evento ativo';
        }
      }
      const crit = $('#strat-out-critique');
      if (crit && o.ruleCritique) {
        setHtmlIfChanged(crit, `
          <div class="row between" style="margin-bottom:3px;">
            <b>Avaliação crítica da regra (+${o.ruleCritique.configuredMinPct}% Farm)</b>
            ${srcTagHtml(o.pricesAreLive ? 'ao_vivo' : 'referencia', o.pricesAreLive ? 'EV ao vivo' : 'EV ref. 13/12')}
          </div>
          <div class="muted" style="font-size:10.5px; line-height:1.4; color:var(--text-soft);">${escHtml(o.ruleCritique.verdict)}</div>
        `);
      }
      const oHost = $('#strat-out-list');
      if (oHost) {
        setHtmlIfChanged(oHost, (o.accounts || []).map((a) => {
          const decCls = String(a.decision || 'esperar').toLowerCase();
          const tierTxt = `Tier ${a.tier.tier} (×${a.tier.mult})${a.tier.nextMinLevel ? ` · próx. Nv ${a.tier.nextMinLevel} (+${a.tier.nextGainPct}%)` : ''}`;
          return `
            <div class="strat-goal-card">
              <div class="row between">
                <span><b>${escHtml(a.id.toUpperCase())}</b> <span class="muted">Nv ${fmtNum(a.level)} · ${escHtml(a.zoneDisplay)}</span></span>
                <span class="dec-pill ${decCls}">${escHtml(a.decision)}</span>
              </div>
              <div class="muted" style="font-size:10.5px;">${escHtml(tierTxt)} · Mín. rec.: <b>+${a.recommendedMinPct}%</b></div>
              <div class="row between muted" style="font-size:10.5px;">
                <span>Outland EV agora: <b>~${fg(a.outlandEvNowPerH)}/h</b></span>
                <span>Hunt normal: <b>~${fg(a.normalGoldEstPerH)}/h</b> (${a.normalGoldSource === 'ao_vivo' ? 'real' : 'est.'}) · −${a.xpRatioLoss}× XP</span>
              </div>
              <div style="font-size:10.5px; color:var(--text-soft); line-height:1.35;">${escHtml(a.reason)}</div>
            </div>
          `;
        }).join(''));
      }
    }

    // SUB-ABA 4: RADAR DE COMPRAS ESTRATÉGICAS
    if (strategySubTab === 'buy') {
      const br = st.buyRadar || {};
      const zm = br.zmove;
      if ($('#strat-buy-zm-src') && zm?.quote) {
        $('#strat-buy-zm-src').textContent = zm.quote.sourceLabel;
      }
      const zmBox = $('#strat-buy-zmove-box');
      if (zmBox && zm) {
        const offersHtml = (zm.openOffers || []).length
          ? `<div class="muted" style="margin-top:5px; font-size:10.5px;"><b>Menores ofertas abertas:</b> ${zm.openOffers.slice(0, 4).map((x) => x.moeda === 'orb' ? `${x.preco}💎(×${x.qtd})` : `${fg(x.preco)}(×${x.qtd})`).join(' · ')}</div>`
          : '';
        setHtmlIfChanged(zmBox, `
          <div class="row between">
            <span>Unitário: <b>${zm.quote.gold ? fg(zm.quote.gold) : '--'}</b> · <b>${zm.quote.orbs ?? '--'} 💎</b></span>
            <button class="sm cyan" data-strat-open-item="59194" data-strat-open-name="Fragmento de Z-Move">Ver no Mercado</button>
          </div>
          <div class="muted" style="font-size:10.5px; margin-top:3px;">10 peças ≈ <b>${zm.set10Gold ? fg(zm.set10Gold) : '--'}</b> ou <b>${zm.set10Orbs ? fmtNum(zm.set10Orbs) : '--'} 💎</b>${zm.impliedGoldPerOrb ? ` (${fg(zm.impliedGoldPerOrb)}/💎)` : ''}</div>
          <div style="font-size:10.5px; color:var(--text-soft); margin-top:3px;">${escHtml(zm.reason)}</div>
          ${offersHtml}
        `);
      }

      const bk = br.bikes;
      if ($('#strat-buy-bk-need')) {
        const miss = br.accountsWithoutBike || [];
        $('#strat-buy-bk-need').textContent = miss.length ? `Sem bike: ${miss.join(', ')}` : 'Craft 10× Frag';
      }
      const bkHost = $('#strat-buy-bikes-list');
      if (bkHost && bk) {
        const craftLine = `<div class="event-row" style="font-size:10.5px;"><span><b>Craft (10× Frag. #70013)</b> · ${bk.craft10Gold ? fg(bk.craft10Gold) : '--'} ou ${bk.craft10Orbs ? fmtNum(bk.craft10Orbs) : '--'} 💎</span>${srcTagHtml(bk.fragQuote.source, bk.fragQuote.sourceLabel)}</div>`;
        const itemsHtml = (bk.items || []).map((b) => `
          <div class="strat-goal-card">
            <div class="row between">
              <span><b>${escHtml(b.rotulo)}</b> <span class="muted">(+${b.speedBonusPct}% · ${b.stepFactor}×)</span></span>
              <div class="row" style="gap:4px;">
                ${srcTagHtml(b.quote.source, b.quote.sourceLabel)}
                <button class="sm ghost" data-strat-open-item="${b.itemId}" data-strat-open-tipo="bicicleta" data-strat-open-name="${escHtml(b.rotulo)}">Ver</button>
              </div>
            </div>
            <div class="muted" style="font-size:10.5px;">
              Preço: <b>${b.quote.gold ? fg(b.quote.gold) : '--'}</b> / <b>${b.quote.orbs ?? '--'} 💎</b>${b.isBargain ? ' · <b style="color:#4ade80;">Dentro do teto!</b>' : ''}
            </div>
            <div style="font-size:10.5px; color:var(--text-soft);">${escHtml(b.reason)}</div>
          </div>
        `).join('');
        setHtmlIfChanged(bkHost, craftLine + itemsHtml);
      }

      const sf = br.shinyFarmers;
      if ($('#strat-buy-sh-count')) $('#strat-buy-sh-count').textContent = `${(sf?.offers || []).length} oferta(s)`;
      const shOffersHost = $('#strat-buy-shiny-offers');
      if (shOffersHost && sf) {
        setHtmlIfChanged(shOffersHost, (sf.offers || []).length
          ? sf.offers.map((o) => `
              <div class="strat-goal-card ${o.isGoodDeal ? 'top-prio' : ''}">
                <div class="row between">
                  <span><b>✨ ${escHtml(o.nome)}</b> <span class="muted">Nv ${o.level} · P${o.potencia}${o.nota != null ? ` · N ${o.nota.toFixed(2)}` : ''}</span></span>
                  <button class="sm cyan" data-strat-open-pk="${o.anuncioId}" data-strat-open-name="${escHtml(o.nome)}" data-strat-open-sid="${o.speciesId}">Ver</button>
                </div>
                <div class="row between muted" style="font-size:10.5px;">
                  <span>Preço: <b style="color:var(--text);">${o.moeda === 'orb' ? `${fmtNum(o.preco)} 💎` : fg(o.preco)}</b></span>
                  <span>${o.discountPct != null ? `<b style="color:${o.discountPct >= 10 ? '#4ade80' : '#fde68a'};">${o.discountPct >= 0 ? `−${o.discountPct}%` : `+${Math.abs(o.discountPct)}%`} vs med.</b>` : 'Sem ref. cache'}</span>
                </div>
                <div style="font-size:10.5px; color:var(--text-soft);">${escHtml(o.reason)}</div>
              </div>
            `).join('')
          : '<div class="muted" style="font-size:10.5px;">Nenhuma oferta aberta varrida ainda. Clique em <b>"Varrer Shiny"</b> acima com C1 conectada.</div>');
      }

      const shGuideHost = $('#strat-buy-shiny-guide');
      if (shGuideHost && sf) {
        setHtmlIfChanged(shGuideHost, (sf.guide || []).map((g) => {
          const finTxt = g.finalSales.orbMedian ? `${fmtNum(g.finalSales.orbMedian)} 💎 (n=${g.finalSales.orbCount})` : 'sem vendas 💎';
          const preTxt = g.bestPre?.orbMedian ? `${g.bestPre.name}: ${fmtNum(g.bestPre.orbMedian)} 💎` : 'sem pré-evo';
          return `
            <div class="event-row" style="font-size:10.5px; align-items:flex-start; gap:6px;">
              <div style="flex:1;">
                <div><b>✨ ${escHtml(g.finalName)}</b> <span class="muted">(${g.offStatName} ${g.offStatBase} · Spd ${g.speedBase} −${g.cdDiscountPct}% CD)</span></div>
                <div class="muted">Final: <b>${finTxt}</b> · Pré: <b>${preTxt}</b></div>
                <div class="muted" style="font-size:10px;">${escHtml(g.role)}</div>
              </div>
              <button class="sm ghost" data-strat-open-pk="0" data-strat-open-name="${escHtml(g.openDealPayload.nome)}" data-strat-open-sid="${g.openDealPayload.speciesId}">Buscar</button>
            </div>
          `;
        }).join(''));
      }
    }

    // Aviso honesto de dados faltantes / desatualizados
    const missEl = $('#strat-missing-box');
    if (missEl) {
      const missing = [
        ...(strategySubTab === 'goals' ? (st.goals?.missingData || []) : []),
        ...(strategySubTab === 'xp' ? (st.xpOptimizer?.missingData || []) : []),
        ...(strategySubTab === 'outland' ? (st.outland?.missingData || []) : []),
        ...(strategySubTab === 'buy' ? (st.buyRadar?.missingData || []) : []),
      ];
      if (missing.length) {
        missEl.style.display = 'block';
        setHtmlIfChanged(missEl, `<b>Dados faltantes / estimativas:</b> ${missing.map(escHtml).join(' · ')}`);
      } else {
        missEl.style.display = 'none';
      }
    }
  }

  function renderEventXpPanel() {
    const s = eventXpState;
    if (!s || !evXpMod) return;
    const cfg = s.config || evXpMod.DEFAULT_EVENT_XP_CONFIG;
    const ev = s.evento || { active: false, label: 'Sem evento ativo' };
    const accs = s.accounts || {};
    const alts = ['c2', 'c3', 'c4'].map((id) => accs[id] || { accountId: id, connected: false });

    const pill = $('#evxp-status-pill');
    const emXpCount = alts.filter((a) => a.connected && (a.swappedToXp || a.targetMode === 'xp')).length;
    if (pill) {
      if (ev.active) {
        pill.className = 'st-pill ' + (emXpCount > 0 ? 'concluido' : 'atencao');
        pill.textContent = emXpCount > 0 ? `${ev.label} · ${emXpCount} em XP` : `${ev.label} · No Farm`;
      } else if (cfg.overrideMode === 'force_xp') {
        pill.className = 'st-pill atencao';
        pill.textContent = 'Forçado XP';
      } else if (cfg.enabled) {
        pill.className = 'st-pill concluido';
        pill.textContent = 'Monitor ON (No Farm)';
      } else {
        pill.className = 'st-pill pendente';
        pill.textContent = 'Pausado';
      }
    }

    const evBox = $('#evxp-event-box');
    if (evBox) {
      if (ev.active) {
        const restTxt = ev.restanteMs > 0 ? ` · resta ${rtMod.formatarDuracaoCurta(ev.restanteMs)}` : '';
        const anyDecision = alts.find((a) => a.connected && cfg.accounts?.[a.accountId]?.enabled)?.reason || '';
        evBox.innerHTML = `
          <div>🟢 <b>Evento Ativo: ${escHtml(ev.label)}</b>${escHtml(restTxt)}</div>
          <div class="muted" style="margin-top:2px;">Treinador: +${ev.xpTreinadorPct}% XP · Pokémon: +${ev.xpPokemonPct}% XP · Farm: +${ev.farmPct}%</div>
          ${anyDecision ? `<div style="margin-top:3px; color:var(--text);">${escHtml(anyDecision)}</div>` : ''}
        `;
      } else {
        evBox.innerHTML = '⚪ <b>Sem evento ativo no servidor</b> — C2–C4 mantidas no Farm Padrão.';
      }
    }

    const btnToggle = $('#btn-evxp-toggle');
    if (btnToggle) {
      btnToggle.textContent = cfg.enabled ? 'Automação ON (Pausar)' : 'Ativar Auto Evento XP';
      btnToggle.classList.toggle('primary', !cfg.enabled);
      btnToggle.classList.toggle('active', !!cfg.enabled);
    }
    if ($('#btn-evxp-ov-auto')) $('#btn-evxp-ov-auto').classList.toggle('active', cfg.overrideMode === 'auto');
    if ($('#btn-evxp-ov-xp')) $('#btn-evxp-ov-xp').classList.toggle('active', cfg.overrideMode === 'force_xp');
    if ($('#btn-evxp-ov-farm')) $('#btn-evxp-ov-farm').classList.toggle('active', cfg.overrideMode === 'force_farm');

    const syncInput = (sel, val) => {
      const el = $(sel);
      if (el && document.activeElement !== el) el.value = String(val);
    };
    syncInput('#sel-evxp-rule', cfg.ruleMode || 'xp_gt_farm');
    syncInput('#inp-evxp-minxp', cfg.minXpPct ?? 20);
    syncInput('#inp-evxp-maxfarm', cfg.maxFarmPct ?? 0);
    syncInput('#sel-evxp-metric', cfg.xpMetric || 'trainer');
    if ($('#inp-evxp-maxfarm')) {
      $('#inp-evxp-maxfarm').disabled = cfg.ruleMode !== 'custom';
      $('#inp-evxp-maxfarm').style.opacity = cfg.ruleMode === 'custom' ? '1' : '0.55';
    }

    const catalog = Array.isArray(s.huntsCatalog) ? s.huntsCatalog : [];
    const bySlug = new Map(catalog.map((h) => [String(h.slug), h]));
    const nomeHunt = (slug) => {
      if (!slug) return '--';
      const h = bySlug.get(String(slug));
      return h ? `${h.nome} (${h.regiao || h.area} Nv ${h.nivel})` : slug;
    };

    if ($('#evxp-catalog-tag')) {
      $('#evxp-catalog-tag').textContent = catalog.length ? `${catalog.length} hunts · C2/C3/C4` : 'Configurar C2/C3/C4';
    }
    const dl = $('#evxp-hunts-list');
    if (dl && catalog.length !== evxpLastCatalogLen) {
      evxpLastCatalogLen = catalog.length;
      dl.innerHTML = catalog
        .filter((h) => h && h.slug)
        .slice(0, 800)
        .map((h) => `<option value="${escHtml(h.slug)}">${escHtml(h.nome)} (${escHtml(h.regiao || h.area)} · Nv ${h.nivel})</option>`)
        .join('');
    }

    const accHost = $('#evxp-accounts-list');
    if (accHost) {
      accHost.innerHTML = alts.map((a) => {
        const code = String(a.accountId || '').toUpperCase();
        const acCfg = cfg.accounts?.[a.accountId] || {};
        const hostTag = a.source === 'mini-pc' ? 'Mini' : (a.connected ? 'PC' : 'Off');
        const modePill = !acCfg.enabled
          ? '<span class="st-pill pendente">Ignorada</span>'
          : (a.swappedToXp || a.targetMode === 'xp'
            ? '<span class="st-pill concluido">Em XP</span>'
            : '<span class="st-pill atencao">No Farm</span>');
        const atualTxt = a.connected ? nomeHunt(a.currentHuntSlug) : 'Desconectada';
        const alvoXpTxt = a.xpHuntSlugResolved ? `XP: ${a.xpHuntSlugResolved}` : 'XP: auto';
        const padraoTxt = a.homeHuntSlug ? `Farm: ${a.homeHuntSlug}` : 'Farm: auto';
        return `
          <div class="event-row" style="font-size:11px;">
            <div style="flex:1; min-width:0;">
              <div><b>${code}</b> <span class="muted">(${hostTag}${a.level ? ` · Nv ${fmtNum(a.level)}` : ''})</span> · 🗺️ ${escHtml(atualTxt)}</div>
              <div class="muted">${escHtml(padraoTxt)} → ${escHtml(alvoXpTxt)}</div>
            </div>
            ${modePill}
          </div>
        `;
      }).join('');
    }

    const cfgHost = $('#evxp-acc-config-list');
    const editingInsideCfg = cfgHost && cfgHost.contains(document.activeElement);
    if (cfgHost && !editingInsideCfg) {
      cfgHost.innerHTML = alts.map((a) => {
        const id = a.accountId;
        const code = id.toUpperCase();
        const ac = cfg.accounts?.[id] || evXpMod.createDefaultAccountConfig();
        return `
          <div class="routine-acc-card" style="padding:7px 9px; gap:5px;">
            <div class="row between">
              <label class="chk">
                <input type="checkbox" class="evxp-acc-en" data-id="${id}" ${ac.enabled ? 'checked' : ''}>
                <b>${code}</b> <span class="muted">(${a.connected ? escHtml(a.nick || code) : 'offline'})</span>
              </label>
              <select class="evxp-acc-ov" data-id="${id}" style="font-size:11px; padding:2px 5px;">
                <option value="inherit" ${ac.override === 'inherit' ? 'selected' : ''}>Seguir regra</option>
                <option value="force_xp" ${ac.override === 'force_xp' ? 'selected' : ''}>Forçar XP</option>
                <option value="force_farm" ${ac.override === 'force_farm' ? 'selected' : ''}>Só Farm</option>
              </select>
            </div>
            <div class="row" style="gap:4px;">
              <span class="muted" style="width:52px;">Padrão:</span>
              <input type="text" class="evxp-acc-home" data-id="${id}" list="evxp-hunts-list" value="${escHtml(ac.homeHuntSlug || '')}" placeholder="auto (${escHtml(a.homeHuntSlug || 'atual')})" style="flex:1; font-size:11px;">
              <button type="button" class="sm ghost evxp-cap-home" data-id="${id}" title="Definir hunt atual como Farm Padrão">📌 Atual</button>
            </div>
            <div class="row" style="gap:4px;">
              <span class="muted" style="width:52px;">XP:</span>
              <select class="evxp-acc-xpmode" data-id="${id}" style="font-size:11px; padding:2px 5px;">
                <option value="auto" ${ac.xpHuntMode !== 'manual' ? 'selected' : ''}>Auto XP</option>
                <option value="manual" ${ac.xpHuntMode === 'manual' ? 'selected' : ''}>Manual</option>
              </select>
              <input type="text" class="evxp-acc-xpslug" data-id="${id}" list="evxp-hunts-list" value="${escHtml(ac.xpHuntSlug || '')}" placeholder="auto (${escHtml(a.xpHuntSlugResolved || 'melhor')})" style="flex:1; font-size:11px;" ${ac.xpHuntMode === 'manual' ? '' : 'disabled'}>
              <button type="button" class="sm ghost evxp-cap-xp" data-id="${id}" title="Definir hunt atual como Hunt de XP">📌 Atual</button>
            </div>
            <label class="chk" style="font-size:11px;">
              <input type="checkbox" class="evxp-acc-restore" data-id="${id}" ${ac.autoRestoreHome !== false ? 'checked' : ''}> Voltar automaticamente ao Farm Padrão quando evento acabar
            </label>
          </div>
        `;
      }).join('');

      const pushAccPatch = async (accId, patch) => {
        const res = await hub.eventXpAction({ action: 'update-config', accountId: accId, config: { accounts: { [accId]: patch } } });
        if (res?.state) { eventXpState = res.state; renderEventXpPanel(); }
      };
      cfgHost.querySelectorAll('.evxp-acc-en').forEach((el) => {
        el.onchange = () => pushAccPatch(el.dataset.id, { enabled: el.checked });
      });
      cfgHost.querySelectorAll('.evxp-acc-ov').forEach((el) => {
        el.onchange = async () => {
          const res = await hub.eventXpAction({ action: 'override', accountId: el.dataset.id, mode: el.value });
          if (res?.state) { eventXpState = res.state; renderEventXpPanel(); }
        };
      });
      cfgHost.querySelectorAll('.evxp-acc-home').forEach((el) => {
        el.onchange = () => pushAccPatch(el.dataset.id, { homeHuntSlug: el.value.trim() });
      });
      cfgHost.querySelectorAll('.evxp-acc-xpmode').forEach((el) => {
        el.onchange = () => pushAccPatch(el.dataset.id, { xpHuntMode: el.value });
      });
      cfgHost.querySelectorAll('.evxp-acc-xpslug').forEach((el) => {
        el.onchange = () => pushAccPatch(el.dataset.id, { xpHuntMode: 'manual', xpHuntSlug: el.value.trim() });
      });
      cfgHost.querySelectorAll('.evxp-acc-restore').forEach((el) => {
        el.onchange = () => pushAccPatch(el.dataset.id, { autoRestoreHome: el.checked });
      });
      cfgHost.querySelectorAll('.evxp-cap-home').forEach((el) => {
        el.onclick = async () => {
          const res = await hub.eventXpAction({ action: 'capture-home', accountId: el.dataset.id });
          if (res?.state) { eventXpState = res.state; renderEventXpPanel(); }
        };
      });
      cfgHost.querySelectorAll('.evxp-cap-xp').forEach((el) => {
        el.onclick = async () => {
          const res = await hub.eventXpAction({ action: 'capture-xp', accountId: el.dataset.id });
          if (res?.state) { eventXpState = res.state; renderEventXpPanel(); }
        };
      });
    }

    const logHost = $('#evxp-log-list');
    if (logHost) {
      const logs = Array.isArray(s.log) ? s.log : [];
      logHost.innerHTML = logs.length
        ? logs.slice(0, 8).map((l) => `<div class="event-row" style="font-size:11px;"><span>${escHtml(l.text)}</span><span class="muted">${escHtml(l.hora)}</span></div>`).join('')
        : '<div class="muted">Nenhuma troca automática registrada ainda.</div>';
    }
  }

  function statusPillHtml(st, customLabel) {
    const norm = rtMod?.normalizarStatus ? rtMod.normalizarStatus(st) : (st || 'pendente');
    const lbl = customLabel || rtMod?.STATUS_LABELS?.[norm] || norm;
    return `<span class="st-pill ${escHtml(norm)}">${escHtml(lbl)}</span>`;
  }

  function applyLowPowerUi(enabled) {
    const next = !!enabled;
    const changed = next !== lowPowerMode;
    lowPowerMode = next;
    document.body.classList.toggle('low-power', lowPowerMode);
    const btn = $('#btn-low-power');
    if (btn) {
      btn.classList.toggle('active', lowPowerMode);
      btn.textContent = lowPowerMode ? 'Jogo ON' : 'Modo Jogo';
    }
    const exitBtn = $('#btn-exit-low-power');
    if (exitBtn) exitBtn.style.display = lowPowerMode ? 'inline-flex' : 'none';

    if (changed) {
      // No modo jogo, pausa scan periódico do Radar para poupar CPU/rede e restaura ao voltar ao normal
      const chkAuto = $('#chk-radar-auto');
      if (lowPowerMode) {
        if (chkAuto && chkAuto.checked) {
          wasRadarAutoBeforeLowPower = true;
          chkAuto.checked = false;
          restartRadarTimer();
        }
      } else if (wasRadarAutoBeforeLowPower && chkAuto && !chkAuto.checked) {
        wasRadarAutoBeforeLowPower = false;
        chkAuto.checked = true;
        restartRadarTimer();
      }
      restartMetricsAndMiniTimers();
    }
  }

  function restartMetricsAndMiniTimers() {
    const intervalMs = lowPowerMode ? 15000 : 5000;
    if (metricsTimer) clearInterval(metricsTimer);
    metricsTimer = setInterval(async () => {
      if (document.hidden) return;
      const m = await hub.getMetrics();
      const modeTag = lowPowerMode ? ' · Leve' : '';
      $('#pill-metrics').textContent = `RAM: ${fmtNum(m.ramMb)} MB · CPU: ${m.cpuPct}%${modeTag}`;
      if (isTabActive('farm')) renderFarmPanel();
      if (!lowPowerMode) updateDecayBanner();
      if (isTabActive('autosell')) renderAutoSellPanel();
    }, intervalMs);
    if (miniPollTimer) {
      clearInterval(miniPollTimer);
      miniPollTimer = setInterval(() => {
        if (document.hidden) return;
        if (isTabActive('minipc')) refreshMiniState(false);
      }, lowPowerMode ? 15000 : 8000);
    }
  }

  let prioAlertsDelegated = false;
  function renderPriorityAlertsBar() {
    const bar = $('#priority-alerts-bar');
    if (!bar) return;
    if (!prioAlertsDelegated) {
      prioAlertsDelegated = true;
      bar.addEventListener('click', (ev) => {
        const el = ev.target.closest('.prio-alert-item[data-jump]');
        if (el) switchTab(el.dataset.jump || 'rotina');
      });
    }
    const alerts = (routinesState?.alerts || []).filter((a) => a.status === 'falha' || a.status === 'atencao');
    if (!alerts.length) {
      if (bar.style.display !== 'none') bar.style.display = 'none';
      setHtmlIfChanged(bar, '');
      return;
    }
    if (bar.style.display !== 'flex') bar.style.display = 'flex';
    const html = alerts.slice(0, 2).map((a) => `
      <div class="prio-alert-item ${escHtml(a.status)}" data-jump="${escHtml(a.jumpTab || (/twitch|kick/i.test(a.scope) ? 'bonus' : 'rotina'))}">
        <span><b>${escHtml(a.scope)}</b> · ${escHtml(a.text)}</span>
        ${statusPillHtml(a.status)}
      </div>
    `).join('');
    setHtmlIfChanged(bar, html);
  }

  function renderHeadlessPartyXpAndPvp() {
    if (currentVideoMode !== 'headless') return;
    const accView = (routinesState?.accounts || []).find((a) => a.id === activeAccountId);
    const listEl = $('#hl-party-xp-list');
    const subEl = $('#hl-party-xp-sub');
    if (listEl && subEl) {
      const party = Array.isArray(accView?.partyProgress) ? accView.partyProgress : [];
      if (!party.length) {
        subEl.textContent = accView?.connected ? 'Sincronizando equipe...' : 'Conta desconectada';
        setHtmlIfChanged(listEl, '<div class="muted" style="grid-column:1/-1;">Conecte a conta para acompanhar a XP de cada Pokémon.</div>');
      } else {
        subEl.textContent = `${party.length} Pokémon na equipe (${activeAccountId.toUpperCase()})`;
        setHtmlIfChanged(listEl, party.map((pk) => {
          const pctVal = Number(pk.pct ?? pk.pctNivel ?? 0) || 0;
          const xpHTxt = pk.xpH != null ? `${fmtCompact(pk.xpH)}/h` : (pk.xpGanho > 0 ? `+${fmtCompact(pk.xpGanho)}` : '--');
          const etaTxt = pk.etaMs != null ? ` · ETA ${fmtDuracao(pk.etaMs)}` : '';
          return `
            <div class="hl-poke-item${pk.active ? ' active' : ''}">
              <div class="row between">
                <span>${pk.shiny ? '✨ ' : ''}<b>${escHtml(pk.nome)}</b>${pk.active ? ' <span class="badge on">Ativo</span>' : ''}</span>
                <span class="muted">Nv <b>${fmtNum(pk.level)}</b></span>
              </div>
              <div class="hl-poke-bar"><div class="hl-poke-fill" style="width:${pctVal}%;"></div></div>
              <div class="row between" style="font-size:10px; color:var(--muted);">
                <span>${pctVal.toFixed(1)}% (${fmtCompact(pk.dentro || 0)}/${fmtCompact(pk.faixa || 0)})</span>
                <span>${xpHTxt}${etaTxt}</span>
              </div>
            </div>
          `;
        }).join(''));
      }
    }

    const pvp = routinesState?.pvpMonitor || null;
    const hlPvpTxt = $('#hl-pvp-monitor-txt');
    if (hlPvpTxt) {
      if (pvp && pvp.posicao != null) {
        const dPos = pvp.deltaPos;
        const dPosStr = dPos ? ` (${dPos > 0 ? '+' : ''}${dPos})` : '';
        const dPr = pvp.deltaPontos;
        const dPrStr = dPr ? ` (${dPr > 0 ? '+' : ''}${dPr})` : '';
        const wrStr = pvp.winrate != null ? `${(pvp.winrate * 100).toFixed(1)}%` : '--';
        hlPvpTxt.innerHTML = `<b>#${fmtNum(pvp.posicao)}${escHtml(dPosStr)}</b> · ${fmtNum(pvp.pontos)} PR${escHtml(dPrStr)} · WR ${wrStr}${pvp.emFila ? ' · <span class="st-pill concluido">Na fila</span>' : ''}`;
      } else {
        hlPvpTxt.textContent = pvp?.error || 'Aguardando ranking PvP...';
      }
    }

    const monSum = $('#pvp-mon-summary');
    const monMatches = $('#pvp-mon-matches');
    const monPill = $('#pvp-mon-queue-pill');
    if (monSum && monMatches && monPill) {
      if (pvp && pvp.posicao != null) {
        monPill.className = 'st-pill ' + (pvp.emFila ? 'concluido' : 'pendente');
        monPill.textContent = pvp.emFila ? 'Na fila PvP' : (pvp.tierNome || 'Ao vivo');
        const dPos = pvp.deltaPos;
        const dPosHtml = dPos ? ` <span class="${dPos > 0 ? 'pos' : 'neg'}">(${dPos > 0 ? '+' : ''}${dPos} pos)</span>` : '';
        const dPr = pvp.deltaPontos;
        const dPrHtml = dPr ? ` <span class="${dPr > 0 ? 'pos' : 'neg'}">(${dPr > 0 ? '+' : ''}${dPr})</span>` : '';
        const wrStr = pvp.winrate != null ? `${(pvp.winrate * 100).toFixed(1)}%` : '--';
        const sessTxt = pvp.sessaoV != null || pvp.sessaoD != null ? `${pvp.sessaoV || 0}V / ${pvp.sessaoD || 0}D` : '--';
        const updTxt = pvp.updatedAt ? new Date(pvp.updatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '--';
        monSum.innerHTML = `
          <div class="stat-box" style="margin-top:0;">
            <div class="stat-mini"><b>#${fmtNum(pvp.posicao)}</b><span>Ranking${dPosHtml}</span></div>
            <div class="stat-mini"><b>${fmtNum(pvp.pontos)}</b><span>PR${dPrHtml}</span></div>
            <div class="stat-mini"><b>${wrStr}</b><span>Sessão: ${sessTxt}</span></div>
          </div>
          <div class="autosell-meta" style="margin-top:5px;">
            ${escHtml(pvp.nick)} · ${fmtNum(pvp.vitorias)}V / ${fmtNum(pvp.derrotas)}D · Atualizado ${updTxt} (${escHtml(pvp.source || 'tracker')})
          </div>
        `;
        const hist = Array.isArray(pvp.ultimasPartidas) ? pvp.ultimasPartidas : [];
        monMatches.innerHTML = hist.length
          ? hist.slice(0, 5).map((m) => `
              <div class="match-row ${m.venci ? 'win' : 'loss'}">
                <div class="row between">
                  <span><b>${m.venci ? 'Vitória' : 'Derrota'}</b> vs ${escHtml(m.oponente)}</span>
                  <span class="${m.delta >= 0 ? 'pos' : 'neg'}">${m.delta >= 0 ? '+' : ''}${m.delta} PR</span>
                </div>
              </div>
            `).join('')
          : '<div class="muted">Sem partidas recentes registradas ainda.</div>';
      } else {
        monPill.className = 'st-pill pendente';
        monPill.textContent = 'Aguardando';
        monSum.textContent = pvp?.error || 'Clique em Atualizar para consultar seu ranking PvP.';
        monMatches.innerHTML = '';
      }
    }
  }

  function renderOutlandDropsPanel() {
    const host = $('#outland-drops-list');
    const cntEl = $('#outland-drops-count');
    const hlBox = $('#hl-outland-drops');
    const drops = routinesState?.drops || { recent: [], totalsByAccount: {} };

    const isRareMatch = (it) => {
      if (!it) return false;
      if (it.isRareOutlandLoot === true) return true;
      if (rtMod?.ehItemLootOutland) {
        return rtMod.ehItemLootOutland({ itemId: it.itemId, nome: it.nome });
      }
      return false;
    };

    const flatGrouped = [];
    for (const [accId, map] of Object.entries(drops.totalsByAccount || {})) {
      for (const item of Object.values(map || {})) {
        if (!item) continue;
        if (dropsScope === 'outland' && !isRareMatch(item)) continue;
        flatGrouped.push(item);
      }
    }
    flatGrouped.sort((a, b) => (b.lastDropAt || 0) - (a.lastDropAt || 0) || (b.qtdSessao || 0) - (a.qtdSessao || 0) || (b.qtdInventario || 0) - (a.qtdInventario || 0));

    const recentFiltered = (drops.recent || []).filter((d) => dropsScope !== 'outland' || isRareMatch(d));
    const displayCount = dropsMode === 'recent' ? recentFiltered.length : flatGrouped.length;
    if (cntEl) cntEl.textContent = `${displayCount} item(ns)`;

    if (hlBox) {
      const outlandRecent = (drops.recent || []).filter((d) => isRareMatch(d)).slice(0, 4);
      const rareGrouped = flatGrouped.filter((d) => isRareMatch(d));
      if (outlandRecent.length || rareGrouped.length) {
        hlBox.style.display = 'flex';
        const rows = outlandRecent.length
          ? outlandRecent.map((d) => `<div class="row between"><span><b>${escHtml(String(d.accountId || '').toUpperCase())}</b> · ${escHtml(d.nome)}</span><span class="st-pill concluido">+${d.qtd} · Coletado</span></div>`).join('')
          : rareGrouped.slice(0, 4).map((d) => `<div class="row between"><span><b>${escHtml(String(d.accountId || '').toUpperCase())}</b> · ${escHtml(d.nome)}</span><span class="muted">Qtd: ${fmtNum(d.qtdInventario ?? d.qtdSessao)}</span></div>`).join('');
        hlBox.innerHTML = `<div class="row between"><b>Drops Outland · Chave / Bike / Frags</b><span class="muted">${rareGrouped.length} itens</span></div>${rows}`;
      } else {
        hlBox.style.display = 'none';
      }
    }

    if (!host) return;
    const estadoColetaBadge = (st) => {
      if (st === 'coletado') return '<span class="st-pill concluido">Coletado</span>';
      if (st === 'em_estoque') return '<span class="st-pill pendente">Em estoque</span>';
      return '<span class="st-pill atencao">Pendente</span>';
    };

    if (dropsMode === 'recent') {
      if (!recentFiltered.length) {
        host.innerHTML = '<div class="muted">Nenhum drop registrado nesta sessão ainda para o filtro selecionado.</div>';
        return;
      }
      host.innerHTML = recentFiltered.slice(0, 35).map((d) => {
        const hora = d.ts ? new Date(d.ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
        return `
          <div class="drop-row">
            <div>
              <div><span class="badge outland">${escHtml(String(d.accountId || '').toUpperCase())}</span> <b>${escHtml(d.nome)}</b></div>
              <div class="autosell-meta">${d.zone ? `Zona: ${escHtml(d.zone)} · ` : ''}${hora}${d.qtdInventario != null ? ` · Mochila: ${fmtNum(d.qtdInventario)}` : ''}</div>
            </div>
            <div class="row">
              <b>+${fmtNum(d.qtd)}</b>
              ${estadoColetaBadge(d.estadoColeta)}
            </div>
          </div>
        `;
      }).join('');
      return;
    }

    if (!flatGrouped.length) {
      host.innerHTML = '<div class="muted">Nenhum item Outland sincronizado ainda. Conecte C2/C3 (aqui ou no Mini-PC via LAN) para ver itens dropados e estoque.</div>';
      return;
    }
    host.innerHTML = flatGrouped.slice(0, 45).map((it) => {
      const qtdTxt = it.qtdSessao > 0
        ? `+${fmtNum(it.qtdSessao)} sessão${it.qtdInventario != null ? ` · ${fmtNum(it.qtdInventario)} total` : ''}`
        : `${fmtNum(it.qtdInventario ?? 0)} na mochila`;
      return `
        <div class="drop-row">
          <div>
            <div><span class="badge outland">${escHtml(String(it.accountId || '').toUpperCase())}</span> <b>${escHtml(it.nome)}</b></div>
            <div class="autosell-meta">${escHtml(it.accountLabel || '')}${it.zone ? ` · ${escHtml(it.zone)}` : ''}</div>
          </div>
          <div class="row">
            <span class="muted">${qtdTxt}</span>
            ${estadoColetaBadge(it.estadoColeta)}
          </div>
        </div>
      `;
    }).join('');
  }

  function renderRoutinesPanel() {
    const host = $('#routines-accounts-list');
    const st = routinesState || {};
    const cfg = st.settings || {};
    if ($('#inp-vip-warn-hours') && document.activeElement !== $('#inp-vip-warn-hours')) {
      $('#inp-vip-warn-hours').value = String(cfg.vipWarnHours ?? 48);
    }
    if ($('#inp-min-potions') && document.activeElement !== $('#inp-min-potions')) {
      $('#inp-min-potions').value = String(cfg.minPotions ?? 30);
    }
    if ($('#inp-min-revives') && document.activeElement !== $('#inp-min-revives')) {
      $('#inp-min-revives').value = String(cfg.minRevives ?? 15);
    }
    if ($('#chk-auto-claim-pass')) {
      $('#chk-auto-claim-pass').checked = cfg.autoClaimBattlePass !== false;
    }

    if (!host) return;
    const accs = Array.isArray(st.accounts) ? st.accounts : [];
    if (!accs.length) {
      host.innerHTML = '<div class="card muted">Aguardando dados das contas...</div>';
      return;
    }

    host.innerHTML = accs.map((a) => {
      const code = escHtml(String(a.id || '').toUpperCase());
      const hostTag = a.source === 'mini-pc' ? 'Mini-PC' : (a.connected ? 'PC' : 'Offline');
      const bp = a.battlePass || { status: 'pendente', detalhe: '--' };
      const vt = a.idleHubVote || { status: 'pendente', detalhe: '--' };
      const pt = a.potions || { status: 'pendente', detalhe: '--' };
      const vp = a.vip || { status: 'pendente', detalhe: '--' };

      const autoPotTag = pt.autoPotion === true ? 'Poção ON' : (pt.autoPotion === false ? 'Poção OFF' : 'Poção --');
      const autoRevTag = pt.autoRevive === true ? 'Revive ON' : (pt.autoRevive === false ? 'Revive OFF' : 'Revive --');
      const hpTag = pt.hpLimiar != null ? ` · HP ${pt.hpLimiar}%` : '';

      const fixAutoBtns = a.connected && a.wsReady
        ? [
            pt.autoRevive === false ? `<button class="sm primary" data-fix-auto="${code.toLowerCase()}" data-field="autoRevive">Ligar Revive</button>` : '',
            pt.autoPotion === false ? `<button class="sm" data-fix-auto="${code.toLowerCase()}" data-field="autoPotion">Ligar Poção</button>` : '',
          ].filter(Boolean).join('')
        : '';

      return `
        <div class="routine-acc-card">
          <div class="row between">
            <span><b>${code}</b> · ${escHtml(a.nick || a.label)} <span class="badge">${hostTag}</span></span>
            <span class="muted">${a.connected ? `Nv ${fmtNum(a.level)}` : 'Desconectada'}</span>
          </div>

          <div class="routine-row">
            <div class="routine-row-main">
              <div><b>Passe de Batalha</b> ${statusPillHtml(bp.status)}</div>
              <div class="autosell-meta">${escHtml(bp.detalhe || '')}</div>
            </div>
            <button class="sm ${bp.podeResgatar ? 'primary' : 'ghost'}" data-claim-pass="${escHtml(a.id)}" ${!a.connected ? 'disabled' : ''}>Resgatar</button>
          </div>

          <div class="routine-row">
            <div class="routine-row-main">
              <div><b>Voto IdleHub</b> ${statusPillHtml(vt.status)}</div>
              <div class="autosell-meta">${escHtml(vt.detalhe || '')}${vt.votos ? ` · ${vt.votos} votos (${escHtml(vt.progressoPar)})` : ''}</div>
            </div>
            <div class="row">
              <button class="sm ghost" data-check-vote="${escHtml(a.id)}" ${!a.connected ? 'disabled' : ''}>Checar</button>
              <button class="sm ${vt.podeVotar ? 'cyan' : 'ghost'}" data-open-vote="${escHtml(a.id)}" ${!a.connected ? 'disabled' : ''}>Votar</button>
            </div>
          </div>

          <div class="routine-row">
            <div class="routine-row-main">
              <div><b>Poções &amp; Auto-Revive</b> ${statusPillHtml(pt.status)}</div>
              <div class="autosell-meta">
                Poções: <b>${fmtNum(pt.potionsSelectedQty || 0)}</b> (${autoPotTag}) · Revives: <b>${fmtNum(pt.revivesSelectedQty || 0)}</b> (${autoRevTag})${hpTag}
              </div>
              ${pt.alertas?.length ? `<div class="autosell-meta" style="color:#fdba74;">${escHtml(pt.alertas.join(' · '))}</div>` : ''}
            </div>
            ${fixAutoBtns ? `<div class="row">${fixAutoBtns}</div>` : ''}
          </div>

          <div class="routine-row">
            <div class="routine-row-main">
              <div><b>VIP</b> ${statusPillHtml(vp.status)}</div>
              <div class="autosell-meta">${escHtml(vp.detalhe || '')}</div>
            </div>
            ${vp.vipAte && !vp.permanente && vp.ativo ? `<span class="badge">${escHtml(a.vipShort || '')}</span>` : ''}
          </div>
        </div>
      `;
    }).join('');

    host.querySelectorAll('[data-claim-pass]').forEach((btn) => {
      btn.onclick = () => hub.runRoutineAction({ action: 'claim-battle-pass', accountId: btn.dataset.claimPass });
    });
    host.querySelectorAll('[data-check-vote]').forEach((btn) => {
      btn.onclick = () => hub.runRoutineAction({ action: 'check-idlehub-vote', accountId: btn.dataset.checkVote });
    });
    host.querySelectorAll('[data-open-vote]').forEach((btn) => {
      btn.onclick = async () => {
        const r = await hub.runRoutineAction({ action: 'open-idlehub-vote', accountId: btn.dataset.openVote });
        if (!r?.ok && r?.error) {
          addFarmEvent('info', r.error, btn.dataset.openVote);
        }
      };
    });
    host.querySelectorAll('[data-fix-auto]').forEach((btn) => {
      btn.onclick = () => hub.runRoutineAction({
        action: 'set-automation',
        accountId: btn.dataset.fixAuto,
        patch: { [btn.dataset.field]: true },
      });
    });
  }

  function renderBonusPanel() {
    const st = bonusState || {};
    const tw = st.twitch || { accounts: {} };
    const kk = st.kick || {};

    if ($('#chk-auto-redeem-twitch')) $('#chk-auto-redeem-twitch').checked = st.autoRedeemTwitch !== false;
    if ($('#chk-auto-redeem-kick')) $('#chk-auto-redeem-kick').checked = !!st.autoRedeemKickC1;

    const prefs = st.bonusPrefs || { twitchBonuses: [], secretLureOnlyC1: true, kickBonuses: [] };
    const twSet = new Set(prefs.twitchBonuses || []);
    const kkSet = new Set(prefs.kickBonuses || []);

    if ($('#twitch-prefs-summary')) $('#twitch-prefs-summary').textContent = `${twSet.size} selecionado(s)`;
    if ($('#kick-prefs-summary')) $('#kick-prefs-summary').textContent = `${kkSet.size} selecionado(s)`;
    if ($('#chk-lure-only-c1')) $('#chk-lure-only-c1').checked = prefs.secretLureOnlyC1 !== false;

    const twBox = $('#twitch-bonus-checkboxes');
    const twCat = Array.isArray(st.twitchCatalog) ? st.twitchCatalog : [];
    if (twBox && twCat.length) {
      twBox.innerHTML = twCat.map((item) => `
        <label class="chk">
          <input type="checkbox" data-tw-bonus="${escHtml(item.id)}" ${twSet.has(item.id) ? 'checked' : ''}>
          <span>${escHtml(item.nome)} <span class="muted">(${fmtNum(item.custo)} pts)</span></span>
        </label>
      `).join('');
      twBox.querySelectorAll('[data-tw-bonus]').forEach((cb) => {
        cb.onchange = () => {
          const selected = [...twBox.querySelectorAll('[data-tw-bonus]:checked')].map((el) => el.dataset.twBonus);
          hub.runBonusAction({ action: 'update-bonus-prefs', bonusPrefs: { twitchBonuses: selected } });
        };
      });
    }

    const kkBox = $('#kick-bonus-checkboxes');
    const kkCat = Array.isArray(st.kickCatalog) ? st.kickCatalog : [];
    if (kkBox && kkCat.length) {
      kkBox.innerHTML = kkCat.map((item) => `
        <label class="chk">
          <input type="checkbox" data-kk-bonus="${escHtml(item.id)}" ${kkSet.has(item.id) ? 'checked' : ''}>
          <span>${escHtml(item.nome)}</span>
        </label>
      `).join('');
      kkBox.querySelectorAll('[data-kk-bonus]').forEach((cb) => {
        cb.onchange = () => {
          const selected = [...kkBox.querySelectorAll('[data-kk-bonus]:checked')].map((el) => el.dataset.kkBonus);
          hub.runBonusAction({ action: 'update-bonus-prefs', bonusPrefs: { kickBonuses: selected } });
        };
      });
    }

    const manCh = Array.isArray(st.kickManualChannels) ? st.kickManualChannels : ['', ''];
    if ($('#inp-kick-ch1') && document.activeElement !== $('#inp-kick-ch1')) $('#inp-kick-ch1').value = manCh[0] || '';
    if ($('#inp-kick-ch2') && document.activeElement !== $('#inp-kick-ch2')) $('#inp-kick-ch2').value = manCh[1] || '';

    const kickBadge = $('#kick-scope-badge');
    if (kickBadge) {
      kickBadge.textContent = `Integrado · ${kk.activeCount || 0}/${kk.maxLives || 2}`;
    }

    const twPill = $('#twitch-global-pill');
    if (twPill) {
      if (tw.redeeming) {
        twPill.className = 'st-pill pendente';
        twPill.textContent = 'Resgatando...';
      } else if (tw.checking) {
        twPill.className = 'st-pill pendente';
        twPill.textContent = 'Consultando...';
      } else if (tw.error) {
        twPill.className = 'st-pill falha';
        twPill.textContent = 'Erro';
      } else if (tw.lastCheckAt) {
        twPill.className = 'st-pill concluido';
        twPill.textContent = 'Sincronizado';
      }
    }

    const twHost = $('#twitch-accounts-list');
    if (twHost) {
      const entries = ['c1', 'c2', 'c3', 'c4'].map((id) => tw.accounts?.[id]).filter(Boolean);
      if (tw.error) {
        twHost.innerHTML = `<div class="verdict-box" style="color:#fda4af;">${escHtml(tw.error)}</div>`;
      } else if (!entries.length) {
        twHost.innerHTML = '<div class="muted">Clique em "Consultar Saldos" para carregar as 4 contas da Twitch (tokens-contas.json).</div>';
      } else {
        twHost.innerHTML = entries.map((a) => {
          const ng = a.nextGoal;
          const nextTxt = ng
            ? `Acumulando #${ng.canal}: ${fmtNum(ng.saldo)}/${fmtNum(ng.targetCost)} pts (faltam ${fmtNum(ng.missing)} p/ ${ng.targetName})${ng.aoVivo ? ' 🔴' : ''}`
            : 'Sem saldo para recompensas PokéIdle ativas no momento.';
          const chTxt = a.eligibleChannels?.length
            ? a.eligibleChannels.slice(0, 3).map((c) => `#${c.canal}: ${fmtNum(c.saldo)} pts${c.aoVivo ? ' (LIVE)' : ''}`).join(' · ')
            : (a.error || nextTxt);
          return `
            <div class="bonus-row">
              <div>
                <div><b>${escHtml(a.accountId.toUpperCase())}</b> ${a.login ? `@${escHtml(a.login)}` : ''} ${statusPillHtml(a.status)}</div>
                <div class="autosell-meta">${escHtml(chTxt)}</div>
              </div>
              <button class="sm ${a.eligibleChannels?.length ? 'primary' : 'ghost'}" data-tw-redeem="${escHtml(a.accountId)}" ${tw.redeeming ? 'disabled' : ''}>Resgatar</button>
            </div>
          `;
        }).join('');
        twHost.querySelectorAll('[data-tw-redeem]').forEach((btn) => {
          btn.onclick = () => hub.runBonusAction({ action: 'redeem-twitch', accountId: btn.dataset.twRedeem });
        });
      }
    }

    const slotsHost = $('#kick-slots-list');
    if (slotsHost) {
      const slots = Array.isArray(kk.slots) ? kk.slots : [];
      slotsHost.innerHTML = slots.map((s) => {
        const labelCh = s.channelSlug ? `#${escHtml(s.channelSlug)}` : (s.active ? 'kick.com (Login)' : 'Parado');
        const modeTxt = !s.active ? 'Desligado' : (s.visible ? 'Visível no Deck' : '2º plano (mudo)');
        const liveTag = !s.active
          ? ''
          : (s.isLive === true
            ? ' · <span style="color:#4ade80;font-weight:700;">🔴 AO VIVO</span>'
            : (s.isLive === false ? ' · <span style="color:#f87171;font-weight:700;">⚪ OFFLINE</span>' : ''));
        const playTag = !s.active
          ? ''
          : (s.videoPlaying === true ? ' · ▶ Tocando' : (s.videoPlaying === false ? ' · ⏸ Pausado' : ''));
        const ptsTxt = s.points != null ? ` · <b>${fmtNum(s.points)} pts</b>` : '';
        const gainTxt = s.active && s.lastPointsGainAt > 0
          ? ` · +pts há ${rtMod.formatarDuracaoCurta(Math.max(0, Date.now() - s.lastPointsGainAt))}`
          : '';
        return `
          <div class="bonus-row">
            <div>
              <div><b>Live ${s.index + 1}</b> · ${labelCh}${ptsTxt}${liveTag} ${statusPillHtml(s.active ? s.status : 'pendente')}</div>
              <div class="autosell-meta">${modeTxt}${playTag}${gainTxt}${s.error ? ` · ${escHtml(s.error)}` : ''}</div>
            </div>
            <div class="row">
              ${s.active ? `<button class="sm ${s.visible ? 'primary' : 'cyan'}" data-kick-view="${s.index}">${s.visible ? 'Ocultar' : 'Ver'}</button>` : ''}
              ${s.active ? `<button class="sm ghost" data-kick-rotate="${s.index}" title="Trocar para outro parceiro ao vivo">🔄</button>` : ''}
              ${s.active ? `<button class="sm ghost" data-kick-stop="${s.index}" title="Parar Live ${s.index + 1}">✕</button>` : ''}
            </div>
          </div>
        `;
      }).join('');
      slotsHost.querySelectorAll('[data-kick-view]').forEach((btn) => {
        btn.onclick = () => hub.runBonusAction({ action: 'toggle-kick-view', slotIndex: Number(btn.dataset.kickView) });
      });
      slotsHost.querySelectorAll('[data-kick-rotate]').forEach((btn) => {
        btn.onclick = () => hub.runBonusAction({ action: 'rotate-kick-slot', slotIndex: Number(btn.dataset.kickRotate) });
      });
      slotsHost.querySelectorAll('[data-kick-stop]').forEach((btn) => {
        btn.onclick = () => hub.runBonusAction({ action: 'close-kick-c1', slotIndex: Number(btn.dataset.kickStop) });
      });
    }

    const kickBox = $('#kick-c1-box');
    if (kickBox) {
      const liveList = Array.isArray(kk.liveChannels) ? kk.liveChannels : [];
      const liveTxt = liveList.length
        ? liveList.slice(0, 8).map((c) => c.nome || c.slug).join(', ')
        : 'Sondando parceiros Kick ao vivo automaticamente...';
      const srcTag = kk.partnerSource ? ` (${escHtml(kk.partnerSource)})` : '';
      const bonusActive = Object.entries(kk.gameBonus || {})
        .filter(([, ate]) => Number(ate) > Date.now())
        .map(([k, ate]) => `${k} (${rtMod.formatarDuracaoCurta(Number(ate) - Date.now())})`);
      kickBox.innerHTML = `
        <div class="row between" style="margin-bottom:4px;">
          <span><b>C1 · Kick</b> ${kk.gameLogin ? `(@${escHtml(kk.gameLogin)})` : '(auto-descoberta ativa)'}</span>
          ${statusPillHtml(kk.status || 'pendente')}
        </div>
        <div class="autosell-meta">Parceiros ao vivo${srcTag}: ${escHtml(liveTxt)}</div>
        ${bonusActive.length
          ? `<div class="autosell-meta" style="color:#6ee7b7;">Bônus ativos em C1: ${escHtml(bonusActive.join(' · '))}</div>`
          : '<div class="autosell-meta" style="color:#fbbf24;">Nenhum bônus Kick ativo em C1 agora — assim que bater 200 pts em qualquer parceiro, o resgate dispara automático.</div>'}
        ${kk.error ? `<div class="autosell-meta" style="color:#fdba74; margin-top:3px;">${escHtml(kk.error)}</div>` : ''}
        <div class="autosell-meta" style="margin-top:3px;">Dica: clique em <b>Ver</b> numa live para conferir login/Cloudflare 1x e depois <b>Ocultar</b>. Use <b>🔄</b> para trocar de streamer.</div>
      `;
    }

    const ledHost = $('#bonus-ledger-list');
    if (ledHost) {
      const ledger = Array.isArray(st.ledger) ? st.ledger : [];
      if (!ledger.length) {
        ledHost.innerHTML = '<div class="muted">Nenhum resgate registrado ainda. Conta, plataforma, bônus, estado e erros aparecem separados aqui.</div>';
      } else {
        ledHost.innerHTML = ledger.slice(0, 30).map((r) => {
          const hora = r.ts ? new Date(r.ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
          const platLabel = String(r.platform || '').toUpperCase();
          return `
            <div class="bonus-row">
              <div>
                <div>
                  <span class="badge">${escHtml(String(r.accountId || '').toUpperCase())}</span>
                  <span class="badge ${r.platform === 'kick' ? 'pas' : 'mega'}">${escHtml(platLabel)}</span>
                  <b>${escHtml(r.bonusName || r.bonusId)}</b>
                </div>
                <div class="autosell-meta">
                  Canal: #${escHtml(r.channel || '--')}${r.cost ? ` · ${fmtNum(r.cost)} pts` : ''} · ${hora}
                  ${r.error ? `<div style="color:#fda4af;">Erro: ${escHtml(r.error)}</div>` : ''}
                </div>
              </div>
              ${statusPillHtml(r.status)}
            </div>
          `;
        }).join('');
      }
    }
  }

  // ── Controle LAN do Mini-PC Debian (Transferência e Print Sem RustDesk) ────
  let miniRemoteState = null;
  let miniPollTimer = null;
  let miniPeekAccId = null;

  function getMiniCreds() {
    return {
      endpoint: String($('#inp-mini-endpoint')?.value || config.miniEndpoint || '').trim(),
      token: String($('#inp-mini-token')?.value || config.miniToken || '').trim(),
    };
  }

  function stopMiniPolling() {
    if (miniPollTimer) clearInterval(miniPollTimer);
    miniPollTimer = null;
    miniRemoteState = null;
    miniAutoSellState = null;
    miniAutoSellSyncedOnConnect = false;
    const badge = $('#mini-conn-badge');
    const disBtn = $('#btn-mini-disconnect');
    if (badge) { badge.textContent = 'Desconectado'; badge.style.borderColor = '#442c3f'; }
    if (disBtn) disBtn.style.display = 'none';
    renderMiniPcPanel();
    renderAutoSellPanel();
  }

  async function refreshMiniState(saveOnOk = false) {
    const { endpoint, token } = getMiniCreds();
    if (!endpoint || !token) {
      $('#mini-conn-msg').textContent = 'Preencha IP:Porta e Token do Mini-PC.';
      return false;
    }
    const r = await hub.lanCall({ endpoint, token, route: '/api/state', method: 'GET' });
    if (!r?.ok) {
      $('#mini-conn-badge').textContent = 'Offline';
      $('#mini-conn-badge').style.borderColor = '#9e3545';
      $('#mini-conn-msg').textContent = `Erro LAN: ${r?.error || 'sem resposta'}`;
      return false;
    }
    miniRemoteState = r;
    if (saveOnOk) {
      config.miniEndpoint = endpoint;
      config.miniToken = token;
      saveConfig();
    }
    $('#mini-conn-badge').textContent = `Online (${r.mode === 'mini' ? 'Mini' : 'Full'})`;
    $('#mini-conn-badge').style.borderColor = '#26734a';
    $('#btn-mini-disconnect').style.display = 'inline-flex';
    const cpuTxt = r.sysCpuPct != null ? `${r.sysCpuPct}%` : `${r.cpuPct}%`;
    const tempTxt = r.tempC != null ? ` · 🌡️ ${r.tempC}°C` : '';
    const osRamTxt = r.sysRamUsedMb != null ? ` · RAM OS: ${fmtNum(r.sysRamUsedMb)}/${fmtNum(r.sysRamTotalMb)} MB` : '';
    $('#mini-sys-metrics').textContent = `Mini-PC CPU: ${cpuTxt}${tempTxt}${osRamTxt} · Hub: ${fmtNum(r.ramMb)} MB (${escapeHost(r.hostname)})`;
    $('#mini-conn-msg').textContent = 'Conectado pela rede local — contas e Auto-Venda sincronizados automaticamente.';
    renderMiniPcPanel();
    updateRemoteMobileUrlDisplay();
    if (!miniAutoSellSyncedOnConnect || isTabActive('autosell') || isTabActive('minipc')) {
      syncAutoSellWithMiniLan(!miniAutoSellSyncedOnConnect).then(() => {
        miniAutoSellSyncedOnConnect = true;
      }).catch(() => {});
    }
    const nowSync = Date.now();
    if (saveOnOk || nowSync - (window.__lastMiniRoutineSyncAt || 0) >= 25_000) {
      window.__lastMiniRoutineSyncAt = nowSync;
      hub.runRoutineAction({ action: 'sync-remote', endpoint, token }).catch(() => {});
    }
    return true;
  }

  function escapeHost(h) {
    return String(h || 'debian').slice(0, 24);
  }

  async function peekMiniAccount(accId) {
    const { endpoint, token } = getMiniCreds();
    miniPeekAccId = accId;
    $('#mini-peek-title').textContent = `👁️ Print ao Vivo — ${accId.toUpperCase()} (Mini-PC)`;
    $('#mini-peek-box').style.display = 'block';
    const r = await hub.lanCall({ endpoint, token, route: `/api/snapshot?accountId=${encodeURIComponent(accId)}`, method: 'GET' });
    if (!r?.ok || !r.dataUrl) {
      $('#mini-conn-msg').textContent = `Snapshot falhou: ${r?.error || 'indisponível'}`;
      return;
    }
    $('#mini-peek-img').src = r.dataUrl;
  }

  function fmtSignalAgeSec(sec) {
    if (sec == null || !Number.isFinite(Number(sec))) return '';
    const s = Math.max(0, Math.round(Number(sec)));
    if (s < 60) return `há ${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `há ${m}m`;
    return `há ${Math.floor(m / 60)}h${m % 60}m`;
  }

  function renderMiniVerificationBanner() {
    const box = $('#mini-verify-banner');
    if (!box) return;
    const verifs = Array.isArray(routinesState?.miniTransferVerifications)
      ? routinesState.miniTransferVerifications
      : [];
    const remAccs = Array.isArray(miniRemoteState?.accounts) ? miniRemoteState.accounts : [];
    const brokenRem = remAccs.filter((a) => a.connected && a.health?.needsAttention);

    const items = [];
    for (const v of verifs) {
      const code = String(v.accountId || '').toUpperCase();
      items.push({
        kind: 'verify',
        accountId: v.accountId,
        code,
        status: v.status || 'pendente',
        title: `Transferência ${code}`,
        text: v.detail || 'Verificando...',
      });
    }
    for (const a of brokenRem) {
      const already = items.some((it) => it.accountId === a.id && it.status === 'falha');
      if (already) continue;
      items.push({
        kind: 'health',
        accountId: a.id,
        code: a.id.toUpperCase(),
        status: a.health.status,
        healthState: a.health.state,
        title: `${a.id.toUpperCase()} (${a.health.badge})`,
        text: a.health.detail || '',
      });
    }

    if (!items.length) {
      box.style.display = 'none';
      box.innerHTML = '';
      return;
    }

    box.style.display = 'flex';
    box.style.flexDirection = 'column';
    box.style.gap = '6px';
    box.innerHTML = items.slice(0, 4).map((it) => {
      const isBad = it.status === 'falha' || it.status === 'atencao';
      const showFix = isBad || it.kind === 'health';
      const pvpBtn = it.accountId === 'c1' && it.healthState === 'pvp_auto_off'
        ? `<button class="sm primary mv-act" data-a="pvp-on" data-id="${escHtml(it.accountId)}">⚔️ Ligar Fila PvP</button>`
        : '';
      const actions = showFix
        ? `
          ${pvpBtn}
          <button class="sm mv-act" data-a="peek" data-id="${escHtml(it.accountId)}">👁️ Print</button>
          <button class="sm mv-act" data-a="to-local" data-id="${escHtml(it.accountId)}">📥 Puxar</button>
          <button class="sm ghost mv-act" data-a="reverify" data-id="${escHtml(it.accountId)}">🔎</button>
        `
        : `<button class="sm ghost mv-act" data-a="reverify" data-id="${escHtml(it.accountId)}">🔎 Verificar</button>`;
      return `
        <div class="prio-alert-item ${escHtml(it.status)}" style="cursor:default;">
          <div style="flex:1;">
            <b>${escHtml(it.title)}</b> · ${escHtml(it.text)}
          </div>
          <div class="row" style="gap:4px;">${statusPillHtml(it.status)}${actions}</div>
        </div>
      `;
    }).join('');

    box.querySelectorAll('.mv-act').forEach((btn) => {
      btn.onclick = async () => {
        const a = btn.dataset.a;
        const accId = btn.dataset.id;
        const { endpoint, token } = getMiniCreds();
        if (a === 'peek') {
          await peekMiniAccount(accId);
        } else if (a === 'to-local') {
          await runMiniTransfer('to-local', accId);
        } else if (a === 'pvp-on') {
          await hub.runRoutineAction({ action: 'set-automation', accountId: accId, patch: { pvpAutoFila: true } });
          setTimeout(() => { refreshMiniState(false); }, 600);
        } else if (a === 'reverify') {
          const res = await hub.runRoutineAction({ action: 'reverify-mini-transfer', accountId: accId, endpoint, token });
          if (res?.state) routinesState = res.state;
          renderMiniVerificationBanner();
        }
      };
    });
  }

  async function runMiniTransfer(direction, accId) {
    const { endpoint, token } = getMiniCreds();
    const r = await hub.lanTransfer({ direction, accountId: accId, endpoint, token });
    if (!r?.ok) {
      $('#mini-conn-msg').textContent = `Transferência falhou: ${r?.error || 'erro'}`;
      return;
    }
    if (r.local) applyAccountsState(r.local);
    syncGameBounds();
    const snap = await hub.getRoutinesState().catch(() => null);
    if (snap) routinesState = snap;
    renderPriorityAlertsBar();
    renderMiniVerificationBanner();
    await refreshMiniState(false);
  }

  function renderMiniPcPanel() {
    renderMiniVerificationBanner();
    const host = $('#mini-accounts-list');
    if (!host) return;
    if (!miniRemoteState?.ok) {
      host.innerHTML = '<div class="muted">Conecte ao Mini-PC acima para transferir contas (1 clique) ou espiar o jogo pela LAN.</div>';
      return;
    }

    const remoteById = new Map((miniRemoteState.accounts || []).map((a) => [a.id, a]));
    const { endpoint, token } = getMiniCreds();
    host.innerHTML = '';

    for (const localAcc of accountsMeta.accounts || []) {
      const rem = remoteById.get(localAcc.id);
      const onLocal = !!localAcc.connected;
      const onRemote = !!rem?.connected;
      const code = localAcc.id.toUpperCase();
      const t = rem?.telemetry || {};
      const p = t.player || {};
      const fs = t.farmSession || {};
      const h = rem?.health || null;

      let ondeBadge = '⚪ Desligada nos 2 PCs';
      let acoes = `<button class="sm primary m-act" data-a="conn-mini">+ Ligar no Mini-PC</button>`;
      if (onLocal && onRemote) {
        ondeBadge = '⚠️ Aberta nos 2 PCs';
        acoes = `<button class="sm m-act" data-a="disc-mini">Desligar lá</button><button class="sm m-act" data-a="to-mini">Só no Mini-PC</button>`;
      } else if (onRemote) {
        ondeBadge = `🐧 No Mini-PC (${rem.videoMode === 'headless' ? 'Sem Vídeo' : 'Vídeo'})`;
        const c1PvpBtn = localAcc.id === 'c1' && t.wsReady
          ? `<button class="sm m-act ${t.pvpAutoFila ? 'active' : ''}" data-a="pvp-auto" title="Alternar Fila Automática PvP">${t.pvpAutoFila ? '⚔️ PvP ON' : '⚔️ PvP OFF'}</button>`
          : '';
        acoes = `
          ${c1PvpBtn}
          <button class="sm primary m-act" data-a="to-local">📥 Puxar p/ Aqui</button>
          <button class="sm m-act ${t.ecoActive ? 'active' : ''}" data-a="eco">${t.ecoActive ? '⚡ Ultra' : '🎮 Eco'}</button>
          <button class="sm m-act" data-a="peek">👁️ Print</button>
          <button class="sm m-act" data-a="reload">🔄</button>
        `;
      } else if (onLocal) {
        ondeBadge = '🖥️ Aqui no PC Principal';
        acoes = `<button class="sm primary m-act" data-a="to-mini">📤 Passar p/ Mini-PC</button>`;
      }

      const healthPill = onRemote && h
        ? statusPillHtml(h.status, h.badge || 'Rodando')
        : '';
      const zoneTxt = t.noCentro ? 'Centro' : (t.inTower ? 'Torre' : (t.zone || ''));
      const ageTxt = h?.lastSignalAgeSec != null ? ` · ${fmtSignalAgeSec(h.lastSignalAgeSec)}` : '';
      const asInfo = rem?.autoSell ? ` · 🏷️ ${rem.autoSell.enabled ? 'ON' : 'OFF'}(${rem.autoSell.usedSlots || 0})` : '';
      const dot = !onRemote ? '' : (h?.status === 'falha' ? '🔴 ' : (h?.status === 'atencao' ? '🟠 ' : (t.wsReady ? '🟢 ' : '🟡 ')));
      const rateStr = onRemote
        ? `${dot}${escHtml(p.nick || localAcc.label)} · Nv ${fmtNum(p.level)} · 🪙/h: ${fs.goldH != null ? fmtCompact(fs.goldH) : '--'} · ✨${fs.shinies || 0}${zoneTxt ? ` · 🗺️ ${escHtml(zoneTxt)}` : ''}${ageTxt}${asInfo}`
        : escHtml(localAcc.role);

      const el = document.createElement('div');
      el.className = 'rule-item' + (!onRemote && !onLocal ? ' off' : '');
      el.innerHTML = `
        <div class="row between">
          <span class="row" style="gap:5px;"><b>${code}</b> ${healthPill} <span class="muted">${ondeBadge}</span></span>
          <div class="row">${acoes}</div>
        </div>
        <div class="muted" style="margin-top:3px;">${rateStr}</div>
      `;

      el.querySelectorAll('.m-act').forEach((btn) => {
        btn.onclick = async () => {
          const a = btn.dataset.a;
          if (a === 'to-mini' || a === 'to-local') {
            await runMiniTransfer(a, localAcc.id);
          } else if (a === 'conn-mini') {
            if (asMod.ehContaPermitidaAutoVenda(localAcc.id) && localAutoSellState?.accounts?.[localAcc.id]) {
              await hub.lanCall({
                endpoint,
                token,
                route: '/api/autosell',
                method: 'POST',
                body: { action: 'merge-state', accounts: { [localAcc.id]: localAutoSellState.accounts[localAcc.id] } },
              }).catch(() => {});
            }
            await hub.lanCall({ endpoint, token, route: '/api/connect', method: 'POST', body: { accountId: localAcc.id, videoMode: 'headless', muted: true } });
            await refreshMiniState(false);
          } else if (a === 'disc-mini') {
            await hub.lanCall({ endpoint, token, route: '/api/disconnect', method: 'POST', body: { accountId: localAcc.id } });
            await refreshMiniState(false);
          } else if (a === 'pvp-auto') {
            await hub.runRoutineAction({ action: 'set-automation', accountId: localAcc.id, patch: { pvpAutoFila: !(t.pvpAutoFila === true) } });
            setTimeout(() => refreshMiniState(false), 500);
          } else if (a === 'eco') {
            await hub.lanCall({ endpoint, token, route: '/api/command', method: 'POST', body: { action: 'toggle-eco', accountId: localAcc.id } });
            setTimeout(() => refreshMiniState(false), 300);
          } else if (a === 'reload') {
            await hub.lanCall({ endpoint, token, route: '/api/command', method: 'POST', body: { action: 'reload', accountId: localAcc.id } });
            setTimeout(() => refreshMiniState(false), 800);
          } else if (a === 'peek') {
            await peekMiniAccount(localAcc.id);
          }
        };
      });

      host.appendChild(el);
    }
  }

  // ── Eventos e Boot ────────────────────────────────────────────────────────
  async function boot() {
    pokedex = await hub.loadPokedex();
    if (typeof hub.loadFlipCatalog === 'function') {
      flipCatalogData = await hub.loadFlipCatalog().catch(() => null);
    }
    const listEl = $('#dex-datalist');
    for (const e of Object.values(pokedex)) {
      dexByName.set(String(e.name).toLowerCase(), e);
      const opt = document.createElement('option');
      opt.value = e.name;
      listEl.appendChild(opt);
    }

    const saved = await hub.loadConfig();
    if (saved && typeof saved === 'object') {
      config = { ...config, ...saved };
      if (!Array.isArray(config.regras) || !config.regras.length) {
        config.regras = JSON.parse(JSON.stringify(ev.PRESETS_PADRAO));
      } else {
        let migrado = false;
        config.regras = config.regras.map((r) => {
          if (r?.id === 'preset-pechincha-shiny' && Number(r.precoMaxOrb) === 80 && r.nome === 'Qualquer Shiny Barato (Gemas <= 80)') {
            migrado = true;
            return { ...r, nome: 'Snipe Shiny Abaixo do Piso (<= 850 💎)', precoMaxOrb: 850 };
          }
          if (r?.id === 'preset-ranged-anti-zard' && Number(r.precoMaxOrb) === 250 && r.apenasShiny === true && Number(r.potMin) === 1 && r.nome === 'Ranged Shiny Anti-Zard (Top 500)') {
            migrado = true;
            return { ...r, nome: 'Ranged Anti-Zard P4+ (<= 1.200 💎)', apenasShiny: false, potMin: 4, precoMaxOrb: 1200 };
          }
          if (r?.id === 'preset-outland-conta2' && Number(r.precoMaxOrb) === 120 && Number(r.precoMaxGold) === 50000000 && r.nome === 'Outland P4/P5 Barato (Conta 2 Nv<=1526)') {
            migrado = true;
            return { ...r, nome: 'Outland P4/P5 (<= 500 💎 / 350M 🪙)', precoMaxOrb: 500, precoMaxGold: 350000000 };
          }
          return r;
        });
        if (!config.radarMetaPresetsV1) {
          const novosIds = ['preset-radar-mega-meta', 'preset-radar-zmove-aoe'];
          const novos = ev.PRESETS_PADRAO.filter((p) => novosIds.includes(p.id) && !config.regras.some((r) => r.id === p.id));
          if (novos.length) {
            config.regras = [...JSON.parse(JSON.stringify(novos)), ...config.regras];
          }
          config.radarMetaPresetsV1 = true;
          migrado = true;
        }
        if (!config.radarListaPvpV2) {
          const alvo = ev.PRESETS_PADRAO.find((p) => p.id === 'preset-lista-pvp-alvos');
          if (alvo && !config.regras.some((r) => r.id === alvo.id)) {
            config.regras = [JSON.parse(JSON.stringify(alvo)), ...config.regras];
          }
          config.radarListaPvpV2 = true;
          migrado = true;
        }
        if (migrado) saveConfig();
      }
    }

    function syncRadarExtUi(enabled) {
      const on = enabled !== false;
      if ($('#chk-radar-ext')) $('#chk-radar-ext').checked = on;
      if ($('#chk-radar-ext-card')) $('#chk-radar-ext-card').checked = on;
      const badge = $('#radar-ext-badge');
      if (badge) {
        badge.textContent = on ? 'Extensão v2.1' : 'Desligada';
        badge.classList.toggle('on', on);
      }
    }

    $('#sel-radar-interval').value = String(config.intervaloMs || 25000);
    $('#chk-notify').checked = config.notify !== false;
    $('#chk-sound').checked = config.sound !== false;
    $('#chk-pause-modal').checked = config.pauseOnModal !== false;
    $('#chk-alerta-shiny').checked = config.alertaShiny !== false;
    $('#chk-alerta-token').checked = config.alertaToken !== false;
    $('#chk-alerta-boss').checked = !!config.alertaBoss;
    $('#chk-auto-reload').checked = config.autoReloadOnUpdate !== false;
    $('#chk-hunt-ext').checked = config.huntExtEnabled !== false;
    $('#chk-rotom-ext').checked = config.rotomExtEnabled !== false;
    syncRadarExtUi(config.radarExtEnabled);
    $('#inp-tracker-nick').value = config.trackerNick || 'sucodesaco';
    $('#inp-target-lv').value = String(config.targetLevel || 3100);
    $('#txt-notes').value = config.notes || '';
    if ($('#inp-mini-endpoint')) $('#inp-mini-endpoint').value = config.miniEndpoint || '';
    if ($('#inp-mini-token')) $('#inp-mini-token').value = config.miniToken || '';

    renderRules();
    renderFeed();
    renderFarmPanel();
    renderComparison();
    updateDecayBanner();
    loadTracker(config.trackerNick || 'sucodesaco');

    $('#c-busca').value = 'Omastar';
    updateCalc();

    const ro = new ResizeObserver(syncGameBounds);
    ro.observe($('#game-pane'));
    window.addEventListener('resize', syncGameBounds);
    syncGameBounds();

    document.addEventListener('visibilitychange', () => {
      if (document.hidden || !pendingHiddenUiRefresh) return;
      pendingHiddenUiRefresh = false;
      if (lastHiddenAccountsState) {
        const stAcc = lastHiddenAccountsState;
        lastHiddenAccountsState = null;
        applyAccountsState(stAcc);
        if (asMod.ehContaPermitidaAutoVenda(stAcc?.activeAccountId)) {
          autoSellViewAccId = stAcc.activeAccountId;
        }
        syncGameBounds();
      }
      updatePlayerBar();
      renderPriorityAlertsBar();
      renderMiniVerificationBanner();
      renderAccountBar();
      renderAccountsOverview();
      updateTabDots();
      if (isTabActive('rotina')) renderRoutinesPanel();
      if (isTabActive('farm')) {
        renderFarmPanel();
        renderAoeGoalPanel();
        renderOutlandDropsPanel();
        renderTowerPanel();
        renderEventXpPanel();
      }
      if (isTabActive('bonus')) renderBonusPanel();
      if (isTabActive('strategy')) renderStrategyPanel();
      if (isTabActive('flip')) renderFlipPanel();
      if (isTabActive('autosell')) {
        renderAutoSellPanel();
        renderHouseSellerPanel();
      }
      if (isTabActive('pvp')) renderPvpAgentPanel();
      if (currentVideoMode === 'headless') renderHeadlessPartyXpAndPvp();
    });

    hub.onAccountsState((state) => {
      if (document.hidden) {
        lastHiddenAccountsState = state;
        pendingHiddenUiRefresh = true;
        return;
      }
      applyAccountsState(state);
      if (asMod.ehContaPermitidaAutoVenda(state?.activeAccountId)) {
        autoSellViewAccId = state.activeAccountId;
      }
      syncGameBounds();
    });

    const initialAccounts = await hub.getAccountsState();
    applyAccountsState(initialAccounts);

    const appInfo = await hub.getAppInfo().catch(() => null);
    if (appInfo) {
      applyLowPowerUi(!!appInfo.lowPowerMode);
      overlayVisible = !!appInfo.overlayVisible;
      if ($('#btn-toggle-overlay')) $('#btn-toggle-overlay').classList.toggle('active', overlayVisible);
      renderMobileAccessCard(appInfo);
    }

    routinesState = await hub.getRoutinesState().catch(() => routinesState);
    renderPriorityAlertsBar();
    renderAccountBar();
    renderAccountsOverview();
    renderAoeGoalPanel();
    renderOutlandDropsPanel();
    renderHeadlessPartyXpAndPvp();
    renderRoutinesPanel();
    updateTabDots();
    hub.onRoutinesState((snap) => {
      if (!snap) return;
      routinesState = snap;
      if (typeof snap.lowPowerMode === 'boolean') applyLowPowerUi(snap.lowPowerMode);
      if (document.hidden) {
        pendingHiddenUiRefresh = true;
        return;
      }
      renderPriorityAlertsBar();
      renderMiniVerificationBanner();
      renderAccountBar();
      renderAccountsOverview();
      updateTabDots();
      if (isTabActive('rotina')) {
        renderRoutinesPanel();
      }
      if (isTabActive('farm')) {
        renderAoeGoalPanel();
        renderOutlandDropsPanel();
      }
      if (isTabActive('calc') && calcSubTab === 'xp') {
        populateXpCalcSources();
        syncXpCalcFromLive(false);
      }
      if (currentVideoMode === 'headless') renderHeadlessPartyXpAndPvp();
    });

    if (typeof hub.onOpenTab === 'function') {
      hub.onOpenTab(async ({ tab, accountId, peek }) => {
        if (tab) switchTab(tab);
        if (tab === 'minipc') {
          await refreshMiniState(false);
          if (peek && accountId) await peekMiniAccount(accountId);
        }
      });
    }

    bonusState = await hub.getBonusState().catch(() => bonusState);
    renderBonusPanel();
    hub.onBonusState((snap) => {
      if (!snap) return;
      bonusState = snap;
      if (document.hidden) { pendingHiddenUiRefresh = true; return; }
      if (isTabActive('bonus')) renderBonusPanel();
    });

    towerState = await hub.getTowerState().catch(() => towerState);
    renderTowerPanel();
    hub.onTowerState((snap) => {
      if (!snap) return;
      towerState = snap;
      if (document.hidden) { pendingHiddenUiRefresh = true; return; }
      if (isTabActive('farm')) renderTowerPanel();
    });

    eventXpState = await hub.getEventXpState().catch(() => null);
    renderEventXpPanel();
    hub.onEventXpState((snap) => {
      if (!snap) return;
      eventXpState = snap;
      if (document.hidden) { pendingHiddenUiRefresh = true; return; }
      if (isTabActive('farm')) renderEventXpPanel();
      if (isTabActive('calc') && calcSubTab === 'xp') syncXpCalcFromLive(false);
    });

    houseSellerState = await hub.getHouseSellerState().catch(() => houseSellerState);
    renderHouseSellerPanel();
    hub.onHouseSellerState((snap) => {
      if (!snap) return;
      houseSellerState = snap;
      if (document.hidden) { pendingHiddenUiRefresh = true; return; }
      updateTabDots();
      if (isTabActive('autosell')) renderHouseSellerPanel();
    });

    pvpAgentState = await hub.pvpAgentGetState().catch(() => null);
    renderPvpAgentPanel();
    hub.onPvpAgentState((snap) => {
      if (!snap) return;
      pvpAgentState = snap;
      if (document.hidden) { pendingHiddenUiRefresh = true; return; }
      if (isTabActive('pvp')) renderPvpAgentPanel();
      if (isTabActive('calc')) updateCalc();
    });

    flipState = await hub.getFlipState().catch(() => null);
    renderFlipPanel();
    hub.onFlipState((snap) => {
      if (!snap) return;
      flipState = snap;
      if (document.hidden) { pendingHiddenUiRefresh = true; return; }
      updateTabDots();
      if (isTabActive('flip')) renderFlipPanel();
    });

    if (typeof hub.getStrategyState === 'function') {
      strategyState = await hub.getStrategyState().catch(() => null);
      renderStrategyPanel();
      updateTabDots();
      hub.onStrategyState((snap) => {
        if (!snap) return;
        strategyState = snap;
        if (document.hidden) { pendingHiddenUiRefresh = true; return; }
        updateTabDots();
        if (isTabActive('strategy')) renderStrategyPanel();
      });
    }

    localAutoSellState = await hub.autoSellGetState();
    hub.onAutoSellState((snap) => {
      if (snap && snap.accounts) {
        localAutoSellState = snap;
        if (document.hidden) { pendingHiddenUiRefresh = true; return; }
        if (isTabActive('autosell')) renderAutoSellPanel();
      }
    });
    if (config.miniEndpoint && config.miniToken) {
      refreshMiniState(false).then((ok) => {
        if (ok && !miniPollTimer) {
          miniPollTimer = setInterval(() => {
            if (isTabActive('minipc')) refreshMiniState(false);
          }, lowPowerMode ? 15000 : 8000);
        }
      }).catch(() => {});
    }

    hub.onGameLoaded((msg) => {
      const accId = msg?.accountId || activeAccountId;
      getAccState(accId).loaded = true;
      if (accId === activeAccountId) {
        if (!getAccState(accId).wsReady) $('#ws-txt').textContent = 'Carregado';
        syncGameBounds();
      }
    });

    hub.onGameEvent((evMsg) => {
      const { accountId, type, payload } = evMsg || {};
      const accId = accountId || activeAccountId;
      const st = getAccState(accId);
      if (type === 'ws-status') {
        st.wsReady = payload?.readyState === 1;
        if (st.wsReady && asMod.ehContaPermitidaAutoVenda(accId)) {
          setTimeout(() => sendToGame('autosell-sync', {}, accId), 1200);
        }
        if (accId === activeAccountId) {
          $('#ws-dot').className = 'dot ' + (st.wsReady ? 'online' : 'wait');
          $('#ws-txt').textContent = st.wsReady ? 'Online' : 'Reconectando';
          $('#hl-ws-status').textContent = st.wsReady ? '🟢 WebSocket Online' : '🟡 Reconectando...';
        }
        renderAccountBar();
        renderAccountsOverview();
      } else if (type === 'player-state') {
        handlePlayerUpdate(accId, payload, true);
      } else if (type === 'player-delta') {
        handlePlayerUpdate(accId, payload, false);
      } else if (type === 'pvp-packet') {
        if (payload?.rank) st.pvpLive = { ...st.pvpLive, ...payload.rank };
        if (payload?.posicao != null) st.pvpLive.posicao = payload.posicao;
        if (payload?.posicaoFinal != null) st.pvpLive.posicaoFinal = payload.posicaoFinal;
        if (accId === 'c1') updateDecayBanner();
      } else if (type === 'battle-events') {
        handleBattleEvents(accId, payload);
      } else if (type === 'market-packet') {
        processMarketPacket(accId, payload);
      } else if (type === 'scan-sent') {
        const hora = new Date(payload.em).toLocaleTimeString('pt-BR');
        $('#radar-status').textContent = `Último scan (${accId.toUpperCase()}): ${hora} (busca="${payload.busca || '*'}")`;
      } else if (type === 'scan-skip') {
        if (payload?.reason === 'mercado_aberto_manual') {
          $('#radar-status').textContent = 'Radar pausado enquanto você navega no Mercado do jogo.';
        }
      } else if (type === 'game-eco-state') {
        st.ecoActive = !!payload?.ativo;
        if (accId === activeAccountId) {
          $('#btn-eco-jogo').classList.toggle('active', st.ecoActive);
        }
      } else if (type === 'mode-sync') {
        if (accId === activeAccountId) {
          setPerfButtons(payload?.videoMode, payload?.muted);
          syncGameBounds();
        }
      } else if (type === 'open-market-deal-result') {
        if (payload?.ok) {
          const kind = payload.mode === 'search_sold' ? 'warn' : 'ok';
          showDeckToast(payload.message || `Anúncio aberto em ${accId.toUpperCase()}.`, kind, 3600);
        } else if (payload?.error) {
          showDeckToast(payload.error, 'err', 5000);
        }
      } else if (type === 'update-reloading') {
        const ver = payload?.to ? ` (${payload.to})` : '';
        addFarmEvent('info', `🔄 Atualização detectada${ver} — recarregando automaticamente.`, accId);
      }
    });

    restartMetricsAndMiniTimers();
  }

  // Topbar: 60 FPS Normal vs Sem Vídeo + CPU Leve + Multi-Contas
  async function setVideoMode(mode, accountId = activeAccountId) {
    const opts = mode === 'headless'
      ? { accountId, videoMode: 'headless', muted: true }
      : { accountId, videoMode: 'normal', muted: false };
    const r = await hub.setPerfMode(opts);
    applyAccountsState(r);
    syncGameBounds();
  }

  $('#btn-mode-normal').onclick = () => setVideoMode('normal');
  $('#btn-mode-headless').onclick = () => setVideoMode('headless');
  if ($('#btn-low-power')) {
    $('#btn-low-power').onclick = async () => {
      const r = await hub.setLowPowerMode(!lowPowerMode);
      applyAccountsState(r);
      syncGameBounds();
    };
  }
  if ($('#btn-exit-low-power')) {
    $('#btn-exit-low-power').onclick = async () => {
      const r = await hub.setLowPowerMode(false);
      applyAccountsState(r);
      syncGameBounds();
    };
  }
  if ($('#btn-toggle-overlay')) {
    $('#btn-toggle-overlay').onclick = async () => {
      const r = await hub.overlayAction({ action: 'toggle' });
      overlayVisible = !!r?.visible;
      $('#btn-toggle-overlay').classList.toggle('active', overlayVisible);
    };
  }

  // Drops Outland (Modo Leve)
  document.querySelectorAll('#drops-scope-chips .chip-filter').forEach((chip) => {
    chip.onclick = () => {
      dropsScope = chip.dataset.scope || 'outland';
      document.querySelectorAll('#drops-scope-chips .chip-filter').forEach((c) => c.classList.toggle('active', c === chip));
      renderOutlandDropsPanel();
    };
  });
  document.querySelectorAll('#drops-mode-chips .chip-filter').forEach((chip) => {
    chip.onclick = () => {
      dropsMode = chip.dataset.mode || 'grouped';
      document.querySelectorAll('#drops-mode-chips .chip-filter').forEach((c) => c.classList.toggle('active', c === chip));
      renderOutlandDropsPanel();
    };
  });
  if ($('#btn-clear-drops')) {
    $('#btn-clear-drops').onclick = () => hub.runRoutineAction({ action: 'clear-drops' });
  }

  // Rotinas (Passe, IdleHub, Poções/Auto-Revive e VIP)
  if ($('#btn-claim-pass-all')) {
    $('#btn-claim-pass-all').onclick = () => hub.runRoutineAction({ action: 'claim-battle-pass' });
  }
  if ($('#btn-check-vote-all')) {
    $('#btn-check-vote-all').onclick = () => hub.runRoutineAction({ action: 'check-idlehub-vote' });
  }
  const saveRoutineSettingsUi = () => {
    hub.runRoutineAction({
      action: 'update-settings',
      settings: {
        vipWarnHours: Number($('#inp-vip-warn-hours')?.value) || 48,
        minPotions: Number($('#inp-min-potions')?.value) || 30,
        minRevives: Number($('#inp-min-revives')?.value) || 15,
        autoClaimBattlePass: !!$('#chk-auto-claim-pass')?.checked,
      },
    });
  };
  ['#inp-vip-warn-hours', '#inp-min-potions', '#inp-min-revives', '#chk-auto-claim-pass'].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener('change', saveRoutineSettingsUi);
  });

  // Bônus (Twitch todas contas + Kick somente C1 no PC principal)
  if ($('#btn-twitch-check')) {
    $('#btn-twitch-check').onclick = () => hub.runBonusAction({ action: 'check-twitch' });
  }
  if ($('#btn-twitch-redeem-all')) {
    $('#btn-twitch-redeem-all').onclick = () => hub.runBonusAction({ action: 'redeem-twitch' });
  }
  if ($('#chk-auto-redeem-twitch')) {
    $('#chk-auto-redeem-twitch').onchange = () => hub.runRoutineAction({
      action: 'update-settings',
      settings: { autoRedeemTwitch: !!$('#chk-auto-redeem-twitch').checked },
    });
  }
  if ($('#btn-kick-open')) {
    $('#btn-kick-open').onclick = () => {
      const ch1 = String($('#inp-kick-ch1')?.value || '').trim();
      const ch2 = String($('#inp-kick-ch2')?.value || '').trim();
      hub.runBonusAction({ action: 'start-kick-c1', channels: [ch1, ch2], showInsideDeck: false });
    };
  }
  if ($('#btn-kick-close')) {
    $('#btn-kick-close').onclick = () => hub.runBonusAction({ action: 'close-kick-c1' });
  }
  if ($('#chk-lure-only-c1')) {
    $('#chk-lure-only-c1').onchange = () => hub.runBonusAction({
      action: 'update-bonus-prefs',
      bonusPrefs: { secretLureOnlyC1: !!$('#chk-lure-only-c1').checked },
    });
  }
  ['#inp-kick-ch1', '#inp-kick-ch2'].forEach((sel) => {
    const el = $(sel);
    if (el) {
      el.addEventListener('change', () => {
        hub.runBonusAction({
          action: 'update-bonus-prefs',
          kickManualChannels: [String($('#inp-kick-ch1')?.value || '').trim(), String($('#inp-kick-ch2')?.value || '').trim()],
        });
      });
    }
  });
  if ($('#btn-kick-check-points')) {
    $('#btn-kick-check-points').onclick = () => hub.runBonusAction({ action: 'check-kick-points' });
  }
  if ($('#btn-kick-redeem')) {
    $('#btn-kick-redeem').onclick = () => hub.runBonusAction({ action: 'redeem-kick-c1', accountId: 'c1' });
  }
  if ($('#btn-pvp-mon-refresh')) {
    $('#btn-pvp-mon-refresh').onclick = () => hub.runRoutineAction({ action: 'refresh-pvp-monitor', nick: $('#inp-tracker-nick')?.value || '' });
  }
  if ($('#btn-pvp-mon-reset')) {
    $('#btn-pvp-mon-reset').onclick = () => hub.runRoutineAction({ action: 'reset-pvp-session' });
  }

  // Auto-Counter e Rotação de Cooldown da Torre (Somente Equipe · team.active)
  const saveTowerConfigUi = (patch = {}) => hub.towerAction({
    action: 'set-config',
    accountId: activeAccountId,
    config: {
      enabled: !!towerState?.config?.enabled,
      rotationEnabled: !!$('#chk-tower-rot')?.checked,
      prioritizeDefense: !!$('#chk-tower-def')?.checked,
      autoChoiceEnabled: $('#chk-tower-choice') ? !!$('#chk-tower-choice').checked : true,
      choicePolicy: String($('#sel-tower-choice-policy')?.value || 'smart'),
      retreatHpPct: Math.max(0, Math.min(65, Number($('#inp-tower-retreat')?.value ?? 30) || 0)),
      minLevel: Number($('#inp-tower-minlv')?.value) || 0,
      ...patch,
    },
  });
  if ($('#btn-tower-toggle')) {
    $('#btn-tower-toggle').onclick = () => saveTowerConfigUi({ enabled: !towerState?.config?.enabled });
  }
  if ($('#btn-tower-swap-now')) {
    $('#btn-tower-swap-now').onclick = () => hub.towerAction({ action: 'swap-now', accountId: activeAccountId });
  }
  if ($('#btn-tower-clear-log')) {
    $('#btn-tower-clear-log').onclick = () => hub.towerAction({ action: 'clear-log', accountId: activeAccountId });
  }
  ['#chk-tower-rot', '#chk-tower-def', '#chk-tower-choice', '#sel-tower-choice-policy', '#inp-tower-retreat', '#inp-tower-minlv'].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener('change', () => saveTowerConfigUi({}));
  });

  // Meta AoE · Tyranitar (config editável)
  ['#inp-aoe-target', '#inp-aoe-manual', '#inp-aoe-gold', '#inp-aoe-orbs', '#inp-aoe-extra-day'].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener('change', () => {
      if (!aoeMod) return;
      hub.runRoutineAction({
        action: 'update-aoe-goal',
        config: {
          targetPieces: Number($('#inp-aoe-target')?.value) || 10,
          extraManualPieces: Number($('#inp-aoe-manual')?.value) || 0,
          aoePieceGold: aoeMod.parseGoldShort($('#inp-aoe-gold')?.value || '3.60B', 3_600_000_000),
          aoePieceOrbs: Number($('#inp-aoe-orbs')?.value) || 484,
          extraGoldPerDay: aoeMod.parseGoldShort($('#inp-aoe-extra-day')?.value || '155M', 155_000_000),
        },
      });
    });
  });

  // Casa XP → Auto-Venda Lv 1000 (Gold)
  const saveHouseSellerConfigUi = (patch = {}) => {
    if (!hsMod) return;
    const cur = houseSellerState?.config || hsMod.DEFAULT_HOUSE_SELLER_CONFIG;
    return hub.houseSellerAction({
      action: 'set-config',
      config: {
        enabled: !!cur.enabled,
        accountId: $('#sel-house-acc')?.value || cur.accountId || 'c1',
        houseId: Number($('#sel-house-id')?.value) || cur.houseId || 1703,
        targetLevel: Number($('#inp-house-target-lv')?.value) || 1000,
        startPrice: hsMod.parsearValorGold($('#inp-house-start-price')?.value || '300M', 300_000_000),
        dropStep: hsMod.parsearValorGold($('#inp-house-drop-step')?.value || '20M', 20_000_000),
        floorPrice: hsMod.parsearValorGold($('#inp-house-floor-price')?.value || '100M', 100_000_000),
        dropIntervalHours: Number($('#inp-house-drop-hours')?.value) || 12,
        listingDays: Number($('#inp-house-days')?.value) || 10,
        ...patch,
      },
    });
  };
  if ($('#btn-house-toggle')) {
    $('#btn-house-toggle').onclick = () => saveHouseSellerConfigUi({ enabled: !houseSellerState?.config?.enabled });
  }
  if ($('#btn-house-sync')) {
    $('#btn-house-sync').onclick = () => hub.houseSellerAction({ action: 'sync' });
  }
  if ($('#btn-house-step')) {
    $('#btn-house-step').onclick = () => hub.houseSellerAction({ action: 'step-now' });
  }
  if ($('#btn-house-clear-log')) {
    $('#btn-house-clear-log').onclick = () => hub.houseSellerAction({ action: 'clear-log' });
  }
  ['#sel-house-acc', '#sel-house-id', '#inp-house-target-lv', '#inp-house-start-price', '#inp-house-drop-step', '#inp-house-floor-price', '#inp-house-drop-hours', '#inp-house-days'].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener('change', () => saveHouseSellerConfigUi({}));
  });
  ['#hc-lv-now', '#hc-lv-target', '#hc-hunt-xph', '#hc-house-rar', '#inp-house-start-price'].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener('input', () => renderHouseCalculator());
    if (el) el.addEventListener('change', () => renderHouseCalculator());
  });
  if ($('#btn-hc-use-live')) {
    $('#btn-hc-use-live').onclick = () => {
      if (!hsMod || !houseSellerState) return;
      const occ = houseSellerState.occupants?.[0];
      if (occ?.level) $('#hc-lv-now').value = String(occ.level);
      $('#hc-lv-target').value = String(houseSellerState.config?.targetLevel || 1000);
      if (houseSellerState.selectedHouse?.rar) $('#hc-house-rar').value = houseSellerState.selectedHouse.rar;
      if (houseSellerState.liveHuntXpPerHour > 0) {
        $('#hc-hunt-xph').value = hsMod.formatarGoldCurto(houseSellerState.liveHuntXpPerHour);
      }
      renderHouseCalculator();
    };
  }
  if ($('#chk-auto-redeem-kick')) {
    $('#chk-auto-redeem-kick').onchange = () => hub.runRoutineAction({
      action: 'update-settings',
      settings: { autoRedeemKickC1: !!$('#chk-auto-redeem-kick').checked },
    });
  }
  if ($('#btn-bonus-clear-ledger')) {
    $('#btn-bonus-clear-ledger').onclick = () => hub.runBonusAction({ action: 'clear-ledger' });
  }
  $('#btn-restore-video').onclick = async () => {
    const meta = getAccMeta(activeAccountId);
    if (meta && !meta.connected) {
      const r = await hub.connectAccount(activeAccountId, { videoMode: 'normal', makeActive: true });
      applyAccountsState(r);
      syncGameBounds();
      return;
    }
    setVideoMode('normal');
  };
  $('#btn-mute').onclick = async () => {
    const r = await hub.setPerfMode({ accountId: activeAccountId, muted: !currentMuted });
    applyAccountsState(r);
  };
  async function abrirPainelRadarExt() {
    const res = await hub.openRadarPopup(activeAccountId);
    if (!res?.ok) {
      addFarmEvent('info', `Não foi possível abrir o Radar de Mercado (${res?.error || 'erro'}).`, activeAccountId);
    } else if (config.radarExtEnabled === false) {
      config.radarExtEnabled = true;
      if ($('#chk-radar-ext')) $('#chk-radar-ext').checked = true;
      if ($('#chk-radar-ext-card')) $('#chk-radar-ext-card').checked = true;
      const b = $('#radar-ext-badge');
      if (b) { b.textContent = 'Extensão v2.1'; b.classList.add('on'); }
      saveConfig();
    }
  }
  async function alternarRadarExt(enabled) {
    config.radarExtEnabled = !!enabled;
    if ($('#chk-radar-ext')) $('#chk-radar-ext').checked = config.radarExtEnabled;
    if ($('#chk-radar-ext-card')) $('#chk-radar-ext-card').checked = config.radarExtEnabled;
    const b = $('#radar-ext-badge');
    if (b) {
      b.textContent = config.radarExtEnabled ? 'Extensão v2.1' : 'Desligada';
      b.classList.toggle('on', config.radarExtEnabled);
    }
    await hub.setRadarExt(config.radarExtEnabled);
    saveConfig();
  }
  if ($('#btn-radar-popup')) $('#btn-radar-popup').onclick = abrirPainelRadarExt;
  if ($('#btn-radar-popup-card')) $('#btn-radar-popup-card').onclick = abrirPainelRadarExt;
  if ($('#chk-radar-ext-card')) $('#chk-radar-ext-card').onchange = () => alternarRadarExt($('#chk-radar-ext-card').checked);

  $('#btn-rotom-cockpit').onclick = async () => {
    const res = await hub.openRotomCockpit(activeAccountId);
    if (!res?.ok) {
      addFarmEvent('info', `🎯 Não foi possível abrir Cockpit Rotom (${res?.error || 'erro'}).`, activeAccountId);
    } else if (!$('#chk-rotom-ext').checked) {
      $('#chk-rotom-ext').checked = true;
      config.rotomExtEnabled = true;
      saveConfig();
    }
  };
  $('#btn-ultra-light').onclick = async () => {
    const r = await hub.setPerfMode({ ultraLight: !accountsMeta.ultraLightEnabled });
    applyAccountsState(r);
  };
  $('#btn-all-headless').onclick = async () => {
    const r = await hub.setPerfMode({ applyAllVideoMode: 'headless', muted: true });
    applyAccountsState(r);
    syncGameBounds();
  };
  $('#btn-eco-jogo').onclick = () => sendToGame('toggle-game-eco', {}, activeAccountId);
  $('#btn-clear-cache').onclick = () => hub.clearCache(activeAccountId);
  $('#btn-reload').onclick = () => hub.reloadGame(activeAccountId);
  $('#btn-toggle-sidebar').onclick = () => {
    const sb = $('#sidebar');
    sb.classList.toggle('hidden');
    $('#btn-toggle-sidebar').classList.toggle('primary', !sb.classList.contains('hidden'));
    requestAnimationFrame(syncGameBounds);
  };

  // Tabs & Radar
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.onclick = () => switchTab(b.dataset.tab);
  });
  $('#chk-radar-auto').onchange = restartRadarTimer;
  $('#sel-radar-interval').onchange = () => { restartRadarTimer(); saveConfig(); };
  $('#chk-notify').onchange = () => { config.notify = $('#chk-notify').checked; saveConfig(); };
  $('#chk-sound').onchange = () => { config.sound = $('#chk-sound').checked; saveConfig(); };
  $('#chk-pause-modal').onchange = () => { config.pauseOnModal = $('#chk-pause-modal').checked; saveConfig(); };
  $('#btn-scan-now').onclick = runNextScan;
  $('#btn-view-matches').onclick = () => { feedView = 'matches'; renderFeed(); };
  $('#btn-view-all').onclick = () => { feedView = 'all'; renderFeed(); };
  $('#btn-clear-feed').onclick = () => { feedMatches = []; feedAll = []; seenDealKeys.clear(); renderFeed(); };
  if ($('#inp-feed-search')) {
    let feedSearchTimer = null;
    $('#inp-feed-search').addEventListener('input', (e) => {
      feedSearch = e.target.value || '';
      clearTimeout(feedSearchTimer);
      feedSearchTimer = setTimeout(() => { renderFeed(); }, 120);
    });
  }
  document.querySelectorAll('#feed-filter-chips .chip-filter').forEach((chip) => {
    chip.onclick = () => {
      feedFilter = chip.dataset.filter || 'all';
      document.querySelectorAll('#feed-filter-chips .chip-filter').forEach((c) => {
        c.classList.toggle('active', c === chip);
      });
      renderFeed();
    };
  });

  $('#btn-toggle-form').onclick = () => {
    const box = $('#new-rule-box');
    if (box.style.display === 'none') openRuleForm(null);
    else box.style.display = 'none';
  };
  $('#btn-cancel-rule').onclick = () => { editingRuleId = null; $('#new-rule-box').style.display = 'none'; };
  $('#btn-save-rule').onclick = () => {
    const dados = {
      id: editingRuleId || ('regra-' + Date.now()),
      nome: $('#r-nome').value.trim() || 'Regra sem nome',
      ativa: true,
      especies: $('#r-especies').value.trim(),
      buscaServidor: $('#r-busca').value.trim(),
      moeda: $('#r-moeda').value,
      precoMaxOrb: Number($('#r-max-orb').value) || 0,
      precoMaxGold: Number($('#r-max-gold').value) || 0,
      potMin: Number($('#r-pot').value) || 1,
      qualMin: Number($('#r-qual').value) || 0,
      notaMin: Number($('#r-nota').value) || 0,
      pwr1500Min: Number($('#r-pwr1500').value) || 0,
      nvMax: Number($('#r-nvmax').value) || 0,
      alcMin: Number($('#r-alc').value) || 1,
      apenasShiny: $('#r-shiny').checked,
      apenasMega: $('#r-mega').checked,
      apenasZMove: !!$('#r-zmove')?.checked,
      apenasAoe: !!$('#r-aoe')?.checked,
      apenasComPassiva: $('#r-passiva').checked,
      semOutland: (() => {
        if (!editingRuleId) return false;
        const prev = config.regras.find((r) => r.id === editingRuleId);
        return !!prev?.semOutland;
      })(),
      ordemServidor: 'baratos',
    };
    if (editingRuleId) {
      const idx = config.regras.findIndex((r) => r.id === editingRuleId);
      if (idx >= 0) {
        dados.ativa = config.regras[idx].ativa !== false;
        config.regras[idx] = dados;
      } else {
        config.regras.unshift(dados);
      }
    } else {
      config.regras.unshift(dados);
    }
    editingRuleId = null;
    saveConfig();
    renderRules();
    $('#new-rule-box').style.display = 'none';
  };
  $('#btn-add-presets').onclick = () => {
    const customRules = config.regras.filter((r) => !ev.PRESETS_PADRAO.some((p) => p.id === r.id));
    config.regras = [...JSON.parse(JSON.stringify(ev.PRESETS_PADRAO)), ...customRules];
    saveConfig();
    renderRules();
  };

  // Farm
  $('#btn-reset-farm').onclick = () => resetFarmSession(activeAccountId);
  $('#btn-clear-events').onclick = () => { getAccState(activeAccountId).farmSession.events = []; renderFarmPanel(); };
  $('#inp-target-lv').addEventListener('change', () => {
    config.targetLevel = Math.max(1, Number($('#inp-target-lv').value) || 3100);
    saveConfig();
    renderFarmPanel();
  });
  $('#chk-alerta-shiny').onchange = () => { config.alertaShiny = $('#chk-alerta-shiny').checked; saveConfig(); };
  $('#chk-alerta-token').onchange = () => { config.alertaToken = $('#chk-alerta-token').checked; saveConfig(); };
  $('#chk-alerta-boss').onchange = () => { config.alertaBoss = $('#chk-alerta-boss').checked; saveConfig(); };
  $('#chk-auto-reload').onchange = async () => {
    config.autoReloadOnUpdate = $('#chk-auto-reload').checked;
    await hub.setAutoReload(config.autoReloadOnUpdate);
    saveConfig();
  };
  $('#chk-hunt-ext').onchange = async () => {
    config.huntExtEnabled = $('#chk-hunt-ext').checked;
    await hub.setHuntExt(config.huntExtEnabled);
    saveConfig();
  };
  $('#chk-rotom-ext').onchange = async () => {
    config.rotomExtEnabled = $('#chk-rotom-ext').checked;
    await hub.setRotomExt(config.rotomExtEnabled);
    saveConfig();
  };
  if ($('#chk-radar-ext')) {
    $('#chk-radar-ext').onchange = () => alternarRadarExt($('#chk-radar-ext').checked);
  }

  // Calc & Comparador A x B & Analisador Enxuto
  $('#c-busca').addEventListener('input', () => {
    setCalcRefinoInputs(null);
    calcLastSourceSpeciesId = 0;
  });
  $('#c-lv').addEventListener('input', () => {
    if (calcTargetLvMode === 'actual' && $('#c-target-lv')) {
      $('#c-target-lv').value = $('#c-lv').value;
    }
    updateCalc();
  });
  if ($('#c-target-lv')) {
    $('#c-target-lv').addEventListener('input', () => {
      const val = String($('#c-target-lv').value || '').trim();
      const presets = ['1500', '3000', '4000', '5000'];
      if (val && val === String($('#c-lv').value || '').trim()) calcTargetLvMode = 'actual';
      else if (presets.includes(val)) calcTargetLvMode = val;
      else calcTargetLvMode = 'custom';
      updateCalcLvPresetButtons();
      updateCalc();
    });
  }
  if ($('#calc-lv-presets')) {
    $('#calc-lv-presets').addEventListener('click', (clickEv) => {
      const btn = clickEv.target.closest('.calc-lv-btn[data-lv-preset]');
      if (!btn) return;
      const preset = btn.dataset.lvPreset;
      calcTargetLvMode = preset;
      if ($('#c-target-lv')) {
        $('#c-target-lv').value = preset === 'actual' ? String(Math.max(1, Number($('#c-lv').value) || 1)) : preset;
      }
      updateCalcLvPresetButtons();
      updateCalc();
    });
  }
  if ($('#c-evo-target')) $('#c-evo-target').addEventListener('change', updateCalc);
  if ($('#c-zmove')) $('#c-zmove').addEventListener('change', updateCalc);
  if ($('#btn-calc-ref-clear')) {
    $('#btn-calc-ref-clear').onclick = () => {
      setCalcRefinoInputs(null);
      updateCalc();
    };
  }
  ['#c-busca', '#c-pot', '#c-qual', '#c-shiny', '#c-preco', '#c-moeda', '#c-iv-hp', '#c-iv-atk', '#c-iv-def', '#c-iv-spa', '#c-iv-spd2', '#c-iv-vel', '#c-ref-hp', '#c-ref-atk', '#c-ref-def', '#c-ref-spa', '#c-ref-spd2']
    .forEach((id) => { if ($(id)) $(id).addEventListener('input', updateCalc); });
  $('#txt-paste-ficha').addEventListener('input', () => {
    applyPastedFicha($('#txt-paste-ficha').value);
  });
  $('#btn-paste-ficha').onclick = () => {
    const txt = hub.readText();
    if (!txt) return;
    $('#txt-paste-ficha').value = txt;
    if (applyPastedFicha(txt)) {
      const b = $('#btn-paste-ficha');
      b.textContent = '✓ Lida!';
      setTimeout(() => { b.textContent = 'Colar Ficha'; }, 1200);
    }
  };
  $('#btn-copy-ai').onclick = () => {
    if (!currentCalcSummary) return;
    const prompt = ev.gerarPromptEnxuto(currentCalcSummary, currentCalcAnalysis, teamProfile, pokedex);
    hub.copyText(prompt);
    const b = $('#btn-copy-ai');
    b.textContent = `✓ Copiado (~${Math.ceil(prompt.length / 4)} tok)`;
    setTimeout(() => { b.textContent = 'Copiar p/ IA'; }, 1800);
  };
  $('#btn-pin-a').onclick = () => {
    const snap = currentCalcSim?.summaryForCompare || currentCalcSummary;
    if (snap) { slotA = { ...snap }; renderComparison(); }
  };
  $('#btn-pin-b').onclick = () => {
    const snap = currentCalcSim?.summaryForCompare || currentCalcSummary;
    if (snap) { slotB = { ...snap }; renderComparison(); }
  };
  $('#btn-swap-ab').onclick = () => { const t = slotA; slotA = slotB; slotB = t; renderComparison(); };

  // Sub-abas da Calculadora & Calculadora de Tempo p/ Nível (XP & Eventos)
  if ($('#calc-subtabs')) {
    $('#calc-subtabs').addEventListener('click', (clickEv) => {
      const btn = clickEv.target.closest('.chip-filter[data-calc-sub]');
      if (btn) setCalcSubTab(btn.dataset.calcSub);
    });
  }
  if ($('#btn-farm-open-xp-calc')) {
    $('#btn-farm-open-xp-calc').onclick = () => openXpCalcForActiveAccount(Number($('#inp-target-lv')?.value) || config.targetLevel || 3100);
  }
  if ($('#xpcalc-source')) {
    $('#xpcalc-source').addEventListener('change', () => {
      xpCalcState.sourceKey = $('#xpcalc-source').value || 'manual';
      xpCalcState.userEditedRate = false;
      xpCalcState.userEditedLevel = false;
      xpCalcState.userEditedEvent = false;
      xpCalcState.simEventPct = null;
      updateXpCalcSimButtons();
      syncXpCalcFromLive(true);
    });
  }
  if ($('#btn-xpcalc-sync')) {
    $('#btn-xpcalc-sync').onclick = () => {
      xpCalcState.userEditedRate = false;
      xpCalcState.userEditedLevel = false;
      xpCalcState.userEditedEvent = false;
      xpCalcState.simEventPct = null;
      updateXpCalcSimButtons();
      populateXpCalcSources();
      syncXpCalcFromLive(true);
    };
  }
  if ($('#xpcalc-cur-lv')) {
    $('#xpcalc-cur-lv').addEventListener('input', () => {
      xpCalcState.userEditedLevel = true;
      updateXpCalc();
    });
  }
  if ($('#xpcalc-tgt-lv')) {
    $('#xpcalc-tgt-lv').addEventListener('input', updateXpCalc);
  }
  if ($('#xpcalc-tgt-presets')) {
    $('#xpcalc-tgt-presets').addEventListener('click', (clickEv) => {
      const btn = clickEv.target.closest('.calc-lv-btn[data-xp-tgt]');
      if (!btn || !$('#xpcalc-tgt-lv')) return;
      const raw = btn.dataset.xpTgt;
      const curLv = Math.max(1, Math.floor(Number($('#xpcalc-cur-lv')?.value) || 1));
      const nextTgt = raw.startsWith('+') ? curLv + Number(raw.slice(1)) : Number(raw);
      $('#xpcalc-tgt-lv').value = String(Math.max(curLv + 1, nextTgt));
      updateXpCalc();
    });
  }
  if ($('#xpcalc-rate')) {
    $('#xpcalc-rate').addEventListener('input', () => {
      xpCalcState.userEditedRate = true;
      updateXpCalc();
    });
  }
  if ($('#xpcalc-unit')) {
    $('#xpcalc-unit').addEventListener('change', () => {
      if (!xpCalcState.userEditedRate) syncXpCalcFromLive(true);
      else updateXpCalc();
    });
  }
  if ($('#xpcalc-rate-mode-btns')) {
    $('#xpcalc-rate-mode-btns').addEventListener('click', (clickEv) => {
      const btn = clickEv.target.closest('.calc-lv-btn[data-rate-mode]');
      if (!btn) return;
      xpCalcState.rateMode = btn.dataset.rateMode === 'session' ? 'session' : 'recent';
      xpCalcState.userEditedRate = false;
      syncXpCalcFromLive(true);
    });
  }
  ['#xpcalc-ev-pct', '#xpcalc-ev-hours', '#xpcalc-rate-has-ev'].forEach((sel) => {
    const node = $(sel);
    if (node) {
      node.addEventListener('input', () => {
        xpCalcState.userEditedEvent = true;
        updateXpCalc();
      });
      node.addEventListener('change', () => {
        xpCalcState.userEditedEvent = true;
        updateXpCalc();
      });
    }
  });
  if ($('#xpcalc-sim-chips')) {
    $('#xpcalc-sim-chips').addEventListener('click', (clickEv) => {
      const btn = clickEv.target.closest('.calc-lv-btn[data-sim-ev]');
      if (!btn) return;
      const raw = btn.dataset.simEv;
      xpCalcState.simEventPct = raw === 'current' ? null : Number(raw);
      updateXpCalcSimButtons();
      updateXpCalc();
    });
  }

  // Rotina & Tracker
  $('#btn-tracker-fetch').onclick = () => loadTracker();
  $('#btn-tracker-web').onclick = () => hub.openTrackerWeb($('#inp-tracker-nick').value || 'sucodesaco');
  $('#inp-tracker-nick').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') loadTracker();
  });
  $('#btn-pvp-played').onclick = () => {
    config.lastPvpPlayedAt = Date.now();
    saveConfig();
    updateDecayBanner();
  };
  $('#txt-notes').addEventListener('input', () => {
    config.notes = $('#txt-notes').value;
    saveConfig();
  });

  // Mini-PC LAN + Evento XP Alts
  const pushGlobalEvXpConfig = async () => {
    const res = await hub.eventXpAction({
      action: 'update-config',
      config: {
        ruleMode: $('#sel-evxp-rule')?.value || 'xp_gt_farm',
        minXpPct: Number($('#inp-evxp-minxp')?.value) || 0,
        maxFarmPct: Number($('#inp-evxp-maxfarm')?.value) || 0,
        xpMetric: $('#sel-evxp-metric')?.value || 'trainer',
      },
    });
    if (res?.state) { eventXpState = res.state; renderEventXpPanel(); }
  };
  if ($('#btn-evxp-toggle')) {
    $('#btn-evxp-toggle').onclick = async () => {
      const res = await hub.eventXpAction({ action: 'toggle-enabled' });
      if (res?.state) { eventXpState = res.state; renderEventXpPanel(); }
    };
  }
  if ($('#btn-evxp-ov-auto')) {
    $('#btn-evxp-ov-auto').onclick = async () => {
      const res = await hub.eventXpAction({ action: 'override', mode: 'auto' });
      if (res?.state) { eventXpState = res.state; renderEventXpPanel(); }
    };
  }
  if ($('#btn-evxp-ov-xp')) {
    $('#btn-evxp-ov-xp').onclick = async () => {
      const res = await hub.eventXpAction({ action: 'override', mode: 'force_xp' });
      if (res?.state) { eventXpState = res.state; renderEventXpPanel(); }
    };
  }
  if ($('#btn-evxp-ov-farm')) {
    $('#btn-evxp-ov-farm').onclick = async () => {
      const res = await hub.eventXpAction({ action: 'override', mode: 'force_farm' });
      if (res?.state) { eventXpState = res.state; renderEventXpPanel(); }
    };
  }
  ['#sel-evxp-rule', '#inp-evxp-minxp', '#inp-evxp-maxfarm', '#sel-evxp-metric'].forEach((sel) => {
    if ($(sel)) $(sel).onchange = pushGlobalEvXpConfig;
  });
  if ($('#btn-evxp-clear-log')) {
    $('#btn-evxp-clear-log').onclick = async () => {
      const res = await hub.eventXpAction({ action: 'clear-log' });
      if (res?.state) { eventXpState = res.state; renderEventXpPanel(); }
    };
  }

  $('#btn-mini-connect').onclick = async () => {
    const ok = await refreshMiniState(true);
    if (ok) {
      if (miniPollTimer) clearInterval(miniPollTimer);
      miniPollTimer = setInterval(() => {
        if (isTabActive('minipc')) refreshMiniState(false);
      }, lowPowerMode ? 15000 : 8000);
    }
  };
  $('#btn-mini-disconnect').onclick = stopMiniPolling;
  $('#btn-mini-hide-all').onclick = async () => {
    const { endpoint, token } = getMiniCreds();
    await hub.lanCall({ endpoint, token, route: '/api/command', method: 'POST', body: { action: 'all-headless' } });
    await refreshMiniState(false);
  };
  if ($('#btn-mini-clean-cache')) {
    $('#btn-mini-clean-cache').onclick = async () => {
      const { endpoint, token } = getMiniCreds();
      const btn = $('#btn-mini-clean-cache');
      btn.textContent = '⏳...';
      const r = await hub.lanCall({ endpoint, token, route: '/api/command', method: 'POST', body: { action: 'clean-cache' } }).catch(() => null);
      await refreshMiniState(false);
      const ok = !!(r && r.ok !== false);
      btn.textContent = ok ? '✓ Cache OK' : 'Falhou';
      showDeckToast(ok ? 'Cache HTTP do Mini-PC limpo!' : 'Falha ao limpar cache no Mini-PC.', ok ? 'ok' : 'err');
      setTimeout(() => { btn.textContent = 'Limpar Cache lá'; }, 1800);
    };
  }
  $('#btn-mini-preset-day').onclick = async () => {
    const { endpoint, token } = getMiniCreds();
    if (!miniRemoteState?.ok && !(await refreshMiniState(true))) return;
    const remById = new Map((miniRemoteState.accounts || []).map((a) => [a.id, a]));
    const locById = new Map((accountsMeta.accounts || []).map((a) => [a.id, a]));
    if (remById.get('c1')?.connected) await runMiniTransfer('to-local', 'c1');
    else if (!locById.get('c1')?.connected) {
      const r = await hub.connectAccount('c1', { videoMode: 'normal', makeActive: true });
      applyAccountsState(r);
    }
    for (const id of ['c2', 'c3', 'c4']) {
      if (locById.get(id)?.connected) await runMiniTransfer('to-mini', id);
      else if (!remById.get(id)?.connected) {
        await hub.lanCall({ endpoint, token, route: '/api/connect', method: 'POST', body: { accountId: id, videoMode: 'headless', muted: true } });
      }
    }
    await refreshMiniState(false);
  };
  $('#btn-mini-preset-sleep').onclick = async () => {
    if (!miniRemoteState?.ok && !(await refreshMiniState(true))) return;
    for (const acc of accountsMeta.accounts || []) {
      if (acc.connected) await runMiniTransfer('to-mini', acc.id);
    }
    await refreshMiniState(false);
  };
  function updateRemoteMobileUrlDisplay() {
    const miniAccess = miniRemoteState?.ok ? miniRemoteState.mobileAccess : null;
    const remoteUrl = miniAccess?.remoteUrl || lastMobileInfo.localRemoteUrl || '';
    const remoteHost = miniAccess?.remoteUrl ? 'Mini-PC · 24h' : (lastMobileInfo.localRemoteUrl ? 'PC Principal' : '');
    lastMobileInfo.remoteUrl = remoteUrl;
    lastMobileInfo.remoteHost = remoteHost;
    const remEl = $('#mobile-remote-url');
    const btnRem = $('#btn-mobile-copy-remote');
    if (remEl) {
      if (remoteUrl) {
        remEl.style.display = 'block';
        remEl.textContent = `Viagem (Tailscale fixo · ${remoteHost}): ${remoteUrl}`;
      } else {
        remEl.style.display = 'none';
        remEl.textContent = '';
      }
    }
    if (btnRem) {
      btnRem.style.display = remoteUrl ? 'inline-flex' : 'none';
    }
  }

  function renderMobileAccessCard(appInfo) {
    if (!appInfo) return;
    const access = appInfo.mobileAccess || appInfo.lanServer?.mobileAccess || {};
    const running = !!(access.running || appInfo.lanServer?.ok);
    const port = Number(access.port || appInfo.lanPort || 4789);
    const ips = Array.isArray(access.ips) ? access.ips : (Array.isArray(appInfo.lanServer?.ips) ? appInfo.lanServer.ips : []);
    const url = access.url || (running && ips[0] ? `http://${ips[0]}:${port}/mobile` : '');
    const localRemoteUrl = access.remoteUrl || '';
    const tok = typeof appInfo.lanToken === 'string' && appInfo.lanToken ? appInfo.lanToken : lastMobileInfo.token;
    const masked = access.maskedToken || (tok ? `••••${tok.slice(-4)}` : '--');
    lastMobileInfo = { ...lastMobileInfo, running, url, localRemoteUrl, token: tok, maskedToken: masked, port };

    const badge = $('#mobile-srv-badge');
    const urlEl = $('#mobile-srv-url');
    const btnToggle = $('#btn-mobile-toggle');
    const btnCopyUrl = $('#btn-mobile-copy-url');
    const btnCopyTok = $('#btn-mobile-copy-token');
    const maskEl = $('#mobile-token-mask');
    if (badge) {
      badge.textContent = running ? `Ativo (:${port})` : 'Desligado';
      badge.className = running ? 'st-pill concluido' : 'pill-mini';
    }
    if (urlEl) {
      urlEl.textContent = running && url
        ? `Wi-Fi local: ${url}`
        : 'Ative o servidor local (ou use o Mini-PC) para abrir C1–C4 no navegador do celular.';
    }
    if (btnToggle) btnToggle.textContent = running ? 'Desligar' : 'Ligar Servidor';
    if (btnCopyUrl) btnCopyUrl.disabled = !running || !url;
    if (btnCopyTok) btnCopyTok.disabled = !tok;
    if (maskEl) maskEl.textContent = masked;
    updateRemoteMobileUrlDisplay();
    const quickMob = $('#btn-quick-mobile');
    if (quickMob) {
      quickMob.classList.toggle('active', running || !!lastMobileInfo.remoteUrl);
      quickMob.title = lastMobileInfo.remoteUrl
        ? `Painel Móvel (Viagem): ${lastMobileInfo.remoteUrl}`
        : (running && url ? `Painel Móvel ativo: ${url}` : 'Configurar acesso pelo celular (Painel Móvel)');
    }
    updateTabDots();
  }

  // Evita que cliques em botões dentro de <summary> abram/fechem o acordeão
  document.addEventListener('click', (ev) => {
    const sum = ev.target.closest?.('summary');
    if (sum && ev.target.closest?.('button')) {
      ev.preventDefault();
    }
  });

  if ($('#btn-toggle-tools')) {
    $('#btn-toggle-tools').onclick = () => {
      const dr = $('#tools-drawer');
      if (!dr) return;
      const open = dr.style.display === 'none';
      dr.style.display = open ? 'flex' : 'none';
      $('#btn-toggle-tools').classList.toggle('active', open);
      $('#btn-toggle-tools').textContent = open ? 'Ferramentas ▴' : 'Ferramentas ▾';
      syncGameBounds();
      requestAnimationFrame(() => syncGameBounds());
    };
  }
  if ($('#btn-quick-mobile')) {
    $('#btn-quick-mobile').onclick = () => {
      const sb = $('#sidebar');
      if (sb?.classList.contains('hidden')) {
        sb.classList.remove('hidden');
        $('#btn-toggle-sidebar')?.classList.add('primary');
        syncGameBounds();
      }
      switchTab('minipc');
      setTimeout(() => {
        $('#mobile-access-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 60);
    };
  }

  if ($('#btn-mobile-toggle')) {
    $('#btn-mobile-toggle').onclick = async () => {
      const targetEnabled = !lastMobileInfo.running;
      const btn = $('#btn-mobile-toggle');
      btn.disabled = true;
      try {
        const res = await hub.setLanServer({ enabled: targetEnabled, port: lastMobileInfo.port || 4789 });
        const appInfo = await hub.getAppInfo().catch(() => null);
        if (appInfo) renderMobileAccessCard(appInfo);
        else renderMobileAccessCard({ lanServer: res, mobileAccess: res?.mobileAccess, lanToken: lastMobileInfo.token });
        showDeckToast(
          targetEnabled && res?.ok ? 'Painel Móvel ativo na rede local!' : (targetEnabled ? `Falha: ${res?.error || 'erro'}` : 'Painel Móvel desligado.'),
          targetEnabled && !res?.ok ? 'err' : 'ok',
        );
      } finally {
        btn.disabled = false;
      }
    };
  }
  if ($('#btn-mobile-copy-url')) {
    $('#btn-mobile-copy-url').onclick = () => {
      if (!lastMobileInfo.url) return;
      hub.copyText(lastMobileInfo.url);
      showDeckToast('Link Wi-Fi do Painel Móvel copiado!', 'ok');
    };
  }
  if ($('#btn-mobile-copy-remote')) {
    $('#btn-mobile-copy-remote').onclick = () => {
      if (!lastMobileInfo.remoteUrl) return;
      hub.copyText(lastMobileInfo.remoteUrl);
      showDeckToast(`Link fixo de viagem (${lastMobileInfo.remoteHost}) copiado!`, 'ok');
    };
  }
  if ($('#btn-mobile-copy-token')) {
    $('#btn-mobile-copy-token').onclick = () => {
      if (!lastMobileInfo.token) return;
      hub.copyText(lastMobileInfo.token);
      showDeckToast('Token LAN copiado (cole no celular).', 'ok');
    };
  }

  $('#btn-mini-peek-refresh').onclick = () => { if (miniPeekAccId) peekMiniAccount(miniPeekAccId); };
  $('#btn-mini-peek-close').onclick = () => { miniPeekAccId = null; $('#mini-peek-box').style.display = 'none'; };
  $('#mini-peek-img').onclick = async (e) => {
    if (!miniPeekAccId) return;
    const img = e.currentTarget;
    const rect = img.getBoundingClientRect();
    if (!rect.width || !rect.height || !img.naturalWidth || !img.naturalHeight) return;
    const x = ((e.clientX - rect.left) / rect.width) * img.naturalWidth;
    const y = ((e.clientY - rect.top) / rect.height) * img.naturalHeight;
    const { endpoint, token } = getMiniCreds();
    await hub.lanCall({ endpoint, token, route: '/api/input', method: 'POST', body: { accountId: miniPeekAccId, x, y } });
    setTimeout(() => { if (miniPeekAccId) peekMiniAccount(miniPeekAccId); }, 380);
  };

  // Auto-Venda Outland (estrito: somente C2 e C3)
  $('#btn-autosell-sel-c2').onclick = () => {
    autoSellViewAccId = 'c2';
    autoSellFormAccountId = null;
    dispatchAutoSellCommand({ action: 'sync', accountId: 'c2' });
    renderAutoSellPanel();
  };
  $('#btn-autosell-sel-c3').onclick = () => {
    autoSellViewAccId = 'c3';
    autoSellFormAccountId = null;
    dispatchAutoSellCommand({ action: 'sync', accountId: 'c3' });
    renderAutoSellPanel();
  };
  $('#btn-autosell-go-c2').onclick = () => {
    autoSellViewAccId = 'c2';
    autoSellFormAccountId = null;
    dispatchAutoSellCommand({ action: 'sync', accountId: 'c2' });
    renderAutoSellPanel();
  };
  $('#btn-autosell-go-c3').onclick = () => {
    autoSellViewAccId = 'c3';
    autoSellFormAccountId = null;
    dispatchAutoSellCommand({ action: 'sync', accountId: 'c3' });
    renderAutoSellPanel();
  };
  $('#btn-autosell-toggle').onclick = () => dispatchAutoSellCommand({ action: 'toggle-enabled', accountId: autoSellViewAccId });
  $('#btn-autosell-sync').onclick = () => dispatchAutoSellCommand({ action: 'sync', accountId: autoSellViewAccId });
  $('#btn-autosell-step').onclick = () => dispatchAutoSellCommand({ action: 'step', accountId: autoSellViewAccId });
  $('#btn-autosell-clear-log').onclick = () => dispatchAutoSellCommand({ action: 'clear-log', accountId: autoSellViewAccId });
  [
    '#as-start-price', '#as-drop-step', '#as-floor-price',
    '#as-drop-hours', '#as-listing-days', '#as-max-slots',
    '#as-max-level', '#as-exclude-p5', '#as-exclude-equipped',
  ].forEach((sel) => {
    const node = $(sel);
    if (node) node.addEventListener('change', () => readAutoSellFormIntoRule(autoSellViewAccId));
  });

  // Agente PvP Top 500 (0-Token + Troca de Modelos com Memória Compartilhada)
  const applyPvpActionResult = (r) => {
    if (r?.state) {
      pvpAgentState = r.state;
      renderPvpAgentPanel();
    }
    return r;
  };
  const savePvpAgentConfigUi = async (patch = {}) => {
    const cur = pvpAgentState?.config || pvpOptMod?.DEFAULT_AGENT_CONFIG || {};
    const provider = $('#sel-pvp-ag-provider')?.value || cur.aiProvider || 'local';
    const rawKey = $('#inp-pvp-ag-apikey')?.value?.trim() || '';
    const apiKeys = rawKey && ['claude', 'codex', 'gemini'].includes(provider) ? { [provider]: rawKey } : null;
    if (apiKeys && $('#inp-pvp-ag-apikey')) $('#inp-pvp-ag-apikey').value = '';
    const r = await hub.pvpAgentAction({
      action: 'set-config',
      config: {
        enabled: !!cur.enabled,
        autoApply: !!$('#chk-pvp-ag-autoapply')?.checked,
        goalRank: Number($('#inp-pvp-ag-goal')?.value) || 500,
        minMatchesBeforeSwitch: Number($('#inp-pvp-ag-min-matches')?.value) || 3,
        lossStreakTrigger: Number($('#inp-pvp-ag-streak')?.value) || 2,
        saveCooldownSec: Number($('#inp-pvp-ag-cooldown')?.value) || 20,
        aiProvider: provider,
        aiMode: $('#sel-pvp-ag-mode')?.value || 'api',
        aiModel: $('#inp-pvp-ag-model')?.value?.trim() || '',
        aiTrigger: $('#sel-pvp-ag-trigger')?.value || 'manual',
        aiMaxCallsPerDay: Number($('#inp-pvp-ag-maxcalls')?.value ?? 5),
        aiMaxTokensPerDay: Number($('#inp-pvp-ag-maxtokens')?.value ?? 25000),
        aiEveryNMatches: Number($('#inp-pvp-ag-everyn')?.value) || 10,
        aiMinIntervalMin: Number($('#inp-pvp-ag-minint')?.value) || 30,
        ...patch,
      },
      apiKeys,
    });
    return applyPvpActionResult(r);
  };
  if ($('#btn-pvp-ag-toggle')) {
    $('#btn-pvp-ag-toggle').onclick = () => savePvpAgentConfigUi({ enabled: !pvpAgentState?.config?.enabled });
  }
  if ($('#btn-pvp-ag-eval')) {
    $('#btn-pvp-ag-eval').onclick = async () => applyPvpActionResult(await hub.pvpAgentAction({ action: 'evaluate', apply: true }));
  }
  if ($('#btn-pvp-ag-sync')) {
    $('#btn-pvp-ag-sync').onclick = async () => applyPvpActionResult(await hub.pvpAgentAction({ action: 'sync-game' }));
  }
  if ($('#btn-pvp-ag-top200')) {
    $('#btn-pvp-ag-top200').onclick = async () => applyPvpActionResult(await hub.pvpAgentAction({ action: 'refresh-top200' }));
  }
  if ($('#btn-pvp-ag-ollama-refresh')) {
    $('#btn-pvp-ag-ollama-refresh').onclick = async () => applyPvpActionResult(await hub.pvpAgentAction({ action: 'refresh-ollama' }));
  }
  if ($('#btn-pvp-ag-consult-ai')) {
    $('#btn-pvp-ag-consult-ai').onclick = async () => {
      pvpAiLastError = '';
      await savePvpAgentConfigUi({});
      const r = await hub.pvpAgentAction({ action: 'consult-ai', autoApply: !!$('#chk-pvp-ag-autoapply')?.checked });
      if (r && !r.ok && r.error) {
        pvpAiLastError = String(r.error);
        addFarmEvent('info', `Agente PvP IA: ${r.error}`, 'c1');
      } else {
        pvpAiLastError = '';
      }
      applyPvpActionResult(r);
    };
  }
  if ($('#btn-pvp-ag-copy-prompt')) {
    $('#btn-pvp-ag-copy-prompt').onclick = () => {
      const p = pvpAgentState?.promptPreview || '';
      if (!p) return;
      hub.copyText(p);
      const b = $('#btn-pvp-ag-copy-prompt');
      b.textContent = `✓ ~${pvpAgentState?.promptTokensEst || 0} tok`;
      setTimeout(() => { b.textContent = 'Copiar Prompt'; }, 1600);
    };
  }
  if ($('#btn-pvp-ag-apply-ext')) {
    $('#btn-pvp-ag-apply-ext').onclick = async () => {
      const raw = $('#txt-pvp-ag-ext-json')?.value || '';
      const label = $('#inp-pvp-ag-ext-label')?.value?.trim() || 'externo-chat';
      const r = await hub.pvpAgentAction({ action: 'apply-external-json', rawText: raw, modelLabel: label });
      if (r?.ok && $('#txt-pvp-ag-ext-json')) $('#txt-pvp-ag-ext-json').value = '';
      if (r && !r.ok && r.error) pvpAiLastError = String(r.error);
      else pvpAiLastError = '';
      applyPvpActionResult(r);
    };
  }
  if ($('#btn-pvp-ag-clear-log')) {
    $('#btn-pvp-ag-clear-log').onclick = async () => applyPvpActionResult(await hub.pvpAgentAction({ action: 'clear-log' }));
  }
  if ($('#btn-pvp-ag-reset-budget')) {
    $('#btn-pvp-ag-reset-budget').onclick = async () => {
      pvpAiLastError = '';
      applyPvpActionResult(await hub.pvpAgentAction({ action: 'reset-ai-budget' }));
    };
  }
  if ($('#btn-pvp-ag-toggle-autoqueue')) {
    $('#btn-pvp-ag-toggle-autoqueue').onclick = async () => {
      const nextVal = !(pvpAgentState?.live?.pvpAutoFila === true);
      applyPvpActionResult(await hub.pvpAgentAction({ action: 'set-game-autoqueue', enabled: nextVal }));
    };
  }
  [
    '#chk-pvp-ag-autoapply', '#inp-pvp-ag-goal', '#inp-pvp-ag-min-matches',
    '#inp-pvp-ag-streak', '#inp-pvp-ag-cooldown', '#sel-pvp-ag-provider',
    '#sel-pvp-ag-mode', '#inp-pvp-ag-model', '#sel-pvp-ag-trigger',
    '#inp-pvp-ag-maxcalls', '#inp-pvp-ag-maxtokens', '#inp-pvp-ag-everyn', '#inp-pvp-ag-minint', '#inp-pvp-ag-apikey',
  ].forEach((sel) => {
    const node = $(sel);
    if (node) node.addEventListener('change', () => savePvpAgentConfigUi({}));
  });

  const saveFlipConfigUi = async (patch = {}) => {
    const r = await hub.flipAction({
      action: 'set-config',
      config: {
        minNota: Number($('#inp-flip-min-nota')?.value ?? 3.7),
        notaMode: $('#sel-flip-nota-mode')?.value || 'purchase',
        minDiscountPct: Number($('#inp-flip-min-disc')?.value ?? 15),
        maxBuyPriceGold: parseFlipGoldField('#inp-flip-max-buy', 40_000_000),
        dailyBudgetGold: parseFlipGoldField('#inp-flip-daily-budget', 120_000_000),
        maxDailyBuys: Number($('#inp-flip-max-daily-buys')?.value ?? 3),
        reserveMinGold: parseFlipGoldField('#inp-flip-reserve', 20_000_000),
        maxFlipStock: Number($('#inp-flip-max-stock')?.value ?? 3),
        minNetProfitGold: parseFlipGoldField('#inp-flip-min-profit', 25_000_000),
        minRoiPct: Number($('#inp-flip-min-roi')?.value ?? 35),
        minSalesPerDay: Number($('#inp-flip-min-liq')?.value ?? 1.0),
        useBagStonesCostMode: $('#sel-flip-stone-mode')?.value || 'market',
        listingDays: Number($('#inp-flip-days')?.value ?? 10),
        maxBuyLevel: Number($('#inp-flip-max-lv')?.value ?? 650),
        pollEnabled: $('#chk-flip-poll')?.checked !== false,
        allowFinalLowLevel: $('#chk-flip-final-low')?.checked !== false,
        allowRetainedSnipe: $('#chk-flip-retain')?.checked !== false,
        allowP5: !!$('#chk-flip-allow-p5')?.checked,
        ...patch,
      },
    });
    if (r?.state) { flipState = r.state; renderFlipPanel(); }
    if (patch.autoBuyEnabled === true) showDeckToast('Auto-Compra Flip ativada com travas de segurança.', 'ok');
    else if (patch.autoBuyEnabled === false) showDeckToast('Auto-Compra Flip pausada (modo Só Radar).', 'warn');
  };

  if ($('#btn-flip-autobuy-toggle')) {
    $('#btn-flip-autobuy-toggle').onclick = () => saveFlipConfigUi({ autoBuyEnabled: !(flipState?.config?.autoBuyEnabled) });
  }
  if ($('#btn-flip-sync-now')) {
    $('#btn-flip-sync-now').onclick = async () => {
      const btn = $('#btn-flip-sync-now');
      btn.disabled = true;
      btn.textContent = 'Sync...';
      try {
        const r = await hub.flipAction({ action: 'sync-now' });
        if (r?.state) { flipState = r.state; renderFlipPanel(); }
        showDeckToast('Sincronização Flip iniciada (Pedras + Histórico ao vivo).', 'ok');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Sincronizar';
      }
    };
  }
  if ($('#btn-flip-filter-all')) {
    $('#btn-flip-filter-all').onclick = () => { flipRankFilter = 'all'; renderFlipPanel(); };
  }
  if ($('#btn-flip-filter-live')) {
    $('#btn-flip-filter-live').onclick = () => { flipRankFilter = 'live'; renderFlipPanel(); };
  }
  if ($('#btn-flip-opp-all')) {
    $('#btn-flip-opp-all').onclick = () => { flipOppFilter = 'all'; renderFlipPanel(); };
  }
  if ($('#btn-flip-opp-deals')) {
    $('#btn-flip-opp-deals').onclick = () => { flipOppFilter = 'deals'; renderFlipPanel(); };
  }
  if ($('#btn-flip-opp-note')) {
    $('#btn-flip-opp-note').onclick = () => { flipOppFilter = 'note'; renderFlipPanel(); };
  }
  if ($('#sel-flip-sort')) {
    $('#sel-flip-sort').addEventListener('change', () => {
      flipOppSort = $('#sel-flip-sort').value || 'score';
      renderFlipPanel();
    });
  }
  if ($('#inp-flip-search')) {
    let flipSearchTimer = null;
    $('#inp-flip-search').addEventListener('input', () => {
      clearTimeout(flipSearchTimer);
      flipSearchTimer = setTimeout(() => {
        flipOppSearch = $('#inp-flip-search').value || '';
        renderFlipPanel();
      }, 120);
    });
  }
  if ($('#btn-flip-clear-log')) {
    $('#btn-flip-clear-log').onclick = async () => {
      const r = await hub.flipAction({ action: 'clear-log' });
      if (r?.state) { flipState = r.state; renderFlipPanel(); }
    };
  }
  [
    '#inp-flip-min-nota', '#sel-flip-nota-mode', '#inp-flip-min-disc', '#inp-flip-max-buy', '#inp-flip-daily-budget',
    '#inp-flip-max-daily-buys', '#inp-flip-reserve', '#inp-flip-max-stock', '#inp-flip-min-profit',
    '#inp-flip-min-roi', '#inp-flip-min-liq', '#sel-flip-stone-mode', '#inp-flip-days', '#inp-flip-max-lv',
    '#chk-flip-poll', '#chk-flip-final-low', '#chk-flip-retain', '#chk-flip-allow-p5',
  ].forEach((sel) => {
    const node = $(sel);
    if (node) node.addEventListener('change', () => saveFlipConfigUi({}));
  });
  if ($('#tab-flip')) {
    $('#tab-flip').addEventListener('click', async (ev) => {
      const buyBtn = ev.target.closest?.('[data-flip-buy]');
      if (buyBtn) {
        const r = await hub.flipAction({ action: 'buy-now', anuncioId: Number(buyBtn.dataset.flipBuy) });
        if (r?.state) { flipState = r.state; renderFlipPanel(); }
        showDeckToast(r?.ok ? 'Pedido de compra enviado à C1.' : (r?.error || 'Falha ao enviar compra.'), r?.ok ? 'ok' : 'err');
        return;
      }
      const openBtn = ev.target.closest?.('[data-flip-open]');
      if (openBtn && !openBtn.disabled) {
        openBtn.disabled = true;
        const prevTxt = openBtn.textContent;
        openBtn.textContent = '...';
        try {
          await openDealInMarket({
            sourceAccountId: 'c1',
            anuncioId: Number(openBtn.dataset.flipOpen),
            nome: openBtn.dataset.flipName || '',
            speciesId: Number(openBtn.dataset.flipSid) || 0,
          });
        } finally {
          openBtn.disabled = false;
          openBtn.textContent = prevTxt;
        }
        return;
      }
      const evoBtn = ev.target.closest?.('[data-flip-evolve]');
      if (evoBtn && !evoBtn.disabled) {
        const r = await hub.flipAction({
          action: 'evolve-now',
          pokemonId: evoBtn.dataset.flipEvolve,
          alvoId: Number(evoBtn.dataset.alvoId),
          stoneId: Number(evoBtn.dataset.stoneId),
          reqLevel: Number(evoBtn.dataset.reqLv),
        });
        if (r?.state) { flipState = r.state; renderFlipPanel(); }
        showDeckToast(r?.ok ? 'Evolução enviada à C1!' : (r?.error || 'Falha ao evoluir.'), r?.ok ? 'ok' : 'err');
      }
    });
  }

  if ($('#tab-strategy')) {
    const saveStrategyConfigUi = async () => {
      if (!stratMod || typeof hub.strategyAction !== 'function') return;
      const pv = stratMod.parseValorCurto;
      const patch = {
        goals: {
          zmove_tyra: { priority: Number($('#inp-sg-zm-prio')?.value) || 1, maxOrbs: Number($('#inp-sg-zm-orbs')?.value) || 3000 },
          bicicletas: { priority: Number($('#inp-sg-bk-prio')?.value) || 2, maxGold: pv($('#inp-sg-bk-gold')?.value, 6_500_000_000) },
          xp_levels: {
            priority: Number($('#inp-sg-xp-prio')?.value) || 3,
            targets: {
              c1: Number($('#inp-sg-lv-c1')?.value) || 4000,
              c2: Number($('#inp-sg-lv-c2')?.value) || 2000,
              c3: Number($('#inp-sg-lv-c3')?.value) || 2000,
              c4: Number($('#inp-sg-lv-c4')?.value) || 2000,
            },
          },
          shiny_farmers: { priority: Number($('#inp-sg-sh-prio')?.value) || 4 },
          mega_tyra: { enabled: !!$('#chk-sg-mega-en')?.checked },
        },
        outland: {
          minFarmEventPct: Number($('#inp-so-min-farm')?.value ?? 20),
          accountMinFarmPct: { c1: Number($('#inp-so-min-c1')?.value ?? 50) },
          assumedKillsPerHour: Number($('#inp-so-kills')?.value) || 2400,
          ignoreIfXpEventHigher: !!$('#chk-so-xp-first')?.checked,
        },
        buyRadar: {
          zmoveMaxUnitGold: pv($('#inp-sb-zm-gold')?.value, 1_750_000_000),
          zmoveMaxUnitOrbs: Number($('#inp-sb-zm-orbs')?.value) || 280,
          bikeMaxGold: pv($('#inp-sb-bk-gold')?.value, 6_000_000_000),
          bikeMaxOrbs: Number($('#inp-sb-bk-orbs')?.value) || 880,
          shinyMaxOrbs: Number($('#inp-sb-sh-orbs')?.value) || 1800,
          shinyMinNota: Number($('#inp-sb-sh-nota')?.value) || 4.5,
          shinyIncludePreEvo: !!$('#chk-sb-sh-pre')?.checked,
        },
      };
      const r = await hub.strategyAction({ action: 'set-config', config: patch });
      if (r?.state) {
        strategyState = r.state;
        renderStrategyPanel();
        updateTabDots();
      }
    };

    $('#strat-subtabs')?.addEventListener('click', (ev) => {
      const btn = ev.target.closest?.('.chip-filter[data-sub]');
      if (btn) setStrategySubTab(btn.dataset.sub);
    });

    if ($('#btn-strat-sync-market')) {
      $('#btn-strat-sync-market').onclick = async () => {
        const r = await hub.strategyAction({ action: 'sync-market-items' });
        if (r?.state) { strategyState = r.state; renderStrategyPanel(); }
        showDeckToast(r?.ok ? 'Sincronizando cotações ao vivo (market.itens + Z-Move)...' : (r?.error || 'Falha ao sincronizar mercado.'), r?.ok ? 'ok' : 'err');
      };
    }
    if ($('#btn-strat-scan-shiny')) {
      $('#btn-strat-scan-shiny').onclick = async () => {
        const r = await hub.strategyAction({ action: 'scan-shiny-farmers' });
        if (r?.state) { strategyState = r.state; renderStrategyPanel(); }
        showDeckToast(r?.ok ? `Varrendo ${r.queued || 0} espécies Shiny Farmers (somente alerta)...` : (r?.error || 'Falha ao iniciar varredura.'), r?.ok ? 'ok' : 'err');
      };
    }
    if ($('#btn-strat-go-evxp')) {
      $('#btn-strat-go-evxp').onclick = () => {
        switchTab('farm');
        const fold = $('#fold-event-xp');
        if (fold) fold.open = true;
      };
    }

    [
      '#inp-sg-zm-prio', '#inp-sg-zm-orbs', '#inp-sg-bk-prio', '#inp-sg-bk-gold',
      '#inp-sg-xp-prio', '#inp-sg-sh-prio', '#inp-sg-lv-c1', '#inp-sg-lv-c2', '#inp-sg-lv-c3', '#inp-sg-lv-c4',
      '#chk-sg-mega-en', '#inp-so-min-farm', '#inp-so-min-c1', '#inp-so-kills', '#chk-so-xp-first',
      '#inp-sb-zm-gold', '#inp-sb-zm-orbs', '#inp-sb-bk-gold', '#inp-sb-bk-orbs', '#inp-sb-sh-orbs', '#inp-sb-sh-nota', '#chk-sb-sh-pre',
    ].forEach((sel) => {
      const node = $(sel);
      if (node) node.addEventListener('change', () => saveStrategyConfigUi());
    });

    $('#tab-strategy').addEventListener('click', async (ev) => {
      const openItemBtn = ev.target.closest?.('[data-strat-open-item]');
      if (openItemBtn) {
        await openDealInMarket({
          sourceAccountId: 'c1',
          tipo: openItemBtn.dataset.stratOpenTipo || 'item',
          itemId: Number(openItemBtn.dataset.stratOpenItem) || 0,
          anuncioId: 0,
          nome: openItemBtn.dataset.stratOpenName || '',
        });
        return;
      }
      const openPkBtn = ev.target.closest?.('[data-strat-open-pk]');
      if (openPkBtn) {
        await openDealInMarket({
          sourceAccountId: 'c1',
          tipo: 'pokemon',
          anuncioId: Number(openPkBtn.dataset.stratOpenPk) || 0,
          nome: openPkBtn.dataset.stratOpenName || '',
          speciesId: Number(openPkBtn.dataset.stratOpenSid) || 0,
        });
        return;
      }
      const goXpBtn = ev.target.closest?.('[data-strat-go-xp]');
      if (goXpBtn && !goXpBtn.disabled) {
        goXpBtn.disabled = true;
        try {
          const r = await hub.strategyAction({
            action: 'apply-xp-zone',
            accountId: goXpBtn.dataset.stratGoXp,
            slug: goXpBtn.dataset.stratSlug,
          });
          showDeckToast(r?.ok ? `Zona ${goXpBtn.dataset.stratSlug} enviada para ${String(goXpBtn.dataset.stratGoXp).toUpperCase()}.` : (r?.error || 'Falha ao trocar zona.'), r?.ok ? 'ok' : 'err');
        } finally {
          goXpBtn.disabled = false;
        }
      }
    });
  }

  if ($('#btn-radar-open-strat-buy')) {
    $('#btn-radar-open-strat-buy').onclick = () => {
      switchTab('strategy');
      setStrategySubTab('buy');
    };
  }
  if ($('#btn-farm-open-strategy')) {
    $('#btn-farm-open-strategy').onclick = () => {
      switchTab('strategy');
      setStrategySubTab('goals');
    };
  }

  boot();
})();
