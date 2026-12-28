const { app, BrowserWindow, WebContentsView, ipcMain, shell, session, Notification } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lanBridge = require('./shared/lan-bridge');
const autosell = require('./shared/autosell');
const routines = require('./shared/routines');
const twitchKick = require('./shared/twitch-kick-service');
const towerCounter = require('./shared/tower-counter');
const houseSeller = require('./shared/house-seller');
const aoeGoal = require('./shared/aoe-goal');
const eventXpFarm = require('./shared/event-xp-farm');
const { PvpAgentService } = require('./shared/pvp-agent-service');
const flipPlanner = require('./shared/flip-planner');
const { FlipService } = require('./shared/flip-service');
const mobileStatus = require('./shared/mobile-status');
const strategyPlanner = require('./shared/strategy-planner');
const evaluator = require('./shared/evaluator');
const huntAdvisor = require('./shared/hunt-advisor');

const IS_MINI = process.argv.includes('--mini') || process.env.POKEIDLE_MINI === '1';
const NO_GPU = process.argv.includes('--no-gpu') || process.env.POKEIDLE_NO_GPU === '1';
const IS_SMOKE = process.env.POKEIDLE_HUB_SMOKE === '1';

if (process.env.POKEIDLE_HUB_USER_DATA) {
  app.setPath('userData', process.env.POKEIDLE_HUB_USER_DATA);
} else if (IS_SMOKE) {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'pokeidle-hub-smoke-')));
} else if (IS_MINI && process.platform === 'linux') {
  // Isola o userData do PokeIdle Mini no Linux para nunca colidir com o SingletonLock do app da Twitch (~/.config/Electron)
  const miniDir = path.join(app.getPath('appData'), 'pokeidle-hub-mini');
  try { fs.mkdirSync(miniDir, { recursive: true }); } catch {}
  app.setPath('userData', miniDir);
}

if (!IS_SMOKE && !app.requestSingleInstanceLock()) {
  console.error(`[PokeIdle Hub] Outra instancia ja esta rodando no perfil: ${app.getPath('userData')}`);
  app.exit(0);
  process.exit(0);
}

if (NO_GPU) {
  app.disableHardwareAcceleration();
}

// Mantém temporizadores e WebSocket ativos mesmo com vídeo oculto, janela minimizada ou coberta por btop/RustDesk
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch('disable-speech-api');
app.commandLine.appendSwitch('disable-client-side-phishing-detection');
if (IS_MINI) {
  // No Mini-PC (Linux/Xfce/RustDesk), impede suspensão de renderers ocultos; no PC Principal o setBackgroundThrottling(false) por view basta sem travar GPU
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('mute-audio');
  app.commandLine.appendSwitch('enable-low-end-device-mode');
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=224');
  app.commandLine.appendSwitch('disk-cache-size', '16777216');
  app.commandLine.appendSwitch('media-cache-size', '1048576');
  app.commandLine.appendSwitch('disable-background-networking');
}
app.commandLine.appendSwitch('log-level', '3');

// Flags leves críticas para Mini-PC Debian / baixo hardware
if (process.platform === 'linux' || IS_MINI) {
  app.commandLine.appendSwitch('disable-dev-shm-usage');
  app.commandLine.appendSwitch('disable-smooth-scrolling');
  app.commandLine.appendSwitch('disable-breakpad');
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
  app.commandLine.appendSwitch('no-default-browser-check');
  app.commandLine.appendSwitch(
    'disable-features',
    'BackForwardCache,Translate,OptimizationHints,MediaRouter,CalculateNativeWinOcclusion',
  );
}

const ACCOUNT_SLOTS = [
  { id: 'c1', label: 'C1 Principal', role: 'Principal (XP/PvP)', partition: 'persist:pokeidle-principal' },
  { id: 'c2', label: 'C2 Outland', role: 'Outland 6', partition: 'persist:pokeidle-conta2' },
  { id: 'c3', label: 'C3 Outland', role: 'Outland 6', partition: 'persist:pokeidle-conta3' },
  { id: 'c4', label: 'C4 Shiny', role: 'Farm Shiny', partition: 'persist:pokeidle-conta4' },
];
const GAME_URL = 'https://pokeidle.io/app';
const UI_PRELOAD = path.join(__dirname, 'preload.js');
const GAME_PRELOAD = path.join(__dirname, 'game-preload.js');
const KICK_PRELOAD = path.join(__dirname, 'kick-preload.js');
const HUNT_EXT_DIR = path.join(__dirname, 'extensions', 'hunt-for-pokeidle');
const ROTOM_EXT_DIR = path.join(__dirname, 'extensions', 'rotom-sniper');
const RADAR_EXT_DIR = path.join(__dirname, 'extensions', 'radar-de-mercado');
const EXTENSION_DIRS = { hunt: HUNT_EXT_DIR, rotom: ROTOM_EXT_DIR, radar: RADAR_EXT_DIR };
const APP_ICON = path.join(__dirname, 'assets', 'pokeidle.png');
const WATCHLIST_FILE = () => path.join(app.getPath('userData'), IS_MINI ? 'pokeidle-mini-config.json' : 'pokeidle-hub-config.json');

const MINI_BLOCKED_HOSTS = new Set([
  'www.googletagmanager.com',
  'googletagmanager.com',
  'www.google-analytics.com',
  'google-analytics.com',
  'analytics.google.com',
  'region1.google-analytics.com',
  'connect.facebook.net',
  'www.facebook.com',
]);
const MINI_BLOCKED_URL_PATTERNS = [
  ...[...MINI_BLOCKED_HOSTS].map((h) => `*://${h}/*`),
  '*://pokeidle.io/*.mp3*',
  '*://pokeidle.io/*.ogg*',
  '*://pokeidle.io/*.wav*',
  '*://pokeidle.io/midia/*',
];

if (process.platform === 'win32') {
  app.setAppUserModelId('PokeIdle.Hub');
}

let mainWindow = null;
let activeAccountId = IS_MINI ? 'c2' : 'c1';
let autoReloadEnabled = true;
let huntExtEnabled = !IS_MINI;
let rotomExtEnabled = !IS_MINI;
let radarExtEnabled = !IS_MINI;
let ultraLightEnabled = IS_MINI;
let lowPowerMode = false;
let lanEnabled = IS_MINI;
let lanPort = Number(process.env.POKEIDLE_LAN_PORT) || 4789;
let lanToken = '';
let lanServerHandle = null;
let lanServerInfo = { ok: false, port: lanPort, ips: lanBridge.getLanIps(), token: '' };
let lastGameBounds = { x: 0, y: 78, width: 1000, height: 800 };

// ── Rotinas, Drops Outland, Modo Baixo Consumo, Twitch/Kick e HUD Flutuante ──
const OVERLAY_PRELOAD = path.join(__dirname, 'overlay', 'overlay-preload.js');
const OVERLAY_HTML = path.join(__dirname, 'overlay', 'index.html');
const ROOT_PROJECT_DIR = path.resolve(__dirname, '..');

let routineSettings = {
  vipWarnHours: 48,
  minPotions: 30,
  minRevives: 15,
  autoClaimBattlePass: true,
  autoRedeemTwitch: !IS_MINI,
  autoRedeemKickC1: false,
  bonusPrefs: twitchKick.normalizarBonusPrefs(null),
  kickManualChannels: ['', ''],
};

let overlayPrefs = {
  visible: false,
  collapsed: false,
  x: null,
  y: null,
  width: 320,
  height: 410,
};

let overlayWindow = null;
let overlayBroadcastTimer = null;
let kickVisibleSlot = null; // null = 2º plano oculto; 0 ou 1 = visível dentro do Deck (#game-pane)
const kickSlots = [
  { index: 0, view: null, active: false, channelSlug: '', channelName: '', points: null, planned: [], status: IS_MINI ? 'atencao' : 'pendente', error: IS_MINI ? 'Kick desativado no Mini-PC.' : null, url: '', isLive: null, viewers: 0, videoPlaying: null, lastVideoTime: 0, videoStallCount: 0, lastPointsGainAt: 0, lastReloadAt: 0, startedAt: 0 },
  { index: 1, view: null, active: false, channelSlug: '', channelName: '', points: null, planned: [], status: IS_MINI ? 'atencao' : 'pendente', error: IS_MINI ? 'Kick desativado no Mini-PC.' : null, url: '', isLive: null, viewers: 0, videoPlaying: null, lastVideoTime: 0, videoStallCount: 0, lastPointsGainAt: 0, lastReloadAt: 0, startedAt: 0 },
];
const kickOfflineUntilBySlug = {};
const kickNoRewardUntilBySlug = {};
let kickDiscoveredLive = [];
let kickDiscoveredLiveAt = 0;
let kickPartnerSourceLabel = '';
const appBootAt = Date.now();

// Monitor PvP & Ranking ao vivo (atualiza via WS do jogo + Tracker oficial)
let pvpMonitorState = {
  nick: 'sucodesaco',
  posicao: null,
  pontos: null,
  tierNome: '',
  vitorias: null,
  derrotas: null,
  winrate: null,
  decaiEm: null,
  emFila: false,
  ultimasPartidas: [],
  startPosicao: null,
  startPontos: null,
  startVitorias: null,
  startDerrotas: null,
  source: '',
  updatedAt: 0,
  error: null,
};
let pvpMonitorTimer = null;
let kickC1State = {
  allowed: !IS_MINI,
  accountId: 'c1',
  maxLives: twitchKick.KICK_MAX_LIVES,
  status: IS_MINI ? 'atencao' : 'pendente',
  lastCheckAt: 0,
  lastRedeemAt: 0,
  error: IS_MINI ? 'Kick desativado no Mini-PC (apenas PC principal · Conta 1).' : null,
};

let redeemLedger = {};
let twitchState = {
  checking: false,
  redeeming: false,
  lastCheckAt: 0,
  lastRedeemAt: 0,
  error: null,
  accounts: {},
};

let remoteMiniConfig = { endpoint: '', token: '' };
let remoteMiniRoutines = null;
let remoteMiniOnline = false;
let remoteMiniLastSyncAt = 0;
let remoteMiniPollTimer = null;
let remoteMiniPollBusy = false;
let miniCacheTrimTimer = null;
const miniTransferVerifyByAccount = {};
const miniTransferTimersByAccount = {};
const miniHealthAlertCooldown = {};
const mobileReturnInFlightByAccount = new Set();
const pendingMarketDealByAccount = new Map();

function createEmptyRoutineRuntime() {
  return {
    zone: '',
    noCentro: false,
    inTower: false,
    pvpAutoFila: null,
    pvpEmFila: null,
    level: 0,
    nick: '',
    serverOffsetMs: 0,
    vip: null,
    passe: null,
    automation: null,
    items: null,
    itemCatalog: [],
    partyPokemons: [],
    pokeXpBaselines: {},
    bicicleta: null,
    guildBonusPct: 0,
    extBestXpSlug: '',
    twitch: null,
    kick: null,
    voteData: null,
    voteError: null,
    voteCreditedAt: 0,
    lastPassClaimResult: null,
    lastPassClaimAttemptAt: 0,
    vipNotifiedKey: '',
    updatedAt: 0,
  };
}

const routineRuntimeByAccount = {
  c1: createEmptyRoutineRuntime(),
  c2: createEmptyRoutineRuntime(),
  c3: createEmptyRoutineRuntime(),
  c4: createEmptyRoutineRuntime(),
};

let dropsStore = { recent: [], totalsByAccount: {} };
let routinesSchedulerTimer = null;
let kickAutoRedeemTimer = null;
let twitchAutoRedeemTimer = null;
let twitchAutoCheckBusy = false;
let kickAutoRedeemBusy = false;
let kickManuallyStopped = false;
let lastKickPartnerSweepAt = 0;
let routineTickBusy = false;

// ── Auto-Counter da Torre (Somente Equipe · team.active) ─────────────────────
let towerConfig = towerCounter.normalizarConfigTorre(towerCounter.DEFAULT_TOWER_CONFIG);
let aoeGoalConfig = aoeGoal.normalizarConfigMetaAoe(aoeGoal.DEFAULT_AOE_GOAL_CONFIG);
let strategyConfig = strategyPlanner.normalizarConfigEstrategia(strategyPlanner.DEFAULT_STRATEGY_CONFIG);
let strategyScanTimer = null;
let strategyScanStatus = { running: false, progress: '', lastAt: 0 };

// ── Automação Evento XP (Contas Alternativas C2–C4) ─────────────────────────
let eventXpConfig = eventXpFarm.normalizarConfigEventoXp(eventXpFarm.DEFAULT_EVENT_XP_CONFIG);
let huntsCatalogCache = [];
let huntsFullCatalogCache = [];
let huntConstsCache = {};
let lastHuntCatalogDiskSaveAt = 0;

function huntCatalogCacheFile() {
  return path.join(app.getPath('userData'), 'hunt-catalog-cache.json');
}

function carregarHuntCatalogCacheDisco() {
  try {
    const p = huntCatalogCacheFile();
    if (!fs.existsSync(p)) return;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (Array.isArray(raw?.huntsFull) && raw.huntsFull.length) huntsFullCatalogCache = raw.huntsFull;
    if (raw?.consts && typeof raw.consts === 'object') huntConstsCache = raw.consts;
  } catch {}
}

function salvarHuntCatalogCacheDisco() {
  const now = Date.now();
  if (now - lastHuntCatalogDiskSaveAt < 30_000) return;
  lastHuntCatalogDiskSaveAt = now;
  try {
    fs.promises.writeFile(
      huntCatalogCacheFile(),
      JSON.stringify({ savedAt: now, huntsFull: huntsFullCatalogCache, consts: huntConstsCache }),
      'utf8',
    ).catch(() => {});
  } catch {}
}
let eventXpRememberedHome = {};
let remoteMiniEventXp = null;
let eventXpTickTimer = null;
const eventXpLog = [];
function createEmptyEventXpRuntime() {
  return {
    rememberedHomeSlug: '',
    extBestXpSlug: '',
    lastAutoXpSlug: '',
    swappedToXp: false,
    lastSwitchAt: 0,
    lastPlan: null,
    updatedAt: 0,
  };
}
const eventXpRuntimeByAccount = {
  c2: createEmptyEventXpRuntime(),
  c3: createEmptyEventXpRuntime(),
  c4: createEmptyEventXpRuntime(),
};

function getEventXpRuntime(accId) {
  const id = String(accId || 'c2').toLowerCase();
  if (!eventXpRuntimeByAccount[id]) eventXpRuntimeByAccount[id] = createEmptyEventXpRuntime();
  return eventXpRuntimeByAccount[id];
}

function appendEventXpLog(text) {
  const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  eventXpLog.unshift({ hora, text: String(text || '') });
  if (eventXpLog.length > 30) eventXpLog.pop();
}

function getLatestServerEventFromLocal() {
  let latestRaw = null;
  let offsetMs = 0;
  let bestAt = 0;
  for (const s of ACCOUNT_SLOTS) {
    const acc = accounts.get(s.id);
    const rt = getRoutineRuntime(s.id);
    if (!acc?.connected) continue;
    if ((rt.updatedAt || 0) >= bestAt && rt.evento !== undefined) {
      bestAt = rt.updatedAt || 0;
      latestRaw = rt.evento || null;
      offsetMs = Number(rt.serverOffsetMs) || 0;
    }
  }
  const serverNowMs = Date.now() - offsetMs;
  return eventXpFarm.normalizarEventoAtivo(latestRaw, serverNowMs);
}

function executarPassoEventoXpConta(accId) {
  const id = String(accId || '').toLowerCase();
  if (!eventXpFarm.ALT_ACCOUNT_IDS.includes(id)) return { action: 'none', reason: 'Conta fora de C2–C4.' };
  const acc = accounts.get(id);
  const rt = getRoutineRuntime(id);
  const rtEx = getEventXpRuntime(id);
  const connected = !!acc?.connected && !!acc?.view && !acc.view.webContents.isDestroyed();
  const wsReady = !!acc?.telemetry?.wsReady;
  const serverNowMs = Date.now() - (Number(rt.serverOffsetMs) || 0);
  const eventoInfo = rt.evento
    ? eventXpFarm.normalizarEventoAtivo(rt.evento, serverNowMs)
    : getLatestServerEventFromLocal();

  if (rtEx.extBestXpSlug) {
    rtEx.lastAutoXpSlug = rtEx.extBestXpSlug;
  }
  const rememberedHomeSlug = eventXpRememberedHome[id] || rtEx.rememberedHomeSlug || '';

  const plan = eventXpFarm.planejarAcaoContaEventoXp({
    accountId: id,
    config: eventXpConfig,
    runtime: {
      connected,
      wsReady,
      level: Number(rt.level || acc?.telemetry?.player?.level || 0) || 1,
      huntSlug: String(rt.zone || acc?.telemetry?.zone || ''),
      inTower: !!rt.inTower,
      inSafari: !!rt.inSafari,
      inBoss: !!rt.inBoss,
      inMistico: !!rt.inMistico,
      extBestXpSlug: rtEx.extBestXpSlug || '',
      lastAutoXpSlug: rtEx.lastAutoXpSlug || '',
      rememberedHomeSlug,
      swappedToXp: !!rtEx.swappedToXp,
      lastSwitchAt: Number(rtEx.lastSwitchAt) || 0,
    },
    eventoInfo,
    huntsCatalog: huntsCatalogCache,
    nowMs: Date.now(),
  });

  if (plan.rememberSlug && plan.rememberSlug !== eventXpRememberedHome[id]) {
    eventXpRememberedHome[id] = plan.rememberSlug;
    rtEx.rememberedHomeSlug = plan.rememberSlug;
    persistirEstadoContasConfig();
  }

  if (plan.action === 'switch_xp' && plan.targetSlug && acc?.view && !acc.view.webContents.isDestroyed()) {
    rtEx.swappedToXp = true;
    rtEx.lastSwitchAt = Date.now();
    acc.view.webContents.send('game:command', 'select-hunt', { slug: plan.targetSlug });
    appendEventXpLog(`${id.toUpperCase()} → Farm XP (${plan.targetSlug}) · ${plan.reason}`);
  } else if (plan.action === 'switch_home' && plan.targetSlug && acc?.view && !acc.view.webContents.isDestroyed()) {
    rtEx.swappedToXp = false;
    rtEx.lastSwitchAt = Date.now();
    acc.view.webContents.send('game:command', 'select-hunt', { slug: plan.targetSlug });
    appendEventXpLog(`${id.toUpperCase()} → Farm Padrão (${plan.targetSlug}) · ${plan.reason}`);
  }

  rtEx.lastPlan = plan;
  rtEx.updatedAt = Date.now();
  return plan;
}

function tickEventXpFarmMain() {
  if (IS_SMOKE) return;
  let changed = false;
  for (const id of eventXpFarm.ALT_ACCOUNT_IDS) {
    const acc = accounts.get(id);
    if (!acc?.connected) continue;
    const prevAction = getEventXpRuntime(id).lastPlan?.action || 'none';
    const prevMode = getEventXpRuntime(id).lastPlan?.targetMode || '';
    const prevSlug = getRoutineRuntime(id).zone || '';
    const plan = executarPassoEventoXpConta(id);
    if (plan.action === 'switch_xp' || plan.action === 'switch_home' || plan.action === 'remember_home' || plan.targetMode !== prevMode || prevAction !== plan.action || prevSlug !== (getRoutineRuntime(id).zone || '')) {
      changed = true;
    }
  }
  if (changed) broadcastEventXpState();
}

function buildLocalEventXpSnapshot() {
  const localEv = getLatestServerEventFromLocal();
  const byAcc = {};
  for (const id of eventXpFarm.ALT_ACCOUNT_IDS) {
    const acc = accounts.get(id);
    const rt = getRoutineRuntime(id);
    const rtEx = getEventXpRuntime(id);
    const connected = !!acc?.connected && !!acc?.view && !acc.view.webContents.isDestroyed();
    const wsReady = !!acc?.telemetry?.wsReady;
    const accCfg = eventXpConfig.accounts[id];
    const resolvedXp = eventXpFarm.resolverHuntXp({
      accConfig: accCfg,
      huntsCatalog: huntsCatalogCache,
      trainerLevel: Number(rt.level || acc?.telemetry?.player?.level || 1),
      extBestSlug: rtEx.extBestXpSlug || '',
      lastAutoXpSlug: rtEx.lastAutoXpSlug || '',
    });
    const decision = eventXpFarm.avaliarDecisaoEvento({
      config: eventXpConfig,
      accountId: id,
      eventoInfo: rt.evento ? eventXpFarm.normalizarEventoAtivo(rt.evento, Date.now() - (Number(rt.serverOffsetMs) || 0)) : localEv,
    });
    byAcc[id] = {
      accountId: id,
      label: ACCOUNT_SLOTS.find((s) => s.id === id)?.label || id.toUpperCase(),
      source: IS_MINI ? 'mini-pc' : 'local',
      connected,
      wsReady,
      nick: String(rt.nick || acc?.telemetry?.player?.nick || ''),
      level: Number(rt.level || acc?.telemetry?.player?.level || 0),
      currentHuntSlug: String(rt.zone || acc?.telemetry?.zone || ''),
      outlandTier: Number(rt.outlandTier) || 0,
      inTower: !!rt.inTower,
      inSafari: !!rt.inSafari,
      inBoss: !!rt.inBoss,
      homeHuntSlug: accCfg.homeHuntSlug || eventXpRememberedHome[id] || rtEx.rememberedHomeSlug || '',
      xpHuntSlugResolved: resolvedXp.slug || '',
      xpHuntSource: resolvedXp.source || 'none',
      xpHuntError: resolvedXp.error || null,
      swappedToXp: !!rtEx.swappedToXp,
      targetMode: decision.targetMode,
      reason: rtEx.lastPlan?.reason || decision.reason,
      updatedAt: rtEx.updatedAt || rt.updatedAt || 0,
    };
  }
  return {
    updatedAt: Date.now(),
    isMini: IS_MINI,
    config: eventXpFarm.normalizarConfigEventoXp(eventXpConfig),
    evento: localEv,
    huntsCount: huntsCatalogCache.length,
    huntsCatalog: huntsCatalogCache,
    rememberedHome: { ...eventXpRememberedHome },
    accounts: byAcc,
    log: eventXpLog.slice(0, 20),
  };
}

function buildCombinedEventXpSnapshot() {
  const local = buildLocalEventXpSnapshot();
  if (IS_MINI || !remoteMiniEventXp) return local;
  const remAccs = remoteMiniEventXp.accounts && typeof remoteMiniEventXp.accounts === 'object'
    ? remoteMiniEventXp.accounts
    : {};
  const mergedAccs = { ...local.accounts };
  for (const id of eventXpFarm.ALT_ACCOUNT_IDS) {
    const loc = local.accounts[id];
    const rem = remAccs[id];
    if (!loc?.connected && rem?.connected) {
      mergedAccs[id] = { ...rem, source: 'mini-pc' };
    }
  }
  let mergedEv = local.evento;
  if (!mergedEv?.active && remoteMiniEventXp.evento?.active) {
    mergedEv = remoteMiniEventXp.evento;
  }
  const remCatalog = Array.isArray(remoteMiniEventXp.huntsCatalog) ? remoteMiniEventXp.huntsCatalog : [];
  const catalog = huntsCatalogCache.length >= remCatalog.length ? huntsCatalogCache : remCatalog;
  const combinedLog = [...eventXpLog, ...(Array.isArray(remoteMiniEventXp.log) ? remoteMiniEventXp.log : [])].slice(0, 20);
  return {
    ...local,
    evento: mergedEv,
    huntsCount: catalog.length,
    huntsCatalog: catalog,
    accounts: mergedAccs,
    log: combinedLog,
  };
}

function broadcastEventXpState() {
  enviarParaUI('hub:event-xp-state', buildCombinedEventXpSnapshot());
  enviarParaOverlay();
}

async function syncEventXpWithMiniLan(endpointOverride, tokenOverride) {
  const endpoint = endpointOverride || remoteMiniConfig.endpoint;
  const token = tokenOverride || remoteMiniConfig.token;
  if (IS_MINI || IS_SMOKE || !endpoint || !token) return null;
  const r = await lanBridge.callLanApi(
    endpoint,
    token,
    '/api/event-xp',
    'POST',
    {
      action: 'sync-config',
      config: eventXpConfig,
      rememberedHome: eventXpRememberedHome,
      huntsCatalog: huntsCatalogCache,
    },
  ).catch(() => null);
  if (r?.ok && r.state) {
    remoteMiniEventXp = r.state;
    broadcastEventXpState();
  }
  return r;
}
const towerRuntimeByAccount = {
  c1: createEmptyTowerRuntime(),
  c2: createEmptyTowerRuntime(),
  c3: createEmptyTowerRuntime(),
  c4: createEmptyTowerRuntime(),
};

function createEmptyTowerRuntime() {
  return {
    inTower: false,
    noCentro: false,
    torre: null,
    towerInfo: null,
    trainerLevel: 0,
    activeId: null,
    postoIds: [],
    alvoSlot: null,
    mobs: [],
    pokemons: [],
    cooldownsByPokemon: null,
    cooldownsSyncedAt: 0,
    attacksBySpecies: {},
    tickTimer: null,
    choiceTimer: null,
    choicePendingKey: '',
    choiceSentKey: '',
    choiceSentAt: 0,
    choiceRetryCount: 0,
    lastChoicePlan: null,
    lastPlan: null,
    lastSwapAt: 0,
    lastOutAtById: {},
    busyUntil: 0,
    log: [],
    updatedAt: 0,
  };
}

function limparTimerEscolhaTorre(rt) {
  if (rt?.choiceTimer) {
    clearTimeout(rt.choiceTimer);
    rt.choiceTimer = null;
  }
  if (rt) rt.choicePendingKey = '';
}

function atualizarTimerRotacaoTorre(accId) {
  const rt = getTowerRuntime(accId);
  const precisaTick = !!(rt.inTower && !rt.noCentro && towerConfig.enabled && towerConfig.rotationEnabled !== false);
  if (!precisaTick) {
    if (rt.tickTimer) {
      clearInterval(rt.tickTimer);
      rt.tickTimer = null;
    }
    return;
  }
  if (rt.tickTimer) return;
  rt.tickTimer = setInterval(() => {
    const cur = getTowerRuntime(accId);
    if (!cur.inTower || cur.noCentro || !towerConfig.enabled || towerConfig.rotationEnabled === false) {
      atualizarTimerRotacaoTorre(accId);
      return;
    }
    avaliarEExecutarTrocaTorre(accId, false);
  }, 600);
}

function getTowerRuntime(accId) {
  if (!towerRuntimeByAccount[accId]) towerRuntimeByAccount[accId] = createEmptyTowerRuntime();
  return towerRuntimeByAccount[accId];
}

function appendTowerLog(accId, text) {
  const rt = getTowerRuntime(accId);
  const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  rt.log.unshift({ hora, text: String(text || '') });
  if (rt.log.length > 25) rt.log.pop();
}

function buildTowerSnapshot(accId = activeAccountId) {
  const id = String(accId || activeAccountId || 'c1').toLowerCase();
  const rt = getTowerRuntime(id);
  const acc = accounts.get(id);
  const plan = rt.lastPlan || { shouldSwap: false, reason: rt.inTower ? 'evaluating' : 'not_in_tower', enemyInfo: null, best: null, activeEval: null, topCandidates: [] };
  return {
    updatedAt: Date.now(),
    accountId: id,
    connected: !!acc?.connected,
    config: { ...towerConfig },
    inTower: !!rt.inTower,
    noCentro: !!rt.noCentro,
    torre: rt.torre,
    towerInfo: rt.towerInfo || null,
    mobsCount: Array.isArray(rt.mobs) ? rt.mobs.length : 0,
    enemyInfo: plan.enemyInfo || null,
    best: plan.best || null,
    activeEval: plan.activeEval || null,
    topCandidates: Array.isArray(plan.topCandidates) ? plan.topCandidates : [],
    reason: plan.reason || 'not_in_tower',
    canSwapNow: !!(plan.shouldSwap && plan.action),
    choicePlan: rt.lastChoicePlan || null,
    log: rt.log || [],
  };
}

function broadcastTowerState(accId = activeAccountId) {
  enviarParaUI('hub:tower-state', buildTowerSnapshot(accId));
  enviarParaOverlay();
}

function formatarMotivoTrocaTorre(plan) {
  const r = String(plan?.reason || '');
  if (r === 'active_fainted') return 'Desmaiou';
  if (r === 'low_hp_retreat') return `Recuo HP ${plan?.activeEval?.hpPct ?? '?'}%`;
  if (r === 'escape_weakness') return `Fraqueza ${plan?.activeEval?.defMult ?? '?'}×`;
  if (r === 'burst_return') return 'Retorno Burst';
  if (r === 'cooldown_rotation') return 'Rotação CD';
  return 'Counter';
}

function avaliarEExecutarEscolhaTorre(accId) {
  const rt = getTowerRuntime(accId);
  const acc = accounts.get(accId);
  const esc = rt.inTower && !rt.noCentro ? rt.torre?.escolha : null;
  if (!esc || !esc.tipo || !acc?.connected || !acc.view || acc.view.webContents.isDestroyed()) {
    limparTimerEscolhaTorre(rt);
    if (!esc) rt.lastChoicePlan = null;
    return null;
  }

  const choiceKey = `${rt.torre?.andar || 0}:${esc.tipo}:${esc.ate || 0}`;
  const choicePlan = towerCounter.planejarEscolhaTorre({
    andar: rt.torre?.andar || 0,
    alvo: rt.torre?.alvo || 30,
    escolha: esc,
    pokemons: rt.pokemons,
    towerAoeIds: rt.torre?.aoe || [],
    pokedexMap: getPokedexMap(),
    config: towerConfig,
  });
  rt.lastChoicePlan = choicePlan;

  if (!choicePlan.shouldChoose || !towerConfig.enabled) {
    return choicePlan;
  }
  const now = Date.now();
  // Se o timer já está armado para esta mesma escolha, mantém sem cancelar
  if (rt.choiceTimer && rt.choicePendingKey === choiceKey) {
    return choicePlan;
  }
  // Se já enviamos esta escolha, aguarda 4.5s; se continuar aberta com folga > 2.5s, permite 1 retry automático
  if (rt.choiceSentKey === choiceKey) {
    const timeLeft = (Number(esc.ate) || 0) - now;
    const elapsedSinceSend = now - (Number(rt.choiceSentAt) || 0);
    if (elapsedSinceSend < 4500 || rt.choiceRetryCount >= 1 || (Number(esc.ate) > 0 && timeLeft < 2500)) {
      return choicePlan;
    }
    rt.choiceRetryCount = (Number(rt.choiceRetryCount) || 0) + 1;
  } else {
    rt.choiceRetryCount = 0;
  }

  limparTimerEscolhaTorre(rt);
  rt.choicePendingKey = choiceKey;
  const delayMs = rt.choiceRetryCount > 0 ? 500 : 1200;
  rt.choiceTimer = setTimeout(() => {
    rt.choiceTimer = null;
    rt.choicePendingKey = '';
    const curAcc = accounts.get(accId);
    const curRt = getTowerRuntime(accId);
    if (!curRt.inTower || curRt.noCentro || !curRt.torre?.escolha || !towerConfig.enabled || !curAcc?.view || curAcc.view.webContents.isDestroyed()) {
      return;
    }
    const curEsc = curRt.torre.escolha;
    const curKey = `${curRt.torre?.andar || 0}:${curEsc.tipo}:${curEsc.ate || 0}`;
    if (curKey !== choiceKey) return;
    const freshPlan = towerCounter.planejarEscolhaTorre({
      andar: curRt.torre?.andar || 0,
      alvo: curRt.torre?.alvo || 30,
      escolha: curEsc,
      pokemons: curRt.pokemons,
      towerAoeIds: curRt.torre?.aoe || [],
      pokedexMap: getPokedexMap(),
      config: towerConfig,
    });
    curRt.lastChoicePlan = freshPlan;
    if (!freshPlan.shouldChoose) return;
    curRt.choiceSentKey = choiceKey;
    curRt.choiceSentAt = Date.now();
    curAcc.view.webContents.send('game:command', 'tower-choose', {
      opcao: freshPlan.opcao,
      pokemonId: freshPlan.pokemonId,
    });
    const labelMap = { aoe: 'AoE 3×3', cura: 'Cura +15%', reviver: 'Reviver 5%', dano: '+10% Dano', defesa: '-10% Dano' };
    const opTxt = labelMap[freshPlan.opcao] || freshPlan.opcao;
    const alvoTxt = freshPlan.pokemonName ? ` em ${freshPlan.pokemonName}` : '';
    const retryTag = curRt.choiceRetryCount > 0 ? ' [retry]' : '';
    appendTowerLog(accId, `Andar ${curRt.torre.andar} [Escolha${retryTag}] → ${opTxt}${alvoTxt} · ${freshPlan.reason}`);
    broadcastTowerState(accId);
  }, delayMs);

  return choicePlan;
}

function avaliarEExecutarTrocaTorre(accId, forceManual = false) {
  const rt = getTowerRuntime(accId);
  const acc = accounts.get(accId);
  if (!acc?.connected || !acc.view || acc.view.webContents.isDestroyed()) {
    return { ok: false, error: 'Conta desconectada.' };
  }
  const enemy = towerCounter.selecionarInimigoPrioritario(rt.mobs, rt.alvoSlot);
  const now = Date.now();
  const plan = towerCounter.planejarTrocaTorre({
    inTower: rt.inTower,
    noCentro: rt.noCentro,
    trainerLevel: rt.trainerLevel || acc.telemetry?.player?.level || 0,
    activeId: rt.activeId,
    pokemons: rt.pokemons,
    postoIds: rt.postoIds,
    enemy,
    mobs: rt.mobs,
    livingMobsCount: rt.mobs.length,
    towerAoeIds: rt.torre?.aoe || [],
    andar: Number(rt.torre?.andar) || 0,
    pokedexMap: getPokedexMap(),
    attacksBySpecies: rt.attacksBySpecies,
    cooldownsByPokemon: rt.cooldownsByPokemon,
    cooldownsSyncedAt: rt.cooldownsSyncedAt,
    config: forceManual ? { ...towerConfig, minGainPct: 5 } : towerConfig,
    nowMs: now,
    lastSwapAt: forceManual ? 0 : rt.lastSwapAt,
    lastOutAtById: forceManual ? null : rt.lastOutAtById,
  });
  rt.lastPlan = plan;

  const isFaintedEmergency = plan.reason === 'active_fainted';
  const shouldExec = plan.shouldSwap && plan.action && (forceManual || (towerConfig.enabled && (isFaintedEmergency || now >= (rt.busyUntil || 0))));
  if (shouldExec) {
    if (rt.activeId != null && String(rt.activeId) !== String(plan.action.targetId)) {
      rt.lastOutAtById = rt.lastOutAtById && typeof rt.lastOutAtById === 'object' ? rt.lastOutAtById : {};
      rt.lastOutAtById[String(rt.activeId)] = now;
    }
    rt.lastSwapAt = now;
    rt.busyUntil = now + 1200;
    acc.view.webContents.send('game:command', 'tower-swap', plan.action);
    const andarTxt = rt.torre?.andar ? `Andar ${rt.torre.andar}` : 'Torre';
    const eName = plan.enemyInfo?.nome || 'Inimigo';
    const eTypes = (plan.enemyInfo?.tipos || []).join('/');
    const b = plan.best;
    const slotTxt = b.slot != null ? `Slot ${Number(b.slot) + 1}` : 'Equipe';
    const motivoTxt = formatarMotivoTrocaTorre(plan);
    const burstTxt = b.bestReadyMove ? ` · ${b.bestReadyMove.name} (${b.bestReadyMove.power})` : '';
    const aoeTxt = b.temAoe ? ' · 🌀AoE' : '';
    appendTowerLog(accId, `${andarTxt} [${motivoTxt}] · ${eName} (${eTypes}) → ${b.nome} Nv${b.level} (${b.atkMult}× atq, ${b.defMult}× def${burstTxt}${aoeTxt} · ${slotTxt})`);
  }
  avaliarEExecutarEscolhaTorre(accId);
  broadcastTowerState(accId);
  return { ok: true, swapped: !!shouldExec, plan, state: buildTowerSnapshot(accId) };
}

let cachedPokedexMap = null;
function getPokedexMap() {
  if (!cachedPokedexMap) {
    try {
      cachedPokedexMap = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'pokedex.json'), 'utf8'));
    } catch {
      cachedPokedexMap = {};
    }
  }
  return cachedPokedexMap;
}

let cachedFlipCatalog = null;
function getFlipCatalogData() {
  if (!cachedFlipCatalog) {
    try {
      cachedFlipCatalog = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'flip-catalog.json'), 'utf8'));
    } catch {
      cachedFlipCatalog = { edges: {}, stones: [], shinyStones: [] };
    }
  }
  return cachedFlipCatalog;
}

let pvpAgentInstance = null;
let pvpPostMatchTrackerTimer = null;

function broadcastPvpAgentState() {
  if (!pvpAgentInstance) return;
  enviarParaUI('hub:pvp-agent-state', pvpAgentInstance.buildSnapshot());
}

function getPvpAgentService() {
  if (!pvpAgentInstance) {
    const dataDir = IS_SMOKE
      ? path.join(app.getPath('userData'), 'pvp-agent')
      : path.join(__dirname, 'data', 'pvp-agent');
    pvpAgentInstance = new PvpAgentService({
      dataDir,
      getPokedexMap,
      sendCasasToGame: (expectedIds, casas) => {
        const c1 = accounts.get('c1');
        if (!c1?.connected || !c1.view || c1.view.webContents.isDestroyed()) {
          return { ok: false, error: 'Conta C1 desconectada.' };
        }
        c1.view.webContents.send('game:command', 'pvp-save-casas', { expectedIds, casas });
        return { ok: true };
      },
      onStateChange: () => {
        broadcastPvpAgentState();
        enviarParaOverlay();
      },
    });
  }
  return pvpAgentInstance;
}

// ── Casa XP → Auto-Venda Lv 1000 (Gold) ──────────────────────────────────────
let houseSellerConfig = houseSeller.normalizarConfigCasaVenda(houseSeller.DEFAULT_HOUSE_SELLER_CONFIG);
let houseSellerState = houseSeller.createEmptyHouseSellerState();
let houseSellerTickTimer = null;
let lastHouseMarketSyncAt = 0;

let flipConfig = flipPlanner.normalizarConfigFlip({});
let flipServiceInstance = null;
let flipPollTimer = null;
let flipBroadcastTimer = null;

function broadcastFlipStateNow() {
  if (!mainWindow || mainWindow.isDestroyed() || !flipServiceInstance) return;
  try {
    enviarParaUI('hub:flip-state', flipServiceInstance.getSnapshot());
  } catch {}
}

function scheduleFlipBroadcast() {
  if (IS_SMOKE || IS_MINI || flipBroadcastTimer) return;
  flipBroadcastTimer = setTimeout(() => {
    flipBroadcastTimer = null;
    broadcastFlipStateNow();
  }, 1500);
}

function getFlipService() {
  if (flipServiceInstance) return flipServiceInstance;
  flipServiceInstance = new FlipService({
    cachePath: path.join(app.getPath('userData'), 'flip-market-cache.json'),
    getPokedexMap,
    getAccountRuntime: () => {
      const accId = 'c1';
      const acc = accounts.get(accId);
      const hrt = getHouseRuntime(accId);
      const rrt = getRoutineRuntime(accId);
      const items = (rrt?.items && Object.keys(rrt.items).length) ? rrt.items : (hrt.items || {});
      const targetHouse = (Array.isArray(hrt.houses) ? hrt.houses : []).find((h) => Number(h.id) === Number(houseSellerConfig.houseId)) || (hrt.houses || [])[0] || null;
      const pkById = new Map((Array.isArray(hrt.pokemons) ? hrt.pokemons : []).map((p) => [String(p.id), p]));

      const stockIds = new Set();
      for (const rawPid of Array.isArray(targetHouse?.postos) ? targetHouse.postos : []) {
        if (rawPid == null) continue;
        const pk = pkById.get(String(rawPid));
        if (pk && !pk.shiny && !pk.starter && pk.slot == null && !flipPlanner.ehOutlandSpeciesId(pk.speciesId)) {
          stockIds.add(String(pk.id));
        }
      }
      for (const pid of Object.keys(houseSellerState.readyQueue || {})) stockIds.add(String(pid));
      for (const tr of Object.values(houseSellerState.trackedListings || {})) {
        if (tr?.pokemonId != null) stockIds.add(String(tr.pokemonId));
      }
      const recentPendingAt = Date.now() - 10 * 60_000;
      for (const b of flipServiceInstance?.cache?.boughtHistory || []) {
        if (b?.pokemonId != null && pkById.has(String(b.pokemonId))) {
          const pk = pkById.get(String(b.pokemonId));
          if (pk && !pk.shiny && !pk.starter && pk.slot == null) stockIds.add(String(pk.id));
        } else if (b?.boughtAt >= recentPendingAt && b?.anuncioId != null) {
          stockIds.add(`ad:${b.anuncioId}`);
        }
      }

      return {
        connected: !!acc?.connected && !!acc?.view && !acc.view.webContents.isDestroyed(),
        wsReady: !!acc?.telemetry?.wsReady,
        nick: String(acc?.telemetry?.player?.nick || rrt?.nick || ''),
        gold: Number(acc?.telemetry?.player?.gold ?? hrt.gold ?? 0),
        serverOffsetMs: Number(hrt.serverOffsetMs ?? rrt?.serverOffsetMs ?? 0),
        pokemons: Array.isArray(hrt.pokemons) ? hrt.pokemons : [],
        houses: Array.isArray(hrt.houses) ? hrt.houses : [],
        items,
        activeId: hrt.activeId ?? null,
        pvpIds: Array.isArray(hrt.pvpIds) ? hrt.pvpIds : [],
        postoIds: Array.isArray(hrt.postoIds) ? hrt.postoIds : [],
        huntXpPerHour: computeLiveHuntXpPerHour(acc),
        houseRarity: targetHouse?.rar || 'comum',
        currentFlipStockCount: stockIds.size,
      };
    },
    sendGameCommand: (cmd, args) => {
      const acc = accounts.get('c1');
      if (!acc?.connected || !acc.view || acc.view.webContents.isDestroyed()) return false;
      acc.view.webContents.send('game:command', cmd, args || {});
      return true;
    },
    onStateChanged: () => scheduleFlipBroadcast(),
    isBlocked: () => IS_MINI || IS_SMOKE,
  });
  flipServiceInstance.setConfig(flipConfig);
  return flipServiceInstance;
}

function createEmptyHouseRuntime() {
  return {
    houses: [],
    pokemons: [],
    myListings: [],
    myListingsSynced: false,
    mercadoMeta: {},
    gold: 0,
    activeId: null,
    pvpIds: [],
    postoIds: [],
    serverOffsetMs: 0,
    occXpSamples: {}, // pokemonId -> { startXp, startAt, lastXp, lastAt, ratePerHour }
    lastError: null,
    updatedAt: 0,
  };
}

const houseRuntimeByAccount = {
  c1: createEmptyHouseRuntime(),
  c2: createEmptyHouseRuntime(),
  c3: createEmptyHouseRuntime(),
  c4: createEmptyHouseRuntime(),
};

function getHouseRuntime(accId) {
  const id = String(accId || houseSellerConfig.accountId || 'c1').toLowerCase();
  if (!houseRuntimeByAccount[id]) houseRuntimeByAccount[id] = createEmptyHouseRuntime();
  return houseRuntimeByAccount[id];
}

function appendHouseLog(text) {
  const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  if (!Array.isArray(houseSellerState.log)) houseSellerState.log = [];
  houseSellerState.log.unshift({ hora, text: String(text || '') });
  if (houseSellerState.log.length > 30) houseSellerState.log.pop();
}

function computeLiveHuntXpPerHour(acc) {
  const fsess = acc?.telemetry?.farmSession;
  const pl = acc?.telemetry?.player;
  if (!fsess?.anchored || !pl) return 0;
  const elapsedMs = Date.now() - (Number(fsess.startAt) || 0);
  if (elapsedMs < 20_000) return 0;
  const deltaXp = (Number(pl.xp) || 0) - (Number(fsess.startXp) || 0);
  if (deltaXp <= 0) return 0;
  return Math.round(deltaXp / (elapsedMs / 3_600_000));
}

function updateHouseOccupantXpSamples(rt, houses, pokemons) {
  const now = Date.now();
  const pkMap = new Map((Array.isArray(pokemons) ? pokemons : []).map((p) => [String(p.id), p]));
  const activeOccIds = new Set();
  for (const h of Array.isArray(houses) ? houses : []) {
    for (const rawId of Array.isArray(h?.postos) ? h.postos : []) {
      if (rawId == null) continue;
      const pid = String(rawId);
      activeOccIds.add(pid);
      const pk = pkMap.get(pid);
      if (!pk || pk.xp == null || !Number.isFinite(Number(pk.xp))) continue;
      const xpNow = Number(pk.xp);
      const prev = rt.occXpSamples[pid];
      if (!prev || xpNow < prev.startXp) {
        rt.occXpSamples[pid] = { startXp: xpNow, startAt: now, lastXp: xpNow, lastAt: now, ratePerHour: 0 };
      } else if (xpNow > prev.lastXp) {
        const dtMs = now - prev.startAt;
        prev.lastXp = xpNow;
        prev.lastAt = now;
        if (dtMs >= 30_000) {
          prev.ratePerHour = Math.round((xpNow - prev.startXp) / (dtMs / 3_600_000));
        }
      }
    }
  }
  for (const k of Object.keys(rt.occXpSamples)) {
    if (!activeOccIds.has(k)) delete rt.occXpSamples[k];
  }
}

function sendHouseSyncToGame(accId) {
  const id = String(accId || houseSellerConfig.accountId || 'c1').toLowerCase();
  const acc = accounts.get(id);
  if (!acc?.connected || !acc.view || acc.view.webContents.isDestroyed()) return false;
  acc.view.webContents.send('game:command', 'house-sync', {});
  lastHouseMarketSyncAt = Date.now();
  return true;
}

function buildHouseSellerSnapshot() {
  const accId = houseSellerConfig.accountId || 'c1';
  const acc = accounts.get(accId);
  const rt = getHouseRuntime(accId);
  const serverNow = Date.now() - (Number(rt.serverOffsetMs) || 0);
  const plan = houseSeller.planejarCasaAutoVenda({
    config: houseSellerConfig,
    state: houseSellerState,
    houses: rt.houses,
    pokemons: rt.pokemons,
    myListings: rt.myListings,
    myListingsSynced: rt.myListingsSynced,
    mercadoMeta: rt.mercadoMeta,
    gold: rt.gold,
    activeId: rt.activeId,
    pvpIds: rt.pvpIds,
    postoIds: rt.postoIds,
    serverNow,
    pokedexMap: getPokedexMap(),
  });
  const liveHuntXpPerHour = computeLiveHuntXpPerHour(acc);
  const rarity = plan.selectedHouse?.rar || 'comum';
  const occupantsWithEta = plan.occupants.map((occ) => {
    const sample = rt.occXpSamples[String(occ.pokemonId)];
    const directRate = sample?.ratePerHour > 0 ? sample.ratePerHour : 0;
    const calc = houseSeller.calcularTempoParaNivel({
      currentLevel: occ.level,
      currentXp: occ.xp,
      targetLevel: houseSellerConfig.targetLevel,
      huntXpPerHour: liveHuntXpPerHour,
      houseRarity: rarity,
      directPokemonXpPerHour: directRate,
      startPrice: houseSellerConfig.startPrice,
      nowMs: Date.now(),
    });
    return { ...occ, eta: calc };
  });

  const pkMap = new Map(rt.pokemons.map((p) => [String(p.id), p]));
  const housesSummary = rt.houses
    .filter((h) => !h.anunciada)
    .map((h) => {
      const occNames = (Array.isArray(h.postos) ? h.postos : [])
        .filter((id) => id != null)
        .map((id) => {
          const pk = pkMap.get(String(id));
          return pk ? `${houseSeller.resolverNomePokemon(pk, getPokedexMap())} Nv${pk.level}${pk.shiny ? ' ✨' : ''}` : `#${id}`;
        });
      return {
        id: h.id,
        numero: houseSeller.numeroDaCasa(h.id),
        rar: h.rar,
        rarLabel: houseSeller.metaRaridadeCasa(h.rar).rotulo,
        xpSharePct: Math.round(houseSeller.metaRaridadeCasa(h.rar).xpShare * 100),
        emUso: h.emUso !== false,
        occupantText: occNames.join(', ') || 'Vazia',
      };
    });

  return {
    updatedAt: Date.now(),
    accountId: accId,
    connected: !!acc?.connected,
    wsReady: !!acc?.telemetry?.wsReady,
    myListingsSynced: !!rt.myListingsSynced,
    gold: Number(rt.gold) || 0,
    liveHuntXpPerHour,
    config: { ...houseSellerConfig },
    houses: housesSummary,
    selectedHouse: plan.selectedHouse,
    occupants: occupantsWithEta,
    readyQueue: Object.values(plan.readyQueue || {}),
    trackedList: plan.trackedList || [],
    nextAction: plan.action || null,
    blockedReason: plan.actionBlockedReason || null,
    freeSlots: plan.freeSlots,
    maxSlots: plan.maxSlots,
    lastError: rt.lastError || null,
    log: Array.isArray(houseSellerState.log) ? houseSellerState.log.slice(0, 20) : [],
  };
}

function broadcastHouseSellerState() {
  enviarParaUI('hub:house-state', buildHouseSellerSnapshot());
}

function avaliarEExecutarCasaVenda(accId, forceStep = false) {
  const targetAccId = houseSellerConfig.accountId || 'c1';
  if (String(accId || targetAccId).toLowerCase() !== targetAccId) {
    return { ok: true, skipped: true };
  }
  const acc = accounts.get(targetAccId);
  const rt = getHouseRuntime(targetAccId);
  const serverNow = Date.now() - (Number(rt.serverOffsetMs) || 0);

  const plan = houseSeller.planejarCasaAutoVenda({
    config: houseSellerConfig,
    state: houseSellerState,
    houses: rt.houses,
    pokemons: rt.pokemons,
    myListings: rt.myListings,
    myListingsSynced: rt.myListingsSynced,
    mercadoMeta: rt.mercadoMeta,
    gold: rt.gold,
    activeId: rt.activeId,
    pvpIds: rt.pvpIds,
    postoIds: rt.postoIds,
    serverNow,
    pokedexMap: getPokedexMap(),
  });

  // Persiste reconciliações de fila/anúncios
  const prevSig = JSON.stringify([houseSellerState.readyQueue, houseSellerState.trackedListings]);
  houseSellerState.readyQueue = plan.readyQueue;
  houseSellerState.trackedListings = plan.trackedListings;
  houseSellerState.pending = plan.pending;
  const nextSig = JSON.stringify([houseSellerState.readyQueue, houseSellerState.trackedListings]);
  if (prevSig !== nextSig) persistirEstadoContasConfig();

  const canSend = !!acc?.connected && !!acc?.telemetry?.wsReady && acc.view && !acc.view.webContents.isDestroyed();
  const shouldExec = canSend && plan.action && (forceStep || houseSellerConfig.enabled);
  let executed = null;

  if (shouldExec) {
    const a = plan.action;
    if (a.kind === 'unassign') {
      houseSellerState.pending[`unassign:${a.pokemonId}`] = { kind: 'unassign', at: serverNow };
      houseSellerState.readyQueue[String(a.pokemonId)] = {
        pokemonId: a.pokemonId,
        nome: a.nome,
        speciesId: a.speciesId,
        level: a.level,
        houseId: a.casaId,
        signature: a.signature,
        queuedAt: serverNow,
        nextPrice: houseSellerConfig.startPrice,
        lastDropAt: serverNow,
        cyclesDone: 0,
      };
      acc.view.webContents.send('game:command', 'house-unassign', {
        casaId: a.casaId,
        slot: a.slot,
        pokemonId: a.pokemonId,
      });
      appendHouseLog(`Casa ${houseSeller.numeroDaCasa(a.casaId)}: retirou ${a.nome} Nv${a.level} (pronto p/ anunciar por ${houseSeller.formatarGoldCurto(houseSellerConfig.startPrice)})`);
      executed = a;
    } else if (a.kind === 'create') {
      houseSellerState.pending[`create:${a.pokemonId}`] = { kind: 'create', at: serverNow };
      acc.view.webContents.send('game:command', 'house-create', {
        pokemonId: a.pokemonId,
        preco: a.preco,
        dias: a.dias,
        minLevel: houseSellerConfig.targetLevel,
      });
      appendHouseLog(`Enviando anúncio: ${a.nome} Nv${a.level} por ${houseSeller.formatarGoldCurto(a.preco)} Gold (${a.dias}d)...`);
      executed = a;
      setTimeout(() => sendHouseSyncToGame(targetAccId), 2200);
    } else if (a.kind === 'edit') {
      houseSellerState.pending[`edit:${a.adId}`] = { kind: 'edit', at: serverNow };
      if (houseSellerState.trackedListings[String(a.adId)]) {
        houseSellerState.trackedListings[String(a.adId)].price = a.preco;
        houseSellerState.trackedListings[String(a.adId)].lastDropAt = a.newAnchorAt;
        houseSellerState.trackedListings[String(a.adId)].cyclesDone = (Number(houseSellerState.trackedListings[String(a.adId)].cyclesDone) || 0) + (a.cyclesDue || 1);
      }
      acc.view.webContents.send('game:command', 'house-edit', {
        id: a.adId,
        preco: a.preco,
      });
      appendHouseLog(`Queda 12h: ${a.nome} Nv${a.level} ${houseSeller.formatarGoldCurto(a.oldPrice)} → ${houseSeller.formatarGoldCurto(a.preco)} Gold`);
      executed = a;
      setTimeout(() => sendHouseSyncToGame(targetAccId), 2200);
    }
    if (executed) persistirEstadoContasConfig();
  }

  broadcastHouseSellerState();
  return { ok: true, executed, state: buildHouseSellerSnapshot() };
}

function tickHouseSellerMain() {
  if (IS_SMOKE) return;
  const accId = houseSellerConfig.accountId || 'c1';
  const acc = accounts.get(accId);
  if (!acc?.connected || !acc?.telemetry?.wsReady) return;
  const rt = getHouseRuntime(accId);
  if (!rt.myListingsSynced || (houseSellerConfig.enabled && Date.now() - lastHouseMarketSyncAt > 5 * 60_000)) {
    sendHouseSyncToGame(accId);
  }
  avaliarEExecutarCasaVenda(accId, false);
}

function createEmptyAutoSellEntry() {
  return {
    rule: autosell.normalizarRegra(autosell.DEFAULT_AUTOSELL_RULE),
    tracker: { ads: {}, pks: {}, pending: [] },
    log: [],
  };
}

const autoSellByAccount = {
  c2: createEmptyAutoSellEntry(),
  c3: createEmptyAutoSellEntry(),
};

const autoSellRuntime = {
  c2: { inventory: null, myListings: [], myListingsSynced: false, lastSyncAt: 0, busyUntil: 0, error: null },
  c3: { inventory: null, myListings: [], myListingsSynced: false, lastSyncAt: 0, busyUntil: 0, error: null },
};

let autoSellTickTimer = null;
let autoSellTickRunning = false;

function getAutoSellEntry(accId) {
  if (!autosell.ehContaPermitidaAutoVenda(accId)) return null;
  if (!autoSellByAccount[accId]) autoSellByAccount[accId] = createEmptyAutoSellEntry();
  const c = autoSellByAccount[accId];
  c.rule = autosell.migrarRegraLegada(c.rule);
  if (!c.tracker || typeof c.tracker !== 'object') c.tracker = { ads: {}, pks: {}, pending: [] };
  if (!c.tracker.ads) c.tracker.ads = {};
  if (!c.tracker.pks) c.tracker.pks = {};
  if (!Array.isArray(c.tracker.pending)) c.tracker.pending = [];
  if (!Array.isArray(c.log)) c.log = [];
  return c;
}

function buildAutoSellSerializableMap() {
  const out = {};
  for (const id of autosell.ALLOWED_AUTOSELL_ACCOUNTS) {
    const c = getAutoSellEntry(id);
    out[id] = {
      rule: c.rule,
      tracker: c.tracker,
      log: c.log,
    };
  }
  return out;
}

function hydrateAutoSellFromConfig(cfg) {
  const raw = cfg?.autoSellByAccount || {};
  let migrated = false;
  for (const id of autosell.ALLOWED_AUTOSELL_ACCOUNTS) {
    const src = raw[id];
    if (src && typeof src === 'object') {
      const beforeVer = Number(src.rule?.ruleVersion) || 1;
      const beforeMax = Number(src.rule?.maxSlots);
      const nextRule = autosell.migrarRegraLegada(src.rule);
      if (beforeVer < autosell.CURRENT_RULE_VERSION && beforeMax === 5) migrated = true;
      autoSellByAccount[id] = {
        rule: nextRule,
        tracker: {
          ads: src.tracker?.ads && typeof src.tracker.ads === 'object' ? { ...src.tracker.ads } : {},
          pks: src.tracker?.pks && typeof src.tracker.pks === 'object' ? { ...src.tracker.pks } : {},
          pending: Array.isArray(src.tracker?.pending) ? [...src.tracker.pending] : [],
        },
        log: Array.isArray(src.log) ? src.log.slice(0, 35) : [],
      };
    } else {
      autoSellByAccount[id] = createEmptyAutoSellEntry();
    }
  }
  if (migrated) persistAutoSellToDisk();
}

function persistAutoSellToDisk() {
  const atual = lerConfigSalva() || {};
  gravarConfigSalva({
    ...atual,
    autoSellByAccount: buildAutoSellSerializableMap(),
  });
}

function trackerSnapshotKey(t) {
  const ads = Object.values(t?.ads || {}).map((a) => `${a.adId}:${a.price}:${a.lastAdjustedAt}`).sort();
  const pks = Object.values(t?.pks || {}).map((p) => `${p.pokemonId}:${p.lastPrice}:${p.lastAdjustedAt}`).sort();
  const pending = (t?.pending || []).map((p) => `${p.pokemonId}:${p.createdAt}`);
  return JSON.stringify({ ads, pks, pending });
}

function sendAutoSellSyncToGame(accId) {
  if (!autosell.ehContaPermitidaAutoVenda(accId)) return false;
  const acc = accounts.get(accId);
  if (!acc?.connected || !acc.view || acc.view.webContents.isDestroyed()) return false;
  const rt = autoSellRuntime[accId];
  rt.lastSyncAt = Date.now();
  acc.view.webContents.send('game:command', 'autosell-sync', {});
  return true;
}

function buildAutoSellSnapshotForAccount(accId) {
  if (!autosell.ehContaPermitidaAutoVenda(accId)) {
    return {
      accountId: accId,
      allowed: false,
      connected: false,
      wsReady: false,
      nick: '',
      myListingsSynced: false,
      rule: autosell.normalizarRegra({ enabled: false }),
      tracker: { ads: {}, pks: {}, pending: [] },
      log: [],
      error: null,
      gold: 0,
      hasInventory: false,
      myListings: [],
      trackedViews: [],
      eligible: [],
      skipped: [],
      summary: {
        usedSlots: 0,
        maxServerSlots: null,
        effectiveCap: 0,
        freeSlots: 0,
        upfrontFee: 0,
        taxaDiaria: autosell.TAXA_DIARIA_PADRAO,
        eligibleCount: 0,
        trackedCount: 0,
        excludedCounts: {},
        myListingsSynced: false,
        blockedReason: 'account_blocked',
      },
    };
  }
  const acc = accounts.get(accId);
  const cfg = getAutoSellEntry(accId);
  const rt = autoSellRuntime[accId];
  const connected = !!acc?.connected && !!acc?.view && !acc.view.webContents.isDestroyed();
  const wsReady = !!acc?.telemetry?.wsReady;
  const nowMs = Date.now();
  const serverNowMs = nowMs - (rt.inventory?.serverOffsetMs || 0);
  const plan = autosell.planejarAcoesAutoVenda({
    accountId: accId,
    inventory: rt.inventory || {},
    myListings: rt.myListings || [],
    myListingsSynced: rt.myListingsSynced,
    tracker: cfg.tracker,
    rule: cfg.rule,
    nowMs,
    serverNowMs,
    pokedexMap: getPokedexMap(),
  });
  const skipped = plan.excluded
    .filter((e) => e.reason === 'manual_skip')
    .slice(0, 40)
    .map((e) => ({
      pk: e.pk,
      nome: e.nome,
      isOutland: e.isOutland,
      potencia: e.potencia,
      ivSum: e.ivSum,
      nota: e.nota,
      sig: e.sig,
      reason: e.reason,
    }));
  const eligible = plan.eligible.slice(0, 80).map((e) => ({
    pk: e.pk,
    nome: e.nome,
    isOutland: e.isOutland,
    potencia: e.potencia,
    ivSum: e.ivSum,
    nota: e.nota,
    sig: e.sig,
  }));
  return {
    accountId: accId,
    allowed: true,
    connected,
    wsReady,
    nick: acc?.telemetry?.player?.nick || '',
    gold: Number(rt.inventory?.gold ?? acc?.telemetry?.player?.gold ?? 0),
    hasInventory: !!rt.inventory,
    myListingsSynced: !!rt.myListingsSynced,
    rule: cfg.rule,
    tracker: cfg.tracker,
    log: cfg.log,
    error: rt.error,
    myListings: (rt.myListings || []).filter((a) => a && a.tipo === 'pokemon'),
    trackedViews: plan.trackedViews,
    eligible,
    skipped,
    summary: plan.summary,
  };
}

function getAllAutoSellSnapshot(targetAccId = null) {
  if (targetAccId && autosell.ehContaPermitidaAutoVenda(targetAccId)) {
    return {
      updatedAt: Date.now(),
      accounts: { [targetAccId]: buildAutoSellSnapshotForAccount(targetAccId) },
    };
  }
  return {
    updatedAt: Date.now(),
    accounts: {
      c2: buildAutoSellSnapshotForAccount('c2'),
      c3: buildAutoSellSnapshotForAccount('c3'),
    },
  };
}

let autoSellBroadcastTimer = null;
function broadcastAutoSellState(immediate = false) {
  if (IS_MINI) return;
  if (immediate) {
    if (autoSellBroadcastTimer) {
      clearTimeout(autoSellBroadcastTimer);
      autoSellBroadcastTimer = null;
    }
    enviarParaUI('hub:autosell-state', getAllAutoSellSnapshot());
    return;
  }
  if (autoSellBroadcastTimer) return;
  autoSellBroadcastTimer = setTimeout(() => {
    autoSellBroadcastTimer = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      enviarParaUI('hub:autosell-state', getAllAutoSellSnapshot());
    }
  }, 450);
}

function appendAutoSellLogMain(accId, text) {
  const cfg = getAutoSellEntry(accId);
  if (!cfg) return;
  const hora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  cfg.log.unshift({ hora, text: String(text || '') });
  if (cfg.log.length > 35) cfg.log.pop();
}

function executeAutoSellActionMain(accId, action) {
  if (!autosell.ehContaPermitidaAutoVenda(accId)) {
    appendAutoSellLogMain(accId, `🛡️ Ação bloqueada em ${accId.toUpperCase()} — permitido apenas em C2 e C3.`);
    broadcastAutoSellState();
    return false;
  }
  const acc = accounts.get(accId);
  if (!acc?.connected || !acc.view || acc.view.webContents.isDestroyed()) return false;
  const rt = autoSellRuntime[accId];
  const cfg = getAutoSellEntry(accId);
  const now = Date.now();
  const pokedex = getPokedexMap();

  if (action.kind === 'create') {
    const pk = (rt.inventory?.pokemons || []).find((p) => String(p.id) === String(action.pokemonId));
    if (!pk || pk.shiny || !autosell.ehOutlandPokemon(pk, pokedex)) {
      appendAutoSellLogMain(accId, '🛡️ Bloqueio extra: recusado criar anúncio (Shiny ou não-Outland).');
      broadcastAutoSellState();
      return false;
    }
    rt.busyUntil = now + 4500;
    rt.error = null;
    cfg.tracker.pending.push({
      pokemonId: String(action.pokemonId),
      sig: action.sig,
      nome: action.nome,
      price: action.price,
      lastAdjustedAt: action.anchorAdjustedAt || now,
      createdAt: now,
    });
    persistAutoSellToDisk();
    acc.view.webContents.send('game:command', 'autosell-create', {
      pokemonId: action.pokemonId,
      preco: action.price,
      dias: action.dias,
    });
    appendAutoSellLogMain(
      accId,
      `📤 Anunciando ${action.nome} por ${autosell.formatarGoldCurto(action.price)} (${action.dias}d, taxa ${autosell.formatarGoldCurto(action.upfrontFee)})`
    );
    setTimeout(() => sendAutoSellSyncToGame(accId), 1500);
    broadcastAutoSellState();
    return true;
  }

  if (action.kind === 'edit') {
    const ad = (rt.myListings || []).find((a) => String(a.id) === String(action.adId));
    const ficha = ad?.ficha || {};
    if (!ad || ad.tipo !== 'pokemon' || ad.moeda !== 'gold' || ficha.shiny || !autosell.ehOutlandPokemon(ficha, pokedex)) {
      appendAutoSellLogMain(accId, '🛡️ Bloqueio extra: recusado editar anúncio (Shiny ou não-Outland).');
      broadcastAutoSellState();
      return false;
    }
    rt.busyUntil = now + 4500;
    rt.error = null;
    const adjAt = action.nextAdjustedAt || now;
    if (cfg.tracker.ads[action.adId]) {
      cfg.tracker.ads[action.adId].price = action.newPrice;
      cfg.tracker.ads[action.adId].lastAdjustedAt = adjAt;
    }
    if (action.pokemonId && cfg.tracker.pks[action.pokemonId]) {
      cfg.tracker.pks[action.pokemonId].lastPrice = action.newPrice;
      cfg.tracker.pks[action.pokemonId].lastAdjustedAt = adjAt;
      cfg.tracker.pks[action.pokemonId].lastActionAt = now;
    }
    persistAutoSellToDisk();
    acc.view.webContents.send('game:command', 'autosell-edit', {
      id: action.adId,
      preco: action.newPrice,
    });
    const stepsTag = action.steps > 1 ? ` (${action.steps}d)` : '';
    appendAutoSellLogMain(
      accId,
      `📉 Queda${stepsTag} ${autosell.formatarGoldCurto(action.oldPrice)} → ${autosell.formatarGoldCurto(action.newPrice)}: ${action.nome}`
    );
    setTimeout(() => sendAutoSellSyncToGame(accId), 1500);
    broadcastAutoSellState();
    return true;
  }

  return false;
}

function handleAutoSellAction(body = {}) {
  const action = String(body.action || '');
  if (action === 'merge-state') {
    const incoming = body.accounts && typeof body.accounts === 'object' ? body.accounts : {};
    let changed = false;
    for (const accId of autosell.ALLOWED_AUTOSELL_ACCOUNTS) {
      if (!incoming[accId]) continue;
      const cur = getAutoSellEntry(accId);
      autoSellByAccount[accId] = autosell.mesclarContaAutoVenda(accId, cur, incoming[accId], Date.now());
      changed = true;
      if (autoSellByAccount[accId].rule.enabled) {
        sendAutoSellSyncToGame(accId);
      }
    }
    if (changed) {
      persistAutoSellToDisk();
      broadcastAutoSellState();
    }
    return getAllAutoSellSnapshot();
  }

  const accId = String(body.accountId || '').trim().toLowerCase();
  if (!autosell.ehContaPermitidaAutoVenda(accId)) {
    return { ok: false, error: `Conta ${accId.toUpperCase() || '?'} protegida — Auto-Venda só funciona em C2 e C3.` };
  }

  const cfg = getAutoSellEntry(accId);
  const rt = autoSellRuntime[accId];
  const acc = accounts.get(accId);
  const pokedex = getPokedexMap();

  if (action === 'set-rule') {
    const mergedRule = autosell.normalizarRegra(
      { ...cfg.rule, ...(body.rule || {}), ruleUpdatedAt: body.ruleUpdatedAt || Date.now(), ruleVersion: autosell.CURRENT_RULE_VERSION },
      rt.inventory?.mercado
    );
    cfg.rule = mergedRule;
    rt.error = null;
    persistAutoSellToDisk();
    broadcastAutoSellState();
    return getAllAutoSellSnapshot(accId);
  }

  if (action === 'toggle-enabled') {
    const nextEnabled = typeof body.enabled === 'boolean' ? body.enabled : !cfg.rule.enabled;
    cfg.rule = autosell.normalizarRegra(
      { ...cfg.rule, enabled: nextEnabled, ruleUpdatedAt: Date.now(), ruleVersion: autosell.CURRENT_RULE_VERSION },
      rt.inventory?.mercado
    );
    rt.error = null;
    appendAutoSellLogMain(accId, nextEnabled ? '▶ Auto-Venda ativada.' : '⏸ Auto-Venda pausada.');
    persistAutoSellToDisk();
    if (nextEnabled) sendAutoSellSyncToGame(accId);
    broadcastAutoSellState();
    return getAllAutoSellSnapshot(accId);
  }

  if (action === 'toggle-skip') {
    const pkId = String(body.pokemonId || '');
    if (pkId) {
      const set = new Set((cfg.rule.skipIds || []).map(String));
      if (set.has(pkId)) set.delete(pkId);
      else set.add(pkId);
      cfg.rule.skipIds = [...set];
      cfg.rule.ruleUpdatedAt = Date.now();
      cfg.rule.ruleVersion = autosell.CURRENT_RULE_VERSION;
      persistAutoSellToDisk();
      broadcastAutoSellState();
    }
    return getAllAutoSellSnapshot(accId);
  }

  if (action === 'sync') {
    rt.error = null;
    sendAutoSellSyncToGame(accId);
    broadcastAutoSellState();
    return getAllAutoSellSnapshot(accId);
  }

  if (action === 'step' || action === 'step-now') {
    if (!acc?.connected || !acc?.telemetry?.wsReady || !rt.inventory) {
      appendAutoSellLogMain(accId, '⚠️ Conta ainda não sincronizada neste PC.');
      broadcastAutoSellState();
      return getAllAutoSellSnapshot(accId);
    }
    if (!rt.myListingsSynced) {
      sendAutoSellSyncToGame(accId);
      appendAutoSellLogMain(accId, '🔄 Sincronizando "Meus Anúncios" com o servidor, tente em 2s...');
      broadcastAutoSellState();
      return getAllAutoSellSnapshot(accId);
    }
    const now = Date.now();
    const plan = autosell.planejarAcoesAutoVenda({
      accountId: accId,
      inventory: rt.inventory,
      myListings: rt.myListings || [],
      myListingsSynced: true,
      tracker: cfg.tracker,
      rule: { ...cfg.rule, enabled: true },
      nowMs: now,
      serverNowMs: now - (rt.inventory?.serverOffsetMs || 0),
      pokedexMap: pokedex,
    });
    const targetPk = body.pokemonId ? String(body.pokemonId) : null;
    let chosen = plan.actions[0] || null;
    if (targetPk) {
      chosen = plan.actions.find((a) => a.kind === 'create' && String(a.pokemonId) === targetPk) || null;
      if (!chosen) {
        const cand = plan.eligible.find((e) => String(e.pk.id) === targetPk);
        if (!cand) {
          appendAutoSellLogMain(accId, '⚠️ Pokémon selecionado não é elegível ou já está anunciado.');
        } else if (plan.summary.freeSlots <= 0) {
          appendAutoSellLogMain(accId, '⚠️ Limite de slots atingido no momento.');
        } else if (plan.summary.blockedReason === 'insufficient_gold') {
          appendAutoSellLogMain(accId, '⚠️ Gold insuficiente para pagar a taxa diária deste anúncio.');
        }
        broadcastAutoSellState();
        return getAllAutoSellSnapshot(accId);
      }
    }
    if (!chosen) {
      appendAutoSellLogMain(
        accId,
        plan.summary.blockedReason === 'insufficient_gold'
          ? '⚠️ Gold insuficiente para taxa diária.'
          : 'ℹ️ Nenhuma ação pendente agora.'
      );
      broadcastAutoSellState();
      return getAllAutoSellSnapshot(accId);
    }
    executeAutoSellActionMain(accId, chosen);
    return getAllAutoSellSnapshot(accId);
  }

  if (action === 'adopt-ad') {
    const adId = String(body.adId || '');
    const ad = (rt.myListings || []).find((x) => String(x.id) === adId);
    if (ad && ad.moeda === 'gold' && !ad.ficha?.shiny && autosell.ehOutlandPokemon(ad.ficha || {}, pokedex)) {
      const nome = autosell.resolverNomePokemon(ad.ficha || {}, pokedex);
      const now = Date.now();
      cfg.tracker.ads[adId] = {
        adId,
        pokemonId: ad.pokemonId || ad.ficha?.id || null,
        sig: autosell.assinaturaPokemon(ad.ficha || {}),
        nome,
        createdAt: now,
        lastAdjustedAt: now,
        price: Number(ad.preco) || 0,
      };
      persistAutoSellToDisk();
      appendAutoSellLogMain(accId, `🤖 Anúncio rastreado: ${nome} (${autosell.formatarGoldCurto(ad.preco)})`);
      broadcastAutoSellState();
    }
    return getAllAutoSellSnapshot(accId);
  }

  if (action === 'cancel-ad') {
    const adId = String(body.adId || '');
    if (acc?.connected && acc.view && !acc.view.webContents.isDestroyed()) {
      acc.view.webContents.send('game:command', 'autosell-cancel', { id: adId });
      appendAutoSellLogMain(accId, `🛑 Cancelamento solicitado para anúncio #${adId}`);
      setTimeout(() => sendAutoSellSyncToGame(accId), 1400);
      broadcastAutoSellState();
    }
    return getAllAutoSellSnapshot(accId);
  }

  if (action === 'clear-log') {
    cfg.log = [];
    persistAutoSellToDisk();
    broadcastAutoSellState();
    return getAllAutoSellSnapshot(accId);
  }

  return { ok: false, error: 'Ação inválida' };
}

function tickAutoSellMain() {
  if (autoSellTickRunning) return;
  autoSellTickRunning = true;
  try {
    const now = Date.now();
    const pokedex = getPokedexMap();
    let anyBroadcast = false;
    for (const accId of autosell.ALLOWED_AUTOSELL_ACCOUNTS) {
      const acc = accounts.get(accId);
      if (!acc?.connected || !acc.view || acc.view.webContents.isDestroyed() || !acc.telemetry?.wsReady) {
        continue;
      }
      const rt = autoSellRuntime[accId];
      const cfg = getAutoSellEntry(accId);
      if (!rt.inventory) continue;

      const syncGap = cfg.rule.enabled ? 45_000 : 120_000;
      if (now - (rt.lastSyncAt || 0) >= syncGap) {
        sendAutoSellSyncToGame(accId);
      }

      if (!cfg.rule.enabled || !rt.myListingsSynced || now < (rt.busyUntil || 0)) continue;

      const prevKey = trackerSnapshotKey(cfg.tracker);
      const plan = autosell.planejarAcoesAutoVenda({
        accountId: accId,
        inventory: rt.inventory,
        myListings: rt.myListings || [],
        myListingsSynced: true,
        tracker: cfg.tracker,
        rule: cfg.rule,
        nowMs: now,
        serverNowMs: now - (rt.inventory?.serverOffsetMs || 0),
        pokedexMap: pokedex,
      });
      if (prevKey !== trackerSnapshotKey(plan.reconciledTracker)) {
        cfg.tracker = plan.reconciledTracker;
        persistAutoSellToDisk();
        anyBroadcast = true;
      }
      if (plan.actions.length > 0) {
        executeAutoSellActionMain(accId, plan.actions[0]);
      }
    }
    if (anyBroadcast) broadcastAutoSellState();
  } finally {
    autoSellTickRunning = false;
  }
}

function createEmptyTelemetry() {
  return {
    wsReady: false,
    hasBaselineState: false,
    wsClosedAt: 0,
    wsCloseCode: 0,
    ecoActive: false,
    connectedAt: 0,
    lastWsMsgAt: 0,
    lastProgressAt: 0,
    lastProgressKind: '',
    recentEvents: [],
    loginRequired: false,
    captchaRequired: false,
    sessionTaken: false,
    ipLimitReached: false,
    loadingBoot: false,
    socketAlertKey: '',
    socketAlertText: '',
    pageUrl: '',
    zone: '',
    noCentro: false,
    inTower: false,
    pvpAutoFila: null,
    pvpEmFila: null,
    player: { nick: '', level: 0, gold: 0, orbs: 0, diamonds: 0, xp: 0, xpNivel: 0, xpProximo: 0 },
    farmSession: { anchored: false, startAt: 0, startXp: 0, startGold: 0, startLevel: 0, shinies: 0, bosses: 0, tokens: 0, xpSamples: [] },
  };
}

function registrarAmostraXpSessao(farmSession, xpVal, now = Date.now()) {
  if (!farmSession || !Number.isFinite(xpVal) || xpVal <= 0) return;
  if (!Array.isArray(farmSession.xpSamples)) farmSession.xpSamples = [];
  const arr = farmSession.xpSamples;
  const last = arr[arr.length - 1];
  if (last && xpVal < last.xp) {
    arr.length = 0;
  } else if (last && (now - last.at) < 5000 && xpVal === last.xp) {
    return;
  } else if (last && (now - last.at) < 5000) {
    last.at = now;
    last.xp = xpVal;
    return;
  }
  arr.push({ at: now, xp: xpVal });
  const cutoff = now - 5 * 60_000;
  while (arr.length > 2 && arr[0].at < cutoff) arr.shift();
  if (arr.length > 60) arr.splice(0, arr.length - 60);
}

function registrarEventoRecenteConta(acc, tipo, texto, ts = Date.now()) {
  if (!acc?.telemetry) return;
  const msg = String(texto || '').trim().slice(0, 140);
  if (!msg) return;
  if (!Array.isArray(acc.telemetry.recentEvents)) acc.telemetry.recentEvents = [];
  const head = acc.telemetry.recentEvents[0];
  if (head && head.texto === msg && Math.abs(ts - (head.ts || 0)) < 15_000) return;
  acc.telemetry.recentEvents.unshift({ ts, tipo: String(tipo || 'info'), texto: msg });
  if (acc.telemetry.recentEvents.length > 12) acc.telemetry.recentEvents.length = 12;
}

const configuredPartitions = new Set();
const extIdByKey = new Map();
const rotomCockpitByPartition = new Map();
const radarPopupByPartition = new Map();
let quittingInProgress = false;
let didFlushOnQuit = false;
let lastStorageFlushAt = 0;

async function flushSessoesPersistentes(timeoutMs = 1500) {
  const alvos = new Set([...configuredPartitions]);
  if (!alvos.size) return;
  const jobs = [];
  for (const particao of alvos) {
    try {
      const ses = session.fromPartition(particao);
      try { ses.flushStorageData(); } catch {}
      jobs.push(ses.cookies.flushStore().catch(() => {}));
    } catch {}
  }
  await Promise.race([
    Promise.allSettled(jobs),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

function agendarFlushSessao(minIntervalMs = 45000) {
  const agora = Date.now();
  if (agora - lastStorageFlushAt < minIntervalMs) return;
  lastStorageFlushAt = agora;
  flushSessoesPersistentes(800).catch(() => {});
}

function encerrarJanelasEViewsSecundarias() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try { overlayWindow.destroy(); } catch {}
  }
  overlayWindow = null;
  for (const slot of kickSlots) {
    if (slot.view) {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(slot.view);
      } catch {}
      try {
        if (!slot.view.webContents.isDestroyed()) slot.view.webContents.close();
      } catch {}
      slot.view = null;
      slot.active = false;
    }
  }
  kickVisibleSlot = null;
  for (const win of [...rotomCockpitByPartition.values(), ...radarPopupByPartition.values()]) {
    try {
      if (win && !win.isDestroyed()) win.destroy();
    } catch {}
  }
  rotomCockpitByPartition.clear();
  radarPopupByPartition.clear();

  for (const win of BrowserWindow.getAllWindows()) {
    if (win !== mainWindow && !win.isDestroyed()) {
      try { win.destroy(); } catch {}
    }
  }

  for (const acc of accounts.values()) {
    if (acc.view) {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.contentView.removeChildView(acc.view);
        }
      } catch {}
      try {
        if (!acc.view.webContents.isDestroyed()) acc.view.webContents.close();
      } catch {}
      acc.view = null;
    }
  }
}
const accounts = new Map(
  ACCOUNT_SLOTS.map((slot) => [
    slot.id,
    {
      ...slot,
      view: null,
      connected: false,
      videoMode: IS_MINI ? 'headless' : (slot.id === 'c1' ? 'normal' : 'headless'),
      muted: IS_MINI ? true : (slot.id !== 'c1'),
      autoEcoDone: false,
      lastAutoReloadAt: 0,
      telemetry: createEmptyTelemetry(),
    },
  ]),
);

// Remove apenas identificadores do Electron mantendo a versão exata do Chromium (evita mismatch com Sec-CH-UA)
function limparUserAgent(ua) {
  return String(ua || '')
    .replace(/\s*Electron\/[^\s]+/gi, '')
    .replace(/\s*twitch-mod\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

let cachedSavedConfig = null;
let cachedSavedConfigLoaded = false;
let configSaveTimer = null;
let configSavingAsync = false;
let configSaveQueuedAgain = false;
let lastTwitchPartnersSig = '';

function podarRedeemLedger(ledger, maxItems = 60) {
  if (!ledger || typeof ledger !== 'object') return {};
  const entries = Object.entries(ledger);
  if (entries.length <= maxItems) return ledger;
  entries.sort((a, b) => (Number(b[1]?.ts || b[1]?.at || 0) - Number(a[1]?.ts || a[1]?.at || 0)));
  return Object.fromEntries(entries.slice(0, maxItems));
}

function lerConfigSalva() {
  if (cachedSavedConfigLoaded) {
    return cachedSavedConfig ? { ...cachedSavedConfig } : null;
  }
  cachedSavedConfigLoaded = true;
  try {
    cachedSavedConfig = JSON.parse(fs.readFileSync(WATCHLIST_FILE(), 'utf8'));
    return cachedSavedConfig ? { ...cachedSavedConfig } : null;
  } catch {
    cachedSavedConfig = null;
    return null;
  }
}

async function flushConfigSalvaAsync() {
  if (!cachedSavedConfig) return;
  if (configSavingAsync) {
    configSaveQueuedAgain = true;
    return;
  }
  configSavingAsync = true;
  try {
    const file = WATCHLIST_FILE();
    const tmp = `${file}.tmp`;
    const json = JSON.stringify(cachedSavedConfig);
    await fs.promises.writeFile(tmp, json, 'utf8');
    await fs.promises.rename(tmp, file);
  } catch {} finally {
    configSavingAsync = false;
    if (configSaveQueuedAgain) {
      configSaveQueuedAgain = false;
      agendarGravacaoConfigAsync();
    }
  }
}

function agendarGravacaoConfigAsync() {
  if (configSaveTimer) return;
  configSaveTimer = setTimeout(() => {
    configSaveTimer = null;
    flushConfigSalvaAsync();
  }, 1500);
}

function flushConfigSalvaSync() {
  if (configSaveTimer) {
    clearTimeout(configSaveTimer);
    configSaveTimer = null;
  }
  if (!cachedSavedConfig) return false;
  try {
    const file = WATCHLIST_FILE();
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cachedSavedConfig), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

function gravarConfigSalva(dados, opts = {}) {
  try {
    const next = { ...(dados || {}) };
    if (next.redeemLedger && typeof next.redeemLedger === 'object') {
      next.redeemLedger = podarRedeemLedger(next.redeemLedger, 60);
    }
    cachedSavedConfig = next;
    cachedSavedConfigLoaded = true;
    if (opts.sync) {
      return flushConfigSalvaSync();
    }
    agendarGravacaoConfigAsync();
    return true;
  } catch {
    return false;
  }
}

function ehUrlAuthPermitida(urlStr) {
  try {
    const h = new URL(urlStr).hostname.toLowerCase();
    return h === 'pokeidle.io'
      || h.endsWith('.pokeidle.io')
      || h === 'accounts.google.com'
      || h === 'accounts.youtube.com'
      || h === 'discord.com'
      || h.endsWith('.discord.com')
      || h === 'challenges.cloudflare.com';
  } catch {
    return false;
  }
}

async function sincronizarExtensaoParticao(kind, particao, ativar) {
  const dir = EXTENSION_DIRS[kind];
  if (!dir) return false;
  const ses = session.fromPartition(particao);
  const key = `${kind}:${particao}`;
  const loadedId = extIdByKey.get(key) || null;
  if (ativar) {
    if (loadedId) return true;
    try {
      if (fs.existsSync(path.join(dir, 'manifest.json'))) {
        const ext = await ses.extensions.loadExtension(dir, { allowFileAccess: false });
        extIdByKey.set(key, ext.id);
        return true;
      }
    } catch (e) {
      console.error(`[PokeIdle Hub] Erro ao carregar extensão ${kind} (${particao}):`, e.message);
    }
    return false;
  } else if (loadedId) {
    try {
      await ses.extensions.removeExtension(loadedId);
    } catch {}
    extIdByKey.delete(key);
    return true;
  }
  return true;
}

async function sincronizarExtensao(kind, ativar) {
  if (kind === 'hunt') huntExtEnabled = !!ativar;
  else if (kind === 'rotom') rotomExtEnabled = !!ativar;
  else if (kind === 'radar') radarExtEnabled = !!ativar;
  // `/hunt` não tem service worker em 2º plano: pode rodar em C1–C4 normalmente no PC Principal.
  // Já `rotom` e `radar` têm service workers/scanners pesados: ficam só na C1 (e sob demanda nas outras ao abrir Cockpit/Popup).
  const primaryPart = ACCOUNT_SLOTS[0].partition;
  const alvos = new Set([...configuredPartitions, primaryPart]);
  let ok = true;
  for (const particao of alvos) {
    const deveAtivar = !!ativar && (kind === 'hunt' || particao === primaryPart);
    const res = await sincronizarExtensaoParticao(kind, particao, deveAtivar);
    if (!res && deveAtivar) ok = false;
  }
  return ok;
}

async function abrirCockpitRotom(accountId) {
  const acc = getAccount(accountId || activeAccountId);
  if (!acc) return { ok: false, error: 'Conta inválida' };
  const existing = rotomCockpitByPartition.get(acc.partition);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return { ok: true, reused: true };
  }
  rotomExtEnabled = true;
  await configurarSessaoParticao(acc.partition);
  await sincronizarExtensaoParticao('rotom', acc.partition, true);
  const extId = extIdByKey.get(`rotom:${acc.partition}`);
  if (!extId) return { ok: false, error: 'Extensão Rotom Sniper não encontrada' };

  const win = new BrowserWindow({
    width: 1160,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    show: !IS_SMOKE,
    title: `Rotom Sniper — ${acc.label}`,
    icon: fs.existsSync(APP_ICON) ? APP_ICON : undefined,
    autoHideMenuBar: true,
    backgroundColor: '#0b0e14',
    webPreferences: {
      partition: acc.partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  rotomCockpitByPartition.set(acc.partition, win);
  win.on('page-title-updated', (ev) => ev.preventDefault());
  win.on('closed', () => rotomCockpitByPartition.delete(acc.partition));
  await win.loadURL(`chrome-extension://${extId}/cockpit.html`);
  return { ok: true, extId };
}

async function abrirRadarMercadoPopup(accountId) {
  const acc = getAccount(accountId || activeAccountId);
  if (!acc) return { ok: false, error: 'Conta inválida' };
  const existing = radarPopupByPartition.get(acc.partition);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return { ok: true, reused: true };
  }
  radarExtEnabled = true;
  await configurarSessaoParticao(acc.partition);
  await sincronizarExtensaoParticao('radar', acc.partition, true);
  const extId = extIdByKey.get(`radar:${acc.partition}`);
  if (!extId) return { ok: false, error: 'Extensão Radar de Mercado não encontrada' };

  const win = new BrowserWindow({
    width: 390,
    height: 700,
    minWidth: 340,
    minHeight: 500,
    show: !IS_SMOKE,
    title: `Radar de Mercado — ${acc.label}`,
    icon: fs.existsSync(APP_ICON) ? APP_ICON : undefined,
    autoHideMenuBar: true,
    backgroundColor: '#121722',
    webPreferences: {
      partition: acc.partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  radarPopupByPartition.set(acc.partition, win);
  win.on('page-title-updated', (ev) => ev.preventDefault());
  win.on('closed', () => radarPopupByPartition.delete(acc.partition));
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  await win.loadURL(`chrome-extension://${extId}/popup.html`);
  return { ok: true, extId };
}

async function configurarSessaoParticao(particao) {
  const ses = session.fromPartition(particao);
  if (!configuredPartitions.has(particao)) {
    configuredPartitions.add(particao);
    ses.setUserAgent(limparUserAgent(ses.getUserAgent()));

    const permissoesSeguras = new Set(['storage-access', 'top-level-storage-access', 'media', 'clipboard-sanitized-write']);
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      try {
        const url = details?.requestingUrl || wc?.getURL() || '';
        if (permissoesSeguras.has(permission) && ehUrlAuthPermitida(url)) {
          return callback(true);
        }
      } catch {}
      callback(false);
    });

    const partitionAccountId = ACCOUNT_SLOTS.find((s) => s.partition === particao)?.id || null;
    const RE_KEEP_VISUAL = /captcha|desafio|verif|turnstile|auth|login|oauth|hcaptcha|recaptcha/i;
    const RE_ALWAYS_BLOCK_MEDIA = /\.(mp3|ogg|wav)(\?|$)|\/midia\//i;
    ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
      try {
        const url = String(details?.url || '');
        let host = '';
        try { host = new URL(url).hostname.toLowerCase(); } catch {}
        if (MINI_BLOCKED_HOSTS.has(host)) {
          return callback({ cancel: true });
        }
        // Bloqueio de imagens/fontes/mídia do PokeIdle é ESTRITO ao Mini-PC (onde roda headless 24/7).
        // No PC Principal nunca bloqueamos sprites/fontes para que ao alternar entre C1–C4 todos os sprites carreguem perfeitos!
        if (IS_MINI) {
          const isPokeIdleHost = host === 'pokeidle.io' || host.endsWith('.pokeidle.io');
          if (isPokeIdleHost && RE_ALWAYS_BLOCK_MEDIA.test(url)) {
            return callback({ cancel: true });
          }
          const rType = details?.resourceType || '';
          if (isPokeIdleHost && (rType === 'image' || rType === 'font' || rType === 'media')) {
            const acc = partitionAccountId ? accounts.get(partitionAccountId) : null;
            const isHiddenFarm = acc && acc.videoMode === 'headless' && !acc.telemetry?.captchaRequired && !acc.telemetry?.loginRequired;
            if (isHiddenFarm && !RE_KEEP_VISUAL.test(url)) {
              return callback({ cancel: true });
            }
          }
        }
      } catch {}
      callback({ cancel: false });
    });
  }
  const isPrimaryPart = particao === ACCOUNT_SLOTS[0].partition;
  await sincronizarExtensaoParticao('hunt', particao, huntExtEnabled);
  await sincronizarExtensaoParticao('rotom', particao, rotomExtEnabled && isPrimaryPart);
  await sincronizarExtensaoParticao('radar', particao, radarExtEnabled && isPrimaryPart);
}

function getAccount(id = activeAccountId) {
  return accounts.get(id) || accounts.get('c1');
}

function findAccountByWebContents(wc) {
  if (!wc) return null;
  for (const acc of accounts.values()) {
    if (acc.view && !acc.view.webContents.isDestroyed() && acc.view.webContents === wc) {
      return acc;
    }
  }
  return null;
}

function calcularRafMs(acc, isVisibleOverride = null) {
  const isHidden = isVisibleOverride === null
    ? (acc.videoMode === 'headless' || acc.id !== activeAccountId)
    : !isVisibleOverride;
  if (isHidden) {
    return (IS_MINI || lowPowerMode) ? 2200 : 1500;
  }
  if (lowPowerMode) return 250;
  if (!ultraLightEnabled) return 16;
  return IS_MINI ? 250 : 95;
}

function calcularTaxasConta(acc) {
  const t = acc.telemetry;
  const p = t.player;
  const s = t.farmSession;
  const now = Date.now();
  const elapsedMs = s.anchored ? Math.max(1, now - s.startAt) : 0;
  let xpH = null;
  let goldH = null;
  if (s.anchored && elapsedMs >= 15000) {
    const h = elapsedMs / 3600000;
    xpH = Math.max(0, Number(p.xp || 0) - s.startXp) / h;
    goldH = (Number(p.gold || 0) - s.startGold) / h;
  }
  const recent = evaluator.calcularXpHRecente(s.xpSamples, now, 3 * 60_000, 15_000);
  const { xpSamples: _omitSamples, ...farmSessionClean } = s;
  return {
    wsReady: t.wsReady,
    wsCloseCode: Number(t.wsCloseCode) || 0,
    ecoActive: t.ecoActive,
    connectedAt: t.connectedAt || 0,
    lastWsMsgAt: t.lastWsMsgAt || 0,
    lastProgressAt: t.lastProgressAt || 0,
    loginRequired: !!t.loginRequired,
    captchaRequired: !!t.captchaRequired,
    sessionTaken: !!t.sessionTaken,
    ipLimitReached: !!t.ipLimitReached,
    loadingBoot: !!t.loadingBoot,
    socketAlertKey: String(t.socketAlertKey || ''),
    socketAlertText: String(t.socketAlertText || ''),
    pageUrl: t.pageUrl || '',
    zone: t.zone || '',
    noCentro: !!t.noCentro,
    inTower: !!t.inTower,
    pvpAutoFila: t.pvpAutoFila ?? null,
    pvpEmFila: t.pvpEmFila ?? null,
    player: { ...p },
    farmSession: { ...farmSessionClean, elapsedMs, xpH, recentXpH: recent.xpH, recentXpSpanMs: recent.spanMs, goldH },
  };
}

function avaliarSaudeSnapshotConta(s, acc, connected, rt) {
  const t = acc?.telemetry || {};
  return routines.avaliarSaudeConta({
    accountId: s.id,
    connected,
    wsReady: !!t.wsReady,
    nick: rt?.nick || t.player?.nick || '',
    videoMode: acc?.videoMode || 'headless',
    connectedAt: t.connectedAt || 0,
    lastWsMsgAt: t.lastWsMsgAt || 0,
    lastProgressAt: t.lastProgressAt || 0,
    updatedAt: rt?.updatedAt || 0,
    loginRequired: !!t.loginRequired,
    captchaRequired: !!t.captchaRequired,
    sessionTaken: !!t.sessionTaken,
    ipLimitReached: !!t.ipLimitReached,
    loadingBoot: !!t.loadingBoot,
    wsCloseCode: Number(t.wsCloseCode) || 0,
    socketAlertText: String(t.socketAlertText || ''),
    pageUrl: t.pageUrl || '',
    pvpAutoFila: t.pvpAutoFila ?? rt?.pvpAutoFila ?? null,
    pvpEmFila: t.pvpEmFila ?? rt?.pvpEmFila ?? null,
    zone: rt?.noCentro ? 'Centro Pokémon' : (rt?.inTower ? 'Torre' : (t.zone || rt?.zone || '')),
  });
}

function getAccountsSnapshot() {
  return ACCOUNT_SLOTS.map((s) => {
    const acc = accounts.get(s.id);
    const connected = !!acc?.connected && !!acc?.view && !acc.view.webContents.isDestroyed();
    const rt = getRoutineRuntime(s.id);
    const asEntry = autosell.ehContaPermitidaAutoVenda(s.id) ? getAutoSellEntry(s.id) : null;
    const asRt = autosell.ehContaPermitidaAutoVenda(s.id) ? autoSellRuntime[s.id] : null;
    return {
      id: s.id,
      label: s.label,
      role: s.role,
      connected,
      videoMode: acc?.videoMode || 'headless',
      muted: !!acc?.muted,
      active: s.id === activeAccountId,
      telemetry: acc ? calcularTaxasConta(acc) : null,
      health: avaliarSaudeSnapshotConta(s, acc, connected, rt),
      autoSell: asEntry ? {
        enabled: !!asEntry.rule.enabled,
        adsCount: Object.keys(asEntry.tracker?.ads || {}).length,
        usedSlots: Array.isArray(asRt?.myListings) ? asRt.myListings.filter((a) => a && a.tipo === 'pokemon').length : 0,
      } : null,
    };
  });
}

function persistirEstadoContasConfig(sync = false) {
  const atual = lerConfigSalva() || {};
  const enabledAccounts = [];
  const accountVideoModes = {};
  for (const acc of accounts.values()) {
    if (acc.connected && acc.view && !acc.view.webContents.isDestroyed()) {
      enabledAccounts.push(acc.id);
    }
    accountVideoModes[acc.id] = acc.videoMode;
  }
  redeemLedger = podarRedeemLedger(redeemLedger, 60);
  gravarConfigSalva({
    ...atual,
    ultraLightEnabled,
    lowPowerMode,
    huntExtEnabled,
    rotomExtEnabled,
    radarExtEnabled,
    autoReloadOnUpdate: autoReloadEnabled,
    lanEnabled,
    lanPort,
    lanToken,
    enabledAccounts,
    accountVideoModes,
    routineSettings,
    towerConfig,
    aoeGoalConfig,
    strategyConfig,
    eventXpConfig,
    eventXpRememberedHome,
    huntsCatalogCache,
    houseSellerConfig,
    houseSellerState: {
      readyQueue: houseSellerState.readyQueue || {},
      trackedListings: houseSellerState.trackedListings || {},
      log: Array.isArray(houseSellerState.log) ? houseSellerState.log.slice(0, 25) : [],
    },
    pvpAgentConfig: pvpAgentInstance ? pvpAgentInstance.config : (atual.pvpAgentConfig || undefined),
    pvpAgentApiKeys: pvpAgentInstance ? pvpAgentInstance.apiKeys : (atual.pvpAgentApiKeys || undefined),
    flipConfig: flipServiceInstance ? flipServiceInstance.config : flipConfig,
    overlayPrefs,
    redeemLedger,
  }, { sync: !!sync });
}

function getRoutineRuntime(accId) {
  if (!routineRuntimeByAccount[accId]) routineRuntimeByAccount[accId] = createEmptyRoutineRuntime();
  return routineRuntimeByAccount[accId];
}

function buildLocalAccountRoutineView(accId) {
  const acc = accounts.get(accId);
  const rt = getRoutineRuntime(accId);
  const connected = !!acc?.connected && !!acc?.view && !acc.view.webContents.isDestroyed();
  const wsReady = !!acc?.telemetry?.wsReady;
  const nowMs = Date.now();
  const serverNowMs = nowMs - (Number(rt.serverOffsetMs) || 0);
  const level = Number(rt.level || acc?.telemetry?.player?.level || 0);
  const nick = String(rt.nick || acc?.telemetry?.player?.nick || '');

  const battlePass = routines.avaliarPasseBatalha({
    connected,
    wsReady,
    level,
    passe: rt.passe,
    serverNowMs,
    lastClaimResult: rt.lastPassClaimResult,
  });
  const idleHubVote = routines.avaliarVotoIdleHub({
    connected,
    wsReady,
    voteData: rt.voteData,
    lastError: rt.voteError,
    lastCreditedAt: rt.voteCreditedAt,
    nowMs,
  });
  const potions = routines.avaliarPocoesERevive({
    connected,
    wsReady,
    automation: rt.automation,
    items: rt.items,
    itemCatalog: rt.itemCatalog,
    minPotions: routineSettings.minPotions,
    minRevives: routineSettings.minRevives,
  });
  const vip = routines.avaliarVipConta({
    connected,
    wsReady,
    vip: rt.vip,
    passeVipAte: rt.passe?.vipAte || 0,
    warnHours: routineSettings.vipWarnHours,
    nowMs,
  });

  const pokedex = getPokedexMap();
  const partyProgress = (Array.isArray(rt.partyPokemons) ? rt.partyPokemons : []).map((pk) => {
    const idStr = String(pk.id || '');
    const esp = pokedex[pk.speciesId] || pokedex[String(pk.speciesId)] || null;
    const resolvedName = pk.nome || esp?.name || `#${pk.speciesId || '?'}`;
    if (idStr && pk.xp != null && !rt.pokeXpBaselines[idStr]) {
      rt.pokeXpBaselines[idStr] = { startXp: Number(pk.xp) || 0, startAt: nowMs, startLevel: Number(pk.level) || 1 };
    }
    return routines.calcularProgressoXpPokemon({ ...pk, nome: resolvedName }, rt.pokeXpBaselines[idStr] || null, nowMs);
  }).filter(Boolean);

  const pvpAutoFila = typeof acc?.telemetry?.pvpAutoFila === 'boolean'
    ? acc.telemetry.pvpAutoFila
    : (typeof rt.pvpAutoFila === 'boolean' ? rt.pvpAutoFila : null);
  const pvpEmFila = typeof acc?.telemetry?.pvpEmFila === 'boolean'
    ? acc.telemetry.pvpEmFila
    : (typeof rt.pvpEmFila === 'boolean' ? rt.pvpEmFila : null);
  const zoneDisplay = rt.noCentro ? 'Centro Pokémon' : (rt.inTower ? 'Torre' : (rt.zone || acc?.telemetry?.zone || ''));
  const health = avaliarSaudeSnapshotConta({ id: accId }, acc, connected, rt);

  const taxas = acc ? calcularTaxasConta(acc) : null;
  const fs = taxas?.farmSession || {};

  return {
    id: accId,
    label: acc?.label || accId.toUpperCase(),
    role: acc?.role || '',
    source: IS_MINI ? 'mini-pc' : 'local',
    connected,
    videoMode: acc?.videoMode || 'headless',
    ecoActive: !!acc?.telemetry?.ecoActive,
    wsReady,
    nick,
    level,
    zone: rt.zone || '',
    zoneDisplay,
    noCentro: !!rt.noCentro,
    inTower: !!rt.inTower,
    pvpAutoFila,
    pvpEmFila,
    health,
    isOutland: routines.ehContaOuZonaOutland(accId, rt.zone),
    gold: Number(acc?.telemetry?.player?.gold || 0),
    orbs: Number(acc?.telemetry?.player?.orbs || 0),
    xp: acc?.telemetry?.player?.xp != null ? Number(acc.telemetry.player.xp) : null,
    xpNivel: acc?.telemetry?.player?.xpNivel != null ? Number(acc.telemetry.player.xpNivel) : null,
    xpProximo: acc?.telemetry?.player?.xpProximo != null ? Number(acc.telemetry.player.xpProximo) : null,
    connectedAt: Number(acc?.telemetry?.connectedAt || 0),
    lastWsMsgAt: Number(acc?.telemetry?.lastWsMsgAt || 0),
    wsClosedAt: Number(acc?.telemetry?.wsClosedAt || 0),
    wsCloseCode: Number(acc?.telemetry?.wsCloseCode || 0),
    sessionTaken: !!acc?.telemetry?.sessionTaken,
    ipLimitReached: !!acc?.telemetry?.ipLimitReached,
    loadingBoot: !!acc?.telemetry?.loadingBoot,
    lastProgressAt: Number(acc?.telemetry?.lastProgressAt || 0),
    lastProgressKind: String(acc?.telemetry?.lastProgressKind || ''),
    recentEvents: Array.isArray(acc?.telemetry?.recentEvents) ? acc.telemetry.recentEvents.slice(0, 8) : [],
    aoeItems: aoeGoal.extrairItensMetaAoe(rt.items),
    bossTokens: Number(rt.items?.[70000] ?? rt.items?.['70000'] ?? 0) || 0,
    diaSazonal: rt.diaSazonal || null,
    bonusXp: rt.bonusXp || null,
    bicicleta: rt.bicicleta || null,
    guildBonusPct: Number(rt.guildBonusPct) || 0,
    extBestXpSlug: String(rt.extBestXpSlug || ''),
    automation: rt.automation || null,
    session: {
      shinies: Number(fs.shinies) || 0,
      bosses: Number(fs.bosses) || 0,
      tokens: Number(fs.tokens) || 0,
      elapsedMs: Number(fs.elapsedMs) || 0,
    },
    goldH: taxas ? fs.goldH : null,
    xpH: taxas ? fs.xpH : null,
    recentXpH: taxas ? fs.recentXpH : null,
    recentXpSpanMs: taxas ? fs.recentXpSpanMs : 0,
    partyProgress,
    battlePass,
    idleHubVote,
    potions,
    vip,
    vipShort: vip.ativo && !vip.permanente ? routines.formatarDuracaoCurta(vip.restanteMs) : (vip.permanente ? '∞' : ''),
    twitchGame: rt.twitch || null,
    kickGame: !IS_MINI && accId === 'c1' ? (rt.kick || null) : null,
    kickMeta: accId === 'c1' ? (rt.kick || null) : null,
    updatedAt: rt.updatedAt || 0,
  };
}

function buildPvpMonitorSnapshot() {
  const m = pvpMonitorState;
  const deltaPos = m.posicao != null && m.startPosicao != null ? (m.startPosicao - m.posicao) : null;
  const deltaPontos = m.pontos != null && m.startPontos != null ? (m.pontos - m.startPontos) : null;
  const sessaoV = m.vitorias != null && m.startVitorias != null ? Math.max(0, m.vitorias - m.startVitorias) : null;
  const sessaoD = m.derrotas != null && m.startDerrotas != null ? Math.max(0, m.derrotas - m.startDerrotas) : null;
  return {
    ...m,
    deltaPos,
    deltaPontos,
    sessaoV,
    sessaoD,
  };
}

function atualizarPvpMonitorDados(patch = {}, source = '') {
  const m = pvpMonitorState;
  if (patch.nick) m.nick = String(patch.nick).trim();
  if (patch.posicao != null && Number.isFinite(Number(patch.posicao))) {
    m.posicao = Number(patch.posicao);
    if (m.startPosicao == null) m.startPosicao = m.posicao;
  }
  if (patch.pontos != null && Number.isFinite(Number(patch.pontos))) {
    m.pontos = Number(patch.pontos);
    if (m.startPontos == null) m.startPontos = m.pontos;
  }
  if (patch.tierNome) m.tierNome = String(patch.tierNome);
  if (patch.vitorias != null && Number.isFinite(Number(patch.vitorias))) {
    m.vitorias = Number(patch.vitorias);
    if (m.startVitorias == null) m.startVitorias = m.vitorias;
  }
  if (patch.derrotas != null && Number.isFinite(Number(patch.derrotas))) {
    m.derrotas = Number(patch.derrotas);
    if (m.startDerrotas == null) m.startDerrotas = m.derrotas;
  }
  if (patch.winrate != null && Number.isFinite(Number(patch.winrate))) {
    m.winrate = Number(patch.winrate);
  } else if (m.vitorias != null && m.derrotas != null && (m.vitorias + m.derrotas) > 0) {
    m.winrate = m.vitorias / (m.vitorias + m.derrotas);
  }
  if (patch.decaiEm != null) m.decaiEm = Number(patch.decaiEm) || null;
  if (typeof patch.emFila === 'boolean') m.emFila = patch.emFila;
  if (Array.isArray(patch.ultimasPartidas) && patch.ultimasPartidas.length) {
    m.ultimasPartidas = patch.ultimasPartidas.slice(0, 6);
  }
  if (source) m.source = source;
  m.error = patch.error !== undefined ? patch.error : null;
  m.updatedAt = Date.now();
}

async function consultarTrackerPvpMonitor(nickOverride = '') {
  if (IS_MINI || IS_SMOKE) return buildPvpMonitorSnapshot();
  const c1Nick = getRoutineRuntime('c1')?.nick || accounts.get('c1')?.telemetry?.player?.nick || '';
  const nick = String(nickOverride || pvpMonitorState.nick || c1Nick || 'sucodesaco').trim().replace(/[^a-zA-Z0-9_.\- ]/g, '').slice(0, 24);
  if (!nick) return buildPvpMonitorSnapshot();
  try {
    const r = await fetch(`https://pokeidle.io/tracker/api/jogador?nick=${encodeURIComponent(nick)}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || d.erro) {
      atualizarPvpMonitorDados({ nick, error: d?.erro || `HTTP ${r.status}` }, 'tracker');
    } else {
      const rank = d.rank || {};
      const partidas = Array.isArray(d.ultimasPartidas) ? d.ultimasPartidas
        : (Array.isArray(d.partidas) ? d.partidas : []);
      atualizarPvpMonitorDados({
        nick: d.jogador?.nick || nick,
        posicao: rank.posicao ?? null,
        pontos: rank.pontos ?? null,
        tierNome: rank.tier?.nome || rank.tierNome || rank.tierId || '',
        vitorias: rank.vitorias ?? null,
        derrotas: rank.derrotas ?? null,
        winrate: rank.winrate ?? null,
        decaiEm: rank.decaiEm ?? null,
        ultimasPartidas: partidas.slice(0, 6).map((p) => ({
          venci: !!(p.venci ?? p.vitoria ?? p.ganhou),
          oponente: String(p.oponente || p.adversario || p.nick || '?'),
          delta: Number(p.delta ?? p.deltaPontos ?? 0),
          em: p.criadoEm || p.em || null,
        })),
        error: null,
      }, 'tracker');
      if (pvpAgentInstance || !IS_MINI) {
        getPvpAgentService().ingestTrackerPayload(d);
      }
    }
  } catch (e) {
    atualizarPvpMonitorDados({ nick, error: e?.message || 'Falha ao consultar Tracker PvP' }, 'tracker');
  }
  broadcastRoutinesState();
  return buildPvpMonitorSnapshot();
}

function buildCombinedRoutinesSnapshot() {
  const localAccounts = ACCOUNT_SLOTS.map((s) => buildLocalAccountRoutineView(s.id));
  const mergedAccounts = localAccounts.map((loc) => {
    if (loc.connected) return loc;
    const rem = Array.isArray(remoteMiniRoutines?.accounts)
      ? remoteMiniRoutines.accounts.find((a) => a.id === loc.id && a.connected)
      : null;
    if (rem) return { ...rem, source: 'mini-pc', kickGame: null };
    return loc;
  });

  // Mescla drops locais + drops remotos do Mini-PC (especialmente C2/C3 Outland)
  const mergedTotals = {};
  for (const [accId, map] of Object.entries(dropsStore.totalsByAccount || {})) {
    mergedTotals[accId] = { ...map };
  }
  const remTotals = remoteMiniRoutines?.drops?.totalsByAccount || {};
  for (const [accId, map] of Object.entries(remTotals)) {
    const locAcc = accounts.get(accId);
    if (!locAcc?.connected) {
      mergedTotals[accId] = { ...(mergedTotals[accId] || {}), ...map };
    }
  }

  const recentCombined = [
    ...(Array.isArray(dropsStore.recent) ? dropsStore.recent : []),
    ...(Array.isArray(remoteMiniRoutines?.drops?.recent) ? remoteMiniRoutines.drops.recent : []),
  ]
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .slice(0, 120);

  const ledgerList = Object.values(redeemLedger || {})
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .slice(0, 60);

  const alerts = routines.construirAlertasPrioritarios({
    accounts: mergedAccounts,
    redemptions: ledgerList.filter((r) => Date.now() - (r.ts || 0) < 6 * 3600_000),
    maxItems: 6,
  });
  const miniTransferVerifications = Object.values(miniTransferVerifyByAccount || {})
    .filter((v) => v && Date.now() - (v.startedAt || 0) < 30 * 60_000)
    .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  for (const v of miniTransferVerifications) {
    if (v.status === 'falha') {
      const code = String(v.accountId || '').toUpperCase();
      const dup = alerts.some((a) => String(a.scope || '').startsWith(code) && a.status === 'falha');
      if (!dup) {
        alerts.unshift({
          priority: 0,
          status: 'falha',
          scope: `${code}·Mini-PC`,
          text: v.detail || 'Transferência para Mini-PC falhou.',
          accountId: v.accountId,
          source: 'mini-pc',
          jumpTab: 'minipc',
        });
      }
    }
  }
  if (!IS_MINI && pvpAgentInstance) {
    const agSnap = pvpAgentInstance.buildSnapshot();
    const bs = agSnap.budgetStatus;
    if (bs && (bs.warnLevel === 'blocked' || bs.warnLevel === 'warn')) {
      alerts.unshift({
        scope: 'PvP·IA',
        level: bs.warnLevel === 'blocked' ? 'falha' : 'atencao',
        text: bs.warnLevel === 'blocked'
          ? `Limite de tokens/chamadas atingido (${bs.callsToday}/${bs.maxCalls} · ${bs.tokensToday}/${bs.maxTokens} tok) — rodando só Motor Local 0-token.`
          : `Consumo de tokens IA alto (${Math.max(bs.callsPct, bs.tokensPct)}%): ${bs.tokensToday}/${bs.maxTokens} tok hoje.`,
      });
    }
  }

  if (!IS_MINI && routineSettings.autoRedeemKickC1 && !kickManuallyStopped) {
    const activeKickNow = kickSlots.filter((s) => s.active && s.view && !s.view.webContents.isDestroyed());
    const kickErrSlot = activeKickNow.find((s) => s.status === 'atencao' && s.error && /login|cloudflare|captcha/i.test(String(s.error)));
    if (kickErrSlot) {
      alerts.unshift({
        priority: 1,
        status: 'atencao',
        scope: 'C1·Kick',
        text: kickErrSlot.error,
        jumpTab: 'bonus',
      });
    } else if (activeKickNow.length === 0 && (Date.now() - appBootAt) > 45_000) {
      alerts.unshift({
        priority: 2,
        status: 'atencao',
        scope: 'C1·Kick',
        text: kickC1State.error || 'Nenhuma live da Kick ativa em C1 — abra a aba Bônus para verificar.',
        jumpTab: 'bonus',
      });
    } else if (activeKickNow.length > 0 && activeKickNow.every((s) => s.isLive === false) && !temBonusKickAtivoNoJogoC1()) {
      alerts.unshift({
        priority: 2,
        status: 'atencao',
        scope: 'C1·Kick',
        text: 'Lives da Kick offline e sem bônus ativo em C1 — rotacionando parceiros.',
        jumpTab: 'bonus',
      });
    }
  }

  const localMetrics = getMetricsSnapshot();
  const localAutoSellSummary = {};
  if (IS_MINI) {
    const asSnap = getAllAutoSellSnapshot();
    for (const id of autosell.ALLOWED_AUTOSELL_ACCOUNTS) {
      const e = asSnap?.accounts?.[id];
      if (e) {
        localAutoSellSummary[id] = {
          enabled: !!e.rule?.enabled,
          usedSlots: Array.isArray(e.myListings) ? e.myListings.length : 0,
          eligibleCount: Array.isArray(e.eligible) ? e.eligible.length : 0,
          startPrice: e.rule?.startPrice || 50_000_000,
          floorPrice: e.rule?.floorPrice || 5_000_000,
        };
      }
    }
  }
  return {
    updatedAt: Date.now(),
    isMini: IS_MINI,
    lowPowerMode,
    miniMetrics: IS_MINI ? {
      hostname: os.hostname(),
      mode: 'mini',
      ramMb: localMetrics.ramMb ?? null,
      cpuPct: localMetrics.cpuPct ?? null,
      sysCpuPct: localMetrics.sysCpuPct ?? null,
      tempC: localMetrics.tempC ?? null,
      sysRamUsedMb: localMetrics.sysRamUsedMb ?? null,
      sysRamTotalMb: localMetrics.sysRamTotalMb ?? null,
      lowPower: true,
    } : null,
    autoSellSummary: IS_MINI ? localAutoSellSummary : null,
    remoteMiniOnline: !IS_MINI ? !!remoteMiniOnline : null,
    remoteMiniLastSyncAt: !IS_MINI ? remoteMiniLastSyncAt : null,
    miniTransferVerifications,
    settings: { ...routineSettings },
    accounts: mergedAccounts,
    drops: {
      recent: recentCombined,
      totalsByAccount: mergedTotals,
    },
    aoeGoal: IS_MINI ? null : aoeGoal.avaliarMetaAoe({
      accounts: mergedAccounts,
      config: aoeGoalConfig,
      marketItemPrices: flipServiceInstance ? flipServiceInstance.getMarketItemPrices() : null,
    }),
    pvpMonitor: buildPvpMonitorSnapshot(),
    alerts: alerts.slice(0, 6),
  };
}

function getC1KickMetadata() {
  const localC1 = getRoutineRuntime('c1')?.kick;
  if (localC1 && typeof localC1 === 'object' && (localC1.vinculado || (Array.isArray(localC1.oficiais) && localC1.oficiais.length) || (localC1.bonus && Object.keys(localC1.bonus).length))) {
    return { ...localC1, _source: 'C1 local' };
  }
  const remC1 = Array.isArray(remoteMiniRoutines?.accounts)
    ? remoteMiniRoutines.accounts.find((a) => a && a.id === 'c1' && a.kickMeta)
    : null;
  if (remC1?.kickMeta && typeof remC1.kickMeta === 'object') {
    return { ...remC1.kickMeta, _source: 'C1 Mini-PC' };
  }
  return null;
}

function getMergedKickLivePartners() {
  const now = Date.now();
  const meta = getC1KickMetadata();
  const gameOficiais = Array.isArray(meta?.oficiais) ? meta.oficiais : [];
  const bySlug = new Map();

  for (const o of gameOficiais) {
    if (!o || o.ativo === false || !o.aoVivo) continue;
    const sl = String(o.slug || o.login || '').trim().toLowerCase();
    if (!sl || (kickOfflineUntilBySlug[sl] || 0) > now) continue;
    bySlug.set(sl, { slug: sl, nome: String(o.nome || sl), ativo: true, aoVivo: true, source: meta?._source || 'jogo' });
  }
  if (now - kickDiscoveredLiveAt < 10 * 60_000) {
    for (const o of kickDiscoveredLive) {
      const sl = String(o.slug || '').trim().toLowerCase();
      if (!sl || (kickOfflineUntilBySlug[sl] || 0) > now) continue;
      if (!bySlug.has(sl)) {
        bySlug.set(sl, { slug: sl, nome: String(o.nome || sl), ativo: true, aoVivo: true, viewers: o.viewers || 0, source: 'API Kick' });
      }
    }
  }
  return {
    live: [...bySlug.values()],
    all: twitchKick.carregarCanaisParceirosKick(app.getPath('userData'), gameOficiais),
    meta,
  };
}

function buildBonusSnapshot() {
  const mergedKick = !IS_MINI ? getMergedKickLivePartners() : { live: [], all: [], meta: null };
  const kickMeta = mergedKick.meta;
  const kickOficiais = !IS_MINI ? mergedKick.all : [];
  const kickLive = !IS_MINI ? mergedKick.live : [];
  const ledgerList = Object.values(redeemLedger || {})
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .slice(0, 50);

  const activeKickSlots = kickSlots.filter((s) => !IS_MINI && s.active && s.view && !s.view.webContents.isDestroyed());
  return {
    updatedAt: Date.now(),
    isMini: IS_MINI,
    autoRedeemTwitch: !!routineSettings.autoRedeemTwitch,
    autoRedeemKickC1: !IS_MINI && !!routineSettings.autoRedeemKickC1,
    bonusPrefs: twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs),
    kickManualChannels: Array.isArray(routineSettings.kickManualChannels) ? routineSettings.kickManualChannels.slice(0, 2) : ['', ''],
    twitchCatalog: twitchKick.RECOMPENSAS_TWITCH_CATALOGO.map((r) => ({ id: r.id, nome: r.nomeCurto, custo: r.custo, group: r.group })),
    kickCatalog: twitchKick.KICK_BONUS_CATALOGO.map((r) => ({ id: r.id, nome: r.nome })),
    twitch: {
      checking: !!twitchState.checking,
      redeeming: !!twitchState.redeeming,
      lastCheckAt: twitchState.lastCheckAt,
      lastRedeemAt: twitchState.lastRedeemAt,
      error: twitchState.error,
      accounts: twitchState.accounts,
    },
    kick: {
      allowed: !IS_MINI,
      accountId: 'c1',
      maxLives: twitchKick.KICK_MAX_LIVES,
      activeCount: activeKickSlots.length,
      liveOpen: activeKickSlots.length > 0,
      visibleSlot: kickVisibleSlot,
      slots: kickSlots.map((s) => ({
        index: s.index,
        active: !IS_MINI && s.active && !!s.view && !s.view.webContents.isDestroyed(),
        visible: kickVisibleSlot === s.index,
        channelSlug: s.channelSlug,
        channelName: s.channelName,
        points: s.points,
        planned: s.planned || [],
        isLive: s.isLive,
        viewers: s.viewers || 0,
        videoPlaying: s.videoPlaying,
        lastPointsGainAt: s.lastPointsGainAt || 0,
        status: IS_MINI ? 'atencao' : s.status,
        error: IS_MINI ? 'Kick desativado no Mini-PC.' : s.error,
      })),
      status: IS_MINI ? 'atencao' : kickC1State.status,
      error: IS_MINI ? 'Kick desativado no Mini-PC (mantido apenas no PC principal · Conta 1).' : kickC1State.error,
      lastCheckAt: kickC1State.lastCheckAt,
      lastRedeemAt: kickC1State.lastRedeemAt,
      gameLinked: !IS_MINI && !!kickMeta?.vinculado,
      gameLogin: !IS_MINI ? String(kickMeta?.login || '') : '',
      gameBonus: !IS_MINI ? (kickMeta?.bonus || {}) : {},
      partnerSource: !IS_MINI ? (kickPartnerSourceLabel || kickMeta?._source || 'cache local') : '',
      liveChannels: kickLive,
      allChannels: kickOficiais,
    },
    ledger: ledgerList,
  };
}

function buildOverlaySnapshot() {
  const rout = buildCombinedRoutinesSnapshot();
  const bonus = buildBonusSnapshot();
  const metrics = getMetricsSnapshot();
  const pendingItems = [];

  for (const a of rout.accounts) {
    const code = a.id.toUpperCase();
    if (a.battlePass?.podeResgatar) {
      pendingItems.push({ scope: code, label: `Passe Dia ${a.battlePass.degrau}`, status: a.battlePass.status, statusLabel: routines.STATUS_LABELS[a.battlePass.status] });
    }
    if (a.idleHubVote?.podeVotar) {
      pendingItems.push({ scope: code, label: 'Voto IdleHub', status: a.idleHubVote.status, statusLabel: routines.STATUS_LABELS[a.idleHubVote.status] });
    }
  }
  for (const [accId, tw] of Object.entries(bonus.twitch.accounts || {})) {
    if (tw?.eligibleChannels?.length) {
      pendingItems.push({
        scope: `${accId.toUpperCase()}·TW`,
        label: `${tw.eligibleChannels[0].canal} (${tw.eligibleChannels[0].saldo} pts)`,
        status: 'pendente',
        statusLabel: 'Resgatar',
      });
    }
  }
  if (!IS_MINI && bonus.kick.liveChannels?.length && !bonus.kick.liveOpen) {
    pendingItems.push({ scope: 'C1·Kick', label: `Live ${bonus.kick.liveChannels[0].slug}`, status: 'pendente', statusLabel: 'Abrir' });
  }

  return {
    updatedAt: Date.now(),
    lowPowerMode,
    collapsed: !!overlayPrefs.collapsed,
    metrics: { ramMb: metrics.ramMb, cpuPct: metrics.cpuPct },
    accounts: rout.accounts.map((a) => ({
      id: a.id,
      label: a.label,
      nick: a.nick,
      connected: a.connected,
      source: a.source,
      goldH: a.goldH,
      vip: a.vip,
      vipShort: a.vipShort,
      health: a.health || null,
      pvpAutoFila: a.pvpAutoFila ?? null,
    })),
    recentDrops: (rout.drops?.recent || []).filter((d) => d.isRareOutlandLoot || d.itemId === 70000).slice(0, 6),
    pendingItems: pendingItems.slice(0, 6),
    aoeGoal: rout.aoeGoal || null,
    eventXp: buildCombinedEventXpSnapshot(),
    pvpMonitor: rout.pvpMonitor || null,
    pvpAgent: (!IS_MINI && pvpAgentInstance) ? (() => {
      const s = pvpAgentInstance.buildSnapshot();
      return {
        enabled: !!s.config?.enabled,
        autoApply: !!s.config?.autoApply,
        provider: s.config?.aiProvider || 'local',
        pvpAutoFila: s.live?.pvpAutoFila ?? null,
        matchCount: s.memory?.matchCount || 0,
        budgetStatus: s.budgetStatus || null,
      };
    })() : null,
    tower: buildTowerSnapshot(activeAccountId),
    alerts: rout.alerts || [],
  };
}

// Cache ultra-leve de mercado para consultas sob demanda no Mini-PC (<200 KB, zero polling em 2o plano)
const miniMarketCache = {
  itemPrices: {},
  itemListingsByItemId: {},
  shinyListingsById: new Map(),
  radarListingsById: new Map(),
  itemsSyncedAt: 0,
};

function ingestMiniMarketData(evType, evData) {
  if (!evData || typeof evData !== 'object') return;
  const now = Date.now();
  if (evType === 'flip-market-data' && evData.kind === 'items') {
    const resumo = evData.resumo && typeof evData.resumo === 'object' ? evData.resumo : {};
    const medias = evData.medias && typeof evData.medias === 'object' ? evData.medias : {};
    const allIds = new Set([...Object.keys(resumo), ...Object.keys(medias)]);
    for (const id of allIds) {
      const r = resumo[id] || {};
      const minG = Number(r.minGold);
      const medG = Number(medias[id]?.gold?.media);
      const minO = Number(r.minOrb);
      const medO = Number(medias[id]?.orb?.media);
      const minGold = Number.isFinite(minG) && minG > 0 ? Math.round(minG) : null;
      const mediaGold = Number.isFinite(medG) && medG > 0 ? Math.round(medG) : null;
      const minOrb = Number.isFinite(minO) && minO > 0 ? Math.round(minO) : null;
      const mediaOrb = Number.isFinite(medO) && medO > 0 ? Math.round(medO) : null;
      if (minGold != null || mediaGold != null || minOrb != null || mediaOrb != null) {
        miniMarketCache.itemPrices[id] = {
          minGold,
          mediaGold,
          refGold: mediaGold ?? minGold,
          minOrb,
          mediaOrb,
          refOrb: minOrb ?? mediaOrb,
          anuncios: Number.isFinite(Number(r.anuncios)) ? Number(r.anuncios) : null,
          unidades: Number.isFinite(Number(r.unidades)) ? Number(r.unidades) : null,
          updatedAt: now,
        };
      }
    }
    if (allIds.size > 0) miniMarketCache.itemsSyncedAt = now;
  } else if (evType === 'strategy-item-offers' && Number(evData.itemId) > 0) {
    const itemId = Number(evData.itemId);
    const moeda = evData.moeda === 'orb' ? 'orb' : 'gold';
    const prev = Array.isArray(miniMarketCache.itemListingsByItemId[itemId]) ? miniMarketCache.itemListingsByItemId[itemId] : [];
    const kept = prev.filter((x) => x.moeda !== moeda && now - (x.seenAt || 0) < 20 * 60_000);
    const mapped = (Array.isArray(evData.linhas) ? evData.linhas : []).slice(0, 10).map((l) => ({
      id: Number(l.id) || 0,
      itemId,
      moeda,
      preco: Math.round(Number(l.preco) || 0),
      qtd: Math.max(1, Math.round(Number(l.qtd) || 1)),
      vendedor: String(l.vendedor || l.vendedorNick || l.nick || ''),
      seenAt: now,
    })).filter((x) => x.preco > 0);
    miniMarketCache.itemListingsByItemId[itemId] = [...kept, ...mapped].slice(0, 16);
  } else if (evType === 'market-packet' && Array.isArray(evData.linhas)) {
    const pdx = getPokedexMap();
    for (const l of evData.linhas) {
      const f = l?.ficha;
      if (!f || (l.tipo && l.tipo !== 'pokemon') || l.id == null) continue;
      if (l.estado && l.estado !== 'aberto') continue;
      const preco = Math.round(Number(l.preco) || 0);
      if (!(preco > 0)) continue;
      const moeda = l.moeda === 'orb' ? 'orb' : (l.moeda === 'gold' ? 'gold' : null);
      if (!moeda) continue;
      const sid = Number(f.speciesId) || 0;
      const rec = {
        id: Number(l.id),
        speciesId: sid,
        nome: String(f.nome || pdx[sid]?.name || `#${sid || '?'}`),
        moeda,
        preco,
        level: Math.max(1, Math.round(Number(f.level) || 1)),
        nota: Number.isFinite(Number(f.nota)) ? Math.round(Number(f.nota) * 100) / 100 : null,
        potencia: Number(f.potencia) || 1,
        shiny: !!f.shiny,
        tmElemental: f.tmElemental || null,
        tmAoe: !!f.tmAoe,
        vendedor: String(l.vendedor || l.vendedorNick || l.nick || ''),
        seenAt: now,
      };
      if (rec.shiny) {
        miniMarketCache.shinyListingsById.set(String(rec.id), rec);
        if (miniMarketCache.shinyListingsById.size > 80) {
          miniMarketCache.shinyListingsById.delete(miniMarketCache.shinyListingsById.keys().next().value);
        }
      }
      miniMarketCache.radarListingsById.set(String(rec.id), rec);
      if (miniMarketCache.radarListingsById.size > 60) {
        miniMarketCache.radarListingsById.delete(miniMarketCache.radarListingsById.keys().next().value);
      }
    }
  }
}

function obterContaConectadaParaMercado(preferId = 'c1') {
  const pref = accounts.get(preferId);
  if (pref?.connected && pref?.telemetry?.wsReady && pref.view && !pref.view.webContents.isDestroyed()) return pref;
  for (const s of ACCOUNT_SLOTS) {
    const a = accounts.get(s.id);
    if (a?.connected && a?.telemetry?.wsReady && a.view && !a.view.webContents.isDestroyed()) return a;
  }
  return null;
}

let strategyBroadcastTimer = null;
function buildStrategySnapshot(routinesSnapOverride = null, { allowOnMini = false } = {}) {
  if (IS_MINI && !allowOnMini) return null;
  const rout = routinesSnapOverride || buildCombinedRoutinesSnapshot();
  const svc = !IS_MINI ? (flipServiceInstance || getFlipService()) : null;
  const nowMs = Date.now();
  const marketItemPrices = svc ? svc.getMarketItemPrices() : miniMarketCache.itemPrices;
  const itemListingsByItemId = svc ? svc.getItemListingsMap() : miniMarketCache.itemListingsByItemId;
  const shinyListings = svc
    ? svc.getShinyListings()
    : [...miniMarketCache.shinyListingsById.values()].filter((x) => nowMs - (x.seenAt || 0) < 20 * 60_000);
  const salesBySpecies = svc?.cache?.salesBySpecies || {};
  const pdx = getPokedexMap();
  const localEv = getLatestServerEventFromLocal();
  const evento = localEv?.active ? localEv : (remoteMiniEventXp?.evento?.active ? remoteMiniEventXp.evento : localEv);
  const catalog = huntsCatalogCache.length >= (remoteMiniEventXp?.huntsCatalog?.length || 0)
    ? huntsCatalogCache
    : (remoteMiniEventXp?.huntsCatalog || []);

  const goals = strategyPlanner.avaliarObjetivosEstrategicos({
    accounts: rout.accounts,
    marketItemPrices,
    salesBySpecies,
    config: strategyConfig,
    nowMs,
  });
  const xpOptimizer = strategyPlanner.avaliarOtimizadorXp({
    accounts: rout.accounts,
    huntsCatalog: catalog,
    config: strategyConfig,
    nowMs,
  });
  const outland = strategyPlanner.avaliarPlanejadorOutland({
    accounts: rout.accounts,
    evento,
    huntsCatalog: catalog,
    marketItemPrices,
    config: strategyConfig,
    nowMs,
  });
  const buyRadar = strategyPlanner.avaliarRadarCompras({
    accounts: rout.accounts,
    marketItemPrices,
    itemListingsByItemId,
    shinyListings,
    salesBySpecies,
    pokedexMap: pdx,
    config: strategyConfig,
    nowMs,
  });

  return {
    updatedAt: nowMs,
    config: strategyPlanner.normalizarConfigEstrategia(strategyConfig),
    itemsSyncedAt: svc ? (svc.runtime?.itemsSyncedAt || null) : (miniMarketCache.itemsSyncedAt || null),
    scanStatus: { ...strategyScanStatus },
    goals,
    xpOptimizer,
    outland,
    buyRadar,
  };
}

let lastStrategyBroadcastAt = 0;
function broadcastStrategyState(immediate = false, routinesSnapOverride = null) {
  if (IS_MINI || !mainWindow || mainWindow.isDestroyed()) return;
  if (immediate) {
    if (strategyBroadcastTimer) {
      clearTimeout(strategyBroadcastTimer);
      strategyBroadcastTimer = null;
    }
    lastStrategyBroadcastAt = Date.now();
    enviarParaUI('hub:strategy-state', buildStrategySnapshot(routinesSnapOverride));
    return;
  }
  if (strategyBroadcastTimer) return;
  const minGap = lowPowerMode ? 12000 : 6000;
  const waitMs = Math.max(800, minGap - (Date.now() - lastStrategyBroadcastAt));
  strategyBroadcastTimer = setTimeout(() => {
    strategyBroadcastTimer = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      lastStrategyBroadcastAt = Date.now();
      enviarParaUI('hub:strategy-state', buildStrategySnapshot());
    }
  }, waitMs);
}

function iniciarScanShinyEstrategico({ allowMini = false } = {}) {
  if (IS_SMOKE || (IS_MINI && !allowMini)) return { ok: false, error: 'Indisponível neste modo.' };
  const target = obterContaConectadaParaMercado('c1');
  if (!target) {
    return { ok: false, error: 'Nenhuma conta conectada com WebSocket ativo para varrer ofertas Shiny.' };
  }
  if (strategyScanTimer) {
    clearTimeout(strategyScanTimer);
    strategyScanTimer = null;
  }
  const queue = [];
  for (const line of strategyPlanner.SHINY_FARMER_LINES) {
    queue.push({ speciesId: line.finalId, nome: line.finalName, moeda: 'orb' });
    if (strategyConfig.buyRadar.shinyIncludePreEvo && line.preEvoIds[0]) {
      queue.push({ speciesId: line.preEvoIds[0], nome: line.preEvoNames[0], moeda: 'orb' });
    }
  }
  let idx = 0;
  const accIdScan = target.id;
  strategyScanStatus = { running: true, progress: `0/${queue.length}`, lastAt: Date.now() };
  broadcastStrategyState(true);

  const step = () => {
    const acc = accounts.get(accIdScan) || obterContaConectadaParaMercado('c1');
    if (!acc?.connected || !acc?.telemetry?.wsReady || !acc.view || acc.view.webContents.isDestroyed() || idx >= queue.length) {
      strategyScanTimer = null;
      strategyScanStatus = { running: false, progress: `${idx}/${queue.length}`, lastAt: Date.now() };
      broadcastStrategyState(true);
      return;
    }
    const item = queue[idx++];
    strategyScanStatus = { running: true, progress: `${idx}/${queue.length} (${item.nome})`, lastAt: Date.now() };
    acc.view.webContents.send('game:command', 'flip-fetch-listings', {
      busca: '',
      especieId: item.speciesId,
      moeda: item.moeda,
      ordem: 'baratos',
      soShiny: true,
      soP5: false,
      pausarSeAberto: true,
      minGapMs: 3200,
    });
    broadcastStrategyState(false);
    strategyScanTimer = setTimeout(step, 3700);
  };
  step();
  return { ok: true, queued: queue.length, accountId: accIdScan };
}

let routinesBroadcastTimer = null;
function broadcastRoutinesState(immediate = false) {
  if (IS_MINI) return;
  const runNow = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const snap = buildCombinedRoutinesSnapshot();
    enviarParaUI('hub:routines-state', snap);
    broadcastStrategyState(false, snap);
    enviarParaOverlay();
  };
  if (immediate) {
    if (routinesBroadcastTimer) {
      clearTimeout(routinesBroadcastTimer);
      routinesBroadcastTimer = null;
    }
    runNow();
    return;
  }
  if (routinesBroadcastTimer) return;
  routinesBroadcastTimer = setTimeout(() => {
    routinesBroadcastTimer = null;
    runNow();
  }, lowPowerMode ? 3000 : 1600);
}

function broadcastBonusState() {
  if (IS_MINI) return;
  const snap = buildBonusSnapshot();
  enviarParaUI('hub:bonus-state', snap);
  enviarParaOverlay();
}

let overlayPushTimer = null;
function enviarParaOverlay(immediate = false) {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  if (immediate) {
    if (overlayPushTimer) {
      clearTimeout(overlayPushTimer);
      overlayPushTimer = null;
    }
    try {
      overlayWindow.webContents.send('hub:overlay-snapshot', buildOverlaySnapshot());
    } catch {}
    return;
  }
  if (overlayPushTimer) return;
  overlayPushTimer = setTimeout(() => {
    overlayPushTimer = null;
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    try {
      overlayWindow.webContents.send('hub:overlay-snapshot', buildOverlaySnapshot());
    } catch {}
  }, 500);
}

function criarOuMostrarOverlay() {
  if (IS_MINI) return { ok: false, error: 'Relatório flutuante é exclusivo do PC principal.' };
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.showInactive();
    overlayPrefs.visible = true;
    persistirEstadoContasConfig();
    enviarParaOverlay();
    return { ok: true, visible: true, collapsed: !!overlayPrefs.collapsed };
  }
  const h = overlayPrefs.collapsed ? 36 : Math.max(260, Number(overlayPrefs.height) || 410);
  const w = Math.max(270, Number(overlayPrefs.width) || 320);
  const opts = {
    width: w,
    height: h,
    minWidth: 260,
    minHeight: 36,
    frame: false,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    show: !IS_SMOKE,
    backgroundColor: '#0c1018',
    title: 'PokeIdle HUD Flutuante',
    icon: fs.existsSync(APP_ICON) ? APP_ICON : undefined,
    webPreferences: {
      preload: OVERLAY_PRELOAD,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  };
  if (Number.isFinite(overlayPrefs.x) && Number.isFinite(overlayPrefs.y)) {
    opts.x = overlayPrefs.x;
    opts.y = overlayPrefs.y;
  }
  overlayWindow = new BrowserWindow(opts);
  try { overlayWindow.setAlwaysOnTop(true, 'floating'); } catch {}
  overlayWindow.webContents.setFrameRate(4);
  overlayWindow.loadFile(OVERLAY_HTML);
  overlayWindow.on('moved', () => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    const b = overlayWindow.getBounds();
    overlayPrefs.x = b.x;
    overlayPrefs.y = b.y;
  });
  overlayWindow.on('resized', () => {
    if (!overlayWindow || overlayWindow.isDestroyed() || overlayPrefs.collapsed) return;
    const b = overlayWindow.getBounds();
    overlayPrefs.width = b.width;
    overlayPrefs.height = b.height;
  });
  overlayWindow.on('closed', () => {
    overlayWindow = null;
    overlayPrefs.visible = false;
  });
  overlayWindow.webContents.once('did-finish-load', () => enviarParaOverlay());
  overlayPrefs.visible = true;
  persistirEstadoContasConfig();
  return { ok: true, visible: true, collapsed: !!overlayPrefs.collapsed };
}

function aplicarModoBaixoConsumo(enabled) {
  lowPowerMode = !!enabled;
  if (lowPowerMode) {
    ultraLightEnabled = true;
    for (const acc of accounts.values()) {
      acc.videoMode = 'headless';
      acc.muted = true;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.setFrameRate(IS_MINI ? 4 : 6);
    }
  } else {
    if (mainWindow && !mainWindow.isDestroyed()) {
      atualizarFramerateMainWindow();
    }
    const cur = getAccount(activeAccountId);
    if (cur && cur.connected && !IS_MINI) {
      cur.videoMode = 'normal';
    }
  }
  sincronizarVisibilidadeContas();
  broadcastAccountsState();
  broadcastRoutinesState();
  persistirEstadoContasConfig();
  return {
    ok: true,
    lowPowerMode,
    ultraLightEnabled,
    accounts: getAccountsSnapshot(),
  };
}

async function acionarPasseConta(accId) {
  const acc = accounts.get(accId);
  if (acc?.connected && acc.view && !acc.view.webContents.isDestroyed() && acc.telemetry?.wsReady) {
    const rt = getRoutineRuntime(accId);
    const now = Date.now();
    if (now - (rt.lastPassClaimAttemptAt || 0) < 8000) {
      return { ok: true, skipped: true, reason: 'cooldown' };
    }
    rt.lastPassClaimAttemptAt = now;
    acc.view.webContents.send('game:command', 'claim-battle-pass', {});
    return { ok: true, dispatched: 'local' };
  }
  // Tenta via LAN se conta estiver rodando no Mini-PC
  if (!IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
    const rem = Array.isArray(remoteMiniRoutines?.accounts)
      ? remoteMiniRoutines.accounts.find((a) => a.id === accId && a.connected)
      : null;
    if (rem) {
      const r = await lanBridge.callLanApi(
        remoteMiniConfig.endpoint,
        remoteMiniConfig.token,
        '/api/routines',
        'POST',
        { action: 'claim-battle-pass', accountId: accId },
      );
      return { ok: !!r?.ok, dispatched: 'mini-pc', error: r?.error || null };
    }
  }
  return { ok: false, error: 'Conta desconectada.' };
}

async function verificarVotoIdleHubConta(accId) {
  const acc = accounts.get(accId);
  if (acc?.connected && acc.view && !acc.view.webContents.isDestroyed()) {
    acc.view.webContents.send('game:command', 'check-idlehub-vote', {});
    return { ok: true, dispatched: 'local' };
  }
  if (!IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
    const rem = Array.isArray(remoteMiniRoutines?.accounts)
      ? remoteMiniRoutines.accounts.find((a) => a.id === accId && a.connected)
      : null;
    if (rem) {
      const r = await lanBridge.callLanApi(
        remoteMiniConfig.endpoint,
        remoteMiniConfig.token,
        '/api/routines',
        'POST',
        { action: 'check-idlehub-vote', accountId: accId },
      );
      return { ok: !!r?.ok, dispatched: 'mini-pc', error: r?.error || null };
    }
  }
  return { ok: false, error: 'Conta desconectada.' };
}

function obterEstadoBonusTwitchConta(accountId) {
  const now = Date.now();
  const acc = accounts.get(accountId);
  const rt = getRoutineRuntime(accountId);
  if (acc?.connected && acc.wsReady && rt?.twitch) {
    const bLocal = rt.twitch.bonus;
    const active = !!(bLocal && typeof bLocal === 'object' && Object.values(bLocal).some((v) => Number(v) > now));
    return { known: true, active };
  }
  const remAcc = Array.isArray(remoteMiniRoutines?.accounts)
    ? remoteMiniRoutines.accounts.find((a) => a && a.id === accountId && a.connected && a.wsReady)
    : null;
  if (remAcc && (remAcc.twitchGame || remAcc.twitch)) {
    const bRem = remAcc.twitchGame?.bonus || remAcc.twitch?.bonus;
    const active = !!(bRem && typeof bRem === 'object' && Object.values(bRem).some((v) => Number(v) > now));
    return { known: true, active };
  }
  return { known: false, active: false };
}

function calcularDedupTwitchMs(accountId) {
  const st = obterEstadoBonusTwitchConta(accountId);
  // Só reduz dedup para 5 min quando a conta está CONECTADA e confirmada SEM bônus Twitch no jogo!
  return (st.known && !st.active) ? 5 * 60_000 : 50 * 60_000;
}

async function checarSaldosTwitchMain() {
  if (twitchState.checking) return buildBonusSnapshot();
  twitchState.checking = true;
  twitchState.error = null;
  broadcastBonusState();
  try {
    const loaded = twitchKick.lerTokensContasSeguro(ROOT_PROJECT_DIR);
    if (!loaded.ok) {
      twitchState.error = loaded.error;
      return buildBonusSnapshot();
    }
    const c1Rt = getRoutineRuntime('c1');
    const canais = twitchKick.carregarCanaisParceirosTwitch(app.getPath('userData'), c1Rt?.twitch?.oficiaisLive || []);
    const nextAccounts = {};
    for (const item of loaded.accounts) {
      try {
        const res = await twitchKick.consultarSaldosTwitchGql(item.token, canais);
        if (!res.valid) {
          nextAccounts[item.accountId] = {
            accountId: item.accountId,
            slot: item.slot,
            status: 'falha',
            login: '',
            totalPoints: 0,
            eligibleChannels: [],
            nextGoal: null,
            error: res.error,
            checkedAt: Date.now(),
          };
        } else {
          nextAccounts[item.accountId] = {
            accountId: item.accountId,
            slot: item.slot,
            status: res.canaisComSaldo.length ? 'pendente' : 'concluido',
            login: res.usuario.login,
            displayName: res.usuario.displayName,
            totalPoints: res.totalPoints,
            eligibleChannels: res.canaisComSaldo.slice(0, 8),
            nextGoal: res.nextGoal || null,
            error: null,
            checkedAt: Date.now(),
          };
        }
      } catch (e) {
        nextAccounts[item.accountId] = {
          accountId: item.accountId,
          slot: item.slot,
          status: 'falha',
          login: '',
          totalPoints: 0,
          eligibleChannels: [],
          nextGoal: null,
          error: e?.message || 'Falha GQL Twitch',
          checkedAt: Date.now(),
        };
      }
    }
    twitchState.accounts = nextAccounts;
    twitchState.lastCheckAt = Date.now();
  } finally {
    twitchState.checking = false;
    broadcastBonusState();
  }
  return buildBonusSnapshot();
}

async function resgatarTwitchMain(targetAccountId = null) {
  if (twitchState.redeeming) return { ok: false, error: 'Resgate Twitch já está em andamento.' };
  // Trava de segurança de RAM no Mini-PC: evita abrir popout temporário se a RAM disponível estiver crítica
  if (IS_MINI && process.platform === 'linux') {
    const sysRam = lerRamSistemaMb();
    const availMb = Math.max(0, (sysRam.totalMb || 0) - (sysRam.usedMb || 0));
    if (sysRam.totalMb > 0 && availMb < 220) {
      const msg = `RAM livre baixa no Mini-PC (${availMb} MB livres) — resgate Twitch adiado para proteger o farm.`;
      twitchState.error = msg;
      broadcastBonusState();
      return { ok: false, error: msg };
    }
  }
  twitchState.redeeming = true;
  twitchState.error = null;
  broadcastBonusState();
  const summary = [];
  try {
    const loaded = twitchKick.lerTokensContasSeguro(ROOT_PROJECT_DIR);
    if (!loaded.ok) {
      twitchState.error = loaded.error;
      return { ok: false, error: loaded.error };
    }
    const c1Rt = getRoutineRuntime('c1');
    const canais = twitchKick.carregarCanaisParceirosTwitch(app.getPath('userData'), c1Rt?.twitch?.oficiaisLive || []);
    const list = targetAccountId
      ? loaded.accounts.filter((a) => a.accountId === targetAccountId)
      : loaded.accounts;

    for (const item of list) {
      let gql;
      try {
        gql = await twitchKick.consultarSaldosTwitchGql(item.token, canais);
      } catch (e) {
        redeemLedger = routines.registrarResgateLedger(redeemLedger, {
          accountId: item.accountId,
          platform: 'twitch',
          channel: 'gql',
          bonusId: 'gql_error',
          bonusName: 'Consulta Twitch',
          status: 'falha',
          error: e?.message || 'Falha na API Twitch',
        });
        summary.push({ accountId: item.accountId, status: 'falha', error: e?.message });
        continue;
      }
      if (!gql.valid) {
        redeemLedger = routines.registrarResgateLedger(redeemLedger, {
          accountId: item.accountId,
          platform: 'twitch',
          channel: 'auth',
          bonusId: 'token',
          bonusName: 'Sessão Twitch',
          status: 'falha',
          error: gql.error,
        });
        summary.push({ accountId: item.accountId, status: 'falha', error: gql.error });
        continue;
      }

      twitchState.accounts[item.accountId] = {
        accountId: item.accountId,
        slot: item.slot,
        status: gql.canaisComSaldo.length ? 'pendente' : 'concluido',
        login: gql.usuario.login,
        displayName: gql.usuario.displayName,
        totalPoints: gql.totalPoints,
        eligibleChannels: gql.canaisComSaldo.slice(0, 8),
        nextGoal: gql.nextGoal || null,
        error: null,
        checkedAt: Date.now(),
      };

      const part = `persist:twitch-redeem-${item.accountId}`;
      let secretLureFeito = false;
      let resgatouAlgo = false;

      const bonusPrefs = twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs);
      if (!bonusPrefs.twitchBonuses.length) {
        summary.push({ accountId: item.accountId, status: 'pendente', detail: 'Nenhum bônus Twitch marcado nas preferências.' });
        continue;
      }

      // Só usa janela curta (5 min) se a conta está conectada e confirmadamente SEM bônus no jogo; caso contrário 50 min
      const dedupWindowMs = calcularDedupTwitchMs(item.accountId);
      let canaisAbertos = 0;
      let resgatouXpNestaRodada = false;

      for (const ch of gql.canaisComSaldo) {
        if (canaisAbertos >= 2 || resgatouXpNestaRodada) break;
        const alvos = twitchKick.selecionarAlvosTwitch({
          accountId: item.accountId,
          canal: ch.canal,
          saldo: ch.saldo,
          ledger: redeemLedger,
          secretLureFeito,
          allowedBonusIds: bonusPrefs.twitchBonuses,
          secretLureOnlyC1: bonusPrefs.secretLureOnlyC1,
          availableRewards: Array.isArray(ch.activeRewards) ? ch.activeRewards : null,
          dedupWindowMs,
        });
        if (!alvos.length) continue;

        canaisAbertos++;
        await twitchKick.injetarCookiesTwitchParticao(part, item.token, gql.usuario);
        const r = await twitchKick.resgatarNoPopoutTwitchElectron({
          partition: part,
          canal: ch.canal,
          alvos,
          ultraLightPopout: IS_MINI,
        });
        if (!r.ok) {
          redeemLedger = routines.registrarResgateLedger(redeemLedger, {
            accountId: item.accountId,
            platform: 'twitch',
            channel: ch.canal,
            bonusId: alvos[0].id,
            bonusName: alvos[0].nomeCurto,
            cost: alvos[0].custo,
            status: 'atencao',
            error: r.error || 'Loja indisponível no canal',
          });
          summary.push({ accountId: item.accountId, channel: ch.canal, status: 'atencao', error: r.error });
        } else {
          for (const res of r.results || []) {
            if (res.id === 'secret_lure_1h' && res.status === 'concluido') secretLureFeito = true;
            if (res.status === 'concluido') {
              resgatouAlgo = true;
              if (String(res.id || '').startsWith('xp_')) resgatouXpNestaRodada = true;
            }
            redeemLedger = routines.registrarResgateLedger(redeemLedger, {
              accountId: item.accountId,
              platform: 'twitch',
              channel: ch.canal,
              bonusId: res.id,
              bonusName: res.nomeCurto,
              cost: res.cost,
              status: res.status,
              error: res.error,
            });
            summary.push({ accountId: item.accountId, channel: ch.canal, bonus: res.nomeCurto, status: res.status, error: res.error });
          }
        }
      }
      if (!resgatouAlgo && !gql.canaisComSaldo.length) {
        const ng = gql.nextGoal;
        const detail = ng
          ? `Acumulando em #${ng.canal}: ${ng.saldo}/${ng.targetCost} pts (faltam ${ng.missing} p/ ${ng.targetName}).`
          : 'Sem saldo para recompensas PokéIdle ativas no momento.';
        summary.push({ accountId: item.accountId, status: 'concluido', detail });
      }
    }
    twitchState.lastCheckAt = Date.now();
    twitchState.lastRedeemAt = Date.now();
    persistirEstadoContasConfig();
    return { ok: true, summary, state: buildBonusSnapshot() };
  } catch (e) {
    const msg = e?.message || String(e || 'Erro inesperado no resgate Twitch.');
    twitchState.error = msg;
    console.error('[PokeIdle Hub] Erro em resgatarTwitchMain:', e);
    return { ok: false, error: msg, summary, state: buildBonusSnapshot() };
  } finally {
    twitchState.redeeming = false;
    broadcastBonusState();
  }
}

/**
 * Verificação leve (0 MB RAM via GQL) a cada 5 min: só abre o popout se alguma conta realmente
 * tiver saldo >= recompensa PokéIdle ativa e marcada nas preferências.
 */
async function tickAutoResgateTwitchMain() {
  if (IS_SMOKE || !routineSettings.autoRedeemTwitch || twitchAutoCheckBusy || twitchState.redeeming || twitchState.checking) return;
  twitchAutoCheckBusy = true;
  try {
    const snap = await checarSaldosTwitchMain();
    const bonusPrefs = twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs);
    if (!bonusPrefs.twitchBonuses.length) return;
    const accs = Object.values(snap?.twitch?.accounts || {});
    const precisaResgatar = accs.some((a) => {
      if (!a || !Array.isArray(a.eligibleChannels) || !a.eligibleChannels.length) return false;
      const dedupWindowMs = calcularDedupTwitchMs(a.accountId);
      return a.eligibleChannels.some((ch) => twitchKick.selecionarAlvosTwitch({
        accountId: a.accountId,
        canal: ch.canal,
        saldo: ch.saldo,
        ledger: redeemLedger,
        allowedBonusIds: bonusPrefs.twitchBonuses,
        secretLureOnlyC1: bonusPrefs.secretLureOnlyC1,
        availableRewards: Array.isArray(ch.activeRewards) ? ch.activeRewards : null,
        dedupWindowMs,
      }).length > 0);
    });
    if (precisaResgatar) {
      await resgatarTwitchMain(null);
    }
  } catch (e) {
    twitchState.error = e?.message || String(e || 'Erro no timer automático da Twitch.');
    console.error('[PokeIdle Hub] Erro em tickAutoResgateTwitchMain:', e);
    broadcastBonusState();
  } finally {
    twitchAutoCheckBusy = false;
  }
}

let kickSessionConfigured = false;
// CSS conservador na Kick: remove apenas animações CSS, SEM ocultar chat nem encolher/apagar o <video>
// (encolher video p/ 160px ou esconder chatroom pode fazer a Kick parar de creditar pontos de canal).
const KICK_HIDDEN_ECO_CSS = `
  *, *::before, *::after { animation: none !important; transition: none !important; box-shadow: none !important; backdrop-filter: none !important; }
`;
const KICK_BLOCKED_AD_HOSTS = new Set([
  'doubleclick.net', 'googlesyndication.com', 'google-analytics.com',
  'hotjar.com', 'clarity.ms', 'connect.facebook.net',
]);

async function atualizarCssEcoKickSlot(slot, showSlot) {
  if (!slot?.view || slot.view.webContents.isDestroyed()) return;
  try {
    if (!showSlot) {
      if (!slot._ecoCssKey) {
        slot._ecoCssKey = await slot.view.webContents.insertCSS(KICK_HIDDEN_ECO_CSS);
      }
    } else if (slot._ecoCssKey) {
      await slot.view.webContents.removeInsertedCSS(slot._ecoCssKey);
      slot._ecoCssKey = null;
    }
  } catch {}
}

async function iniciarSlotKickEmbutido(slotIndex, slug, nome = '', showInsideDeck = false) {
  const idx = Number(slotIndex) === 1 ? 1 : 0;
  const slot = kickSlots[idx];
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'Janela principal indisponível.' };
  const cleanSlug = String(slug || '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?kick\.com\//i, '').replace(/[/?#].*$/, '');
  const targetUrl = cleanSlug ? `https://kick.com/${encodeURIComponent(cleanSlug)}` : 'https://kick.com/';

  const part = 'persist:kick-c1';
  const ses = session.fromPartition(part);
  ses.setUserAgent(limparUserAgent(ses.getUserAgent()));
  if (!kickSessionConfigured) {
    kickSessionConfigured = true;
    ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
      try {
        const host = new URL(String(details?.url || '')).hostname.toLowerCase();
        for (const bad of KICK_BLOCKED_AD_HOSTS) {
          if (host === bad || host.endsWith('.' + bad)) return callback({ cancel: true });
        }
      } catch {}
      callback({ cancel: false });
    });
  }

  if (!slot.view || slot.view.webContents.isDestroyed()) {
    const view = new WebContentsView({
      webPreferences: {
        partition: part,
        preload: KICK_PRELOAD,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    view.webContents.setUserAgent(limparUserAgent(view.webContents.getUserAgent()));
    view.webContents.setAudioMuted(true);
    view.webContents.on('did-finish-load', () => {
      slot._ecoCssKey = null;
      atualizarCssEcoKickSlot(slot, kickVisibleSlot === idx);
      // Tenta manter a menor qualidade de vídeo (160p/360p) para aliviar GPU/CPU nas 2 lives em 2º plano
      view.webContents.executeJavaScript(`(() => {
        try {
          localStorage.setItem('playerQuality', '160p');
          localStorage.setItem('kick_player_quality', '160p');
        } catch {}
      })();`).catch(() => {});
    });
    view.webContents.on('did-fail-load', (_ev, code, _desc, failedUrl) => {
      // Ignora cancelamentos normais (-3); recarrega 1x em falha de rede transitória
      if (code === -3 || !slot.active || !slot.url) return;
      const now = Date.now();
      if (now - (slot.lastReloadAt || 0) < 25_000) return;
      slot.lastReloadAt = now;
      slot.error = `Falha de rede ao carregar Kick (${code}) — tentando reconectar...`;
      broadcastBonusState();
      setTimeout(() => {
        if (slot.active && slot.view && !slot.view.webContents.isDestroyed() && slot.url) {
          slot.view.webContents.loadURL(slot.url).catch(() => {});
        }
      }, 12_000);
    });
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (/kick\.com|cloudflare/i.test(String(url || ''))) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 560,
            height: 700,
            autoHideMenuBar: true,
            webPreferences: { partition: part, nodeIntegration: false, contextIsolation: true, sandbox: true },
          },
        };
      }
      shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    });
    mainWindow.contentView.addChildView(view);
    slot.view = view;
  }

  const changedUrl = slot.url !== targetUrl;
  slot.active = true;
  slot.channelSlug = cleanSlug;
  slot.channelName = nome || cleanSlug || 'Kick (Login)';
  slot.url = targetUrl;
  slot.status = 'concluido';
  slot.error = null;
  if (showInsideDeck) kickVisibleSlot = idx;

  sincronizarVisibilidadeContas();
  if (changedUrl) {
    slot.points = null;
    slot.planned = [];
    slot.isLive = null;
    slot.viewers = 0;
    slot.videoPlaying = null;
    slot.lastVideoTime = 0;
    slot.videoStallCount = 0;
    slot.startedAt = Date.now();
    slot.lastPointsGainAt = Date.now();
    slot.view.webContents.loadURL(targetUrl).catch(() => {});
    if (cleanSlug && !IS_SMOKE) {
      setTimeout(() => {
        if (routineSettings.autoRedeemKickC1) tickAutoResgateKickC1().catch(() => {});
        else consultarPontosKickC1Main().catch(() => {});
      }, 7000);
    }
  }
  return { ok: true, index: idx, channelSlug: cleanSlug, url: targetUrl };
}

async function consultarPontosKickC1Main() {
  if (!routines.podeUsarKickNaConta({ isMini: IS_MINI, accountId: 'c1' })) {
    return { ok: false, error: 'Kick disponível apenas no PC principal (Conta 1).' };
  }
  const activeSlots = kickSlots.filter((s) => s.active && s.view && !s.view.webContents.isDestroyed() && s.channelSlug);
  const ses = session.fromPartition('persist:kick-c1');
  const bonusPrefs = twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs);
  for (const slot of activeSlots) {
    const r = await twitchKick.tentarResgateKickC1({
      webContents: slot.view.webContents,
      sessionRef: ses,
      isMini: IS_MINI,
      accountId: 'c1',
      channelSlug: slot.channelSlug,
      ledger: redeemLedger,
      allowedKickBonuses: bonusPrefs.kickBonuses,
      dryRun: true,
    });
    slot.points = r.points;
    slot.planned = r.planned || [];
    if (typeof r.isLive === 'boolean') slot.isLive = r.isLive;
    if (typeof r.videoPlaying === 'boolean') slot.videoPlaying = r.videoPlaying;
    slot.viewers = Number(r.viewers) || slot.viewers || 0;
    slot.status = r.status || (r.ok ? 'concluido' : 'atencao');
    slot.error = r.error || null;
  }
  kickC1State.lastCheckAt = Date.now();
  broadcastBonusState();
  return { ok: true, state: buildBonusSnapshot() };
}

function pararSlotKickEmbutido(slotIndex = null) {
  const indices = slotIndex === 0 || slotIndex === 1 ? [slotIndex] : [0, 1];
  for (const idx of indices) {
    const slot = kickSlots[idx];
    if (slot.view) {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(slot.view);
      } catch {}
      try {
        if (!slot.view.webContents.isDestroyed()) slot.view.webContents.close();
      } catch {}
      slot.view = null;
    }
    slot.active = false;
    slot.url = '';
    slot.isLive = null;
    slot.viewers = 0;
    slot.videoPlaying = null;
    slot.videoStallCount = 0;
    slot.status = 'pendente';
    slot.error = null;
    if (kickVisibleSlot === idx) kickVisibleSlot = null;
  }
  sincronizarVisibilidadeContas();
  broadcastBonusState();
  return { ok: true };
}

async function abrirLiveKickC1(opts = {}) {
  if (!routines.podeUsarKickNaConta({ isMini: IS_MINI, accountId: 'c1' })) {
    return {
      ok: false,
      status: 'atencao',
      error: IS_MINI
        ? 'Kick bloqueado no Mini-PC para não sobrecarregar o hardware.'
        : 'Kick habilitado somente na Conta 1 (C1).',
    };
  }
  const merged = getMergedKickLivePartners();
  const oficiais = merged.live.length ? merged.live : merged.all;
  const manualList = Array.isArray(opts.channels)
    ? opts.channels
    : (typeof opts === 'string' && opts ? [opts] : (routineSettings.kickManualChannels || []));
  let chosen = twitchKick.selecionarCanaisKick2Lives({ manualSlugs: manualList, oficiais });
  if (!chosen.length && merged.all.length) {
    // Mesmo sem `aoVivo` prévio do jogo, abre o 1º parceiro conhecido para sondar a API da Kick e descobrir quem está ao vivo!
    chosen = merged.all.slice(0, 1).map((o) => ({ slug: o.slug, nome: o.nome }));
  }

  // Se nenhum canal foi encontrado ainda, abre slot 0 em kick.com para login/navegação dentro do Deck
  const targets = chosen.length ? chosen : [{ slug: '', nome: 'Kick (Login)' }];
  const showInside = !!opts.showInsideDeck;
  kickManuallyStopped = false;

  for (let i = 0; i < twitchKick.KICK_MAX_LIVES; i++) {
    const t = targets[i];
    if (t) {
      await iniciarSlotKickEmbutido(i, t.slug, t.nome, showInside && i === 0);
    } else if (opts.autoFill !== false) {
      pararSlotKickEmbutido(i);
    }
  }
  kickC1State.status = 'concluido';
  kickC1State.error = null;
  kickC1State.lastCheckAt = Date.now();
  broadcastBonusState();
  return { ok: true, activeCount: targets.length, channels: targets.map((t) => t.slug), visibleSlot: kickVisibleSlot };
}

function mostrarOuOcultarKickNoDeck(slotIndex = null) {
  if (!routines.podeUsarKickNaConta({ isMini: IS_MINI, accountId: 'c1' })) {
    return { ok: false, error: 'Kick disponível apenas no PC principal (Conta 1).' };
  }
  if (slotIndex === null || slotIndex === undefined || slotIndex === -1) {
    kickVisibleSlot = null;
  } else {
    const idx = Number(slotIndex) === 1 ? 1 : 0;
    const slot = kickSlots[idx];
    if (!slot.active || !slot.view || slot.view.webContents.isDestroyed()) {
      return { ok: false, error: `Live Kick #${idx + 1} não está ativa. Inicie as lives primeiro.` };
    }
    kickVisibleSlot = kickVisibleSlot === idx ? null : idx;
  }
  sincronizarVisibilidadeContas();
  broadcastBonusState();
  return { ok: true, visibleSlot: kickVisibleSlot };
}

function fecharLiveKickC1(slotIndex = null) {
  if (slotIndex === null || slotIndex === undefined) kickManuallyStopped = true;
  return pararSlotKickEmbutido(slotIndex);
}

async function descobrirParceirosKickAoVivoViaApi(forceProbe = false) {
  if (IS_MINI || IS_SMOKE) return [];
  const now = Date.now();
  if (!forceProbe && now - kickDiscoveredLiveAt < 3 * 60_000 && kickDiscoveredLive.length >= 2) {
    return kickDiscoveredLive;
  }
  const donor = kickSlots.find((s) => s.active && s.view && !s.view.webContents.isDestroyed());
  if (!donor) return kickDiscoveredLive;
  const merged = getMergedKickLivePartners();
  const slugs = merged.all
    .map((o) => o.slug)
    .filter((sl) => sl && (kickOfflineUntilBySlug[sl] || 0) <= now);
  if (!slugs.length) return kickDiscoveredLive;

  const probed = await twitchKick.sondarCanaisKickAoVivo({
    webContents: donor.view.webContents,
    slugs,
    maxLive: 6,
  });
  if (probed?.ok) {
    for (const offSlug of probed.offline || []) {
      kickOfflineUntilBySlug[offSlug] = now + 5 * 60_000;
    }
    if (Array.isArray(probed.live)) {
      kickDiscoveredLive = probed.live;
      kickDiscoveredLiveAt = now;
      if (probed.live.length) kickPartnerSourceLabel = 'API Kick ao vivo';
      for (const lv of probed.live) delete kickOfflineUntilBySlug[lv.slug];
    }
  }
  return kickDiscoveredLive;
}

async function rotacionarSlotKick(slotIndex, reason = 'manual') {
  const idx = Number(slotIndex) === 1 ? 1 : 0;
  const slot = kickSlots[idx];
  const prevSlug = String(slot?.channelSlug || '').trim().toLowerCase();
  const isNoRewardReason = /sem recompensa/i.test(String(reason || ''));
  if (prevSlug && !isNoRewardReason) {
    kickOfflineUntilBySlug[prevSlug] = Date.now() + 5 * 60_000;
  }
  await descobrirParceirosKickAoVivoViaApi(true);
  const merged = getMergedKickLivePartners();
  const now = Date.now();
  const otherSlug = String(kickSlots[idx === 0 ? 1 : 0]?.channelSlug || '').trim().toLowerCase();
  const liveComRec = merged.live.filter((o) => o.slug && (kickNoRewardUntilBySlug[o.slug] || 0) <= now);
  const next = liveComRec.find((o) => o.slug && o.slug !== prevSlug && o.slug !== otherSlug)
    || (!isNoRewardReason && merged.live.find((o) => o.slug && o.slug !== prevSlug && o.slug !== otherSlug))
    || (!isNoRewardReason && merged.live.find((o) => o.slug && o.slug !== otherSlug));
  if (!next) {
    if (!isNoRewardReason) {
      slot.error = `Nenhum outro parceiro Kick ao vivo encontrado agora (${reason}).`;
      broadcastBonusState();
    }
    return { ok: false, error: slot.error || 'Sem outro parceiro com recompensa PokeIdle ao vivo agora.', state: buildBonusSnapshot() };
  }
  await iniciarSlotKickEmbutido(idx, next.slug, next.nome || next.slug, kickVisibleSlot === idx);
  kickC1State.error = null;
  broadcastBonusState();
  return { ok: true, slotIndex: idx, channelSlug: next.slug, state: buildBonusSnapshot() };
}

async function garantirLivesKickC1Ativas({ allowStartWhenEmpty = true, forceDiscover = false } = {}) {
  if (IS_MINI || IS_SMOKE || !routineSettings.autoRedeemKickC1 || kickManuallyStopped) return false;
  if (!routines.podeUsarKickNaConta({ isMini: IS_MINI, accountId: 'c1' })) return false;

  const cleanSlug = (s) => String(s || '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?kick\.com\//i, '').replace(/[/?#].*$/, '');
  const manual = Array.isArray(routineSettings.kickManualChannels) ? routineSettings.kickManualChannels : ['', ''];
  const anyActiveNow = kickSlots.some((s) => s.active && s.view && !s.view.webContents.isDestroyed());
  if (!anyActiveNow && !allowStartWhenEmpty) return false;

  let merged = getMergedKickLivePartners();
  if (merged.meta?._source) kickPartnerSourceLabel = merged.meta._source;

  // Se ainda não temos 2 canais confirmados AO VIVO e nenhuma live aberta (ex: C1 no Mini-PC ou recém-iniciado),
  // abre slot 0 em um parceiro conhecido para sondar a API da Kick e descobrir quem está AO VIVO agora!
  const hasManualOnly = Boolean(cleanSlug(manual[0]) && cleanSlug(manual[1]));
  if (!hasManualOnly && merged.live.length < 2) {
    if (!anyActiveNow && merged.all.length) {
      const seed = merged.all.find((o) => (kickOfflineUntilBySlug[o.slug] || 0) <= Date.now()) || merged.all[0];
      if (seed) {
        await iniciarSlotKickEmbutido(0, seed.slug, seed.nome || seed.slug, false);
        await new Promise((r) => setTimeout(r, 4500));
      }
    }
    await descobrirParceirosKickAoVivoViaApi(forceDiscover || merged.live.length < 2);
    merged = getMergedKickLivePartners();
  }

  const now = Date.now();
  const liveOficiais = merged.live.filter((o) => o && o.slug && (kickOfflineUntilBySlug[o.slug] || 0) <= now);
  const liveSet = new Set(liveOficiais.map((o) => o.slug));

  let changed = false;
  for (let i = 0; i < twitchKick.KICK_MAX_LIVES; i++) {
    const slot = kickSlots[i];
    const otherSlot = kickSlots[i === 0 ? 1 : 0];
    const otherSlug = otherSlot?.active ? cleanSlug(otherSlot.channelSlug) : '';
    const manualSlug = cleanSlug(manual[i]);
    const isAlive = slot.active && slot.view && !slot.view.webContents.isDestroyed();
    const curSlug = cleanSlug(slot.channelSlug);

    if (manualSlug) {
      if (!isAlive || curSlug !== manualSlug) {
        await iniciarSlotKickEmbutido(i, manualSlug, manualSlug, false);
        changed = true;
      }
      continue;
    }

    // Se já está ativa num parceiro confirmado AO VIVO (e com recompensa PokeIdle), mantém sem interromper pontos
    const curKnownOffline = slot.isLive === false || (curSlug && (kickOfflineUntilBySlug[curSlug] || 0) > now);
    const curNoReward = curSlug && (kickNoRewardUntilBySlug[curSlug] || 0) > now;
    const liveComRecompensa = liveOficiais.filter((o) => o.slug && (kickNoRewardUntilBySlug[o.slug] || 0) <= now);
    if (isAlive && curSlug && !curKnownOffline && (!curNoReward || !liveComRecompensa.some((o) => o.slug !== otherSlug && o.slug !== curSlug)) && (liveSet.size === 0 || liveSet.has(curSlug))) {
      continue;
    }

    // Precisa iniciar (vazia após abrir o Deck) ou rotacionar (streamer ficou offline ou sem recompensa PokeIdle)
    const poolPick = liveComRecompensa.length ? liveComRecompensa : liveOficiais;
    const nextPartner = poolPick.find((o) => o.slug && o.slug !== otherSlug && o.slug !== curSlug)
      || poolPick.find((o) => o.slug && o.slug !== otherSlug);
    if (nextPartner) {
      await iniciarSlotKickEmbutido(i, nextPartner.slug, nextPartner.nome || nextPartner.slug, false);
      changed = true;
    }
  }
  if (changed) {
    kickC1State.status = 'concluido';
    kickC1State.error = null;
    kickC1State.lastCheckAt = Date.now();
    broadcastBonusState();
  } else if (!kickSlots.some((s) => s.active && s.view && !s.view.webContents.isDestroyed()) && !liveOficiais.length) {
    kickC1State.status = 'atencao';
    kickC1State.error = 'Nenhum parceiro oficial Kick encontrado ao vivo no momento (tentando novamente a cada 45s).';
    broadcastBonusState();
  }
  return changed;
}

function temBonusKickAtivoNoJogoC1() {
  const kickMeta = getC1KickMetadata();
  const b = kickMeta?.bonus;
  if (!b || typeof b !== 'object') return false;
  const c1Rt = getRoutineRuntime('c1');
  const nowServer = Date.now() - (Number(c1Rt?.serverOffsetMs) || 0);
  const prefs = twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs).kickBonuses;
  for (const key of prefs) {
    const ate = Number(b[key] || 0);
    if (ate > nowServer + 5 * 60_000) return true;
  }
  return false;
}

async function resgatarKickC1Main(accountId = 'c1', opts = {}) {
  if (!routines.podeUsarKickNaConta({ isMini: IS_MINI, accountId })) {
    const err = IS_MINI
      ? 'Kick bloqueado no Mini-PC (mantenha Kick apenas no PC principal · C1).'
      : `Kick bloqueado em ${String(accountId || '').toUpperCase()} — habilitado somente na Conta 1 (C1).`;
    return { ok: false, status: 'atencao', error: err };
  }
  const activeSlots = kickSlots.filter((s) => s.active && s.view && !s.view.webContents.isDestroyed());
  if (!activeSlots.length) {
    if (!opts.silentIfBelowCost) {
      kickC1State.status = 'pendente';
      kickC1State.error = 'Nenhuma live Kick (C1) rodando no Deck. Clique em "Iniciar 2 Lives".';
      broadcastBonusState();
    }
    return { ok: false, status: 'pendente', error: kickC1State.error, state: buildBonusSnapshot() };
  }

  const bonusPrefs = twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs);
  const ses = session.fromPartition('persist:kick-c1');
  const allResults = [];
  let anyOk = false;
  let anyRedeemed = false;
  let lastStatus = 'pendente';
  let lastErr = null;

  const slotsToRotate = [];
  const manual = Array.isArray(routineSettings.kickManualChannels) ? routineSettings.kickManualChannels : ['', ''];

  for (const slot of activeSlots) {
    if (!slot.channelSlug) continue;
    const prevPoints = slot.points;
    const res = await twitchKick.tentarResgateKickC1({
      webContents: slot.view.webContents,
      sessionRef: ses,
      isMini: IS_MINI,
      accountId: 'c1',
      channelSlug: slot.channelSlug,
      ledger: redeemLedger,
      allowedKickBonuses: bonusPrefs.kickBonuses,
      dryRun: false,
      silentIfBelowCost: !!opts.silentIfBelowCost,
    });
    const nowSlot = Date.now();
    if (res.points != null) {
      if (prevPoints == null || res.points > prevPoints) {
        slot.lastPointsGainAt = nowSlot;
      }
      slot.points = res.points;
    }
    if (typeof res.isLive === 'boolean') slot.isLive = res.isLive;
    if (typeof res.videoPlaying === 'boolean') slot.videoPlaying = res.videoPlaying;
    slot.viewers = Number(res.viewers) || slot.viewers || 0;

    // Watchdog de live offline ou vídeo travado (apenas quando não é canal manual fixo)
    const isManualSlot = Boolean(String(manual[slot.index] || '').trim());
    if (res.isLive === false) {
      kickOfflineUntilBySlug[slot.channelSlug] = nowSlot + 5 * 60_000;
      if (!isManualSlot && routineSettings.autoRedeemKickC1) {
        slotsToRotate.push({ idx: slot.index, reason: 'streamer ficou offline' });
      }
    } else if (res.isLive === true) {
      const vt = Number(res.videoTime) || 0;
      if (res.videoPlaying === false || (vt > 0 && Math.abs(vt - (slot.lastVideoTime || 0)) < 0.05)) {
        slot.videoStallCount = (slot.videoStallCount || 0) + 1;
        if (slot.videoStallCount >= 3 && nowSlot - (slot.lastReloadAt || 0) > 180_000 && slot.view && !slot.view.webContents.isDestroyed()) {
          slot.videoStallCount = 0;
          slot.lastReloadAt = nowSlot;
          slot.view.webContents.reload();
        }
      } else {
        slot.videoStallCount = 0;
        slot.lastVideoTime = vt;
      }
      if (res.hasMatchingReward === false && !res.error) {
        kickNoRewardUntilBySlug[slot.channelSlug] = nowSlot + 30 * 60_000;
        if (!isManualSlot && routineSettings.autoRedeemKickC1) {
          slotsToRotate.push({ idx: slot.index, reason: 'sem recompensa PokeIdle ativa na loja' });
        }
      } else if (res.hasMatchingReward === true) {
        delete kickNoRewardUntilBySlug[slot.channelSlug];
      }
      // Se passou 25 min sem ganhar 1 ponto (e sem erro de login/CAPTCHA), troca para outro parceiro ao vivo
      if (
        !isManualSlot
        && routineSettings.autoRedeemKickC1
        && !res.error
        && (slot.points || 0) < 200
        && slot.lastPointsGainAt > 0
        && nowSlot - slot.lastPointsGainAt > 25 * 60_000
      ) {
        slotsToRotate.push({ idx: slot.index, reason: 'sem ganho de pontos há 25m' });
      }
    }

    slot.status = res.status || (res.ok ? 'concluido' : 'falha');
    slot.error = res.error || null;
    if (res.ok) anyOk = true;
    lastStatus = slot.status;
    if (res.error) lastErr = res.error;

    if (Array.isArray(res.results) && res.results.length) {
      for (const r of res.results) {
        allResults.push(r);
        if (r.status === 'concluido') anyRedeemed = true;
        redeemLedger = routines.registrarResgateLedger(redeemLedger, {
          accountId: 'c1',
          platform: 'kick',
          channel: r.channel || slot.channelSlug || `live-${slot.index + 1}`,
          bonusId: r.bonusId || 'kick_bonus',
          bonusName: r.bonusName || 'Bônus Kick',
          cost: r.cost || 0,
          status: r.status,
          error: r.error,
        });
      }
    } else if (res.error) {
      redeemLedger = routines.registrarResgateLedger(redeemLedger, {
        accountId: 'c1',
        platform: 'kick',
        channel: slot.channelSlug || `live-${slot.index + 1}`,
        bonusId: `kick_slot_${slot.index + 1}`,
        bonusName: `Bônus Kick (Live ${slot.index + 1})`,
        status: res.status || 'atencao',
        error: res.error,
      });
    }
  }

  // Varredura rápida de TODOS os parceiros oficiais (em lotes de 5 na sessão kick.com, zero RAM extra):
  // encontra instantaneamente qualquer canal #1..#33+ que já tenha >= 200 pts acumulados e resgata!
  if (opts.sweepOtherPartners && activeSlots.length) {
    const donorWc = activeSlots[0].view.webContents;
    const mergedSweep = getMergedKickLivePartners();
    const openSlugs = new Set(activeSlots.map((s) => String(s.channelSlug || '').toLowerCase()).filter(Boolean));
    const sweepPool = [...mergedSweep.live, ...mergedSweep.all];
    const seenSweep = new Set(openSlugs);
    const extraPartners = [];
    for (const o of sweepPool) {
      const sl = String(o?.slug || o?.login || '').trim().toLowerCase();
      if (!sl || seenSweep.has(sl)) continue;
      seenSweep.add(sl);
      extraPartners.push(sl);
    }
    lastKickPartnerSweepAt = Date.now();

    const scan = await twitchKick.varrerSaldosParceirosKick({
      webContents: donorWc,
      sessionRef: ses,
      slugs: extraPartners,
      minPoints: 200,
    });
    const readyList = Array.isArray(scan?.ready) ? scan.ready : [];
    for (const entry of readyList) {
      if (donorWc.isDestroyed()) break;
      const extraSlug = entry.slug;
      const res = await twitchKick.tentarResgateKickC1({
        webContents: donorWc,
        sessionRef: ses,
        isMini: IS_MINI,
        accountId: 'c1',
        channelSlug: extraSlug,
        ledger: redeemLedger,
        allowedKickBonuses: bonusPrefs.kickBonuses,
        dryRun: false,
        silentIfBelowCost: true,
      });
      if (Array.isArray(res.results) && res.results.length) {
        for (const r of res.results) {
          allResults.push(r);
          if (r.status === 'concluido') {
            anyRedeemed = true;
            anyOk = true;
          }
          redeemLedger = routines.registrarResgateLedger(redeemLedger, {
            accountId: 'c1',
            platform: 'kick',
            channel: r.channel || extraSlug,
            bonusId: r.bonusId || 'kick_bonus',
            bonusName: r.bonusName || 'Bônus Kick',
            cost: r.cost || 0,
            status: r.status,
            error: r.error,
          });
        }
      }
    }
  }

  // Se resgatou com sucesso, limpa falhas antigas da Kick no ledger para remover o banner vermelho do topo
  if (anyRedeemed) {
    for (const [k, v] of Object.entries(redeemLedger)) {
      if (v && v.platform === 'kick' && v.status === 'falha') {
        delete redeemLedger[k];
      }
    }
  }

  // Rotaciona automaticamente slots detectados offline ou travados sem ganho de pontos
  for (const rot of slotsToRotate) {
    await rotacionarSlotKick(rot.idx, rot.reason).catch(() => {});
  }

  kickC1State.lastRedeemAt = Date.now();
  kickC1State.status = anyRedeemed ? 'concluido' : (lastErr ? lastStatus : 'pendente');
  kickC1State.error = anyRedeemed ? null : lastErr;
  if (allResults.length || lastErr) persistirEstadoContasConfig();
  broadcastBonusState();
  broadcastRoutinesState();
  return { ok: anyOk, redeemed: anyRedeemed, status: kickC1State.status, error: kickC1State.error, results: allResults, state: buildBonusSnapshot() };
}

async function tickAutoResgateKickC1() {
  if (IS_MINI || IS_SMOKE || kickAutoRedeemBusy || !routineSettings.autoRedeemKickC1) return;
  kickAutoRedeemBusy = true;
  try {
    // 1) Auto-inicia as 2 lives em 2º plano após abrir o Deck e rotaciona se algum streamer ficar offline
    const startedOrRotated = await garantirLivesKickC1Ativas({ allowStartWhenEmpty: true });
    const temKickAtiva = kickSlots.some((s) => s.active && s.channelSlug && s.view && !s.view.webContents.isDestroyed());
    if (!temKickAtiva) return;
    // Se acabou de abrir a página agora, aguarda 6s para cookies/DOM carregarem antes de consultar API v2
    if (startedOrRotated) {
      await new Promise((r) => setTimeout(r, 6000));
    }
    const semBonusAtivo = !temBonusKickAtivoNoJogoC1();
    const sweepDue = semBonusAtivo || (Date.now() - lastKickPartnerSweepAt >= 3 * 60_000);
    await resgatarKickC1Main('c1', { silentIfBelowCost: true, sweepOtherPartners: sweepDue });
  } catch (e) {
    kickC1State.error = e?.message || String(e || 'Erro no timer automático da Kick.');
    console.error('[PokeIdle Hub] Erro em tickAutoResgateKickC1:', e);
    broadcastBonusState();
  }
  finally {
    kickAutoRedeemBusy = false;
  }
}

function verificarNotificacaoVip(accId, vipEval) {
  if (IS_SMOKE || !vipEval?.expirandoEmBreve) return;
  const rt = getRoutineRuntime(accId);
  const dayKey = `${accId}:${Math.floor(Date.now() / routines.DIA_MS)}:${routineSettings.vipWarnHours}`;
  if (rt.vipNotifiedKey === dayKey) return;
  rt.vipNotifiedKey = dayKey;
  try {
    if (Notification.isSupported()) {
      new Notification({
        title: `VIP acabando — ${accId.toUpperCase()}`,
        body: vipEval.detalhe,
      }).show();
    }
  } catch {}
}

async function executarRotinasAutomaticas() {
  if (routineTickBusy || IS_SMOKE) return;
  routineTickBusy = true;
  try {
    // 1. Auto-resgate diário do Passe de Batalha em todas as contas conectadas (local + Mini-PC via LAN)
    if (routineSettings.autoClaimBattlePass) {
      const snap = buildCombinedRoutinesSnapshot();
      for (const acc of snap.accounts) {
        if (acc.connected && acc.wsReady && acc.battlePass?.podeResgatar) {
          await acionarPasseConta(acc.id).catch(() => {});
        }
        if (acc.vip?.expirandoEmBreve) {
          verificarNotificacaoVip(acc.id, acc.vip);
        }
      }
    }
    // 2. Resgate automático de bônus Twitch via checagem GQL leve (só abre popout quando houver recompensa ativa resgatável)
    if (routineSettings.autoRedeemTwitch) {
      await tickAutoResgateTwitchMain().catch(() => {});
    }
    // 3. Kick C1 é monitorado pelo timer dedicado de 60s (tickAutoResgateKickC1) para resgatar assim que bater 200 pts
    if (!IS_MINI && routineSettings.autoRedeemKickC1) {
      await tickAutoResgateKickC1().catch(() => {});
    }
  } finally {
    routineTickBusy = false;
  }
}

function enviarParaUI(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

let accountsBroadcastTimer = null;
function broadcastAccountsState(immediate = false) {
  const sendNow = () => {
    enviarParaUI('hub:accounts-state', {
      activeAccountId,
      ultraLightEnabled,
      lowPowerMode,
      accounts: getAccountsSnapshot(),
    });
    enviarParaOverlay();
  };
  if (immediate) {
    if (accountsBroadcastTimer) {
      clearTimeout(accountsBroadcastTimer);
      accountsBroadcastTimer = null;
    }
    sendNow();
    return;
  }
  if (accountsBroadcastTimer) return;
  accountsBroadcastTimer = setTimeout(() => {
    accountsBroadcastTimer = null;
    sendNow();
  }, 250);
}

function broadcastCommandAll(cmd, args) {
  for (const acc of accounts.values()) {
    if (acc.view && !acc.view.webContents.isDestroyed()) {
      acc.view.webContents.send('game:command', cmd, args || {});
    }
  }
}

function atualizarFramerateMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (IS_MINI) {
    const temVideoVisivel = [...accounts.values()].some(
      (a) => a.connected && a.view && !a.view.webContents.isDestroyed() && a.id === activeAccountId && a.videoMode !== 'headless',
    );
    mainWindow.webContents.setFrameRate(temVideoVisivel ? 8 : 4);
  } else {
    mainWindow.webContents.setFrameRate(lowPowerMode ? 6 : 60);
  }
}

async function limparCacheHttpParticoes(targetAccountId) {
  const targets = targetAccountId && accounts.has(targetAccountId)
    ? [accounts.get(targetAccountId).partition]
    : ACCOUNT_SLOTS.map((s) => s.partition);
  let cleared = 0;
  for (const p of targets) {
    try {
      const ses = session.fromPartition(p);
      await ses.clearCache();
      cleared++;
    } catch {}
  }
  return { ok: true, cleared };
}

function sincronizarVisibilidadeContas() {
  const kickShowing = !IS_MINI && (kickVisibleSlot === 0 || kickVisibleSlot === 1) && kickSlots[kickVisibleSlot]?.active && kickSlots[kickVisibleSlot]?.view && !kickSlots[kickVisibleSlot].view.webContents.isDestroyed();
  if (!kickShowing) kickVisibleSlot = null;

  for (const acc of accounts.values()) {
    if (!acc.view || acc.view.webContents.isDestroyed()) continue;
    try {
      const mostrar = !kickShowing && acc.id === activeAccountId && acc.videoMode !== 'headless';
      acc.view.setVisible(mostrar);
      acc.view.webContents.setBackgroundThrottling(false);
      acc.view.webContents.setFrameRate(mostrar ? (lowPowerMode ? 10 : (IS_MINI ? 8 : 60)) : 1);
      acc.view.webContents.setAudioMuted(!!acc.muted);
      acc.view.setBounds(mostrar ? lastGameBounds : { x: 0, y: 0, width: 80, height: 80 });
      acc.view.webContents.send('game:command', 'set-ultra-light', {
        enabled: ultraLightEnabled,
        rafMs: calcularRafMs(acc, mostrar),
        hidden: !mostrar,
        mini: IS_MINI,
      });
    } catch {}
  }
  atualizarFramerateMainWindow();

  if (!IS_MINI) {
    for (const slot of kickSlots) {
      if (!slot.view || slot.view.webContents.isDestroyed()) continue;
      try {
        const showSlot = kickShowing && kickVisibleSlot === slot.index;
        slot.view.setVisible(showSlot);
        slot.view.webContents.setBackgroundThrottling(false);
        slot.view.webContents.setFrameRate(showSlot ? (lowPowerMode ? 6 : 15) : 2);
        slot.view.webContents.setAudioMuted(!showSlot);
        slot.view.setBounds(showSlot ? lastGameBounds : { x: 0, y: 0, width: 480, height: 320 });
        atualizarCssEcoKickSlot(slot, showSlot);
      } catch {}
    }
  }
}

async function conectarConta(accountId, opts = {}) {
  const acc = accounts.get(accountId);
  if (!acc || !mainWindow || mainWindow.isDestroyed()) return null;

  if (opts.videoMode === 'normal' || opts.videoMode === 'headless') {
    acc.videoMode = opts.videoMode;
  }
  if (typeof opts.muted === 'boolean') {
    acc.muted = opts.muted;
  }

  if (acc.view && !acc.view.webContents.isDestroyed()) {
    if (opts.makeActive || opts.switchTo) activeAccountId = acc.id;
    sincronizarVisibilidadeContas();
    broadcastAccountsState();
    return acc;
  }

  await configurarSessaoParticao(acc.partition);

  const view = new WebContentsView({
    webPreferences: {
      partition: acc.partition,
      preload: GAME_PRELOAD,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  const wc = view.webContents;
  wc.setUserAgent(limparUserAgent(wc.getUserAgent()));

  if (IS_SMOKE && acc.id === 'c1') {
    wc.on('console-message', (ev) => {
      console.log(`[SMOKE][game console lv=${ev.level}] ${ev.message}`);
    });
  }

  wc.on('did-fail-load', (_ev, code, desc, url, isMainFrame) => {
    if (IS_SMOKE && acc.id === 'c1') {
      console.error(`[SMOKE][game fail-load] ${code} ${desc} (${url})`);
    }
    // Ignora ERR_ABORTED (-3) disparado por reloads intencionais e subframes (ads/turnstile)
    if (!isMainFrame || code === -3) return;
    if (acc.telemetry) {
      acc.telemetry.wsReady = false;
      acc.telemetry.loadingBoot = false;
    }
    const now = Date.now();
    if (now - (acc._loadFailResetAt || 0) > 120_000) {
      acc._loadFailCount = 0;
      acc._loadFailResetAt = now;
    }
    acc._loadFailCount = (acc._loadFailCount || 0) + 1;
    if (acc._loadFailCount <= 3 && !IS_SMOKE) {
      const waitMs = [4000, 10000, 20000][acc._loadFailCount - 1] || 15000;
      if (acc._loadRetryTimer) clearTimeout(acc._loadRetryTimer);
      acc._loadRetryTimer = setTimeout(() => {
        acc._loadRetryTimer = null;
        if (acc.connected && acc.view && !acc.view.webContents.isDestroyed()) {
          acc.telemetry.loadingBoot = true;
          acc.view.webContents.loadURL(GAME_URL).catch(() => {});
        }
      }, waitMs);
    }
    broadcastAccountsState();
  });

  wc.on('render-process-gone', (_ev, details) => {
    const reason = String(details?.reason || 'unknown');
    if (reason === 'clean-exit') return;
    if (acc.telemetry) {
      acc.telemetry.wsReady = false;
      acc.telemetry.loadingBoot = false;
      acc.telemetry.wsClosedAt = Date.now();
    }
    registrarEventoRecenteConta(acc, 'info', `Renderer reiniciando (${reason})`);
    const now = Date.now();
    if (!IS_SMOKE && now - (acc._lastCrashRecoverAt || 0) > 15_000) {
      acc._lastCrashRecoverAt = now;
      if (acc._loadRetryTimer) clearTimeout(acc._loadRetryTimer);
      acc._loadRetryTimer = setTimeout(() => {
        acc._loadRetryTimer = null;
        if (acc.connected && acc.view && !acc.view.webContents.isDestroyed()) {
          acc.telemetry.loadingBoot = true;
          acc.view.webContents.loadURL(GAME_URL).catch(() => {});
        }
      }, 3000);
    }
    broadcastAccountsState();
  });

  wc.setWindowOpenHandler(({ url }) => {
    if (ehUrlAuthPermitida(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 540,
          height: 700,
          autoHideMenuBar: true,
          webPreferences: {
            partition: acc.partition,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
          },
        },
      };
    }
    shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  wc.on('did-create-window', (childWin) => {
    childWin.on('closed', () => agendarFlushSessao(1500));
  });

  const registrarUrlNavegacao = (rawUrl) => {
    try {
      const u = new URL(String(rawUrl || ''));
      acc.telemetry.pageUrl = `${u.origin}${u.pathname}`;
    } catch {}
  };
  wc.on('did-navigate', (_ev, navUrl) => registrarUrlNavegacao(navUrl));
  wc.on('did-navigate-in-page', (_ev, navUrl) => registrarUrlNavegacao(navUrl));

  wc.on('did-finish-load', () => {
    acc._loadFailCount = 0;
    if (acc._loadRetryTimer) {
      clearTimeout(acc._loadRetryTimer);
      acc._loadRetryTimer = null;
    }
    registrarUrlNavegacao(wc.getURL());
    sincronizarVisibilidadeContas();
    wc.send('game:command', 'set-auto-reload', { enabled: autoReloadEnabled });
    wc.send('game:command', 'set-ultra-light', {
      enabled: ultraLightEnabled,
      rafMs: calcularRafMs(acc),
      hidden: acc.videoMode === 'headless' || acc.id !== activeAccountId,
      mini: IS_MINI,
    });
    enviarParaUI('hub:game-loaded', {
      accountId: acc.id,
      url: wc.getURL(),
      huntExtLoaded: !!extIdByKey.get(`hunt:${acc.partition}`),
      rotomExtLoaded: !!extIdByKey.get(`rotom:${acc.partition}`),
      radarExtLoaded: !!extIdByKey.get(`radar:${acc.partition}`),
    });
    broadcastAccountsState();
    agendarFlushSessao(45000);
  });

  acc.view = view;
  acc.connected = true;
  acc.autoEcoDone = false;
  acc.autoEcoTries = 0;
  acc.autoEcoManualOff = false;
  acc.lastAutoEcoAt = 0;
  acc.telemetry = createEmptyTelemetry();
  acc.telemetry.connectedAt = Date.now();
  if (opts.makeActive || opts.switchTo) activeAccountId = acc.id;

  mainWindow.contentView.addChildView(view);
  sincronizarVisibilidadeContas();
  broadcastAccountsState();
  wc.loadURL(GAME_URL).catch(() => {});
  return acc;
}

function limparPendingMarketDeal(accountId) {
  const pending = pendingMarketDealByAccount.get(accountId);
  if (pending?.timer) clearTimeout(pending.timer);
  pendingMarketDealByAccount.delete(accountId);
}

function flushPendingMarketDeal(acc) {
  if (!acc || !acc.view || acc.view.webContents.isDestroyed()) return false;
  const pending = pendingMarketDealByAccount.get(acc.id);
  if (!pending) return false;
  if (acc.telemetry?.captchaRequired || acc.telemetry?.loginRequired) {
    limparPendingMarketDeal(acc.id);
    enviarParaUI('hub:game-event', {
      accountId: acc.id,
      type: 'open-market-deal-result',
      payload: {
        ok: false,
        anuncioId: pending.deal.anuncioId,
        nome: pending.deal.nome,
        error: acc.telemetry.captchaRequired
          ? `Conta ${acc.id.toUpperCase()} exige CAPTCHA no PokeIdle. Resolva na tela exibida e clique em Ver novamente.`
          : `Faça login na conta ${acc.id.toUpperCase()} no PokeIdle exibido para abrir o achadinho.`,
        ts: Date.now(),
      },
    });
    return false;
  }
  if (!acc.telemetry?.wsReady || !acc.telemetry?.player?.nick) return false;
  limparPendingMarketDeal(acc.id);
  setTimeout(() => {
    if (acc.view && !acc.view.webContents.isDestroyed()) {
      acc.view.webContents.send('game:command', 'open-market-deal', pending.deal);
    }
  }, 600);
  return true;
}

async function abrirAnuncioNoMercadoMain(rawDeal = {}) {
  const deal = {
    anuncioId: Number(rawDeal?.anuncioId) || 0,
    nome: String(rawDeal?.nome || '').trim(),
    speciesId: Number(rawDeal?.speciesId) || 0,
    tipo: String(rawDeal?.tipo || 'pokemon').toLowerCase(),
    itemId: Number(rawDeal?.itemId) || 0,
    sourceAccountId: String(rawDeal?.sourceAccountId || 'c1').toLowerCase(),
  };

  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }

  const preferredId = accounts.has(deal.sourceAccountId) ? deal.sourceAccountId : 'c1';
  let targetAcc = accounts.get(preferredId);
  let note = '';

  const isLocalConnected = (a) => !!(a && a.connected && a.view && !a.view.webContents.isDestroyed());
  if (!isLocalConnected(targetAcc)) {
    const runningOnMini = !IS_MINI && Array.isArray(remoteMiniRoutines?.accounts)
      && remoteMiniRoutines.accounts.some((a) => a.id === preferredId && a.connected);

    if (runningOnMini) {
      // Mercado é global: usa outra conta já aberta localmente se existir, sem derrubar o farm no Mini-PC
      const localAlt = [...accounts.values()].find((a) => isLocalConnected(a) && a.telemetry?.wsReady)
        || [...accounts.values()].find((a) => isLocalConnected(a));
      if (localAlt) {
        targetAcc = localAlt;
        note = `${preferredId.toUpperCase()} está no Mini-PC — exibindo o achadinho no Mercado pela conta ${localAlt.id.toUpperCase()}.`;
      } else {
        return {
          ok: false,
          reason: 'on_mini_pc',
          error: `${preferredId.toUpperCase()} está farmando no Mini-PC e não há nenhuma conta aberta neste PC. Puxe uma conta para o Deck ou conecte outra aba para abrir o PokeIdle.`,
        };
      }
    } else {
      // Conta está desconectada nos 2 PCs -> conecta automaticamente em Vídeo Normal no Deck
      await conectarConta(preferredId, { makeActive: true, videoMode: 'normal', muted: false });
      persistirEstadoContasConfig();
      targetAcc = accounts.get(preferredId);
      note = `Conectando PokeIdle na conta ${preferredId.toUpperCase()} para abrir ${deal.nome || (deal.anuncioId ? `#${deal.anuncioId}` : 'o anúncio')}...`;
    }
  }

  if (!isLocalConnected(targetAcc)) {
    return { ok: false, error: 'Não foi possível abrir a janela do PokeIdle para esta conta.' };
  }

  kickVisibleSlot = null;
  activeAccountId = targetAcc.id;
  targetAcc.videoMode = 'normal';
  sincronizarVisibilidadeContas();
  broadcastAccountsState();

  const accountsState = {
    activeAccountId,
    ultraLightEnabled,
    lowPowerMode,
    accounts: getAccountsSnapshot(),
  };

  if (targetAcc.telemetry?.captchaRequired) {
    return {
      ok: false,
      shownGame: true,
      accountId: targetAcc.id,
      accountsState,
      error: `PokeIdle exibido em ${targetAcc.id.toUpperCase()}, mas há um CAPTCHA pendente. Resolva na tela e clique em Ver novamente.`,
    };
  }
  if (targetAcc.telemetry?.loginRequired) {
    return {
      ok: false,
      shownGame: true,
      accountId: targetAcc.id,
      accountsState,
      error: `PokeIdle exibido em ${targetAcc.id.toUpperCase()}, mas a conta está na tela de login. Entre primeiro para abrir o achadinho.`,
    };
  }

  if (targetAcc.telemetry?.wsReady && targetAcc.telemetry?.player?.nick) {
    limparPendingMarketDeal(targetAcc.id);
    targetAcc.view.webContents.send('game:command', 'open-market-deal', deal);
    return {
      ok: true,
      dispatched: true,
      accountId: targetAcc.id,
      note,
      accountsState,
    };
  }

  // Ainda carregando / reconectando WebSocket -> enfileira abertura automática assim que conectar
  limparPendingMarketDeal(targetAcc.id);
  const timer = setTimeout(() => {
    const cur = pendingMarketDealByAccount.get(targetAcc.id);
    if (!cur) return;
    pendingMarketDealByAccount.delete(targetAcc.id);
    enviarParaUI('hub:game-event', {
      accountId: targetAcc.id,
      type: 'open-market-deal-result',
      payload: {
        ok: false,
        anuncioId: deal.anuncioId,
        nome: deal.nome,
        error: `PokeIdle aberto em ${targetAcc.id.toUpperCase()}, mas o servidor não respondeu em 20s. Verifique o login e clique em Ver novamente.`,
        ts: Date.now(),
      },
    });
  }, 20_000);
  pendingMarketDealByAccount.set(targetAcc.id, { deal, createdAt: Date.now(), timer });

  return {
    ok: true,
    queued: true,
    accountId: targetAcc.id,
    note: note || `PokeIdle exibido em ${targetAcc.id.toUpperCase()} — abrindo ${deal.nome || 'anúncio'} assim que o jogo conectar...`,
    accountsState,
  };
}

function desconectarConta(accountId) {
  const acc = accounts.get(accountId);
  if (!acc) return false;
  limparPendingMarketDeal(accountId);
  if (acc._softReclaimFallbackTimer) {
    clearTimeout(acc._softReclaimFallbackTimer);
    acc._softReclaimFallbackTimer = null;
  }
  if (acc._loadRetryTimer) {
    clearTimeout(acc._loadRetryTimer);
    acc._loadRetryTimer = null;
  }
  if (acc.view) {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.contentView.removeChildView(acc.view);
      }
    } catch {}
    try {
      if (!acc.view.webContents.isDestroyed()) {
        acc.view.webContents.close();
      }
    } catch {}
  }
  acc.view = null;
  acc.connected = false;
  acc.autoEcoDone = false;
  acc.autoEcoTries = 0;
  acc.autoEcoManualOff = false;
  acc.lastAutoEcoAt = 0;
  acc.telemetry = createEmptyTelemetry();
  routineRuntimeByAccount[accountId] = createEmptyRoutineRuntime();
  const prevTower = towerRuntimeByAccount[accountId];
  if (prevTower?.tickTimer) {
    clearInterval(prevTower.tickTimer);
    prevTower.tickTimer = null;
  }
  limparTimerEscolhaTorre(prevTower);
  towerRuntimeByAccount[accountId] = createEmptyTowerRuntime();
  if (autoSellRuntime[accountId]) {
    autoSellRuntime[accountId] = { inventory: null, myListings: [], myListingsSynced: false, lastSyncAt: 0, busyUntil: 0, error: null };
  }
  if (activeAccountId === accountId) {
    const prox = ACCOUNT_SLOTS.find((s) => accounts.get(s.id)?.connected);
    activeAccountId = prox ? prox.id : 'c1';
  }
  sincronizarVisibilidadeContas();
  broadcastAccountsState();
  return true;
}

function confirmarTransferenciaLocalSeProgresso(acc) {
  if (!IS_MINI || !acc?.id || !acc?.telemetry?.wsReady) return;
  const entry = miniTransferVerifyByAccount[acc.id];
  if (!entry || entry.status !== 'pendente') return;
  const lastProg = Number(acc.telemetry.lastProgressAt || 0);
  if (lastProg > entry.startedAt && lastProg > entry.baselineProgressAt) {
    const rt = getRoutineRuntime(acc.id);
    const kindTxt = acc.telemetry.lastProgressKind || 'jogo';
    entry.status = 'concluido';
    entry.phase = 'confirmed';
    entry.verifiedAt = Date.now();
    entry.detail = `Farm confirmado: progresso real (${kindTxt}) observado em ${rt.nick || acc.id.toUpperCase()} no Mini-PC.`;
    limparTimersTransferenciaConta(acc.id);
    broadcastRoutinesState();
  }
}

function recarregarSessaoParaMini(acc, opts = {}) {
  if (!acc?.view || acc.view.webContents.isDestroyed()) return false;
  const wc = acc.view.webContents;
  const forceHard = !!opts.hard;
  acc.videoMode = 'headless';
  acc.muted = true;
  if (acc._softReclaimFallbackTimer) {
    clearTimeout(acc._softReclaimFallbackTimer);
    acc._softReclaimFallbackTimer = null;
  }
  sincronizarVisibilidadeContas();

  const curUrl = String(wc.getURL() || '');
  const onGamePage = curUrl.startsWith(GAME_URL);

  // Caminho 1 (preferido): retomada suave sem recarregar 89k linhas de JS nem refazer bootstrap()
  // Clica diretamente em #sessao-tomada-jogar ("Jogar aqui") no DOM quando o celular tomou a sessão (4001)
  if (!forceHard && onGamePage) {
    if (acc.telemetry) {
      acc.telemetry.connectedAt = Date.now();
    }
    try {
      wc.send('game:command', 'reclaim-session-soft', {});
    } catch {
      return recarregarSessaoParaMini(acc, { hard: true });
    }
    // Se em 7s a retomada suave não abrir WS (e não estiver carregando, em login nem CAPTCHA), escala para reload completo
    acc._softReclaimFallbackTimer = setTimeout(() => {
      acc._softReclaimFallbackTimer = null;
      if (!acc.connected || !acc.view || acc.view.webContents.isDestroyed()) return;
      const t = acc.telemetry;
      if (t?.wsReady || t?.loginRequired || t?.captchaRequired || t?.loadingBoot) return;
      recarregarSessaoParaMini(acc, { hard: true });
    }, 7000);
    broadcastAccountsState();
    return true;
  }

  // Caminho 2 (fallback / hard): reload completo ou retorno à URL oficial do jogo
  acc.autoEcoDone = false;
  acc.autoEcoTries = 0;
  if (acc.telemetry) {
    acc.telemetry.wsReady = false;
    acc.telemetry.hasBaselineState = false;
    acc.telemetry.wsClosedAt = 0;
    acc.telemetry.wsCloseCode = 0;
    acc.telemetry.loginRequired = false;
    acc.telemetry.captchaRequired = false;
    acc.telemetry.sessionTaken = false;
    acc.telemetry.ipLimitReached = false;
    acc.telemetry.loadingBoot = true;
    acc.telemetry.socketAlertKey = '';
    acc.telemetry.socketAlertText = '';
    acc.telemetry.connectedAt = Date.now();
  }
  if (onGamePage) {
    wc.reload();
  } else {
    wc.loadURL(GAME_URL).catch(() => {});
  }
  broadcastAccountsState();
  return true;
}

function atualizarTelemetriaConta(acc, type, payload) {
  const t = acc.telemetry;
  const now = Date.now();
  if (type === 'ws-status') {
    const prevReady = !!t.wsReady;
    const code = Number(payload?.code) || 0;
    t.wsReady = payload?.readyState === 1;
    if (t.wsReady) {
      t.lastWsMsgAt = now;
      t.wsClosedAt = 0;
      t.wsCloseCode = 0;
      t.sessionTaken = false;
      t.ipLimitReached = false;
      t.loadingBoot = false;
      t.socketAlertKey = '';
      t.socketAlertText = '';
      if (acc._softReclaimFallbackTimer) {
        clearTimeout(acc._softReclaimFallbackTimer);
        acc._softReclaimFallbackTimer = null;
      }
    } else if (prevReady || payload?.readyState === 3) {
      t.wsClosedAt = now;
      if (code > 0) t.wsCloseCode = code;
      if (code === 4001) {
        t.sessionTaken = true;
        t.loadingBoot = false;
        registrarEventoRecenteConta(acc, 'info', 'Sessão tomada por outra aba/aparelho (4001)', now);
      }
    }
  } else if (type === 'page-health' && payload && typeof payload === 'object') {
    t.loginRequired = !!payload.loginRequired;
    t.captchaRequired = !!payload.captchaRequired;
    t.sessionTaken = !!payload.sessionTaken;
    t.ipLimitReached = !!payload.ipLimitReached;
    t.loadingBoot = !!payload.loadingBoot;
    if (Number(payload.wsCloseCode) > 0) t.wsCloseCode = Number(payload.wsCloseCode);
    if (typeof payload.socketAlertKey === 'string') t.socketAlertKey = payload.socketAlertKey;
    if (typeof payload.socketAlertText === 'string') t.socketAlertText = payload.socketAlertText;
    if (payload.pageUrl) t.pageUrl = String(payload.pageUrl);
    if (Number(payload.lastWsMsgAt) > t.lastWsMsgAt) t.lastWsMsgAt = Number(payload.lastWsMsgAt);
    if (typeof payload.wsReady === 'boolean') {
      if (t.wsReady && !payload.wsReady) t.wsClosedAt = now;
      t.wsReady = payload.wsReady;
      if (t.wsReady) {
        t.wsClosedAt = 0;
        t.sessionTaken = false;
        t.ipLimitReached = false;
        t.loadingBoot = false;
      }
    }
    if (payload.initialized && t.wsReady) {
      t.loginRequired = false;
      if (!payload.captchaRequired) t.captchaRequired = false;
      if (!t.lastWsMsgAt) t.lastWsMsgAt = now;
    }
  } else if (type === 'reclaim-session-result' && payload && typeof payload === 'object') {
    const mode = String(payload.mode || '');
    const entry = miniTransferVerifyByAccount[acc.id];
    if (mode === 'needs-reload') {
      if (acc._softReclaimFallbackTimer) {
        clearTimeout(acc._softReclaimFallbackTimer);
        acc._softReclaimFallbackTimer = null;
      }
      recarregarSessaoParaMini(acc, { hard: true });
      if (entry && entry.status === 'pendente') {
        entry.hardReloaded = true;
        entry.detail = `Recarregando ${acc.id.toUpperCase()} no Mini-PC e aguardando progresso real...`;
        broadcastRoutinesState();
      }
    } else if (mode === 'clicked-sessao-tomada' || mode === 'clicked-ip-retry') {
      if (entry && entry.status === 'pendente') {
        entry.detail = mode === 'clicked-sessao-tomada'
          ? `Botão "Jogar aqui" acionado em ${acc.id.toUpperCase()} no Mini-PC — aguardando progresso real (XP/Gold/abate)...`
          : `Tentando reconectar ${acc.id.toUpperCase()} após limite de IP no Mini-PC...`;
        broadcastRoutinesState();
      }
    } else if (mode === 'ws-already-open') {
      if (acc._softReclaimFallbackTimer) {
        clearTimeout(acc._softReclaimFallbackTimer);
        acc._softReclaimFallbackTimer = null;
      }
      if (entry && entry.status === 'pendente') {
        entry.detail = payload.noCentro
          ? `${acc.id.toUpperCase()} conectada no Centro Pokémon (sem caçar) — volte para a hunt em Controle.`
          : `WebSocket ativo em ${acc.id.toUpperCase()} — aguardando progresso real (XP/Gold/abate)...`;
        broadcastRoutinesState();
      }
    } else if (mode === 'need_login' || mode === 'captcha_required' || mode === 'booting') {
      if (acc._softReclaimFallbackTimer) {
        clearTimeout(acc._softReclaimFallbackTimer);
        acc._softReclaimFallbackTimer = null;
      }
      if (mode === 'booting' && entry && entry.status === 'pendente') {
        entry.detail = `Jogo ainda carregando catálogos em ${acc.id.toUpperCase()} no Mini-PC — aguardando conexão e progresso real...`;
        broadcastRoutinesState();
      }
    }
  } else if (type === 'combat-progress' && payload && typeof payload === 'object') {
    t.lastWsMsgAt = now;
    if (t.wsReady) {
      t.lastProgressAt = now;
      t.lastProgressKind = String(payload.kind || 'abate');
      confirmarTransferenciaLocalSeProgresso(acc);
    }
  } else if (type === 'game-eco-state') {
    t.ecoActive = !!payload?.ativo;
  } else if ((type === 'player-state' || type === 'player-delta') && payload && typeof payload === 'object') {
    const oldNick = t.player.nick;
    const oldXp = Number(t.player.xp) || 0;
    const oldGold = Number(t.player.gold) || 0;
    const oldLevel = Number(t.player.level) || 0;
    for (const k of ['nick', 'level', 'gold', 'diamonds', 'orbs', 'xp', 'xpNivel', 'xpProximo']) {
      if (payload[k] !== undefined && payload[k] !== null) t.player[k] = payload[k];
    }
    t.lastWsMsgAt = now;
    if (type === 'player-state') {
      // `welcome` apenas hidrata a foto inicial do servidor — nunca conta como progresso real de farm!
      t.hasBaselineState = true;
    } else if (t.hasBaselineState && t.wsReady) {
      const newXp = Number(t.player.xp) || 0;
      const newGold = Number(t.player.gold) || 0;
      const newLevel = Number(t.player.level) || 0;
      if (newXp > oldXp || newLevel > oldLevel) {
        t.lastProgressAt = now;
        t.lastProgressKind = 'xp';
        confirmarTransferenciaLocalSeProgresso(acc);
      } else if (newGold > oldGold) {
        t.lastProgressAt = now;
        t.lastProgressKind = 'gold';
        confirmarTransferenciaLocalSeProgresso(acc);
      }
    }
    if (t.player.nick) {
      t.loginRequired = false;
      if (type === 'player-state') t.captchaRequired = false;
    }
    if (t.player.nick && (!t.farmSession.anchored || (type === 'player-state' && oldNick && oldNick !== t.player.nick))) {
      t.farmSession.anchored = true;
      t.farmSession.startAt = now;
      t.farmSession.startXp = Number(t.player.xp) || 0;
      t.farmSession.startGold = Number(t.player.gold) || 0;
      t.farmSession.startLevel = Number(t.player.level) || 0;
      t.farmSession.xpSamples = [];
    }
    if (t.player.nick && Number(t.player.xp) > 0) {
      registrarAmostraXpSessao(t.farmSession, Number(t.player.xp), now);
    }
    if (typeof payload.ecoActive === 'boolean') {
      t.ecoActive = payload.ecoActive;
    }
    if (IS_MINI && acc.videoMode === 'headless' && !t.ecoActive && !acc.autoEcoManualOff && (acc.autoEcoTries || 0) < 3) {
      if (type === 'player-state' || (now - (acc.lastAutoEcoAt || 0) > 8000)) {
        acc.autoEcoDone = true;
        acc.autoEcoTries = (acc.autoEcoTries || 0) + 1;
        acc.lastAutoEcoAt = now;
        setTimeout(() => {
          if (acc.view && !acc.view.webContents.isDestroyed() && acc.videoMode === 'headless' && !acc.telemetry.ecoActive) {
            acc.view.webContents.send('game:command', 'set-game-eco', { active: true });
          }
        }, type === 'player-state' ? 1600 : 400);
      }
    }
  } else if (type === 'battle-events' && Array.isArray(payload)) {
    t.lastWsMsgAt = now;
    if (t.wsReady && payload.length > 0) {
      t.lastProgressAt = now;
      t.lastProgressKind = 'batalha';
      confirmarTransferenciaLocalSeProgresso(acc);
    }
    for (const e of payload) {
      const tipo = e.tipo || e.ev;
      if (tipo === 'capturado') {
        if (e.pokemon?.shiny) {
          t.farmSession.shinies++;
          registrarEventoRecenteConta(acc, 'shiny', `✨ Shiny capturado: ${e.pokemon?.nome || 'Pokémon'}`, now);
        } else if (e.pokemon?.nome) {
          registrarEventoRecenteConta(acc, 'captura', `Capturou ${e.pokemon.nome}`, now);
        }
      } else if (tipo === 'bossMorto') {
        t.farmSession.bosses++;
        registrarEventoRecenteConta(acc, 'boss', `Boss derrotado${e.nome ? `: ${e.nome}` : ''}`, now);
      } else if (tipo === 'morte' && Array.isArray(e.drops)) {
        for (const d of e.drops) {
          if (Number(d.itemId) === 70000 || /token|fragmento|osso|shiny/i.test(String(d.nome || ''))) {
            t.farmSession.tokens += Number(d.qtd || 1);
            registrarEventoRecenteConta(acc, 'drop', `+${Number(d.qtd || 1)}x ${d.nome || 'Drop raro'}`, now);
          }
        }
      } else if (tipo === 'desmaiou' || tipo === 'revive') {
        registrarEventoRecenteConta(acc, tipo, tipo === 'revive' ? 'Auto-revive acionado' : 'Pokémon desmaiou', now);
      }
    }
  }
}

// IPCs entre Game Preload <-> Main <-> UI
ipcMain.on('hub:get-boot-opts', (ev) => {
  const acc = findAccountByWebContents(ev.sender);
  ev.returnValue = {
    mini: IS_MINI,
    hidden: !acc || acc.videoMode === 'headless' || acc.id !== activeAccountId,
    ultraLight: ultraLightEnabled,
  };
});

ipcMain.on('game:event', (ev, payload) => {
  const acc = findAccountByWebContents(ev.sender);
  if (!acc) return;

  if (payload?.type === 'auto-update-reload') {
    const agora = Date.now();
    if (!autoReloadEnabled || agora - acc.lastAutoReloadAt < 20000) return;
    acc.lastAutoReloadAt = agora;
    enviarParaUI('hub:game-event', {
      accountId: acc.id,
      type: 'update-reloading',
      payload: payload.payload || {},
    });
    setTimeout(() => {
      if (acc.view && !acc.view.webContents.isDestroyed()) {
        acc.view.webContents.reloadIgnoringCache();
      }
    }, 800);
    return;
  }

  if (payload?.type === 'twitch-partners' && Array.isArray(payload.payload)) {
    try {
      const oficiais = payload.payload
        .filter((p) => p && p.login)
        .map((p) => ({
          login: String(p.login).trim().toLowerCase(),
          nome: String(p.nome || p.login),
          ativo: p.ativo !== false,
          aoVivo: !!p.aoVivo,
        }));
      const sig = JSON.stringify(oficiais);
      if (sig !== lastTwitchPartnersSig) {
        lastTwitchPartnersSig = sig;
        fs.promises.writeFile(
          path.join(app.getPath('userData'), 'twitch-parceiros.json'),
          JSON.stringify({ atualizadoEm: Date.now(), oficiais }),
          'utf8',
        ).catch(() => {});
      }
    } catch {}
    return;
  }

  const prevNick = acc.telemetry.player.nick;
  atualizarTelemetriaConta(acc, payload?.type, payload?.payload);

  // Rotinas, drops Outland, Passe de Batalha, IdleHub, Poções/Auto-Revive e VIP
  const evType = payload?.type;
  const evData = payload?.payload;
  if (evType === 'hunts-catalog' && evData && Array.isArray(evData.hunts) && evData.hunts.length) {
    huntsCatalogCache = evData.hunts
      .filter((h) => h && h.slug)
      .map((h) => ({
        slug: String(h.slug),
        nome: String(h.nome || h.slug),
        area: String(h.area || ''),
        regiao: String(h.regiao || h.area || ''),
        nivel: Number(h.nivel) || 1,
      }));
    persistirEstadoContasConfig();
    broadcastEventXpState();
  } else if (evType === 'hunts-full-catalog' && evData && Array.isArray(evData.hunts) && evData.hunts.length) {
    huntsFullCatalogCache = evData.hunts;
    if (evData.consts && typeof evData.consts === 'object') {
      huntConstsCache = { ...huntConstsCache, ...evData.consts };
    }
    salvarHuntCatalogCacheDisco();
  } else if (evType === 'tower-info' && evData && typeof evData === 'object') {
    const rt = getTowerRuntime(acc.id);
    rt.towerInfo = evData;
    rt.updatedAt = Date.now();
    broadcastTowerState(acc.id);
  } else if (evType === 'hunt-select-sent' && evData) {
    if (!evData.ok && evData.error) {
      appendEventXpLog(`${acc.id.toUpperCase()} troca adiada: ${evData.error}`);
      broadcastEventXpState();
    }
  } else if (evType === 'routines-state' && evData && typeof evData === 'object') {
    const rt = getRoutineRuntime(acc.id);
    const prevHadData = rt.updatedAt > 0;
    Object.assign(rt, {
      zone: String(evData.zone || ''),
      noCentro: !!evData.noCentro,
      inTower: !!evData.inTower,
      inSafari: !!evData.inSafari,
      inBoss: !!evData.inBoss,
      inMistico: !!evData.inMistico,
      outlandTier: Number(evData.outlandTier) || 0,
      diaSazonal: evData.diaSazonal && typeof evData.diaSazonal === 'object' ? evData.diaSazonal : rt.diaSazonal,
      bonusXp: evData.bonusXp && typeof evData.bonusXp === 'object' ? evData.bonusXp : rt.bonusXp,
      ginasiosPodio: evData.ginasiosPodio !== undefined ? evData.ginasiosPodio : rt.ginasiosPodio,
      medianaServidor: Number(evData.medianaServidor) || rt.medianaServidor || 0,
      alvoAtrasados: Number(evData.alvoAtrasados) || rt.alvoAtrasados || 0,
      evento: evData.evento || null,
      pvpAutoFila: typeof evData.pvpAutoFila === 'boolean' ? evData.pvpAutoFila : rt.pvpAutoFila,
      pvpEmFila: typeof evData.pvpEmFila === 'boolean' ? evData.pvpEmFila : rt.pvpEmFila,
      level: Number(evData.level) || rt.level,
      nick: String(evData.nick || rt.nick || ''),
      serverOffsetMs: Number(evData.serverOffsetMs) || 0,
      guildBonusPct: Number(evData.guildBonusPct) || 0,
      bicicleta: evData.bicicleta && typeof evData.bicicleta === 'object' ? evData.bicicleta : rt.bicicleta,
      extBestXpSlug: evData.extBestXpSlug ? String(evData.extBestXpSlug) : rt.extBestXpSlug,
      vip: evData.vip || null,
      passe: evData.passe || null,
      automation: evData.automation || null,
      items: evData.items || null,
      itemCatalog: Array.isArray(evData.itemCatalog) ? evData.itemCatalog : rt.itemCatalog,
      partyPokemons: Array.isArray(evData.partyPokemons) ? evData.partyPokemons : rt.partyPokemons,
      twitch: evData.twitch || null,
      kick: acc.id === 'c1' ? (evData.kick || null) : null,
      updatedAt: Date.now(),
    });
    if (eventXpFarm.ALT_ACCOUNT_IDS.includes(acc.id) && evData.extBestXpSlug) {
      getEventXpRuntime(acc.id).extBestXpSlug = String(evData.extBestXpSlug);
    }
    acc.telemetry.lastWsMsgAt = rt.updatedAt;
    acc.telemetry.zone = rt.zone;
    acc.telemetry.noCentro = !!rt.noCentro;
    acc.telemetry.inTower = !!rt.inTower;
    acc.telemetry.pvpAutoFila = rt.pvpAutoFila;
    acc.telemetry.pvpEmFila = rt.pvpEmFila;
    if (rt.nick) {
      acc.telemetry.loginRequired = false;
    }
    if (rt.items) {
      dropsStore = routines.sincronizarInventarioDrops(dropsStore, {
        accountId: acc.id,
        accountLabel: rt.nick || acc.label,
        zone: rt.zone,
        items: rt.items,
        itemCatalog: rt.itemCatalog,
      });
    }
    const view = buildLocalAccountRoutineView(acc.id);
    if (view.vip?.expirandoEmBreve) verificarNotificacaoVip(acc.id, view.vip);
    if (!prevHadData && acc.telemetry?.wsReady && !IS_SMOKE) {
      // Ao conectar uma conta, consulta IdleHub e resgata passe se pendente
      setTimeout(() => {
        if (acc.view && !acc.view.webContents.isDestroyed()) {
          acc.view.webContents.send('game:command', 'check-idlehub-vote', {});
          if (routineSettings.autoClaimBattlePass && buildLocalAccountRoutineView(acc.id).battlePass?.podeResgatar) {
            acionarPasseConta(acc.id).catch(() => {});
          }
        }
      }, 2500);
    }
    broadcastRoutinesState();
    if (eventXpFarm.ALT_ACCOUNT_IDS.includes(acc.id) || evData.evento) {
      tickEventXpFarmMain();
    }
    if (!IS_MINI && acc.id === 'c1' && evData.kick) {
      if (Array.isArray(evData.kick.oficiais) && evData.kick.oficiais.length) {
        twitchKick.salvarCanaisParceirosKick(app.getPath('userData'), evData.kick.oficiais);
      }
      broadcastBonusState();
      if (routineSettings.autoRedeemKickC1 && !IS_SMOKE && !kickManuallyStopped && Array.isArray(evData.kick.oficiais) && evData.kick.oficiais.length) {
        const ativosKick = kickSlots.filter((s) => s.active && s.channelSlug && s.view && !s.view.webContents.isDestroyed()).length;
        if (ativosKick < twitchKick.KICK_MAX_LIVES) {
          setTimeout(() => { tickAutoResgateKickC1().catch(() => {}); }, 2500);
        }
      }
    }
  } else if (evType === 'item-drops' && Array.isArray(evData) && evData.length) {
    const rt = getRoutineRuntime(acc.id);
    if (acc.telemetry.wsReady) {
      acc.telemetry.lastProgressAt = Date.now();
      acc.telemetry.lastProgressKind = 'drop';
      confirmarTransferenciaLocalSeProgresso(acc);
    }
    const firstDrop = evData[0];
    if (firstDrop && (firstDrop.nome || firstDrop.itemId)) {
      registrarEventoRecenteConta(acc, 'drop', `+${Number(firstDrop.qtd || 1)}x ${firstDrop.nome || `Item #${firstDrop.itemId}`}`);
    }
    dropsStore = routines.registrarDropsItens(dropsStore, evData, {
      accountId: acc.id,
      accountLabel: rt.nick || acc.telemetry?.player?.nick || acc.label,
      zone: rt.zone,
      inventoryItems: rt.items,
    });
    broadcastRoutinesState();
  } else if (evType === 'battle-pass-result' && evData) {
    const rt = getRoutineRuntime(acc.id);
    const serverNow = Date.now() - (Number(rt.serverOffsetMs) || 0);
    rt.lastPassClaimResult = {
      ok: !!evData.ok,
      hoje: routines.diaDoPasse(serverNow),
      error: evData.error || null,
      resgate: evData.resgate || null,
      ts: Date.now(),
    };
    broadcastRoutinesState();
  } else if (evType === 'idlehub-vote-state' && evData) {
    const rt = getRoutineRuntime(acc.id);
    if (evData.ok) {
      rt.voteData = evData;
      rt.voteError = null;
    } else {
      rt.voteError = String(evData.error || 'Falha ao consultar IdleHub');
    }
    broadcastRoutinesState();
  } else if (evType === 'idlehub-vote-credited') {
    const rt = getRoutineRuntime(acc.id);
    rt.voteCreditedAt = Date.now();
    rt.voteError = null;
    broadcastRoutinesState();
  } else if (evType === 'pvp-packet' && acc.id === 'c1' && evData && typeof evData === 'object') {
    const rk = evData.rank || {};
    acc.telemetry.lastWsMsgAt = Date.now();
    if (evData.fila) acc.telemetry.pvpEmFila = !!evData.fila.na;
    if (typeof evData.pvpAutoFila === 'boolean') acc.telemetry.pvpAutoFila = evData.pvpAutoFila;
    const rtC1 = getRoutineRuntime('c1');
    if (evData.fila) rtC1.pvpEmFila = !!evData.fila.na;
    if (typeof evData.pvpAutoFila === 'boolean') rtC1.pvpAutoFila = evData.pvpAutoFila;
    atualizarPvpMonitorDados({
      nick: acc.telemetry?.player?.nick || pvpMonitorState.nick,
      posicao: evData.posicao ?? rk.posicao ?? null,
      pontos: rk.pontos ?? null,
      tierNome: rk.tier?.nome || rk.tierNome || rk.tierId || '',
      vitorias: rk.vitorias ?? null,
      derrotas: rk.derrotas ?? null,
      winrate: rk.winrate ?? null,
      decaiEm: rk.decaiEm ?? null,
      emFila: evData.fila ? !!evData.fila.na : undefined,
      ultimasPartidas: Array.isArray(evData.historico)
        ? evData.historico.slice(0, 6).map((p) => ({
            venci: !!(p.venci ?? p.vitoria),
            oponente: String(p.oponente || p.adversario || '?'),
            delta: Number(p.delta ?? 0),
            em: p.criadoEm || null,
          }))
        : undefined,
    }, 'game');
    if (!IS_MINI) {
      const ag = getPvpAgentService();
      ag.updateLiveState({
        connected: true,
        nick: acc.telemetry?.player?.nick || pvpMonitorState.nick,
        pvpTimeIds: Array.isArray(evData.timeIds) ? evData.timeIds : undefined,
        pvpCasas: evData.casas && typeof evData.casas === 'object' ? evData.casas : undefined,
        rank: (rk && Object.keys(rk).length) || evData.posicao != null
          ? { ...rk, posicao: evData.posicao ?? rk.posicao ?? null }
          : undefined,
        emFila: evData.fila ? !!evData.fila.na : undefined,
        pvpAutoFila: typeof evData.pvpAutoFila === 'boolean' ? evData.pvpAutoFila : undefined,
      });
      if (evData.partida) {
        if (pvpPostMatchTrackerTimer) clearTimeout(pvpPostMatchTrackerTimer);
        pvpPostMatchTrackerTimer = setTimeout(() => {
          pvpPostMatchTrackerTimer = null;
          consultarTrackerPvpMonitor().catch(() => {});
        }, 2800);
      }
    }
    broadcastRoutinesState();
  } else if (evType === 'pvp-save-result' && acc.id === 'c1' && !IS_MINI) {
    getPvpAgentService().onGameSaveResult(evData || {});
  } else if (evType === 'tower-state' && evData && typeof evData === 'object') {
    const rt = getTowerRuntime(acc.id);
    rt.inTower = !!evData.inTower;
    rt.noCentro = !!evData.noCentro;
    rt.torre = evData.torre || null;
    rt.trainerLevel = Number(evData.trainerLevel) || rt.trainerLevel;
    rt.activeId = evData.activeId ?? null;
    rt.postoIds = Array.isArray(evData.postoIds) ? evData.postoIds : [];
    rt.alvoSlot = evData.alvoSlot ?? null;
    rt.mobs = Array.isArray(evData.mobs) ? evData.mobs : [];
    if (Array.isArray(evData.pokemons) && evData.pokemons.length) {
      rt.pokemons = evData.pokemons;
    } else if (!rt.inTower) {
      rt.pokemons = [];
    }
    if (evData.cooldownsByPokemon && typeof evData.cooldownsByPokemon === 'object') {
      rt.cooldownsByPokemon = evData.cooldownsByPokemon;
      rt.cooldownsSyncedAt = Number(evData.cooldownsSyncedAt) || Date.now();
    } else if (!rt.inTower) {
      rt.cooldownsByPokemon = null;
      rt.cooldownsSyncedAt = 0;
    }
    if (!rt.inTower || rt.noCentro) {
      rt.lastOutAtById = {};
      rt.choiceSentKey = '';
      rt.choiceRetryCount = 0;
      limparTimerEscolhaTorre(rt);
    }
    if (evData.attacksBySpecies && typeof evData.attacksBySpecies === 'object') {
      rt.attacksBySpecies = { ...rt.attacksBySpecies, ...evData.attacksBySpecies };
    }
    rt.updatedAt = Date.now();
    atualizarTimerRotacaoTorre(acc.id);
    avaliarEExecutarTrocaTorre(acc.id, false);
  } else if (evType === 'tower-choice-applied' && evData && typeof evData === 'object') {
    const rt = getTowerRuntime(acc.id);
    limparTimerEscolhaTorre(rt);
    rt.lastChoicePlan = null;
    rt.choiceRetryCount = 0;
    const op = String(evData.opcao || '');
    const map = { aoe: '🌀 AoE 3×3', cura: '💚 Cura +15%', reviver: '✨ Reviver 5%', dano: '⚔️ +10% Dano', defesa: '🛡️ -10% Dano' };
    const pkMatch = evData.pokemonId != null ? rt.pokemons.find((p) => String(p.id) === String(evData.pokemonId)) : null;
    const alvoStr = pkMatch ? ` (${pkMatch.nome})` : '';
    appendTowerLog(acc.id, `Andar ${evData.andar || rt.torre?.andar || '?'} confirmado: ${map[op] || op}${alvoStr}${evData.padrao ? ' [padrão]' : ''}`);
    broadcastTowerState(acc.id);
  } else if (evType === 'tower-choice-error' && evData && typeof evData === 'object') {
    const rt = getTowerRuntime(acc.id);
    appendTowerLog(acc.id, `Aviso escolha Torre: ${evData.msg || evData.chave || 'recusada pelo servidor'}`);
    broadcastTowerState(acc.id);
  }

  if (!IS_MINI && acc.id === 'c1') {
    if (evType === 'ws-status') {
      const ag = getPvpAgentService();
      const online = evData?.readyState === 1;
      ag.updateLiveState({ connected: online });
      if (online && !IS_SMOKE) {
        ag.refreshTop200(false).catch(() => {});
        setTimeout(() => {
          if (acc.view && !acc.view.webContents.isDestroyed() && !ag.hasSyncedTeam()) {
            acc.view.webContents.send('game:command', 'fetch-pvp-info', { full: true });
          }
        }, 2600);
      }
    } else if (evType === 'inventory-sync' && evData && typeof evData === 'object') {
      getPvpAgentService().updateLiveState({
        connected: true,
        nick: acc.telemetry?.player?.nick || undefined,
        pokemons: Array.isArray(evData.pokemons) ? evData.pokemons : undefined,
        pvpTimeIds: Array.isArray(evData.pvpTimeIds) ? evData.pvpTimeIds : undefined,
        pvpCasas: evData.pvpCasas && typeof evData.pvpCasas === 'object' ? evData.pvpCasas : undefined,
        pvpAutoFila: typeof evData.pvpAutoFila === 'boolean' ? evData.pvpAutoFila : undefined,
      });
    }
  }
  // Casa XP → Auto-Venda Lv 1000 (Gold) — acompanha casas, inventário e anúncios da conta configurada (apenas PC principal)
  if (!IS_MINI) {
    const hrt = getHouseRuntime(acc.id);
    if (evType === 'ws-status') {
      if (evData?.readyState === 1) {
        hrt.myListingsSynced = false;
        if (acc.id === houseSellerConfig.accountId) {
          setTimeout(() => sendHouseSyncToGame(acc.id), 1800);
        }
      } else {
        hrt.myListingsSynced = false;
      }
      if (acc.id === houseSellerConfig.accountId) broadcastHouseSellerState();
    } else if (evType === 'inventory-sync' && evData && typeof evData === 'object') {
      if (Array.isArray(evData.casas)) hrt.houses = evData.casas;
      if (Array.isArray(evData.pokemons)) hrt.pokemons = evData.pokemons;
      if (evData.items && typeof evData.items === 'object') hrt.items = evData.items;
      hrt.gold = Number(evData.gold ?? hrt.gold ?? 0);
      hrt.activeId = evData.activeId ?? null;
      hrt.pvpIds = Array.isArray(evData.pvpIds) ? evData.pvpIds : [];
      hrt.postoIds = Array.isArray(evData.postoIds) ? evData.postoIds : [];
      if (evData.mercado && typeof evData.mercado === 'object') hrt.mercadoMeta = evData.mercado;
      if (Number.isFinite(evData.serverOffsetMs)) hrt.serverOffsetMs = evData.serverOffsetMs;
      hrt.updatedAt = Date.now();
      updateHouseOccupantXpSamples(hrt, hrt.houses, hrt.pokemons);
      if (acc.id === houseSellerConfig.accountId) {
        avaliarEExecutarCasaVenda(acc.id, false);
      }
    } else if (evType === 'market-meus' && evData && typeof evData === 'object') {
      hrt.myListings = Array.isArray(evData.linhas) ? evData.linhas : [];
      hrt.myListingsSynced = true;
      if (Number.isFinite(Number(evData.agora)) && Number(evData.agora) > 1e12) {
        hrt.serverOffsetMs = Date.now() - Number(evData.agora);
      }
      hrt.lastError = null;
      if (acc.id === houseSellerConfig.accountId) {
        avaliarEExecutarCasaVenda(acc.id, false);
      }
    } else if (evType === 'market-created' && acc.id === houseSellerConfig.accountId) {
      hrt.lastError = null;
      houseSeller.limparBackoffCasa(houseSellerState);
      appendHouseLog(`Confirmado anúncio no Mercado${evData?.id ? ` (#${evData.id})` : ''}!`);
      setTimeout(() => sendHouseSyncToGame(acc.id), 1200);
      broadcastHouseSellerState();
    } else if (evType === 'house-ws-error' && acc.id === houseSellerConfig.accountId) {
      hrt.lastError = String(evData?.msg || evData?.chave || 'Erro na Auto-Venda da Casa');
      const srvNow = Date.now() - (Number(hrt.serverOffsetMs) || 0);
      houseSeller.registrarErroAcaoCasa(houseSellerState, {
        kind: evData?.kind || 'create',
        pokemonId: evData?.pokemonId ?? null,
        adId: evData?.adId ?? null,
        error: hrt.lastError,
        serverNow: srvNow,
      });
      persistirEstadoContasConfig();
      appendHouseLog(`Bloqueio/erro (pausa automática aplicada): ${hrt.lastError}`);
      broadcastHouseSellerState();
    }
  }
  if (IS_MINI) {
    if (evType === 'market-packet' || evType === 'flip-market-data' || evType === 'strategy-item-offers') {
      ingestMiniMarketData(evType, evData);
    }
  } else if (flipServiceInstance) {
    if (evType === 'market-packet' && evData) {
      flipServiceInstance.onMarketPacket(evData);
      broadcastStrategyState(false);
    } else if (evType === 'flip-market-data' && evData) {
      flipServiceInstance.onMarketData(evData);
      broadcastStrategyState(false);
    } else if (evType === 'strategy-item-offers' && evData) {
      flipServiceInstance.onItemOffers(evData);
      broadcastStrategyState(false);
    } else if (evType === 'flip-buy-result' && evData && acc.id === 'c1') {
      flipServiceInstance.onBuyResult(evData);
    } else if (evType === 'flip-rate-limit' && evData && acc.id === 'c1') {
      flipServiceInstance.onRateLimit(evData);
    } else if (evType === 'flip-evolve-result' && evData && acc.id === 'c1') {
      if (evData.ok) {
        flipServiceInstance.appendLog('evolve', `Evolução enviada (#${evData.pokemonId} -> #${evData.alvoId}).`);
        setTimeout(() => sendHouseSyncToGame('c1'), 1000);
      } else if (evData.error) {
        flipServiceInstance.appendLog('error', `Evolução falhou (#${evData.pokemonId}): ${evData.error}`);
      }
      scheduleFlipBroadcast();
    } else if ((evType === 'inventory-sync' || evType === 'ws-status' || evType === 'routines-state') && acc.id === 'c1') {
      scheduleFlipBroadcast();
    }
  }
  if (autosell.ehContaPermitidaAutoVenda(acc.id)) {
    const rt = autoSellRuntime[acc.id];
    const cfg = getAutoSellEntry(acc.id);
    const pType = payload?.type;
    const pData = payload?.payload;
    if (pType === 'ws-status') {
      if (pData?.readyState === 1) {
        rt.myListingsSynced = false;
        setTimeout(() => sendAutoSellSyncToGame(acc.id), 1200);
      } else {
        rt.myListingsSynced = false;
      }
      broadcastAutoSellState();
    } else if (pType === 'inventory-sync') {
      rt.inventory = pData || null;
      if (pData?.meusSynced) rt.myListingsSynced = true;
      broadcastAutoSellState();
    } else if (pType === 'market-meus') {
      rt.myListings = Array.isArray(pData?.linhas) ? pData.linhas : [];
      rt.myListingsSynced = true;
      const prevKey = trackerSnapshotKey(cfg.tracker);
      const rec = autosell.reconciliarTrackerComAnuncios(
        rt.myListings,
        cfg.tracker,
        Date.now(),
        getPokedexMap(),
        { autoAdopt: cfg.rule.enabled }
      );
      const nextTracker = { ads: rec.ads, pks: rec.pks, pending: rec.pending };
      if (prevKey !== trackerSnapshotKey(nextTracker)) {
        cfg.tracker = nextTracker;
        persistAutoSellToDisk();
      }
      broadcastAutoSellState();
    } else if (pType === 'market-created') {
      appendAutoSellLogMain(acc.id, '✅ Anúncio confirmado pelo servidor!');
      setTimeout(() => sendAutoSellSyncToGame(acc.id), 700);
      broadcastAutoSellState();
    } else if (pType === 'market-erro') {
      const errStr = [pData?.chave, pData?.msg].filter(Boolean).join(': ');
      const relevant = cfg.rule.enabled || Date.now() < (rt.busyUntil || 0) + 10_000;
      if (errStr && relevant) {
        const now = Date.now();
        // Libera pendências recém-criadas que falharam sem esperar 45s
        if (cfg.tracker.pending.length) {
          cfg.tracker.pending = cfg.tracker.pending.filter((p) => now - (p.createdAt || 0) > 8000);
          persistAutoSellToDisk();
        }
        rt.error = errStr;
        appendAutoSellLogMain(acc.id, `⚠️ Erro do servidor: ${errStr}`);
        if (/tfa|2fa|codigo/i.test(errStr)) {
          cfg.rule.enabled = false;
          cfg.rule.ruleUpdatedAt = now;
          persistAutoSellToDisk();
          appendAutoSellLogMain(acc.id, '⏸ Auto-Venda pausada porque a conta exige 2FA para anunciar.');
        } else if (/devagar|saldo|limite|cooldown|wait|tempo/i.test(errStr)) {
          rt.busyUntil = now + 25_000;
        }
        broadcastAutoSellState();
      }
    }
  }
  if (payload?.type === 'player-state' || (payload?.type === 'player-delta' && !prevNick && acc.telemetry.player.nick)) {
    agendarFlushSessao(5000);
  }
  if (
    pendingMarketDealByAccount.has(acc.id)
    && (payload?.type === 'ws-status' || payload?.type === 'player-state' || payload?.type === 'page-health')
  ) {
    flushPendingMarketDeal(acc);
  }
  const UI_GAME_EVENTS = new Set([
    'ws-status',
    'player-state',
    'player-delta',
    'pvp-packet',
    'battle-events',
    'market-packet',
    'scan-sent',
    'scan-skip',
    'game-eco-state',
    'mode-sync',
    'open-market-deal-result',
    'update-reloading',
  ]);
  const shouldForwardUi = IS_MINI
    ? (payload?.type === 'ws-status' || payload?.type === 'player-state' || payload?.type === 'player-delta' || payload?.type === 'open-market-deal-result')
    : UI_GAME_EVENTS.has(payload?.type);
  if (shouldForwardUi) {
    enviarParaUI('hub:game-event', { accountId: acc.id, ...payload });
  }
});

ipcMain.handle('hub:open-market-deal', (_ev, deal) => abrirAnuncioNoMercadoMain(deal));

ipcMain.on('hub:game-command', (_ev, cmd, args, targetAccountId) => {
  const acc = getAccount(targetAccountId || activeAccountId);
  if (acc?.view && !acc.view.webContents.isDestroyed()) {
    if (String(cmd || '').startsWith('autosell-') && !autosell.ehContaPermitidaAutoVenda(acc.id)) {
      if (cmd !== 'autosell-sync') {
        enviarParaUI('hub:game-event', {
          accountId: acc.id,
          type: 'market-erro',
          payload: {
            chave: 'account_blocked',
            msg: `Auto-Venda bloqueada em ${acc.id.toUpperCase()} — permitida apenas nas contas C2 e C3.`,
          },
        });
      }
      return;
    }
    if (cmd === 'toggle-game-eco') acc.autoEcoManualOff = !!acc.telemetry?.ecoActive;
    else if (cmd === 'set-game-eco') acc.autoEcoManualOff = args?.active === false;
    acc.view.webContents.send('game:command', cmd, args || {});
  }
});

ipcMain.on('hub:set-game-bounds', (_ev, bounds) => {
  if (!bounds || typeof bounds !== 'object') return;
  const x = Math.max(0, Math.round(Number(bounds.x) || 0));
  const y = Math.max(0, Math.round(Number(bounds.y) || 0));
  const width = Math.max(100, Math.round(Number(bounds.width) || 800));
  const height = Math.max(100, Math.round(Number(bounds.height) || 600));
  if (
    lastGameBounds.x === x &&
    lastGameBounds.y === y &&
    lastGameBounds.width === width &&
    lastGameBounds.height === height
  ) return;
  lastGameBounds = { x, y, width, height };
  sincronizarVisibilidadeContas();
});

ipcMain.handle('hub:get-accounts-state', () => ({
  activeAccountId,
  ultraLightEnabled,
  lowPowerMode,
  accounts: getAccountsSnapshot(),
}));

ipcMain.handle('hub:set-low-power', (_ev, enabled) => aplicarModoBaixoConsumo(!!enabled));

ipcMain.handle('hub:routines-get-state', () => buildCombinedRoutinesSnapshot());

ipcMain.handle('hub:routines-action', async (_ev, body = {}) => {
  const action = String(body?.action || '');
  if (action === 'claim-battle-pass') {
    const target = body.accountId ? [String(body.accountId).toLowerCase()] : ACCOUNT_SLOTS.map((s) => s.id);
    const results = {};
    for (const id of target) {
      results[id] = await acionarPasseConta(id);
    }
    broadcastRoutinesState();
    return { ok: true, results, state: buildCombinedRoutinesSnapshot() };
  }
  if (action === 'check-idlehub-vote') {
    const target = body.accountId ? [String(body.accountId).toLowerCase()] : ACCOUNT_SLOTS.map((s) => s.id);
    const results = {};
    for (const id of target) {
      results[id] = await verificarVotoIdleHubConta(id);
    }
    return { ok: true, results, state: buildCombinedRoutinesSnapshot() };
  }
  if (action === 'open-idlehub-vote') {
    const accId = String(body.accountId || activeAccountId).toLowerCase();
    const snap = buildCombinedRoutinesSnapshot();
    const accView = snap.accounts.find((a) => a.id === accId);
    const url = accView?.idleHubVote?.url || '';
    if (!url || !/^https?:\/\//i.test(url)) {
      await verificarVotoIdleHubConta(accId);
      return { ok: false, error: 'URL do IdleHub ainda não carregada para esta conta. Clique em Verificar primeiro.' };
    }
    await shell.openExternal(url);
    return { ok: true, url };
  }
  if (action === 'set-automation') {
    const accId = String(body.accountId || activeAccountId).toLowerCase();
    const patch = body.patch && typeof body.patch === 'object' ? body.patch : {};
    const acc = accounts.get(accId);
    if (acc?.connected && acc.view && !acc.view.webContents.isDestroyed()) {
      acc.view.webContents.send('game:command', 'set-automation', patch);
      return { ok: true, dispatched: 'local' };
    }
    if (!IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      const r = await lanBridge.callLanApi(
        remoteMiniConfig.endpoint,
        remoteMiniConfig.token,
        '/api/routines',
        'POST',
        { action: 'set-automation', accountId: accId, patch },
      );
      return { ok: !!r?.ok, dispatched: 'mini-pc', error: r?.error || null };
    }
    return { ok: false, error: 'Conta desconectada.' };
  }
  if (action === 'update-aoe-goal') {
    aoeGoalConfig = aoeGoal.normalizarConfigMetaAoe({ ...aoeGoalConfig, ...(body.config || {}) });
    persistirEstadoContasConfig();
    broadcastRoutinesState();
    return { ok: true, state: buildCombinedRoutinesSnapshot() };
  }
  if (action === 'update-settings') {
    const s = body.settings && typeof body.settings === 'object' ? body.settings : {};
    if (s.vipWarnHours != null) routineSettings.vipWarnHours = Math.max(1, Math.min(720, Number(s.vipWarnHours) || 48));
    if (s.minPotions != null) routineSettings.minPotions = Math.max(0, Math.min(99999, Number(s.minPotions) || 30));
    if (s.minRevives != null) routineSettings.minRevives = Math.max(0, Math.min(99999, Number(s.minRevives) || 15));
    if (typeof s.autoClaimBattlePass === 'boolean') routineSettings.autoClaimBattlePass = s.autoClaimBattlePass;
    if (typeof s.autoRedeemTwitch === 'boolean') routineSettings.autoRedeemTwitch = s.autoRedeemTwitch;
    if (typeof s.autoRedeemKickC1 === 'boolean') {
      routineSettings.autoRedeemKickC1 = !IS_MINI && s.autoRedeemKickC1;
      if (routineSettings.autoRedeemKickC1 && !IS_SMOKE) {
        kickManuallyStopped = false;
        setTimeout(() => { tickAutoResgateKickC1().catch(() => {}); }, 1000);
      }
    }
    persistirEstadoContasConfig();
    broadcastRoutinesState();
    broadcastBonusState();
    return { ok: true, state: buildCombinedRoutinesSnapshot() };
  }
  if (action === 'clear-drops') {
    dropsStore = { recent: [], totalsByAccount: {} };
    broadcastRoutinesState();
    return { ok: true, state: buildCombinedRoutinesSnapshot() };
  }
  if (action === 'refresh-pvp-monitor') {
    const c1 = accounts.get('c1');
    if (c1?.connected && c1.view && !c1.view.webContents.isDestroyed()) {
      c1.view.webContents.send('game:command', 'fetch-pvp-info', {});
    }
    const snap = await consultarTrackerPvpMonitor(body.nick || '');
    return { ok: true, pvpMonitor: snap, state: buildCombinedRoutinesSnapshot() };
  }
  if (action === 'reset-pvp-session') {
    pvpMonitorState.startPosicao = pvpMonitorState.posicao;
    pvpMonitorState.startPontos = pvpMonitorState.pontos;
    pvpMonitorState.startVitorias = pvpMonitorState.vitorias;
    pvpMonitorState.startDerrotas = pvpMonitorState.derrotas;
    broadcastRoutinesState();
    return { ok: true, pvpMonitor: buildPvpMonitorSnapshot() };
  }
  if (action === 'sync-remote') {
    if (body.endpoint && body.token) {
      remoteMiniConfig = { endpoint: String(body.endpoint), token: String(body.token) };
    }
    if (body.snapshot && typeof body.snapshot === 'object') {
      remoteMiniRoutines = body.snapshot;
      remoteMiniOnline = true;
      remoteMiniLastSyncAt = Date.now();
      avaliarAlertasSaudeMiniPc(remoteMiniRoutines);
      broadcastRoutinesState();
    } else if (!IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      await sincronizarMiniPcEmSegundoPlano();
    }
    return { ok: true, state: buildCombinedRoutinesSnapshot() };
  }
  if (action === 'reverify-mini-transfer') {
    const accId = String(body.accountId || 'c1').toLowerCase();
    const endpoint = String(body.endpoint || remoteMiniConfig.endpoint || '').trim();
    const token = String(body.token || remoteMiniConfig.token || '').trim();
    if (!endpoint || !token) return { ok: false, error: 'Mini-PC não configurado.' };
    remoteMiniConfig = { endpoint, token };
    iniciarVerificacaoPosTransferencia(accId, endpoint, token);
    return { ok: true, state: buildCombinedRoutinesSnapshot() };
  }
  return { ok: false, error: 'Ação de rotina inválida' };
});

ipcMain.handle('hub:bonus-get-state', () => buildBonusSnapshot());

ipcMain.handle('hub:bonus-action', async (_ev, body = {}) => {
  const action = String(body?.action || '');
  if (action === 'check-twitch') {
    const state = await checarSaldosTwitchMain();
    return { ok: true, state };
  }
  if (action === 'redeem-twitch') {
    return resgatarTwitchMain(body.accountId ? String(body.accountId).toLowerCase() : null);
  }
  if (action === 'open-kick-c1' || action === 'start-kick-c1') {
    if (Array.isArray(body.channels)) {
      routineSettings.kickManualChannels = [String(body.channels[0] || '').trim(), String(body.channels[1] || '').trim()];
      persistirEstadoContasConfig();
    }
    return abrirLiveKickC1({
      channels: Array.isArray(body.channels) ? body.channels : (body.channelSlug ? [body.channelSlug] : undefined),
      showInsideDeck: !!body.showInsideDeck,
    });
  }
  if (action === 'toggle-kick-view') {
    return mostrarOuOcultarKickNoDeck(body.slotIndex);
  }
  if (action === 'close-kick-c1') {
    return fecharLiveKickC1(body.slotIndex ?? null);
  }
  if (action === 'rotate-kick-slot') {
    return rotacionarSlotKick(body.slotIndex ?? 0, 'manual');
  }
  if (action === 'check-kick-points') {
    return consultarPontosKickC1Main();
  }
  if (action === 'redeem-kick-c1') {
    return resgatarKickC1Main(body.accountId || 'c1', { sweepOtherPartners: true });
  }
  if (action === 'update-bonus-prefs') {
    if (body.bonusPrefs && typeof body.bonusPrefs === 'object') {
      routineSettings.bonusPrefs = twitchKick.normalizarBonusPrefs({
        ...routineSettings.bonusPrefs,
        ...body.bonusPrefs,
      });
    }
    if (Array.isArray(body.kickManualChannels)) {
      routineSettings.kickManualChannels = [
        String(body.kickManualChannels[0] || '').trim(),
        String(body.kickManualChannels[1] || '').trim(),
      ];
    }
    persistirEstadoContasConfig();
    broadcastBonusState();
    return { ok: true, state: buildBonusSnapshot() };
  }
  if (action === 'clear-ledger') {
    redeemLedger = {};
    persistirEstadoContasConfig();
    broadcastBonusState();
    return { ok: true, state: buildBonusSnapshot() };
  }
  return { ok: false, error: 'Ação de bônus inválida' };
});

ipcMain.handle('hub:overlay-get-snapshot', () => buildOverlaySnapshot());

ipcMain.handle('hub:tower-get-state', () => buildTowerSnapshot(activeAccountId));

ipcMain.handle('hub:tower-action', (_ev, body = {}) => {
  const action = String(body?.action || '');
  const accId = String(body?.accountId || activeAccountId || 'c1').toLowerCase();
  if (action === 'set-config') {
    towerConfig = towerCounter.normalizarConfigTorre({ ...towerConfig, ...(body.config || {}) });
    persistirEstadoContasConfig();
    const acc = accounts.get(accId);
    if (acc?.connected && acc.view && !acc.view.webContents.isDestroyed()) {
      acc.view.webContents.send('game:command', 'sync-tower-state', {});
    }
    atualizarTimerRotacaoTorre(accId);
    if (towerConfig.enabled) avaliarEExecutarTrocaTorre(accId, false);
    else broadcastTowerState(accId);
    return { ok: true, state: buildTowerSnapshot(accId) };
  }
  if (action === 'swap-now') {
    return avaliarEExecutarTrocaTorre(accId, true);
  }
  if (action === 'clear-log') {
    getTowerRuntime(accId).log = [];
    broadcastTowerState(accId);
    return { ok: true, state: buildTowerSnapshot(accId) };
  }
  return { ok: false, error: 'Ação da Torre inválida.' };
});

ipcMain.handle('hub:house-get-state', () => buildHouseSellerSnapshot());

ipcMain.handle('hub:flip-get-state', () => getFlipService().getSnapshot());

ipcMain.handle('hub:flip-action', (_ev, body = {}) => {
  const action = String(body?.action || '');
  const svc = getFlipService();
  if (action === 'set-config') {
    flipConfig = svc.setConfig(body.config || {});
    persistirEstadoContasConfig();
    return { ok: true, state: svc.getSnapshot() };
  }
  if (action === 'sync-now') {
    const r = svc.triggerSyncNow();
    return { ...r, state: svc.getSnapshot() };
  }
  if (action === 'buy-now') {
    const r = svc.buyOpportunityManual(body.anuncioId);
    return { ...r, state: svc.getSnapshot() };
  }
  if (action === 'evolve-now') {
    const r = svc.evolvePokemon(body.pokemonId, body.alvoId, body.stoneId, body.reqLevel);
    return { ...r, state: svc.getSnapshot() };
  }
  if (action === 'clear-log') {
    svc.clearDecisionLog();
    return { ok: true, state: svc.getSnapshot() };
  }
  return { ok: false, error: 'Ação Flip inválida.' };
});

ipcMain.handle('hub:house-action', (_ev, body = {}) => {
  const action = String(body?.action || '');
  if (action === 'set-config') {
    houseSellerConfig = houseSeller.normalizarConfigCasaVenda({ ...houseSellerConfig, ...(body.config || {}) });
    persistirEstadoContasConfig();
    sendHouseSyncToGame(houseSellerConfig.accountId);
    if (houseSellerConfig.enabled) avaliarEExecutarCasaVenda(houseSellerConfig.accountId, false);
    else broadcastHouseSellerState();
    return { ok: true, state: buildHouseSellerSnapshot() };
  }
  if (action === 'sync') {
    houseSeller.limparBackoffCasa(houseSellerState);
    getHouseRuntime(houseSellerConfig.accountId).lastError = null;
    sendHouseSyncToGame(houseSellerConfig.accountId);
    broadcastHouseSellerState();
    return { ok: true, state: buildHouseSellerSnapshot() };
  }
  if (action === 'step-now') {
    houseSeller.limparBackoffCasa(houseSellerState);
    return avaliarEExecutarCasaVenda(houseSellerConfig.accountId, true);
  }
  if (action === 'clear-log') {
    houseSellerState.log = [];
    persistirEstadoContasConfig();
    broadcastHouseSellerState();
    return { ok: true, state: buildHouseSellerSnapshot() };
  }
  return { ok: false, error: 'Ação da Casa inválida.' };
});

ipcMain.handle('hub:strategy-get-state', () => {
  if (IS_MINI) return null;
  return buildStrategySnapshot();
});

ipcMain.handle('hub:strategy-action', async (_ev, body = {}) => {
  if (IS_MINI) return { ok: false, error: 'Painel estratégico disponível no PC principal.' };
  const action = String(body?.action || '');
  if (action === 'set-config') {
    const patch = body.config && typeof body.config === 'object' ? body.config : {};
    strategyConfig = strategyPlanner.normalizarConfigEstrategia({
      goals: {
        ...strategyConfig.goals,
        ...(patch.goals || {}),
        zmove_tyra: { ...strategyConfig.goals.zmove_tyra, ...(patch.goals?.zmove_tyra || {}) },
        bicicletas: { ...strategyConfig.goals.bicicletas, ...(patch.goals?.bicicletas || {}) },
        xp_levels: {
          ...strategyConfig.goals.xp_levels,
          ...(patch.goals?.xp_levels || {}),
          targets: { ...strategyConfig.goals.xp_levels.targets, ...(patch.goals?.xp_levels?.targets || {}) },
        },
        shiny_farmers: { ...strategyConfig.goals.shiny_farmers, ...(patch.goals?.shiny_farmers || {}) },
        mega_tyra: { ...strategyConfig.goals.mega_tyra, ...(patch.goals?.mega_tyra || {}) },
      },
      outland: {
        ...strategyConfig.outland,
        ...(patch.outland || {}),
        accountMinFarmPct: { ...strategyConfig.outland.accountMinFarmPct, ...(patch.outland?.accountMinFarmPct || {}) },
      },
      buyRadar: {
        ...strategyConfig.buyRadar,
        ...(patch.buyRadar || {}),
      },
    });
    persistirEstadoContasConfig();
    const snap = buildStrategySnapshot();
    broadcastStrategyState(true);
    return { ok: true, state: snap };
  }
  if (action === 'sync-market-items') {
    const c1 = accounts.get('c1');
    if (!c1?.connected || !c1?.telemetry?.wsReady || !c1.view || c1.view.webContents.isDestroyed()) {
      return { ok: false, error: 'Conecte a Conta 1 (C1) no Deck para sincronizar cotações ao vivo (market.itens).' };
    }
    const svc = getFlipService();
    svc.runtime.itemsSyncedAt = 0;
    c1.view.webContents.send('game:command', 'flip-fetch-items', { minGapMs: 2500 });
    setTimeout(() => {
      if (c1.view && !c1.view.webContents.isDestroyed()) {
        c1.view.webContents.send('game:command', 'strategy-fetch-item-offers', { itemId: strategyPlanner.ITEM_IDS.ZMOVE_FRAG, moeda: 'orb' });
      }
    }, 3200);
    setTimeout(() => {
      if (c1.view && !c1.view.webContents.isDestroyed()) {
        c1.view.webContents.send('game:command', 'strategy-fetch-item-offers', { itemId: strategyPlanner.ITEM_IDS.ZMOVE_FRAG, moeda: 'gold' });
      }
    }, 6400);
    return { ok: true, state: buildStrategySnapshot() };
  }
  if (action === 'scan-shiny-farmers') {
    const r = iniciarScanShinyEstrategico();
    return { ...r, state: buildStrategySnapshot() };
  }
  if (action === 'apply-xp-zone') {
    const accId = String(body.accountId || '').toLowerCase();
    const slug = String(body.slug || '').trim();
    if (!['c1', 'c2', 'c3', 'c4'].includes(accId) || !slug) {
      return { ok: false, error: 'Conta ou zona inválida.' };
    }
    const acc = accounts.get(accId);
    if (acc?.connected && acc.view && !acc.view.webContents.isDestroyed()) {
      acc.view.webContents.send('game:command', 'select-hunt', { slug });
      return { ok: true, dispatched: 'local', slug, state: buildStrategySnapshot() };
    }
    if (remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      const r = await lanBridge.callLanApi(
        remoteMiniConfig.endpoint,
        remoteMiniConfig.token,
        '/api/command',
        'POST',
        { accountId: accId, cmd: 'select-hunt', args: { slug } },
      );
      return { ok: !!r?.ok, dispatched: 'mini-pc', slug, error: r?.error || null, state: buildStrategySnapshot() };
    }
    return { ok: false, error: `Conta ${accId.toUpperCase()} está offline.` };
  }
  return { ok: false, error: 'Ação estratégica inválida.' };
});

ipcMain.handle('hub:pvp-agent-get-state', () => {
  if (IS_MINI) return { ok: false, error: 'Agente PvP disponível apenas no PC principal.' };
  return getPvpAgentService().buildSnapshot();
});

ipcMain.handle('hub:pvp-agent-action', async (_ev, body = {}) => {
  if (IS_MINI) return { ok: false, error: 'Agente PvP disponível apenas no PC principal.' };
  const ag = getPvpAgentService();
  const action = String(body?.action || '');

  if (action === 'set-config') {
    const snap = ag.setConfig(body.config || {}, body.apiKeys || null);
    persistirEstadoContasConfig();
    if (ag.config.enabled && ag.config.autoApply && ag.hasSyncedTeam()) {
      await ag.evaluateAndMaybeApply('config_enabled');
    }
    return { ok: true, state: ag.buildSnapshot() || snap };
  }
  if (action === 'sync-game') {
    const c1 = accounts.get('c1');
    if (c1?.connected && c1.view && !c1.view.webContents.isDestroyed()) {
      c1.view.webContents.send('game:command', 'fetch-pvp-info', { full: true });
    }
    await consultarTrackerPvpMonitor().catch(() => {});
    return { ok: true, state: ag.buildSnapshot() };
  }
  if (action === 'refresh-top200') {
    const res = await ag.refreshTop200(true);
    return { ...res, state: ag.buildSnapshot() };
  }
  if (action === 'refresh-ollama') {
    const res = await ag.refreshOllamaModels();
    return { ...res, state: ag.buildSnapshot() };
  }
  if (action === 'evaluate') {
    const res = await ag.evaluateAndMaybeApply('manual', { forceApply: !!body.apply });
    return { ...res, state: ag.buildSnapshot() };
  }
  if (action === 'apply-candidate') {
    const cand = ag.buildSnapshot().candidates.find((c) => c.id === body.candidateId)
      || ag.memory.formations.find((f) => f.id === body.candidateId);
    if (!cand) return { ok: false, error: 'Formação não encontrada.', state: ag.buildSnapshot() };
    const res = ag.applyCandidate(cand, 'manual');
    return { ...res, state: ag.buildSnapshot() };
  }
  if (action === 'consult-ai') {
    const res = await ag.consultAi({ manual: true, autoApplyIfEnabled: !!body.autoApply });
    return { ...res, state: ag.buildSnapshot() };
  }
  if (action === 'apply-external-json') {
    const res = ag.applyExternalAiJson(body.rawText || '', body.modelLabel || 'externo-chat');
    return { ...res, state: ag.buildSnapshot() };
  }
  if (action === 'clear-log') {
    ag.log = [];
    broadcastPvpAgentState();
    return { ok: true, state: ag.buildSnapshot() };
  }
  if (action === 'reset-ai-budget') {
    const snap = ag.resetAiBudget();
    return { ok: true, state: snap };
  }
  if (action === 'set-game-autoqueue') {
    const c1 = accounts.get('c1');
    if (!c1?.connected || !c1.view || c1.view.webContents.isDestroyed()) {
      return { ok: false, error: 'Conta C1 desconectada.', state: ag.buildSnapshot() };
    }
    const nextVal = !!body.enabled;
    c1.view.webContents.send('game:command', 'set-automation', { pvpAutoFila: nextVal });
    ag.updateLiveState({ pvpAutoFila: nextVal });
    ag.appendLog(`Auto-Fila do jogo ${nextVal ? 'ativada' : 'desativada'} manualmente.`);
    return { ok: true, state: ag.buildSnapshot() };
  }
  return { ok: false, error: 'Ação do Agente PvP inválida.', state: ag.buildSnapshot() };
});

async function handleEventXpAction(body = {}, fromLan = false) {
  const action = String(body?.action || '');
  const accId = body?.accountId ? String(body.accountId).toLowerCase() : null;

  if (action === 'sync-config') {
    if (body.config && typeof body.config === 'object') {
      eventXpConfig = eventXpFarm.normalizarConfigEventoXp(body.config);
    }
    if (body.rememberedHome && typeof body.rememberedHome === 'object') {
      for (const id of eventXpFarm.ALT_ACCOUNT_IDS) {
        if (body.rememberedHome[id] && !eventXpRememberedHome[id]) {
          eventXpRememberedHome[id] = String(body.rememberedHome[id]);
          getEventXpRuntime(id).rememberedHomeSlug = eventXpRememberedHome[id];
        }
      }
    }
    if (Array.isArray(body.huntsCatalog) && body.huntsCatalog.length > huntsCatalogCache.length) {
      huntsCatalogCache = body.huntsCatalog;
    }
    if (body.resetCooldown) {
      for (const id of eventXpFarm.ALT_ACCOUNT_IDS) getEventXpRuntime(id).lastSwitchAt = 0;
    }
    persistirEstadoContasConfig();
    tickEventXpFarmMain();
    broadcastEventXpState();
    return { ok: true, state: buildLocalEventXpSnapshot() };
  }

  let resetCooldown = false;
  if (action === 'toggle-enabled') {
    eventXpConfig.enabled = typeof body.enabled === 'boolean' ? body.enabled : !eventXpConfig.enabled;
    appendEventXpLog(eventXpConfig.enabled ? 'Automação Evento XP ATIVADA.' : 'Automação Evento XP PAUSADA.');
    resetCooldown = true;
  } else if (action === 'update-config') {
    const patch = body.config && typeof body.config === 'object' ? body.config : {};
    const mergedAccounts = { ...eventXpConfig.accounts };
    if (patch.accounts && typeof patch.accounts === 'object') {
      for (const id of eventXpFarm.ALT_ACCOUNT_IDS) {
        if (patch.accounts[id]) {
          mergedAccounts[id] = { ...(mergedAccounts[id] || {}), ...patch.accounts[id] };
        }
      }
    }
    eventXpConfig = eventXpFarm.normalizarConfigEventoXp({ ...eventXpConfig, ...patch, accounts: mergedAccounts });
    resetCooldown = true;
  } else if (action === 'override') {
    const mode = String(body.mode || 'auto');
    if (accId && eventXpFarm.ALT_ACCOUNT_IDS.includes(accId)) {
      const ov = mode === 'auto' ? 'inherit' : mode;
      eventXpConfig.accounts[accId] = { ...eventXpConfig.accounts[accId], override: ov };
      if (eventXpConfig.accounts[accId].override !== ov) eventXpConfig = eventXpFarm.normalizarConfigEventoXp(eventXpConfig);
      getEventXpRuntime(accId).lastSwitchAt = 0;
      appendEventXpLog(`${accId.toUpperCase()} override: ${ov}.`);
    } else {
      eventXpConfig = eventXpFarm.normalizarConfigEventoXp({ ...eventXpConfig, overrideMode: mode });
      appendEventXpLog(`Controle global C2–C4: ${eventXpConfig.overrideMode}.`);
    }
    resetCooldown = true;
  } else if ((action === 'capture-home' || action === 'capture-xp') && accId && eventXpFarm.ALT_ACCOUNT_IDS.includes(accId)) {
    const combinedAcc = buildCombinedEventXpSnapshot().accounts?.[accId];
    const remRoutAcc = Array.isArray(remoteMiniRoutines?.accounts)
      ? remoteMiniRoutines.accounts.find((a) => a.id === accId)
      : null;
    const localSlug = String(getRoutineRuntime(accId).zone || accounts.get(accId)?.telemetry?.zone || '');
    const slug = String(body.slug || localSlug || combinedAcc?.currentHuntSlug || remRoutAcc?.zone || '').trim();
    if (!slug) {
      return { ok: false, error: `Conecte a ${accId.toUpperCase()} e entre numa hunt antes de capturar.`, state: buildCombinedEventXpSnapshot() };
    }
    if (action === 'capture-home') {
      eventXpConfig.accounts[accId].homeHuntSlug = slug;
      eventXpRememberedHome[accId] = slug;
      getEventXpRuntime(accId).rememberedHomeSlug = slug;
      appendEventXpLog(`${accId.toUpperCase()} Farm Padrão fixado: ${slug}.`);
    } else {
      eventXpConfig.accounts[accId].xpHuntMode = 'manual';
      eventXpConfig.accounts[accId].xpHuntSlug = slug;
      appendEventXpLog(`${accId.toUpperCase()} Farm XP fixado: ${slug}.`);
    }
    resetCooldown = true;
  } else if (action === 'run-step') {
    resetCooldown = true;
  } else if (action === 'clear-log') {
    eventXpLog.length = 0;
    if (!fromLan && !IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/event-xp', 'POST', { action: 'clear-log' }).catch(() => {});
    }
    broadcastEventXpState();
    return { ok: true, state: buildCombinedEventXpSnapshot() };
  } else {
    return { ok: false, error: 'Ação de Evento XP inválida.', state: buildCombinedEventXpSnapshot() };
  }

  if (resetCooldown) {
    for (const id of eventXpFarm.ALT_ACCOUNT_IDS) {
      if (!accId || accId === id) getEventXpRuntime(id).lastSwitchAt = 0;
    }
  }
  persistirEstadoContasConfig();
  tickEventXpFarmMain();

  if (!fromLan && !IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
    const r = await lanBridge.callLanApi(
      remoteMiniConfig.endpoint,
      remoteMiniConfig.token,
      '/api/event-xp',
      'POST',
      {
        action: 'sync-config',
        config: eventXpConfig,
        rememberedHome: eventXpRememberedHome,
        huntsCatalog: huntsCatalogCache,
        resetCooldown,
      },
    ).catch(() => null);
    if (r?.ok && r.state) remoteMiniEventXp = r.state;
  }

  const outState = fromLan ? buildLocalEventXpSnapshot() : buildCombinedEventXpSnapshot();
  broadcastEventXpState();
  return { ok: true, state: outState };
}

ipcMain.handle('hub:event-xp-get-state', () => buildCombinedEventXpSnapshot());
ipcMain.handle('hub:event-xp-action', (_ev, body) => handleEventXpAction(body || {}, false));

ipcMain.handle('hub:overlay-action', (_ev, body = {}) => {
  const action = String(body?.action || 'toggle');
  if (IS_MINI) return { ok: false, error: 'Relatório flutuante disponível apenas no PC principal.' };
  if (action === 'show') return criarOuMostrarOverlay();
  if (action === 'hide') {
    if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.hide();
    overlayPrefs.visible = false;
    persistirEstadoContasConfig();
    return { ok: true, visible: false };
  }
  if (action === 'toggle') {
    if (overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible()) {
      overlayWindow.hide();
      overlayPrefs.visible = false;
      persistirEstadoContasConfig();
      return { ok: true, visible: false };
    }
    return criarOuMostrarOverlay();
  }
  if (action === 'collapse') {
    overlayPrefs.collapsed = typeof body.collapsed === 'boolean' ? body.collapsed : !overlayPrefs.collapsed;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      const b = overlayWindow.getBounds();
      const nextH = overlayPrefs.collapsed ? 36 : Math.max(280, Number(overlayPrefs.height) || 410);
      overlayWindow.setBounds({ x: b.x, y: b.y, width: b.width, height: nextH });
      enviarParaOverlay();
    }
    persistirEstadoContasConfig();
    return { ok: true, collapsed: overlayPrefs.collapsed };
  }
  if (action === 'focus-main') {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    return { ok: true };
  }
  return { ok: false, error: 'Ação do overlay inválida' };
});

ipcMain.handle('hub:switch-account', async (_ev, accountId) => {
  const acc = accounts.get(accountId);
  if (!acc) return null;
  kickVisibleSlot = null; // Voltar para uma conta do jogo oculta a visualização da Kick (mantendo farm em 2º plano)
  if (!acc.connected || !acc.view || acc.view.webContents.isDestroyed()) {
    // Primeiro clique em conta secundária abre visível para permitir login rápido
    await conectarConta(accountId, { makeActive: true, videoMode: 'normal' });
  } else {
    activeAccountId = acc.id;
    sincronizarVisibilidadeContas();
    broadcastAccountsState();
  }
  return { activeAccountId, ultraLightEnabled, accounts: getAccountsSnapshot() };
});

ipcMain.handle('hub:connect-account', async (_ev, accountId, opts = {}) => {
  await conectarConta(accountId, opts);
  persistirEstadoContasConfig();
  return { activeAccountId, ultraLightEnabled, accounts: getAccountsSnapshot() };
});

ipcMain.handle('hub:disconnect-account', (_ev, accountId) => {
  desconectarConta(accountId);
  persistirEstadoContasConfig();
  return { activeAccountId, ultraLightEnabled, accounts: getAccountsSnapshot() };
});

ipcMain.handle('hub:set-perf-mode', (_ev, opts = {}) => {
  if (typeof opts.ultraLight === 'boolean') {
    ultraLightEnabled = opts.ultraLight;
  }

  if (opts.applyAllVideoMode === 'headless' || opts.applyAllVideoMode === 'normal') {
    for (const acc of accounts.values()) {
      acc.videoMode = opts.applyAllVideoMode;
      if (opts.applyAllVideoMode === 'headless') acc.muted = true;
    }
  } else {
    const acc = getAccount(opts.accountId || activeAccountId);
    if (acc) {
      if (opts.videoMode === 'normal' || opts.videoMode === 'headless') {
        acc.videoMode = opts.videoMode;
      }
      if (typeof opts.muted === 'boolean') {
        acc.muted = opts.muted;
      }
    }
  }

  if (opts.videoMode === 'normal') kickVisibleSlot = null;
  sincronizarVisibilidadeContas();
  const cur = getAccount(activeAccountId);
  return {
    accountId: cur.id,
    videoMode: cur.videoMode,
    muted: cur.muted,
    ultraLight: ultraLightEnabled,
    accounts: getAccountsSnapshot(),
  };
});

ipcMain.handle('hub:set-auto-reload', (_ev, enabled) => {
  autoReloadEnabled = !!enabled;
  broadcastCommandAll('set-auto-reload', { enabled: autoReloadEnabled });
  return autoReloadEnabled;
});

async function alternarExtensaoERecarregar(kind, enabled) {
  const ok = await sincronizarExtensao(kind, !!enabled);
  persistirEstadoContasConfig();
  for (const acc of accounts.values()) {
    if (acc.view && !acc.view.webContents.isDestroyed()) {
      acc.view.webContents.reload();
    }
  }
  return { ok, active: kind === 'hunt' ? huntExtEnabled : kind === 'rotom' ? rotomExtEnabled : radarExtEnabled };
}

ipcMain.handle('hub:set-hunt-ext', (_ev, enabled) => alternarExtensaoERecarregar('hunt', enabled));
ipcMain.handle('hub:set-rotom-ext', (_ev, enabled) => alternarExtensaoERecarregar('rotom', enabled));
ipcMain.handle('hub:set-radar-ext', (_ev, enabled) => alternarExtensaoERecarregar('radar', enabled));
ipcMain.handle('hub:open-rotom-cockpit', (_ev, accountId) => abrirCockpitRotom(accountId));
ipcMain.handle('hub:open-radar-popup', (_ev, accountId) => abrirRadarMercadoPopup(accountId));

ipcMain.handle('hub:fetch-tracker', async (_ev, nickRaw) => {
  const nick = String(nickRaw || '').trim().replace(/[^a-zA-Z0-9_.\- ]/g, '').slice(0, 24);
  if (!nick) return { ok: false, error: 'Informe um nick válido.' };
  try {
    const url = `https://pokeidle.io/tracker/api/jogador?nick=${encodeURIComponent(nick)}`;
    const r = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data || data.erro) {
      return { ok: false, error: data?.erro || `HTTP ${r.status}` };
    }
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e.message || 'Falha ao consultar Tracker' };
  }
});

ipcMain.on('hub:open-tracker-web', (_ev, nickRaw) => {
  const nick = String(nickRaw || '').trim().replace(/[^a-zA-Z0-9_.\-]/g, '');
  if (!nick) return;
  shell.openExternal(`https://pokeidle.io/tracker/j/${encodeURIComponent(nick)}`).catch(() => {});
});

ipcMain.handle('hub:clear-cache', async (_ev, targetAccountId) => {
  try {
    const scope = targetAccountId === 'all' ? null : (targetAccountId || activeAccountId);
    return await limparCacheHttpParticoes(scope);
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('hub:reload-game', (_ev, targetAccountId) => {
  const acc = getAccount(targetAccountId || activeAccountId);
  if (acc?.view && !acc.view.webContents.isDestroyed()) {
    acc.view.webContents.reload();
    return true;
  }
  return false;
});

let prevSysCpuSample = null;

function lerCpuSistemaPct() {
  try {
    const cpus = require('os').cpus();
    if (!cpus || !cpus.length) return null;
    let idle = 0;
    let total = 0;
    for (const c of cpus) {
      const t = c.times || {};
      idle += t.idle || 0;
      total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
    }
    if (!prevSysCpuSample) {
      prevSysCpuSample = { idle, total };
      return null;
    }
    const dTotal = total - prevSysCpuSample.total;
    const dIdle = idle - prevSysCpuSample.idle;
    prevSysCpuSample = { idle, total };
    if (dTotal <= 0) return null;
    return Number((((dTotal - dIdle) / dTotal) * 100).toFixed(1));
  } catch {
    return null;
  }
}

function lerTempCpuLinux() {
  if (process.platform !== 'linux') return null;
  let maxC = null;
  try {
    const dirs = fs.readdirSync('/sys/class/thermal');
    for (const d of dirs) {
      if (!d.startsWith('thermal_zone')) continue;
      const raw = fs.readFileSync(`/sys/class/thermal/${d}/temp`, 'utf8').trim();
      const c = Number(raw) / 1000;
      if (Number.isFinite(c) && c >= 15 && c <= 115 && (maxC === null || c > maxC)) {
        maxC = Math.round(c);
      }
    }
  } catch {}
  return maxC;
}

function lerRamSistemaMb() {
  const osMod = require('os');
  const totalMb = Math.round(osMod.totalmem() / (1024 * 1024));
  if (process.platform === 'linux') {
    try {
      const txt = fs.readFileSync('/proc/meminfo', 'utf8');
      const mTot = txt.match(/^MemTotal:\s+(\d+)\s+kB/m);
      const mAvail = txt.match(/^MemAvailable:\s+(\d+)\s+kB/m);
      if (mTot && mAvail) {
        const totMb = Math.round(Number(mTot[1]) / 1024);
        const availMb = Math.round(Number(mAvail[1]) / 1024);
        return { usedMb: Math.max(0, totMb - availMb), totalMb: totMb };
      }
    } catch {}
  }
  const freeMb = Math.round(osMod.freemem() / (1024 * 1024));
  return { usedMb: Math.max(0, totalMb - freeMb), totalMb };
}

function getMetricsSnapshot() {
  const appMetrics = app.getAppMetrics();
  let ramMb = 0;
  let cpuPct = 0;
  for (const m of appMetrics) {
    ramMb += (m.memory?.workingSetSize || 0) / 1024;
    cpuPct += m.cpu?.percentCPUUsage || 0;
  }
  const cur = getAccount(activeAccountId);
  const sysRam = lerRamSistemaMb();
  return {
    ramMb: Math.round(ramMb),
    cpuPct: Number(cpuPct.toFixed(1)),
    sysCpuPct: lerCpuSistemaPct(),
    tempC: lerTempCpuLinux(),
    sysRamUsedMb: sysRam.usedMb,
    sysRamTotalMb: sysRam.totalMb,
    processCount: appMetrics.length,
    accountId: cur.id,
    videoMode: cur.videoMode,
    muted: cur.muted,
    ultraLight: ultraLightEnabled,
    lowPowerMode,
    huntExtActive: huntExtEnabled,
    rotomExtActive: rotomExtEnabled,
    radarExtActive: radarExtEnabled,
    isMini: IS_MINI,
    noGpu: NO_GPU,
    platform: process.platform,
  };
}

ipcMain.handle('hub:get-metrics', () => getMetricsSnapshot());

function getMobileAccessInfo(forceTailscale = false) {
  const net = lanBridge.getNetworkAddresses();
  const ips = Array.isArray(lanServerInfo?.ips) && lanServerInfo.ips.length ? lanServerInfo.ips : net.lanIps;
  const port = Number(lanServerInfo?.port) || lanPort;
  const ts = IS_SMOKE
    ? { installed: false, online: false, ip: '', dnsName: '', serveActive: false }
    : lanBridge.detectTailscaleInfo(port, forceTailscale, { nonBlocking: !forceTailscale });
  const urls = lanBridge.buildMobileUrls({
    port,
    lanIps: ips,
    tailscaleIp: ts.ip,
    tailscaleDns: ts.dnsName,
    tailscaleServeActive: ts.serveActive,
  });
  return {
    enabled: !!lanEnabled,
    running: !!lanServerInfo?.ok,
    port,
    ips,
    url: lanServerInfo?.ok ? urls.localUrl : '',
    remoteUrl: lanServerInfo?.ok ? urls.remoteUrl : '',
    remoteMode: lanServerInfo?.ok ? urls.remoteMode : 'none',
    tailscaleIp: urls.tailscaleIp,
    tailscaleDns: urls.tailscaleDns,
    tailscaleInstalled: !!ts.installed,
    maskedToken: lanToken ? `••••${lanToken.slice(-4)}` : '',
  };
}

ipcMain.handle('hub:get-app-info', () => ({
  isMini: IS_MINI,
  noGpu: NO_GPU,
  platform: process.platform,
  huntExtEnabled,
  rotomExtEnabled,
  radarExtEnabled,
  ultraLightEnabled,
  lowPowerMode,
  overlayVisible: !!(overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible()),
  lanEnabled,
  lanPort,
  lanToken,
  lanServer: lanServerInfo,
  mobileAccess: getMobileAccessInfo(),
}));

let remoteCaptureLock = Promise.resolve();
function withRemoteCaptureLock(fn) {
  const next = remoteCaptureLock.then(fn, fn);
  remoteCaptureLock = next.catch(() => {});
  return next;
}

function capturarSnapshotConta(accountId) {
  return withRemoteCaptureLock(async () => {
    const acc = accounts.get(accountId);
    if (!acc?.view || acc.view.webContents.isDestroyed()) {
      return { ok: false, error: 'Conta não está conectada aqui.' };
    }
    const wc = acc.view.webContents;
    const prevActive = activeAccountId;
    const prevMode = acc.videoMode;
    const precisaMostrarTemp = acc.id !== activeAccountId || acc.videoMode === 'headless';
    try {
      if (precisaMostrarTemp) {
        activeAccountId = acc.id;
        acc.videoMode = 'normal';
        wc.setFrameRate(15);
        acc.view.setVisible(true);
        acc.view.setBounds({ x: 0, y: 0, width: 960, height: 600 });
        await new Promise((r) => setTimeout(r, 280));
      }
      const img = await wc.capturePage();
      const size = img.getSize();
      const jpg = img.toJPEG(64);
      return {
        ok: true,
        accountId: acc.id,
        width: size.width,
        height: size.height,
        dataUrl: `data:image/jpeg;base64,${jpg.toString('base64')}`,
      };
    } catch (e) {
      return { ok: false, error: e?.message || 'Falha ao capturar tela' };
    } finally {
      if (precisaMostrarTemp) {
        activeAccountId = prevActive;
        acc.videoMode = prevMode;
        sincronizarVisibilidadeContas();
      }
    }
  });
}

function enviarInputConta({ accountId, x, y }) {
  return withRemoteCaptureLock(async () => {
    const acc = accounts.get(accountId);
    if (!acc?.view || acc.view.webContents.isDestroyed()) {
      return { ok: false, error: 'Conta não está conectada aqui.' };
    }
    const wc = acc.view.webContents;
    const px = Math.max(0, Math.min(2000, Math.round(Number(x) || 0)));
    const py = Math.max(0, Math.min(2000, Math.round(Number(y) || 0)));
    const prevActive = activeAccountId;
    const prevMode = acc.videoMode;
    const precisaMostrarTemp = acc.id !== activeAccountId || acc.videoMode === 'headless';
    try {
      if (precisaMostrarTemp) {
        activeAccountId = acc.id;
        acc.videoMode = 'normal';
        wc.setFrameRate(15);
        acc.view.setVisible(true);
        acc.view.setBounds({ x: 0, y: 0, width: 960, height: 600 });
        await new Promise((r) => setTimeout(r, 120));
      }
      wc.sendInputEvent({ type: 'mouseMove', x: px, y: py });
      wc.sendInputEvent({ type: 'mouseDown', x: px, y: py, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: px, y: py, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 140));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e?.message || 'Falha ao enviar clique' };
    } finally {
      if (precisaMostrarTemp) {
        activeAccountId = prevActive;
        acc.videoMode = prevMode;
        sincronizarVisibilidadeContas();
      }
    }
  });
}

async function iniciarOuPararLanServer(ativar, portaCustom) {
  if (lanServerHandle) {
    lanServerHandle.close();
    lanServerHandle = null;
  }
  lanEnabled = !!ativar;
  if (portaCustom) lanPort = Math.max(1024, Math.min(65535, Number(portaCustom) || 4789));
  if (!lanToken) lanToken = lanBridge.generateToken();

  if (!lanEnabled) {
    lanServerInfo = { ok: false, enabled: false, port: lanPort, ips: lanBridge.getLanIps(), token: lanToken };
    return lanServerInfo;
  }

  lanServerHandle = lanBridge.createLanServer({
    port: lanPort,
    token: lanToken,
    handlers: {
      getState: () => ({
        mode: IS_MINI ? 'mini' : 'full',
        hostname: require('os').hostname(),
        ...getMetricsSnapshot(),
        activeAccountId,
        ultraLightEnabled,
        huntExtEnabled,
        rotomExtEnabled,
        radarExtEnabled,
        mobileAccess: getMobileAccessInfo(),
        accounts: getAccountsSnapshot(),
      }),
      connectAccount: async (accountId, body = {}) => {
        if (!accounts.has(accountId)) throw new Error('Conta inválida');
        await conectarConta(accountId, {
          makeActive: !!body.makeActive,
          videoMode: body.videoMode === 'normal' ? 'normal' : 'headless',
          muted: body.muted !== false,
        });
        persistirEstadoContasConfig();
        return { activeAccountId, accounts: getAccountsSnapshot() };
      },
      disconnectAccount: (accountId) => {
        desconectarConta(accountId);
        persistirEstadoContasConfig();
        return { activeAccountId, accounts: getAccountsSnapshot() };
      },
      runCommand: async ({ action, cmd, args, accountId, active, enabled } = {}) => {
        if (action === 'all-headless') {
          for (const a of accounts.values()) {
            a.videoMode = 'headless';
            a.muted = true;
          }
          sincronizarVisibilidadeContas();
          broadcastAccountsState();
          persistirEstadoContasConfig();
          return { accounts: getAccountsSnapshot() };
        }
        if (action === 'ultra-light') {
          ultraLightEnabled = !!enabled;
          sincronizarVisibilidadeContas();
          broadcastAccountsState();
          persistirEstadoContasConfig();
          return { ultraLightEnabled, accounts: getAccountsSnapshot() };
        }
        if (action === 'hunt-ext') {
          await sincronizarExtensao('hunt', !!enabled);
          persistirEstadoContasConfig();
          return { huntExtEnabled };
        }
        if (action === 'rotom-ext') {
          await sincronizarExtensao('rotom', !!enabled);
          persistirEstadoContasConfig();
          return { rotomExtEnabled };
        }
        if (action === 'radar-ext') {
          await sincronizarExtensao('radar', !!enabled);
          persistirEstadoContasConfig();
          return { radarExtEnabled };
        }
        if (action === 'clean-cache') {
          const res = await limparCacheHttpParticoes(accountId || null);
          return { ...res, ...getMetricsSnapshot(), accounts: getAccountsSnapshot() };
        }
        if (action === 'reload-stalled') {
          let reloaded = 0;
          const snap = getAccountsSnapshot();
          for (const a of snap) {
            if (!a.connected) continue;
            if (a.health?.state === 'ws_offline' || a.health?.state === 'stalled' || a.health?.state === 'session_taken' || a.health?.state === 'ip_limit') {
              const target = accounts.get(a.id);
              if (target?.view && !target.view.webContents.isDestroyed()) {
                recarregarSessaoParaMini(target, { hard: a.health?.state === 'stalled' });
                reloaded++;
              }
            }
          }
          return { ok: true, reloaded, accounts: getAccountsSnapshot() };
        }
        const acc = getAccount(accountId || activeAccountId);
        const ALLOWED_REMOTE_CMDS = new Set([
          'select-hunt',
          'set-automation',
          'toggle-game-eco',
          'set-game-eco',
          'flip-fetch-items',
          'flip-fetch-listings',
          'strategy-fetch-item-offers',
          'open-market-deal',
          'tower-fetch-info',
          'tower-enter',
          'tower-exit',
          'go-centro-heal',
          'sync-tower-state',
        ]);
        if (cmd) {
          const cmdStr = String(cmd);
          if (!ALLOWED_REMOTE_CMDS.has(cmdStr)) {
            return { ok: false, statusCode: 400, error: `Comando remoto não permitido: ${cmdStr}` };
          }
          if (!acc?.connected || !acc?.view || acc.view.webContents.isDestroyed()) {
            return { ok: false, statusCode: 400, error: `${String(accountId || activeAccountId).toUpperCase()} está desconectada neste host.` };
          }
          if (!acc.telemetry?.wsReady && cmdStr !== 'toggle-game-eco' && cmdStr !== 'set-game-eco') {
            return { ok: false, statusCode: 400, error: `${acc.id.toUpperCase()} está com WebSocket desconectado — tente recarregar primeiro.` };
          }
          if (cmdStr === 'toggle-game-eco') acc.autoEcoManualOff = !!acc.telemetry?.ecoActive;
          else if (cmdStr === 'set-game-eco') acc.autoEcoManualOff = args?.active === false;
          acc.view.webContents.send('game:command', cmdStr, args && typeof args === 'object' ? args : {});
          return { ok: true, dispatched: cmdStr, accountId: acc.id };
        }
        if (action === 'reclaim-session') {
          if (!acc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
          if (!acc.connected || !acc.view || acc.view.webContents.isDestroyed()) {
            await conectarConta(acc.id, { makeActive: false, videoMode: 'headless', muted: true });
          } else {
            recarregarSessaoParaMini(acc, { hard: !!body?.forceHard });
          }
          persistirEstadoContasConfig();
        } else if (action === 'reload') {
          if (!acc?.connected || !acc?.view || acc.view.webContents.isDestroyed()) {
            return { ok: false, statusCode: 400, error: `${String(accountId || activeAccountId).toUpperCase()} está desconectada neste host.` };
          }
          acc.view.webContents.reload();
        } else if (action === 'toggle-eco') {
          if (!acc?.connected || !acc?.view || acc.view.webContents.isDestroyed()) {
            return { ok: false, statusCode: 400, error: `${String(accountId || activeAccountId).toUpperCase()} está desconectada neste host.` };
          }
          acc.autoEcoManualOff = !!acc.telemetry?.ecoActive;
          acc.view.webContents.send('game:command', 'toggle-game-eco', {});
        } else if (action === 'set-eco') {
          if (!acc?.connected || !acc?.view || acc.view.webContents.isDestroyed()) {
            return { ok: false, statusCode: 400, error: `${String(accountId || activeAccountId).toUpperCase()} está desconectada neste host.` };
          }
          acc.autoEcoManualOff = active === false;
          acc.view.webContents.send('game:command', 'set-game-eco', { active: active !== false });
        } else if ((action === 'video-headless' || action === 'video-normal') && acc) {
          acc.videoMode = action === 'video-normal' ? 'normal' : 'headless';
          acc.muted = acc.videoMode === 'headless';
          if (acc.videoMode === 'normal') activeAccountId = acc.id;
          sincronizarVisibilidadeContas();
          broadcastAccountsState();
          persistirEstadoContasConfig();
        }
        return { activeAccountId, accounts: getAccountsSnapshot() };
      },
      captureSnapshot: (accountId) => capturarSnapshotConta(accountId),
      sendInput: (body) => enviarInputConta(body),
      getAutoSell: (accountId) => getAllAutoSellSnapshot(accountId),
      handleAutoSell: (body) => handleAutoSellAction(body),
      getRoutines: () => buildCombinedRoutinesSnapshot(),
      getEventXp: () => buildLocalEventXpSnapshot(),
      handleEventXp: (body) => handleEventXpAction(body || {}, true),
      getMobileState: () => buildMobileState(),
      returnToMini: (accountId) => executarRetornoFarmParaMini(accountId),
      mobileAction: (body) => handleMobileAction(body),
      mobileHuntAnalyze: (body) => handleMobileHuntAnalyze(body),
      mobileCalc: (body) => handleMobileCalc(body),
      handleRoutines: async (body = {}) => {
        const action = String(body?.action || '');
        const accId = String(body?.accountId || activeAccountId).toLowerCase();
        if (action === 'claim-battle-pass') {
          const r = await acionarPasseConta(accId);
          return { ...r, state: buildCombinedRoutinesSnapshot() };
        }
        if (action === 'check-idlehub-vote') {
          const r = await verificarVotoIdleHubConta(accId);
          return { ...r, state: buildCombinedRoutinesSnapshot() };
        }
        if (action === 'set-automation') {
          const acc = accounts.get(accId);
          if (acc?.connected && acc.view && !acc.view.webContents.isDestroyed()) {
            acc.view.webContents.send('game:command', 'set-automation', body.patch || {});
            return { ok: true };
          }
          return { ok: false, error: 'Conta desconectada no Mini-PC.' };
        }
        return { ok: false, error: 'Ação LAN de rotina inválida.' };
      },
    },
  });

  const startRes = await lanServerHandle.start();
  lanServerInfo = { enabled: true, ...startRes };
  lanServerInfo.mobileAccess = getMobileAccessInfo();
  return lanServerInfo;
}

ipcMain.handle('hub:set-lan-server', async (_ev, opts = {}) => {
  if (typeof opts.token === 'string' && opts.token.trim().length >= 8) {
    lanToken = opts.token.trim();
  }
  const info = await iniciarOuPararLanServer(opts.enabled !== false, opts.port);
  persistirEstadoContasConfig();
  return info;
});

ipcMain.handle('hub:lan-call', (_ev, { endpoint, token, route, method, body }) =>
  lanBridge.callLanApi(endpoint, token, route, method || 'GET', body ?? null),
);

function limparTimersTransferenciaConta(accountId) {
  const list = miniTransferTimersByAccount[accountId];
  if (Array.isArray(list)) {
    for (const tid of list) clearTimeout(tid);
  }
  delete miniTransferTimersByAccount[accountId];
}

function notificarAlertaMiniPc(accountId, stateKey, title, body, openPeek = true) {
  const cdKey = `${accountId}:${stateKey}`;
  const now = Date.now();
  if (now - (miniHealthAlertCooldown[cdKey] || 0) < 10 * 60_000) return;
  miniHealthAlertCooldown[cdKey] = now;
  try {
    if (Notification.isSupported()) {
      const n = new Notification({ title: String(title), body: String(body) });
      n.on('click', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
        enviarParaUI('hub:open-tab', { tab: 'minipc', accountId, peek: !!openPeek });
      });
      n.show();
    }
  } catch {}
}

function avaliarAlertasSaudeMiniPc(snap) {
  if (!snap || !Array.isArray(snap.accounts)) return;
  const locC1 = accounts.get('c1');
  for (const rem of snap.accounts) {
    if (!rem || !rem.connected) continue;
    const h = rem.health;
    if (rem.id === 'c1' && (!locC1 || !locC1.connected) && typeof rem.pvpEmFila === 'boolean') {
      pvpMonitorState.emFila = rem.pvpEmFila;
    }
    if (!h || !h.needsAttention) continue;
    const code = String(rem.id || '').toUpperCase();
    if (h.state === 'need_login' || h.state === 'captcha_required') {
      notificarAlertaMiniPc(
        rem.id,
        h.state,
        `🚨 ${code} parada no Mini-PC (${h.badge})`,
        `${h.detail} Clique aqui para abrir Print ao Vivo ou puxar de volta.`,
        true,
      );
    } else if (h.state === 'ws_offline' || h.state === 'stalled') {
      notificarAlertaMiniPc(
        rem.id,
        h.state,
        `⚠️ ${code} sem resposta no Mini-PC (${h.badge})`,
        h.detail,
        true,
      );
    } else if (rem.id === 'c1' && h.state === 'pvp_auto_off') {
      notificarAlertaMiniPc(
        rem.id,
        h.state,
        '⚠️ C1 no Mini-PC sem Fila Automática PvP',
        'A conta está conectada lá, mas Fila Automática PvP está OFF. Clique para verificar/ativar.',
        false,
      );
    }
  }
}

async function sincronizarMiniPcEmSegundoPlano() {
  if (IS_MINI || IS_SMOKE || remoteMiniPollBusy) return false;
  if (!remoteMiniConfig.endpoint || !remoteMiniConfig.token) return false;
  remoteMiniPollBusy = true;
  try {
    const r = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/routines', 'GET');
    if (r?.ok) {
      remoteMiniRoutines = r;
      remoteMiniOnline = true;
      remoteMiniLastSyncAt = Date.now();
      const remC1Kick = Array.isArray(r.accounts) ? r.accounts.find((a) => a && a.id === 'c1')?.kickMeta : null;
      if (remC1Kick && Array.isArray(remC1Kick.oficiais) && remC1Kick.oficiais.length) {
        twitchKick.salvarCanaisParceirosKick(app.getPath('userData'), remC1Kick.oficiais);
        broadcastBonusState();
        if (routineSettings.autoRedeemKickC1 && !kickManuallyStopped) {
          const ativosKick = kickSlots.filter((s) => s.active && s.channelSlug && s.view && !s.view.webContents.isDestroyed()).length;
          if (ativosKick < twitchKick.KICK_MAX_LIVES) {
            setTimeout(() => { tickAutoResgateKickC1().catch(() => {}); }, 2000);
          }
        }
      }
      avaliarAlertasSaudeMiniPc(r);
      broadcastRoutinesState();
      syncEventXpWithMiniLan().catch(() => {});
      return true;
    }
    remoteMiniOnline = false;
    return false;
  } catch {
    remoteMiniOnline = false;
    return false;
  } finally {
    remoteMiniPollBusy = false;
  }
}

function buildMobileMarketSnapshot(strategySnap) {
  const now = Date.now();
  const svc = !IS_MINI ? flipServiceInstance : null;
  let achadinhos = [];
  if (svc) {
    const flipSnap = svc.getSnapshot();
    achadinhos = (flipSnap.opportunities || []).slice(0, 20).map((o) => ({
      anuncioId: Number(o.anuncioId) || 0,
      speciesId: Number(o.speciesId) || 0,
      nome: String(o.speciesName || o.finalName || ''),
      finalName: String(o.finalName || o.speciesName || ''),
      level: Number(o.level) || 1,
      nota: o.notaAtual != null ? Math.round(Number(o.notaAtual) * 100) / 100 : null,
      potencia: Number(o.potencia) || 1,
      shiny: false,
      moeda: o.moeda === 'orb' ? 'orb' : 'gold',
      preco: Math.round(Number(o.buyPrice) || 0),
      discountPct: o.achadinho?.discountPct != null ? Math.round(Number(o.achadinho.discountPct)) : null,
      netProfitGold: o.netProfitGold != null ? Math.round(Number(o.netProfitGold)) : null,
      roiPct: o.roiPct != null ? Math.round(Number(o.roiPct)) : null,
      tier: String(o.achadinho?.tier || 'OK'),
      passesNota: !!o.passesNota,
      motivo: String(o.motivoOportunidade || ''),
      canBuyNow: !!(o.decision?.shouldBuy || (o.moeda === 'gold' && o.anuncioId > 0)),
      source: 'flip',
    }));
  } else {
    achadinhos = [...miniMarketCache.radarListingsById.values()]
      .filter((x) => now - (x.seenAt || 0) < 20 * 60_000)
      .slice(0, 20)
      .map((r) => ({
        anuncioId: r.id,
        speciesId: r.speciesId,
        nome: r.nome,
        finalName: r.nome,
        level: r.level,
        nota: r.nota,
        potencia: r.potencia,
        shiny: !!r.shiny,
        tmElemental: r.tmElemental || null,
        tmAoe: !!r.tmAoe,
        moeda: r.moeda,
        preco: r.preco,
        discountPct: null,
        netProfitGold: null,
        roiPct: null,
        tier: r.shiny ? 'SHINY' : (r.tmElemental || r.tmAoe ? 'TM' : 'VITRINE'),
        passesNota: r.nota == null ? true : r.nota >= 3.7,
        motivo: r.shiny
          ? `Shiny na vitrine (${r.vendedor || 'vendedor'})`
          : (r.tmElemental ? `Com Z-Move ${r.tmElemental}` : (r.tmAoe ? 'Com TM AoE' : 'Oferta capturada na vitrine')),
        canBuyNow: false,
        source: 'vitrine',
      }));
  }

  return {
    itemsSyncedAt: strategySnap?.itemsSyncedAt || null,
    scanStatus: strategySnap?.scanStatus || { running: false, progress: '' },
    canBuyFlip: !IS_MINI && !!svc,
    canOpenInDeck: !IS_MINI,
    achadinhos,
    zmove: strategySnap?.buyRadar?.zmove || null,
    bikes: strategySnap?.buyRadar?.bikes || null,
    shinyFarmers: strategySnap?.buyRadar?.shinyFarmers || null,
  };
}

let cachedMiniStrategySnap = null;
let cachedMiniStrategyAt = 0;

function buildMobileTowerSummary() {
  const perAcc = {};
  for (const s of ACCOUNT_SLOTS) {
    const snap = buildTowerSnapshot(s.id);
    const rt = getRoutineRuntime(s.id);
    const bossTokens = Number(snap.towerInfo?.tokens ?? rt?.items?.[70000] ?? rt?.items?.['70000'] ?? 0) || 0;
    perAcc[s.id] = {
      connected: !!snap.connected,
      inTower: !!snap.inTower,
      noCentro: !!snap.noCentro,
      torre: snap.torre || null,
      towerInfo: snap.towerInfo || null,
      bossTokens,
      mobsCount: snap.mobsCount || 0,
      enemyInfo: snap.enemyInfo ? {
        nome: snap.enemyInfo.nome,
        level: snap.enemyInfo.level,
        tipos: snap.enemyInfo.tipos || [],
        chefeTorre: !!snap.enemyInfo.chefeTorre,
        hpPct: snap.enemyInfo.hpPct ?? null,
      } : null,
      activeEval: snap.activeEval ? {
        nome: snap.activeEval.nome,
        level: snap.activeEval.level,
        hpPct: snap.activeEval.hpPct ?? null,
        atkMult: snap.activeEval.atkMult ?? null,
        defMult: snap.activeEval.defMult ?? null,
      } : null,
      best: snap.best ? {
        nome: snap.best.nome,
        level: snap.best.level,
        atkMult: snap.best.atkMult ?? null,
        defMult: snap.best.defMult ?? null,
      } : null,
      canSwapNow: !!snap.canSwapNow,
      choicePlan: snap.choicePlan || null,
      log: Array.isArray(snap.log) ? snap.log.slice(0, 6) : [],
    };
  }
  return {
    config: { ...towerConfig },
    accounts: perAcc,
  };
}

function obterDiaSazonalGlobal(combinedAccounts) {
  for (const a of Array.isArray(combinedAccounts) ? combinedAccounts : []) {
    if (a?.diaSazonal?.tipo) return a.diaSazonal;
  }
  for (const s of ACCOUNT_SLOTS) {
    const rt = getRoutineRuntime(s.id);
    if (rt?.diaSazonal?.tipo) return rt.diaSazonal;
  }
  return null;
}

function buildMobileState() {
  const combined = buildCombinedRoutinesSnapshot();
  const localMetrics = getMetricsSnapshot();
  const nowMs = Date.now();
  let strategySnap;
  if (IS_MINI && cachedMiniStrategySnap && (nowMs - cachedMiniStrategyAt) < 2500) {
    strategySnap = cachedMiniStrategySnap;
  } else {
    strategySnap = buildStrategySnapshot(combined, { allowOnMini: true });
    if (IS_MINI) {
      cachedMiniStrategySnap = strategySnap;
      cachedMiniStrategyAt = nowMs;
    }
  }
  const marketSnap = buildMobileMarketSnapshot(strategySnap);
  const eventXpSnap = buildCombinedEventXpSnapshot();
  const autoSellSnap = getAllAutoSellSnapshot();
  const remAutoSellSummary = !IS_MINI && remoteMiniRoutines?.autoSellSummary && typeof remoteMiniRoutines.autoSellSummary === 'object'
    ? remoteMiniRoutines.autoSellSummary
    : null;
  const autoSellSummary = {};
  for (const id of autosell.ALLOWED_AUTOSELL_ACCOUNTS) {
    const locAcc = accounts.get(id);
    if (!IS_MINI && !locAcc?.connected && remAutoSellSummary?.[id]) {
      autoSellSummary[id] = { ...remAutoSellSummary[id] };
      continue;
    }
    const e = autoSellSnap?.accounts?.[id];
    if (e) {
      autoSellSummary[id] = {
        enabled: !!e.rule?.enabled,
        usedSlots: Array.isArray(e.myListings) ? e.myListings.length : 0,
        eligibleCount: Array.isArray(e.eligible) ? e.eligible.length : 0,
        startPrice: e.rule?.startPrice || 50_000_000,
        floorPrice: e.rule?.floorPrice || 5_000_000,
      };
    }
  }

  const miniMetrics = IS_MINI ? {
    hostname: os.hostname(),
    mode: 'mini',
    ramMb: localMetrics.ramMb ?? null,
    cpuPct: localMetrics.cpuPct ?? null,
    sysCpuPct: localMetrics.sysCpuPct ?? null,
    tempC: localMetrics.tempC ?? null,
    sysRamUsedMb: localMetrics.sysRamUsedMb ?? null,
    sysRamTotalMb: localMetrics.sysRamTotalMb ?? null,
    processCount: localMetrics.processCount ?? null,
    lowPower: true,
  } : (remoteMiniRoutines?.miniMetrics || null);

  // Resume drops raros recentes (últimos 25) para exibição mobile leve
  const rareDrops = (combined.drops?.recent || []).filter((d) => d && d.isOutlandRare).slice(0, 25);
  const diaSazonal = obterDiaSazonalGlobal(combined.accounts);
  const towerSummary = buildMobileTowerSummary();
  const twitchSummary = {
    autoEnabled: !!routineSettings.autoRedeemTwitch,
    checking: !!twitchState.checking,
    redeeming: !!twitchState.redeeming,
    lastCheckAt: twitchState.lastCheckAt || 0,
    lastRedeemAt: twitchState.lastRedeemAt || 0,
    error: twitchState.error || null,
    accounts: twitchState.accounts || {},
    supportedOnMini: true,
    kickDisabledOnMini: IS_MINI,
  };
  const pvpSummary = {
    nick: pvpMonitorState.nick || '',
    posicao: pvpMonitorState.posicao ?? null,
    pontos: pvpMonitorState.pontos ?? null,
    tierNome: pvpMonitorState.tierNome || '',
    winrate: pvpMonitorState.winrate ?? null,
    emFila: pvpMonitorState.emFila ?? null,
    updatedAt: pvpMonitorState.updatedAt || 0,
  };

  return mobileStatus.montarEstadoMobile({
    isMini: IS_MINI,
    hostname: os.hostname(),
    lowPowerMode,
    miniPc: IS_MINI ? {
      configured: true,
      online: true,
      lastSyncAt: nowMs,
      ...miniMetrics,
    } : {
      configured: !!(remoteMiniConfig.endpoint && remoteMiniConfig.token),
      online: !!remoteMiniOnline,
      lastSyncAt: remoteMiniLastSyncAt || 0,
      hostname: miniMetrics?.hostname || '',
      ramMb: miniMetrics?.ramMb ?? null,
      cpuPct: miniMetrics?.cpuPct ?? null,
      sysCpuPct: miniMetrics?.sysCpuPct ?? null,
      tempC: miniMetrics?.tempC ?? null,
      sysRamUsedMb: miniMetrics?.sysRamUsedMb ?? null,
      sysRamTotalMb: miniMetrics?.sysRamTotalMb ?? null,
      processCount: miniMetrics?.processCount ?? null,
      mode: miniMetrics?.mode || 'mini',
      lowPower: miniMetrics?.lowPower ?? true,
    },
    accounts: combined.accounts,
    transfers: miniTransferVerifyByAccount,
    strategy: strategySnap,
    market: marketSnap,
    drops: {
      recent: rareDrops,
      totalRecentCount: rareDrops.length,
    },
    eventXp: {
      enabled: !!eventXpSnap?.config?.enabled,
      overrideMode: eventXpSnap?.config?.overrideMode || 'auto',
      ruleMode: eventXpSnap?.config?.ruleMode || 'xp_gt_farm',
      minXpPct: Number(eventXpSnap?.config?.minXpPct) || 20,
      accounts: eventXpSnap?.accounts || {},
    },
    autoSell: autoSellSummary,
    tower: towerSummary,
    diaSazonal,
    twitch: twitchSummary,
    pvpSummary,
    capabilities: {
      canReturnToMini: IS_MINI || !!(remoteMiniConfig.endpoint && remoteMiniConfig.token),
      canControlAutomations: true,
      canSwitchZone: true,
      canSyncMarket: true,
      canBuyFlip: !IS_MINI && !!flipServiceInstance,
      canOpenInDeck: !IS_MINI,
      canPeekScreen: true,
      canHuntAnalyze: true,
      canTowerControl: true,
      canCalc: true,
      canTwitchRedeem: true,
    },
    nowMs,
  });
}

async function handleMobileHuntAnalyze(body = {}) {
  const accId = String(body?.accountId || 'c1').trim().toLowerCase();
  if (!['c1', 'c2', 'c3', 'c4'].includes(accId)) {
    return { ok: false, statusCode: 400, error: 'Conta inválida.' };
  }
  const acc = accounts.get(accId);
  const localConnected = !!acc?.connected && !!acc?.view && !acc.view.webContents.isDestroyed();

  if (!localConnected && !IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
    const remRes = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/mobile/hunt-analyze', 'POST', body, 20_000);
    return remRes || { ok: false, error: 'Mini-PC não respondeu ao /hunt.' };
  }

  const rt = getRoutineRuntime(accId);
  const party = Array.isArray(rt.partyPokemons) ? rt.partyPokemons : [];
  const requestedPkId = body?.pokemonId ? String(body.pokemonId) : '';
  const selectedPk = (requestedPkId ? party.find((p) => String(p.id) === requestedPkId) : null)
    || party.find((p) => p && p.active)
    || party[0]
    || null;

  if (!selectedPk) {
    return { ok: false, statusCode: 400, error: `${accId.toUpperCase()} ainda não sincronizou a equipe Pokémon (aguarde conectar).` };
  }

  if (!huntsFullCatalogCache.length) {
    carregarHuntCatalogCacheDisco();
  }

  const res = await huntAdvisor.analisarHuntsConta({
    accountId: accId,
    trainerLevel: Number(acc?.telemetry?.player?.level || rt.level) || selectedPk.level || 1,
    currentZoneSlug: String(rt.zone || acc?.telemetry?.zone || ''),
    pokemon: selectedPk,
    hunts: huntsFullCatalogCache,
    consts: huntConstsCache,
    diaSazonal: rt.diaSazonal || obterDiaSazonalGlobal([]),
    bonusXp: rt.bonusXp || null,
    vip: rt.vip || null,
    evento: rt.evento || null,
    guildBonusPct: Number(rt.guildBonusPct) || 0,
    twitch: rt.twitch || null,
    kick: rt.kick || null,
    bicicleta: rt.bicicleta || null,
    ginasiosPodio: rt.ginasiosPodio || null,
    medianaServidor: Number(rt.medianaServidor) || 0,
    alvoAtrasados: Number(rt.alvoAtrasados) || 0,
    automation: rt.automation || null,
    userDataDir: app.getPath('userData'),
    opts: {
      ordem: body?.ordem || 'xp',
      area: body?.area || 'mapa',
      tipoDoDiaOverride: body?.tipoDoDiaOverride || 'auto',
      soLiberadas: body?.soLiberadas !== false,
      comPocao: body?.comPocao !== false,
      limit: Number(body?.limit) || 15,
    },
  });

  if (res.ok) {
    res.partyOptions = party.map((p) => ({
      id: String(p.id),
      speciesId: Number(p.speciesId) || 0,
      nome: p.nome || `#${p.speciesId}`,
      level: Number(p.level) || 1,
      active: !!p.active,
      shiny: !!p.shiny,
      tmAoe: !!p.tmAoe,
    }));
  }
  return res;
}

function formatarHorasHumano(h) {
  const num = Number(h);
  if (!Number.isFinite(num) || num <= 0) return '--';
  const totalMin = Math.round(num * 60);
  if (totalMin < 60) return `${Math.max(1, totalMin)}m`;
  const totalH = Math.floor(totalMin / 60);
  const remM = totalMin % 60;
  if (totalH < 24) return remM > 0 ? `${totalH}h ${remM}m` : `${totalH}h`;
  const d = Math.floor(totalH / 24);
  const remH = totalH % 24;
  return remH > 0 ? `${d}d ${remH}h` : `${d}d`;
}

function handleMobileCalc(body = {}) {
  const mode = String(body?.mode || 'pvp-sim').toLowerCase();
  const pokedex = getPokedexMap();

  if (mode === 'xp-eta') {
    const accId = String(body?.accountId || '').trim().toLowerCase();
    let currentLevel = Number(body?.currentLevel) || 0;
    let currentXp = body?.currentXp != null && body.currentXp !== '' ? Number(body.currentXp) : null;
    let xpPerHour = evaluator.parseTaxaXp(body?.xpPerHour);
    let eventPct = body?.eventPct != null && body.eventPct !== '' ? Number(body.eventPct) : 0;

    if (['c1', 'c2', 'c3', 'c4'].includes(accId) && (!currentLevel || !xpPerHour)) {
      const combined = buildCombinedRoutinesSnapshot();
      const accSnap = (combined.accounts || []).find((a) => a.id === accId);
      if (accSnap) {
        if (!currentLevel) currentLevel = Number(accSnap.level) || 1;
        if (currentXp == null && accSnap.xp != null) currentXp = Number(accSnap.xp);
        if (!xpPerHour) xpPerHour = Number(accSnap.recentXpH || accSnap.xpH) || 0;
      }
    }
    if (!(xpPerHour > 0)) {
      return { ok: false, statusCode: 400, error: 'Informe um XP/h maior que zero (ex: 1.4B ou 850M) ou puxe de uma conta farmando.' };
    }
    const targetLevel = Number(body?.targetLevel) || (currentLevel ? currentLevel + 100 : 1000);
    const res = evaluator.calcularTempoParaNivelXp({
      currentLevel,
      targetLevel,
      currentXp,
      xpRatePerHour: xpPerHour,
      eventBonusPct: eventPct,
      rateIncludesEvent: body?.rateAlreadyIncludesEvent !== false,
    });
    return {
      ok: true,
      ...res,
      taxaEfetiva: res.effectiveXpPerHour,
      xpRestante: res.xpMissing,
      eventPct: res.eventBonusPct,
      etaTimestamp: res.constantEtaAt,
      tempoFormatado: res.alreadyReached ? 'Já atingido!' : formatarHorasHumano(res.constantHours),
      tempoSemEventoFormatado: res.noEventHours ? formatarHorasHumano(res.noEventHours) : null,
    };
  }

  // Modo padrão: Simulador de Poder PvP com Evolução Automática + Nível Alvo Livre
  let parsed = null;
  const fichaText = String(body?.fichaText || '').trim();
  if (fichaText) {
    parsed = evaluator.parseFichaTexto(fichaText, pokedex);
    if (!parsed) {
      return { ok: false, statusCode: 400, error: 'Não foi possível ler a ficha colada. Cole a ficha completa do PokeIdle ou preencha os campos manuais.' };
    }
  } else {
    const rawSp = String(body?.species || body?.speciesId || '').trim();
    if (!rawSp) return { ok: false, statusCode: 400, error: 'Informe uma espécie ou cole uma ficha do PokeIdle.' };
    let sp = pokedex[rawSp] || pokedex[String(Number(rawSp))];
    if (!sp) {
      const q = rawSp.toLowerCase();
      sp = Object.values(pokedex).find((x) => x && String(x.name || '').toLowerCase() === q)
        || Object.values(pokedex).find((x) => x && String(x.name || '').toLowerCase().includes(q));
    }
    if (!sp) return { ok: false, statusCode: 400, error: `Espécie "${rawSp}" não encontrada na Pokédex.` };
    const ivVal = (k) => Math.max(1, Math.min(32, Number(body?.ivs?.[k] ?? body?.ivDefault ?? 20) || 20));
    parsed = {
      speciesId: Number(sp.id),
      nome: sp.name,
      level: Math.max(1, Number(body?.level) || 1000),
      potencia: Math.max(1, Math.min(5, Number(body?.potencia) || 1)),
      quality: Math.max(0.8, Math.min(1.8, Number(body?.quality) || 1.1)),
      shiny: body?.shiny !== false,
      tmElemental: body?.comZmove ? 'Z' : null,
      tmAoe: !!body?.tmAoe,
      ivs: { hp: ivVal('hp'), atk: ivVal('atk'), def: ivVal('def'), spAtk: ivVal('spAtk'), spDef: ivVal('spDef'), speed: ivVal('speed') },
      refino: {
        hp: Number(body?.refino?.hp) || 0,
        atk: Number(body?.refino?.atk) || 0,
        def: Number(body?.refino?.def) || 0,
        spAtk: Number(body?.refino?.spAtk) || 0,
        spDef: Number(body?.refino?.spDef) || 0,
      },
    };
  }

  const dests = evaluator.listarDestinosEvolucao(parsed.speciesId, pokedex);
  let targetSpeciesId = Number(body?.targetSpeciesId) || 0;
  if (!targetSpeciesId || !pokedex[targetSpeciesId]) {
    const finals = dests.filter((d) => d.kind === 'final');
    targetSpeciesId = finals.length === 1 ? finals[0].id : parsed.speciesId;
  }
  const targetLevel = Math.max(1, Number(body?.targetLevel) || Number(parsed.level) || 1000);
  const comZmove = typeof body?.comZmove === 'boolean' ? body.comZmove : !!parsed.tmElemental;

  const sim = evaluator.simularEvolucaoPvp(parsed, targetSpeciesId, targetLevel, { withZMove: comZmove }, pokedex);
  if (!sim || sim.erro) {
    return { ok: false, statusCode: 400, error: sim?.erro || 'Falha ao simular evolução PvP.' };
  }

  const comparisons = dests.slice(0, 12).map((d) => {
    const s = evaluator.simularEvolucaoPvp(parsed, d.id, targetLevel, { withZMove: comZmove }, pokedex);
    return s && !s.erro ? {
      speciesId: d.id,
      nome: d.name,
      kind: d.kind,
      alc: s.alc,
      tipos: s.tipos,
      poderSemZ: s.poderSemZMove,
      poderComZ: s.poderComZMove,
      poderAtivo: s.poderAtivo,
      hpCombate: s.stats.hpCombate,
    } : null;
  }).filter(Boolean).sort((a, b) => b.poderAtivo - a.poderAtivo);

  return {
    ok: true,
    parsed: {
      speciesId: parsed.speciesId,
      nome: parsed.nome || pokedex[parsed.speciesId]?.name || `#${parsed.speciesId}`,
      level: parsed.level,
      potencia: parsed.potencia,
      quality: parsed.quality,
      shiny: !!parsed.shiny,
      ivs: parsed.ivs,
      refino: parsed.refino,
      comZmove,
    },
    targetSpeciesId,
    targetLevel,
    destinations: dests,
    simulation: {
      targetName: sim.targetName,
      nivelEfetivo: sim.nivelPvp,
      alc: sim.alc,
      tipos: sim.tipos,
      pasNome: sim.pasNome,
      poderSemZ: sim.poderSemZMove,
      poderComZ: sim.poderComZMove,
      poderAtivo: sim.poderAtivo,
      stats: sim.stats,
      ivLossWarnings: Array.isArray(sim.ivLoss?.warnings) ? sim.ivLoss.warnings : [],
    },
    comparisons,
  };
}

async function dispatchGameCommandLocalOrMini(accId, cmd, args = {}) {
  const id = String(accId || 'c1').toLowerCase();
  const acc = accounts.get(id);
  if (acc?.connected && acc.view && !acc.view.webContents.isDestroyed()) {
    if (!acc.telemetry?.wsReady && cmd !== 'reload' && cmd !== 'toggle-game-eco') {
      return { ok: false, error: `${id.toUpperCase()} está com WebSocket desconectado — tente recarregar a conta primeiro.` };
    }
    if (cmd === 'reload') {
      acc.view.webContents.reload();
    } else {
      acc.view.webContents.send('game:command', cmd, args);
    }
    return { ok: true, host: IS_MINI ? 'mini-pc' : 'pc' };
  }
  if (!IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
    const payload = cmd === 'reload'
      ? { accountId: id, action: 'reload' }
      : { accountId: id, cmd, args };
    const r = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/command', 'POST', payload);
    return { ok: !!r?.ok, host: 'mini-pc', error: r?.error || null };
  }
  return { ok: false, error: `Conta ${id.toUpperCase()} está offline.` };
}

async function handleMobileAction(body = {}) {
  const action = String(body?.action || '').trim();
  const accId = String(body?.accountId || 'c1').trim().toLowerCase();
  const validAcc = ['c1', 'c2', 'c3', 'c4'].includes(accId);

  if (action === 'return-to-mini') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    return executarRetornoFarmParaMini(accId);
  }

  if (action === 'return-stopped-to-mini') {
    const st = buildMobileState();
    const needsManual = (st.accounts || [])
      .filter((a) => a.host !== 'pc' && (a.healthState === 'captcha_required' || a.healthState === 'need_login'))
      .map((a) => a.id.toUpperCase());
    const candidates = (st.accounts || [])
      .filter((a) => a.host !== 'pc'
        && a.progressStatus !== 'farm_confirmado'
        && !a.transfer?.inFlight
        && a.healthState !== 'captcha_required'
        && a.healthState !== 'need_login')
      .map((a) => a.id);
    if (!candidates.length) {
      const manualHint = needsManual.length ? ` (${needsManual.join(', ')} exige Login/CAPTCHA manual).` : '';
      return {
        ok: true,
        confirmed: needsManual.length === 0,
        message: `Nenhuma conta elegível parada para retomada automática${manualHint}`,
        state: st,
      };
    }
    const firstId = candidates[0];
    await executarRetornoFarmParaMini(firstId);
    candidates.slice(1).forEach((id, idx) => {
      setTimeout(() => {
        executarRetornoFarmParaMini(id).catch(() => {});
      }, (idx + 1) * 4000);
    });
    const manualHint = needsManual.length ? ` · Ignoradas (Login/CAPTCHA manual): ${needsManual.join(', ')}.` : '';
    return {
      ok: true,
      pending: true,
      queued: candidates,
      message: `Retomada escalonada enviada para ${candidates.map((x) => x.toUpperCase()).join(', ')} (4s entre contas) — aguarde 🟢 Farm confirmado.${manualHint}`,
      state: buildMobileState(),
    };
  }

  if (action === 'reload-account') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    const r = await dispatchGameCommandLocalOrMini(accId, 'reload');
    return {
      ...r,
      pending: !!r.ok,
      confirmed: false,
      message: r.ok ? `Recarga enviada para ${accId.toUpperCase()} — aguardando progresso real.` : r.error,
      state: buildMobileState(),
    };
  }

  if (action === 'disconnect-account') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    if (body?.confirmed !== true) {
      return { ok: false, statusCode: 400, error: 'Confirmação explícita necessária para desconectar a conta.' };
    }
    const acc = accounts.get(accId);
    if (acc?.connected) {
      desconectarConta(accId);
      persistirEstadoContasConfig();
      return { ok: true, confirmed: true, message: `${accId.toUpperCase()} desconectada.`, state: buildMobileState() };
    }
    if (!IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      const r = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/disconnect', 'POST', { accountId: accId });
      return { ok: !!r?.ok, confirmed: !!r?.ok, message: r?.ok ? `${accId.toUpperCase()} desconectada no Mini-PC.` : (r?.error || 'Falha'), state: buildMobileState() };
    }
    return { ok: false, error: `${accId.toUpperCase()} já está desconectada.`, state: buildMobileState() };
  }

  if (action === 'toggle-eco') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    const r = await dispatchGameCommandLocalOrMini(accId, 'toggle-game-eco', {});
    return { ...r, pending: !!r.ok, message: r.ok ? `Alternando Modo Eco/Ultra em ${accId.toUpperCase()}...` : r.error, state: buildMobileState() };
  }

  if (action === 'set-automation') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    const rawPatch = body?.patch && typeof body.patch === 'object' ? body.patch : {};
    const ALLOWED_AUTO = ['autoPotion', 'autoRevive', 'autoVoltarHunt', 'pvpAutoFila', 'autoBallAteCapturar', 'autoBallSemParar'];
    const patch = {};
    for (const k of ALLOWED_AUTO) {
      if (typeof rawPatch[k] === 'boolean') patch[k] = rawPatch[k];
    }
    if (!Object.keys(patch).length) return { ok: false, statusCode: 400, error: 'Nenhuma opção de automação válida informada.' };
    const r = await dispatchGameCommandLocalOrMini(accId, 'set-automation', patch);
    return { ...r, pending: !!r.ok, message: r.ok ? `Automação enviada para ${accId.toUpperCase()} — sincronizando confirmação do jogo.` : r.error, state: buildMobileState() };
  }

  if (action === 'claim-battle-pass') {
    const targets = body?.accountId ? (validAcc ? [accId] : []) : ACCOUNT_SLOTS.map((s) => s.id);
    if (!targets.length) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    const results = {};
    for (const id of targets) results[id] = await acionarPasseConta(id);
    broadcastRoutinesState();
    const okCount = Object.values(results).filter((x) => x?.ok).length;
    return {
      ok: okCount > 0,
      pending: okCount > 0,
      results,
      message: okCount > 0 ? `Pedido de resgate do Passe enviado para ${okCount} conta(s).` : 'Nenhuma conta elegível/conectada para resgatar Passe.',
      state: buildMobileState(),
    };
  }

  if (action === 'check-idlehub-vote') {
    const targets = body?.accountId ? (validAcc ? [accId] : []) : ACCOUNT_SLOTS.map((s) => s.id);
    if (!targets.length) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    for (const id of targets) await verificarVotoIdleHubConta(id);
    return { ok: true, pending: true, message: 'Verificação IdleHub solicitada.', state: buildMobileState() };
  }

  if (action === 'select-hunt') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    let slug = String(body?.slug || '').trim();
    if (slug === '__outland__' || slug === 'outland_1') {
      const catalog = huntsCatalogCache.length >= (remoteMiniEventXp?.huntsCatalog?.length || 0)
        ? huntsCatalogCache
        : (remoteMiniEventXp?.huntsCatalog || []);
      const isOutlandHunt = (s) => {
        if (!s) return false;
        const h = catalog.find((x) => x && x.slug === s);
        return h ? String(h.area || h.regiao || '').toLowerCase() === 'outland' : /^(outland|brave|tribal|ancient|war|furious|enigmatic|charged|magnetic|evil|freezing|psy|heavy)_/i.test(s);
      };
      const cfgHome = String(eventXpConfig.accounts?.[accId]?.homeHuntSlug || '').trim();
      const remHome = String(eventXpRememberedHome?.[accId] || '').trim();
      const catOut = catalog.find((h) => h && h.slug && String(h.area || h.regiao || '').toLowerCase() === 'outland');
      slug = (isOutlandHunt(cfgHome) ? cfgHome : '')
        || (isOutlandHunt(remHome) ? remHome : '')
        || (catOut ? String(catOut.slug) : 'brave_blastoise');
    }
    if (!slug || !/^[a-z0-9_-]{2,48}$/i.test(slug)) {
      return { ok: false, statusCode: 400, error: 'Zona/slug inválido.' };
    }
    const r = await dispatchGameCommandLocalOrMini(accId, 'select-hunt', { slug });
    return {
      ...r,
      pending: !!r.ok,
      confirmed: false,
      message: r.ok ? `Mudança de zona (${slug}) enviada para ${accId.toUpperCase()} — confirme na zona exibida em instantes.` : r.error,
      state: buildMobileState(),
    };
  }

  if (action === 'set-event-xp') {
    const sub = String(body?.subAction || 'toggle-enabled');
    const r = await handleEventXpAction({
      action: sub,
      accountId: body?.accountId || undefined,
      mode: body?.mode,
      config: body?.config,
    }, false);
    return { ok: r?.ok !== false, confirmed: r?.ok !== false, message: 'Configuração de Evento XP atualizada.', error: r?.error || null, state: buildMobileState() };
  }

  if (action === 'autosell-action') {
    const targetAcc = String(body?.accountId || 'c2').toLowerCase();
    if (!autosell.ehContaPermitidaAutoVenda(targetAcc)) {
      return { ok: false, statusCode: 400, error: 'Auto-Venda Outland é permitida apenas em C2 e C3.' };
    }
    const rawSub = String(body?.subAction || 'sync');
    if (!['toggle-enabled', 'sync', 'step', 'step-now'].includes(rawSub)) {
      return { ok: false, statusCode: 400, error: 'Ação de Auto-Venda inválida.' };
    }
    const sub = rawSub === 'step-now' ? 'step' : rawSub;
    const locAcc = accounts.get(targetAcc);
    if (!IS_MINI && !locAcc?.connected && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      const remRes = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/autosell', 'POST', { action: sub, accountId: targetAcc });
      if (remRes?.ok && remRes.accounts?.[targetAcc]) {
        const e = remRes.accounts[targetAcc];
        if (!remoteMiniRoutines) remoteMiniRoutines = {};
        if (!remoteMiniRoutines.autoSellSummary) remoteMiniRoutines.autoSellSummary = {};
        remoteMiniRoutines.autoSellSummary[targetAcc] = {
          enabled: !!e.rule?.enabled,
          usedSlots: Array.isArray(e.myListings) ? e.myListings.length : 0,
          eligibleCount: Array.isArray(e.eligible) ? e.eligible.length : 0,
          startPrice: e.rule?.startPrice || 50_000_000,
          floorPrice: e.rule?.floorPrice || 5_000_000,
        };
      }
      return {
        ok: !!remRes?.ok,
        confirmed: !!remRes?.ok && sub === 'toggle-enabled',
        pending: !!remRes?.ok && sub !== 'toggle-enabled',
        message: remRes?.ok ? `Auto-Venda ${targetAcc.toUpperCase()} (Mini-PC): ação "${sub}" enviada.` : (remRes?.error || 'Falha ao falar com Mini-PC.'),
        error: remRes?.error || null,
        state: buildMobileState(),
      };
    }
    const r = await handleAutoSellAction({ action: sub, accountId: targetAcc });
    return {
      ok: r?.ok !== false,
      confirmed: r?.ok !== false && sub === 'toggle-enabled',
      pending: r?.ok !== false && sub !== 'toggle-enabled',
      message: r?.ok !== false ? `Auto-Venda ${targetAcc.toUpperCase()}: ação "${sub}" enviada.` : (r?.error || 'Falha na Auto-Venda.'),
      error: r?.error || null,
      state: buildMobileState(),
    };
  }

  if (action === 'strategy-set-config') {
    const patch = body?.config && typeof body.config === 'object' ? body.config : {};
    strategyConfig = strategyPlanner.normalizarConfigEstrategia({
      goals: {
        ...strategyConfig.goals,
        ...(patch.goals || {}),
        zmove_tyra: { ...strategyConfig.goals.zmove_tyra, ...(patch.goals?.zmove_tyra || {}) },
        bicicletas: { ...strategyConfig.goals.bicicletas, ...(patch.goals?.bicicletas || {}) },
        xp_levels: {
          ...strategyConfig.goals.xp_levels,
          ...(patch.goals?.xp_levels || {}),
          targets: { ...strategyConfig.goals.xp_levels.targets, ...(patch.goals?.xp_levels?.targets || {}) },
        },
        shiny_farmers: { ...strategyConfig.goals.shiny_farmers, ...(patch.goals?.shiny_farmers || {}) },
        mega_tyra: { ...strategyConfig.goals.mega_tyra, ...(patch.goals?.mega_tyra || {}) },
      },
      outland: {
        ...strategyConfig.outland,
        ...(patch.outland || {}),
        accountMinFarmPct: { ...strategyConfig.outland.accountMinFarmPct, ...(patch.outland?.accountMinFarmPct || {}) },
      },
      buyRadar: {
        ...strategyConfig.buyRadar,
        ...(patch.buyRadar || {}),
      },
    });
    persistirEstadoContasConfig();
    broadcastStrategyState(true);
    return { ok: true, confirmed: true, message: 'Estratégia / Outland atualizada!', state: buildMobileState() };
  }

  if (action === 'market-sync-items') {
    const target = obterContaConectadaParaMercado('c1');
    if (!target) {
      if (!IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
        const remRes = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/mobile/action', 'POST', { action: 'market-sync-items' }, 8000);
        return { ok: !!remRes?.ok, pending: !!remRes?.ok, message: remRes?.ok ? (remRes.message || 'Sincronização de mercado enviada ao Mini-PC.') : (remRes?.error || 'Nenhuma conta conectada no Mini-PC para sincronizar mercado.'), error: remRes?.error || null, state: buildMobileState() };
      }
      return { ok: false, error: 'Nenhuma conta online com WebSocket pronto para consultar market.itens.' };
    }
    if (!IS_MINI && flipServiceInstance) flipServiceInstance.runtime.itemsSyncedAt = 0;
    target.view.webContents.send('game:command', 'flip-fetch-items', { minGapMs: 2500 });
    setTimeout(() => {
      if (target.view && !target.view.webContents.isDestroyed()) {
        target.view.webContents.send('game:command', 'strategy-fetch-item-offers', { itemId: strategyPlanner.ITEM_IDS.ZMOVE_FRAG, moeda: 'orb' });
      }
    }, 3200);
    setTimeout(() => {
      if (target.view && !target.view.webContents.isDestroyed()) {
        target.view.webContents.send('game:command', 'strategy-fetch-item-offers', { itemId: strategyPlanner.ITEM_IDS.ZMOVE_FRAG, moeda: 'gold' });
      }
    }, 6400);
    return { ok: true, pending: true, message: `Consultando market.itens + Z-Move via ${target.id.toUpperCase()}...`, state: buildMobileState() };
  }

  if (action === 'market-scan-shiny') {
    const target = obterContaConectadaParaMercado('c1');
    if (!target && !IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      const remRes = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/mobile/action', 'POST', { action: 'market-scan-shiny' }, 8000);
      return { ok: !!remRes?.ok, pending: !!remRes?.ok, message: remRes?.ok ? (remRes.message || 'Varredura Shiny iniciada no Mini-PC.') : (remRes?.error || 'Nenhuma conta conectada no Mini-PC.'), error: remRes?.error || null, state: buildMobileState() };
    }
    const r = iniciarScanShinyEstrategico({ allowMini: true });
    return { ...r, pending: !!r.ok, message: r.ok ? `Varrendo ${r.queued} espécies Shiny Farmers via ${(r.accountId || 'c1').toUpperCase()} (somente alerta)...` : r.error, state: buildMobileState() };
  }

  if (action === 'market-scan-radar') {
    const target = obterContaConectadaParaMercado('c1');
    if (!target) {
      if (!IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
        const remRes = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/mobile/action', 'POST', { action: 'market-scan-radar', busca: body?.busca, moeda: body?.moeda, soShiny: body?.soShiny }, 8000);
        return { ok: !!remRes?.ok, pending: !!remRes?.ok, message: remRes?.ok ? (remRes.message || 'Varredura da vitrine iniciada no Mini-PC.') : (remRes?.error || 'Nenhuma conta conectada no Mini-PC.'), error: remRes?.error || null, state: buildMobileState() };
      }
      return { ok: false, error: 'Nenhuma conta conectada para varrer a vitrine.' };
    }
    target.view.webContents.send('game:command', 'flip-fetch-listings', {
      busca: String(body?.busca || '').trim().slice(0, 40),
      moeda: body?.moeda === 'orb' ? 'orb' : 'gold',
      ordem: 'recentes',
      soShiny: !!body?.soShiny,
      soP5: false,
      pausarSeAberto: true,
      minGapMs: 3000,
    });
    return { ok: true, pending: true, message: `Varrendo vitrine via ${target.id.toUpperCase()}...`, state: buildMobileState() };
  }

  if (action === 'market-open-deal') {
    const deal = {
      anuncioId: Number(body?.anuncioId) || 0,
      nome: String(body?.nome || '').trim(),
      speciesId: Number(body?.speciesId) || 0,
      tipo: String(body?.tipo || 'pokemon').toLowerCase(),
      itemId: Number(body?.itemId) || 0,
      sourceAccountId: String(body?.accountId || 'c1').toLowerCase(),
    };
    if (!IS_MINI) {
      const r = await abrirAnuncioNoMercadoMain(deal);
      return { ...r, message: r?.ok ? (r.note || 'Anúncio aberto no Deck principal!') : (r?.error || 'Não foi possível abrir no Deck.'), state: buildMobileState() };
    }
    const target = obterContaConectadaParaMercado(deal.sourceAccountId);
    if (!target) return { ok: false, error: 'Nenhuma conta conectada no Mini-PC para abrir no Mercado.' };
    target.view.webContents.send('game:command', 'open-market-deal', deal);
    return { ok: true, pending: true, message: `Comando "Ver" enviado para ${target.id.toUpperCase()} no Mini-PC (use "Ver Tela" se quiser visualizar).`, state: buildMobileState() };
  }

  if (action === 'flip-buy') {
    if (body?.confirmed !== true) {
      return { ok: false, statusCode: 400, error: 'Compra bloqueada: confirmação explícita obrigatória.' };
    }
    if (IS_MINI || !flipServiceInstance) {
      return { ok: false, statusCode: 400, error: 'Compra direta Flip disponível quando acessado pelo PC Principal (com C1 no Deck).' };
    }
    const anuncioId = Number(body?.anuncioId) || 0;
    if (anuncioId <= 0) return { ok: false, statusCode: 400, error: 'Anúncio inválido.' };
    const r = flipServiceInstance.buyOpportunityManual(anuncioId);
    return {
      ...r,
      confirmed: false,
      pending: !!r?.ok,
      message: r?.ok ? `Pedido de compra #${anuncioId} enviado à C1 — aguardando confirmação do servidor.` : (r?.error || 'Falha ao enviar compra.'),
      state: buildMobileState(),
    };
  }

  if (action === 'clean-cache') {
    if (IS_MINI) {
      await limparCacheHttpParticoes();
      return { ok: true, confirmed: true, message: 'Cache HTTP limpo no Mini-PC (sessões preservadas).', state: buildMobileState() };
    }
    if (remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      const r = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/command', 'POST', { action: 'clean-cache' });
      return { ok: !!r?.ok, confirmed: !!r?.ok, message: r?.ok ? 'Cache HTTP limpo no Mini-PC.' : (r?.error || 'Falha'), state: buildMobileState() };
    }
    await limparCacheHttpParticoes();
    return { ok: true, confirmed: true, message: 'Cache HTTP limpo localmente.', state: buildMobileState() };
  }

  if (action === 'tower-set-config') {
    const patch = body?.config && typeof body.config === 'object' ? body.config : {};
    towerConfig = towerCounter.normalizarConfigTorre({ ...towerConfig, ...patch });
    persistirEstadoContasConfig();
    for (const s of ACCOUNT_SLOTS) {
      atualizarTimerRotacaoTorre(s.id);
      if (getTowerRuntime(s.id).inTower) avaliarEExecutarTrocaTorre(s.id, false);
    }
    if (!IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/mobile/action', 'POST', { action: 'tower-set-config', config: patch }, 6000).catch(() => {});
    }
    return {
      ok: true,
      confirmed: true,
      message: `Auto-Torre V3 ${towerConfig.enabled ? 'ATIVADA' : 'DESATIVADA'}.`,
      state: buildMobileState(),
    };
  }

  if (action === 'tower-fetch-info') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    const r = await dispatchGameCommandLocalOrMini(accId, 'tower-fetch-info', {});
    return {
      ...r,
      pending: !!r.ok,
      message: r.ok ? `Consultando Torre de ${accId.toUpperCase()}...` : r.error,
      state: buildMobileState(),
    };
  }

  if (action === 'tower-enter') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    if (body?.confirmed !== true) {
      return { ok: false, statusCode: 400, error: 'Confirmação explícita obrigatória para gastar Boss Tokens e entrar na Torre.' };
    }
    const alvo = Number(body?.alvo) || 30;
    if (![10, 20, 30, 40, 50, 60, 100].includes(alvo)) {
      return { ok: false, statusCode: 400, error: 'Andar alvo inválido (use 10, 20, 30, 40, 50, 60 ou 100).' };
    }
    if (body?.enableAutoTower !== false && !towerConfig.enabled) {
      towerConfig = towerCounter.normalizarConfigTorre({ ...towerConfig, enabled: true });
      persistirEstadoContasConfig();
      if (!IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
        await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/mobile/action', 'POST', { action: 'tower-set-config', config: { enabled: true } }, 6000).catch(() => {});
      }
    }
    const r = await dispatchGameCommandLocalOrMini(accId, 'tower-enter', { alvo, goCentroFirst: body?.goCentroFirst !== false });
    return {
      ...r,
      pending: !!r.ok,
      message: r.ok ? `Entrando na Torre (Andar ${alvo}) com ${accId.toUpperCase()}${towerConfig.enabled ? ' · Auto-Troca V3 ON' : ''}...` : r.error,
      state: buildMobileState(),
    };
  }

  if (action === 'tower-exit') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    if (body?.confirmed !== true) {
      return { ok: false, statusCode: 400, error: 'Confirmação explícita obrigatória para sair da Torre.' };
    }
    const r = await dispatchGameCommandLocalOrMini(accId, 'tower-exit', {});
    return {
      ...r,
      pending: !!r.ok,
      message: r.ok ? `Pedido de saída da Torre enviado para ${accId.toUpperCase()}.` : r.error,
      state: buildMobileState(),
    };
  }

  if (action === 'tower-swap-now') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    const acc = accounts.get(accId);
    if (!acc?.connected && !IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      const remRes = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/mobile/action', 'POST', { action: 'tower-swap-now', accountId: accId }, 6000);
      return { ok: !!remRes?.ok, pending: !!remRes?.ok, message: remRes?.message || 'Troca solicitada no Mini-PC.', error: remRes?.error || null, state: buildMobileState() };
    }
    const r = avaliarEExecutarTrocaTorre(accId, true);
    return {
      ok: !!r?.ok,
      confirmed: !!r?.swapped,
      message: r?.swapped ? `Troca executada na Torre (${accId.toUpperCase()})!` : (r?.error || 'Pokémon ativo já é a melhor opção agora.'),
      state: buildMobileState(),
    };
  }

  if (action === 'go-centro-heal') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    const r = await dispatchGameCommandLocalOrMini(accId, 'go-centro-heal', {});
    return {
      ...r,
      pending: !!r.ok,
      message: r.ok ? `Indo ao Centro Pokémon e curando equipe de ${accId.toUpperCase()}...` : r.error,
      state: buildMobileState(),
    };
  }

  if (action === 'twitch-toggle-auto') {
    routineSettings.autoRedeemTwitch = !routineSettings.autoRedeemTwitch;
    persistirEstadoContasConfig();
    broadcastBonusState();
    broadcastRoutinesState();
    return {
      ok: true,
      confirmed: true,
      message: `Auto-Resgate Twitch ${routineSettings.autoRedeemTwitch ? 'ATIVADO' : 'DESATIVADO'} neste host (${IS_MINI ? 'Mini-PC ultra-leve' : 'PC Principal'}).`,
      state: buildMobileState(),
    };
  }

  if (action === 'twitch-check') {
    await checarSaldosTwitchMain();
    return {
      ok: !twitchState.error,
      confirmed: !twitchState.error,
      message: twitchState.error || 'Saldos de pontos da Twitch atualizados via GraphQL (0 MB RAM)!',
      error: twitchState.error || null,
      state: buildMobileState(),
    };
  }

  if (action === 'twitch-redeem') {
    const target = body?.accountId && validAcc ? accId : null;
    const r = await resgatarTwitchMain(target);
    return {
      ok: !!r?.ok,
      confirmed: !!r?.ok,
      message: r?.ok ? 'Resgate de bônus Twitch finalizado!' : (r?.error || 'Falha no resgate Twitch.'),
      error: r?.error || null,
      state: buildMobileState(),
    };
  }

  if (action === 'peek-snapshot') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    const acc = accounts.get(accId);
    if (acc?.connected && acc.view && !acc.view.webContents.isDestroyed()) {
      const snap = await capturarSnapshotConta(accId);
      return snap;
    }
    if (!IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      return lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, `/api/snapshot?accountId=${encodeURIComponent(accId)}`, 'GET', null, 8000);
    }
    return { ok: false, error: `${accId.toUpperCase()} está offline.` };
  }

  return { ok: false, statusCode: 400, error: `Ação móvel desconhecida: ${action}` };
}

function iniciarVerificacaoLocalMini(accountId, baselineProgressAt = 0) {
  limparTimersTransferenciaConta(accountId);
  const code = String(accountId || '').toUpperCase();
  const startedAt = Date.now();
  miniTransferVerifyByAccount[accountId] = {
    accountId,
    target: 'mini-pc',
    startedAt,
    baselineProgressAt: Number(baselineProgressAt) || 0,
    verifiedAt: 0,
    checksDone: 0,
    status: 'pendente',
    phase: 'verificando',
    detail: `Confirmando ${code} no Mini-PC com progresso real (XP/Gold/batalha)...`,
  };
  broadcastRoutinesState();

  const delays = [4000, 12000, 24000, 42000, 68000];
  miniTransferTimersByAccount[accountId] = delays.map((ms, idx) => setTimeout(() => {
    const entry = miniTransferVerifyByAccount[accountId];
    if (!entry || entry.status === 'concluido' || entry.status === 'falha') return;
    entry.checksDone = idx + 1;
    const acc = accounts.get(accountId);
    const connected = !!acc?.connected && !!acc?.view && !acc.view.webContents.isDestroyed();
    const rt = getRoutineRuntime(accountId);
    const h = avaliarSaudeSnapshotConta({ id: accountId }, acc, connected, rt);
    const lastProg = Number(acc?.telemetry?.lastProgressAt || 0);
    const isLast = idx === delays.length - 1;

    if (!connected) {
      if (isLast) {
        entry.status = 'falha';
        entry.phase = 'disconnected';
        entry.detail = `${code} não permaneceu conectada no Mini-PC.`;
        limparTimersTransferenciaConta(accountId);
      }
      broadcastRoutinesState();
      return;
    }
    if ((h?.state === 'need_login' && !acc?.telemetry?.loadingBoot) || h?.state === 'captcha_required') {
      entry.status = 'falha';
      entry.phase = h.state;
      entry.detail = `${code} parou no Mini-PC (${h.badge}): ${h.detail}`;
      limparTimersTransferenciaConta(accountId);
      broadcastRoutinesState();
      return;
    }
    const progressed = !!acc?.telemetry?.wsReady
      && lastProg > entry.startedAt
      && lastProg > entry.baselineProgressAt
      && (Date.now() - lastProg) <= mobileStatus.PROGRESS_FRESH_MS;
    if (progressed) {
      entry.status = 'concluido';
      entry.phase = 'confirmed';
      entry.verifiedAt = Date.now();
      entry.detail = `Farm confirmado: progresso real (${acc?.telemetry?.lastProgressKind || 'jogo'}) observado em ${rt.nick || code} no Mini-PC.`;
      limparTimersTransferenciaConta(accountId);
      broadcastRoutinesState();
      return;
    }
    // Se em 12s ou 24s o WS ainda não abriu (ex: aba do celular fechou alguns segundos depois ou 4001 bateu de novo),
    // tenta retomada suave (clicar "Jogar aqui") se #sessao-tomada estiver na tela, ou escala para hard reload
    if ((idx === 1 || idx === 2) && !acc?.telemetry?.wsReady && !acc?.telemetry?.loadingBoot) {
      if (acc?.telemetry?.sessionTaken) {
        recarregarSessaoParaMini(acc, { hard: false });
        entry.detail = `Tentativa ${idx + 1}: clicando "Jogar aqui" em ${code} no Mini-PC (certifique-se de ter fechado a aba do PokeIdle no celular)...`;
        broadcastRoutinesState();
        return;
      }
      if (!entry.hardReloaded) {
        entry.hardReloaded = true;
        recarregarSessaoParaMini(acc, { hard: true });
        entry.detail = `Tentativa ${idx + 1}: recarregando sessão completa de ${code} no Mini-PC...`;
        broadcastRoutinesState();
        return;
      }
    }
    // Se em 24s o WS parece aberto, NÃO está no Centro Pokémon, mas não gerou 1 único XP/Gold/abate -> faz 1 hard reload p/ destravar socket zumbi
    if (idx === 2 && acc?.telemetry?.wsReady && !rt.noCentro && !entry.hardReloaded) {
      entry.hardReloaded = true;
      recarregarSessaoParaMini(acc, { hard: true });
      entry.detail = `Sem progresso após 24s em ${rt.nick || code} — recarregando sessão limpa no Mini-PC...`;
      broadcastRoutinesState();
      return;
    }
    if (isLast) {
      entry.status = !acc?.telemetry?.wsReady ? 'falha' : 'atencao';
      if (!acc?.telemetry?.wsReady) {
        if (acc?.telemetry?.sessionTaken || h?.state === 'session_taken') {
          entry.phase = 'session_taken';
          entry.detail = `Sessão tomada novamente (4001) — a aba do PokeIdle ainda está aberta no celular ou em outro aparelho. Feche a aba do jogo primeiro e tente novamente.`;
        } else if (acc?.telemetry?.ipLimitReached || h?.state === 'ip_limit') {
          entry.phase = 'ip_limit';
          entry.detail = `Limite de contas online no mesmo IP atingido — feche outra aba na mesma rede e tente novamente.`;
        } else {
          entry.phase = 'ws_offline';
          entry.detail = `${code} não manteve WebSocket no Mini-PC — verifique se fechou a aba do jogo no celular (ou abra Ver Tela) e tente novamente.`;
        }
      } else {
        entry.phase = rt.noCentro ? 'no_centro' : 'awaiting_progress';
        entry.detail = rt.noCentro
          ? `${rt.nick || code} está conectada no Centro Pokémon (sem caçar) — toque em "Ir p/ Melhor XP" ou "Ir p/ Outland".`
          : `Jogo conectado em ${rt.nick || code}, mas sem progresso real (XP/Gold/abate) em 68s.`;
      }
      limparTimersTransferenciaConta(accountId);
      broadcastRoutinesState();
      return;
    }
    if (acc?.telemetry?.wsReady) {
      entry.detail = rt.noCentro
        ? `Conectada em ${rt.nick || code} (Centro Pokémon) — volte para a hunt para gerar progresso real...`
        : `Jogo conectado em ${rt.nick || code} — aguardando progresso real (XP/Gold/abate)...`;
    } else if (acc?.telemetry?.loadingBoot) {
      entry.detail = `Carregando jogo e catálogos de ${code} no Mini-PC...`;
    }
    broadcastRoutinesState();
  }, ms));
}

function iniciarVerificacaoPosTransferencia(accountId, endpoint, token, baselineProgressAt = 0) {
  limparTimersTransferenciaConta(accountId);
  const code = String(accountId || '').toUpperCase();
  const startedAt = Date.now();
  miniTransferVerifyByAccount[accountId] = {
    accountId,
    target: 'mini-pc',
    startedAt,
    baselineProgressAt: Number(baselineProgressAt) || 0,
    verifiedAt: 0,
    checksDone: 0,
    status: 'pendente',
    phase: 'verificando',
    detail: `Confirmando ${code} no Mini-PC (aguardando progresso real: XP/Gold/batalha)...`,
  };
  broadcastRoutinesState();

  const delays = [4000, 12000, 24000, 42000, 68000];
  miniTransferTimersByAccount[accountId] = delays.map((ms, idx) => setTimeout(async () => {
    const entry = miniTransferVerifyByAccount[accountId];
    if (!entry || entry.status === 'concluido' || entry.status === 'falha') return;
    // Se usuário puxou a conta de volta neste meio tempo, encerra a verificação
    const loc = accounts.get(accountId);
    if (loc?.connected) {
      limparTimersTransferenciaConta(accountId);
      delete miniTransferVerifyByAccount[accountId];
      broadcastRoutinesState();
      return;
    }

    entry.checksDone = idx + 1;
    const r = await lanBridge.callLanApi(endpoint, token, '/api/routines', 'GET').catch(() => null);
    if (r?.ok) {
      remoteMiniRoutines = r;
      remoteMiniOnline = true;
      remoteMiniLastSyncAt = Date.now();
      avaliarAlertasSaudeMiniPc(r);
    }

    const rem = Array.isArray(r?.accounts) ? r.accounts.find((a) => a.id === accountId) : null;
    const h = rem?.health || null;
    const lastProg = Number(rem?.lastProgressAt ?? h?.lastProgressAt ?? 0);
    const isLast = idx === delays.length - 1;

    if (!r?.ok) {
      if (isLast) {
        entry.status = 'falha';
        entry.phase = 'lan_offline';
        entry.detail = `Não foi possível confirmar ${code} no Mini-PC (LAN sem resposta).`;
        limparTimersTransferenciaConta(accountId);
        notificarAlertaMiniPc(accountId, 'lan_offline', `🚨 Falha ao confirmar ${code} no Mini-PC`, entry.detail, false);
      }
      broadcastRoutinesState();
      return;
    }

    if (!rem?.connected) {
      if (isLast) {
        entry.status = 'falha';
        entry.phase = 'disconnected';
        entry.detail = `${code} não permaneceu conectada no Mini-PC.`;
        limparTimersTransferenciaConta(accountId);
        notificarAlertaMiniPc(accountId, 'disconnected', `🚨 ${code} desconectada no Mini-PC`, entry.detail, false);
      }
      broadcastRoutinesState();
      return;
    }

    if (h?.state === 'need_login' || h?.state === 'captcha_required') {
      entry.status = 'falha';
      entry.phase = h.state;
      entry.detail = `${code} parou no Mini-PC (${h.badge}): ${h.detail}`;
      limparTimersTransferenciaConta(accountId);
      notificarAlertaMiniPc(accountId, h.state, `🚨 ${code} NÃO entrou no farm (${h.badge})`, entry.detail, true);
      broadcastRoutinesState();
      return;
    }

    const progressedAfterTransfer = !!rem?.wsReady
      && lastProg > entry.startedAt
      && lastProg > entry.baselineProgressAt
      && (Date.now() - lastProg) <= mobileStatus.PROGRESS_FRESH_MS;

    if (progressedAfterTransfer) {
      const pvpWarn = accountId === 'c1' && rem.pvpAutoFila === false ? ' · ⚠️ Fila PvP OFF' : '';
      const kindTxt = rem.lastProgressKind ? ` (${rem.lastProgressKind})` : '';
      entry.status = 'concluido';
      entry.phase = 'confirmed';
      entry.verifiedAt = Date.now();
      entry.detail = `Farm confirmado: progresso real${kindTxt} em ${rem.nick || code} no Mini-PC (${rem.zoneDisplay || h?.detail || 'ativo'}${pvpWarn}).`;
      limparTimersTransferenciaConta(accountId);
      if (accountId === 'c1' && rem.pvpAutoFila === false) {
        notificarAlertaMiniPc(accountId, 'pvp_auto_off', '⚠️ C1 no Mini-PC com Fila PvP OFF', 'Farm ativo, mas Fila Automática PvP está desligada.', false);
      }
      broadcastRoutinesState();
      return;
    }

    if ((idx === 1 || idx === 2) && !rem?.wsReady && !rem?.loadingBoot) {
      const forceHard = idx === 2 && !rem?.sessionTaken;
      await lanBridge.callLanApi(endpoint, token, '/api/command', 'POST', { action: 'reclaim-session', accountId, forceHard }).catch(() => {});
      entry.detail = rem?.sessionTaken
        ? `Tentativa ${idx + 1}: clicando "Jogar aqui" em ${code} no Mini-PC (feche a aba do PokeIdle no celular)...`
        : `Tentativa ${idx + 1}: reconectando sessão de ${code} no Mini-PC...`;
      broadcastRoutinesState();
      return;
    }

    if (h?.state === 'healthy' || h?.state === 'pvp_auto_off') {
      entry.detail = rem?.noCentro
        ? `Conectada em ${rem.nick || code} (Centro Pokémon) — volte para a hunt em Controle...`
        : `Jogo aberto em ${rem.nick || code} — aguardando progresso real (XP/Gold/abate)...`;
      if (isLast) {
        entry.status = 'atencao';
        entry.phase = rem?.noCentro ? 'no_centro' : 'awaiting_progress';
        entry.detail = rem?.noCentro
          ? `${rem.nick || code} está no Centro Pokémon (sem caçar) — toque em Ir p/ Melhor XP ou Ir p/ Outland.`
          : `WebSocket ativo em ${rem.nick || code}, mas sem progresso real (XP/Gold/abate) após 68s.`;
        limparTimersTransferenciaConta(accountId);
        broadcastRoutinesState();
        return;
      }
      broadcastRoutinesState();
      return;
    }

    if (h?.state === 'ws_offline' || h?.state === 'session_taken' || h?.state === 'ip_limit' || isLast) {
      entry.status = 'falha';
      entry.phase = h?.state || 'timeout';
      entry.detail = h?.detail || `Timeout (68s): ${code} no Mini-PC ainda não abriu WebSocket — verifique Print/Login!`;
      limparTimersTransferenciaConta(accountId);
      notificarAlertaMiniPc(accountId, entry.phase, `🚨 ${code} sem WebSocket no Mini-PC`, entry.detail, true);
      broadcastRoutinesState();
      return;
    }

    broadcastRoutinesState();
  }, ms));
}

async function executarTransferenciaParaMini(accountId, endpoint, token, opts = {}) {
  const forceReload = !!opts.forceReload;
  if (!accounts.has(accountId)) return { ok: false, statusCode: 400, error: 'Conta inválida' };
  const existing = miniTransferVerifyByAccount[accountId];
  if (mobileReturnInFlightByAccount.has(accountId) || (existing?.status === 'pendente' && (Date.now() - (existing.startedAt || 0)) < mobileStatus.TRANSFER_STALE_MS)) {
    return {
      ok: true,
      duplicate: true,
      message: 'Solicitação já está em andamento para esta conta.',
      verification: existing || null,
      local: { activeAccountId, accounts: getAccountsSnapshot() },
    };
  }

  mobileReturnInFlightByAccount.add(accountId);
  try {
    const ping = await lanBridge.callLanApi(endpoint, token, '/api/state', 'GET');
    if (!ping?.ok) {
      miniTransferVerifyByAccount[accountId] = {
        accountId,
        target: 'mini-pc',
        startedAt: Date.now(),
        status: 'falha',
        phase: 'lan_offline',
        detail: ping?.error || 'Mini-PC inacessível na rede LAN.',
      };
      broadcastRoutinesState();
      return { ok: false, statusCode: 502, error: ping?.error || 'Mini-PC inacessível na rede LAN', verification: miniTransferVerifyByAccount[accountId] };
    }

    remoteMiniConfig = { endpoint: String(endpoint || ''), token: String(token || '') };
    const remBefore = Array.isArray(remoteMiniRoutines?.accounts)
      ? remoteMiniRoutines.accounts.find((a) => a.id === accountId)
      : null;
    const baselineProgressAt = Number(remBefore?.lastProgressAt ?? remBefore?.health?.lastProgressAt ?? 0);
    const locAcc = accounts.get(accountId);
    const wasLocalConnected = !!locAcc?.connected && !!locAcc?.view && !locAcc.view.webContents.isDestroyed();

    if (wasLocalConnected) {
      desconectarConta(accountId);
      persistirEstadoContasConfig();
      if (autosell.ehContaPermitidaAutoVenda(accountId)) {
        await lanBridge.callLanApi(endpoint, token, '/api/autosell', 'POST', {
          action: 'merge-state',
          accounts: { [accountId]: getAutoSellEntry(accountId) },
        }).catch(() => {});
      }
      if (eventXpFarm.ALT_ACCOUNT_IDS.includes(accountId)) {
        await syncEventXpWithMiniLan(endpoint, token);
      }
    }

    let r;
    const remPingAcc = Array.isArray(ping?.accounts) ? ping.accounts.find((a) => a.id === accountId) : null;
    const remAlreadyConnected = !!remPingAcc?.connected;
    if (!wasLocalConnected && remAlreadyConnected) {
      if (forceReload) {
        r = await lanBridge.callLanApi(endpoint, token, '/api/command', 'POST', { action: 'reclaim-session', accountId });
      } else {
        await lanBridge.callLanApi(endpoint, token, '/api/command', 'POST', { action: 'video-headless', accountId }).catch(() => {});
        const remHealth = remPingAcc?.health?.state || '';
        const remLastProg = Number(remPingAcc?.telemetry?.lastProgressAt || remBefore?.lastProgressAt || 0);
        const staleOnMini = !remLastProg || (Date.now() - remLastProg) > mobileStatus.PROGRESS_FRESH_MS;
        if (staleOnMini || !remPingAcc?.telemetry?.wsReady || remHealth === 'ws_offline' || remHealth === 'stalled' || remHealth === 'need_login' || remHealth === 'session_taken' || remHealth === 'ip_limit') {
          r = await lanBridge.callLanApi(endpoint, token, '/api/command', 'POST', { action: 'reclaim-session', accountId });
        } else {
          r = { ok: true, reloaded: false, alreadyConnected: true };
        }
      }
    } else {
      r = await lanBridge.callLanApi(endpoint, token, '/api/connect', 'POST', {
        accountId,
        videoMode: 'headless',
        muted: true,
        makeActive: false,
      });
    }

    if (r?.ok) {
      iniciarVerificacaoPosTransferencia(accountId, endpoint, token, baselineProgressAt);
    } else {
      miniTransferVerifyByAccount[accountId] = {
        accountId,
        target: 'mini-pc',
        startedAt: Date.now(),
        baselineProgressAt,
        status: 'falha',
        phase: 'connect_error',
        detail: r?.error || 'Falha ao iniciar conta no Mini-PC.',
      };
      broadcastRoutinesState();
    }
    return {
      ok: !!r?.ok,
      error: r?.error,
      remote: r,
      verification: miniTransferVerifyByAccount[accountId] || null,
      local: { activeAccountId, accounts: getAccountsSnapshot() },
    };
  } finally {
    mobileReturnInFlightByAccount.delete(accountId);
  }
}

async function executarRetornoFarmParaMini(accountId) {
  if (!accounts.has(accountId)) return { ok: false, statusCode: 400, error: 'Conta inválida' };
  if (!IS_MINI) {
    if (!remoteMiniConfig.endpoint || !remoteMiniConfig.token) {
      return { ok: false, statusCode: 400, error: 'Mini-PC não configurado no PC Principal (configure IP e Token na aba Mini-PC).' };
    }
    const r = await executarTransferenciaParaMini(accountId, remoteMiniConfig.endpoint, remoteMiniConfig.token, { forceReload: true });
    return { ...r, state: buildMobileState() };
  }

  const existing = miniTransferVerifyByAccount[accountId];
  if (mobileReturnInFlightByAccount.has(accountId) || (existing?.status === 'pendente' && (Date.now() - (existing.startedAt || 0)) < mobileStatus.TRANSFER_STALE_MS)) {
    return {
      ok: true,
      duplicate: true,
      message: 'Solicitação já está em andamento para esta conta.',
      verification: existing || null,
      state: buildMobileState(),
    };
  }

  mobileReturnInFlightByAccount.add(accountId);
  try {
    const acc = accounts.get(accountId);
    const baselineProgressAt = Number(acc?.telemetry?.lastProgressAt || 0);
    const connected = !!acc?.connected && !!acc?.view && !acc.view.webContents.isDestroyed();
    if (!connected) {
      await conectarConta(accountId, { makeActive: false, videoMode: 'headless', muted: true });
      persistirEstadoContasConfig();
    } else {
      // Sempre força retomada limpa da sessão no Mini-PC (ex.: usuário acabou de jogar em outra aba do celular e fechou a aba)
      recarregarSessaoParaMini(acc);
      persistirEstadoContasConfig();
    }
    iniciarVerificacaoLocalMini(accountId, baselineProgressAt);
    return {
      ok: true,
      verification: miniTransferVerifyByAccount[accountId] || null,
      state: buildMobileState(),
    };
  } catch (e) {
    miniTransferVerifyByAccount[accountId] = {
      accountId,
      target: 'mini-pc',
      startedAt: Date.now(),
      status: 'falha',
      phase: 'connect_error',
      detail: e?.message || 'Falha ao retomar conta no Mini-PC.',
    };
    broadcastRoutinesState();
    return { ok: false, statusCode: 500, error: miniTransferVerifyByAccount[accountId].detail, state: buildMobileState() };
  } finally {
    mobileReturnInFlightByAccount.delete(accountId);
  }
}

ipcMain.handle('hub:lan-transfer', async (_ev, { direction, accountId, endpoint, token }) => {
  if (!accounts.has(accountId)) return { ok: false, error: 'Conta inválida' };
  if (direction === 'to-mini') {
    return executarTransferenciaParaMini(accountId, endpoint, token);
  }
  const ping = await lanBridge.callLanApi(endpoint, token, '/api/state', 'GET');
  if (!ping?.ok) {
    return { ok: false, error: ping?.error || 'Mini-PC inacessível na rede LAN' };
  }
  remoteMiniConfig = { endpoint: String(endpoint || ''), token: String(token || '') };

  if (direction === 'to-local') {
    limparTimersTransferenciaConta(accountId);
    delete miniTransferVerifyByAccount[accountId];
    if (autosell.ehContaPermitidaAutoVenda(accountId)) {
      const remAs = await lanBridge.callLanApi(endpoint, token, `/api/autosell?accountId=${encodeURIComponent(accountId)}`, 'GET').catch(() => null);
      if (remAs?.ok && remAs.accounts?.[accountId]) {
        autoSellByAccount[accountId] = autosell.mesclarContaAutoVenda(
          accountId,
          getAutoSellEntry(accountId),
          remAs.accounts[accountId],
          Date.now()
        );
        persistAutoSellToDisk();
        broadcastAutoSellState();
      }
    }
    const r = await lanBridge.callLanApi(endpoint, token, '/api/disconnect', 'POST', { accountId });
    if (!r?.ok) {
      return { ok: false, error: r?.error || 'Falha ao desconectar conta no Mini-PC' };
    }
    await conectarConta(accountId, { makeActive: true, videoMode: 'normal', muted: false });
    persistirEstadoContasConfig();
    broadcastRoutinesState();
    return { ok: true, remote: r, local: { activeAccountId, accounts: getAccountsSnapshot() } };
  }

  return { ok: false, error: 'Direção inválida' };
});

ipcMain.handle('hub:load-config', () => {
  const cfg = lerConfigSalva();
  if (!cfg || typeof cfg !== 'object') return cfg;
  const { pvpAgentApiKeys: _omitKeys, ...safeCfg } = cfg;
  return { ...safeCfg, autoSellByAccount: buildAutoSellSerializableMap() };
});
ipcMain.handle('hub:save-config', (_ev, dados) => {
  const safeData = dados && typeof dados === 'object' ? { ...dados } : {};
  safeData.autoSellByAccount = buildAutoSellSerializableMap();
  safeData.routineSettings = routineSettings;
  safeData.towerConfig = towerConfig;
  safeData.aoeGoalConfig = aoeGoalConfig;
  safeData.strategyConfig = strategyConfig;
  safeData.eventXpConfig = eventXpConfig;
  safeData.eventXpRememberedHome = eventXpRememberedHome;
  safeData.huntsCatalogCache = huntsCatalogCache;
  safeData.houseSellerConfig = houseSellerConfig;
  safeData.houseSellerState = {
    readyQueue: houseSellerState.readyQueue || {},
    trackedListings: houseSellerState.trackedListings || {},
    log: Array.isArray(houseSellerState.log) ? houseSellerState.log.slice(0, 25) : [],
  };
  if (pvpAgentInstance) {
    safeData.pvpAgentConfig = pvpAgentInstance.config;
    safeData.pvpAgentApiKeys = pvpAgentInstance.apiKeys;
  } else {
    const curSaved = lerConfigSalva();
    if (curSaved?.pvpAgentConfig) safeData.pvpAgentConfig = curSaved.pvpAgentConfig;
    if (curSaved?.pvpAgentApiKeys) safeData.pvpAgentApiKeys = curSaved.pvpAgentApiKeys;
  }
  safeData.overlayPrefs = overlayPrefs;
  safeData.redeemLedger = redeemLedger;
  safeData.lowPowerMode = lowPowerMode;
  return gravarConfigSalva(safeData);
});
ipcMain.handle('hub:autosell-get-state', () => getAllAutoSellSnapshot());
ipcMain.handle('hub:autosell-action', (_ev, payload) => handleAutoSellAction(payload));
ipcMain.handle('hub:load-pokedex', () => getPokedexMap());
ipcMain.handle('hub:load-flip-catalog', () => getFlipCatalogData());
ipcMain.handle('hub:open-devtools', () => {
  const cur = getAccount(activeAccountId);
  if (cur?.view && !cur.view.webContents.isDestroyed()) {
    cur.view.webContents.openDevTools({ mode: 'detach' });
  }
});

ipcMain.on('hub:notify-deal', (_ev, { title, body, deal, accountId }) => {
  try {
    if (Notification.isSupported()) {
      const n = new Notification({ title: String(title || 'PokeIdle Hub'), body: String(body || '') });
      if (deal || accountId) {
        n.on('click', () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          }
          const alvoId = accountId || activeAccountId;
          if (deal) {
            abrirAnuncioNoMercadoMain({ ...deal, sourceAccountId: alvoId }).catch(() => {});
          } else {
            const acc = getAccount(alvoId);
            if (acc) {
              kickVisibleSlot = null;
              activeAccountId = acc.id;
              if (acc.videoMode === 'headless') acc.videoMode = 'normal';
              sincronizarVisibilidadeContas();
              broadcastAccountsState();
            }
          }
        });
      }
      n.show();
    }
  } catch {}
});

app.whenReady().then(async () => {
  app.userAgentFallback = limparUserAgent(app.userAgentFallback);
  const cfg = lerConfigSalva();
  hydrateAutoSellFromConfig(cfg);
  if (typeof cfg?.autoReloadOnUpdate === 'boolean') autoReloadEnabled = cfg.autoReloadOnUpdate;
  if (typeof cfg?.huntExtEnabled === 'boolean') huntExtEnabled = cfg.huntExtEnabled;
  else if (IS_MINI) huntExtEnabled = false;
  if (typeof cfg?.rotomExtEnabled === 'boolean') rotomExtEnabled = cfg.rotomExtEnabled;
  else if (IS_MINI) rotomExtEnabled = false;
  if (typeof cfg?.radarExtEnabled === 'boolean') radarExtEnabled = cfg.radarExtEnabled;
  else if (IS_MINI) radarExtEnabled = false;
  if (typeof cfg?.ultraLightEnabled === 'boolean') ultraLightEnabled = cfg.ultraLightEnabled;
  else if (IS_MINI) ultraLightEnabled = true;
  if (typeof cfg?.lowPowerMode === 'boolean' && !IS_MINI) lowPowerMode = cfg.lowPowerMode;
  if (cfg?.routineSettings && typeof cfg.routineSettings === 'object') {
    routineSettings = {
      ...routineSettings,
      ...cfg.routineSettings,
      autoRedeemTwitch: typeof cfg.routineSettings.autoRedeemTwitch === 'boolean'
        ? cfg.routineSettings.autoRedeemTwitch
        : !IS_MINI,
      autoRedeemKickC1: !IS_MINI && !!cfg.routineSettings.autoRedeemKickC1,
      bonusPrefs: twitchKick.normalizarBonusPrefs(cfg.routineSettings.bonusPrefs),
      kickManualChannels: Array.isArray(cfg.routineSettings.kickManualChannels)
        ? [String(cfg.routineSettings.kickManualChannels[0] || ''), String(cfg.routineSettings.kickManualChannels[1] || '')]
        : ['', ''],
    };
  }
  carregarHuntCatalogCacheDisco();
  if (cfg?.towerConfig && typeof cfg.towerConfig === 'object') {
    towerConfig = towerCounter.normalizarConfigTorre(cfg.towerConfig);
  }
  if (cfg?.aoeGoalConfig && typeof cfg.aoeGoalConfig === 'object') {
    aoeGoalConfig = aoeGoal.normalizarConfigMetaAoe(cfg.aoeGoalConfig);
  }
  if (cfg?.strategyConfig && typeof cfg.strategyConfig === 'object') {
    strategyConfig = strategyPlanner.normalizarConfigEstrategia(cfg.strategyConfig);
  }
  if (cfg?.eventXpConfig && typeof cfg.eventXpConfig === 'object') {
    eventXpConfig = eventXpFarm.normalizarConfigEventoXp(cfg.eventXpConfig);
  }
  if (cfg?.eventXpRememberedHome && typeof cfg.eventXpRememberedHome === 'object') {
    for (const id of eventXpFarm.ALT_ACCOUNT_IDS) {
      if (cfg.eventXpRememberedHome[id]) {
        eventXpRememberedHome[id] = String(cfg.eventXpRememberedHome[id]);
        getEventXpRuntime(id).rememberedHomeSlug = eventXpRememberedHome[id];
      }
    }
  }
  if (Array.isArray(cfg?.huntsCatalogCache) && cfg.huntsCatalogCache.length) {
    huntsCatalogCache = cfg.huntsCatalogCache;
  }
  if (cfg?.houseSellerConfig && typeof cfg.houseSellerConfig === 'object') {
    houseSellerConfig = houseSeller.normalizarConfigCasaVenda(cfg.houseSellerConfig);
  }
  if (cfg?.flipConfig && typeof cfg.flipConfig === 'object') {
    flipConfig = flipPlanner.normalizarConfigFlip(cfg.flipConfig);
  }
  if (!IS_MINI) {
    getFlipService().setConfig(flipConfig);
  }
  if (!IS_MINI) {
    const ag = getPvpAgentService();
    if (cfg?.pvpAgentConfig && typeof cfg.pvpAgentConfig === 'object') {
      ag.setConfig(cfg.pvpAgentConfig, cfg.pvpAgentApiKeys || null);
    } else if (cfg?.pvpAgentApiKeys && typeof cfg.pvpAgentApiKeys === 'object') {
      ag.setConfig({}, cfg.pvpAgentApiKeys);
    }
    if (!IS_SMOKE) {
      ag.refreshTop200(false).catch(() => {});
    }
  }
  if (cfg?.houseSellerState && typeof cfg.houseSellerState === 'object') {
    houseSellerState = {
      ...houseSeller.createEmptyHouseSellerState(),
      readyQueue: cfg.houseSellerState.readyQueue && typeof cfg.houseSellerState.readyQueue === 'object' ? { ...cfg.houseSellerState.readyQueue } : {},
      trackedListings: cfg.houseSellerState.trackedListings && typeof cfg.houseSellerState.trackedListings === 'object' ? { ...cfg.houseSellerState.trackedListings } : {},
      log: Array.isArray(cfg.houseSellerState.log) ? cfg.houseSellerState.log.slice(0, 30) : [],
    };
  }
  if (cfg?.overlayPrefs && typeof cfg.overlayPrefs === 'object') {
    overlayPrefs = { ...overlayPrefs, ...cfg.overlayPrefs };
  }
  if (cfg?.redeemLedger && typeof cfg.redeemLedger === 'object') {
    redeemLedger = { ...cfg.redeemLedger };
  }

  if (typeof cfg?.lanToken === 'string' && cfg.lanToken.length >= 8) lanToken = cfg.lanToken;
  else lanToken = lanBridge.generateToken();
  if (typeof cfg?.lanPort === 'number') lanPort = cfg.lanPort;
  if (IS_MINI) lanEnabled = true;
  else if (typeof cfg?.lanEnabled === 'boolean') lanEnabled = cfg.lanEnabled;

  if (typeof cfg?.miniEndpoint === 'string' && cfg.miniEndpoint.trim() && typeof cfg?.miniToken === 'string' && cfg.miniToken.trim()) {
    remoteMiniConfig = { endpoint: cfg.miniEndpoint.trim(), token: cfg.miniToken.trim() };
  }

  // Restaura modos de vídeo salvos por conta (no modo --mini todas iniciam seguras em Sem Vídeo)
  if (cfg?.accountVideoModes && typeof cfg.accountVideoModes === 'object') {
    for (const [id, mode] of Object.entries(cfg.accountVideoModes)) {
      const acc = accounts.get(id);
      if (acc && (mode === 'normal' || mode === 'headless')) {
        acc.videoMode = IS_MINI ? 'headless' : mode;
        if (acc.videoMode === 'headless') acc.muted = true;
      }
    }
  }

  if (lanEnabled) {
    await iniciarOuPararLanServer(true, IS_SMOKE ? 0 : lanPort);
    persistirEstadoContasConfig();
    if (IS_MINI && !IS_SMOKE) {
      if (lanServerInfo.ok) {
        const mob = getMobileAccessInfo(true);
        const ip = lanServerInfo.ips?.[0] || '127.0.0.1';
        const remoteTag = mob.remoteUrl ? ` | Externo Fixo (Tailscale): ${mob.remoteUrl}` : '';
        console.log(`[PokeIdle Mini] LAN/Mobile ativo: http://${ip}:${lanServerInfo.port}/mobile${remoteTag} | Token: ${lanToken.slice(0, 4)}***`);
      } else {
        console.error(`[PokeIdle Mini] ERRO ao iniciar servidor LAN/Mobile na porta ${lanPort}: ${lanServerInfo.error || 'falha desconhecida'}`);
      }
    }
  }

  mainWindow = new BrowserWindow({
    width: IS_MINI ? 840 : 1480,
    height: IS_MINI ? 560 : 900,
    minWidth: IS_MINI ? 600 : 1040,
    minHeight: IS_MINI ? 420 : 660,
    title: IS_MINI ? 'PokeIdle Mini — Debian Ultra-Leve' : 'PokeIdle Hub — 4 Contas & Radar de Mercado',
    icon: fs.existsSync(APP_ICON) ? APP_ICON : undefined,
    autoHideMenuBar: true,
    backgroundColor: '#0b0e14',
    webPreferences: {
      preload: UI_PRELOAD,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: IS_MINI,
    },
  });

  mainWindow.on('close', () => {
    persistirEstadoContasConfig(true);
    encerrarJanelasEViewsSecundarias();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, IS_MINI ? 'mini' : 'ui', 'index.html'));
  atualizarFramerateMainWindow();
  if (!IS_SMOKE && !IS_MINI && !remoteMiniPollTimer) {
    setTimeout(() => { sincronizarMiniPcEmSegundoPlano().catch(() => {}); }, 5000);
    remoteMiniPollTimer = setInterval(() => {
      if (lowPowerMode && Date.now() - remoteMiniLastSyncAt < 50_000) return;
      sincronizarMiniPcEmSegundoPlano().catch(() => {});
    }, 30_000);
  }
  if (!IS_SMOKE && !miniCacheTrimTimer) {
    // Limpa apenas cache HTTP periodicamente (60 min no Mini-PC p/ poupar HDD mecânico, 45 min no PC Principal — sessões/cookies ficam 100% intactos)
    miniCacheTrimTimer = setInterval(() => { limparCacheHttpParticoes().catch(() => {}); }, IS_MINI ? 60 * 60_000 : 45 * 60_000);
  }
  if (!IS_SMOKE && !autoSellTickTimer) {
    autoSellTickTimer = setInterval(tickAutoSellMain, IS_MINI ? 10_000 : 5000);
  }
  if (!IS_SMOKE && !IS_MINI && !houseSellerTickTimer) {
    houseSellerTickTimer = setInterval(tickHouseSellerMain, 12_000);
  }
  if (!IS_SMOKE && !IS_MINI && !flipPollTimer) {
    flipPollTimer = setInterval(() => {
      getFlipService().pollNext();
    }, 4200);
  }
  if (!IS_SMOKE && !eventXpTickTimer) {
    eventXpTickTimer = setInterval(() => {
      if (eventXpConfig.enabled) tickEventXpFarmMain();
    }, IS_MINI ? 15_000 : 8000);
  }
  if (!IS_SMOKE && !routinesSchedulerTimer) {
    routinesSchedulerTimer = setInterval(() => { executarRotinasAutomaticas().catch(() => {}); }, 15 * 60_000);
    setTimeout(() => { executarRotinasAutomaticas().catch(() => {}); }, 25_000);
  }
  if (!IS_SMOKE && !IS_MINI && !overlayBroadcastTimer) {
    overlayBroadcastTimer = setInterval(() => { enviarParaOverlay(); }, 4000);
    if (overlayPrefs.visible) {
      setTimeout(() => { criarOuMostrarOverlay(); }, 1800);
    }
  }
  if (!IS_SMOKE && !twitchAutoRedeemTimer) {
    // Checagem GQL de 0 MB RAM a cada 5 min (PC e Mini-PC): resgata assim que bater saldo em recompensa PokéIdle ativa
    twitchAutoRedeemTimer = setInterval(() => { tickAutoResgateTwitchMain().catch(() => {}); }, 5 * 60_000);
    setTimeout(() => { tickAutoResgateTwitchMain().catch(() => {}); }, 12_000);
  }
  if (!IS_SMOKE && !IS_MINI && !kickAutoRedeemTimer) {
    // Auto-inicia/rotaciona as 2 lives Kick (C1), verifica pontos a cada 45s e resgata assim que bater 200 pts
    kickAutoRedeemTimer = setInterval(() => { tickAutoResgateKickC1().catch(() => {}); }, 45_000);
    setTimeout(() => { tickAutoResgateKickC1().catch(() => {}); }, 7_000);
  }
  if (!IS_SMOKE && !pvpMonitorTimer) {
    if (typeof cfg?.trackerNick === 'string' && cfg.trackerNick.trim()) {
      pvpMonitorState.nick = cfg.trackerNick.trim();
    }
    // No Mini-PC faz apenas 1 GET leve (~2 KB) a cada 5 min para manter o resumo PvP C1 (somente leitura) visível no Mobile
    setTimeout(() => { consultarTrackerPvpMonitor().catch(() => {}); }, IS_MINI ? 8000 : 4000);
    pvpMonitorTimer = setInterval(() => {
      if (lowPowerMode && Date.now() - (pvpMonitorState.updatedAt || 0) < 270_000) return;
      consultarTrackerPvpMonitor().catch(() => {});
    }, IS_MINI ? 300_000 : 120_000);
  }

  if (IS_SMOKE) {
    await conectarConta('c1', { makeActive: true, videoMode: 'normal', muted: false });
  } else if (IS_MINI) {
    // No Mini-PC nunca toma C1 sem ordem explícita: restaura contas escalonadamente (2.5s) para evitar pico de CPU/HDD no boot
    const toRestore = Array.isArray(cfg?.enabledAccounts) ? cfg.enabledAccounts.filter((id) => accounts.has(id)) : [];
    for (let idx = 0; idx < toRestore.length; idx++) {
      const id = toRestore[idx];
      await conectarConta(id, { makeActive: idx === 0, videoMode: 'headless', muted: true });
      if (idx + 1 < toRestore.length) {
        await new Promise((r) => setTimeout(r, 2500));
      }
    }
  } else {
    const savedEnabled = Array.isArray(cfg?.enabledAccounts) ? cfg.enabledAccounts : ['c1'];
    if (savedEnabled.includes('c1')) {
      await conectarConta('c1', { makeActive: true });
    }
    for (const id of savedEnabled) {
      if (id !== 'c1' && accounts.has(id)) {
        await conectarConta(id, { makeActive: !savedEnabled.includes('c1') && id === savedEnabled[0], videoMode: 'headless', muted: true });
      }
    }
  }

  if (IS_SMOKE) {
    const c1 = accounts.get('c1');
    const dexSize = Object.keys(JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'pokedex.json'), 'utf8'))).length;
    console.log(`[SMOKE] mode=${IS_MINI ? 'mini' : 'full'} pokedex=${dexSize} huntExtLoaded=${!!extIdByKey.get('hunt:' + c1.partition)} rotomExtLoaded=${!!extIdByKey.get('rotom:' + c1.partition)} radarExtLoaded=${!!extIdByKey.get('radar:' + c1.partition)} slots=${ACCOUNT_SLOTS.length} lanOk=${lanServerInfo.ok}`);
    mainWindow.webContents.on('did-finish-load', () => {
      console.log('[SMOKE] UI carregada');
    });
    mainWindow.webContents.on('console-message', (ev) => {
      console.log(`[SMOKE][ui console lv=${ev.level}] ${ev.message}`);
    });

    let done = false;
    const finishSmoke = async () => {
      if (done) return;
      done = true;
      try {
        const wc = c1.view.webContents;
        const probe = await wc.executeJavaScript(`(() => {
          let wsConstructOk = false;
          try {
            const s = new WebSocket('ws://127.0.0.1:1');
            wsConstructOk = s && typeof s.close === 'function';
            s.close();
          } catch {}
          return {
            hooked: !!window.__pokeidleHubBridge,
            autoReloadWatcher: !!window.__pokeidleHubAutoUpdate,
            huntObj: !!window.__pokeidleHunt,
            huntHook: !!window.__pokeidleHunt?.hookInstalado,
            rotomItemsDb: Array.isArray(window.POKEIDLE_ITEMS_DB) && window.POKEIDLE_ITEMS_DB.length > 0,
            wsConstructOk,
            url: location.href,
            hasWs: typeof WebSocket,
            ua: navigator.userAgent,
            webdriver: navigator.webdriver
          };
        })()`, true);
        console.log('[SMOKE] game probe:', JSON.stringify(probe));

        let rotomCockpitOk = true;
        if (!IS_MINI && probe.rotomItemsDb) {
          const openRes = await abrirCockpitRotom('c1');
          const cWin = rotomCockpitByPartition.get(c1.partition);
          let cockpitProbe = { ok: false };
          if (openRes?.ok && cWin && !cWin.isDestroyed()) {
            cockpitProbe = await cWin.webContents.executeJavaScript(`new Promise((resolve) => {
              const title = document.title;
              if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
                return resolve({ ok: true, title, tabsSupported: false, foundPokeidleTab: false });
              }
              chrome.tabs.query({}, (tabs) => {
                const list = Array.isArray(tabs) ? tabs.map((t) => ({ id: t.id, url: t.url })) : [];
                const pokeTab = list.find((t) => t.url && t.url.includes('pokeidle.io'));
                resolve({ ok: !!title, title, tabsSupported: true, foundPokeidleTab: !!pokeTab, tabsCount: list.length });
              });
            })`, true).catch((e) => ({ ok: false, err: e.message }));
            cWin.close();
          }
          rotomCockpitOk = !!cockpitProbe?.ok;
          console.log('[SMOKE] rotomCockpit:', JSON.stringify(cockpitProbe));
        }

        const trRes = await fetch('https://pokeidle.io/tracker/api/jogador?nick=sucodesaco', {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(10000),
        }).then((r) => r.json()).catch(() => null);
        console.log(`[SMOKE] tracker pos=${trRes?.rank?.posicao} wr=${trRes?.rank?.winrate?.toFixed?.(3)}`);

        c1.videoMode = 'headless';
        sincronizarVisibilidadeContas();
        await wc.executeJavaScript('window.__smokeTicks = 0; setInterval(() => window.__smokeTicks++, 150);', true);
        await new Promise((r) => setTimeout(r, 700));
        const ticks = await wc.executeJavaScript('window.__smokeTicks', true);
        const snapRes = IS_MINI ? await capturarSnapshotConta('c1') : { ok: true, skipped: true };
        let lanApiOk = true;
        if (IS_MINI && lanServerInfo.ok) {
          const r = await lanBridge.callLanApi(`127.0.0.1:${lanServerInfo.port}`, lanToken, '/api/state', 'GET');
          const asGet = await lanBridge.callLanApi(`127.0.0.1:${lanServerInfo.port}`, lanToken, '/api/autosell', 'GET');
          const asBlockC1 = await lanBridge.callLanApi(`127.0.0.1:${lanServerInfo.port}`, lanToken, '/api/autosell', 'POST', { action: 'toggle-enabled', accountId: 'c1' });
          const routGet = await lanBridge.callLanApi(`127.0.0.1:${lanServerInfo.port}`, lanToken, '/api/routines', 'GET');
          const kickBlockedMini = !(await abrirLiveKickC1('')).ok;
          lanApiOk = !!r?.ok && Array.isArray(r.accounts) && r.accounts.length === 4
            && !!asGet?.ok && !!asGet?.accounts?.c2 && !!asGet?.accounts?.c3
            && asBlockC1?.ok === false
            && !!routGet?.ok && Array.isArray(routGet.accounts) && routGet.accounts.length === 4
            && kickBlockedMini;
        }
        let overlayOk = true;
        let kickGuardOk = true;
        let lowPowerOk = true;
        if (!IS_MINI) {
          const ov = criarOuMostrarOverlay();
          overlayOk = !!ov?.ok && !!overlayWindow && !overlayWindow.isDestroyed();
          if (overlayWindow && !overlayWindow.isDestroyed()) overlayWindow.destroy();
          overlayWindow = null;
          const kickC2Res = await resgatarKickC1Main('c2');
          const kickStart = await abrirLiveKickC1({ channels: ['canal_a', 'canal_b'], showInsideDeck: false });
          const kickCountActive = kickSlots.filter((s) => s.active && s.view && !s.view.webContents.isDestroyed()).length;
          const kickNoExtraWin = BrowserWindow.getAllWindows().length === 1;
          fecharLiveKickC1(null);
          kickGuardOk = kickC2Res?.ok === false
            && kickStart?.ok === true
            && kickCountActive === 2
            && kickNoExtraWin
            && routines.podeUsarKickNaConta({ isMini: false, accountId: 'c1' })
            && !routines.podeUsarKickNaConta({ isMini: true, accountId: 'c1' });
          const lpOn = aplicarModoBaixoConsumo(true);
          const lpOff = aplicarModoBaixoConsumo(false);
          lowPowerOk = lpOn.lowPowerMode === true && lpOff.lowPowerMode === false;
        }
        c1.videoMode = 'normal';
        sincronizarVisibilidadeContas();
        console.log(`[SMOKE] headlessTicks=${ticks} noElectronUA=${!/Electron/i.test(probe.ua)} snapOk=${!!snapRes.ok} lanApiOk=${lanApiOk} overlayOk=${overlayOk} kickGuardOk=${kickGuardOk} lowPowerOk=${lowPowerOk}`);

        let radarPopupOk = true;
        const radarLoaded = !!extIdByKey.get('radar:' + c1.partition);
        if (!IS_MINI && radarLoaded) {
          const rOpen = await abrirRadarMercadoPopup('c1');
          const rWin = radarPopupByPartition.get(c1.partition);
          let radarProbe = { ok: false };
          if (rOpen?.ok && rWin && !rWin.isDestroyed()) {
            radarProbe = await rWin.webContents.executeJavaScript(`({
              ok: !!document.getElementById('ligado') && !!document.getElementById('travar'),
              totalEl: !!document.getElementById('total'),
              title: document.querySelector('.topo')?.textContent?.trim() || ''
            })`, true).catch((e) => ({ ok: false, err: e.message }));
            rWin.close();
          }
          radarPopupOk = !!radarProbe?.ok;
          console.log('[SMOKE] radarPopup:', JSON.stringify(radarProbe));
        }

        const huntExpected = IS_MINI ? true : (!!probe.huntObj && !!probe.huntHook);
        const rotomExpected = IS_MINI ? true : (!!probe.rotomItemsDb && !!rotomCockpitOk);
        const radarExpected = IS_MINI ? true : (radarLoaded && radarPopupOk);
        const ok = !!probe.hooked
          && !!probe.autoReloadWatcher
          && huntExpected
          && rotomExpected
          && radarExpected
          && !!probe.wsConstructOk
          && !!trRes?.jogador?.nick
          && probe.hasWs === 'function'
          && !/Electron/i.test(probe.ua)
          && probe.webdriver === false
          && ticks >= 3
          && !!snapRes.ok
          && lanApiOk
          && overlayOk
          && kickGuardOk
          && lowPowerOk;
        console.log(`[SMOKE] PASS=${ok}`);
        app.exit(ok ? 0 : 2);
      } catch (err) {
        console.error('[SMOKE] erro:', err);
        app.exit(1);
      }
    };

    c1.view.webContents.once('did-finish-load', () => {
      console.log(`[SMOKE] gameView pronto url=${c1.view.webContents.getURL()}`);
      setTimeout(finishSmoke, 2500);
    });
    setTimeout(() => {
      if (!done) {
        console.error('[SMOKE] timeout aguardando gameView');
        app.exit(1);
      }
    }, 20000);
  }
});

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.on('before-quit', (ev) => {
  if (autoSellTickTimer) {
    clearInterval(autoSellTickTimer);
    autoSellTickTimer = null;
  }
  if (houseSellerTickTimer) {
    clearInterval(houseSellerTickTimer);
    houseSellerTickTimer = null;
  }
  if (flipPollTimer) {
    clearInterval(flipPollTimer);
    flipPollTimer = null;
  }
  if (flipBroadcastTimer) {
    clearTimeout(flipBroadcastTimer);
    flipBroadcastTimer = null;
  }
  if (strategyBroadcastTimer) {
    clearTimeout(strategyBroadcastTimer);
    strategyBroadcastTimer = null;
  }
  if (strategyScanTimer) {
    clearTimeout(strategyScanTimer);
    strategyScanTimer = null;
  }
  if (overlayPushTimer) {
    clearTimeout(overlayPushTimer);
    overlayPushTimer = null;
  }
  for (const rt of Object.values(towerRuntimeByAccount)) {
    if (rt?.tickTimer) {
      clearInterval(rt.tickTimer);
      rt.tickTimer = null;
    }
    limparTimerEscolhaTorre(rt);
  }
  if (accountsBroadcastTimer) {
    clearTimeout(accountsBroadcastTimer);
    accountsBroadcastTimer = null;
  }
  if (routinesBroadcastTimer) {
    clearTimeout(routinesBroadcastTimer);
    routinesBroadcastTimer = null;
  }
  if (autoSellBroadcastTimer) {
    clearTimeout(autoSellBroadcastTimer);
    autoSellBroadcastTimer = null;
  }
  if (flipServiceInstance) {
    flipServiceInstance.flushDiskCache();
  }
  flushConfigSalvaSync();
  if (eventXpTickTimer) {
    clearInterval(eventXpTickTimer);
    eventXpTickTimer = null;
  }
  if (routinesSchedulerTimer) {
    clearInterval(routinesSchedulerTimer);
    routinesSchedulerTimer = null;
  }
  if (overlayBroadcastTimer) {
    clearInterval(overlayBroadcastTimer);
    overlayBroadcastTimer = null;
  }
  if (twitchAutoRedeemTimer) {
    clearInterval(twitchAutoRedeemTimer);
    twitchAutoRedeemTimer = null;
  }
  if (kickAutoRedeemTimer) {
    clearInterval(kickAutoRedeemTimer);
    kickAutoRedeemTimer = null;
  }
  if (pvpMonitorTimer) {
    clearInterval(pvpMonitorTimer);
    pvpMonitorTimer = null;
  }
  if (pvpPostMatchTrackerTimer) {
    clearTimeout(pvpPostMatchTrackerTimer);
    pvpPostMatchTrackerTimer = null;
  }
  if (remoteMiniPollTimer) {
    clearInterval(remoteMiniPollTimer);
    remoteMiniPollTimer = null;
  }
  if (miniCacheTrimTimer) {
    clearInterval(miniCacheTrimTimer);
    miniCacheTrimTimer = null;
  }
  for (const id of Object.keys(miniTransferTimersByAccount)) {
    limparTimersTransferenciaConta(id);
  }
  for (const id of [...pendingMarketDealByAccount.keys()]) {
    limparPendingMarketDeal(id);
  }
  if (lanServerHandle) {
    lanServerHandle.close();
    lanServerHandle = null;
  }
  if (didFlushOnQuit) return;
  ev.preventDefault();
  if (quittingInProgress) return;
  quittingInProgress = true;
  encerrarJanelasEViewsSecundarias();
  flushSessoesPersistentes(1500)
    .catch(() => {})
    .finally(() => {
      didFlushOnQuit = true;
      app.quit();
    });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
