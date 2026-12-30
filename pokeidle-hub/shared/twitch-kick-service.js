'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { BrowserWindow, session } = require('electron');
const routines = require('./routines');

const ULID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const KICK_DEDUP_COOLDOWN_MS = 90_000; // 90s contra clique duplo; permite resgatar novamente assim que juntar 200 pts

function gerarUlid(nowMs = Date.now()) {
  let time = Math.max(0, Math.floor(Number(nowMs) || Date.now()));
  let timePart = '';
  for (let i = 0; i < 10; i++) {
    timePart = ULID_ALPHABET.charAt(time % 32) + timePart;
    time = Math.floor(time / 32);
  }
  const randBytes = crypto.randomBytes(16);
  let randPart = '';
  for (let i = 0; i < 16; i++) {
    randPart += ULID_ALPHABET.charAt(randBytes[i] & 31);
  }
  return timePart + randPart;
}

const TWITCH_GQL_URL = 'https://gql.twitch.tv/gql';
const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const SALDO_MINIMO_RESGATE = 300;
const KICK_MAX_LIVES = 2;
const SLOT_TO_ACC = { '1': 'c1', '2': 'c2', '3': 'c3', '4': 'c4' };
const ACC_TO_SLOT = { c1: '1', c2: '2', c3: '3', c4: '4' };

// Fallback unificado de canais oficiais parceiros do PokéIdle (removidos canais antigos sem recompensas PokéIdle)
const CANAIS_PARCEIROS_PADRAO = [
  'clovaobengala', 'rodil', 'patopapao', 'tftoddy', 'kennzy',
  'faturetosl', 'denissnidertv', 'cogu', 'matta',
  'dersin2k', 'mecmeno', 'daniels', 'axtlol', 'biscoitao',
  'techzz', 'guaxilol1', 'yetz', 'revolta', 'ookina',
  'minerva', 'moulazz', '1drakonz', 'velhovamp',
];

// Fallback de parceiros oficiais da Kick no PokeIdle caso C1 ainda não tenha sincronizado kick.oficiais (ex: C1 no Mini-PC)
const CANAIS_KICK_PARCEIROS_PADRAO = [
  'yetz', 'axt', 'biscoitao', 'rodil', 'patopapao2', 'tftoddy',
  'denissnider', 'cogu', 'clovaobengalalol', 'ayellol',
  'kennzy', 'baiano', 'minerva', 'brtt', 'takeshi', 'jukes', 'yoda', 'rakin', 'kami',
];

// Recompensa de outro jogo nunca pode ser resgatada como bônus PokeIdle (ex: "XM Idle: Bônus +15% XP (1h)", "+10% XP no LoL Idle")
const RE_OUTRO_JOGO_KICK = /\bxm\s*idle\b|\blol\b|lol\s*idle|lolidle|league\s*of\s*legends|tibia|valorant|minecraft|ragnarok|mu\s*online|dofus|runescape|habbo|roblox|fortnite|cs2|csgo|dota|\btft\b|genshin|honkai|free\s*fire|gta|fivem|albion|diablo|path\s*of\s*exile/i;
const RE_POKEIDLE_KICK = /poke\s*idle|pok[eé]/i;
const RE_OUTRO_JOGO_TWITCH = RE_OUTRO_JOGO_KICK;
const RE_POKEIDLE_TWITCH = RE_POKEIDLE_KICK;

function textoBateRecompensaTwitch(id, texto, custo = 0) {
  const txt = String(texto || '').replace(/\s+/g, ' ').trim();
  if (!txt) return false;
  // Bloqueia terminantemente recompensas de outros jogos (ex: "XM Idle: Bônus +15% XP (1h)" no #clovaobengala)
  if (RE_OUTRO_JOGO_TWITCH.test(txt) && !RE_POKEIDLE_TWITCH.test(txt)) return false;
  const c = Number(custo) || 0;
  const temDuracaoMaior = /\(\s*(3|5|10)\s*h\s*\)|\b(3|5|10)\s*h\b/i.test(txt);

  if (id === 'secret_lure_1h') {
    return /secret\s*lure/i.test(txt) && !temDuracaoMaior && (c === 1000 || !c);
  }
  if (id === 'xp_10h' || id === 'xp_5h' || id === 'xp_3h' || id === 'xp_1h') {
    if (!/\bxp\b/i.test(txt)) return false;
    // Exige menção a PokeIdle ou formato oficial "Bônus +15% XP" (já excluindo outros jogos acima)
    if (!RE_POKEIDLE_TWITCH.test(txt) && !/b[oô]nus\s*\+?\s*15%/i.test(txt)) return false;
    if (id === 'xp_10h') return /\(\s*10\s*h\s*\)|\b10\s*h\b/i.test(txt) || c === 3000;
    if (id === 'xp_5h') return /\(\s*5\s*h\s*\)|\b5\s*h\b/i.test(txt) || c === 1500;
    if (id === 'xp_3h') return /\(\s*3\s*h\s*\)|\b3\s*h\b/i.test(txt) || c === 900;
    return !temDuracaoMaior && (c === 300 || /\(\s*1\s*h\s*\)|\b1\s*h\b/i.test(txt) || !c);
  }
  if (id === 'capture_5h' || id === 'capture_3h' || id === 'capture_1h') {
    if (!/captur/i.test(txt)) return false;
    if (id === 'capture_5h') return /\(\s*5\s*h\s*\)|\b5\s*h\b/i.test(txt) || c === 2500;
    if (id === 'capture_3h') return /\(\s*3\s*h\s*\)|\b3\s*h\b/i.test(txt) || c === 1500;
    return !temDuracaoMaior && (c === 500 || /\(\s*1\s*h\s*\)|\b1\s*h\b/i.test(txt) || !c);
  }
  if (id === 'shiny_3h' || id === 'shiny_1h') {
    if (!/shiny/i.test(txt)) return false;
    if (id === 'shiny_3h') return /\(\s*3\s*h\s*\)|\b3\s*h\b/i.test(txt) || c === 3000;
    return !temDuracaoMaior && (c === 1000 || /\(\s*1\s*h\s*\)|\b1\s*h\b/i.test(txt) || !c);
  }
  return false;
}

const RECOMPENSA_SECRET_LURE_1H = {
  id: 'secret_lure_1h',
  bonusKey: 'secret_lure',
  group: 'secret_lure',
  nomeCurto: '+15% Secret Lure (1h)',
  custo: 1000,
  match: (txt, custo) => textoBateRecompensaTwitch('secret_lure_1h', txt, custo),
};

const RECOMPENSAS_TWITCH_CATALOGO = [
  RECOMPENSA_SECRET_LURE_1H,
  {
    id: 'xp_10h',
    bonusKey: 'xp',
    group: 'xp',
    nomeCurto: '+15% XP (10h)',
    custo: 3000,
    match: (txt, custo) => textoBateRecompensaTwitch('xp_10h', txt, custo),
  },
  {
    id: 'xp_5h',
    bonusKey: 'xp',
    group: 'xp',
    nomeCurto: '+15% XP (5h)',
    custo: 1500,
    match: (txt, custo) => textoBateRecompensaTwitch('xp_5h', txt, custo),
  },
  {
    id: 'xp_3h',
    bonusKey: 'xp',
    group: 'xp',
    nomeCurto: '+15% XP (3h)',
    custo: 900,
    match: (txt, custo) => textoBateRecompensaTwitch('xp_3h', txt, custo),
  },
  {
    id: 'xp_1h',
    bonusKey: 'xp',
    group: 'xp',
    nomeCurto: '+15% XP (1h)',
    custo: 300,
    match: (txt, custo) => textoBateRecompensaTwitch('xp_1h', txt, custo),
  },
  {
    id: 'capture_5h',
    bonusKey: 'captura',
    group: 'capture',
    nomeCurto: '+15% Capture Boost (5h)',
    custo: 2500,
    match: (txt, custo) => textoBateRecompensaTwitch('capture_5h', txt, custo),
  },
  {
    id: 'capture_3h',
    bonusKey: 'captura',
    group: 'capture',
    nomeCurto: '+15% Capture Boost (3h)',
    custo: 1500,
    match: (txt, custo) => textoBateRecompensaTwitch('capture_3h', txt, custo),
  },
  {
    id: 'capture_1h',
    bonusKey: 'captura',
    group: 'capture',
    nomeCurto: '+15% Capture Boost (1h)',
    custo: 500,
    match: (txt, custo) => textoBateRecompensaTwitch('capture_1h', txt, custo),
  },
  {
    id: 'shiny_3h',
    bonusKey: 'shiny',
    group: 'shiny',
    nomeCurto: '+15% Shiny Boost (3h)',
    custo: 3000,
    match: (txt, custo) => textoBateRecompensaTwitch('shiny_3h', txt, custo),
  },
  {
    id: 'shiny_1h',
    bonusKey: 'shiny',
    group: 'shiny',
    nomeCurto: '+15% Shiny Boost (1h)',
    custo: 1000,
    match: (txt, custo) => textoBateRecompensaTwitch('shiny_1h', txt, custo),
  },
];

function classificarRecompensaTwitch(rw) {
  if (!rw || !rw.title) return null;
  if (rw.isEnabled === false || rw.isPaused || rw.isInStock === false || rw.isUserInputRequired) return null;
  const cost = Number(rw.cost) || 0;
  for (const item of RECOMPENSAS_TWITCH_CATALOGO) {
    if (textoBateRecompensaTwitch(item.id, rw.title, cost)) {
      return {
        id: String(rw.id || ''),
        catalogId: item.id,
        group: item.group,
        nomeCurto: item.nomeCurto,
        title: String(rw.title),
        cost: cost || item.custo,
      };
    }
  }
  return null;
}

const RECOMPENSAS_TWITCH_PRIORIDADE = RECOMPENSAS_TWITCH_CATALOGO.filter((r) => r.id !== 'secret_lure_1h');

const KICK_BONUS_CATALOGO = [
  { id: 'xp', nome: '+15% XP', pattern: /\bxp\b/i },
  { id: 'captura', nome: '+15% Captura', pattern: /captur/i },
  { id: 'shiny', nome: '+15% Shiny', pattern: /shiny/i },
  { id: 'secret_lure', nome: 'Secret Lure', pattern: /secret\s*lure|lure/i },
  { id: 'loot', nome: 'Loot', pattern: /\bloot\b/i },
];

/**
 * Seleciona os melhores pacotes Kick (maior custo que cabe no saldo primeiro)
 * respeitando apenas os tipos de bônus escolhidos pelo usuário e deduplicação.
 */
function selecionarAlvosKick({
  rewards = [],
  balance = 0,
  canal = '',
  ledger = {},
  allowedKickBonuses = DEFAULT_BONUS_PREFS.kickBonuses,
  nowMs = Date.now(),
}) {
  const allowed = Array.isArray(allowedKickBonuses) ? allowedKickBonuses : [];
  if (!allowed.length) return [];
  let saldoRest = Math.max(0, Number(balance) || 0);

  const candidates = (Array.isArray(rewards) ? rewards : [])
    .filter((r) => {
      if (!r || !r.id || r.is_enabled === false || r.is_paused || r.is_user_input_required) return false;
      if (r.is_in_stock === false) return false;
      if (r.global_limit_remaining != null && Number(r.global_limit_remaining) <= 0) return false;
      const cost = Number(r.cost) || 0;
      if (!(cost > 0)) return false;
      return true;
    })
    .map((r) => ({
      id: String(r.id),
      title: String(r.title || ''),
      cost: Number(r.cost) || 0,
      matchedBonus: textoBateBonusKick(r.title || '', allowed),
    }))
    .filter((r) => {
      if (!r.matchedBonus) return false;
      // Bloqueia recompensas baratas de outros jogos/brincadeiras (ex: 20 pts XP) que não mencionem PokeIdle
      if (r.matchedBonus.id === 'xp' && r.cost < 100 && !RE_POKEIDLE_KICK.test(r.title)) return false;
      return true;
    });

  // Para cada tipo de bônus selecionado, prioriza o maior pacote que cabe no saldo (ex: 3h/5h/10h antes de 1h)
  const chosen = [];
  for (const bonusId of allowed) {
    const doTipo = candidates
      .filter((c) => c.matchedBonus.id === bonusId && c.cost <= saldoRest)
      .sort((a, b) => b.cost - a.cost);
    for (const c of doTipo) {
      if (routines.jaResgatadoRecentemente(ledger, { platform: 'kick', accountId: 'c1', channel: canal, bonusId: `${bonusId}:${c.id}` }, KICK_DEDUP_COOLDOWN_MS, nowMs)) {
        continue;
      }
      chosen.push(c);
      saldoRest -= c.cost;
      break;
    }
  }
  return chosen;
}

const DEFAULT_BONUS_PREFS = Object.freeze({
  twitchBonuses: ['secret_lure_1h', 'xp_3h', 'xp_1h', 'capture_3h', 'capture_1h'],
  secretLureOnlyC1: true,
  kickBonuses: ['xp', 'captura'],
});

function normalizarBonusPrefs(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const validTwitchIds = new Set(RECOMPENSAS_TWITCH_CATALOGO.map((r) => r.id));
  const validKickIds = new Set(KICK_BONUS_CATALOGO.map((r) => r.id));
  const tw = Array.isArray(src.twitchBonuses)
    ? [...new Set(src.twitchBonuses.map(String).filter((id) => validTwitchIds.has(id)))]
    : [...DEFAULT_BONUS_PREFS.twitchBonuses];
  const kk = Array.isArray(src.kickBonuses)
    ? [...new Set(src.kickBonuses.map(String).filter((id) => validKickIds.has(id)))]
    : [...DEFAULT_BONUS_PREFS.kickBonuses];
  return {
    twitchBonuses: tw,
    secretLureOnlyC1: src.secretLureOnlyC1 !== false,
    kickBonuses: kk,
  };
}

function textoBateBonusKick(texto, allowedKickIds = DEFAULT_BONUS_PREFS.kickBonuses) {
  const txt = String(texto || '');
  if (!txt.trim()) return null;
  if (RE_OUTRO_JOGO_KICK.test(txt) && !RE_POKEIDLE_KICK.test(txt)) {
    return null;
  }
  const allowed = new Set(Array.isArray(allowedKickIds) ? allowedKickIds : []);
  for (const item of KICK_BONUS_CATALOGO) {
    if (allowed.has(item.id) && item.pattern.test(txt)) {
      return item;
    }
  }
  return null;
}

function carregarCanaisParceirosKick(userDataDir, liveOficiais = []) {
  const map = new Map();
  const push = (rawSlug, nome = '', aoVivo = false) => {
    const slug = String(rawSlug || '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?kick\.com\//i, '').replace(/[/?#].*$/, '');
    if (!slug) return;
    const prev = map.get(slug);
    if (!prev) {
      map.set(slug, { slug, nome: nome || slug, ativo: true, aoVivo: !!aoVivo });
    } else if (aoVivo && !prev.aoVivo) {
      prev.aoVivo = true;
      if (nome) prev.nome = nome;
    }
  };

  for (const o of Array.isArray(liveOficiais) ? liveOficiais : []) {
    if (o && o.ativo !== false) push(o.slug || o.login, o.nome || o.slug, !!o.aoVivo);
  }
  if (userDataDir) {
    try {
      const p = path.join(userDataDir, 'kick-parceiros.json');
      if (fs.existsSync(p)) {
        const data = JSON.parse(fs.readFileSync(p, 'utf8'));
        for (const o of Array.isArray(data?.oficiais) ? data.oficiais : []) {
          if (o && o.ativo !== false) push(o.slug || o.login, o.nome || o.slug, false);
        }
      }
    } catch {}
  }
  for (const slug of CANAIS_KICK_PARCEIROS_PADRAO) push(slug, slug, false);
  return [...map.values()];
}

function salvarCanaisParceirosKick(userDataDir, oficiais = []) {
  if (!userDataDir || !Array.isArray(oficiais) || !oficiais.length) return;
  const clean = oficiais
    .filter((o) => o && o.ativo !== false && (o.slug || o.login))
    .map((o) => ({
      slug: String(o.slug || o.login).trim().toLowerCase(),
      nome: String(o.nome || o.slug || o.login),
      ativo: true,
      aoVivo: !!o.aoVivo,
    }));
  if (!clean.length) return;
  const p = path.join(userDataDir, 'kick-parceiros.json');
  fs.promises.writeFile(p, JSON.stringify({ atualizadoEm: Date.now(), oficiais: clean }), 'utf8').catch(() => {});
}

function selecionarCanaisKick2Lives({ manualSlugs = [], oficiais = [] } = {}) {
  const seen = new Set();
  const out = [];
  const pushSlug = (rawSlug, nome = '') => {
    const slug = String(rawSlug || '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?kick\.com\//i, '').replace(/[/?#].*$/, '');
    if (!slug || seen.has(slug) || out.length >= KICK_MAX_LIVES) return;
    seen.add(slug);
    out.push({ slug, nome: nome || slug });
  };
  for (const m of Array.isArray(manualSlugs) ? manualSlugs : []) pushSlug(m);
  const liveOficiais = (Array.isArray(oficiais) ? oficiais : []).filter((o) => o && o.ativo !== false && o.aoVivo);
  for (const o of liveOficiais) pushSlug(o.slug || o.login, o.nome || o.slug);
  return out;
}

function lerTokensContasSeguro(rootDir) {
  const home = require('os').homedir();
  const candidates = [
    path.join(rootDir, 'tokens-contas.json'),
    path.resolve(__dirname, '..', '..', 'tokens-contas.json'),
    path.join(home, 'Documentos', 'twitch-mod', 'tokens-contas.json'),
    path.join(home, 'twitch-mod', 'tokens-contas.json'),
  ];
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
      const out = [];
      for (const [slot, val] of Object.entries(raw || {})) {
        const token = typeof val === 'string' ? val.trim() : String(val?.token || '').trim();
        const accountId = SLOT_TO_ACC[String(slot)] || null;
        if (!accountId || !token) continue;
        out.push({ slot: String(slot), accountId, token });
      }
      return { ok: true, filePath: p, accounts: out };
    } catch (e) {
      return { ok: false, error: `Falha ao ler tokens-contas.json: ${e.message}`, accounts: [] };
    }
  }
  return { ok: false, error: 'tokens-contas.json não encontrado na raiz do projeto.', accounts: [] };
}

function carregarCanaisParceirosTwitch(userDataDir, liveGameChannels = []) {
  const set = new Set();
  for (const c of Array.isArray(liveGameChannels) ? liveGameChannels : []) {
    const login = String(c?.login || c || '').trim().toLowerCase();
    if (login) set.add(login);
  }
  try {
    const p = path.join(userDataDir, 'twitch-parceiros.json');
    if (fs.existsSync(p)) {
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      for (const o of Array.isArray(data?.oficiais) ? data.oficiais : []) {
        if (o?.ativo !== false && o?.login) set.add(String(o.login).trim().toLowerCase());
      }
    }
  } catch {}
  for (const c of CANAIS_PARCEIROS_PADRAO) set.add(c);
  return [...set].slice(0, 40);
}

async function consultarSaldosTwitchGql(token, canais) {
  const lista = Array.isArray(canais) && canais.length ? canais : CANAIS_PARCEIROS_PADRAO;
  const query = `query {
    currentUser { id login displayName }
    users(logins: ${JSON.stringify(lista)}) {
      login
      stream { id }
      channel {
        self { communityPoints { balance } }
        communityPointsSettings {
          isEnabled
          customRewards {
            id
            title
            cost
            isEnabled
            isPaused
            isInStock
            isUserInputRequired
          }
        }
      }
    }
  }`;
  const r = await fetch(TWITCH_GQL_URL, {
    method: 'POST',
    headers: {
      'Client-Id': TWITCH_CLIENT_ID,
      Authorization: `OAuth ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) {
    throw new Error(`Twitch GQL HTTP ${r.status}`);
  }
  const d = await r.json();
  const user = d?.data?.currentUser;
  if (!user || !user.login) {
    return { valid: false, error: 'Token Twitch inválido ou expirado (atualize no app da Twitch).' };
  }
  const canaisComSaldo = [];
  const canaisAcumulando = [];
  let totalPoints = 0;
  for (const u of d?.data?.users || []) {
    if (!u || !u.login) continue;
    const canal = String(u.login).toLowerCase();
    const saldo = Number(u.channel?.self?.communityPoints?.balance || 0);
    const aoVivo = !!u.stream;
    const cps = u.channel?.communityPointsSettings;
    const lojaAtiva = cps?.isEnabled !== false;
    const rawRewards = Array.isArray(cps?.customRewards) ? cps.customRewards : [];
    const activeRewards = lojaAtiva
      ? rawRewards.map(classificarRecompensaTwitch).filter(Boolean)
      : [];

    if (activeRewards.length > 0) {
      totalPoints += saldo;
    }
    if (!lojaAtiva || activeRewards.length === 0) continue;

    const redeemable = activeRewards.filter((rw) => rw.cost <= saldo);
    const hasRedeemableXp = redeemable.some((rw) => rw.group === 'xp');
    const minActiveCost = activeRewards.reduce((m, rw) => Math.min(m, rw.cost), Infinity);
    const minXpRw = activeRewards
      .filter((rw) => rw.group === 'xp')
      .sort((a, b) => a.cost - b.cost)[0] || null;

    if (redeemable.length > 0 && saldo >= SALDO_MINIMO_RESGATE) {
      canaisComSaldo.push({
        canal,
        saldo,
        aoVivo,
        hasRedeemableXp,
        minActiveCost: Number.isFinite(minActiveCost) ? minActiveCost : null,
        activeRewards,
      });
    } else if (saldo > 0 && minXpRw && saldo < minXpRw.cost) {
      canaisAcumulando.push({
        canal,
        saldo,
        aoVivo,
        targetCost: minXpRw.cost,
        targetName: minXpRw.nomeCurto,
        missing: Math.max(0, minXpRw.cost - saldo),
      });
    }
  }
  canaisComSaldo.sort(
    (a, b) =>
      (Number(b.hasRedeemableXp) - Number(a.hasRedeemableXp)) ||
      (Number(b.aoVivo) - Number(a.aoVivo)) ||
      (b.saldo - a.saldo),
  );
  canaisAcumulando.sort(
    (a, b) =>
      (Number(b.aoVivo) - Number(a.aoVivo)) ||
      (a.missing - b.missing) ||
      (b.saldo - a.saldo),
  );
  return {
    valid: true,
    usuario: {
      id: String(user.id || ''),
      login: String(user.login),
      displayName: String(user.displayName || user.login),
    },
    totalPoints,
    canaisComSaldo,
    nextGoal: canaisAcumulando[0] || null,
  };
}

async function injetarCookiesTwitchParticao(partition, token, usuario) {
  const ses = session.fromPartition(partition);
  const exp = Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60;
  const twilightPayload = encodeURIComponent(JSON.stringify({
    authToken: token,
    displayName: usuario.displayName,
    id: String(usuario.id),
    login: usuario.login,
    roles: { isStaff: false },
    version: 2,
  }));
  const base = { url: 'https://www.twitch.tv', domain: '.twitch.tv', path: '/', secure: true, sameSite: 'no_restriction', expirationDate: exp };
  await ses.cookies.set({ ...base, name: 'auth-token', value: token });
  await ses.cookies.set({ ...base, name: 'twilight-user', value: twilightPayload });
  await ses.cookies.set({ ...base, name: 'login', value: usuario.login });
  return ses;
}

function limparUserAgentTwitch(ua) {
  return String(ua || '')
    .replace(/\s*Electron\/[^\s]+/gi, '')
    .replace(/\s*pokeidle-hub\/[^\s]+/gi, '')
    .replace(/\s*twitch-mod\/[^\s]+/gi, '')
    .trim();
}

/**
 * Mescla dois ledgers de resgates (PC Principal <-> Mini-PC) sem perder entradas concluídas
 * e limitando o tamanho para manter o arquivo de configuração leve.
 */
function mesclarLedgersResgate(ledgerA = {}, ledgerB = {}, maxEntries = 80) {
  const merged = {};
  const ingest = (src) => {
    if (!src || typeof src !== 'object') return;
    for (const [k, v] of Object.entries(src)) {
      if (!v || typeof v !== 'object') continue;
      const cur = merged[k];
      const vTs = Number(v.ts) || 0;
      const cTs = Number(cur?.ts) || 0;
      if (!cur || vTs > cTs || (vTs === cTs && v.status === 'concluido' && cur.status !== 'concluido')) {
        merged[k] = { ...v };
      }
    }
  };
  ingest(ledgerA);
  ingest(ledgerB);
  const sorted = Object.entries(merged)
    .sort((a, b) => (Number(b[1]?.ts) || 0) - (Number(a[1]?.ts) || 0))
    .slice(0, Math.max(10, Number(maxEntries) || 80));
  return Object.fromEntries(sorted);
}

const configuredUltraPopoutPartitions = new Set();

/**
 * Executa resgate de bônus selecionados via popout chat oculto do Electron (sem Playwright).
 * Com ultraLightPopout=true (Mini-PC), bloqueia streams/emotes/vídeo/fontes na sessão do popout
 * para manter o pico temporário (~12s) em ~45-60 MB e liberar tudo com win.destroy() + clearCache().
 */
async function resgatarNoPopoutTwitchElectron({ partition, canal, alvos, ultraLightPopout = false, dryRun = false }) {
  const ses = partition ? session.fromPartition(partition) : null;
  if (ses) {
    try { ses.setUserAgent(limparUserAgentTwitch(ses.getUserAgent())); } catch {}
  }
  if (ultraLightPopout && ses && partition && !configuredUltraPopoutPartitions.has(partition)) {
    try {
      configuredUltraPopoutPartitions.add(partition);
      ses.webRequest.onBeforeRequest(
        { urls: ['*://*/*'] },
        (details, callback) => {
          const rt = String(details.resourceType || '');
          const u = String(details.url || '');
          if (
            rt === 'media' || rt === 'font' || rt === 'ping' ||
            /usher\.ttvnw\.net|video-weaver|video-edge|static-cdn\.jtvnw\.net\/(emoticons|badges|previews)|jtvnw\.net\/v1\/segment|googletagmanager|google-analytics|doubleclick|sentry\.io/i.test(u) ||
            (rt === 'image' && /emoticons|badges|user-default-pictures|jtv_user_pictures/i.test(u))
          ) {
            return callback({ cancel: true });
          }
          callback({});
        },
      );
    } catch {}
  }

  const win = new BrowserWindow({
    width: ultraLightPopout ? 360 : 440,
    height: ultraLightPopout ? 540 : 700,
    show: false,
    paintWhenInitiallyHidden: true,
    autoHideMenuBar: true,
    webPreferences: {
      partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  try { win.webContents.setUserAgent(limparUserAgentTwitch(win.webContents.getUserAgent())); } catch {}
  win.webContents.setAudioMuted(true);
  win.webContents.setFrameRate(ultraLightPopout ? 2 : 6);

  const timeoutMs = ultraLightPopout ? 38_000 : 26_000;
  let timer = null;
  const runPopout = async () => {
    await win.loadURL(`https://www.twitch.tv/popout/${encodeURIComponent(canal)}/chat?popout=`);
    const script = `(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const targets = ${JSON.stringify(alvos.map((a) => ({ id: a.id, nomeCurto: a.nomeCurto, custo: a.custo, exactTitle: a.exactTitle || '' })))};
      const RE_OTHER_GAME = /\\bxm\\s*idle\\b|\\blol\\b|lol\\s*idle|lolidle|league\\s*of\\s*legends|tibia|valorant|minecraft|ragnarok|mu\\s*online|dofus|runescape|habbo|roblox|fortnite|cs2|csgo|dota|\\btft\\b|genshin|honkai|free\\s*fire|gta|fivem|albion|diablo|path\\s*of\\s*exile/i;
      const RE_POKE = /poke\\s*idle|pok[eé]/i;
      const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').replace(/\\s+/g, ' ').trim();
      const matchReward = (id, text, cost) => {
        const txt = String(text || '').replace(/\\s+/g, ' ').trim();
        if (!txt) return false;
        if (RE_OTHER_GAME.test(txt) && !RE_POKE.test(txt)) return false;
        const c = Number(cost) || 0;
        const hasBigDur = /\\(\\s*(3|5|10)\\s*h\\s*\\)|\\b(3|5|10)\\s*h\\b/i.test(txt);
        if (id === 'secret_lure_1h') return /secret\\s*lure/i.test(txt) && !hasBigDur && (c === 1000 || !c);
        if (id === 'xp_10h' || id === 'xp_5h' || id === 'xp_3h' || id === 'xp_1h') {
          if (!/\\bxp\\b/i.test(txt)) return false;
          if (!RE_POKE.test(txt) && !/b[oô]nus\\s*\\+?\\s*15%/i.test(txt)) return false;
          if (id === 'xp_10h') return /\\(\\s*10\\s*h\\s*\\)|\\b10\\s*h\\b/i.test(txt) || c === 3000;
          if (id === 'xp_5h') return /\\(\\s*5\\s*h\\s*\\)|\\b5\\s*h\\b/i.test(txt) || c === 1500;
          if (id === 'xp_3h') return /\\(\\s*3\\s*h\\s*\\)|\\b3\\s*h\\b/i.test(txt) || c === 900;
          return !hasBigDur && (c === 300 || /\\(\\s*1\\s*h\\s*\\)|\\b1\\s*h\\b/i.test(txt) || !c);
        }
        if (id === 'capture_5h' || id === 'capture_3h' || id === 'capture_1h') {
          if (!/captur/i.test(txt)) return false;
          if (id === 'capture_5h') return /\\(\\s*5\\s*h\\s*\\)|\\b5\\s*h\\b/i.test(txt) || c === 2500;
          if (id === 'capture_3h') return /\\(\\s*3\\s*h\\s*\\)|\\b3\\s*h\\b/i.test(txt) || c === 1500;
          return !hasBigDur && (c === 500 || /\\(\\s*1\\s*h\\s*\\)|\\b1\\s*h\\b/i.test(txt) || !c);
        }
        if (id === 'shiny_3h' || id === 'shiny_1h') {
          if (!/shiny/i.test(txt)) return false;
          if (id === 'shiny_3h') return /\\(\\s*3\\s*h\\s*\\)|\\b3\\s*h\\b/i.test(txt) || c === 3000;
          return !hasBigDur && (c === 1000 || /\\(\\s*1\\s*h\\s*\\)|\\b1\\s*h\\b/i.test(txt) || !c);
        }
        return false;
      };

      const ptsSel = '[data-test-selector="community-points-summary"] button, button[aria-label*="Saldos de Pontos" i], button[aria-label*="Points and Bits" i], button[aria-label*="Pontos do Canal" i], button[aria-label*="Channel Points" i]';
      let openBtn = null;
      const maxPoll = ${ultraLightPopout ? 36 : 22};
      for (let i = 0; i < maxPoll; i++) {
        openBtn = document.querySelector(ptsSel);
        if (openBtn && openBtn.offsetParent !== null) break;
        await wait(${ultraLightPopout ? 500 : 450});
      }
      if (!openBtn) return { ok: false, error: 'Loja de Pontos indisponível neste canal (offline ou desativada).' };

      const ensureStoreOpen = async () => {
        const back = document.querySelector('button[aria-label="Voltar"], button[aria-label="Back"]');
        if (back && back.offsetParent !== null) { back.click(); await wait(450); }
        if (!document.querySelector('[class*="rewardListItem"]')) {
          openBtn.click();
          await wait(${ultraLightPopout ? 1000 : 800});
          const startBtn = [...document.querySelectorAll('button')].find((b) => /comece agora|get started/i.test(b.innerText || ''));
          if (startBtn) { startBtn.click(); await wait(650); }
          for (let j = 0; j < ${ultraLightPopout ? 20 : 12}; j++) {
            if (document.querySelector('[class*="rewardListItem"]')) break;
            await wait(450);
          }
        }
        return !!document.querySelector('[class*="rewardListItem"]');
      };

      const opened = await ensureStoreOpen();
      if (!opened) return { ok: false, error: 'Lista de recompensas não carregou no chat.' };

      const results = [];
      for (const target of targets) {
        const ready = await ensureStoreOpen();
        if (!ready) break;
        const cards = [...document.querySelectorAll('[class*="rewardListItem"]')];
        const exactNorm = target.exactTitle ? norm(target.exactTitle) : '';
        let matchedBtn = null;
        let fallbackBtn = null;
        for (const card of cards) {
          const btn = card.querySelector('button');
          if (!btn || btn.disabled) continue;
          const imgAlt = card.querySelector('img[alt]')?.getAttribute('alt') || '';
          const titleEl = card.querySelector('p, [class*="title" i]')?.innerText || '';
          const rawTxt = ((titleEl || '') + ' ' + (card.innerText || '') + ' ' + imgAlt).replace(/\\s+/g, ' ').trim();
          const costNum = Number((btn.innerText || '').replace(/\\D/g, '')) || 0;
          if (RE_OTHER_GAME.test(rawTxt) && !RE_POKE.test(rawTxt)) continue;
          if (exactNorm && (norm(titleEl) === exactNorm || norm(imgAlt) === exactNorm || norm(rawTxt).includes(exactNorm)) && (!target.custo || !costNum || costNum === target.custo)) {
            matchedBtn = btn;
            break;
          }
          if (!fallbackBtn && matchReward(target.id, rawTxt, costNum)) {
            fallbackBtn = btn;
          }
        }
        const pickBtn = matchedBtn || fallbackBtn;
        if (!pickBtn) continue;
        pickBtn.click();
        await wait(650);
        const confirmBtn = [...document.querySelectorAll('button')].find((b) =>
          b.offsetParent !== null && (
            b.querySelector('[data-test-selector="RewardText"]') ||
            /^(resgatar|redeem)\\b/i.test((b.innerText || '').trim())
          )
        );
        if (!confirmBtn || confirmBtn.disabled) {
          results.push({ id: target.id, nomeCurto: target.nomeCurto, cost: target.custo, status: 'atencao', error: 'Recompensa em cooldown ou saldo insuficiente.' });
          const back = document.querySelector('button[aria-label="Voltar"], button[aria-label="Back"]');
          if (back) { back.click(); await wait(350); }
          continue;
        }
        if (${JSON.stringify(!!dryRun)}) {
          const matchedTitle = (pickBtn.closest('[class*="rewardListItem"]')?.innerText || '').replace(/\\s+/g, ' ').trim();
          results.push({ id: target.id, nomeCurto: target.nomeCurto, cost: target.custo, status: 'dry_run_ok', matchedTitle, confirmText: (confirmBtn.innerText || '').trim(), error: null });
          const back = document.querySelector('button[aria-label="Voltar"], button[aria-label="Back"]');
          if (back) { back.click(); await wait(350); }
          continue;
        }
        confirmBtn.click();
        await wait(1200);
        const errBanner = document.querySelector('[data-test-selector="reward-redemption-error"], [role="alert"]');
        const errTxt = (errBanner?.innerText || '').trim();
        if (errTxt && /erro|error|falh|cooldown|esgot|insufic|unable|cannot|failed/i.test(errTxt)) {
          results.push({ id: target.id, nomeCurto: target.nomeCurto, cost: target.custo, status: 'atencao', error: errTxt.slice(0, 120) });
          continue;
        }
        results.push({ id: target.id, nomeCurto: target.nomeCurto, cost: target.custo, status: 'concluido', error: null });
      }
      return { ok: true, results };
    })()`;

    const res = await win.webContents.executeJavaScript(script, true);
    return res || { ok: false, error: 'Sem resposta do chat Twitch.' };
  };

  try {
    return await Promise.race([
      runPopout(),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, error: `Tempo esgotado (${Math.round(timeoutMs / 1000)}s) ao abrir #${canal}.` }), timeoutMs);
      }),
    ]);
  } catch (e) {
    return { ok: false, error: e?.message || 'Erro ao carregar popout Twitch.' };
  } finally {
    if (timer) clearTimeout(timer);
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch {}
    if (ultraLightPopout && ses) {
      try { ses.clearCache().catch(() => {}); } catch {}
    }
  }
}

/**
 * Seleciona recompensas Twitch elegíveis respeitando os bônus escolhidos pelo usuário,
 * recompensas realmente ativas no canal (quando informadas pela GQL) e deduplicação.
 */
function duracaoCooldownBonusTwitchMs(bonusId, baseWindowMs = 50 * 60_000) {
  const base = Number(baseWindowMs) || 0;
  // Em clique manual (forceIgnoreDedup passa 60_000), respeita a janela curta solicitada
  if (base < 40 * 60_000) return base;
  const id = String(bonusId || '').toLowerCase();
  if (/_10h$/.test(id)) return 585 * 60_000; // 9h45m p/ renovar antes de acabar 10h
  if (/_5h$/.test(id)) return 290 * 60_000;  // 4h50m p/ renovar antes de acabar 5h
  if (/_3h$/.test(id)) return 172 * 60_000;  // 2h52m p/ renovar antes de acabar 3h
  return Math.max(base, 54 * 60_000);        // 54m p/ bônus de 1h
}

function selecionarAlvosTwitch({
  accountId,
  canal,
  saldo,
  ledger,
  nowMs = Date.now(),
  secretLureFeito = false,
  allowedBonusIds = DEFAULT_BONUS_PREFS.twitchBonuses,
  secretLureOnlyC1 = true,
  availableRewards = null,
  dedupWindowMs = 45 * 60_000,
}) {
  const allowed = new Set(Array.isArray(allowedBonusIds) ? allowedBonusIds : DEFAULT_BONUS_PREFS.twitchBonuses);
  if (allowed.size === 0) return [];
  const hasRealCatalog = Array.isArray(availableRewards);
  const ledgerValues = ledger && typeof ledger === 'object' ? Object.values(ledger) : [];
  const normAcc = String(accountId || '').toLowerCase();
  const normCanal = String(canal || '').toLowerCase();
  const isAutoMode = (Number(dedupWindowMs) || 0) >= 40 * 60_000;

  // Em modo automático, se a loja deste canal falhou nos últimos 25 min (ex.: streamer offline c/ loja fechada),
  // pula este canal para não abrir popout em vão no Mini-PC a cada 5 min e cair direto p/ o próximo canal válido!
  if (isAutoMode && normCanal) {
    const channelFailedRecently = ledgerValues.some(
      (e) =>
        e &&
        e.platform === 'twitch' &&
        String(e.accountId || '').toLowerCase() === normAcc &&
        String(e.channel || '').toLowerCase() === normCanal &&
        (e.status === 'atencao' || e.status === 'falha') &&
        nowMs - (Number(e.ts) || 0) < 25 * 60_000,
    );
    if (channelFailedRecently) return [];
  }

  const chosen = [];
  let saldoRest = Number(saldo) || 0;

  const tentar = (rec) => {
    if (!allowed.has(rec.id)) return false;
    let exactTitle = '';
    let effectiveCost = rec.custo;
    if (hasRealCatalog) {
      const rw = availableRewards.find((x) => x && (x.catalogId === rec.id || textoBateRecompensaTwitch(rec.id, x.title, x.cost)));
      if (!rw) return false;
      exactTitle = String(rw.title || '');
      effectiveCost = Number(rw.cost) || rec.custo;
    }
    if (saldoRest < effectiveCost) return false;
    // Deduplicação inteligente por grupo e duração real (em auto-resgate vale p/ a conta toda entre canais p/ não queimar pontos!)
    const sameGroupSet = new Set(
      RECOMPENSAS_TWITCH_CATALOGO
        .filter((x) => x.group === rec.group)
        .map((x) => x.id),
    );
    const groupActive = ledgerValues.some((e) => {
      if (!e || e.platform !== 'twitch' || e.status !== 'concluido') return false;
      if (String(e.accountId || '').toLowerCase() !== normAcc) return false;
      if (!sameGroupSet.has(String(e.bonusId || ''))) return false;
      if (!isAutoMode && String(e.channel || '').toLowerCase() !== normCanal) return false;
      const winMs = duracaoCooldownBonusTwitchMs(e.bonusId, dedupWindowMs);
      return nowMs - (Number(e.ts) || 0) < winMs;
    });
    if (groupActive) {
      return false;
    }
    chosen.push({ ...rec, custo: effectiveCost, exactTitle });
    saldoRest -= effectiveCost;
    return true;
  };

  if ((!secretLureOnlyC1 || accountId === 'c1') && !secretLureFeito) {
    tentar(RECOMPENSA_SECRET_LURE_1H);
  }
  for (const grp of ['xp', 'capture', 'shiny']) {
    for (const r of RECOMPENSAS_TWITCH_PRIORIDADE.filter((x) => x.group === grp)) {
      if (tentar(r)) break;
    }
  }
  return chosen;
}

/**
 * Consulta saldo e resgata bônus da Kick SOMENTE para C1 no PC principal usando a API v2 autenticada
 * dentro da própria sessão persist:kick-c1 (/api/v2/channels/:slug/points, /rewards e /rewards/:id/redeem).
 * Nunca burla Cloudflare ou CAPTCHA e nunca expõe cookies/tokens fora da requisição.
 */
async function tentarResgateKickC1({
  webContents,
  kickWindow,
  sessionRef = null,
  isMini,
  allowMiniKickTravel = false,
  accountId,
  channelSlug,
  ledger,
  allowedKickBonuses = DEFAULT_BONUS_PREFS.kickBonuses,
  dryRun = false,
  silentIfBelowCost = false,
  nowMs = Date.now(),
}) {
  if (!routines.podeUsarKickNaConta({ isMini, accountId, allowMiniKickTravel })) {
    return {
      ok: false,
      status: 'atencao',
      points: null,
      error: isMini
        ? 'Kick desativado no Mini-PC para evitar sobrecarga.'
        : 'Kick habilitado somente na Conta 1 (C1) no PC principal.',
      results: [],
    };
  }
  const allowedList = Array.isArray(allowedKickBonuses) ? allowedKickBonuses : [];
  if (!dryRun && !allowedList.length) {
    return {
      ok: true,
      status: 'pendente',
      points: null,
      error: 'Nenhum bônus da Kick marcado nas preferências de resgate.',
      results: [],
    };
  }
  const wc = webContents || (kickWindow && !kickWindow.isDestroyed() ? kickWindow.webContents : null);
  if (!wc || wc.isDestroyed()) {
    return {
      ok: false,
      status: 'pendente',
      points: null,
      error: 'Nenhuma live da Kick (C1) ativa no Deck. Clique em "Iniciar 2 Lives (2º plano)" primeiro.',
      results: [],
    };
  }
  const canal = String(channelSlug || '').trim().toLowerCase();
  if (!canal) {
    return {
      ok: false,
      status: 'pendente',
      points: null,
      error: 'Nenhum canal parceiro da Kick definido neste slot.',
      results: [],
    };
  }

  // Lê cookies HttpOnly/XSRF apenas na memória do processo principal para autenticar a chamada na origem kick.com
  let bearerToken = '';
  let xsrfToken = '';
  try {
    const ses = sessionRef || wc.session;
    if (ses && ses.cookies) {
      const cookies = await ses.cookies.get({ domain: 'kick.com' });
      for (const c of cookies) {
        if (c.name === 'session_token' && c.value) bearerToken = decodeURIComponent(c.value);
        else if (c.name === 'XSRF-TOKEN' && c.value) xsrfToken = decodeURIComponent(c.value);
      }
    }
  } catch {}

  const execWithTimeout = (code, ms = 12_000, label = 'Kick') => Promise.race([
    wc.executeJavaScript(code, true),
    new Promise((_, rej) => setTimeout(() => rej(new Error(`Tempo esgotado (${Math.round(ms / 1000)}s) aguardando resposta da ${label}.`)), ms)),
  ]);

  try {
    // 1. Consulta estado da página, saldo de pontos e catálogo de recompensas na origem kick.com
    const probe = await execWithTimeout(`(async () => {
      const url = location.href;
      const bodyTxt = (document.body?.innerText || '').slice(0, 1500);
      if (/just a moment|verify you are human|cloudflare|turnstile|captcha/i.test(bodyTxt) && !location.pathname.includes(${JSON.stringify(canal)})) {
        return { blocked: 'captcha', url };
      }
      const readCookie = (name) => {
        const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
        return m ? decodeURIComponent(m[1]) : '';
      };
      const xsrf = readCookie('XSRF-TOKEN') || ${JSON.stringify(xsrfToken)};
      const bearer = readCookie('session_token') || ${JSON.stringify(bearerToken)};
      const headers = { 'Accept': 'application/json' };
      if (xsrf) headers['X-XSRF-TOKEN'] = xsrf;
      if (bearer) headers['Authorization'] = 'Bearer ' + bearer;

      const slug = encodeURIComponent(${JSON.stringify(canal)});
      const [rRew, rPts, rCh] = await Promise.all([
        fetch('/api/v2/channels/' + slug + '/rewards', { credentials: 'include', headers }),
        fetch('/api/v2/channels/' + slug + '/points', { credentials: 'include', headers }),
        fetch('/api/v2/channels/' + slug, { credentials: 'include', headers }).catch(() => null),
      ]);

      if (rPts.status === 403 || rRew.status === 403) {
        return { blocked: 'captcha', url, ptsStatus: rPts.status, rewStatus: rRew.status };
      }
      if (rPts.status === 401) {
        return { blocked: 'login', url, ptsStatus: 401 };
      }
      const dRew = await rRew.json().catch(() => null);
      const dPts = await rPts.json().catch(() => null);
      const dCh = rCh && rCh.ok ? await rCh.json().catch(() => null) : null;
      const isLive = dCh ? Boolean(dCh.livestream && dCh.livestream.is_live !== false) : null;
      const viewers = Number(dCh?.livestream?.viewer_count || 0) || 0;

      let videoPlaying = null;
      let videoPaused = null;
      let videoTime = 0;
      const onOwnChannelPage = String(location.pathname || '').toLowerCase().includes('/' + ${JSON.stringify(canal)});
      if (onOwnChannelPage) {
        const vid = document.querySelector('video');
        if (vid) {
          if (vid.paused && isLive !== false) {
            try {
              vid.muted = false;
              vid.volume = 0.05;
              const p = vid.play();
              if (p && typeof p.catch === 'function') {
                p.catch(() => { try { vid.muted = true; vid.play().catch(() => {}); } catch {} });
              }
            } catch {}
          }
          videoPaused = !!vid.paused;
          videoTime = Number(vid.currentTime || 0) || 0;
          videoPlaying = !vid.paused && vid.readyState >= 2;
        } else {
          videoPlaying = false;
        }
      }

      const rewards = Array.isArray(dRew?.data) ? dRew.data : (Array.isArray(dRew) ? dRew : []);
      const pointsRaw = dPts?.data?.points ?? dPts?.data?.balance ?? dPts?.points ?? dPts?.balance ?? dPts?.data ?? 0;
      const points = Number(pointsRaw);
      return {
        ok: rRew.ok && rPts.ok,
        ptsStatus: rPts.status,
        rewStatus: rRew.status,
        isLive,
        viewers,
        videoPlaying,
        videoPaused,
        videoTime,
        points: Number.isFinite(points) ? points : 0,
        rewards: rewards.map((x) => ({
          id: x.id,
          title: x.title,
          cost: Number(x.cost) || 0,
          is_enabled: x.is_enabled !== false,
          is_paused: !!x.is_paused,
          is_in_stock: x.is_in_stock !== false && x.out_of_stock !== true,
          is_user_input_required: !!x.is_user_input_required,
          global_limit_remaining: x.global_limit_remaining ?? x.remaining ?? null,
        })),
      };
    })()`, 12_000, `Kick (#${canal})`);

    if (probe?.blocked === 'captcha') {
      return {
        ok: false,
        status: 'atencao',
        points: null,
        error: `Kick (#${canal}) pediu verificação Cloudflare/CAPTCHA. Clique em "Ver" na live para liberar manualmente.`,
        results: [],
      };
    }
    if (probe?.blocked === 'login') {
      return {
        ok: false,
        status: 'atencao',
        points: null,
        error: `Você não está logado na Kick (#${canal}). Clique em "Ver" na live dentro do Deck e faça login 1 vez.`,
        results: [],
      };
    }
    if (!probe?.ok) {
      return {
        ok: false,
        status: 'falha',
        points: null,
        error: `Kick API retornou status pontos=${probe?.ptsStatus || '?'} / recompensas=${probe?.rewStatus || '?'} em #${canal}.`,
        results: [],
      };
    }

    const balance = Number(probe.points) || 0;
    const rewards = Array.isArray(probe.rewards) ? probe.rewards : [];
    const matchingRewards = rewards.filter((r) =>
      r && r.id && r.is_enabled !== false && !r.is_paused && r.is_in_stock !== false && !r.is_user_input_required
      && (r.global_limit_remaining == null || Number(r.global_limit_remaining) > 0)
      && Number(r.cost) > 0
      && (() => {
        const mb = textoBateBonusKick(r.title || '', allowedList);
        if (!mb) return false;
        if (mb.id === 'xp' && Number(r.cost) < 100 && !RE_POKEIDLE_KICK.test(String(r.title || ''))) return false;
        return true;
      })()
    );
    const hasMatchingReward = matchingRewards.length > 0;
    const minMatchingCost = matchingRewards.reduce((m, r) => Math.min(m, Number(r.cost) || Infinity), Infinity);
    const alvos = selecionarAlvosKick({
      rewards,
      balance,
      canal,
      ledger,
      allowedKickBonuses: allowedList,
      nowMs,
    });

    const liveMeta = {
      isLive: typeof probe.isLive === 'boolean' ? probe.isLive : null,
      viewers: Number(probe.viewers) || 0,
      videoPlaying: typeof probe.videoPlaying === 'boolean' ? probe.videoPlaying : null,
      videoPaused: typeof probe.videoPaused === 'boolean' ? probe.videoPaused : null,
      videoTime: Number(probe.videoTime) || 0,
      hasMatchingReward,
      minMatchingCost: Number.isFinite(minMatchingCost) ? minMatchingCost : null,
    };

    if (dryRun) {
      return {
        ok: true,
        status: alvos.length ? 'pendente' : 'concluido',
        points: balance,
        rewardsCount: rewards.length,
        planned: alvos.map((a) => `${a.title} (${a.cost} pts)`),
        ...liveMeta,
        error: null,
        results: [],
      };
    }

    if (!alvos.length) {
      const msg = Number.isFinite(minMatchingCost)
        ? `Saldo atual em #${canal}: ${balance} pts (aguardando ${minMatchingCost} pts).`
        : `Nenhuma recompensa de PokeIdle compatível com os bônus marcados em #${canal} (saldo: ${balance} pts).`;
      return {
        ok: true,
        status: 'pendente',
        points: balance,
        ...liveMeta,
        error: null,
        results: silentIfBelowCost ? [] : [{
          accountId: 'c1',
          platform: 'kick',
          channel: canal,
          bonusId: 'kick_balance',
          bonusName: `Saldo #${canal}: ${balance} pts`,
          cost: 0,
          status: 'pendente',
          error: msg,
        }],
      };
    }

    // 2. Resgata cada alvo selecionado via POST /api/v2/channels/:slug/rewards/:id/redeem
    // Payload oficial exigido pela Kick SPA: { transaction_id: <ULID 26 chars>, message: "" }
    const results = [];
    let currentBalance = balance;
    for (const alvo of alvos) {
      const txId = gerarUlid();
      const redeemRes = await execWithTimeout(`(async () => {
        const readCookie = (name) => {
          const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
          return m ? decodeURIComponent(m[1]) : '';
        };
        const xsrf = readCookie('XSRF-TOKEN') || ${JSON.stringify(xsrfToken)};
        const bearer = readCookie('session_token') || ${JSON.stringify(bearerToken)};
        const headers = { 'Accept': 'application/json', 'Content-Type': 'application/json' };
        if (xsrf) headers['X-XSRF-TOKEN'] = xsrf;
        if (bearer) headers['Authorization'] = 'Bearer ' + bearer;

        const payloadBody = { transaction_id: ${JSON.stringify(txId)} };
        if (${JSON.stringify(!!alvo.is_user_input_required)}) payloadBody.message = 'ok';
        const url = '/api/v2/channels/' + encodeURIComponent(${JSON.stringify(canal)}) + '/rewards/' + encodeURIComponent(${JSON.stringify(alvo.id)}) + '/redeem';
        const r = await fetch(url, {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify(payloadBody),
        });
        const txt = await r.text().catch(() => '');
        let json = null;
        try { json = JSON.parse(txt); } catch {}
        let detail = json?.message || json?.error || txt.slice(0, 140);
        if (json?.errors && typeof json.errors === 'object') {
          const flat = Object.entries(json.errors).map(([k, v]) => k + ': ' + (Array.isArray(v) ? v.join(', ') : String(v))).join(' | ');
          if (flat) detail = flat;
        }
        return { ok: r.ok, status: r.status, message: detail };
      })()`, 12_000, `Resgate Kick (#${canal})`);

      if (redeemRes?.ok) {
        currentBalance = Math.max(0, currentBalance - alvo.cost);
        results.push({
          accountId: 'c1',
          platform: 'kick',
          channel: canal,
          bonusId: `${alvo.matchedBonus.id}:${alvo.id}`,
          bonusName: alvo.title,
          cost: alvo.cost,
          status: 'concluido',
          error: null,
        });
      } else {
        const st = redeemRes?.status === 401 || redeemRes?.status === 403 ? 'atencao' : 'falha';
        results.push({
          accountId: 'c1',
          platform: 'kick',
          channel: canal,
          bonusId: `${alvo.matchedBonus.id}:${alvo.id}`,
          bonusName: alvo.title,
          cost: alvo.cost,
          status: st,
          error: `HTTP ${redeemRes?.status || '?'}: ${redeemRes?.message || 'Falha ao resgatar na Kick.'}`,
        });
      }
    }

    const anySuccess = results.some((r) => r.status === 'concluido');
    const firstErr = results.find((r) => r.status !== 'concluido' && r.error)?.error || null;
    return {
      ok: anySuccess && !firstErr,
      status: anySuccess ? (firstErr ? 'atencao' : 'concluido') : (results[0]?.status || 'falha'),
      points: currentBalance,
      ...liveMeta,
      error: firstErr || (anySuccess ? null : 'Falha ao resgatar bônus Kick.'),
      results,
    };
  } catch (e) {
    return {
      ok: false,
      status: 'falha',
      points: null,
      error: e?.message || 'Erro ao comunicar com a API da Kick na live.',
      results: [],
    };
  }
}

/**
 * Sonda na origem kick.com quais parceiros da lista estão realmente AO VIVO agora (/api/v2/channels/:slug).
 * Verifica todos os parceiros oficiais (até 45) sem cortar canais do fim da lista (ex: #26 darklinkzin, #32 bak).
 */
async function sondarCanaisKickAoVivo({ webContents, slugs = [], maxLive = 10 } = {}) {
  if (!webContents || webContents.isDestroyed()) return { ok: false, live: [], offline: [] };
  const clean = [...new Set((Array.isArray(slugs) ? slugs : []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean))].slice(0, 45);
  if (!clean.length) return { ok: true, live: [], offline: [] };
  try {
    const res = await Promise.race([
      webContents.executeJavaScript(`(async () => {
      const slugs = ${JSON.stringify(clean)};
      const live = [];
      const offline = [];
      for (let i = 0; i < slugs.length; i += 5) {
        const batch = slugs.slice(i, i + 5);
        const rows = await Promise.all(batch.map(async (slug) => {
          try {
            const r = await fetch('/api/v2/channels/' + encodeURIComponent(slug), { credentials: 'include', headers: { Accept: 'application/json' } });
            if (!r.ok) return { slug, ok: false };
            const d = await r.json().catch(() => null);
            const isLive = Boolean(d?.livestream && d.livestream.is_live !== false);
            return {
              slug,
              ok: true,
              isLive,
              nome: String(d?.user?.username || slug),
              viewers: Number(d?.livestream?.viewer_count || 0) || 0,
            };
          } catch {
            return { slug, ok: false };
          }
        }));
        for (const row of rows) {
          if (!row.ok) continue;
          if (row.isLive) live.push({ slug: row.slug, nome: row.nome, ativo: true, aoVivo: true, viewers: row.viewers });
          else offline.push(row.slug);
        }
        if (live.length >= ${Math.max(2, Number(maxLive) || 10)}) break;
      }
      live.sort((a, b) => (b.viewers || 0) - (a.viewers || 0));
      return { ok: true, live, offline };
    })()`, true),
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, live: [], offline: [], timeout: true }), 16_000)),
    ]);
    return res && typeof res === 'object' ? res : { ok: false, live: [], offline: [] };
  } catch {
    return { ok: false, live: [], offline: [] };
  }
}

/**
 * Varre rapidamente (em lotes paralelos de 5) o saldo de pontos de TODOS os parceiros oficiais da Kick
 * sem abrir novas janelas, retornando quais canais já têm saldo >= minPoints para resgate imediato.
 */
async function varrerSaldosParceirosKick({ webContents, sessionRef = null, slugs = [], minPoints = 200 } = {}) {
  if (!webContents || webContents.isDestroyed()) return { ok: false, ready: [], balances: {} };
  const clean = [...new Set((Array.isArray(slugs) ? slugs : []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean))].slice(0, 45);
  if (!clean.length) return { ok: true, ready: [], balances: {} };

  let bearerToken = '';
  let xsrfToken = '';
  try {
    const ses = sessionRef || webContents.session;
    if (ses && ses.cookies) {
      const cookies = await ses.cookies.get({ domain: 'kick.com' });
      for (const c of cookies) {
        if (c.name === 'session_token' && c.value) bearerToken = decodeURIComponent(c.value);
        else if (c.name === 'XSRF-TOKEN' && c.value) xsrfToken = decodeURIComponent(c.value);
      }
    }
  } catch {}

  try {
    const res = await Promise.race([
      webContents.executeJavaScript(`(async () => {
      const readCookie = (name) => {
        const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
        return m ? decodeURIComponent(m[1]) : '';
      };
      const xsrf = readCookie('XSRF-TOKEN') || ${JSON.stringify(xsrfToken)};
      const bearer = readCookie('session_token') || ${JSON.stringify(bearerToken)};
      const headers = { 'Accept': 'application/json' };
      if (xsrf) headers['X-XSRF-TOKEN'] = xsrf;
      if (bearer) headers['Authorization'] = 'Bearer ' + bearer;

      const slugs = ${JSON.stringify(clean)};
      const minPts = ${Math.max(1, Number(minPoints) || 200)};
      const balances = {};
      const ready = [];
      let authErr = null;

      for (let i = 0; i < slugs.length; i += 5) {
        const batch = slugs.slice(i, i + 5);
        const rows = await Promise.all(batch.map(async (slug) => {
          try {
            const r = await fetch('/api/v2/channels/' + encodeURIComponent(slug) + '/points', { credentials: 'include', headers });
            if (r.status === 401) return { slug, authErr: 'login' };
            if (r.status === 403) return { slug, authErr: 'captcha' };
            if (!r.ok) return { slug, points: 0 };
            const d = await r.json().catch(() => null);
            const raw = d?.data?.points ?? d?.data?.balance ?? d?.points ?? d?.balance ?? d?.data ?? 0;
            const pts = Number(raw);
            return { slug, points: Number.isFinite(pts) ? pts : 0 };
          } catch {
            return { slug, points: 0 };
          }
        }));
        for (const row of rows) {
          if (row.authErr && !authErr) authErr = row.authErr;
          if (row.points > 0) balances[row.slug] = row.points;
          if (row.points >= minPts) ready.push({ slug: row.slug, points: row.points });
        }
        if (authErr) break;
      }
      ready.sort((a, b) => b.points - a.points);
      return { ok: !authErr, authErr, ready, balances };
    })()`, true),
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, ready: [], balances: {}, timeout: true }), 18_000)),
    ]);
    return res && typeof res === 'object' ? res : { ok: false, ready: [], balances: {} };
  } catch {
    return { ok: false, ready: [], balances: {} };
  }
}

module.exports = {
  SLOT_TO_ACC,
  ACC_TO_SLOT,
  SALDO_MINIMO_RESGATE,
  KICK_MAX_LIVES,
  KICK_DEDUP_COOLDOWN_MS,
  gerarUlid,
  CANAIS_PARCEIROS_PADRAO,
  CANAIS_KICK_PARCEIROS_PADRAO,
  RECOMPENSA_SECRET_LURE_1H,
  RECOMPENSAS_TWITCH_CATALOGO,
  RECOMPENSAS_TWITCH_PRIORIDADE,
  KICK_BONUS_CATALOGO,
  DEFAULT_BONUS_PREFS,
  normalizarBonusPrefs,
  mesclarLedgersResgate,
  limparUserAgentTwitch,
  textoBateRecompensaTwitch,
  classificarRecompensaTwitch,
  textoBateBonusKick,
  selecionarAlvosKick,
  selecionarCanaisKick2Lives,
  carregarCanaisParceirosKick,
  salvarCanaisParceirosKick,
  sondarCanaisKickAoVivo,
  varrerSaldosParceirosKick,
  lerTokensContasSeguro,
  carregarCanaisParceirosTwitch,
  consultarSaldosTwitchGql,
  injetarCookiesTwitchParticao,
  resgatarNoPopoutTwitchElectron,
  duracaoCooldownBonusTwitchMs,
  selecionarAlvosTwitch,
  tentarResgateKickC1,
};
