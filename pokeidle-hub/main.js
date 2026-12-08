const { app, BrowserWindow, WebContentsView, ipcMain, shell, session, Notification } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lanBridge = require('./shared/lan-bridge');
const autosell = require('./shared/autosell');

const IS_MINI = process.argv.includes('--mini') || process.env.POKEIDLE_MINI === '1';
const NO_GPU = process.argv.includes('--no-gpu') || process.env.POKEIDLE_NO_GPU === '1';
const IS_SMOKE = process.env.POKEIDLE_HUB_SMOKE === '1';

if (process.env.POKEIDLE_HUB_USER_DATA) {
  app.setPath('userData', process.env.POKEIDLE_HUB_USER_DATA);
} else if (IS_SMOKE) {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'pokeidle-hub-smoke-')));
}

if (!IS_SMOKE && !app.requestSingleInstanceLock()) {
  app.exit(0);
  process.exit(0);
}

if (NO_GPU) {
  app.disableHardwareAcceleration();
}

// Mantém temporizadores e WebSocket ativos mesmo com vídeo oculto ou janela minimizada
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
app.commandLine.appendSwitch('disable-background-timer-throttling');
if (!IS_MINI) {
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
} else {
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=224');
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
let lanEnabled = IS_MINI;
let lanPort = Number(process.env.POKEIDLE_LAN_PORT) || 4789;
let lanToken = '';
let lanServerHandle = null;
let lanServerInfo = { ok: false, port: lanPort, ips: lanBridge.getLanIps(), token: '' };
let lastGameBounds = { x: 0, y: 78, width: 1000, height: 800 };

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

function broadcastAutoSellState() {
  enviarParaUI('hub:autosell-state', getAllAutoSellSnapshot());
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

  if (action === 'step') {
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
    ecoActive: false,
    player: { nick: '', level: 0, gold: 0, orbs: 0, diamonds: 0, xp: 0, xpNivel: 0, xpProximo: 0 },
    farmSession: { anchored: false, startAt: 0, startXp: 0, startGold: 0, startLevel: 0, shinies: 0, bosses: 0, tokens: 0 },
  };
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

function lerConfigSalva() {
  try {
    return JSON.parse(fs.readFileSync(WATCHLIST_FILE(), 'utf8'));
  } catch {
    return null;
  }
}

function gravarConfigSalva(dados) {
  try {
    fs.writeFileSync(WATCHLIST_FILE(), JSON.stringify(dados, null, 2), 'utf8');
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
  const alvos = new Set([...configuredPartitions, ACCOUNT_SLOTS[0].partition]);
  let ok = true;
  for (const particao of alvos) {
    const res = await sincronizarExtensaoParticao(kind, particao, !!ativar);
    if (!res) ok = false;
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

    if (IS_MINI) {
      ses.webRequest.onBeforeRequest((details, callback) => {
        try {
          const host = new URL(details.url).hostname.toLowerCase();
          if (MINI_BLOCKED_HOSTS.has(host)) {
            return callback({ cancel: true });
          }
        } catch {}
        callback({});
      });
    }
  }
  await sincronizarExtensaoParticao('hunt', particao, huntExtEnabled);
  await sincronizarExtensaoParticao('rotom', particao, rotomExtEnabled);
  await sincronizarExtensaoParticao('radar', particao, radarExtEnabled);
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

function calcularRafMs(acc) {
  if (!ultraLightEnabled) return 16;
  if (acc.videoMode === 'headless') return 1500;
  return IS_MINI ? 250 : 95;
}

function calcularTaxasConta(acc) {
  const t = acc.telemetry;
  const p = t.player;
  const s = t.farmSession;
  const elapsedMs = s.anchored ? Math.max(1, Date.now() - s.startAt) : 0;
  let xpH = null;
  let goldH = null;
  if (s.anchored && elapsedMs >= 15000) {
    const h = elapsedMs / 3600000;
    xpH = Math.max(0, Number(p.xp || 0) - s.startXp) / h;
    goldH = (Number(p.gold || 0) - s.startGold) / h;
  }
  return {
    wsReady: t.wsReady,
    ecoActive: t.ecoActive,
    player: { ...p },
    farmSession: { ...s, elapsedMs, xpH, goldH },
  };
}

function getAccountsSnapshot() {
  return ACCOUNT_SLOTS.map((s) => {
    const acc = accounts.get(s.id);
    const connected = !!acc?.connected && !!acc?.view && !acc.view.webContents.isDestroyed();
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
      autoSell: asEntry ? {
        enabled: !!asEntry.rule.enabled,
        adsCount: Object.keys(asEntry.tracker?.ads || {}).length,
        usedSlots: Array.isArray(asRt?.myListings) ? asRt.myListings.filter((a) => a && a.tipo === 'pokemon').length : 0,
      } : null,
    };
  });
}

function persistirEstadoContasConfig() {
  const atual = lerConfigSalva() || {};
  const enabledAccounts = [];
  const accountVideoModes = {};
  for (const acc of accounts.values()) {
    if (acc.connected && acc.view && !acc.view.webContents.isDestroyed()) {
      enabledAccounts.push(acc.id);
    }
    accountVideoModes[acc.id] = acc.videoMode;
  }
  gravarConfigSalva({
    ...atual,
    ultraLightEnabled,
    huntExtEnabled,
    rotomExtEnabled,
    radarExtEnabled,
    autoReloadOnUpdate: autoReloadEnabled,
    lanEnabled,
    lanPort,
    lanToken,
    enabledAccounts,
    accountVideoModes,
  });
}

function enviarParaUI(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function broadcastAccountsState() {
  enviarParaUI('hub:accounts-state', {
    activeAccountId,
    ultraLightEnabled,
    accounts: getAccountsSnapshot(),
  });
}

function broadcastCommandAll(cmd, args) {
  for (const acc of accounts.values()) {
    if (acc.view && !acc.view.webContents.isDestroyed()) {
      acc.view.webContents.send('game:command', cmd, args || {});
    }
  }
}

function sincronizarVisibilidadeContas() {
  for (const acc of accounts.values()) {
    if (!acc.view || acc.view.webContents.isDestroyed()) continue;
    try {
      const mostrar = acc.id === activeAccountId && acc.videoMode !== 'headless';
      acc.view.setVisible(mostrar);
      acc.view.webContents.setBackgroundThrottling(false);
      acc.view.webContents.setFrameRate(mostrar ? (IS_MINI ? 8 : 60) : 1);
      acc.view.webContents.setAudioMuted(!!acc.muted);
      acc.view.setBounds(mostrar ? lastGameBounds : { x: 0, y: 0, width: 80, height: 80 });
      acc.view.webContents.send('game:command', 'set-ultra-light', {
        enabled: ultraLightEnabled,
        rafMs: calcularRafMs(acc),
        hidden: !mostrar,
        mini: IS_MINI,
      });
    } catch {}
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
    wc.on('did-fail-load', (_ev, code, desc, url) => {
      console.error(`[SMOKE][game fail-load] ${code} ${desc} (${url})`);
    });
  }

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

  wc.on('did-finish-load', () => {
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
  if (opts.makeActive || opts.switchTo) activeAccountId = acc.id;

  mainWindow.contentView.addChildView(view);
  sincronizarVisibilidadeContas();
  broadcastAccountsState();
  wc.loadURL(GAME_URL).catch(() => {});
  return acc;
}

function desconectarConta(accountId) {
  const acc = accounts.get(accountId);
  if (!acc) return false;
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

function atualizarTelemetriaConta(acc, type, payload) {
  const t = acc.telemetry;
  if (type === 'ws-status') {
    t.wsReady = payload?.readyState === 1;
  } else if (type === 'game-eco-state') {
    t.ecoActive = !!payload?.ativo;
  } else if ((type === 'player-state' || type === 'player-delta') && payload && typeof payload === 'object') {
    const oldNick = t.player.nick;
    for (const k of ['nick', 'level', 'gold', 'diamonds', 'orbs', 'xp', 'xpNivel', 'xpProximo']) {
      if (payload[k] !== undefined && payload[k] !== null) t.player[k] = payload[k];
    }
    if (t.player.nick && (!t.farmSession.anchored || (type === 'player-state' && oldNick && oldNick !== t.player.nick))) {
      t.farmSession.anchored = true;
      t.farmSession.startAt = Date.now();
      t.farmSession.startXp = Number(t.player.xp) || 0;
      t.farmSession.startGold = Number(t.player.gold) || 0;
      t.farmSession.startLevel = Number(t.player.level) || 0;
    }
    if (typeof payload.ecoActive === 'boolean') {
      t.ecoActive = payload.ecoActive;
    }
    if (IS_MINI && acc.videoMode === 'headless' && !t.ecoActive && !acc.autoEcoManualOff && (acc.autoEcoTries || 0) < 3) {
      const agora = Date.now();
      if (type === 'player-state' || (agora - (acc.lastAutoEcoAt || 0) > 8000)) {
        acc.autoEcoDone = true;
        acc.autoEcoTries = (acc.autoEcoTries || 0) + 1;
        acc.lastAutoEcoAt = agora;
        setTimeout(() => {
          if (acc.view && !acc.view.webContents.isDestroyed() && acc.videoMode === 'headless' && !acc.telemetry.ecoActive) {
            acc.view.webContents.send('game:command', 'set-game-eco', { active: true });
          }
        }, type === 'player-state' ? 1600 : 400);
      }
    }
  } else if (type === 'battle-events' && Array.isArray(payload)) {
    for (const e of payload) {
      const tipo = e.tipo || e.ev;
      if (tipo === 'capturado' && e.pokemon?.shiny) t.farmSession.shinies++;
      else if (tipo === 'bossMorto') t.farmSession.bosses++;
      else if (tipo === 'morte' && Array.isArray(e.drops)) {
        for (const d of e.drops) {
          if (Number(d.itemId) === 70000 || /token|fragmento|osso|shiny/i.test(String(d.nome || ''))) {
            t.farmSession.tokens += Number(d.qtd || 1);
          }
        }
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
      fs.writeFileSync(
        path.join(app.getPath('userData'), 'twitch-parceiros.json'),
        JSON.stringify({ atualizadoEm: Date.now(), oficiais }, null, 2),
        'utf8',
      );
    } catch {}
    return;
  }

  const prevNick = acc.telemetry.player.nick;
  atualizarTelemetriaConta(acc, payload?.type, payload?.payload);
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
  enviarParaUI('hub:game-event', { accountId: acc.id, ...payload });
});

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
  lastGameBounds = { x, y, width, height };
  sincronizarVisibilidadeContas();
});

ipcMain.handle('hub:get-accounts-state', () => ({
  activeAccountId,
  ultraLightEnabled,
  accounts: getAccountsSnapshot(),
}));

ipcMain.handle('hub:switch-account', async (_ev, accountId) => {
  const acc = accounts.get(accountId);
  if (!acc) return null;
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

  sincronizarVisibilidadeContas();
  broadcastAccountsState();
  persistirEstadoContasConfig();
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
    const acc = getAccount(targetAccountId || activeAccountId);
    const ses = session.fromPartition(acc.partition);
    await ses.clearCache();
    return { ok: true };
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
    huntExtActive: huntExtEnabled,
    rotomExtActive: rotomExtEnabled,
    radarExtActive: radarExtEnabled,
    isMini: IS_MINI,
    noGpu: NO_GPU,
    platform: process.platform,
  };
}

ipcMain.handle('hub:get-metrics', () => getMetricsSnapshot());

ipcMain.handle('hub:get-app-info', () => ({
  isMini: IS_MINI,
  noGpu: NO_GPU,
  platform: process.platform,
  huntExtEnabled,
  rotomExtEnabled,
  radarExtEnabled,
  ultraLightEnabled,
  lanEnabled,
  lanPort,
  lanToken,
  lanServer: lanServerInfo,
}));

async function capturarSnapshotConta(accountId) {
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
}

async function enviarInputConta({ accountId, x, y }) {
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
      runCommand: async ({ action, accountId, active, enabled } = {}) => {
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
        const acc = getAccount(accountId || activeAccountId);
        if (action === 'reload' && acc?.view && !acc.view.webContents.isDestroyed()) {
          acc.view.webContents.reload();
        } else if (action === 'toggle-eco' && acc?.view && !acc.view.webContents.isDestroyed()) {
          acc.autoEcoManualOff = !!acc.telemetry?.ecoActive;
          acc.view.webContents.send('game:command', 'toggle-game-eco', {});
        } else if (action === 'set-eco' && acc?.view && !acc.view.webContents.isDestroyed()) {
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
    },
  });

  const startRes = await lanServerHandle.start();
  lanServerInfo = { enabled: true, ...startRes };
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

ipcMain.handle('hub:lan-transfer', async (_ev, { direction, accountId, endpoint, token }) => {
  if (!accounts.has(accountId)) return { ok: false, error: 'Conta inválida' };
  const ping = await lanBridge.callLanApi(endpoint, token, '/api/state', 'GET');
  if (!ping?.ok) {
    return { ok: false, error: ping?.error || 'Mini-PC inacessível na rede LAN' };
  }

  if (direction === 'to-mini') {
    desconectarConta(accountId);
    persistirEstadoContasConfig();
    if (autosell.ehContaPermitidaAutoVenda(accountId)) {
      await lanBridge.callLanApi(endpoint, token, '/api/autosell', 'POST', {
        action: 'merge-state',
        accounts: { [accountId]: getAutoSellEntry(accountId) },
      }).catch(() => {});
    }
    const r = await lanBridge.callLanApi(endpoint, token, '/api/connect', 'POST', {
      accountId,
      videoMode: 'headless',
      muted: true,
      makeActive: false,
    });
    return { ok: !!r?.ok, error: r?.error, remote: r, local: { activeAccountId, accounts: getAccountsSnapshot() } };
  }

  if (direction === 'to-local') {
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
    return { ok: true, remote: r, local: { activeAccountId, accounts: getAccountsSnapshot() } };
  }

  return { ok: false, error: 'Direção inválida' };
});

ipcMain.handle('hub:load-config', () => {
  const cfg = lerConfigSalva();
  if (!cfg || typeof cfg !== 'object') return cfg;
  return { ...cfg, autoSellByAccount: buildAutoSellSerializableMap() };
});
ipcMain.handle('hub:save-config', (_ev, dados) => {
  const safeData = dados && typeof dados === 'object' ? { ...dados } : {};
  safeData.autoSellByAccount = buildAutoSellSerializableMap();
  return gravarConfigSalva(safeData);
});
ipcMain.handle('hub:autosell-get-state', () => getAllAutoSellSnapshot());
ipcMain.handle('hub:autosell-action', (_ev, payload) => handleAutoSellAction(payload));
ipcMain.handle('hub:load-pokedex', () => {
  const p = path.join(__dirname, 'data', 'pokedex.json');
  return JSON.parse(fs.readFileSync(p, 'utf8'));
});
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
          const acc = getAccount(alvoId);
          if (acc) {
            activeAccountId = acc.id;
            if (acc.videoMode === 'headless') acc.videoMode = 'normal';
            sincronizarVisibilidadeContas();
            broadcastAccountsState();
            if (deal && acc.view && !acc.view.webContents.isDestroyed()) {
              acc.view.webContents.send('game:command', 'open-market-deal', deal);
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

  if (typeof cfg?.lanToken === 'string' && cfg.lanToken.length >= 8) lanToken = cfg.lanToken;
  else lanToken = lanBridge.generateToken();
  if (typeof cfg?.lanPort === 'number') lanPort = cfg.lanPort;
  if (typeof cfg?.lanEnabled === 'boolean') lanEnabled = cfg.lanEnabled;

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
    if (IS_MINI && lanServerInfo.ok && !IS_SMOKE) {
      const ip = lanServerInfo.ips?.[0] || '127.0.0.1';
      console.log(`[PokeIdle Mini] LAN ativo: http://${ip}:${lanServerInfo.port} | Token: ${lanToken}`);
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
      backgroundThrottling: false,
    },
  });

  mainWindow.on('close', () => {
    persistirEstadoContasConfig();
    encerrarJanelasEViewsSecundarias();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, IS_MINI ? 'mini' : 'ui', 'index.html'));
  if (IS_MINI) mainWindow.webContents.setFrameRate(10);
  if (!IS_SMOKE && !autoSellTickTimer) {
    autoSellTickTimer = setInterval(tickAutoSellMain, 5000);
  }

  if (IS_SMOKE) {
    await conectarConta('c1', { makeActive: true, videoMode: 'normal', muted: false });
  } else if (IS_MINI) {
    // No Mini-PC nunca toma C1 sem ordem explícita: só restaura contas habilitadas em Sem Vídeo + Mudo
    const toRestore = Array.isArray(cfg?.enabledAccounts) ? cfg.enabledAccounts : [];
    for (const id of toRestore) {
      if (accounts.has(id)) {
        await conectarConta(id, { makeActive: id === toRestore[0], videoMode: 'headless', muted: true });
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
          lanApiOk = !!r?.ok && Array.isArray(r.accounts) && r.accounts.length === 4
            && !!asGet?.ok && !!asGet?.accounts?.c2 && !!asGet?.accounts?.c3
            && asBlockC1?.ok === false;
        }
        c1.videoMode = 'normal';
        sincronizarVisibilidadeContas();
        console.log(`[SMOKE] headlessTicks=${ticks} noElectronUA=${!/Electron/i.test(probe.ua)} snapOk=${!!snapRes.ok} lanApiOk=${lanApiOk}`);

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
          && lanApiOk;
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
