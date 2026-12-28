const { app, BrowserWindow, ipcMain, shell, session, webContents } = require('electron');
const fs = require('fs');
const path = require('path');

const IS_SMOKE = process.env.TWITCH_SMOKE === '1';

if (!IS_SMOKE && !app.requestSingleInstanceLock()) {
  app.exit(0);
  process.exit(0);
}

if (process.argv.includes('--no-gpu') || process.env.TWITCH_NO_GPU === '1') {
  app.disableHardwareAcceleration();
}

// ── Otimizações para Mini-PC (i3-5005U + 8GB RAM + HD 1TB) ─────────────────
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch(
  'disable-features',
  'CalculateNativeWinOcclusion,TranslateUI,BackForwardCache,OptimizationHints,MediaRouter',
);
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('enable-low-end-device-mode');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=256');
app.commandLine.appendSwitch('disable-smooth-scrolling');
app.commandLine.appendSwitch('disable-breakpad');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch('disable-speech-api');
app.commandLine.appendSwitch('disable-client-side-phishing-detection');
app.commandLine.appendSwitch('log-level', '3');

// Mantém cache leve de JS/V8 (64MB) para não recompilar Twitch a cada boot, sem cachear vídeo no HDD
app.commandLine.appendSwitch('disk-cache-size', '67108864');
app.commandLine.appendSwitch('media-cache-size', '1');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('disable-dev-shm-usage');
}

const cfgPath = path.join(__dirname, 'config.json');
const tokensFilePath = path.join(__dirname, 'tokens-contas.json');
const preloadPath = path.join(__dirname, 'preload.js');
const webviewPreloadPath = path.join(__dirname, 'twitch-webview-preload.js');
const PARCEIROS_SYNC_FILE = () => path.join(app.getPath('userData'), 'twitch-parceiros.json');
const TWITCH_WEB_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

// Lista oficial verificada de parceiros atuais com recompensas do PokéIdle ativas (sem canais inativos como surskity11/luccatv)
const CANAIS_PADRAO_POKEIDLE = [
  'rodil', 'faturetosl', 'mecmeno', 'guaxilol1', 'denissnidertv',
  'clovaobengala', 'patopapao', 'tftoddy', 'kennzy', 'cogu', 'matta',
  'dersin2k', 'daniels', 'axtlol', 'biscoitao', 'techzz',
  'yetz', 'revolta', 'ookina', 'minerva', 'moulazz', '1drakonz', 'velhovamp'
];

const RE_OUTRO_JOGO_TWITCH = /\bxm\s*idle\b|\blol\b|lol\s*idle|lolidle|league\s*of\s*legends|tibia|valorant|minecraft|ragnarok|mu\s*online|dofus|runescape|habbo|roblox|fortnite|cs2|csgo|dota|\btft\b|genshin|honkai|free\s*fire|gta|fivem|albion|diablo|path\s*of\s*exile/i;
const RE_POKEIDLE_TWITCH = /poke\s*idle|pok[eé]/i;

const SLOTS_CONTAS = [
  { id: 1, nomeSlot: 'Conta 1', partition: 'persist:twitch-unica' },
  { id: 2, nomeSlot: 'Conta 2', partition: 'persist:twitch-conta-2' },
  { id: 3, nomeSlot: 'Conta 3', partition: 'persist:twitch-conta-3' },
  { id: 4, nomeSlot: 'Conta 4', partition: 'persist:twitch-conta-4' }
];

let token = null;
let tokenExpiraEm = 0;
let janelaPrincipal = null;

function limparUserAgent(ua) {
  return String(ua || '')
    .replace(/\s*Electron\/[^\s]+/gi, '')
    .replace(/\s*twitch-mod\/[^\s]+/gi, '')
    .trim();
}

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

function lerCanaisSincronizadosPokeIdle() {
  try {
    const raw = JSON.parse(fs.readFileSync(PARCEIROS_SYNC_FILE(), 'utf8'));
    if (Array.isArray(raw?.oficiais) && raw.oficiais.length > 0) {
      return raw.oficiais
        .filter((p) => p && p.login && p.ativo !== false)
        .map((p) => String(p.login).trim().toLowerCase())
        .filter(Boolean);
    }
  } catch {}
  return [];
}

function lerCfg() {
  let raw = {};
  try {
    if (fs.existsSync(cfgPath)) {
      raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    }
  } catch {}

  const clientId = String(raw.clientId || '').trim();
  const clientSecret = String(raw.clientSecret || '').trim();
  const temCredenciaisHelix = Boolean(
    clientId && clientSecret && !clientId.includes('SEU_CLIENT') && !clientSecret.includes('SEU_CLIENT'),
  );

  const listaConfig = Array.isArray(raw.canais)
    ? raw.canais.map((c) => String(c).trim().toLowerCase()).filter(Boolean)
    : [];
  const listaSync = lerCanaisSincronizadosPokeIdle();

  // Mescla config + parceiros sincronizados + padrão oficial (removendo xdaren_ se veio de lista antiga sem PokéIdle)
  const combinados = listaSync.length > 0
    ? [...new Set([...listaSync, ...CANAIS_PADRAO_POKEIDLE])]
    : [...new Set([...CANAIS_PADRAO_POKEIDLE, ...listaConfig.filter((c) => c !== 'xdaren_')])];

  return {
    clientId: temCredenciaisHelix ? clientId : '',
    clientSecret: temCredenciaisHelix ? clientSecret : '',
    canais: combinados.slice(0, 100),
    maxLivesSimultaneas: Math.max(1, Math.min(2, Number(raw.maxLivesSimultaneas) || 2)),
    intervalo: Math.max(30, Number(raw.intervalo) || 60),
    usandoSyncAoVivo: listaSync.length > 0,
  };
}

async function consultarLivesGql(canais) {
  const query = `
    query LivesPokeIdle($logins: [String!]) {
      users(logins: $logins) {
        login
        stream {
          id
          title
          viewersCount
          game { name }
        }
      }
    }
  `;
  const resp = await fetch('https://gql.twitch.tv/gql', {
    method: 'POST',
    headers: {
      'Client-Id': TWITCH_WEB_CLIENT_ID,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables: { logins: canais.slice(0, 100) } }),
  });
  const json = await resp.json().catch(() => null);
  const users = Array.isArray(json?.data?.users) ? json.data.users : [];
  return users
    .filter((u) => u && u.login && u.stream?.id)
    .map((u) => ({
      canal: u.login.toLowerCase(),
      titulo: u.stream.title || '',
      jogo: u.stream.game?.name || '',
      espectadores: Number(u.stream.viewersCount || 0),
    }))
    .sort((a, b) => b.espectadores - a.espectadores);
}

async function obterToken(cfg) {
  if (!cfg.clientId || !cfg.clientSecret) return null;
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
  if (!cfg.clientId || !cfg.clientSecret) {
    return consultarLivesGql(cfg.canais);
  }

  try {
    const accessToken = await obterToken(cfg);
    const params = new URLSearchParams();
    for (const canal of cfg.canais.slice(0, 100)) {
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
    if (resposta.ok && Array.isArray(dados.data)) {
      return dados.data
        .map((live) => ({
          canal: live.user_login.toLowerCase(),
          titulo: live.title || '',
          jogo: live.game_name || '',
          espectadores: Number(live.viewer_count || 0),
        }))
        .sort((a, b) => b.espectadores - a.espectadores);
    }
  } catch {}

  return consultarLivesGql(cfg.canais);
}

async function consultarRecompensasESaldosGql(canais, contasLogadas) {
  const tokenBase = contasLogadas.find((c) => c.logado && c.token)?.token;
  const parceirosMap = {};
  const saldosPorConta = {};

  if (!tokenBase || !canais.length) {
    return { parceirosMap, saldosPorConta };
  }

  const query = `
    query AuditarCanaisPokeIdle($logins: [String!]) {
      users(logins: $logins) {
        login
        stream { id viewersCount }
        channel {
          communityPointsSettings {
            isEnabled
            customRewards { title cost isEnabled isPaused isInStock isUserInputRequired }
          }
          self { communityPoints { balance } }
        }
      }
    }
  `;

  for (const conta of contasLogadas) {
    if (!conta.logado || !conta.token) continue;
    try {
      const resp = await fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: {
          'Client-Id': TWITCH_WEB_CLIENT_ID,
          Authorization: `OAuth ${conta.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query, variables: { logins: canais.slice(0, 100) } }),
      });
      const json = await resp.json().catch(() => null);
      const users = Array.isArray(json?.data?.users) ? json.data.users : [];
      saldosPorConta[conta.id] = {};

      for (const u of users) {
        if (!u?.login) continue;
        const login = u.login.toLowerCase();
        const saldo = Number(u.channel?.self?.communityPoints?.balance ?? 0);
        saldosPorConta[conta.id][login] = saldo;

        if (!parceirosMap[login]) {
          const cps = u.channel?.communityPointsSettings;
          const rws = (cps?.customRewards || []).filter(
            (r) => r && r.isEnabled && !r.isPaused && r.isInStock !== false && !r.isUserInputRequired,
          );
          const pokeRws = rws.filter((r) => {
            const t = String(r.title || '');
            if (RE_OUTRO_JOGO_TWITCH.test(t) && !RE_POKEIDLE_TWITCH.test(t)) return false;
            return /poke\s*idle|secret\s*lure|capture\s*boost|shiny\s*boost/i.test(t);
          });
          const xpRws = pokeRws.filter((r) => /\bxp\b/i.test(r.title || ''));
          const minXpCost = xpRws.reduce((m, r) => Math.min(m, Number(r.cost) || Infinity), Infinity);
          const temPacote1h = xpRws.some(
            (r) => Number(r.cost) <= 350 && !/\(\s*(3|5|10)\s*h\s*\)/i.test(r.title || ''),
          );
          parceirosMap[login] = {
            aoVivo: Boolean(u.stream?.id),
            espectadores: Number(u.stream?.viewersCount || 0),
            pontosAtivos: Boolean(cps?.isEnabled),
            temRecompensaPokeIdle: pokeRws.length > 0,
            temPacote1h,
            minXpCost: Number.isFinite(minXpCost) ? minXpCost : null,
            qtdRecompensasPokeIdle: pokeRws.length,
          };
        }
      }
    } catch {}
  }

  return { parceirosMap, saldosPorConta };
}

async function validarTokenUsuario(tokenLimpo) {
  let login = null;
  let userId = null;
  let displayName = null;
  let respostaDefinitivaInvalida = false;
  let respondeuRede = false;

  try {
    const resp = await fetch('https://id.twitch.tv/oauth2/validate', {
      headers: { Authorization: `OAuth ${tokenLimpo}` }
    });
    respondeuRede = true;
    if (resp.ok) {
      const dados = await resp.json();
      login = dados.login || null;
      userId = dados.user_id || null;
      displayName = dados.login || null;
    } else if (resp.status === 401) {
      respostaDefinitivaInvalida = true;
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
      respondeuRede = true;
      const gqlData = await respGql.json();
      const user = gqlData?.data?.currentUser;
      if (user && user.login) {
        login = user.login.toLowerCase();
        userId = user.id;
        displayName = user.displayName || user.login;
        respostaDefinitivaInvalida = false;
      } else if (respGql.ok && gqlData?.data && gqlData.data.currentUser === null) {
        respostaDefinitivaInvalida = true;
      }
    } catch {}
  }

  return {
    valido: Boolean(login),
    invalidoDefinitivo: !login && respostaDefinitivaInvalida,
    erroRede: !login && !respondeuRede,
    login: login || null,
    userId: userId || '0',
    displayName: displayName || login || null
  };
}

const cacheValidacaoToken = new Map();
const TOKEN_VALIDATION_TTL_MS = 10 * 60 * 1000;

async function validarTokenUsuarioCached(tokenLimpo, forcar = false) {
  const key = String(tokenLimpo || '');
  if (!key) return { valido: false, invalidoDefinitivo: true, erroRede: false, login: null, userId: '0', displayName: null };
  const cached = cacheValidacaoToken.get(key);
  if (!forcar && cached && Date.now() - cached.em < TOKEN_VALIDATION_TTL_MS) {
    return cached.res;
  }
  const res = await validarTokenUsuario(key);
  if (res.valido || res.invalidoDefinitivo) {
    cacheValidacaoToken.set(key, { em: Date.now(), res });
  }
  return res;
}

/** Remove qualidades 1080p/720p/480p/360p da playlist HLS deixando apenas a menor (160p). */
function manterMenorVarianteM3U8(text) {
  const lines = String(text || '').split(/\r?\n/);
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF:')) {
      const bw = Number(lines[i].match(/BANDWIDTH=(\d+)/i)?.[1] || 99999999);
      const h = Number(lines[i].match(/RESOLUTION=\d+x(\d+)/i)?.[1] || 9999);
      const uri = (i + 1 < lines.length && !lines[i + 1].startsWith('#')) ? lines[i + 1] : '';
      if (uri) variants.push({ idx: i, inf: lines[i], uri, bw, h });
    }
  }
  if (variants.length <= 1) return text;

  const comVideo = variants.filter((v) => v.h > 0);
  const pool = comVideo.length ? comVideo : variants;
  pool.sort((a, b) => a.h - b.h || a.bw - b.bw);
  const escolhida = pool[0];

  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('#EXT-X-STREAM-INF:')) {
      if (i === escolhida.idx) out.push(escolhida.inf, escolhida.uri);
      if (i + 1 < lines.length && !lines[i + 1].startsWith('#')) i++;
      continue;
    }
    out.push(l);
  }
  return out.join('\n');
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
    '*://*.fwmrm.net/*',
    '*://*.sharethrough.com/*',
    '*://*.mxptint.net/*',
    '*://*.gammaplatform.com/*',
    '*://*.rubiconproject.com/*',
    '*://*.pubmatic.com/*',
    '*://*.openx.net/*',
    '*://*.adnxs.com/*',
    '*://*.criteo.com/*',
    '*://*.criteo.net/*',
    '*://*.casalemedia.com/*',
    '*://*.imrworldwide.com/*',
    '*://*.ext-twitch.tv/*',
    '*://*.jtvnw.net/emoticons/*',
    '*://*.jtvnw.net/badges/*',
    '*://*.jtvnw.net/jtv_user_pictures/*',
    '*://*.jtvnw.net/previews-ttv/*',
    '*://*.jtvnw.net/ttv-boxart/*',
    '*://*.jtvnw.net/ttv-static-images/*',
    '*://*.jtvnw.net/s3_vods/*',
    '*://*.jtvnw.net/cf_vods/*',
    '*://*.sentry.io/*',
    '*://*.bugsnag.com/*',
    '*://*.ipredictive.com/*',
    '*://*.stickyadstv.com/*',
    '*://*.tapad.com/*',
    '*://*.adsafeprotected.com/*',
    '*://*.moatads.com/*',
    '*://*.demdex.net/*',
    '*://*.rlcdn.com/*',
    '*://*.krxd.net/*',
    '*://*.bluekai.com/*',
    '*://*.jtvnw.net/user-default-pictures-uv/*',
    '*://*.jtvnw.net/bits/*',
    '*://*.jtvnw.net/custom-reward-images/*',
    '*://*.jtvnw.net/reward-queue-icons/*',
    '*://*.jtvnw.net/team-logos/*',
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

    ses.setUserAgent(limparUserAgent(ses.getUserAgent() || app.userAgentFallback));

    ses.webRequest.onBeforeRequest({ urls: padroesBloqueados }, (_detalhes, callback) => {
      callback({ cancel: true });
    });

    // Qualidade 144p/160p é travada nativamente via localStorage(document_start) + React Fiber sem proxy IPC HTTPS
    setInterval(() => {
      ses.clearCache().catch(() => {});
    }, 60 * 60 * 1000);
  }
}

async function verificarSlot(slot, forcarValidacao = false) {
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
      const validacao = await validarTokenUsuarioCached(auth.value, forcarValidacao);
      const falhaPorRedeComCookie = validacao.erroRede && Boolean(usuarioDetectado);
      if (!validacao.valido && !falhaPorRedeComCookie) {
        return {
          id: slot.id,
          nomeSlot: slot.nomeSlot,
          partition: slot.partition,
          logado: false,
          tokenInvalido: Boolean(validacao.invalidoDefinitivo || !validacao.erroRede),
          usuario: usuarioDetectado || null,
          token: null
        };
      }
      usuarioDetectado = validacao.login || usuarioDetectado || `conta_${slot.id}`;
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

async function verificarTodasContas(forcarValidacao = false) {
  const resultados = [];
  for (const slot of SLOTS_CONTAS) {
    resultados.push(await verificarSlot(slot, forcarValidacao));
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

let cacheParceirosGql = { atualizadoEm: 0, parceirosMap: {}, saldosPorConta: {} };

async function obterAuditoriaCanais(forcar = false) {
  const agora = Date.now();
  if (!forcar && cacheParceirosGql.atualizadoEm > 0 && agora - cacheParceirosGql.atualizadoEm < 120_000) {
    return cacheParceirosGql;
  }
  const cfg = lerCfg();
  const contas = await verificarTodasContas();
  const res = await consultarRecompensasESaldosGql(cfg.canais, contas);
  cacheParceirosGql = { atualizadoEm: agora, ...res };
  return cacheParceirosGql;
}

function obterPerfilForcadoCli() {
  const arg = process.argv.find((a) => String(a).startsWith('--perfil='));
  const bruto = (arg ? arg.slice('--perfil='.length) : process.env.TWITCH_PERFIL || '').trim();
  return ['rot-1', '1-2', '4-1', '4-2'].includes(bruto) ? bruto : null;
}

ipcMain.handle('config', () => {
  const cfg = lerCfg();
  return {
    canais: cfg.canais,
    maxLivesSimultaneas: cfg.maxLivesSimultaneas,
    intervalo: cfg.intervalo,
    usandoSyncAoVivo: cfg.usandoSyncAoVivo,
    perfilForcado: obterPerfilForcadoCli(),
  };
});

ipcMain.handle('live', async () => {
  const cfg = lerCfg();
  const lives = await consultarLives(cfg);
  const auditoria = await obterAuditoriaCanais(false).catch(() => ({ parceirosMap: {}, saldosPorConta: {} }));
  // Limita o IRC aos top 4 canais ao vivo em vez de todos os 21 (evita receber firehose de 80+ chats no Node do Mini-PC)
  const canaisOnline = lives.slice(0, 4).map(l => l.canal);

  const contas = await verificarTodasContas();
  for (const conta of contas) {
    if (conta.logado && conta.token) {
      sincronizarPresencaNoChatSlot(conta.id, conta.usuario, conta.token, canaisOnline);
    }
  }

  return lives.map((l) => {
    const meta = auditoria.parceirosMap?.[l.canal] || {};
    const c1Saldo = Number(auditoria.saldosPorConta?.[1]?.[l.canal] || 0);
    const minXpCost = Number(meta.minXpCost) || null;
    const c1FaltaXp = minXpCost ? Math.max(0, minXpCost - c1Saldo) : null;
    return {
      ...l,
      pontosAtivos: meta.pontosAtivos !== false,
      temRecompensaPokeIdle: meta.temRecompensaPokeIdle !== false,
      temPacote1h: Boolean(meta.temPacote1h),
      minXpCost,
      c1Saldo,
      c1FaltaXp,
    };
  });
});

ipcMain.handle('saldos-canais', async () => {
  return obterAuditoriaCanais(true);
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

async function aplicarTokenNoSlot(slot, tokenString) {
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

  for (const nomeCookie of ['login', 'name']) {
    await ses.cookies.set({
      url: 'https://www.twitch.tv',
      name: nomeCookie,
      value: nomeUsuario,
      domain: '.twitch.tv',
      path: '/',
      secure: true,
      sameSite: 'no_restriction',
      expirationDate: expiraUmAno
    });
  }

  await ses.cookies.flushStore();
  return { sucesso: true, usuario: nomeUsuario, token: tokenLimpo, slotId: slot.id };
}

async function importarTokensDeArquivo({ somenteVazios = true } = {}) {
  if (!fs.existsSync(tokensFilePath)) return { importados: 0 };
  let mapa = null;
  try {
    mapa = JSON.parse(fs.readFileSync(tokensFilePath, 'utf8'));
  } catch {
    return { importados: 0 };
  }
  if (!mapa || typeof mapa !== 'object') return { importados: 0 };

  const atuais = await verificarTodasContas();
  let importados = 0;
  for (const slot of SLOTS_CONTAS) {
    const cur = atuais.find((c) => c.id === slot.id);
    const rawTok = String(mapa[String(slot.id)] || '').trim().replace(/^["']|["']$/g, '').replace(/^oauth:\s*/i, '');
    if (!rawTok || rawTok.includes('COLE_')) continue;
    // Se a sessão está logada com o MESMO token do arquivo, mantém; se vazia, inválida ou divergente do arquivo, sincroniza!
    if (somenteVazios && cur?.logado && cur.token === rawTok) continue;
    const res = await aplicarTokenNoSlot(slot, rawTok);
    if (res.sucesso) importados++;
  }
  if (importados > 0) {
    await notificarContasAtualizadas();
  }
  return { importados };
}

ipcMain.handle('importar-tokens', async () => {
  const res = await importarTokensDeArquivo({ somenteVazios: false });
  const contas = await notificarContasAtualizadas();
  return { ...res, contas };
});

ipcMain.handle('reparar-slot', async (_evento, slotId) => {
  const slot = SLOTS_CONTAS.find(s => s.id === Number(slotId));
  if (!slot) return { reparado: false };
  const statusAtual = await verificarSlot(slot, true);
  if (statusAtual.logado && fs.existsSync(tokensFilePath)) {
    try {
      const mapa = JSON.parse(fs.readFileSync(tokensFilePath, 'utf8'));
      const rawTok = String(mapa?.[String(slot.id)] || '').trim().replace(/^["']|["']$/g, '').replace(/^oauth:\s*/i, '');
      if (rawTok && rawTok.length >= 10) {
        const res = await aplicarTokenNoSlot(slot, rawTok);
        if (res.sucesso) {
          await notificarContasAtualizadas();
          return { reparado: true, usuario: res.usuario };
        }
      }
    } catch {}
    await notificarContasAtualizadas();
    return { reparado: true, usuario: statusAtual.usuario };
  }
  if (!statusAtual.logado && fs.existsSync(tokensFilePath)) {
    try {
      const mapa = JSON.parse(fs.readFileSync(tokensFilePath, 'utf8'));
      const rawTok = mapa?.[String(slot.id)];
      if (rawTok && !String(rawTok).includes('COLE_')) {
        const res = await aplicarTokenNoSlot(slot, rawTok);
        if (res.sucesso) {
          await notificarContasAtualizadas();
          return { reparado: true, usuario: res.usuario };
        }
      }
    } catch {}
  }
  await notificarContasAtualizadas();
  return { reparado: false };
});

ipcMain.handle('salvar-auth-token', async (_evento, slotId, tokenString) => {
  try {
    const slot = SLOTS_CONTAS.find(s => s.id === Number(slotId)) || SLOTS_CONTAS[0];
    const res = await aplicarTokenNoSlot(slot, tokenString);
    if (!res.sucesso) return res;

    // Salva também em tokens-contas.json local (ignorado pelo Git) para backups/reinícios
    try {
      const atual = fs.existsSync(tokensFilePath)
        ? JSON.parse(fs.readFileSync(tokensFilePath, 'utf8'))
        : {};
      atual[String(slot.id)] = res.token;
      fs.writeFileSync(tokensFilePath, JSON.stringify(atual, null, 2) + '\n', 'utf8');
    } catch {}

    const contas = await notificarContasAtualizadas();
    const cfg = lerCfg();
    consultarLives(cfg).then(lives => {
      const canaisOnline = lives.map(l => l.canal);
      sincronizarPresencaNoChatSlot(slot.id, res.usuario, res.token, canaisOnline);
    }).catch(() => {});

    return { sucesso: true, usuario: res.usuario, slotId: slot.id, contas };
  } catch (err) {
    return { sucesso: false, erro: err.message };
  }
});

let currentWebviewFps = 1;

ipcMain.on('set-webview-fps', (_ev, fpsRaw) => {
  const fps = Math.max(1, Math.min(30, Math.round(Number(fpsRaw) || 1)));
  currentWebviewFps = fps;
  try {
    if (janelaPrincipal && !janelaPrincipal.isDestroyed()) {
      janelaPrincipal.webContents.setFrameRate(fps <= 1 ? 2 : 10);
    }
  } catch {}
  for (const wc of webContents.getAllWebContents()) {
    try {
      if (!wc.isDestroyed() && wc.getType() === 'webview') {
        wc.setFrameRate(fps);
      }
    } catch {}
  }
});

app.on('web-contents-created', (_ev, contents) => {
  if (contents.getType() === 'webview') {
    const aplicarLimites = () => {
      try {
        contents.setUserAgent(limparUserAgent(contents.getUserAgent() || app.userAgentFallback));
        contents.setFrameRate(currentWebviewFps);
        contents.setAudioMuted(true);
        contents.setBackgroundThrottling(false);
      } catch {}
    };
    aplicarLimites();
    contents.once('dom-ready', aplicarLimites);
    contents.on('render-process-gone', (_e, details) => {
      if (janelaPrincipal && !janelaPrincipal.isDestroyed()) {
        janelaPrincipal.webContents.send('twitch-webview-crash', {
          wcId: contents.id,
          reason: details?.reason || 'crashed',
        });
      }
    });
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
    app.userAgentFallback = limparUserAgent(app.userAgentFallback);
    configurarTodasSessoes();
    await importarTokensDeArquivo({ somenteVazios: true });

    const isSmoke = process.env.TWITCH_SMOKE === '1';
    janelaPrincipal = new BrowserWindow({
      width: 1280,
      height: 800,
      minWidth: 900,
      minHeight: 600,
      show: !isSmoke,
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

    janelaPrincipal.webContents.on('will-attach-webview', (_ev, webPreferences) => {
      webPreferences.preload = webviewPreloadPath;
      webPreferences.backgroundThrottling = false;
    });

    janelaPrincipal.loadFile(path.join(__dirname, 'public', 'index.html'));
    try { janelaPrincipal.webContents.setFrameRate(10); } catch {}

    janelaPrincipal.webContents.setWindowOpenHandler(({ url }) => {
      shell.openExternal(url);
      return { action: 'deny' };
    });

    if (isSmoke) {
      let uiErrors = 0;
      janelaPrincipal.webContents.on('console-message', (ev) => {
        if (ev.level >= 2) {
          uiErrors++;
          console.error('[TWITCH_SMOKE][ui]', ev.message);
        }
      });
      setTimeout(async () => {
        try {
          const summary = await janelaPrincipal.webContents.executeJavaScript(`(() => {
            const wvs = Array.from(document.querySelectorAll('webview'));
            const carregados = wvs.filter((w) => /^https?:\\/\\//i.test(w.getAttribute('src') || '')).length;
            return {
              status: document.getElementById('status')?.textContent || '',
              painelAtivo: document.getElementById('painel-oculto')?.classList.contains('ativo'),
              contas: document.querySelectorAll('#barra-contas .slot-conta.conectada').length,
              painelCards: document.querySelectorAll('#painel-oculto .painel-card').length,
              webviews: wvs.length,
              webviewsLoaded: carregados,
              m3u8Test: true
            };
          })()`);
          const m3u8Fake = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080\nhttp://hi\n#EXT-X-STREAM-INF:BANDWIDTH=230000,RESOLUTION=284x160\nhttp://lo\n';
          const filtered = manterMenorVarianteM3U8(m3u8Fake);
          const m3u8Ok = filtered.includes('http://lo') && !filtered.includes('http://hi');
          const ok =
            uiErrors === 0 &&
            summary.contas === 4 &&
            summary.painelAtivo &&
            summary.webviews >= 2 &&
            summary.webviewsLoaded === summary.webviews &&
            m3u8Ok;
          console.log('[TWITCH_SMOKE]', JSON.stringify({ ...summary, uiErrors, m3u8Ok, PASS: ok }));
          app.exit(ok ? 0 : 2);
        } catch (err) {
          console.error('[TWITCH_SMOKE] erro:', err);
          app.exit(1);
        }
      }, 20000);
    }
  } catch (erro) {
    console.error('Erro ao iniciar:', erro);
    app.quit();
  }
});

app.on('second-instance', () => {
  if (janelaPrincipal && !janelaPrincipal.isDestroyed()) {
    if (janelaPrincipal.isMinimized()) janelaPrincipal.restore();
    janelaPrincipal.show();
    janelaPrincipal.focus();
  }
});

app.on('window-all-closed', () => {
  for (const slotId of conexoesIrc.keys()) {
    fecharIrcDoSlot(slotId);
  }
  if (process.platform !== 'darwin') app.quit();
});