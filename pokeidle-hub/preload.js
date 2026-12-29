'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function onEvent(channel, cb) {
  if (typeof cb !== 'function') return () => {};
  const handler = (_ev, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('pokeDeck', {
  getInit: () => ipcRenderer.invoke('hub:get-init'),
  setBounds: (bounds) => ipcRenderer.send('hub:set-bounds', bounds),
  setSidebarOpen: (open) => ipcRenderer.send('hub:set-sidebar-open', !!open),
  setLayout: (layout) => ipcRenderer.invoke('hub:set-layout', layout),
  setMultiZoom: (autoZoom) => ipcRenderer.invoke('hub:set-multi-zoom', !!autoZoom),

  switchAccount: (accId) => ipcRenderer.invoke('hub:switch-account', accId),
  connectAccount: (accId, opts) => ipcRenderer.invoke('hub:connect-account', accId, opts),
  disconnectAccount: (accId) => ipcRenderer.invoke('hub:disconnect-account', accId),
  reloadAccount: (accId) => ipcRenderer.invoke('hub:reload-account', accId),
  setVideoMode: (accId, mode) => ipcRenderer.invoke('hub:set-video-mode', accId, mode),
  toggleMute: (accId) => ipcRenderer.invoke('hub:toggle-mute', accId),
  clearCache: () => ipcRenderer.invoke('hub:clear-cache'),

  getBonus: () => ipcRenderer.invoke('hub:get-bonus'),
  bonusAction: (body) => ipcRenderer.invoke('hub:bonus-action', body),

  calc: (body) => ipcRenderer.invoke('hub:calc', body),
  refreshPvpTracker: (nick) => ipcRenderer.invoke('hub:pvp-tracker-refresh', nick),
  getPvpStudy: () => ipcRenderer.invoke('hub:pvp-study-get'),
  pvpStudyAction: (body) => ipcRenderer.invoke('hub:pvp-study-action', body),

  getLan: () => ipcRenderer.invoke('hub:get-lan'),
  setLanConfig: (cfg) => ipcRenderer.invoke('hub:set-lan-config', cfg),
  setRemoteMini: (cfg) => ipcRenderer.invoke('hub:set-remote-mini', cfg),
  syncMini: () => ipcRenderer.invoke('hub:mini-sync'),
  sendAccountToMini: (accId) => ipcRenderer.invoke('hub:mini-send-account', accId),
  sendAllAccountsToMini: () => ipcRenderer.invoke('hub:mini-send-all'),
  pullAccountFromMini: (accId) => ipcRenderer.invoke('hub:mini-pull-account', accId),
  reloadMiniAccount: (accId) => ipcRenderer.invoke('hub:mini-reload-account', accId),
  toggleMiniView: (accId) => ipcRenderer.invoke('hub:mini-toggle-view', accId),

  copyText: (txt) => ipcRenderer.invoke('hub:copy-text', txt),
  openExternal: (url) => ipcRenderer.invoke('hub:open-external', url),
  hideMiniWindow: () => ipcRenderer.invoke('hub:mini-hide-window'),

  onAccountsState: (cb) => onEvent('hub:accounts-state', cb),
  onBonusState: (cb) => onEvent('hub:bonus-state', cb),
  onPvpTracker: (cb) => onEvent('hub:pvp-tracker', cb),
  onPvpStudy: (cb) => onEvent('hub:pvp-study', cb),
  onLanState: (cb) => onEvent('hub:lan-state', cb),
  onMetrics: (cb) => onEvent('hub:metrics', cb),
  onRequestBounds: (cb) => onEvent('hub:request-bounds', cb),
});
