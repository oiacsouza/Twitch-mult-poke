const { contextBridge, ipcRenderer, clipboard } = require('electron');

contextBridge.exposeInMainWorld('pokeidleHub', {
  setPerfMode: (opts) => ipcRenderer.invoke('hub:set-perf-mode', opts),
  setLowPowerMode: (enabled) => ipcRenderer.invoke('hub:set-low-power', enabled),
  getAccountsState: () => ipcRenderer.invoke('hub:get-accounts-state'),
  switchAccount: (accountId) => ipcRenderer.invoke('hub:switch-account', accountId),
  connectAccount: (accountId, opts) => ipcRenderer.invoke('hub:connect-account', accountId, opts),
  disconnectAccount: (accountId) => ipcRenderer.invoke('hub:disconnect-account', accountId),
  onAccountsState: (cb) => {
    const fn = (_ev, payload) => cb(payload);
    ipcRenderer.on('hub:accounts-state', fn);
    return () => ipcRenderer.removeListener('hub:accounts-state', fn);
  },
  setAutoReload: (enabled) => ipcRenderer.invoke('hub:set-auto-reload', enabled),
  setHuntExt: (enabled) => ipcRenderer.invoke('hub:set-hunt-ext', enabled),
  setRotomExt: (enabled) => ipcRenderer.invoke('hub:set-rotom-ext', enabled),
  setRadarExt: (enabled) => ipcRenderer.invoke('hub:set-radar-ext', enabled),
  openRotomCockpit: (accountId) => ipcRenderer.invoke('hub:open-rotom-cockpit', accountId),
  openRadarPopup: (accountId) => ipcRenderer.invoke('hub:open-radar-popup', accountId),
  fetchTracker: (nick) => ipcRenderer.invoke('hub:fetch-tracker', nick),
  openTrackerWeb: (nick) => ipcRenderer.send('hub:open-tracker-web', nick),
  setGameBounds: (bounds) => ipcRenderer.send('hub:set-game-bounds', bounds),
  sendGameCommand: (cmd, args, accountId) => ipcRenderer.send('hub:game-command', cmd, args, accountId),
  openMarketDeal: (deal) => ipcRenderer.invoke('hub:open-market-deal', deal),
  onGameEvent: (cb) => {
    const fn = (_ev, payload) => cb(payload);
    ipcRenderer.on('hub:game-event', fn);
    return () => ipcRenderer.removeListener('hub:game-event', fn);
  },
  onGameLoaded: (cb) => {
    const fn = (_ev, payload) => cb(payload);
    ipcRenderer.on('hub:game-loaded', fn);
    return () => ipcRenderer.removeListener('hub:game-loaded', fn);
  },
  onOpenTab: (cb) => {
    const fn = (_ev, payload) => cb(payload);
    ipcRenderer.on('hub:open-tab', fn);
    return () => ipcRenderer.removeListener('hub:open-tab', fn);
  },
  clearCache: (accountId) => ipcRenderer.invoke('hub:clear-cache', accountId),
  reloadGame: (accountId) => ipcRenderer.invoke('hub:reload-game', accountId),
  getMetrics: () => ipcRenderer.invoke('hub:get-metrics'),
  getAppInfo: () => ipcRenderer.invoke('hub:get-app-info'),
  setLanServer: (opts) => ipcRenderer.invoke('hub:set-lan-server', opts),
  lanCall: (opts) => ipcRenderer.invoke('hub:lan-call', opts),
  lanTransfer: (opts) => ipcRenderer.invoke('hub:lan-transfer', opts),
  loadConfig: () => ipcRenderer.invoke('hub:load-config'),
  saveConfig: (cfg) => ipcRenderer.invoke('hub:save-config', cfg),
  autoSellGetState: () => ipcRenderer.invoke('hub:autosell-get-state'),
  autoSellAction: (payload) => ipcRenderer.invoke('hub:autosell-action', payload),
  onAutoSellState: (cb) => {
    const fn = (_ev, payload) => cb(payload);
    ipcRenderer.on('hub:autosell-state', fn);
    return () => ipcRenderer.removeListener('hub:autosell-state', fn);
  },
  // Rotinas, Drops Outland, Passe, IdleHub, Poções/Auto-Revive e VIP
  getRoutinesState: () => ipcRenderer.invoke('hub:routines-get-state'),
  onRoutinesState: (cb) => {
    const fn = (_ev, payload) => cb(payload);
    ipcRenderer.on('hub:routines-state', fn);
    return () => ipcRenderer.removeListener('hub:routines-state', fn);
  },
  runRoutineAction: (payload) => ipcRenderer.invoke('hub:routines-action', payload),
  // Bônus Twitch (todas as contas via tokens-contas.json) e Kick (PC principal, somente C1)
  getBonusState: () => ipcRenderer.invoke('hub:bonus-get-state'),
  onBonusState: (cb) => {
    const fn = (_ev, payload) => cb(payload);
    ipcRenderer.on('hub:bonus-state', fn);
    return () => ipcRenderer.removeListener('hub:bonus-state', fn);
  },
  runBonusAction: (payload) => ipcRenderer.invoke('hub:bonus-action', payload),
  // Auto-Counter da Torre (Somente Equipe)
  getTowerState: () => ipcRenderer.invoke('hub:tower-get-state'),
  onTowerState: (cb) => {
    const fn = (_ev, payload) => cb(payload);
    ipcRenderer.on('hub:tower-state', fn);
    return () => ipcRenderer.removeListener('hub:tower-state', fn);
  },
  towerAction: (payload) => ipcRenderer.invoke('hub:tower-action', payload),
  // Casa XP → Auto-Venda Lv 1000 (Gold)
  getHouseSellerState: () => ipcRenderer.invoke('hub:house-get-state'),
  onHouseSellerState: (cb) => {
    const fn = (_ev, payload) => cb(payload);
    ipcRenderer.on('hub:house-state', fn);
    return () => ipcRenderer.removeListener('hub:house-state', fn);
  },
  houseSellerAction: (payload) => ipcRenderer.invoke('hub:house-action', payload),
  // Evento XP (Alts C2–C4: alternar XP em eventos bons e manter Farm em eventos mistos)
  getEventXpState: () => ipcRenderer.invoke('hub:event-xp-get-state'),
  onEventXpState: (cb) => {
    const fn = (_ev, payload) => cb(payload);
    ipcRenderer.on('hub:event-xp-state', fn);
    return () => ipcRenderer.removeListener('hub:event-xp-state', fn);
  },
  eventXpAction: (payload) => ipcRenderer.invoke('hub:event-xp-action', payload),
  // Agente PvP Top 500 (0-token local + troca de modelos com memória compartilhada)
  pvpAgentGetState: () => ipcRenderer.invoke('hub:pvp-agent-get-state'),
  pvpAgentAction: (payload) => ipcRenderer.invoke('hub:pvp-agent-action', payload),
  onPvpAgentState: (cb) => {
    const fn = (_ev, payload) => cb(payload);
    ipcRenderer.on('hub:pvp-agent-state', fn);
    return () => ipcRenderer.removeListener('hub:pvp-agent-state', fn);
  },
  // Relatório Flutuante (Overlay HUD)
  overlayAction: (payload) => ipcRenderer.invoke('hub:overlay-action', payload),
  loadPokedex: () => ipcRenderer.invoke('hub:load-pokedex'),
  loadFlipCatalog: () => ipcRenderer.invoke('hub:load-flip-catalog'),
  openGameDevTools: () => ipcRenderer.invoke('hub:open-devtools'),
  getFlipState: () => ipcRenderer.invoke('hub:flip-get-state'),
  onFlipState: (cb) => {
    const h = (_e, data) => cb(data);
    ipcRenderer.on('hub:flip-state', h);
    return () => ipcRenderer.removeListener('hub:flip-state', h);
  },
  flipAction: (payload) => ipcRenderer.invoke('hub:flip-action', payload),
  // Estratégia Unificada (Objetivos, Otimizador XP, Planejador Outland e Radar de Compras)
  getStrategyState: () => ipcRenderer.invoke('hub:strategy-get-state'),
  onStrategyState: (cb) => {
    const h = (_e, data) => cb(data);
    ipcRenderer.on('hub:strategy-state', h);
    return () => ipcRenderer.removeListener('hub:strategy-state', h);
  },
  strategyAction: (payload) => ipcRenderer.invoke('hub:strategy-action', payload),
  notifyDeal: (payload) => ipcRenderer.send('hub:notify-deal', payload),
  copyText: (txt) => clipboard.writeText(String(txt || '')),
  readText: () => clipboard.readText(),
});
