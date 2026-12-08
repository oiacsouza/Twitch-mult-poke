const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pokeidleOverlay', {
  getSnapshot: () => ipcRenderer.invoke('hub:overlay-get-snapshot'),
  onSnapshot: (cb) => {
    const fn = (_ev, payload) => cb(payload);
    ipcRenderer.on('hub:overlay-snapshot', fn);
    return () => ipcRenderer.removeListener('hub:overlay-snapshot', fn);
  },
  toggleCollapse: (collapsed) => ipcRenderer.invoke('hub:overlay-action', { action: 'collapse', collapsed }),
  hideOverlay: () => ipcRenderer.invoke('hub:overlay-action', { action: 'hide' }),
  focusMain: () => ipcRenderer.invoke('hub:overlay-action', { action: 'focus-main' }),
  toggleLowPower: (enabled) => ipcRenderer.invoke('hub:set-low-power', enabled),
});
