const { app, BrowserWindow, ipcMain, shell, session } = require('electron');
const fs = require('fs');
const path = require('path');

// ── Otimizações Extremas para Mini-PC (i3-5005U + 8GB RAM + HD 1TB) ──────────
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,TranslateUI');
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');

// Agrupa os webviews do domínio twitch.tv por sessão (reduz drasticamente o uso de RAM)
app.commandLine.appendSwitch('process-per-site');

// Desativa gravação de cache de vídeo no HD mecânico
app.commandLine.appendSwitch('disk-cache-size', '1');
app.commandLine.appendSwitch('media-cache-size', '1');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

const cfgPath = path.join(__dirname, 'config.json');
const preloadPath = path.join(__dirname, 'preload.js');

const SLOTS_CONTAS = [
  { id: 1, nomeSlot: 'Conta 1', partition: 'persist:twitch-unica' },
  { id: 2, nomeSlot: 'Conta 2', partition: 'persist:twitch-conta-2' },
  { id: 3, nomeSlot: 'Conta 3', partition: 'persist:twitch-conta-3' },
  { id: 4, nomeSlot: 'Conta 4', partition: 'persist:twitch-conta-4' }
];

let token = null;
let tokenExpiraEm = 0;
let janelaPrincipal = null;

// ─── Gerenciador Multi-Conta de Twitch IRC ──────────────────────────────────
const conexoesIrc = new Map();

function sincronizarPresencaNoChatSlot(slotId, usuario, tokenAuth, canais) {
  if (!usuario || !tokenAuth || !Array.isArray(canais)) return;

  const novoUsuario = usuario.toLowerCase();
  const listaCanais = [...new Set(canais.map(c => c.toLowerCase()))];
  const estadoAtual = conexoesIrc.get(slotId);

  if (
    estadoAtual &&
    estadoAtual.usuario === novoUsuario &&
    estadoAtual.token === tokenAuth &&
    estadoAtual.ws &&
    estadoAtual.ws.readyState === 1 &&
    estadoAtual.autenticado
  ) {
    estadoAtual.canaisAlvo = listaCanais;
    sincronizarCanaisDoSlot(estadoAtual);
    return;
  }

  iniciarIrcDoSlot(slotId, novoUsuario, tokenAuth, listaCanais);
}

function sincronizarCanaisDoSlot(estado) {
  if (!estado.ws || estado.ws.readyState !== 1 || !estado.autenticado) return;

  for (const canal of estado.canaisAlvo) {
    if (!estado.canaisJoined.has(canal)) {
      estado.ws.send(`JOIN #${canal}\r\n`);
      estado.canaisJoined.add(canal);
    }
  }

  for (const canalAntigo of [...estado.canaisJoined]) {
    if (!estado.canaisAlvo.includes(canalAntigo)) {
      estado.ws.send(`PART #${canalAntigo}\r\n`);
      estado.canaisJoined.delete(canalAntigo);
    }
  }
}

function iniciarIrcDoSlot(slotId, usuario, tokenAuth, canaisAlvo) {
  fecharIrcDoSlot(slotId);

  const estado = {
    slotId,
    usuario,
    token: tokenAuth,
    canaisAlvo,
    canaisJoined: new Set(),
    autenticado: false,
    ws: null,
    timer: null
  };

  conexoesIrc.set(slotId, estado);

  try {
    const ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
    estado.ws = ws;

    ws.onopen = () => {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands twitch.tv/membership\r\n');
      ws.send(`PASS oauth:${estado.token}\r\n`);
      ws.send(`NICK ${estado.usuario}\r\n`);
    };

    ws.onmessage = (event) => {
      const msg = String(event.data || '');
      if (msg.includes('PING :tmi.twitch.tv')) {
        ws.send('PONG :tmi.twitch.tv\r\n');
      }
      if (msg.includes(' 001 ')) {
        estado.autenticado = true;
        sincronizarCanaisDoSlot(estado);
      }
    };

    ws.onerror = () => {};

    ws.onclose = () => {
      estado.autenticado = false;
      estado.canaisJoined.clear();
      estado.timer = setTimeout(() => {
        if (conexoesIrc.has(slotId) && estado.canaisAlvo.length > 0) {
          iniciarIrcDoSlot(slotId, estado.usuario, estado.token, estado.canaisAlvo);
        }
      }, 10000);
    };
  } catch {}
}

function fecharIrcDoSlot(slotId) {
  const existente = conexoesIrc.get(slotId);
  if (!existente) return;
  if (existente.timer) clearTimeout(existente.timer);
  if (existente.ws) {
    existente.ws.onclose = null;
    try { existente.ws.close(); } catch {}
  }
  conexoesIrc.delete(slotId);
}

// ─── Configuração e API Helix ───────────────────────────────────────────────

function lerCfg() {
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error('Preencha clientId e clientSecret no config.json.');
  }

  if (!Array.isArray(cfg.canais)) {
    throw new Error('"canais" deve ser uma lista no config.json.');
  }

  cfg.canais = [...new Set(
    cfg.canais
      .map(c => String(c).trim().toLowerCase())
      .filter(Boolean)
  )].slice(0, 10);

  cfg.intervalo = Math.max(30, Number(cfg.intervalo) || 60);

  return cfg;
}

async function obterToken(cfg) {
  if (token && Date.now() < tokenExpiraEm - 60_000) {
    return token;
  }

  const corpo = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    grant_type: 'client_credentials'
  });

  const resposta = await fetch('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: corpo.toString()
  });

  const dados = await resposta.json();

  if (!resposta.ok || !dados.access_token) {
    throw new Error(`Falha no token da Twitch: HTTP ${resposta.status}`);
  }

  token = dados.access_token;
  tokenExpiraEm = Date.now() + (Number(dados.expires_in || 3600) * 1000);

  return token;
}

async function consultarLives(cfg) {
  if (!cfg.canais.length) return [];

  const accessToken = await obterToken(cfg);
  const params = new URLSearchParams();

  for (const canal of cfg.canais) {
    params.append('user_login', canal);
  }

  let resposta = await fetch(
    `https://api.twitch.tv/helix/streams?${params.toString()}`,
    {
      headers: {
        'Client-Id': cfg.clientId,
        Authorization: `Bearer ${accessToken}`
      }
    }
  );

  if (resposta.status === 401) {
    token = null;
    tokenExpiraEm = 0;

    const novoToken = await obterToken(cfg);

    resposta = await fetch(
      `https://api.twitch.tv/helix/streams?${params.toString()}`,
      {
        headers: {
          'Client-Id': cfg.clientId,
          Authorization: `Bearer ${novoToken}`
        }
      }
    );
  }

  const dados = await resposta.json();

  if (!resposta.ok || !Array.isArray(dados.data)) {
    throw new Error(`Falha ao verificar lives: HTTP ${resposta.status}`);
  }

  return dados.data.map(live => ({
    canal: live.user_login.toLowerCase(),
    titulo: live.title || '',
    jogo: live.game_name || ''
  }));
}

async function validarTokenUsuario(tokenLimpo) {
  let login = null;
  let userId = null;
  let displayName = null;

  try {
    const resp = await fetch('https://id.twitch.tv/oauth2/validate', {
      headers: { Authorization: `OAuth ${tokenLimpo}` }
    });
    if (resp.ok) {
      const dados = await resp.json();
      login = dados.login || null;
      userId = dados.user_id || null;
      displayName = dados.login || null;
    }
  } catch {}

  if (!login) {
    try {
      const respGql = await fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: {
          'Client-Id': 'kimne78kx3ncx6brgo4mv6wki5h1ko',
          'Authorization': `OAuth ${tokenLimpo}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          query: 'query { currentUser { id login displayName } }'
        })
      });
      const gqlData = await respGql.json();
      const user = gqlData?.data?.currentUser;
      if (user && user.login) {
        login = user.login.toLowerCase();
        userId = user.id;
        displayName = user.displayName || user.login;
      }
    } catch {}
  }

  return {
    valido: Boolean(login),
    login: login || null,
    userId: userId || '0',
    displayName: displayName || login || null
  };
}

function configurarTodasSessoes() {
  const permissoesPermitidas = new Set(['media', 'mediaKeySystem']);

  const padroesBloqueados = [
    '*://*.amazon-adsystem.com/*',
    '*://*.doubleclick.net/*',
    '*://*.googleadservices.com/*',
    '*://*.googlesyndication.com/*',
    '*://*.googletagmanager.com/*',
    '*://*.googletagservices.com/*',
    '*://*.scorecardresearch.com/*',
    '*://*.imasdk.googleapis.com/*',
    '*://*.ext-twitch.tv/*',
    '*://*.jtvnw.net/emoticons/*',
    '*://*.jtvnw.net/badges/*',
    '*://*.jtvnw.net/jtv_user_pictures/*',
    '*://*.jtvnw.net/previews-ttv/*',
    '*://clips-media-assets2.twitch.tv/*'
  ];

  for (const slot of SLOTS_CONTAS) {
    const ses = session.fromPartition(slot.partition);

    ses.setPermissionRequestHandler((_wc, permissao, callback) => {
      callback(permissoesPermitidas.has(permissao));
    });

    ses.setPermissionCheckHandler((_wc, permissao) => {
      return permissoesPermitidas.has(permissao);
    });

    ses.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
      'AppleWebKit/537.36 (KHTML, like Gecko) ' +
      'Chrome/131.0.0.0 Safari/537.36'
    );

    ses.webRequest.onBeforeRequest({ urls: padroesBloqueados }, (_detalhes, callback) => {
      callback({ cancel: true });
    });

    setInterval(() => {
      ses.clearCache().catch(() => {});
    }, 5 * 60 * 1000);
  }
}

// ─── Trava de 1 FPS nos Webviews para aliviar o i3-5005U ────────────────────
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'webview') {
    contents.on('did-finish-load', () => {
      try {
        contents.setAudioMuted(true);
        contents.setFrameRate(1);
        contents.setBackgroundThrottling(false);
      } catch {}
    });
  }
});

async function verificarSlot(slot) {
  try {
    const ses = session.fromPartition(slot.partition);
    const cookies = await ses.cookies.get({ domain: '.twitch.tv' });
    const auth = cookies.find(c => c.name === 'auth-token');
    const loginCookie = cookies.find(c => c.name === 'login');
    const nameCookie = cookies.find(c => c.name === 'name');
    const twilightCookie = cookies.find(c => c.name === 'twilight-user');

    let usuarioDetectado = null;

    if (twilightCookie && twilightCookie.value) {
      try {
        const parsed = JSON.parse(decodeURIComponent(twilightCookie.value));
        if (parsed && parsed.login) {
          usuarioDetectado = parsed.login;
        }
      } catch {}
    }

    if (!usuarioDetectado) {
      usuarioDetectado = loginCookie?.value || nameCookie?.value || null;
    }

    if (auth && auth.value) {
      if (!usuarioDetectado) {
        const validacao = await validarTokenUsuario(auth.value);
        usuarioDetectado = validacao.login || `conta_${slot.id}`;
      }
      return {
        id: slot.id,
        nomeSlot: slot.nomeSlot,
        partition: slot.partition,
        logado: true,
        usuario: usuarioDetectado,
        token: auth.value
      };
    }
  } catch {}

  return {
    id: slot.id,
    nomeSlot: slot.nomeSlot,
    partition: slot.partition,
    logado: false,
    usuario: null,
    token: null
  };
}

async function verificarTodasContas() {
  const resultados = [];
  for (const slot of SLOTS_CONTAS) {
    resultados.push(await verificarSlot(slot));
  }
  return resultados;
}

async function notificarContasAtualizadas() {
  const contas = await verificarTodasContas();
  if (janelaPrincipal && !janelaPrincipal.isDestroyed()) {
    janelaPrincipal.webContents.send('twitch-contas-atualizadas', contas);
  }
  return contas;
}

function abrirLoginSlot(slotId) {
  const slot = SLOTS_CONTAS.find(s => s.id === Number(slotId)) || SLOTS_CONTAS[0];

  const janela = new BrowserWindow({
    width: 600,
    height: 800,
    title: `Login Twitch - ${slot.nomeSlot}`,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      webviewTag: false,
      partition: slot.partition
    }
  });

  const timerCheck = setInterval(async () => {
    if (janela.isDestroyed()) {
      clearInterval(timerCheck);
      return;
    }
    const info = await verificarSlot(slot);
    if (info.logado) {
      clearInterval(timerCheck);
      const ses = session.fromPartition(slot.partition);
      await ses.cookies.flushStore();
      setTimeout(() => {
        if (!janela.isDestroyed()) janela.close();
      }, 1200);
    }
  }, 1500);

  janela.on('closed', async () => {
    clearInterval(timerCheck);
    try {
      const ses = session.fromPartition(slot.partition);
      await ses.cookies.flushStore();
      await notificarContasAtualizadas();
    } catch {}
  });

  janela.loadURL('https://www.twitch.tv/login');
}

ipcMain.handle('config', () => {
  const cfg = lerCfg();
  return {
    canais: cfg.canais,
    intervalo: cfg.intervalo
  };
});

ipcMain.handle('live', async () => {
  const cfg = lerCfg();
  const lives = await consultarLives(cfg);
  const canaisOnline = lives.map(l => l.canal);

  const contas = await verificarTodasContas();
  for (const conta of contas) {
    if (conta.logado && conta.token) {
      sincronizarPresencaNoChatSlot(conta.id, conta.usuario, conta.token, canaisOnline);
    }
  }

  return lives;
});

ipcMain.handle('checar-contas', async () => {
  return verificarTodasContas();
});

ipcMain.handle('deslogar-conta', async (_evento, slotId) => {
  const slot = SLOTS_CONTAS.find(s => s.id === Number(slotId));
  if (!slot) return { sucesso: false };

  try {
    fecharIrcDoSlot(slot.id);
    const ses = session.fromPartition(slot.partition);
    await ses.clearStorageData();
    await ses.cookies.flushStore();
    const contas = await notificarContasAtualizadas();
    return { sucesso: true, contas };
  } catch (e) {
    return { sucesso: false, erro: e.message };
  }
});

ipcMain.handle('salvar-auth-token', async (_evento, slotId, tokenString) => {
  try {
    const slot = SLOTS_CONTAS.find(s => s.id === Number(slotId)) || SLOTS_CONTAS[0];
    let tokenLimpo = String(tokenString || '').trim();
    tokenLimpo = tokenLimpo.replace(/^["']|["']$/g, '').replace(/^oauth:\s*/i, '');

    if (!tokenLimpo || tokenLimpo.length < 10) {
      return { sucesso: false, erro: 'Token inválido ou muito curto.' };
    }

    const validacao = await validarTokenUsuario(tokenLimpo);
    if (!validacao.valido) {
      return {
        sucesso: false,
        erro: 'A Twitch recusou este auth-token. Verifique se copiou o valor completo.'
      };
    }

    const { login: nomeUsuario, userId, displayName } = validacao;
    const ses = session.fromPartition(slot.partition);
    const expiraUmAno = Math.floor(Date.now() / 1000) + (365 * 24 * 60 * 60);

    await ses.cookies.set({
      url: 'https://www.twitch.tv',
      name: 'auth-token',
      value: tokenLimpo,
      domain: '.twitch.tv',
      path: '/',
      secure: true,
      httpOnly: false,
      sameSite: 'no_restriction',
      expirationDate: expiraUmAno
    });

    const twilightPayload = encodeURIComponent(JSON.stringify({
      authToken: tokenLimpo,
      displayName: displayName,
      id: String(userId),
      login: nomeUsuario,
      roles: { isStaff: false },
      version: 2
    }));

    await ses.cookies.set({
      url: 'https://www.twitch.tv',
      name: 'twilight-user',
      value: twilightPayload,
      domain: '.twitch.tv',
      path: '/',
      secure: true,
      httpOnly: false,
      sameSite: 'no_restriction',
      expirationDate: expiraUmAno
    });

    await ses.cookies.set({
      url: 'https://www.twitch.tv',
      name: 'login',
      value: nomeUsuario,
      domain: '.twitch.tv',
      path: '/',
      secure: true,
      sameSite: 'no_restriction',
      expirationDate: expiraUmAno
    });

    await ses.cookies.set({
      url: 'https://www.twitch.tv',
      name: 'name',
      value: nomeUsuario,
      domain: '.twitch.tv',
      path: '/',
      secure: true,
      sameSite: 'no_restriction',
      expirationDate: expiraUmAno
    });

    await ses.cookies.flushStore();

    const contas = await notificarContasAtualizadas();

    const cfg = lerCfg();
    consultarLives(cfg).then(lives => {
      const canaisOnline = lives.map(l => l.canal);
      sincronizarPresencaNoChatSlot(slot.id, nomeUsuario, tokenLimpo, canaisOnline);
    }).catch(() => {});

    return { sucesso: true, usuario: nomeUsuario, slotId: slot.id, contas };
  } catch (err) {
    return { sucesso: false, erro: err.message };
  }
});

ipcMain.on('login', (_evento, slotId) => {
  abrirLoginSlot(slotId || 1);
});

ipcMain.on('abrir-externo', (_evento, url) => {
  try {
    const destino = new URL(url);
    if (destino.protocol === 'https:') {
      shell.openExternal(destino.toString());
    }
  } catch {}
});

app.whenReady().then(async () => {
  try {
    configurarTodasSessoes();

    janelaPrincipal = new BrowserWindow({
      width: 1280,
      height: 800,
      minWidth: 900,
      minHeight: 600,
      title: 'Twitch Live Viewer - PokeIdle (Mini-PC Server)',
      autoHideMenuBar: true,
      webPreferences: {
        preload: preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
        webviewTag: true,
        backgroundThrottling: false
      }
    });

    janelaPrincipal.loadFile(path.join(__dirname, 'public', 'index.html'));

    janelaPrincipal.webContents.setWindowOpenHandler(({ url }) => {
      shell.openExternal(url);
      return { action: 'deny' };
    });
  } catch (erro) {
    console.error('Erro ao iniciar:', erro);
    app.quit();
  }
});

app.on('window-all-closed', () => {
  for (const slotId of conexoesIrc.keys()) {
    fecharIrcDoSlot(slotId);
  }
  if (process.platform !== 'darwin') app.quit();
});