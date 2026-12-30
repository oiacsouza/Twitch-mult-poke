'use strict';

/**
 * PokéDeck Clean (v2 — 100% ToS-Safe)
 * - ZERO injeção, ZERO preload, ZERO extensões e ZERO automação dentro de pokeidle.io.
 * - Navegador limpo multi-conta (C1–C4) + Modo Oculto/Mini-PC + Painel Móvel (LAN/Tailscale).
 * - Resgate automático de bônus Twitch (C1–C4) e Kick (C1 no PC Principal) — autorizado pelo ADM.
 * - Calculadora PvP offline (Evoluções + Nível Livre + Alcances v1.588 + XP ETA) + Tracker PvP público.
 */

const { app, BrowserWindow, WebContentsView, ipcMain, shell, session, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const evaluator = require('./shared/evaluator');
const lanBridge = require('./shared/lan-bridge');
const routines = require('./shared/routines');
const twitchKick = require('./shared/twitch-kick-service');
const passiveFarm = require('./shared/passive-farm-monitor');
const { PvpStudyService } = require('./shared/pvp-study-service');

const IS_MINI = process.argv.includes('--mini') || process.env.POKEIDLE_MINI === '1';
const IS_NO_GPU = process.argv.includes('--no-gpu') || process.env.POKEIDLE_NO_GPU === '1';
const IS_HEADLESS_UI = IS_MINI && (process.argv.includes('--headless-ui') || process.env.POKEIDLE_HEADLESS_UI === '1');
const IS_SMOKE = process.env.POKEIDLE_HUB_SMOKE === '1';
const ROOT_PROJECT_DIR = path.resolve(__dirname, '..');
const POKEIDLE_URL = 'https://pokeidle.io/app';
const KICK_PRELOAD_PATH = path.join(__dirname, 'kick-preload.js');

// ── Isolamento de userData (mantém logins/cookies/config existentes intactos) ──
if (process.env.POKEIDLE_HUB_USER_DATA) {
  app.setPath('userData', process.env.POKEIDLE_HUB_USER_DATA);
} else if (IS_SMOKE) {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'pokeidle-hub-smoke-')));
} else if (IS_MINI && process.platform === 'linux') {
  const preferredDir = path.join(os.homedir(), '.config', 'pokeidle-hub-mini');
  const legacyMiniDir = path.join(os.homedir(), '.config', 'pokeidle-mini');
  const miniDir = fs.existsSync(preferredDir) || !fs.existsSync(legacyMiniDir) ? preferredDir : legacyMiniDir;
  try { fs.mkdirSync(miniDir, { recursive: true }); } catch {}
  app.setPath('userData', miniDir);
}

if (!IS_SMOKE && !app.requestSingleInstanceLock()) {
  console.error(`[PokéDeck] Outra instância já está rodando no perfil: ${app.getPath('userData')}`);
  app.exit(0);
  process.exit(0);
}

// Migração automática de logins salvos (pokeidle-principal / pokeidle-conta2..4 -> pokeidle-c1..c4) ANTES de abrir LevelDB!
let bootMigratedSessions = [];
if (!IS_SMOKE) {
  const extraDirs = process.platform === 'linux'
    ? [
        path.join(os.homedir(), '.config', 'pokeidle-mini'),
        path.join(os.homedir(), '.config', 'Electron'),
      ]
    : [];
  bootMigratedSessions = passiveFarm.migrarSessoesLegadasPokeIdle({
    userDataDir: app.getPath('userData'),
    extraUserDataDirs: extraDirs,
  });
  if (bootMigratedSessions.length) {
    console.log('[PokéDeck] Sessões legadas recuperadas automaticamente:', bootMigratedSessions.map((m) => `${m.slotId}${m.nick ? `(@${m.nick})` : ''}`).join(', '));
  }
}

if (IS_NO_GPU) {
  app.disableHardwareAcceleration();
}

// ── Switches de desempenho limpos (PC Principal e Mini-PC Ultra-Eco) ─────────
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-background-media-suspend');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (IS_MINI) {
  // Cada aba do PokeIdle carrega ~2.9 MB de ES modules: nunca agrupar múltiplas abas num único heap de 192 MB!
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,TranslateUI,BackForwardCache,MediaRouter,AudioServiceOutOfProcess,AutofillServerCommunication');
  app.commandLine.appendSwitch('enable-low-end-device-mode');
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=256 --expose-gc');
  app.commandLine.appendSwitch('disk-cache-size', '25165824');
  app.commandLine.appendSwitch('media-cache-size', '1');
  app.commandLine.appendSwitch('mute-audio');
  app.commandLine.appendSwitch('disable-extensions');
  app.commandLine.appendSwitch('disable-pdf-extension');
  app.commandLine.appendSwitch('disable-spell-checking');
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
  app.commandLine.appendSwitch('disable-smooth-scrolling');
  app.commandLine.appendSwitch('wm-window-animations-disabled');
  app.commandLine.appendSwitch('animation-duration-scale', '0');
  app.commandLine.appendSwitch('disable-breakpad');
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('disable-sync');
  app.commandLine.appendSwitch('no-first-run');
  app.commandLine.appendSwitch('no-default-browser-check');
  app.commandLine.appendSwitch('no-pings');
  app.commandLine.appendSwitch('log-level', '3');
  if (process.platform === 'linux') {
    app.commandLine.appendSwitch('disable-dev-shm-usage');
  }
} else {
  // Evita que o Windows 10/11 congele ou suspenda o vídeo HLS das 2 lives ocultas da Kick quando C1–C4 estão no Mini-PC e o Deck está minimizado
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,BackForwardCache');
  app.commandLine.appendSwitch('disable-background-media-suspend');
  app.commandLine.appendSwitch('disk-cache-size', '134217728');
  app.commandLine.appendSwitch('disable-breakpad');
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('disable-sync');
  app.commandLine.appendSwitch('no-pings');
}

const CONFIG_FILE = () => path.join(app.getPath('userData'), IS_MINI ? 'pokeidle-mini-config.json' : 'pokeidle-hub-config.json');

const ACCOUNT_SLOTS = [
  { id: 'c1', label: 'C1', partition: 'persist:pokeidle-c1' },
  { id: 'c2', label: 'C2', partition: 'persist:pokeidle-c2' },
  { id: 'c3', label: 'C3', partition: 'persist:pokeidle-c3' },
  { id: 'c4', label: 'C4', partition: 'persist:pokeidle-c4' },
];

function cleanUserAgent(ua) {
  return String(ua || '')
    .replace(/\s*Electron\/[^\s]+/gi, '')
    .replace(/\s*pokeidle-hub\/[^\s]+/gi, '')
    .replace(/\s*twitch-mod\/[^\s]+/gi, '')
    .trim();
}

// ── Dados offline (Pokédex v1.588 + catálogo de pedras de evolução) ─────────
function carregarJsonSeguro(relPath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, relPath), 'utf8'));
  } catch {
    return fallback;
  }
}

let pokedexData = null;
let flipCatalogData = null;
let pokedexList = null;

function ensurePokedexLoaded() {
  if (pokedexData && pokedexList) return;
  pokedexData = carregarJsonSeguro('data/pokedex.json', {});
  flipCatalogData = carregarJsonSeguro('data/flip-catalog.json', null);
  pokedexList = Object.values(pokedexData || {})
    .filter((p) => p && p.id && (p.name || p.nome))
    .map((p) => ({
      id: Number(p.id),
      nome: String(p.name || p.nome),
      alc: Number(p.alc) || 1,
      tipos: [p.t1, p.t2].filter(Boolean),
    }))
    .sort((a, b) => a.id - b.id);
}

// No Mini-PC, só carrega os ~12 MB da Pokédex sob demanda se o celular usar /api/mobile/calc
if (!IS_MINI) {
  ensurePokedexLoaded();
}

let pvpStudyInstance = null;
function getPvpStudy() {
  ensurePokedexLoaded();
  if (!pvpStudyInstance) {
    pvpStudyInstance = new PvpStudyService({
      dataDir: IS_SMOKE
        ? path.join(app.getPath('userData'), 'pvp-agent')
        : path.join(__dirname, 'data', 'pvp-agent'),
      pokedex: pokedexData,
    });
  }
  return pvpStudyInstance;
}

// ── Estado global limpo ─────────────────────────────────────────────────────
let mainWindow = null;
let rawSavedConfig = {};
let activeAccountId = 'c1';
let miniVisibleAccountId = null;
let uiSidebarOpen = false;
let viewLayout = '1'; // '1' | '2' | '1+2' | '1+3' | '2x2'
let multiAutoZoom = true;
let uiBounds = { x: 0, y: 52, width: 1280, height: 748 };
const VALID_LAYOUTS = new Set(['1', '2', '1+2', '1+3', '2x2']);
const appBootAt = Date.now();
let farmMonitorInstance = null;
let farmMonitorTimer = null;

function getFarmMonitor() {
  if (!farmMonitorInstance) {
    farmMonitorInstance = new passiveFarm.PassiveFarmMonitor({ userDataDir: app.getPath('userData') });
  }
  return farmMonitorInstance;
}

const accounts = new Map();
for (const slot of ACCOUNT_SLOTS) {
  accounts.set(slot.id, {
    ...slot,
    view: null,
    connected: false,
    connectedAt: 0,
    lastLoadedAt: 0,
    loading: false,
    loadError: null,
    url: '',
    title: '',
    videoMode: IS_MINI ? 'headless' : 'normal',
    muted: IS_MINI || slot.id !== 'c1',
  });
}

let routineSettings = {
  autoRedeemTwitch: true,
  autoRedeemKickC1: !IS_MINI,
  miniKickMaxLives: 0, // 0 = OFF padrão no Mini-PC; 1 = Modo Viagem Ultra-Eco 160p (recomendado); 2 = 2 lives
  forceMiniLocalTwitch: false,
  bonusPrefs: twitchKick.normalizarBonusPrefs(null),
  kickManualChannels: ['', ''],
};

let redeemLedger = {};

// Coordenação inteligente PC Principal <-> Mini-PC (evita resgate duplo e poupa RAM do Mini-PC enquanto o PC Principal está ligado)
let pcMasterSync = {
  lastAt: 0,
  autoTwitch: false,
  kickActiveCount: 0,
  kickSlots: [],
};

function isPcMasterHandlingTwitch() {
  return IS_MINI && !routineSettings.forceMiniLocalTwitch && pcMasterSync.autoTwitch && (Date.now() - pcMasterSync.lastAt < 95_000);
}

function getMiniKickMaxLives() {
  const n = Number(routineSettings.miniKickMaxLives) || 0;
  return n >= 2 ? 2 : (n === 1 ? 1 : 0);
}

function isPcMasterHandlingKick() {
  return IS_MINI && pcMasterSync.kickActiveCount > 0 && (Date.now() - pcMasterSync.lastAt < 95_000);
}

function isKickAllowedHere() {
  return !IS_MINI || getMiniKickMaxLives() > 0;
}

function getEffectiveMaxKickLives() {
  return IS_MINI ? getMiniKickMaxLives() : twitchKick.KICK_MAX_LIVES;
}

let twitchState = {
  checking: false,
  redeeming: false,
  progressText: '',
  lastCheckAt: 0,
  lastRedeemAt: 0,
  error: null,
  accounts: {},
};

let kickVisibleSlot = null;
const kickSlots = [
  { index: 0, view: null, active: false, channelSlug: '', channelName: '', points: null, planned: [], status: IS_MINI ? 'atencao' : 'pendente', error: IS_MINI ? 'Kick desativado no Mini-PC.' : null, url: '', isLive: null, viewers: 0, videoPlaying: null, lastVideoTime: 0, videoStallCount: 0, lastPointsGainAt: 0, lastReloadAt: 0, startedAt: 0, _ecoCssKey: null },
  { index: 1, view: null, active: false, channelSlug: '', channelName: '', points: null, planned: [], status: IS_MINI ? 'atencao' : 'pendente', error: IS_MINI ? 'Kick desativado no Mini-PC.' : null, url: '', isLive: null, viewers: 0, videoPlaying: null, lastVideoTime: 0, videoStallCount: 0, lastPointsGainAt: 0, lastReloadAt: 0, startedAt: 0, _ecoCssKey: null },
];
const kickOfflineUntilBySlug = {};
const kickNoRewardUntilBySlug = {};
let kickDiscoveredLive = [];
let kickDiscoveredLiveAt = 0;
let kickSessionConfigured = false;
let kickManuallyStopped = false;
let kickAutoRedeemBusy = false;
let lastKickPartnerSweepAt = 0;

let kickC1State = {
  allowed: !IS_MINI,
  accountId: 'c1',
  maxLives: twitchKick.KICK_MAX_LIVES,
  status: IS_MINI ? 'atencao' : 'pendente',
  lastCheckAt: 0,
  lastRedeemAt: 0,
  error: IS_MINI ? 'Kick desativado no Mini-PC (apenas PC principal · Conta 1).' : null,
};

let pvpTrackerState = {
  nick: 'sucodesaco',
  posicao: null,
  pontos: null,
  tierNome: '',
  vitorias: null,
  derrotas: null,
  winrate: null,
  decaiEm: null,
  ultimasPartidas: [],
  updatedAt: 0,
  error: null,
};

let lanServer = null;
let lanConfig = {
  enabled: IS_MINI,
  port: 4789,
  token: '',
  listening: false,
  ips: [],
  error: null,
};

let remoteMiniConfig = { endpoint: '', token: '' };
let remoteMiniState = null;
let remoteMiniOnline = false;
let remoteMiniLastSyncAt = 0;
let remoteMiniPollBusy = false;

let metricsTimer = null;
let twitchAutoRedeemTimer = null;
let twitchAutoCheckBusy = false;
let kickAutoRedeemTimer = null;
let pvpTrackerTimer = null;
let remoteMiniPollTimer = null;
let cacheTrimTimer = null;
let configWriteTimer = null;

// ── Persistência de configuração (preserva chaves antigas sem perder nada) ──
function lerConfigSalva() {
  try {
    const f = CONFIG_FILE();
    if (!fs.existsSync(f)) return {};
    const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function gravarConfigAgora() {
  try {
    const enabledAccounts = [...accounts.values()].filter((a) => a.connected).map((a) => a.id);
    const accountVideoModes = {};
    for (const a of accounts.values()) accountVideoModes[a.id] = a.videoMode;

    const merged = {
      ...rawSavedConfig,
      enabledAccounts,
      accountVideoModes,
      activeAccountId,
      uiSidebarOpen,
      viewLayout,
      multiAutoZoom,
      trackerNick: pvpTrackerState.nick,
      lanEnabled: !!lanConfig.enabled,
      lanPort: Number(lanConfig.port) || 4789,
      lanToken: String(lanConfig.token || ''),
      miniEndpoint: String(remoteMiniConfig.endpoint || ''),
      miniToken: String(remoteMiniConfig.token || ''),
      routineSettings: {
        ...(rawSavedConfig.routineSettings || {}),
        autoRedeemTwitch: !!routineSettings.autoRedeemTwitch,
        autoRedeemKickC1: !!routineSettings.autoRedeemKickC1,
        miniKickMaxLives: getMiniKickMaxLives(),
        forceMiniLocalTwitch: !!routineSettings.forceMiniLocalTwitch,
        bonusPrefs: twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs),
        kickManualChannels: Array.isArray(routineSettings.kickManualChannels) ? routineSettings.kickManualChannels.slice(0, 2) : ['', ''],
      },
      redeemLedger,
    };
    rawSavedConfig = merged;
    fs.mkdirSync(path.dirname(CONFIG_FILE()), { recursive: true });
    fs.writeFileSync(CONFIG_FILE(), JSON.stringify(merged, null, 2), 'utf8');
  } catch (e) {
    console.error('[PokéDeck] Erro ao salvar config:', e?.message || e);
  }
}

function agendarGravacaoConfig(imediato = false) {
  if (IS_SMOKE) return;
  if (imediato) {
    if (configWriteTimer) { clearTimeout(configWriteTimer); configWriteTimer = null; }
    gravarConfigAgora();
    return;
  }
  if (configWriteTimer) return;
  configWriteTimer = setTimeout(() => {
    configWriteTimer = null;
    gravarConfigAgora();
  }, 600);
}

function carregarEstadoInicialConfig() {
  rawSavedConfig = lerConfigSalva();
  if (typeof rawSavedConfig.trackerNick === 'string' && rawSavedConfig.trackerNick.trim()) {
    pvpTrackerState.nick = rawSavedConfig.trackerNick.trim().slice(0, 24);
  }
  if (typeof rawSavedConfig.uiSidebarOpen === 'boolean') {
    uiSidebarOpen = rawSavedConfig.uiSidebarOpen;
  }
  if (typeof rawSavedConfig.viewLayout === 'string' && VALID_LAYOUTS.has(rawSavedConfig.viewLayout)) {
    viewLayout = rawSavedConfig.viewLayout;
  }
  if (typeof rawSavedConfig.multiAutoZoom === 'boolean') {
    multiAutoZoom = rawSavedConfig.multiAutoZoom;
  }
  if (typeof rawSavedConfig.activeAccountId === 'string' && accounts.has(rawSavedConfig.activeAccountId)) {
    activeAccountId = rawSavedConfig.activeAccountId;
  }
  if (rawSavedConfig.accountVideoModes && typeof rawSavedConfig.accountVideoModes === 'object' && !IS_MINI) {
    for (const [id, mode] of Object.entries(rawSavedConfig.accountVideoModes)) {
      const a = accounts.get(id);
      if (a && (mode === 'normal' || mode === 'headless')) a.videoMode = mode;
    }
  }
  const rs = rawSavedConfig.routineSettings || {};
  const savedMiniKick = Number(rs.miniKickMaxLives) || 0;
  routineSettings = {
    autoRedeemTwitch: rs.autoRedeemTwitch !== false,
    autoRedeemKickC1: IS_MINI ? (savedMiniKick > 0 ? rs.autoRedeemKickC1 !== false : false) : rs.autoRedeemKickC1 !== false,
    miniKickMaxLives: savedMiniKick >= 2 ? 2 : (savedMiniKick === 1 ? 1 : 0),
    forceMiniLocalTwitch: !!rs.forceMiniLocalTwitch,
    bonusPrefs: twitchKick.normalizarBonusPrefs(rs.bonusPrefs),
    kickManualChannels: Array.isArray(rs.kickManualChannels)
      ? [String(rs.kickManualChannels[0] || '').trim().toLowerCase(), String(rs.kickManualChannels[1] || '').trim().toLowerCase()]
      : ['', ''],
  };
  if (rawSavedConfig.redeemLedger && typeof rawSavedConfig.redeemLedger === 'object') {
    redeemLedger = rawSavedConfig.redeemLedger;
  }
  lanConfig.enabled = IS_MINI ? true : !!rawSavedConfig.lanEnabled;
  lanConfig.port = Math.max(1024, Math.min(65535, Number(process.env.POKEIDLE_LAN_PORT) || Number(rawSavedConfig.lanPort) || 4789));
  lanConfig.token = String(rawSavedConfig.lanToken || '').trim() || lanBridge.generateToken();
  remoteMiniConfig.endpoint = String(rawSavedConfig.miniEndpoint || '').trim();
  remoteMiniConfig.token = String(rawSavedConfig.miniToken || '').trim();
}

// ── Métricas do sistema (RAM / CPU / Temp) ──────────────────────────────────
function lerRamSistemaMb() {
  try {
    if (process.platform === 'linux' && fs.existsSync('/proc/meminfo')) {
      const raw = fs.readFileSync('/proc/meminfo', 'utf8');
      const totalKb = Number((raw.match(/^MemTotal:\s+(\d+)/m) || [])[1] || 0);
      const availKb = Number((raw.match(/^MemAvailable:\s+(\d+)/m) || [])[1] || 0);
      const totalMb = Math.round(totalKb / 1024);
      const availMb = Math.round(availKb / 1024);
      const usedMb = Math.max(0, totalMb - availMb);
      return { totalMb, usedMb, availMb };
    }
  } catch {}
  const totalMb = Math.round(os.totalmem() / 1048576);
  const availMb = Math.round(os.freemem() / 1048576);
  return { totalMb, usedMb: Math.max(0, totalMb - availMb), availMb };
}

function lerTempCpuLinux() {
  if (process.platform !== 'linux') return null;
  try {
    const base = '/sys/class/thermal';
    if (!fs.existsSync(base)) return null;
    let maxC = null;
    for (const d of fs.readdirSync(base)) {
      if (!d.startsWith('thermal_zone')) continue;
      const p = path.join(base, d, 'temp');
      if (!fs.existsSync(p)) continue;
      const v = Number(fs.readFileSync(p, 'utf8').trim()) / 1000;
      if (Number.isFinite(v) && v > 10 && v < 120 && (maxC === null || v > maxC)) maxC = Math.round(v);
    }
    return maxC;
  } catch {
    return null;
  }
}

let lastCpuTimes = null;
function lerCpuSistemaPct() {
  try {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const c of cpus) {
      idle += c.times.idle;
      total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
    }
    if (!lastCpuTimes) {
      lastCpuTimes = { idle, total };
      return 0;
    }
    const dIdle = idle - lastCpuTimes.idle;
    const dTotal = total - lastCpuTimes.total;
    lastCpuTimes = { idle, total };
    if (dTotal <= 0) return 0;
    return Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 1000) / 10));
  } catch {
    return 0;
  }
}

function getMetricsSnapshot() {
  let ramMb = 0;
  let cpuPct = 0;
  let processCount = 0;
  try {
    const list = app.getAppMetrics();
    processCount = list.length;
    for (const m of list) {
      ramMb += (m.memory?.workingSetSize || 0) / 1024;
      cpuPct += m.cpu?.percentCPUUsage || 0;
    }
  } catch {}
  const sysRam = lerRamSistemaMb();
  return {
    ramMb: Math.round(ramMb),
    cpuPct: Math.round(cpuPct * 10) / 10,
    sysCpuPct: lerCpuSistemaPct(),
    sysRamUsedMb: sysRam.usedMb,
    sysRamAvailMb: sysRam.availMb,
    sysRamTotalMb: sysRam.totalMb,
    tempC: lerTempCpuLinux(),
    processCount,
    uptimeSec: Math.round((Date.now() - appBootAt) / 1000),
    hostname: os.hostname(),
  };
}

// ── UI Broadcast helpers ────────────────────────────────────────────────────
function enviarParaUI(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (IS_MINI && (!mainWindow.isVisible() || mainWindow.isMinimized())) return;
  mainWindow.webContents.send(channel, payload);
}

function isAccountRunningOnRemoteMini(accId) {
  if (IS_MINI || !remoteMiniOnline || !Array.isArray(remoteMiniState?.accounts)) return false;
  return remoteMiniState.accounts.some((x) => x && x.id === accId && x.connected);
}

function getAccountsSnapshot() {
  const fm = getFarmMonitor();
  return ACCOUNT_SLOTS.map((s) => {
    const a = accounts.get(s.id);
    const rem = Array.isArray(remoteMiniState?.accounts)
      ? remoteMiniState.accounts.find((x) => x.id === s.id)
      : null;
    const onMini = !IS_MINI && remoteMiniOnline && !!rem?.connected;
    const localFarm = fm.pollAccount(a);
    const farm = (!a.connected && onMini && rem?.farm) ? rem.farm : localFarm;
    return {
      id: a.id,
      label: a.label,
      connected: a.connected,
      connectedAt: a.connectedAt,
      lastLoadedAt: a.lastLoadedAt,
      loading: a.loading,
      loadError: a.loadError,
      url: a.url,
      title: a.title,
      videoMode: IS_MINI ? (miniVisibleAccountId === a.id ? 'normal' : 'headless') : a.videoMode,
      miniVisible: IS_MINI && miniVisibleAccountId === a.id,
      muted: a.muted,
      active: a.id === activeAccountId,
      onMini,
      miniLoadedAt: !IS_MINI && rem ? (rem.lastLoadedAt || 0) : 0,
      farm,
    };
  });
}

function broadcastAccountsState() {
  enviarParaUI('hub:accounts-state', {
    activeAccountId,
    miniVisibleAccountId,
    viewLayout,
    multiAutoZoom,
    isMini: IS_MINI,
    accounts: getAccountsSnapshot(),
    remoteMiniOnline: !IS_MINI ? remoteMiniOnline : null,
    remoteMiniLastSyncAt: !IS_MINI ? remoteMiniLastSyncAt : null,
    remoteMiniState: !IS_MINI ? remoteMiniState : null,
  });
}

function broadcastBonusState() {
  enviarParaUI('hub:bonus-state', buildBonusSnapshot());
}

function broadcastPvpTracker() {
  enviarParaUI('hub:pvp-tracker', { ...pvpTrackerState });
}

function broadcastPvpStudy() {
  if (!IS_MINI && pvpStudyInstance) {
    enviarParaUI('hub:pvp-study', pvpStudyInstance.getSnapshot());
  }
}

function broadcastLanState() {
  enviarParaUI('hub:lan-state', buildLanStateSnapshot());
}

// ── Gestão 100% PURA das abas PokeIdle.io (ZERO preload, ZERO extensão, ZERO injeção) ──
function getActiveKickView() {
  if (!isKickAllowedHere() || kickVisibleSlot == null) return null;
  const slot = kickSlots[kickVisibleSlot];
  return slot && slot.active && slot.view && !slot.view.webContents.isDestroyed() ? slot : null;
}

function getOrderedLayoutSlots() {
  const all = ACCOUNT_SLOTS.map((s) => s.id);
  const ordered = [activeAccountId, ...all.filter((id) => id !== activeAccountId)];
  // Em modos multi-conta, prioriza contas conectadas para preencher os slots visíveis
  const connOthers = ordered.slice(1).filter((id) => accounts.get(id)?.connected);
  const offOthers = ordered.slice(1).filter((id) => !accounts.get(id)?.connected);
  return [ordered[0], ...connOthers, ...offOthers];
}

function calcularRectsMultiLayout(layout, box) {
  const x = Math.max(0, Math.round(box.x || 0));
  const y = Math.max(0, Math.round(box.y || 52));
  const w = Math.max(200, Math.round(box.width || 900));
  const h = Math.max(200, Math.round(box.height || 600));
  const gap = 3;

  if (layout === '2') {
    const w1 = Math.floor((w - gap) / 2);
    const w2 = w - gap - w1;
    return [
      { x, y, width: w1, height: h, primary: true },
      { x: x + w1 + gap, y, width: w2, height: h, primary: false },
    ];
  }
  if (layout === '1+2') {
    const wMain = Math.floor((w - gap) * 0.62);
    const wSide = w - gap - wMain;
    const h1 = Math.floor((h - gap) / 2);
    const h2 = h - gap - h1;
    return [
      { x, y, width: wMain, height: h, primary: true },
      { x: x + wMain + gap, y, width: wSide, height: h1, primary: false },
      { x: x + wMain + gap, y: y + h1 + gap, width: wSide, height: h2, primary: false },
    ];
  }
  if (layout === '1+3') {
    const wMain = Math.floor((w - gap) * 0.64);
    const wSide = w - gap - wMain;
    const h1 = Math.floor((h - gap * 2) / 3);
    const h2 = h1;
    const h3 = h - gap * 2 - h1 - h2;
    return [
      { x, y, width: wMain, height: h, primary: true },
      { x: x + wMain + gap, y, width: wSide, height: h1, primary: false },
      { x: x + wMain + gap, y: y + h1 + gap, width: wSide, height: h2, primary: false },
      { x: x + wMain + gap, y: y + h1 + h2 + gap * 2, width: wSide, height: h3, primary: false },
    ];
  }
  if (layout === '2x2') {
    const w1 = Math.floor((w - gap) / 2);
    const w2 = w - gap - w1;
    const h1 = Math.floor((h - gap) / 2);
    const h2 = h - gap - h1;
    return [
      { x, y, width: w1, height: h1, primary: true },
      { x: x + w1 + gap, y, width: w2, height: h1, primary: false },
      { x, y: y + h1 + gap, width: w1, height: h2, primary: false },
      { x: x + w1 + gap, y: y + h1 + gap, width: w2, height: h2, primary: false },
    ];
  }
  return [{ x, y, width: w, height: h, primary: true }];
}

function calcularZoomNativoRect(rect, isMulti) {
  if (!isMulti || !multiAutoZoom) return 1.0;
  // Escala nativa do Chromium (igual Ctrl - no Chrome, zero injeção) para o jogo caber limpo em telas menores
  const scaleW = rect.width / 1180;
  const scaleH = rect.height / 720;
  const raw = Math.min(scaleW, scaleH);
  return Math.max(0.38, Math.min(1.0, Math.round(raw * 20) / 20));
}

function atualizarBoundsViews() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const kickShown = getActiveKickView();
  const isMulti = !IS_MINI && viewLayout !== '1';
  const rects = !IS_MINI && !kickShown ? calcularRectsMultiLayout(viewLayout, uiBounds) : [];
  const slotOrder = getOrderedLayoutSlots();
  const visibleMap = new Map();

  if (IS_MINI) {
    if (!kickShown && miniVisibleAccountId) {
      const acc = accounts.get(miniVisibleAccountId);
      if (acc && acc.connected) {
        visibleMap.set(miniVisibleAccountId, {
          x: Math.max(0, Math.round(uiBounds.x || 12)),
          y: Math.max(0, Math.round(uiBounds.y || 230)),
          width: Math.max(320, Math.round(uiBounds.width || 980)),
          height: Math.max(240, Math.round(uiBounds.height || 480)),
          primary: true,
        });
      } else {
        miniVisibleAccountId = null;
      }
    }
  } else if (!kickShown) {
    for (let i = 0; i < rects.length; i++) {
      const id = slotOrder[i];
      const acc = accounts.get(id);
      if (acc && acc.connected && acc.videoMode === 'normal') {
        visibleMap.set(id, rects[i]);
      }
    }
  }

  // 1) Views do PokeIdle (suporta modo Foco 1, Multi-View no PC e modo "Ver Tela / Login" no Mini-PC)
  for (const a of accounts.values()) {
    if (!a.view || a.view.webContents.isDestroyed()) continue;
    const rect = visibleMap.get(a.id);
    try {
      if (rect) {
        if (!mainWindow.contentView.children.includes(a.view)) {
          mainWindow.contentView.addChildView(a.view);
        }
        a.view.setBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
        a.view.setVisible(true);
        a.view.webContents.setFrameRate(IS_MINI ? 15 : (rect.primary ? 60 : 24));
        a.view.webContents.setZoomFactor(IS_MINI ? 0.85 : calcularZoomNativoRect(rect, isMulti));
      } else {
        a.view.setVisible(false);
        a.view.setBounds({ x: 0, y: 0, width: 1, height: 1 });
        a.view.webContents.setFrameRate(1);
      }
    } catch {}
  }

  // 2) Views da Kick (Conta 1 — PC Principal ou Modo Viagem Ultra-Eco 160p no Mini-PC)
  if (isKickAllowedHere()) {
    for (const s of kickSlots) {
      if (!s.active || !s.view || s.view.webContents.isDestroyed()) continue;
      const showSlot = kickVisibleSlot === s.index;
      try {
        if (!mainWindow.contentView.children.includes(s.view)) {
          mainWindow.contentView.addChildView(s.view);
        }
        if (showSlot) {
          s.view.setBounds({
            x: Math.max(0, Math.round(uiBounds.x || 0)),
            y: Math.max(0, Math.round(uiBounds.y || (IS_MINI ? 230 : 52))),
            width: Math.max(200, Math.round(uiBounds.width || 900)),
            height: Math.max(200, Math.round(uiBounds.height || (IS_MINI ? 480 : 600))),
          });
          s.view.setVisible(true);
          s.view.webContents.setBackgroundThrottling(false);
          s.view.webContents.setFrameRate(IS_MINI ? 12 : 24);
          s.view.webContents.setAudioMuted(IS_MINI);
        } else {
          // Mantém player Kick oculto em 160p (1 FPS no Mini-PC, 2 FPS no PC) p/ continuar creditando pontos
          s.view.setVisible(false);
          s.view.setBounds({ x: 0, y: 0, width: IS_MINI ? 360 : 480, height: IS_MINI ? 200 : 320 });
          s.view.webContents.setBackgroundThrottling(false);
          s.view.webContents.setFrameRate(IS_MINI ? 1 : 2);
          s.view.webContents.setAudioMuted(true);
        }
        atualizarCssEcoKickSlot(s, showSlot).catch(() => {});
      } catch {}
    }
  }
}

function configurarSessaoPokeIdlePura(partition) {
  const ses = session.fromPartition(partition);
  ses.setUserAgent(cleanUserAgent(ses.getUserAgent() || app.userAgentFallback));
  return ses;
}

async function conectarConta(accountId, opts = {}) {
  const id = String(accountId || '').trim().toLowerCase();
  const acc = accounts.get(id);
  if (!acc || !mainWindow || mainWindow.isDestroyed()) {
    return { ok: false, error: 'Conta inválida ou janela indisponível.' };
  }

  if (opts.videoMode === 'normal' || opts.videoMode === 'headless') {
    acc.videoMode = IS_MINI ? 'headless' : opts.videoMode;
  } else if (IS_MINI) {
    acc.videoMode = 'headless';
  }
  if (typeof opts.muted === 'boolean') {
    acc.muted = opts.muted;
  }

  if (acc.view && !acc.view.webContents.isDestroyed()) {
    acc.connected = true;
    if (opts.makeActive && !IS_MINI) {
      activeAccountId = id;
      kickVisibleSlot = null;
    }
    acc.view.webContents.setAudioMuted(!!acc.muted);
    if (opts.reload) {
      acc.loading = true;
      acc.loadError = null;
      getFarmMonitor().resetForConnect(id);
      acc.view.webContents.reload();
    }
    atualizarBoundsViews();
    broadcastAccountsState();
    agendarGravacaoConfig();
    return { ok: true, accountId: id, accounts: getAccountsSnapshot() };
  }

  configurarSessaoPokeIdlePura(acc.partition);

  // WebContentsView 100% PURO — ZERO preload, ZERO extensão, ZERO script injetado!
  const view = new WebContentsView({
    webPreferences: {
      partition: acc.partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  acc.view = view;
  acc.connected = true;
  acc.connectedAt = Date.now();
  acc.loading = true;
  acc.loadError = null;
  acc.url = POKEIDLE_URL;
  getFarmMonitor().resetForConnect(id, acc.connectedAt);

  const wc = view.webContents;
  wc.setAudioMuted(!!acc.muted);
  wc.setUserAgent(cleanUserAgent(wc.getUserAgent() || app.userAgentFallback));

  wc.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      const isAuthPopup = /(accounts\.google\.com|discord\.com|discordapp\.com|pokeidle\.io|challenges\.cloudflare\.com)/i.test(parsed.hostname);
      if (isAuthPopup) {
        const popup = new BrowserWindow({
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          webPreferences: {
            partition: acc.partition,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
          },
        });
        popup.webContents.setUserAgent(cleanUserAgent(popup.webContents.getUserAgent() || app.userAgentFallback));
        popup.loadURL(url).catch(() => {});
        return { action: 'deny' };
      }
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        shell.openExternal(url).catch(() => {});
      }
    } catch {}
    return { action: 'deny' };
  });

  wc.on('did-start-loading', () => {
    // Só marca amarelo no carregamento inicial da página (evita ficar preso amarelo em fetch/SPA interno)
    if (!acc.lastLoadedAt) {
      acc.loading = true;
      broadcastAccountsState();
    }
  });

  const finalizarCargaAba = () => {
    acc.loading = false;
    acc.loadError = null;
    acc.lastLoadedAt = Date.now();
    try {
      acc.url = wc.getURL() || POKEIDLE_URL;
      acc.title = wc.getTitle() || 'PokeIdle';
    } catch {}
    session.fromPartition(acc.partition).cookies.get({ url: 'https://pokeidle.io' }).then((cookies) => {
      const hasPkAp = Array.isArray(cookies) && cookies.some((c) => c && c.name === 'pk_ap' && c.value);
      getFarmMonitor().setCookieAuth(id, hasPkAp);
      broadcastAccountsState();
    }).catch(() => {});
    atualizarBoundsViews();
    broadcastAccountsState();
  };
  wc.on('did-finish-load', finalizarCargaAba);
  wc.on('did-stop-loading', () => {
    if (acc.loading) finalizarCargaAba();
  });

  wc.on('page-title-updated', (_ev, title) => {
    acc.title = String(title || '');
  });

  wc.on('did-fail-load', (_ev, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    acc.loading = false;
    acc.loadError = `${desc || 'Erro ao carregar'} (${code})`;
    broadcastAccountsState();
  });

  wc.on('render-process-gone', (_ev, details) => {
    acc.loading = false;
    acc.loadError = `Aba reiniciando (${details?.reason || 'crash'})`;
    broadcastAccountsState();
    setTimeout(() => {
      if (acc.connected && acc.view && !acc.view.webContents.isDestroyed()) {
        acc.view.webContents.loadURL(POKEIDLE_URL).catch(() => {});
      }
    }, 3000);
  });

  try {
    mainWindow.contentView.addChildView(view);
  } catch {}

  if (opts.makeActive && !IS_MINI) {
    activeAccountId = id;
    kickVisibleSlot = null;
  }

  atualizarBoundsViews();
  wc.loadURL(POKEIDLE_URL).catch((e) => {
    acc.loading = false;
    acc.loadError = e?.message || 'Falha ao abrir PokeIdle';
    broadcastAccountsState();
  });

  broadcastAccountsState();
  agendarGravacaoConfig();
  return { ok: true, accountId: id, accounts: getAccountsSnapshot() };
}

async function desconectarConta(accountId) {
  const id = String(accountId || '').trim().toLowerCase();
  const acc = accounts.get(id);
  if (!acc) return { ok: false, error: 'Conta inválida.' };

  if (acc.view) {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.contentView.removeChildView(acc.view);
      }
    } catch {}
    try {
      if (!acc.view.webContents.isDestroyed()) {
        acc.view.webContents.close({ waitForBeforeUnload: false });
      }
    } catch {}
    acc.view = null;
  }

  acc.connected = false;
  acc.connectedAt = 0;
  acc.lastLoadedAt = 0;
  acc.loading = false;
  acc.loadError = null;
  acc.url = '';
  acc.title = '';
  if (miniVisibleAccountId === id) miniVisibleAccountId = null;

  if (activeAccountId === id) {
    const next = [...accounts.values()].find((a) => a.connected);
    if (next) activeAccountId = next.id;
  }

  atualizarBoundsViews();
  broadcastAccountsState();
  agendarGravacaoConfig();
  return { ok: true, accountId: id, accounts: getAccountsSnapshot() };
}

async function recarregarConta(accountId) {
  const id = String(accountId || activeAccountId).trim().toLowerCase();
  const acc = accounts.get(id);
  if (!acc || !acc.connected || !acc.view || acc.view.webContents.isDestroyed()) {
    return { ok: false, error: `${id.toUpperCase()} está desconectada.` };
  }
  acc.loading = true;
  acc.loadError = null;
  getFarmMonitor().resetForConnect(id);
  acc.view.webContents.reload();
  broadcastAccountsState();
  return { ok: true, accountId: id };
}

async function capturarSnapshotConta(accountId) {
  const id = String(accountId || activeAccountId).trim().toLowerCase();
  const acc = accounts.get(id);
  if (!acc || !acc.connected || !acc.view || acc.view.webContents.isDestroyed()) {
    return { ok: false, error: `${id.toUpperCase()} está desconectada neste host.` };
  }
  const view = acc.view;
  const wasVisible = IS_MINI
    ? (miniVisibleAccountId === acc.id)
    : (!getActiveKickView() && acc.id === activeAccountId && acc.videoMode === 'normal');
  try {
    // Snapshot nativo do compositor Chromium (ZERO script injetado no jogo)
    if (!wasVisible) {
      view.setBounds({ x: 0, y: 0, width: 1120, height: 680 });
      view.setVisible(true);
      view.webContents.setFrameRate(12);
      await new Promise((r) => setTimeout(r, 320));
    }
    const img = await view.webContents.capturePage();
    const buf = img.toJPEG(72);
    if (!wasVisible) atualizarBoundsViews();
    return {
      ok: true,
      accountId: id,
      capturedAt: Date.now(),
      dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
    };
  } catch (e) {
    if (!wasVisible) atualizarBoundsViews();
    return { ok: false, error: e?.message || 'Falha ao capturar tela.' };
  }
}

async function limparCacheHttpParticoes() {
  const partitions = [
    ...ACCOUNT_SLOTS.map((s) => s.partition),
    ...(IS_MINI ? ['persist:twitch-redeem-c1', 'persist:twitch-redeem-c2', 'persist:twitch-redeem-c3', 'persist:twitch-redeem-c4'] : []),
  ];
  for (const p of partitions) {
    try {
      await session.fromPartition(p).clearCache();
    } catch {}
  }
  if (IS_MINI) {
    try { await session.defaultSession.clearCache(); } catch {}
    if (typeof global.gc === 'function') {
      try { global.gc(); } catch {}
    }
  }
  return { ok: true };
}

// ── Twitch Auto-Redeem (C1–C4 — PC Principal & Mini-PC, 100% liberado pelo ADM) ──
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
    const canais = twitchKick.carregarCanaisParceirosTwitch(app.getPath('userData'), []);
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
  } catch (e) {
    twitchState.error = e?.message || 'Erro ao consultar saldos Twitch.';
    console.error('[PokéDeck] Erro em checarSaldosTwitchMain:', e);
  } finally {
    twitchState.checking = false;
    broadcastBonusState();
  }
  return buildBonusSnapshot();
}

async function resgatarTwitchMain(targetAccountId = null, { forceIgnoreDedup = false } = {}) {
  if (twitchState.redeeming) return { ok: false, error: 'Resgate Twitch já está em andamento.' };
  if (IS_MINI && process.platform === 'linux') {
    const sysRam = lerRamSistemaMb();
    const availMb = Number(sysRam.availMb ?? Math.max(0, (sysRam.totalMb || 0) - (sysRam.usedMb || 0)));
    if (sysRam.totalMb > 0 && availMb < 140) {
      const msg = `MemAvailable crítica no Mini-PC (${availMb} MB) — resgate Twitch adiado p/ proteger o farm.`;
      twitchState.error = msg;
      broadcastBonusState();
      return { ok: false, error: msg };
    }
  }
  twitchState.redeeming = true;
  twitchState.progressText = targetAccountId ? `Iniciando resgate (${targetAccountId.toUpperCase()})...` : 'Iniciando resgate Twitch...';
  twitchState.error = null;
  broadcastBonusState();
  const summary = [];
  try {
    const loaded = twitchKick.lerTokensContasSeguro(ROOT_PROJECT_DIR);
    if (!loaded.ok) {
      twitchState.error = loaded.error;
      return { ok: false, error: loaded.error };
    }
    const canais = twitchKick.carregarCanaisParceirosTwitch(app.getPath('userData'), []);
    const list = targetAccountId
      ? loaded.accounts.filter((a) => a.accountId === targetAccountId)
      : loaded.accounts;
    const bonusPrefs = twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs);
    const dedupWindowMs = forceIgnoreDedup ? 60_000 : 50 * 60_000;

    for (const item of list) {
      twitchState.progressText = `Consultando ${item.accountId.toUpperCase()}...`;
      broadcastBonusState();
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

      if (!bonusPrefs.twitchBonuses.length) {
        summary.push({ accountId: item.accountId, status: 'pendente', detail: 'Nenhum bônus Twitch marcado.' });
        continue;
      }

      const part = `persist:twitch-redeem-${item.accountId}`;
      let secretLureFeito = false;
      let resgatouAlgo = false;
      let resgatouXpNestaRodada = false;
      let canaisAbertos = 0;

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
        twitchState.progressText = `Resgatando ${item.accountId.toUpperCase()} em #${ch.canal}...`;
        broadcastBonusState();
        await twitchKick.injetarCookiesTwitchParticao(part, item.token, gql.usuario);
        const r = await twitchKick.resgatarNoPopoutTwitchElectron({
          partition: part,
          canal: ch.canal,
          alvos,
          ultraLightPopout: IS_MINI,
        });
        if (IS_MINI) {
          if (typeof global.gc === 'function') { try { global.gc(); } catch {} }
          await new Promise((resolve) => setTimeout(resolve, 1100));
        }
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
          let spentOnCh = 0;
          for (const res of r.results || []) {
            if (res.id === 'secret_lure_1h' && res.status === 'concluido') secretLureFeito = true;
            if (res.status === 'concluido') {
              resgatouAlgo = true;
              spentOnCh += Number(res.cost) || 0;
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
          // Atualiza imediatamente o saldo exibido na UI sem esperar a próxima GQL
          if (spentOnCh > 0 && twitchState.accounts[item.accountId]) {
            const accSt = twitchState.accounts[item.accountId];
            accSt.totalPoints = Math.max(0, Number(accSt.totalPoints || 0) - spentOnCh);
            const chEntry = (accSt.eligibleChannels || []).find((x) => x.canal === ch.canal);
            if (chEntry) chEntry.saldo = Math.max(0, Number(chEntry.saldo || 0) - spentOnCh);
          }
        }
      }

      if (!resgatouAlgo && !gql.canaisComSaldo.length) {
        const ng = gql.nextGoal;
        const detail = ng
          ? `Acumulando #${ng.canal}: ${ng.saldo}/${ng.targetCost} pts (-${ng.missing})`
          : 'Sem saldo para recompensas PokéIdle ativas.';
        summary.push({ accountId: item.accountId, status: 'concluido', detail });
      }
    }

    twitchState.lastCheckAt = Date.now();
    twitchState.lastRedeemAt = Date.now();
    agendarGravacaoConfig();
    if (!IS_MINI && remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      sincronizarBonusComMiniPc().catch(() => {});
    }
    return { ok: true, summary, state: buildBonusSnapshot() };
  } catch (e) {
    const msg = e?.message || String(e || 'Erro inesperado no resgate Twitch.');
    twitchState.error = msg;
    console.error('[PokéDeck] Erro em resgatarTwitchMain:', e);
    return { ok: false, error: msg, summary, state: buildBonusSnapshot() };
  } finally {
    twitchState.redeeming = false;
    twitchState.progressText = '';
    broadcastBonusState();
  }
}

async function tickAutoResgateTwitchMain() {
  if (IS_SMOKE || !routineSettings.autoRedeemTwitch || twitchAutoCheckBusy || twitchState.redeeming || twitchState.checking) return;
  // Enquanto o PC Principal estiver ligado com AUTO ON, ele faz o popout e sincroniza com o Mini-PC (0 gasto de RAM no Mini-PC!)
  if (isPcMasterHandlingTwitch()) return;
  twitchAutoCheckBusy = true;
  try {
    const snap = await checarSaldosTwitchMain();
    const bonusPrefs = twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs);
    if (!bonusPrefs.twitchBonuses.length) return;
    const accs = Object.values(snap?.twitch?.accounts || {});
    const precisaResgatar = accs.some((a) => {
      if (!a || !Array.isArray(a.eligibleChannels) || !a.eligibleChannels.length) return false;
      return a.eligibleChannels.some((ch) => twitchKick.selecionarAlvosTwitch({
        accountId: a.accountId,
        canal: ch.canal,
        saldo: ch.saldo,
        ledger: redeemLedger,
        allowedBonusIds: bonusPrefs.twitchBonuses,
        secretLureOnlyC1: bonusPrefs.secretLureOnlyC1,
        availableRewards: Array.isArray(ch.activeRewards) ? ch.activeRewards : null,
        dedupWindowMs: 50 * 60_000,
      }).length > 0);
    });
    if (precisaResgatar) {
      await resgatarTwitchMain(null);
    }
  } catch (e) {
    twitchState.error = e?.message || String(e || 'Erro no timer Twitch.');
    console.error('[PokéDeck] Erro em tickAutoResgateTwitchMain:', e);
    broadcastBonusState();
  } finally {
    twitchAutoCheckBusy = false;
  }
}

// ── Kick C1 Integrado (2 Lives em 2º plano · PC Principal ONLY · Liberado pelo ADM) ──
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

function getAllKickPartners() {
  const all = twitchKick.carregarCanaisParceirosKick(app.getPath('userData'), kickDiscoveredLive);
  const now = Date.now();
  const live = all.filter((o) => o && o.ativo !== false && o.aoVivo && !(kickOfflineUntilBySlug[o.slug] > now));
  return { all, live };
}

function getKickProbeWebContents() {
  for (const s of kickSlots) {
    if (s.active && s.view && !s.view.webContents.isDestroyed()) return s.view.webContents;
  }
  return null;
}

async function sondarParceirosKickSeNecessario(force = false) {
  if (!isKickAllowedHere()) return [];
  const wc = getKickProbeWebContents();
  if (!wc) return [];
  if (!force && kickDiscoveredLive.length >= 2 && Date.now() - kickDiscoveredLiveAt < 3 * 60_000) {
    return kickDiscoveredLive;
  }
  const { all } = getAllKickPartners();
  const slugs = all.map((p) => p.slug);
  const res = await twitchKick.sondarCanaisKickAoVivo({ webContents: wc, slugs, maxLive: 12 }).catch(() => null);
  if (res?.ok) {
    kickDiscoveredLive = Array.isArray(res.live) ? res.live : [];
    kickDiscoveredLiveAt = Date.now();
    const now = Date.now();
    for (const offSlug of res.offline || []) {
      kickOfflineUntilBySlug[offSlug] = now + 8 * 60_000;
    }
    for (const lv of kickDiscoveredLive) {
      delete kickOfflineUntilBySlug[lv.slug];
    }
    try {
      const updatedList = all.map((p) => {
        const found = kickDiscoveredLive.find((x) => x.slug === p.slug);
        if (found) return { ...p, nome: found.nome || p.nome, aoVivo: true };
        if ((res.offline || []).includes(p.slug)) return { ...p, aoVivo: false };
        return p;
      });
      twitchKick.salvarCanaisParceirosKick(app.getPath('userData'), updatedList);
    } catch {}
  }
  return kickDiscoveredLive;
}

function aguardarCargaSlotKick(slot, maxMs = 6000) {
  return new Promise((resolve) => {
    if (!slot?.view || slot.view.webContents.isDestroyed()) return resolve(false);
    const wc = slot.view.webContents;
    if (!wc.isLoadingMainFrame() && String(wc.getURL() || '').includes('kick.com')) return resolve(true);
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      wc.removeListener('did-finish-load', onDone);
      wc.removeListener('did-fail-load', onFail);
      resolve(ok);
    };
    const onDone = () => finish(true);
    const onFail = (_ev, code) => { if (code !== -3) finish(false); };
    const t = setTimeout(() => finish(false), maxMs);
    wc.once('did-finish-load', onDone);
    wc.once('did-fail-load', onFail);
  });
}

function verificarWatchdogVideoKick(slot, r) {
  if (!isKickAllowedHere() || !slot?.active || !slot.view || slot.view.webContents.isDestroyed() || !r) return;
  if (r.isLive !== true) {
    slot.videoStallCount = 0;
    return;
  }
  const vt = typeof r.videoTime === 'number' ? r.videoTime : 0;
  const ageMs = Date.now() - (slot.startedAt || 0);
  const stalledTime = slot.lastVideoTime > 0 && Math.abs(vt - slot.lastVideoTime) < 0.4;
  const playerDead = r.videoPlaying === false && ageMs > 45_000;
  if (vt > (slot.lastVideoTime || 0) + 0.4) {
    slot.lastVideoTime = vt;
    slot.videoStallCount = 0;
  } else if (stalledTime || playerDead) {
    slot.videoStallCount = (slot.videoStallCount || 0) + 1;
    if (slot.videoStallCount >= 2 && Date.now() - (slot.lastReloadAt || 0) > 3 * 60_000) {
      slot.videoStallCount = 0;
      slot.lastVideoTime = 0;
      slot.lastReloadAt = Date.now();
      try { slot.view.webContents.reload(); } catch {}
    }
  }
}

async function consultarSlotKickUnico(slot) {
  if (!isKickAllowedHere() || !slot || !slot.active || !slot.channelSlug || !slot.view || slot.view.webContents.isDestroyed()) return null;
  const bonusPrefs = twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs);
  const prevPts = slot.points;
  const r = await twitchKick.tentarResgateKickC1({
    webContents: slot.view.webContents,
    sessionRef: slot.view.webContents.session,
    isMini: IS_MINI,
    allowMiniKickTravel: isKickAllowedHere(),
    accountId: 'c1',
    channelSlug: slot.channelSlug,
    ledger: redeemLedger,
    allowedKickBonuses: bonusPrefs.kickBonuses,
    dryRun: true,
  });
  if (r.points != null) {
    if (prevPts != null && r.points > prevPts) slot.lastPointsGainAt = Date.now();
    slot.points = r.points;
  }
  if (typeof r.isLive === 'boolean') slot.isLive = r.isLive;
  if (typeof r.videoPlaying === 'boolean') slot.videoPlaying = r.videoPlaying;
  verificarWatchdogVideoKick(slot, r);
  if (r.viewers != null) slot.viewers = r.viewers;
  if (r.minMatchingCost != null) slot.minCost = r.minMatchingCost;
  slot.planned = r.planned || [];
  slot.status = r.status || 'pendente';
  slot.error = r.error || null;
  if (r.error && /login|cloudflare|captcha/i.test(String(r.error))) {
    kickC1State.status = 'atencao';
    kickC1State.error = r.error;
  } else if (r.ok && kickC1State.error && /login|cloudflare|captcha/i.test(String(kickC1State.error))) {
    kickC1State.error = null;
  }
  kickC1State.lastCheckAt = Date.now();
  broadcastBonusState();
  return r;
}

function escolherProximoCanalKick(excludeSlugs = new Set()) {
  const { all, live } = getAllKickPartners();
  const now = Date.now();
  const manuais = (Array.isArray(routineSettings.kickManualChannels) ? routineSettings.kickManualChannels : [])
    .map((s) => String(s || '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?kick\.com\//i, '').replace(/[/?#].*$/, ''))
    .filter((s) => s && !excludeSlugs.has(s) && !(kickOfflineUntilBySlug[s] > now));
  if (manuais.length) return { slug: manuais[0], nome: manuais[0] };
  const liveOk = live.filter((o) => !excludeSlugs.has(o.slug) && !(kickNoRewardUntilBySlug[o.slug] > now));
  if (liveOk.length) return { slug: liveOk[0].slug, nome: liveOk[0].nome || liveOk[0].slug };
  const liveAny = live.filter((o) => !excludeSlugs.has(o.slug));
  if (liveAny.length) return { slug: liveAny[0].slug, nome: liveAny[0].nome || liveAny[0].slug };
  const fallback = all.filter((o) => !excludeSlugs.has(o.slug) && !(kickOfflineUntilBySlug[o.slug] > now) && !(kickNoRewardUntilBySlug[o.slug] > now));
  if (fallback.length) return { slug: fallback[0].slug, nome: fallback[0].nome || fallback[0].slug };
  return null;
}

async function iniciarSlotKickEmbutido(slotIndex, slug, nome = '', showInsideDeck = false) {
  if (!isKickAllowedHere()) return { ok: false, error: 'Ative o Modo Viagem da Kick primeiro.' };
  const idx = Number(slotIndex) === 1 ? 1 : 0;
  if (idx >= getEffectiveMaxKickLives()) {
    return { ok: false, error: 'Modo Eco 1 Live ativo (apenas 1 live da Kick permitida no Mini-PC).' };
  }
  const slot = kickSlots[idx];
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'Janela principal indisponível.' };

  const cleanSlug = String(slug || '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?kick\.com\//i, '').replace(/[/?#].*$/, '');
  const targetUrl = cleanSlug ? `https://kick.com/${encodeURIComponent(cleanSlug)}` : 'https://kick.com/';

  const ses = session.fromPartition('persist:kick-c1');
  if (!kickSessionConfigured) {
    kickSessionConfigured = true;
    ses.setUserAgent(cleanUserAgent(ses.getUserAgent() || app.userAgentFallback));
    try {
      ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, cb) => {
        try {
          const host = new URL(details.url).hostname.replace(/^www\./, '');
          if (KICK_BLOCKED_AD_HOSTS.has(host)) return cb({ cancel: true });
        } catch {}
        cb({});
      });
    } catch {}
  }

  if (!slot.view || slot.view.webContents.isDestroyed()) {
    const view = new WebContentsView({
      webPreferences: {
        partition: 'persist:kick-c1',
        preload: KICK_PRELOAD_PATH,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    slot.view = view;
    view.webContents.setAudioMuted(true);
    view.webContents.setUserAgent(cleanUserAgent(view.webContents.getUserAgent() || app.userAgentFallback));
    view.webContents.on('did-finish-load', () => {
      slot._ecoCssKey = null;
      atualizarCssEcoKickSlot(slot, kickVisibleSlot === idx).catch(() => {});
      // Consulta imediata dos pontos/status 2.5s após carregar para sair de "Conectando..."
      const expectedSlug = slot.channelSlug;
      setTimeout(() => {
        if (!slot.active || slot.channelSlug !== expectedSlug || !slot.view || slot.view.webContents.isDestroyed()) return;
        if (slot.points == null && slot.isLive == null && !kickAutoRedeemBusy) {
          consultarSlotKickUnico(slot).catch(() => {});
        }
      }, 2500);
    });
    view.webContents.on('did-fail-load', (_ev, code, desc, _url, isMainFrame) => {
      if (!isMainFrame || code === -3 || !slot.active) return;
      slot.status = 'falha';
      slot.error = `Falha de rede Kick (${desc || code})`;
      broadcastBonusState();
    });
    view.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const parsed = new URL(url);
        if (/(kick\.com|cloudflare\.com)/i.test(parsed.hostname)) {
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              width: 560,
              height: 700,
              autoHideMenuBar: true,
              webPreferences: { partition: 'persist:kick-c1', nodeIntegration: false, contextIsolation: true, sandbox: true },
            },
          };
        }
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          shell.openExternal(url).catch(() => {});
        }
      } catch {}
      return { action: 'deny' };
    });
    try { mainWindow.contentView.addChildView(view); } catch {}
  }

  const changedUrl = slot.url !== targetUrl;
  slot.active = true;
  slot.channelSlug = cleanSlug;
  slot.channelName = nome || cleanSlug || 'kick.com';
  slot.url = targetUrl;
  slot.status = 'pendente';
  slot.error = null;
  if (changedUrl) {
    slot.points = null;
    slot.minCost = null;
    slot.isLive = null;
    slot.videoPlaying = null;
    slot.lastVideoTime = 0;
    slot.videoStallCount = 0;
    slot.startedAt = Date.now();
  }
  slot._ecoCssKey = null;

  if (showInsideDeck) kickVisibleSlot = idx;
  atualizarBoundsViews();
  if (changedUrl || !String(slot.view.webContents.getURL() || '').includes('kick.com')) {
    slot.view.webContents.loadURL(targetUrl).catch((e) => {
      slot.status = 'falha';
      slot.error = e?.message || 'Erro ao carregar Kick.';
      broadcastBonusState();
    });
  }

  broadcastBonusState();
  return { ok: true, slotIndex: idx, channelSlug: cleanSlug };
}

async function fecharLiveKickC1(slotIndex = null, manual = false) {
  if (manual && slotIndex == null) kickManuallyStopped = true;
  const indices = slotIndex == null ? [0, 1] : [Number(slotIndex) === 1 ? 1 : 0];
  for (const idx of indices) {
    const s = kickSlots[idx];
    if (s.view) {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.contentView.removeChildView(s.view);
        }
      } catch {}
      try {
        if (!s.view.webContents.isDestroyed()) s.view.webContents.close({ waitForBeforeUnload: false });
      } catch {}
      s.view = null;
    }
    s.active = false;
    s.channelSlug = '';
    s.channelName = '';
    s.points = null;
    s.planned = [];
    s.isLive = null;
    s.videoPlaying = null;
    s.status = 'pendente';
    s.error = null;
    s._ecoCssKey = null;
    if (kickVisibleSlot === idx) kickVisibleSlot = null;
  }
  atualizarBoundsViews();
  broadcastBonusState();
  return { ok: true };
}

function mostrarOuOcultarKickNoDeck(slotIndex = 0) {
  if (!isKickAllowedHere()) return { ok: false, error: 'Ative o Modo Viagem da Kick (1 Live Eco) primeiro.' };
  const idx = Number(slotIndex) === 1 ? 1 : 0;
  const s = kickSlots[idx];
  if (!s.active || !s.view || s.view.webContents.isDestroyed()) {
    return { ok: false, error: 'Live Kick inativa neste slot. Clique em Iniciar primeiro.' };
  }
  const nextVisible = kickVisibleSlot === idx ? null : idx;
  kickVisibleSlot = nextVisible;
  if (IS_MINI && mainWindow && !mainWindow.isDestroyed()) {
    if (nextVisible != null) {
      miniVisibleAccountId = null;
      try {
        const [curW, curH] = mainWindow.getSize();
        if (curW < 1080 || curH < 780) mainWindow.setSize(Math.max(curW, 1080), Math.max(curH, 780));
      } catch {}
    } else {
      try { mainWindow.setSize(780, 560); } catch {}
    }
    enviarParaUI('hub:request-bounds', true);
  }
  atualizarBoundsViews();
  broadcastBonusState();
  if (IS_MINI) broadcastAccountsState();
  return { ok: true, visibleSlot: kickVisibleSlot };
}

async function garantirLivesKickC1Ativas({ allowStartWhenEmpty = false, forceProbe = false, showInsideDeck = false } = {}) {
  const maxLives = getEffectiveMaxKickLives();
  if (!isKickAllowedHere() || maxLives <= 0 || kickManuallyStopped) return false;
  if (maxLives < 2 && kickSlots[1]?.active) {
    await fecharLiveKickC1(1, false);
  }
  const targetSlots = kickSlots.slice(0, maxLives);
  let changed = false;
  const activeCount = targetSlots.filter((s) => s.active && s.view && !s.view.webContents.isDestroyed()).length;
  if (activeCount === 0 && !allowStartWhenEmpty) return false;

  const cleanSlug = (s) => String(s || '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?kick\.com\//i, '').replace(/[/?#].*$/, '');
  const manuais = (Array.isArray(routineSettings.kickManualChannels) ? routineSettings.kickManualChannels : []).map(cleanSlug).filter(Boolean);
  const hasAllManuals = manuais.length >= maxLives;

  // Fluxo 100% SEQUENCIAL (sem setTimeout paralelo colidindo com resgatarKickC1Main!):
  if (!hasAllManuals && (forceProbe || kickDiscoveredLive.length < maxLives || Date.now() - kickDiscoveredLiveAt > 3 * 60_000)) {
    if (activeCount === 0) {
      const seed = escolherProximoCanalKick(new Set());
      if (seed) {
        await iniciarSlotKickEmbutido(0, seed.slug, seed.nome, showInsideDeck);
        await aguardarCargaSlotKick(kickSlots[0], 6000);
        changed = true;
      }
    }
    await sondarParceirosKickSeNecessario(forceProbe || kickDiscoveredLive.length < maxLives);
  }

  const liveSet = new Set(kickDiscoveredLive.map((x) => x.slug));
  const used = new Set();
  for (const s of targetSlots) {
    const alive = s.active && s.view && !s.view.webContents.isDestroyed();
    const cur = cleanSlug(s.channelSlug);
    const manualSlot = manuais[s.index] || '';
    const isOfflineKnown = s.isLive === false || (cur && kickOfflineUntilBySlug[cur] > Date.now()) || (liveSet.size >= maxLives && cur && !manualSlot && !liveSet.has(cur));
    const isNoReward = cur && kickNoRewardUntilBySlug[cur] > Date.now();
    if (alive && cur && !isOfflineKnown && !isNoReward && !used.has(cur)) {
      used.add(cur);
    }
  }

  for (const s of targetSlots) {
    const alive = s.active && s.view && !s.view.webContents.isDestroyed();
    const cur = cleanSlug(s.channelSlug);
    const manualSlot = manuais[s.index] || '';
    if (manualSlot) {
      if (!alive || cur !== manualSlot) {
        used.add(manualSlot);
        await iniciarSlotKickEmbutido(s.index, manualSlot, manualSlot, showInsideDeck && s.index === 0);
        await aguardarCargaSlotKick(s, 5500);
        changed = true;
      }
      continue;
    }
    if (alive && cur && used.has(cur)) continue;
    const pick = escolherProximoCanalKick(used);
    if (pick && (!alive || pick.slug !== cur)) {
      used.add(pick.slug);
      await iniciarSlotKickEmbutido(s.index, pick.slug, pick.nome, showInsideDeck && s.index === 0);
      await aguardarCargaSlotKick(s, 5500);
      changed = true;
    }
  }
  return changed;
}

async function rotacionarSlotKick(slotIndex = 0) {
  if (!isKickAllowedHere()) return { ok: false, error: 'Kick desativado neste modo.' };
  const idx = Number(slotIndex) === 1 ? 1 : 0;
  if (idx >= getEffectiveMaxKickLives()) return { ok: false, error: 'Slot 2 desativado no Modo 1 Live Eco.' };
  const s = kickSlots[idx];
  if (s.channelSlug) kickOfflineUntilBySlug[s.channelSlug] = Date.now() + 3 * 60_000;
  await sondarParceirosKickSeNecessario(true);
  const used = new Set(kickSlots.filter((x) => x.active && x.channelSlug).map((x) => x.channelSlug));
  const pick = escolherProximoCanalKick(used);
  if (!pick) return { ok: false, error: 'Nenhum outro parceiro Kick encontrado agora.' };
  const res = await iniciarSlotKickEmbutido(idx, pick.slug, pick.nome, kickVisibleSlot === idx);
  await aguardarCargaSlotKick(s, 5500);
  await consultarSlotKickUnico(s);
  return { ...res, state: buildBonusSnapshot() };
}

async function iniciarLivesKickC1Main({ showInsideDeck = false } = {}) {
  if (IS_MINI && getMiniKickMaxLives() === 0) {
    routineSettings.miniKickMaxLives = 1;
    routineSettings.autoRedeemKickC1 = true;
    agendarGravacaoConfig();
  }
  kickManuallyStopped = false;
  kickC1State.error = null;
  await garantirLivesKickC1Ativas({ allowStartWhenEmpty: true, forceProbe: true, showInsideDeck });
  await new Promise((r) => setTimeout(r, 1500));
  await consultarPontosKickC1Main();
  return { ok: true, state: buildBonusSnapshot() };
}

async function consultarPontosKickC1Main() {
  if (!isKickAllowedHere()) return { ok: false, error: 'Kick desativado neste modo.' };
  for (const s of kickSlots.slice(0, getEffectiveMaxKickLives())) {
    if (!s.active || !s.channelSlug || !s.view || s.view.webContents.isDestroyed()) continue;
    await consultarSlotKickUnico(s);
  }
  return { ok: true, state: buildBonusSnapshot() };
}

async function resgatarKickC1Main({ silentIfBelowCost = false, sweepOtherPartners = false } = {}) {
  if (!isKickAllowedHere()) return { ok: false, error: 'Kick desativado neste modo.' };
  const bonusPrefs = twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs);
  const allResults = [];
  let anyRedeemed = false;
  let lastErr = null;

  for (const s of kickSlots.slice(0, getEffectiveMaxKickLives())) {
    if (!s.active || !s.channelSlug || !s.view || s.view.webContents.isDestroyed()) continue;
    const prevPts = s.points;
    const r = await twitchKick.tentarResgateKickC1({
      webContents: s.view.webContents,
      sessionRef: s.view.webContents.session,
      isMini: IS_MINI,
      allowMiniKickTravel: isKickAllowedHere(),
      accountId: 'c1',
      channelSlug: s.channelSlug,
      ledger: redeemLedger,
      allowedKickBonuses: bonusPrefs.kickBonuses,
      dryRun: false,
      silentIfBelowCost,
    });
    if (r.points != null) {
      if (prevPts != null && r.points > prevPts) s.lastPointsGainAt = Date.now();
      s.points = r.points;
    }
    if (typeof r.isLive === 'boolean') s.isLive = r.isLive;
    if (typeof r.videoPlaying === 'boolean') s.videoPlaying = r.videoPlaying;
    verificarWatchdogVideoKick(s, r);
    if (r.viewers != null) s.viewers = r.viewers;
    if (r.minMatchingCost != null) s.minCost = r.minMatchingCost;
    if (r.hasMatchingReward === false && r.isLive !== false) {
      kickNoRewardUntilBySlug[s.channelSlug] = Date.now() + 20 * 60_000;
    }
    s.status = r.status || 'pendente';
    s.error = r.error || null;
    if (r.error) lastErr = r.error;
    for (const item of r.results || []) {
      allResults.push(item);
      if (item.bonusId !== 'kick_balance') {
        if (item.status === 'concluido') anyRedeemed = true;
        redeemLedger = routines.registrarResgateLedger(redeemLedger, item);
      }
    }
  }

  // Varredura dos 33+ parceiros oficiais para resgatar qualquer saldo >= 200 acumulado em outros canais!
  const probeWc = getKickProbeWebContents();
  if (sweepOtherPartners && probeWc) {
    lastKickPartnerSweepAt = Date.now();
    const activeSlugs = new Set(kickSlots.filter((s) => s.active && s.channelSlug).map((s) => s.channelSlug));
    const { all } = getAllKickPartners();
    const otherSlugs = all.map((p) => p.slug).filter((slug) => !activeSlugs.has(slug));
    const sweep = await twitchKick.varrerSaldosParceirosKick({
      webContents: probeWc,
      sessionRef: probeWc.session,
      slugs: otherSlugs,
      minPoints: 200,
    }).catch(() => null);
    if (sweep?.ok && Array.isArray(sweep.ready)) {
      for (const hit of sweep.ready.slice(0, 6)) {
        const rOther = await twitchKick.tentarResgateKickC1({
          webContents: probeWc,
          sessionRef: probeWc.session,
          isMini: IS_MINI,
          allowMiniKickTravel: isKickAllowedHere(),
          accountId: 'c1',
          channelSlug: hit.slug,
          ledger: redeemLedger,
          allowedKickBonuses: bonusPrefs.kickBonuses,
          dryRun: false,
          silentIfBelowCost: true,
        });
        for (const item of rOther.results || []) {
          if (item.bonusId !== 'kick_balance') {
            allResults.push(item);
            if (item.status === 'concluido') anyRedeemed = true;
            redeemLedger = routines.registrarResgateLedger(redeemLedger, item);
          }
        }
      }
    }
  }

  kickC1State.lastCheckAt = Date.now();
  if (anyRedeemed) {
    kickC1State.lastRedeemAt = Date.now();
    kickC1State.status = 'concluido';
    kickC1State.error = null;
    agendarGravacaoConfig();
  } else if (lastErr) {
    kickC1State.status = 'atencao';
    kickC1State.error = lastErr;
  }
  broadcastBonusState();
  return { ok: anyRedeemed || !lastErr, results: allResults, error: lastErr, state: buildBonusSnapshot() };
}

async function tickAutoResgateKickC1() {
  if (IS_SMOKE || kickAutoRedeemBusy) return;
  if (IS_MINI) {
    if (getMiniKickMaxLives() === 0) {
      if (kickSlots.some((s) => s.active)) await fecharLiveKickC1(null, false);
      return;
    }
    // Se o PC Principal está ligado cuidando da Kick, Mini-PC fecha sua live local (0 CPU duplicado!)
    if (isPcMasterHandlingKick()) {
      if (kickSlots.some((s) => s.active)) await fecharLiveKickC1(null, false);
      kickC1State.status = 'concluido';
      kickC1State.error = 'PC Principal ativo c/ Kick (Mini-PC em espera 0 CPU).';
      broadcastBonusState();
      return;
    }
    // Disjuntor de proteção de hardware no Mini-PC (protege as 4 hunts do PokeIdle se faltar RAM ou aquecer)
    const sysRam = lerRamSistemaMb();
    const availMb = Number(sysRam.availMb ?? Math.max(0, (sysRam.totalMb || 0) - (sysRam.usedMb || 0)));
    const tempC = lerTempCpuLinux();
    if ((sysRam.totalMb > 0 && availMb < 380) || (tempC != null && tempC >= 84)) {
      if (kickSlots.some((s) => s.active)) await fecharLiveKickC1(null, false);
      kickC1State.status = 'atencao';
      kickC1State.error = `Kick pausada p/ proteger Mini-PC (Livre ${availMb} MB${tempC != null ? ` · ${tempC}°C` : ''}).`;
      broadcastBonusState();
      return;
    }
  }
  if (!routineSettings.autoRedeemKickC1 || kickManuallyStopped) return;
  kickAutoRedeemBusy = true;
  try {
    const changed = await garantirLivesKickC1Ativas({ allowStartWhenEmpty: true });
    const hasActive = kickSlots.some((s) => s.active && s.channelSlug && s.view && !s.view.webContents.isDestroyed());
    if (!hasActive) return;
    if (changed) {
      await new Promise((r) => setTimeout(r, 2000));
    }
    const sweepDue = Date.now() - lastKickPartnerSweepAt >= 3 * 60_000;
    await resgatarKickC1Main({ silentIfBelowCost: true, sweepOtherPartners: sweepDue });
  } catch (e) {
    kickC1State.error = e?.message || String(e || 'Erro no timer automático da Kick.');
    console.error('[PokéDeck] Erro em tickAutoResgateKickC1:', e);
    broadcastBonusState();
  } finally {
    kickAutoRedeemBusy = false;
  }
}

function buildBonusSnapshot() {
  const kickAllowed = isKickAllowedHere();
  const maxKickLives = getEffectiveMaxKickLives();
  const { all: kickAll, live: kickLive } = kickAllowed ? getAllKickPartners() : { all: [], live: [] };
  const ledgerList = Object.values(redeemLedger || {})
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .slice(0, 30);
  const activeKickSlots = kickSlots.filter((s) => kickAllowed && s.active && s.view && !s.view.webContents.isDestroyed());

  const bonusPrefsNow = twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs);
  const nowMs = Date.now();
  const enrichedTwitchAccounts = {};
  for (const [accId, rawAcc] of Object.entries(twitchState.accounts || {})) {
    if (!rawAcc) continue;
    const readyNow = Array.isArray(rawAcc.eligibleChannels) && rawAcc.eligibleChannels.some((ch) =>
      twitchKick.selecionarAlvosTwitch({
        accountId: accId,
        canal: ch.canal,
        saldo: ch.saldo,
        ledger: redeemLedger,
        allowedBonusIds: bonusPrefsNow.twitchBonuses,
        secretLureOnlyC1: bonusPrefsNow.secretLureOnlyC1,
        availableRewards: Array.isArray(ch.activeRewards) ? ch.activeRewards : null,
        dedupWindowMs: 50 * 60_000,
        nowMs,
      }).length > 0,
    );
    // Calcula quanto tempo falta usando a duração real do último bônus XP concluído (1h / 3h / 5h / 10h)
    let maxEndTs = 0;
    for (const entry of Object.values(redeemLedger || {})) {
      if (entry && entry.platform === 'twitch' && entry.accountId === accId && entry.status === 'concluido') {
        const durMs = twitchKick.duracaoCooldownBonusTwitchMs(entry.bonusId, 54 * 60_000);
        const endTs = (Number(entry.ts) || 0) + durMs;
        if (endTs > maxEndTs) maxEndTs = endTs;
      }
    }
    const cooldownMinLeft = (!readyNow && maxEndTs > nowMs)
      ? Math.max(1, Math.ceil((maxEndTs - nowMs) / 60_000))
      : 0;
    enrichedTwitchAccounts[accId] = {
      ...rawAcc,
      readyNow,
      cooldownMinLeft,
    };
  }

  return {
    updatedAt: nowMs,
    isMini: IS_MINI,
    autoRedeemTwitch: !!routineSettings.autoRedeemTwitch,
    autoRedeemKickC1: kickAllowed && !!routineSettings.autoRedeemKickC1,
    miniKickMaxLives: getMiniKickMaxLives(),
    forceMiniLocalTwitch: !!routineSettings.forceMiniLocalTwitch,
    coordinator: {
      pcHandlingTwitch: isPcMasterHandlingTwitch(),
      pcHandlingKick: isPcMasterHandlingKick(),
      pcOnline: IS_MINI ? (nowMs - pcMasterSync.lastAt < 95_000) : true,
      pcAutoTwitch: IS_MINI ? !!pcMasterSync.autoTwitch : !!routineSettings.autoRedeemTwitch,
      pcLastSyncAt: pcMasterSync.lastAt,
      pcKickActiveCount: IS_MINI ? pcMasterSync.kickActiveCount : activeKickSlots.length,
      pcKickSlots: IS_MINI ? pcMasterSync.kickSlots : [],
    },
    bonusPrefs: bonusPrefsNow,
    kickManualChannels: Array.isArray(routineSettings.kickManualChannels) ? routineSettings.kickManualChannels.slice(0, 2) : ['', ''],
    twitchCatalog: twitchKick.RECOMPENSAS_TWITCH_CATALOGO.map((r) => ({ id: r.id, nome: r.nomeCurto, custo: r.custo, group: r.group })),
    kickCatalog: twitchKick.KICK_BONUS_CATALOGO.map((r) => ({ id: r.id, nome: r.nome })),
    twitch: {
      checking: !!twitchState.checking,
      redeeming: !!twitchState.redeeming,
      progressText: twitchState.progressText || '',
      lastCheckAt: twitchState.lastCheckAt,
      lastRedeemAt: twitchState.lastRedeemAt,
      error: twitchState.error,
      accounts: enrichedTwitchAccounts,
    },
    kick: {
      allowed: kickAllowed,
      miniKickMaxLives: getMiniKickMaxLives(),
      accountId: 'c1',
      maxLives: maxKickLives,
      activeCount: activeKickSlots.length,
      liveOpen: activeKickSlots.length > 0,
      visibleSlot: kickVisibleSlot,
      slots: kickSlots.map((s) => ({
        index: s.index,
        active: kickAllowed && s.active && !!s.view && !s.view.webContents.isDestroyed(),
        visible: kickVisibleSlot === s.index,
        channelSlug: s.channelSlug,
        channelName: s.channelName,
        points: s.points,
        minCost: s.minCost || null,
        planned: s.planned || [],
        isLive: s.isLive,
        viewers: s.viewers || 0,
        videoPlaying: s.videoPlaying,
        lastPointsGainAt: s.lastPointsGainAt || 0,
        status: !kickAllowed ? 'atencao' : s.status,
        error: !kickAllowed ? 'Modo Viagem Kick desligado.' : s.error,
      })),
      status: !kickAllowed ? 'atencao' : kickC1State.status,
      error: !kickAllowed ? 'Modo Viagem Kick desligado no Mini-PC (ative 1 Live Eco p/ viajar).' : kickC1State.error,
      lastCheckAt: kickC1State.lastCheckAt,
      lastRedeemAt: kickC1State.lastRedeemAt,
      liveChannels: kickLive,
      allChannels: kickAll,
    },
    ledger: ledgerList,
  };
}

// ── Tracker PvP público oficial (HTTP GET externo — zero contato com a aba do jogo) ──
async function consultarTrackerPvp(nickOverride = '') {
  const nick = String(nickOverride || pvpTrackerState.nick || 'sucodesaco').trim().replace(/[^a-zA-Z0-9_.\- ]/g, '').slice(0, 24);
  if (!nick) return { ...pvpTrackerState };
  pvpTrackerState.nick = nick;
  if (IS_SMOKE) return { ...pvpTrackerState };
  try {
    const r = await fetch(`https://pokeidle.io/tracker/api/jogador?nick=${encodeURIComponent(nick)}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || d.erro) {
      pvpTrackerState.error = d?.erro || `HTTP ${r.status}`;
      pvpTrackerState.updatedAt = Date.now();
    } else {
      const rank = d.rank || {};
      const partidas = Array.isArray(d.ultimasPartidas) ? d.ultimasPartidas : (Array.isArray(d.partidas) ? d.partidas : []);
      pvpTrackerState = {
        nick: d.jogador?.nick || nick,
        posicao: rank.posicao ?? null,
        pontos: rank.pontos ?? null,
        tierNome: rank.tier?.nome || rank.tierNome || rank.tierId || '',
        vitorias: rank.vitorias ?? null,
        derrotas: rank.derrotas ?? null,
        winrate: rank.winrate ?? ((rank.vitorias != null && rank.derrotas != null && (rank.vitorias + rank.derrotas) > 0) ? rank.vitorias / (rank.vitorias + rank.derrotas) : null),
        decaiEm: rank.decaiEm ?? null,
        ultimasPartidas: partidas.slice(0, 6).map((p) => ({
          venci: !!(p.venci ?? p.vitoria ?? p.ganhou),
          oponente: String(p.oponente || p.adversario || p.nick || '?'),
          delta: Number(p.delta ?? p.deltaPontos ?? 0),
          em: p.criadoEm || p.em || null,
        })),
        updatedAt: Date.now(),
        error: null,
      };
      if (!IS_MINI) {
        try {
          getPvpStudy().ingestTrackerPayload(d);
          broadcastPvpStudy();
        } catch (e) {
          console.error('[PokéDeck] Erro ao atualizar estudo PvP:', e?.message || e);
        }
      }
    }
  } catch (e) {
    pvpTrackerState.error = e?.message || 'Falha ao consultar Tracker PvP';
    pvpTrackerState.updatedAt = Date.now();
  }
  broadcastPvpTracker();
  return { ...pvpTrackerState };
}

// ── Calculadora PvP & XP (100% Offline, compartilhada Desktop + Mobile) ──────
function executarCalcOffline(body = {}) {
  const mode = String(body?.mode || 'pvp-sim');
  if (mode !== 'xp-eta') {
    ensurePokedexLoaded();
  }
  if (mode === 'xp-eta') {
    const currentLevel = Math.max(1, Number(body.currentLevel) || 1);
    const targetLevel = Math.max(1, Number(body.targetLevel) || currentLevel + 100);
    const rateRaw = body.xpRatePerHour != null ? body.xpRatePerHour : body.xpRateText;
    const rateUnit = String(body.xpRateUnit || 'hour');
    const xpRatePerHour = typeof rateRaw === 'number'
      ? rateRaw
      : (evaluator.parseTaxaXp(String(rateRaw || ''), rateUnit) || 0);
    if (!(xpRatePerHour > 0)) {
      return { ok: false, error: 'Informe uma taxa de XP válida (ex.: 1.4B ou 450M/h).' };
    }
    const res = evaluator.calcularTempoParaNivelXp({
      currentLevel,
      currentXp: body.currentXp != null && Number(body.currentXp) > 0 ? Number(body.currentXp) : null,
      targetLevel,
      xpRatePerHour,
      eventBonusPct: Number(body.eventBonusPct) || 0,
      rateIncludesEvent: body.rateIncludesEvent !== false,
      eventRemainingHours: body.eventRemainingHours != null && body.eventRemainingHours !== '' ? Number(body.eventRemainingHours) : null,
      simEventBonusPct: body.simEventBonusPct != null && body.simEventBonusPct !== '' ? Number(body.simEventBonusPct) : null,
    });
    return { ok: true, mode: 'xp-eta', result: res };
  }

  if (mode === 'parse-ficha') {
    const parsed = evaluator.parseFichaTexto(String(body.fichaText || ''), pokedexData);
    if (!parsed || !parsed.speciesId) {
      return { ok: false, error: 'Não foi possível reconhecer a ficha colada.' };
    }
    const evolutions = evaluator.listarDestinosEvolucao(parsed.speciesId, pokedexData).map((e) => ({
      id: e.id,
      nome: e.name || e.nome || `#${e.id}`,
      isSelf: !!e.isSelf,
      isFinal: !!e.isFinal,
      isMega: !!e.isMega,
      alc: Number(e.alc) || 1,
      tipos: e.tipos || [],
    }));
    return { ok: true, mode: 'parse-ficha', parsed, evolutions };
  }

  // mode === 'pvp-sim'
  let ficha = null;
  if (body.fichaText && String(body.fichaText).trim()) {
    ficha = evaluator.parseFichaTexto(String(body.fichaText), pokedexData);
  }
  const speciesId = Number(ficha?.speciesId || body.speciesId || 0);
  if (!speciesId || !pokedexData[String(speciesId)]) {
    return { ok: false, error: 'Selecione uma espécie válida ou cole uma ficha.' };
  }
  const evolutions = evaluator.listarDestinosEvolucao(speciesId, pokedexData).map((e) => ({
    id: e.id,
    nome: e.name || e.nome || `#${e.id}`,
    isSelf: !!e.isSelf,
    isFinal: !!e.isFinal,
    isMega: !!e.isMega,
    alc: Number(e.alc) || 1,
    tipos: e.tipos || [],
  }));
  const defaultTarget = evolutions.length === 2 ? evolutions[1].id : (evolutions.find((e) => !e.isSelf && !e.isMega)?.id || speciesId);
  const targetSpeciesId = Number(body.targetSpeciesId) || defaultTarget;
  const level = Math.max(1, Number(body.targetLevel) || Number(ficha?.level) || Number(body.level) || 3000);
  const pkInput = {
    speciesId,
    level: Number(ficha?.level || body.level || level),
    potencia: Number(ficha?.potencia || body.potencia || 1),
    quality: Number(ficha?.quality || body.quality || 1.0),
    shiny: ficha ? !!ficha.shiny : body.shiny !== false,
    comZmove: body.comZmove != null ? !!body.comZmove : !!ficha?.comZmove,
    ivs: ficha?.ivs || body.ivs || { hp: 20, atk: 20, def: 20, spAtk: 20, spDef: 20, speed: 20 },
    refino: ficha?.refino || body.refino || { hp: 0, atk: 0, def: 0, spAtk: 0, spDef: 0, speed: 0 },
  };
  const sim = evaluator.simularEvolucaoPvp(
    pkInput,
    targetSpeciesId,
    level,
    { withZMove: pkInput.comZmove, flipCatalog: flipCatalogData },
    pokedexData,
  );
  const allTargets = evolutions.map((evItem) => {
    const s = evaluator.simularEvolucaoPvp(pkInput, evItem.id, level, { withZMove: pkInput.comZmove, flipCatalog: flipCatalogData }, pokedexData);
    return {
      id: evItem.id,
      nome: evItem.nome,
      isMega: !!evItem.isMega,
      isSelf: !!evItem.isSelf,
      alc: s.alc,
      tipos: s.tipos,
      poderSemZMove: s.poderSemZMove,
      poderComZMove: s.poderComZMove,
      poderAtivo: s.poderAtivo,
    };
  });

  return {
    ok: true,
    mode: 'pvp-sim',
    parsed: ficha,
    evolutions,
    sim,
    allTargets,
  };
}

// ── Mini-PC LAN / Tailscale & Painel Móvel ──────────────────────────────────
function buildLanStateSnapshot() {
  const net = lanBridge.getNetworkAddresses();
  const ts = lanBridge.detectTailscaleInfo(lanConfig.port, false, { nonBlocking: true });
  const urls = lanBridge.buildMobileUrls({
    port: lanConfig.port,
    lanIps: net.lanIps,
    tailscaleIp: ts.ip,
    tailscaleDns: ts.dnsName,
    tailscaleServeActive: ts.serveActive,
  });
  return {
    isMini: IS_MINI,
    enabled: !!lanConfig.enabled,
    listening: !!lanConfig.listening,
    port: lanConfig.port,
    token: lanConfig.token,
    ips: net.lanIps,
    error: lanConfig.error,
    mobileUrls: urls,
    remoteMiniConfig: { endpoint: remoteMiniConfig.endpoint, hasToken: !!remoteMiniConfig.token, token: remoteMiniConfig.token },
    remoteMiniOnline,
    remoteMiniLastSyncAt,
    remoteMiniState,
  };
}

function buildMobileState() {
  const metrics = getMetricsSnapshot();
  const bonus = buildBonusSnapshot();
  const listAccounts = ACCOUNT_SLOTS.map((s) => {
    const loc = accounts.get(s.id);
    const rem = !IS_MINI && Array.isArray(remoteMiniState?.accounts)
      ? remoteMiniState.accounts.find((x) => x.id === s.id)
      : null;
    const isOnMini = IS_MINI ? loc.connected : !!(remoteMiniOnline && rem?.connected);
    const isOnPc = !IS_MINI && loc.connected;
    const activeObj = IS_MINI ? loc : (rem?.connected ? rem : loc);
    const localFarm = getFarmMonitor().pollAccount(loc);
    const farm = (!IS_MINI && isOnMini && rem?.farm) ? rem.farm : localFarm;
    return {
      id: s.id,
      label: s.label,
      connected: IS_MINI ? loc.connected : (isOnMini || isOnPc),
      where: isOnMini ? 'mini-pc' : (isOnPc ? 'pc-principal' : 'offline'),
      onMini: isOnMini,
      onPc: isOnPc,
      connectedAt: activeObj?.connectedAt || 0,
      lastLoadedAt: activeObj?.lastLoadedAt || 0,
      loading: !!activeObj?.loading,
      loadError: activeObj?.loadError || null,
      title: activeObj?.title || '',
      videoMode: activeObj?.videoMode || 'headless',
      farm,
    };
  });

  return {
    updatedAt: Date.now(),
    hostMode: IS_MINI ? 'mini' : 'pc',
    safeMode: true,
    mini: IS_MINI ? {
      online: true,
      hostname: metrics.hostname,
      ramMb: metrics.ramMb,
      sysRamUsedMb: metrics.sysRamUsedMb,
      sysRamAvailMb: metrics.sysRamAvailMb,
      sysRamTotalMb: metrics.sysRamTotalMb,
      cpuPct: metrics.sysCpuPct || metrics.cpuPct,
      tempC: metrics.tempC,
      uptimeSec: metrics.uptimeSec,
    } : {
      online: remoteMiniOnline,
      hostname: remoteMiniState?.hostname || 'Mini-PC',
      ramMb: remoteMiniState?.ramMb || 0,
      sysRamUsedMb: remoteMiniState?.sysRamUsedMb || 0,
      sysRamAvailMb: remoteMiniState?.sysRamAvailMb || 0,
      sysRamTotalMb: remoteMiniState?.sysRamTotalMb || 0,
      cpuPct: remoteMiniState?.sysCpuPct || remoteMiniState?.cpuPct || 0,
      tempC: remoteMiniState?.tempC ?? null,
      lastSyncAt: remoteMiniLastSyncAt,
    },
    accounts: listAccounts,
    bonusPrefs: bonus.bonusPrefs,
    twitchCatalog: bonus.twitchCatalog,
    kickCatalog: bonus.kickCatalog,
    twitch: {
      autoEnabled: !!routineSettings.autoRedeemTwitch,
      checking: !!twitchState.checking,
      redeeming: !!twitchState.redeeming,
      progressText: twitchState.progressText || '',
      lastCheckAt: twitchState.lastCheckAt,
      lastRedeemAt: twitchState.lastRedeemAt,
      error: twitchState.error,
      coordinator: bonus.coordinator,
      accounts: bonus.twitch.accounts,
      ledger: bonus.ledger.slice(0, 15),
    },
    kick: {
      allowed: bonus.kick.allowed,
      miniKickMaxLives: bonus.kick.miniKickMaxLives,
      autoEnabled: bonus.autoRedeemKickC1,
      activeCount: bonus.kick.activeCount,
      maxLives: bonus.kick.maxLives,
      status: bonus.kick.status,
      error: bonus.kick.error,
      lastCheckAt: bonus.kick.lastCheckAt,
      lastRedeemAt: bonus.kick.lastRedeemAt,
      slots: bonus.kick.slots,
    },
    pvpTracker: { ...pvpTrackerState },
    speciesCount: Array.isArray(pokedexList) ? pokedexList.length : 1417,
  };
}

async function enviarContaUnicaParaMini(id) {
  if (!accounts.has(id)) return { ok: false, error: 'Conta inválida.' };
  if (!remoteMiniConfig.endpoint || !remoteMiniConfig.token) {
    return { ok: false, error: 'Configure o endereço e token do Mini-PC primeiro.' };
  }
  const wasLocal = !!accounts.get(id)?.connected;
  await desconectarConta(id);
  if (wasLocal) {
    // Aguarda 700ms para o WebSocket deste PC fechar no servidor do PokeIdle antes do Mini-PC abrir (evita erro 4001!)
    await new Promise((r) => setTimeout(r, 700));
  }
  return lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/connect', 'POST', { accountId: id, reload: true }, 9500);
}

async function handleMobileAction(body = {}) {
  const action = String(body?.action || '').trim();
  const accId = String(body?.accountId || '').trim().toLowerCase();
  const validAcc = accounts.has(accId);

  if (action === 'return-to-mini' || action === 'connect-account') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    if (IS_MINI) {
      await conectarConta(accId, { videoMode: 'headless', muted: true, reload: true });
      return { ok: true, message: `${accId.toUpperCase()} aberta/recarregada no Mini-PC!`, state: buildMobileState() };
    }
    if (remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      const r = await enviarContaUnicaParaMini(accId);
      await sincronizarMiniPc();
      return { ok: !!r?.ok, message: r?.ok ? `${accId.toUpperCase()} enviada ao Mini-PC!` : (r?.error || 'Mini-PC indisponível.'), error: r?.error || null, state: buildMobileState() };
    }
    return { ok: false, error: 'Mini-PC não configurado.' };
  }

  if (action === 'connect-all') {
    if (IS_MINI) {
      for (let i = 0; i < ACCOUNT_SLOTS.length; i++) {
        await conectarConta(ACCOUNT_SLOTS[i].id, { videoMode: 'headless', muted: true, reload: true });
        if (i + 1 < ACCOUNT_SLOTS.length) await new Promise((r) => setTimeout(r, 1500));
      }
      return { ok: true, message: 'Todas as 4 contas abertas/recarregadas no Mini-PC.', state: buildMobileState() };
    }
    if (remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      for (let i = 0; i < ACCOUNT_SLOTS.length; i++) {
        await enviarContaUnicaParaMini(ACCOUNT_SLOTS[i].id);
        if (i + 1 < ACCOUNT_SLOTS.length) await new Promise((r) => setTimeout(r, 1000));
      }
      await sincronizarMiniPc();
      return { ok: true, message: 'Todas as 4 contas enviadas ao Mini-PC.', state: buildMobileState() };
    }
    return { ok: false, error: 'Mini-PC não configurado.' };
  }

  if (action === 'reload-account') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    if (IS_MINI) {
      const r = await recarregarConta(accId);
      return { ok: !!r.ok, message: r.ok ? `${accId.toUpperCase()} recarregada.` : r.error, error: r.error || null, state: buildMobileState() };
    }
    if (remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      const r = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/command', 'POST', { action: 'reload', accountId: accId }, 8000);
      return { ok: !!r?.ok, message: r?.ok ? `${accId.toUpperCase()} recarregada no Mini-PC.` : r?.error, error: r?.error || null, state: buildMobileState() };
    }
    return { ok: false, error: 'Conta offline.' };
  }

  if (action === 'disconnect-account') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    if (IS_MINI) {
      await desconectarConta(accId);
      return { ok: true, message: `${accId.toUpperCase()} desconectada do Mini-PC.`, state: buildMobileState() };
    }
    if (remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/disconnect', 'POST', { accountId: accId }, 8000);
      await sincronizarMiniPc();
      return { ok: true, message: `${accId.toUpperCase()} desconectada do Mini-PC.`, state: buildMobileState() };
    }
    await desconectarConta(accId);
    return { ok: true, message: `${accId.toUpperCase()} desconectada.`, state: buildMobileState() };
  }

  if (action === 'peek-snapshot') {
    if (!validAcc) return { ok: false, statusCode: 400, error: 'Conta inválida.' };
    if (IS_MINI || accounts.get(accId)?.connected) {
      return capturarSnapshotConta(accId);
    }
    if (remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      return lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, `/api/snapshot?accountId=${encodeURIComponent(accId)}`, 'GET', null, 8000);
    }
    return { ok: false, error: `${accId.toUpperCase()} está offline.` };
  }

  if (action === 'twitch-toggle-auto') {
    routineSettings.autoRedeemTwitch = !routineSettings.autoRedeemTwitch;
    agendarGravacaoConfig();
    broadcastBonusState();
    if (!IS_MINI) sincronizarBonusComMiniPc().catch(() => {});
    return { ok: true, message: `Auto-resgate Twitch ${routineSettings.autoRedeemTwitch ? 'ATIVADO' : 'PAUSADO'}.`, state: buildMobileState() };
  }

  if (action === 'twitch-check') {
    await checarSaldosTwitchMain();
    return { ok: !twitchState.error, message: twitchState.error || 'Saldos Twitch atualizados via GraphQL!', error: twitchState.error || null, state: buildMobileState() };
  }

  if (action === 'twitch-redeem') {
    const r = await resgatarTwitchMain(validAcc ? accId : null, { forceIgnoreDedup: !!body.force });
    return { ok: !!r?.ok, message: r?.ok ? 'Resgate Twitch finalizado!' : (r?.error || 'Falha no resgate Twitch.'), error: r?.error || null, state: buildMobileState() };
  }

  if (action === 'update-bonus-prefs') {
    if (body.bonusPrefs && typeof body.bonusPrefs === 'object') {
      routineSettings.bonusPrefs = twitchKick.normalizarBonusPrefs({ ...routineSettings.bonusPrefs, ...body.bonusPrefs });
      agendarGravacaoConfig();
      broadcastBonusState();
      if (!IS_MINI) sincronizarBonusComMiniPc().catch(() => {});
    }
    return { ok: true, message: 'Preferências de bônus salvas!', state: buildMobileState() };
  }

  if (action === 'kick-set-mini-mode') {
    const nextMax = Number(body.maxLives) >= 2 ? 2 : (Number(body.maxLives) === 1 ? 1 : 0);
    if (IS_MINI) {
      routineSettings.miniKickMaxLives = nextMax;
      routineSettings.autoRedeemKickC1 = nextMax > 0;
      if (nextMax === 0) {
        await fecharLiveKickC1(null, true);
      } else {
        kickManuallyStopped = false;
        if (nextMax === 1 && kickSlots[1]?.active) await fecharLiveKickC1(1, false);
        tickAutoResgateKickC1().catch(() => {});
      }
      agendarGravacaoConfig();
      broadcastBonusState();
      return {
        ok: true,
        message: nextMax === 0 ? 'Kick C1 desligada no Mini-PC.' : `Modo Viagem Kick C1 ativado (${nextMax} live Eco 160p)!`,
        state: buildMobileState(),
      };
    }
    return { ok: true, message: 'No PC Principal a Kick já roda em 2 lives.', state: buildMobileState() };
  }

  if (action === 'kick-check') {
    const r = await consultarPontosKickC1Main();
    return { ok: !!r?.ok, message: r?.ok ? 'Pontos Kick C1 atualizados!' : (r?.error || 'Kick inativa.'), state: buildMobileState() };
  }

  if (action === 'kick-redeem') {
    const r = await resgatarKickC1Main({ silentIfBelowCost: false, sweepOtherPartners: true });
    return { ok: !!r?.ok, message: r?.ok ? 'Verificação/resgate Kick C1 concluído!' : (r?.error || 'Sem saldo p/ resgate Kick.'), state: buildMobileState() };
  }

  if (action === 'pvp-refresh') {
    await consultarTrackerPvp(body.nick || '');
    return { ok: !pvpTrackerState.error, message: pvpTrackerState.error || 'Tracker PvP atualizado!', state: buildMobileState() };
  }

  return { ok: false, statusCode: 400, error: `Ação desconhecida: ${action}` };
}

async function iniciarOuReiniciarServidorLan() {
  if (lanServer) {
    try { lanServer.close(); } catch {}
    lanServer = null;
    lanConfig.listening = false;
  }
  if (!lanConfig.enabled) {
    lanConfig.error = null;
    broadcastLanState();
    return { ok: true, listening: false };
  }
  lanServer = lanBridge.createLanServer({
    port: lanConfig.port,
    host: '0.0.0.0',
    token: lanConfig.token,
    handlers: {
      getState: () => ({
        mode: IS_MINI ? 'mini' : 'pc',
        isMini: IS_MINI,
        safeMode: true,
        ...getMetricsSnapshot(),
        accounts: getAccountsSnapshot(),
      }),
      connectAccount: (accId, body) => conectarConta(accId, { videoMode: IS_MINI ? 'headless' : undefined, muted: IS_MINI ? true : undefined, reload: !!body?.reload }),
      disconnectAccount: (accId) => desconectarConta(accId),
      runCommand: async (body) => {
        const act = String(body?.action || '');
        if (act === 'reload') return recarregarConta(body.accountId);
        if (act === 'clean-cache') return limparCacheHttpParticoes();
        if (act === 'bonus-sync') {
          pcMasterSync = {
            lastAt: Date.now(),
            autoTwitch: !!body.pcAutoRedeemTwitch,
            kickActiveCount: Number(body.pcKickActiveCount) || 0,
            kickSlots: Array.isArray(body.pcKickSlots) ? body.pcKickSlots.slice(0, 2) : [],
          };
          if (body.bonusPrefs && typeof body.bonusPrefs === 'object') {
            routineSettings.bonusPrefs = twitchKick.normalizarBonusPrefs(body.bonusPrefs);
          }
          if (body.redeemLedger && typeof body.redeemLedger === 'object') {
            redeemLedger = twitchKick.mesclarLedgersResgate(redeemLedger, body.redeemLedger);
          }
          if (
            body.twitchAccounts &&
            typeof body.twitchAccounts === 'object' &&
            Object.keys(body.twitchAccounts).length > 0 &&
            (Number(body.twitchLastCheckAt) || 0) >= (twitchState.lastCheckAt || 0) &&
            !twitchState.redeeming
          ) {
            twitchState.accounts = body.twitchAccounts;
            twitchState.lastCheckAt = Number(body.twitchLastCheckAt) || Date.now();
          }
          agendarGravacaoConfig();
          broadcastBonusState();
          return { ok: true, redeemLedger };
        }
        return { ok: false, statusCode: 400, error: `Comando não suportado: ${act}` };
      },
      captureSnapshot: (accId) => capturarSnapshotConta(accId),
      sendInput: () => ({ ok: false, error: 'Entrada remota desativada no modo 100% seguro.' }),
      getMobileState: () => buildMobileState(),
      returnToMini: (accId) => handleMobileAction({ action: 'return-to-mini', accountId: accId }),
      mobileAction: (body) => handleMobileAction(body),
      mobileCalc: (body) => executarCalcOffline(body),
    },
  });
  const res = await lanServer.start();
  lanConfig.listening = !!res.ok;
  lanConfig.ips = res.ips || [];
  lanConfig.error = res.ok ? null : (res.error || 'Erro ao subir servidor LAN');
  broadcastLanState();
  return res;
}

async function sincronizarBonusComMiniPc() {
  if (IS_MINI || !remoteMiniConfig.endpoint || !remoteMiniConfig.token) return { ok: false };
  const payload = {
    action: 'bonus-sync',
    pcAutoRedeemTwitch: !!routineSettings.autoRedeemTwitch,
    pcKickActiveCount: kickSlots.filter((s) => s.active && s.view && !s.view.webContents.isDestroyed()).length,
    pcKickSlots: kickSlots
      .filter((s) => s.active && s.channelSlug)
      .map((s) => ({ slug: s.channelSlug, points: s.points, minCost: s.minCost || 200, isLive: s.isLive })),
    bonusPrefs: twitchKick.normalizarBonusPrefs(routineSettings.bonusPrefs),
    redeemLedger,
    twitchAccounts: twitchState.accounts,
    twitchLastCheckAt: twitchState.lastCheckAt,
  };
  const r = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/command', 'POST', payload, 4500);
  if (r && r.ok && r.redeemLedger && typeof r.redeemLedger === 'object') {
    const beforeCount = Object.keys(redeemLedger || {}).length;
    redeemLedger = twitchKick.mesclarLedgersResgate(redeemLedger, r.redeemLedger);
    if (Object.keys(redeemLedger).length !== beforeCount) {
      agendarGravacaoConfig();
      broadcastBonusState();
    }
  }
  return r || { ok: false };
}

async function sincronizarMiniPc() {
  if (IS_MINI || remoteMiniPollBusy || !remoteMiniConfig.endpoint || !remoteMiniConfig.token) return { ok: false };
  remoteMiniPollBusy = true;
  try {
    const r = await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/state', 'GET', null, 4500);
    if (r && r.ok) {
      remoteMiniOnline = true;
      remoteMiniLastSyncAt = Date.now();
      remoteMiniState = r;
      await sincronizarBonusComMiniPc().catch(() => {});
    } else {
      remoteMiniOnline = false;
    }
    broadcastAccountsState();
    broadcastLanState();
    return r || { ok: false };
  } finally {
    remoteMiniPollBusy = false;
  }
}

// ── IPC Handlers (limpos e tipados) ─────────────────────────────────────────
function registrarIpc() {
  ipcMain.handle('hub:get-init', () => {
    if (!IS_MINI) ensurePokedexLoaded();
    return {
      isMini: IS_MINI,
      safeMode: true,
      version: '2.1',
      activeAccountId,
      miniVisibleAccountId,
      migratedSessions: bootMigratedSessions,
      viewLayout,
      multiAutoZoom,
      uiSidebarOpen,
      accounts: getAccountsSnapshot(),
      bonus: buildBonusSnapshot(),
      pvpTracker: { ...pvpTrackerState },
      pvpStudy: !IS_MINI ? getPvpStudy().getSnapshot() : null,
      lan: buildLanStateSnapshot(),
      metrics: getMetricsSnapshot(),
      species: (!IS_MINI && Array.isArray(pokedexList))
        ? pokedexList.map((p) => ({ id: p.id, nome: p.nome, alc: p.alc, tipos: p.tipos }))
        : [],
    };
  });

  ipcMain.handle('hub:set-layout', async (_ev, layoutRaw) => {
    if (IS_MINI) return { ok: true, viewLayout: '1' };
    const next = String(layoutRaw || '1');
    if (!VALID_LAYOUTS.has(next)) return { ok: false, error: 'Layout inválido.' };
    viewLayout = next;
    kickVisibleSlot = null;
    // Ao escolher layout multi-conta, conecta automaticamente contas livres (nunca rouba contas rodando no Mini-PC!)
    const needed = next === '2' ? 2 : (next === '1+2' ? 3 : (next === '1+3' || next === '2x2' ? 4 : 1));
    const snap = getAccountsSnapshot();
    let connCount = snap.filter((a) => a.connected).length;
    for (const a of snap) {
      if (connCount >= needed) break;
      if (!a.connected && !a.onMini) {
        await conectarConta(a.id, { makeActive: false, videoMode: 'normal' });
        connCount++;
      }
    }
    // Garante vídeo visível nas contas necessárias do layout
    for (const id of getOrderedLayoutSlots().slice(0, needed)) {
      const acc = accounts.get(id);
      if (acc && acc.connected) acc.videoMode = 'normal';
    }
    atualizarBoundsViews();
    broadcastAccountsState();
    agendarGravacaoConfig();
    return { ok: true, viewLayout };
  });

  ipcMain.handle('hub:set-multi-zoom', (_ev, autoZoom) => {
    multiAutoZoom = !!autoZoom;
    atualizarBoundsViews();
    broadcastAccountsState();
    agendarGravacaoConfig();
    return { ok: true, multiAutoZoom };
  });

  ipcMain.on('hub:set-bounds', (_ev, bounds) => {
    if (bounds && typeof bounds === 'object') {
      uiBounds = {
        x: Number(bounds.x) || 0,
        y: Number(bounds.y) || 44,
        width: Number(bounds.width) || 800,
        height: Number(bounds.height) || 600,
      };
      atualizarBoundsViews();
    }
  });

  ipcMain.on('hub:set-sidebar-open', (_ev, open) => {
    uiSidebarOpen = !!open;
    agendarGravacaoConfig();
  });

  ipcMain.handle('hub:switch-account', async (_ev, accId) => {
    const id = String(accId || '').trim().toLowerCase();
    const acc = accounts.get(id);
    if (!acc) return { ok: false, error: 'Conta inválida.' };
    kickVisibleSlot = null;
    // Se a conta está rodando no Mini-PC, apenas foca o slot sem roubar a sessão (WebSocket 4001)!
    if (!acc.connected && isAccountRunningOnRemoteMini(id)) {
      activeAccountId = id;
      atualizarBoundsViews();
      broadcastAccountsState();
      agendarGravacaoConfig();
      return { ok: true, activeAccountId, onMini: true };
    }
    if (!acc.connected) {
      return conectarConta(id, { makeActive: true });
    }
    activeAccountId = id;
    atualizarBoundsViews();
    broadcastAccountsState();
    agendarGravacaoConfig();
    return { ok: true, activeAccountId };
  });

  ipcMain.handle('hub:connect-account', (_ev, accId, opts) => conectarConta(accId, opts || {}));
  ipcMain.handle('hub:disconnect-account', (_ev, accId) => desconectarConta(accId));
  ipcMain.handle('hub:reload-account', (_ev, accId) => recarregarConta(accId));

  ipcMain.handle('hub:set-video-mode', (_ev, accId, mode) => {
    if (IS_MINI) return { ok: true, mode: 'headless' };
    const nextMode = mode === 'headless' ? 'headless' : 'normal';
    if (viewLayout !== '1') {
      for (const a of accounts.values()) {
        if (a.connected) a.videoMode = nextMode;
      }
      if (nextMode === 'normal') kickVisibleSlot = null;
      atualizarBoundsViews();
      broadcastAccountsState();
      agendarGravacaoConfig();
      return { ok: true, all: true, videoMode: nextMode };
    }
    const id = String(accId || activeAccountId).trim().toLowerCase();
    const acc = accounts.get(id);
    if (!acc) return { ok: false };
    acc.videoMode = nextMode;
    if (acc.videoMode === 'normal') kickVisibleSlot = null;
    atualizarBoundsViews();
    broadcastAccountsState();
    agendarGravacaoConfig();
    return { ok: true, accountId: id, videoMode: acc.videoMode };
  });

  ipcMain.handle('hub:toggle-mute', (_ev, accId) => {
    const id = String(accId || activeAccountId).trim().toLowerCase();
    const acc = accounts.get(id);
    if (!acc) return { ok: false };
    acc.muted = !acc.muted;
    if (acc.view && !acc.view.webContents.isDestroyed()) {
      acc.view.webContents.setAudioMuted(acc.muted);
    }
    broadcastAccountsState();
    return { ok: true, accountId: id, muted: acc.muted };
  });

  ipcMain.handle('hub:clear-cache', () => limparCacheHttpParticoes());

  // ── Bônus Twitch & Kick ──
  ipcMain.handle('hub:get-bonus', () => buildBonusSnapshot());
  ipcMain.handle('hub:bonus-action', async (_ev, body = {}) => {
    const action = String(body?.action || '');
    if (action === 'check-twitch') return checarSaldosTwitchMain();
    if (action === 'redeem-twitch') return resgatarTwitchMain(body.accountId || null, { forceIgnoreDedup: !!body.force });
    if (action === 'toggle-auto-twitch') {
      routineSettings.autoRedeemTwitch = !routineSettings.autoRedeemTwitch;
      agendarGravacaoConfig();
      broadcastBonusState();
      if (!IS_MINI) sincronizarBonusComMiniPc().catch(() => {});
      return { ok: true, state: buildBonusSnapshot() };
    }
    if (action === 'toggle-force-mini-twitch') {
      routineSettings.forceMiniLocalTwitch = !routineSettings.forceMiniLocalTwitch;
      agendarGravacaoConfig();
      broadcastBonusState();
      return { ok: true, state: buildBonusSnapshot() };
    }
    if (action === 'toggle-auto-kick') {
      if (IS_MINI && getMiniKickMaxLives() === 0) {
        routineSettings.miniKickMaxLives = 1;
        routineSettings.autoRedeemKickC1 = true;
      } else {
        routineSettings.autoRedeemKickC1 = !routineSettings.autoRedeemKickC1;
      }
      if (routineSettings.autoRedeemKickC1) kickManuallyStopped = false;
      agendarGravacaoConfig();
      broadcastBonusState();
      if (routineSettings.autoRedeemKickC1) tickAutoResgateKickC1().catch(() => {});
      return { ok: true, state: buildBonusSnapshot() };
    }
    if (action === 'set-mini-kick-mode') {
      const nextMax = Number(body.maxLives) >= 2 ? 2 : (Number(body.maxLives) === 1 ? 1 : 0);
      routineSettings.miniKickMaxLives = nextMax;
      routineSettings.autoRedeemKickC1 = IS_MINI ? nextMax > 0 : routineSettings.autoRedeemKickC1;
      if (IS_MINI) {
        if (nextMax === 0) {
          await fecharLiveKickC1(null, true);
        } else {
          kickManuallyStopped = false;
          if (nextMax === 1 && kickSlots[1]?.active) await fecharLiveKickC1(1, false);
          tickAutoResgateKickC1().catch(() => {});
        }
      }
      agendarGravacaoConfig();
      broadcastBonusState();
      return { ok: true, state: buildBonusSnapshot() };
    }
    if (action === 'start-kick-c1') return iniciarLivesKickC1Main({ showInsideDeck: !!body.showInsideDeck });
    if (action === 'toggle-kick-view') return mostrarOuOcultarKickNoDeck(body.slotIndex ?? 0);
    if (action === 'rotate-kick-slot') return rotacionarSlotKick(body.slotIndex ?? 0);
    if (action === 'close-kick-c1') return fecharLiveKickC1(body.slotIndex ?? null, true);
    if (action === 'check-kick-points') return consultarPontosKickC1Main();
    if (action === 'redeem-kick-c1') return resgatarKickC1Main({ silentIfBelowCost: false, sweepOtherPartners: true });
    if (action === 'update-bonus-prefs') {
      if (body.bonusPrefs && typeof body.bonusPrefs === 'object') {
        routineSettings.bonusPrefs = twitchKick.normalizarBonusPrefs({ ...routineSettings.bonusPrefs, ...body.bonusPrefs });
      }
      if (Array.isArray(body.kickManualChannels)) {
        routineSettings.kickManualChannels = [
          String(body.kickManualChannels[0] || '').trim().toLowerCase(),
          String(body.kickManualChannels[1] || '').trim().toLowerCase(),
        ];
      }
      agendarGravacaoConfig();
      broadcastBonusState();
      if (!IS_MINI) sincronizarBonusComMiniPc().catch(() => {});
      return { ok: true, state: buildBonusSnapshot() };
    }
    return { ok: false, error: `Ação desconhecida: ${action}` };
  });

  // ── Calculadora PvP & XP + Tracker PvP Público ──
  ipcMain.handle('hub:calc', (_ev, body) => executarCalcOffline(body));
  ipcMain.handle('hub:pvp-tracker-refresh', (_ev, nick) => {
    if (typeof nick === 'string' && nick.trim()) {
      pvpTrackerState.nick = nick.trim().slice(0, 24);
      agendarGravacaoConfig();
    }
    return consultarTrackerPvp(pvpTrackerState.nick);
  });

  // ── Estudo de Posicionamento PvP (100% Manual · ZERO automação no jogo) ──
  ipcMain.handle('hub:pvp-study-get', () => (!IS_MINI ? getPvpStudy().getSnapshot() : null));
  ipcMain.handle('hub:pvp-study-action', async (_ev, body = {}) => {
    if (IS_MINI) return { ok: false, error: 'Estudo PvP disponível no PC Principal.' };
    const study = getPvpStudy();
    const act = String(body?.action || '');
    if (act === 'refresh-top200') {
      const r = await study.refreshTop200(!!body.force);
      broadcastPvpStudy();
      return { ...r, state: study.getSnapshot() };
    }
    if (act === 'preview') {
      const r = study.setPreviewFormation(body.casas, body.name);
      broadcastPvpStudy();
      return r;
    }
    if (act === 'mirror-preview') {
      const r = study.mirrorPreviewFormation();
      broadcastPvpStudy();
      return r;
    }
    if (act === 'reset-preview') {
      const r = study.resetPreviewToActive();
      broadcastPvpStudy();
      return r;
    }
    if (act === 'rodizio-preview-slot') {
      const r = study.previewRodizioSlot(body.slot);
      broadcastPvpStudy();
      return r;
    }
    if (act === 'rodizio-suggest-slot') {
      const r = study.suggestReplacementForRodizioSlot(body.slot);
      broadcastPvpStudy();
      return r;
    }
    if (act === 'rodizio-save-slot') {
      const r = study.savePreviewIntoRodizioSlot(body.slot, body);
      broadcastPvpStudy();
      return r;
    }
    if (act === 'rodizio-update-stats') {
      const r = study.updateRodizioSlotStats(body.slot, body);
      broadcastPvpStudy();
      return r;
    }
    if (act === 'rodizio-set-config') {
      const r = study.updateRodizioConfig(body);
      broadcastPvpStudy();
      return r;
    }
    if (act === 'mark-active') {
      const r = study.markFormationActive(body.casas, body.name);
      broadcastPvpStudy();
      return r;
    }
    if (act === 'import-json') {
      const r = study.importJsonSuggestion(body.text);
      broadcastPvpStudy();
      return r;
    }
    if (act === 'add-learning') {
      const r = study.addManualLearning(body.text);
      broadcastPvpStudy();
      return r;
    }
    if (act === 'copy-prompt') {
      const prompt = study.buildCompactPrompt();
      clipboard.writeText(prompt);
      return { ok: true, length: prompt.length };
    }
    return { ok: false, error: `Ação PvP desconhecida: ${act}` };
  });

  // ── Mini-PC & Servidor Móvel ──
  ipcMain.handle('hub:get-lan', () => buildLanStateSnapshot());
  ipcMain.handle('hub:set-lan-config', async (_ev, cfg = {}) => {
    if (typeof cfg.enabled === 'boolean') lanConfig.enabled = IS_MINI ? true : cfg.enabled;
    if (cfg.port) lanConfig.port = Math.max(1024, Math.min(65535, Number(cfg.port) || 4789));
    if (cfg.regenerateToken) lanConfig.token = lanBridge.generateToken();
    else if (typeof cfg.token === 'string' && cfg.token.trim().length >= 8) lanConfig.token = cfg.token.trim();
    agendarGravacaoConfig();
    await iniciarOuReiniciarServidorLan();
    return buildLanStateSnapshot();
  });

  ipcMain.handle('hub:set-remote-mini', async (_ev, cfg = {}) => {
    if (typeof cfg.endpoint === 'string') remoteMiniConfig.endpoint = cfg.endpoint.trim();
    if (typeof cfg.token === 'string') remoteMiniConfig.token = cfg.token.trim();
    agendarGravacaoConfig();
    await sincronizarMiniPc();
    return buildLanStateSnapshot();
  });

  ipcMain.handle('hub:mini-sync', () => sincronizarMiniPc());

  ipcMain.handle('hub:mini-send-account', async (_ev, accId) => {
    const id = String(accId || '').trim().toLowerCase();
    const r = await enviarContaUnicaParaMini(id);
    await sincronizarMiniPc();
    return r;
  });

  ipcMain.handle('hub:mini-send-all', async () => {
    if (!remoteMiniConfig.endpoint || !remoteMiniConfig.token) {
      return { ok: false, error: 'Configure o endereço e token do Mini-PC primeiro.' };
    }
    let okCount = 0;
    let lastErr = null;
    for (let i = 0; i < ACCOUNT_SLOTS.length; i++) {
      const r = await enviarContaUnicaParaMini(ACCOUNT_SLOTS[i].id);
      if (r?.ok) okCount++;
      else if (r?.error) lastErr = r.error;
      if (i + 1 < ACCOUNT_SLOTS.length) await new Promise((res) => setTimeout(res, 1000));
    }
    await sincronizarMiniPc();
    return { ok: okCount > 0, sent: okCount, error: okCount === ACCOUNT_SLOTS.length ? null : lastErr };
  });

  ipcMain.handle('hub:mini-toggle-view', async (_ev, accIdRaw) => {
    if (!IS_MINI || !mainWindow || mainWindow.isDestroyed()) return { ok: false };
    const id = accIdRaw ? String(accIdRaw).trim().toLowerCase() : null;
    if (!id || miniVisibleAccountId === id) {
      miniVisibleAccountId = null;
      if (kickVisibleSlot == null) {
        try { mainWindow.setSize(780, 560); } catch {}
      }
    } else if (accounts.has(id)) {
      kickVisibleSlot = null;
      if (!accounts.get(id).connected) {
        await conectarConta(id, { videoMode: 'headless', muted: true });
      }
      miniVisibleAccountId = id;
      try {
        const [curW, curH] = mainWindow.getSize();
        if (curW < 1080 || curH < 780) {
          mainWindow.setSize(Math.max(curW, 1080), Math.max(curH, 780));
        }
      } catch {}
    }
    atualizarBoundsViews();
    broadcastAccountsState();
    enviarParaUI('hub:request-bounds', true);
    return { ok: true, miniVisibleAccountId };
  });

  ipcMain.handle('hub:mini-pull-account', async (_ev, accId) => {
    const id = String(accId || '').trim().toLowerCase();
    if (!accounts.has(id)) return { ok: false, error: 'Conta inválida.' };
    if (remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      await lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/disconnect', 'POST', { accountId: id }, 7000);
    }
    const r = await conectarConta(id, { makeActive: true, videoMode: 'normal' });
    await sincronizarMiniPc();
    return r;
  });

  ipcMain.handle('hub:mini-reload-account', async (_ev, accId) => {
    const id = String(accId || '').trim().toLowerCase();
    if (!remoteMiniConfig.endpoint || !remoteMiniConfig.token) return { ok: false, error: 'Mini-PC não configurado.' };
    return lanBridge.callLanApi(remoteMiniConfig.endpoint, remoteMiniConfig.token, '/api/command', 'POST', { action: 'reload', accountId: id }, 8000);
  });

  ipcMain.handle('hub:mini-hide-window', () => {
    if (IS_MINI && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide();
    }
    return { ok: true };
  });

  ipcMain.handle('hub:copy-text', (_ev, txt) => {
    clipboard.writeText(String(txt || ''));
    return true;
  });

  ipcMain.handle('hub:open-external', (_ev, url) => {
    try {
      const u = new URL(String(url || ''));
      if (u.protocol === 'http:' || u.protocol === 'https:') shell.openExternal(u.toString());
    } catch {}
    return true;
  });
}

// ── Encerramento limpo ──────────────────────────────────────────────────────
function encerrarRecursos() {
  for (const t of [metricsTimer, farmMonitorTimer, twitchAutoRedeemTimer, kickAutoRedeemTimer, pvpTrackerTimer, remoteMiniPollTimer, cacheTrimTimer, configWriteTimer]) {
    if (t) clearInterval(t);
  }
  metricsTimer = farmMonitorTimer = twitchAutoRedeemTimer = kickAutoRedeemTimer = pvpTrackerTimer = remoteMiniPollTimer = cacheTrimTimer = configWriteTimer = null;
  if (lanServer) {
    try { lanServer.close(); } catch {}
    lanServer = null;
  }
  for (const a of accounts.values()) {
    try { if (a.view && !a.view.webContents.isDestroyed()) a.view.webContents.close({ waitForBeforeUnload: false }); } catch {}
    a.view = null;
  }
  for (const s of kickSlots) {
    try { if (s.view && !s.view.webContents.isDestroyed()) s.view.webContents.close({ waitForBeforeUnload: false }); } catch {}
    s.view = null;
  }
}

// ── Boot principal ──────────────────────────────────────────────────────────
async function criarJanelaPrincipal() {
  carregarEstadoInicialConfig();
  registrarIpc();

  const iconPath = path.join(__dirname, 'assets', process.platform === 'win32' ? 'pokeidle.ico' : 'pokeidle.png');
  mainWindow = new BrowserWindow({
    width: IS_MINI ? 780 : 1420,
    height: IS_MINI ? 560 : 880,
    minWidth: IS_MINI ? 620 : 960,
    minHeight: IS_MINI ? 440 : 620,
    show: !IS_SMOKE && !IS_HEADLESS_UI,
    backgroundColor: '#0b0d12',
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    title: IS_MINI ? 'PokéDeck Mini' : 'PokéDeck',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.on('resize', () => {
    enviarParaUI('hub:request-bounds', true);
  });
  mainWindow.on('close', () => {
    agendarGravacaoConfig(true);
    encerrarRecursos();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadFile(path.join(__dirname, IS_MINI ? 'mini' : 'ui', 'index.html'));
  if (IS_MINI && mainWindow && !mainWindow.isDestroyed()) {
    try { mainWindow.webContents.setFrameRate(4); } catch {}
  }
  await iniciarOuReiniciarServidorLan();

  if (!IS_SMOKE) {
    metricsTimer = setInterval(() => {
      enviarParaUI('hub:metrics', getMetricsSnapshot());
    }, IS_MINI ? 15_000 : 5_000);

    // Monitoramento passivo de Farm Real via disco (a cada 8s — custo zero quando o arquivo WAL não muda)
    farmMonitorTimer = setInterval(() => {
      const fm = getFarmMonitor();
      let anyConnected = false;
      for (const a of accounts.values()) {
        if (!a.connected) continue;
        anyConnected = true;
        const st = fm.pollAccount(a);
        // Auto-heal seguro APENAS na abertura inicial (firstProgressAt === 0): se você abrir a conta no celular depois que ela já estava farmando, o Mini-PC NUNCA dá reload sozinho p/ não roubar sua sessão!
        const mem = fm.byAccount.get(a.id);
        const isBeingViewed = IS_MINI ? (miniVisibleAccountId === a.id) : (a.videoMode === 'normal' && a.id === activeAccountId);
        const ageSinceLoad = Date.now() - (a.lastLoadedAt || a.connectedAt || Date.now());
        if (
          st.farmState === 'stalled' &&
          !st.needsLogin &&
          !isBeingViewed &&
          !a.loading &&
          mem &&
          !mem.firstProgressAt &&
          !mem.autoHealReloadAt &&
          ageSinceLoad >= 50_000 &&
          ageSinceLoad <= 150_000
        ) {
          mem.autoHealReloadAt = Date.now();
          recarregarConta(a.id).catch(() => {});
        }
      }
      if (anyConnected) broadcastAccountsState();
    }, 8_000);

    cacheTrimTimer = setInterval(() => {
      limparCacheHttpParticoes().catch(() => {});
    }, IS_MINI ? 30 * 60_000 : 60 * 60_000);

    // Twitch Auto-Redeem (0 MB RAM GQL a cada 5 min + consulta inicial rápida em 2.5s mesmo com AUTO OFF)
    twitchAutoRedeemTimer = setInterval(() => {
      tickAutoResgateTwitchMain().catch(() => {});
    }, 5 * 60_000);
    setTimeout(() => {
      if (routineSettings.autoRedeemTwitch) {
        tickAutoResgateTwitchMain().catch(() => {});
      } else {
        checarSaldosTwitchMain().catch(() => {});
      }
    }, 2_500);

    // Kick Auto-Redeem (45s no PC Principal; 60s no Mini-PC quando Modo Viagem Kick estiver ativado — custo zero quando OFF)
    kickAutoRedeemTimer = setInterval(() => {
      tickAutoResgateKickC1().catch(() => {});
    }, IS_MINI ? 60_000 : 45_000);
    setTimeout(() => { tickAutoResgateKickC1().catch(() => {}); }, IS_MINI ? 5_000 : 3_000);

    // Tracker PvP público (HTTP GET externo · consulta inicial rápida em 1.5s)
    pvpTrackerTimer = setInterval(() => {
      consultarTrackerPvp().catch(() => {});
    }, IS_MINI ? 5 * 60_000 : 3 * 60_000);
    setTimeout(() => { consultarTrackerPvp().catch(() => {}); }, 1_500);

    // Sync Mini-PC (apenas no PC Principal)
    if (!IS_MINI) {
      remoteMiniPollTimer = setInterval(() => {
        sincronizarMiniPc().catch(() => {});
      }, 25_000);
      setTimeout(() => { sincronizarMiniPc().catch(() => {}); }, 3_500);
    }
  }

  // Restaurar contas conectadas
  if (IS_SMOKE) {
    await conectarConta('c1', { makeActive: true, videoMode: IS_MINI ? 'headless' : 'normal', muted: true });
    const c1 = accounts.get('c1');
    const lazyBeforeCalc = IS_MINI ? (pokedexData === null && buildMobileState().speciesCount === 1417) : true;
    const extsCount = session.fromPartition('persist:pokeidle-c1').extensions?.getAllExtensions?.().length || 0;
    // Valida renderização real da UI ANTES de carregar Pokédex sob demanda no Mini-PC
    let uiCheck = { ok: true, cells: 0, ramText: '', errors: [] };
    await new Promise((r) => setTimeout(r, 400));
    if (!IS_MINI) {
      uiCheck = await mainWindow.webContents.executeJavaScript(`(() => ({
        errors: Array.isArray(window.__pokeDeckUiErrors) ? window.__pokeDeckUiErrors : [],
        cells: document.querySelectorAll('#pvp-board .pvp-cell').length,
        ramText: document.querySelector('#ram-pill')?.textContent || '',
      }))()`).catch((e) => ({ errors: [String(e)], cells: 0, ramText: '' }));
      uiCheck.ok = uiCheck.errors.length === 0 && uiCheck.cells === 30 && uiCheck.ramText.includes('MB') && !uiCheck.ramText.includes('--');
    } else {
      uiCheck = await mainWindow.webContents.executeJavaScript(`(() => ({
        errors: Array.isArray(window.__pokeDeckMiniErrors) ? window.__pokeDeckMiniErrors : [],
        cells: document.querySelectorAll('#acc-list .acc-row').length,
        ramText: document.querySelector('#mini-metrics')?.textContent || '',
      }))()`).catch((e) => ({ errors: [String(e)], cells: 0, ramText: '' }));
      uiCheck.ok = uiCheck.errors.length === 0 && uiCheck.cells === 4 && uiCheck.ramText.includes('MB');
    }
    const calcTtar = executarCalcOffline({
      mode: 'pvp-sim',
      speciesId: 248,
      targetSpeciesId: 248,
      targetLevel: 3688,
      potencia: 1,
      quality: 1.091,
      shiny: true,
      comZmove: false,
      ivs: { hp: 12, atk: 25, def: 19, spAtk: 30, spDef: 19, speed: 29 },
      refino: { hp: 1, atk: 2, def: 0, spAtk: 0, spDef: 1, speed: 0 },
    });
    const calcGlac = executarCalcOffline({
      mode: 'pvp-sim',
      speciesId: 133,
      targetSpeciesId: 471,
      targetLevel: 3000,
      potencia: 1,
      quality: 1.206,
      shiny: true,
      comZmove: false,
      ivs: { hp: 7, atk: 7, def: 27, spAtk: 25, spDef: 23, speed: 26 },
    });
    const pass =
      lazyBeforeCalc &&
      pokedexList.length > 1000 &&
      Number(pokedexData['462']?.alc) === 3 &&
      extsCount === 0 &&
      c1.connected &&
      calcTtar.sim?.poderSemZMove === 1758846 &&
      calcGlac.sim?.poderSemZMove === 1020391 &&
      calcGlac.sim?.alc === 3 &&
      uiCheck.ok &&
      (!IS_MINI || lanConfig.listening);
    console.log(`[SMOKE] mode=${IS_MINI ? 'mini' : 'pc'} pokedex=${pokedexList.length} magnezoneAlc=${pokedexData['462']?.alc} exts=${extsCount} uiCells=${uiCheck.cells} uiRam="${uiCheck.ramText}" uiErrs=${uiCheck.errors.length} ttar=${calcTtar.sim?.poderSemZMove} glac=${calcGlac.sim?.poderSemZMove} lanOk=${lanConfig.listening} PASS=${pass}`);
    encerrarRecursos();
    app.exit(pass ? 0 : 1);
    return;
  }

  const hasSavedEnabledList = Array.isArray(rawSavedConfig.enabledAccounts);
  const savedEnabled = hasSavedEnabledList
    ? rawSavedConfig.enabledAccounts.filter((id) => accounts.has(id))
    : (IS_MINI ? [] : ['c1']);

  if (IS_MINI) {
    for (let i = 0; i < savedEnabled.length; i++) {
      await conectarConta(savedEnabled[i], { videoMode: 'headless', muted: true });
      if (i + 1 < savedEnabled.length) {
        await new Promise((r) => setTimeout(r, 2500));
      }
    }
  } else {
    if (remoteMiniConfig.endpoint && remoteMiniConfig.token) {
      await sincronizarMiniPc().catch(() => {});
    }
    const safeToOpenOnPc = savedEnabled.filter((id) => !isAccountRunningOnRemoteMini(id));
    if (safeToOpenOnPc.includes(activeAccountId)) {
      await conectarConta(activeAccountId, { makeActive: true });
    }
    for (const id of safeToOpenOnPc) {
      if (id !== activeAccountId) {
        await conectarConta(id, { makeActive: false });
      }
    }
    if (!hasSavedEnabledList && !safeToOpenOnPc.length && !isAccountRunningOnRemoteMini('c1')) {
      await conectarConta('c1', { makeActive: true });
    }
  }
}

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  app.userAgentFallback = cleanUserAgent(app.userAgentFallback);
  criarJanelaPrincipal().catch((e) => {
    console.error('[PokéDeck] Erro fatal no boot:', e);
    app.quit();
  });
});

app.on('window-all-closed', () => {
  encerrarRecursos();
  if (process.platform !== 'darwin') app.quit();
});
