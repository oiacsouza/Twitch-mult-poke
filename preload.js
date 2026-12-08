const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('twitchMod', {
  getConfig: () => ipcRenderer.invoke('config'),
  getLives: () => ipcRenderer.invoke('live'),
  getSaldosCanais: () => ipcRenderer.invoke('saldos-canais'),
  checarContas: () => ipcRenderer.invoke('checar-contas'),
  importarTokensArquivo: () => ipcRenderer.invoke('importar-tokens'),
  repararSlot: (slotId) => ipcRenderer.invoke('reparar-slot', slotId),
  salvarAuthToken: (slotId, token) => ipcRenderer.invoke('salvar-auth-token', slotId, token),
  deslogarConta: (slotId) => ipcRenderer.invoke('deslogar-conta', slotId),
  login: (slotId) => ipcRenderer.send('login', slotId),
  abrirExterno: (url) => ipcRenderer.send('abrir-externo', url),
  setWebviewFps: (fps) => ipcRenderer.send('set-webview-fps', fps),
  aoAtualizarContas: (callback) => {
    ipcRenderer.on('twitch-contas-atualizadas', (_evento, dados) => {
      callback(dados);
    });
  },
  aoCrashWebview: (callback) => {
    ipcRenderer.on('twitch-webview-crash', (_evento, dados) => {
      callback(dados);
    });
  }
});