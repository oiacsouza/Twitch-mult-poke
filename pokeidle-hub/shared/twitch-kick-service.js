'use strict';

const fs = require('fs');
const path = require('path');
const { BrowserWindow, session } = require('electron');
const routines = require('./routines');

const TWITCH_GQL_URL = 'https://gql.twitch.tv/gql';
const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const SALDO_MINIMO_RESGATE = 300;
const KICK_MAX_LIVES = 2;
const SLOT_TO_ACC = { '1': 'c1', '2': 'c2', '3': 'c3', '4': 'c4' };
const ACC_TO_SLOT = { c1: '1', c2: '2', c3: '3', c4: '4' };

// Fallback idêntico ao resgatar.js caso twitch-parceiros.json ainda não exista
const CANAIS_PARCEIROS_PADRAO = [
  'katsugamess', 'kenji_br', 'fielgg', 'caioxsb', 'vinyy12312',
  'nottv_021', 'flavio2330', 'surtadooo', 'robson_luan', 'katsuo_o',
  'xalauu', 'm4t3us_g', 'duduzinho_013', 'kennzy', 'rodil',
  'lucash1', 'brunoribeiro', 'gustavow1', 'pedrohenrique', 'rafagames', 'zeca_pagodinho',
];

const RECOMPENSA_SECRET_LURE_1H = {
  id: 'secret_lure_1h',
  bonusKey: 'secret_lure',
  group: 'secret_lure',
  nomeCurto: '+15% Secret Lure (1h)',
  custo: 1000,
  match: (txt, custo) => /secret\s*lure|lure/i.test(txt) && (/1\s*h/i.test(txt) || custo === 1000),
};

const RECOMPENSAS_TWITCH_CATALOGO = [
  RECOMPENSA_SECRET_LURE_1H,
  {
    id: 'xp_3h',
    bonusKey: 'xp',
    group: 'xp',
    nomeCurto: '+15% XP (3h)',
    custo: 900,
    match: (txt, custo) => /\bxp\b/i.test(txt) && (/3\s*h/i.test(txt) || custo === 900),
  },
  {
    id: 'xp_1h',
    bonusKey: 'xp',
    group: 'xp',
    nomeCurto: '+15% XP (1h)',
    custo: 300,
    match: (txt, custo) => /\bxp\b/i.test(txt) && (/1\s*h/i.test(txt) || custo === 300),
  },
  {
    id: 'capture_3h',
    bonusKey: 'captura',
    group: 'capture',
    nomeCurto: '+15% Capture Boost (3h)',
    custo: 1500,
    match: (txt, custo) => /captur/i.test(txt) && (/3\s*h/i.test(txt) || custo === 1500),
  },
  {
    id: 'capture_1h',
    bonusKey: 'captura',
    group: 'capture',
    nomeCurto: '+15% Capture Boost (1h)',
    custo: 500,
    match: (txt, custo) => /captur/i.test(txt) && (/1\s*h/i.test(txt) || custo === 500),
  },
  {
    id: 'shiny_3h',
    bonusKey: 'shiny',
    group: 'shiny',
    nomeCurto: '+15% Shiny Boost (3h)',
    custo: 1500,
    match: (txt, custo) => /shiny/i.test(txt) && (/3\s*h/i.test(txt) || custo >= 1200),
  },
  {
    id: 'shiny_1h',
    bonusKey: 'shiny',
    group: 'shiny',
    nomeCurto: '+15% Shiny Boost (1h)',
    custo: 500,
    match: (txt, custo) => /shiny/i.test(txt) && (/1\s*h/i.test(txt) || (custo > 0 && custo < 1200)),
  },
];

const RECOMPENSAS_TWITCH_PRIORIDADE = RECOMPENSAS_TWITCH_CATALOGO.filter((r) => r.id !== 'secret_lure_1h');

const KICK_BONUS_CATALOGO = [
  { id: 'xp', nome: '+15% XP', pattern: /\bxp\b/i },
  { id: 'captura', nome: '+15% Captura', pattern: /captur/i },
  { id: 'shiny', nome: '+15% Shiny', pattern: /shiny/i },
  { id: 'secret_lure', nome: 'Secret Lure', pattern: /secret\s*lure|lure/i },
  { id: 'loot', nome: 'Loot', pattern: /\bloot\b/i },
];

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
  const allowed = new Set(Array.isArray(allowedKickIds) ? allowedKickIds : []);
  for (const item of KICK_BONUS_CATALOGO) {
    if (allowed.has(item.id) && item.pattern.test(txt)) {
      return item;
    }
  }
  return null;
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
  const candidates = [
    path.join(rootDir, 'tokens-contas.json'),
    path.resolve(__dirname, '..', '..', 'tokens-contas.json'),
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
      channel { self { communityPoints { balance } } }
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
  let totalPoints = 0;
  for (const u of d?.data?.users || []) {
    if (!u || !u.login) continue;
    const saldo = Number(u.channel?.self?.communityPoints?.balance || 0);
    totalPoints += saldo;
    if (saldo >= SALDO_MINIMO_RESGATE) {
      canaisComSaldo.push({
        canal: String(u.login).toLowerCase(),
        saldo,
        aoVivo: !!u.stream,
      });
    }
  }
  canaisComSaldo.sort((a, b) => (Number(b.aoVivo) - Number(a.aoVivo)) || (b.saldo - a.saldo));
  return {
    valid: true,
    usuario: {
      id: String(user.id || ''),
      login: String(user.login),
      displayName: String(user.displayName || user.login),
    },
    totalPoints,
    canaisComSaldo,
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

/**
 * Executa resgate de bônus selecionados via popout chat oculto do Electron (sem Playwright).
 */
async function resgatarNoPopoutTwitchElectron({ partition, canal, alvos }) {
  const win = new BrowserWindow({
    width: 440,
    height: 700,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.setAudioMuted(true);
  win.webContents.setFrameRate(6);

  try {
    await win.loadURL(`https://www.twitch.tv/popout/${encodeURIComponent(canal)}/chat?popout=`);
    const script = `(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const targets = ${JSON.stringify(alvos.map((a) => ({ id: a.id, nomeCurto: a.nomeCurto, custo: a.custo })))};
      const matchReward = (id, text, cost) => {
        if (id === 'secret_lure_1h') return /secret\\s*lure|lure/i.test(text) && (/1\\s*h/i.test(text) || cost === 1000);
        if (id === 'xp_3h') return /\\bxp\\b/i.test(text) && (/3\\s*h/i.test(text) || cost === 900);
        if (id === 'xp_1h') return /\\bxp\\b/i.test(text) && (/1\\s*h/i.test(text) || cost === 300);
        if (id === 'capture_3h') return /captur/i.test(text) && (/3\\s*h/i.test(text) || cost === 1500);
        if (id === 'capture_1h') return /captur/i.test(text) && (/1\\s*h/i.test(text) || cost === 500);
        if (id === 'shiny_3h') return /shiny/i.test(text) && (/3\\s*h/i.test(text) || cost >= 1200);
        if (id === 'shiny_1h') return /shiny/i.test(text) && (/1\\s*h/i.test(text) || (cost > 0 && cost < 1200));
        return false;
      };

      const ptsSel = '[data-test-selector="community-points-summary"] button, button[aria-label*="Saldos de Pontos" i], button[aria-label*="Points and Bits" i], button[aria-label*="Pontos do Canal" i], button[aria-label*="Channel Points" i]';
      let openBtn = null;
      for (let i = 0; i < 24; i++) {
        openBtn = document.querySelector(ptsSel);
        if (openBtn && openBtn.offsetParent !== null) break;
        await wait(500);
      }
      if (!openBtn) return { ok: false, error: 'Loja de Pontos indisponível neste canal (offline ou desativada).' };

      const ensureStoreOpen = async () => {
        const back = document.querySelector('button[aria-label="Voltar"], button[aria-label="Back"]');
        if (back && back.offsetParent !== null) { back.click(); await wait(500); }
        if (!document.querySelector('[class*="rewardListItem"]')) {
          openBtn.click();
          await wait(900);
          const startBtn = [...document.querySelectorAll('button')].find((b) => /comece agora|get started/i.test(b.innerText || ''));
          if (startBtn) { startBtn.click(); await wait(700); }
          for (let j = 0; j < 14; j++) {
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
        let matchedBtn = null;
        for (const card of cards) {
          const btn = card.querySelector('button');
          if (!btn || btn.disabled) continue;
          const imgAlt = card.querySelector('img[alt]')?.getAttribute('alt') || '';
          const txt = ((card.innerText || '') + ' ' + imgAlt).replace(/\\s+/g, ' ').trim();
          const costNum = Number((btn.innerText || '').replace(/\\D/g, '')) || 0;
          if (matchReward(target.id, txt, costNum)) {
            matchedBtn = btn;
            break;
          }
        }
        if (!matchedBtn) continue;
        matchedBtn.click();
        await wait(700);
        const confirmBtn = [...document.querySelectorAll('button')].find((b) =>
          b.offsetParent !== null && (
            b.querySelector('[data-test-selector="RewardText"]') ||
            /^(resgatar|redeem)\\b/i.test((b.innerText || '').trim())
          )
        );
        if (!confirmBtn || confirmBtn.disabled) {
          results.push({ id: target.id, nomeCurto: target.nomeCurto, cost: target.custo, status: 'atencao', error: 'Recompensa em cooldown ou saldo insuficiente.' });
          const back = document.querySelector('button[aria-label="Voltar"], button[aria-label="Back"]');
          if (back) { back.click(); await wait(400); }
          continue;
        }
        confirmBtn.click();
        await wait(1200);
        results.push({ id: target.id, nomeCurto: target.nomeCurto, cost: target.custo, status: 'concluido', error: null });
      }
      return { ok: true, results };
    })()`;

    const res = await win.webContents.executeJavaScript(script, true);
    return res || { ok: false, error: 'Sem resposta do chat Twitch.' };
  } catch (e) {
    return { ok: false, error: e?.message || 'Erro ao carregar popout Twitch.' };
  } finally {
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch {}
  }
}

/**
 * Seleciona recompensas Twitch elegíveis respeitando os bônus escolhidos pelo usuário e deduplicação.
 */
function selecionarAlvosTwitch({
  accountId,
  canal,
  saldo,
  ledger,
  nowMs = Date.now(),
  secretLureFeito = false,
  allowedBonusIds = DEFAULT_BONUS_PREFS.twitchBonuses,
  secretLureOnlyC1 = true,
}) {
  const allowed = new Set(Array.isArray(allowedBonusIds) ? allowedBonusIds : DEFAULT_BONUS_PREFS.twitchBonuses);
  if (allowed.size === 0) return [];

  const chosen = [];
  let saldoRest = Number(saldo) || 0;

  const tentar = (rec) => {
    if (!allowed.has(rec.id)) return false;
    if (saldoRest < rec.custo) return false;
    if (routines.jaResgatadoRecentemente(ledger, { platform: 'twitch', accountId, channel: canal, bonusId: rec.id }, 45 * 60_000, nowMs)) {
      return false;
    }
    chosen.push(rec);
    saldoRest -= rec.custo;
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
 * Tenta resgatar bônus da Kick SOMENTE para C1 no PC principal usando uma WebContentsView integrada ao Deck.
 * Nunca tenta burlar Cloudflare ou CAPTCHA: reporta estado explícito se precisar de login/ação manual.
 */
async function tentarResgateKickC1({
  webContents,
  kickWindow,
  isMini,
  accountId,
  channelSlug,
  ledger,
  allowedKickBonuses = DEFAULT_BONUS_PREFS.kickBonuses,
  nowMs = Date.now(),
}) {
  if (!routines.podeUsarKickNaConta({ isMini, accountId })) {
    return {
      ok: false,
      status: 'atencao',
      error: isMini
        ? 'Kick desativado no Mini-PC para evitar sobrecarga.'
        : 'Kick habilitado somente na Conta 1 (C1) no PC principal.',
      results: [],
    };
  }
  const allowedList = Array.isArray(allowedKickBonuses) ? allowedKickBonuses : [];
  if (!allowedList.length) {
    return {
      ok: true,
      status: 'pendente',
      error: 'Nenhum bônus da Kick marcado nas preferências de resgate.',
      results: [],
    };
  }
  const wc = webContents || (kickWindow && !kickWindow.isDestroyed() ? kickWindow.webContents : null);
  if (!wc || wc.isDestroyed()) {
    return {
      ok: false,
      status: 'pendente',
      error: 'Nenhuma live da Kick (C1) ativa no Deck. Clique em "Iniciar 2 Lives Kick" primeiro.',
      results: [],
    };
  }
  const canal = String(channelSlug || '').trim().toLowerCase();
  if (!canal) {
    return {
      ok: false,
      status: 'pendente',
      error: 'Nenhum canal parceiro da Kick definido neste slot.',
      results: [],
    };
  }

  try {
    const probe = await wc.executeJavaScript(`(async () => {
      const url = location.href;
      const bodyTxt = (document.body?.innerText || '').slice(0, 2000);
      if (/just a moment|verify you are human|cloudflare|turnstile|captcha/i.test(bodyTxt)) {
        return { blocked: 'captcha', url };
      }
      const loginBtn = [...document.querySelectorAll('a, button')].find((el) => /^(log in|entrar|sign in)$/i.test((el.innerText || '').trim()));
      const hasPointsBtn = [...document.querySelectorAll('button')].find((b) =>
        /channel points|pontos do canal|rewards|recompensas/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || ''))
      );
      if (loginBtn && !hasPointsBtn) {
        return { blocked: 'login', url };
      }
      if (!hasPointsBtn) {
        return { ok: false, error: 'Botão de Pontos/Recompensas da Kick não encontrado nesta live.' };
      }
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      hasPointsBtn.click();
      await wait(900);
      const rewardBtns = [...document.querySelectorAll('button, [role="button"]')].filter((el) =>
        /xp|captur|loot|shiny|lure|pokeidle/i.test((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || ''))
      );
      const found = rewardBtns.map((el) => ({
        text: (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
        disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true',
      }));
      return { ok: true, found, url };
    })()`, true);

    if (probe?.blocked === 'captcha') {
      return {
        ok: false,
        status: 'atencao',
        error: `Kick (#${canal}) exibiu verificação anti-bot/CAPTCHA. Clique em "Ver" na aba Bônus para concluir manualmente.`,
        results: [],
      };
    }
    if (probe?.blocked === 'login') {
      return {
        ok: false,
        status: 'atencao',
        error: `Faça login na sua conta Kick clicando em "Ver" na live #${canal} dentro do Deck.`,
        results: [],
      };
    }
    if (!probe?.ok) {
      return {
        ok: false,
        status: 'pendente',
        error: probe?.error || `Sem recompensas Kick prontas em #${canal}.`,
        results: [],
      };
    }

    const available = (probe.found || [])
      .filter((r) => !r.disabled)
      .map((r) => ({ ...r, matchedBonus: textoBateBonusKick(r.text, allowedList) }))
      .filter((r) => !!r.matchedBonus);

    if (!available.length) {
      return {
        ok: true,
        status: 'pendente',
        error: null,
        results: [{
          accountId: 'c1',
          platform: 'kick',
          channel: canal,
          bonusId: 'kick_check',
          bonusName: 'Pontos Kick',
          status: 'pendente',
          error: 'Nenhum dos bônus selecionados está disponível/com saldo suficiente agora.',
        }],
      };
    }

    const target = available.find((r) => !routines.jaResgatadoRecentemente(
      ledger,
      { platform: 'kick', accountId: 'c1', channel: canal, bonusId: r.matchedBonus.id },
      45 * 60_000,
      nowMs,
    ));
    if (!target) {
      return {
        ok: true,
        status: 'concluido',
        error: null,
        results: [{
          accountId: 'c1',
          platform: 'kick',
          channel: canal,
          bonusId: 'kick_dedup',
          bonusName: 'Bônus Kick (já resgatado)',
          status: 'concluido',
          error: null,
        }],
      };
    }

    const clickRes = await wc.executeJavaScript(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const wanted = ${JSON.stringify(target.text)};
      const el = [...document.querySelectorAll('button, [role="button"]')].find((b) =>
        ((b.innerText || b.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 80)) === wanted && !b.disabled
      );
      if (!el) return { ok: false, error: 'Botão da recompensa não encontrado ao confirmar.' };
      el.click();
      await wait(700);
      const confirm = [...document.querySelectorAll('button')].find((b) =>
        b.offsetParent !== null && /^(redeem|resgatar|confirm|confirmar)$/i.test((b.innerText || '').trim())
      );
      if (confirm && !confirm.disabled) {
        confirm.click();
        await wait(900);
      }
      return { ok: true };
    })()`, true);

    if (clickRes?.ok) {
      return {
        ok: true,
        status: 'concluido',
        error: null,
        results: [{
          accountId: 'c1',
          platform: 'kick',
          channel: canal,
          bonusId: target.matchedBonus.id,
          bonusName: target.text || target.matchedBonus.nome,
          status: 'concluido',
          error: null,
        }],
      };
    }
    return {
      ok: false,
      status: 'falha',
      error: clickRes?.error || 'Falha ao confirmar resgate na Kick.',
      results: [],
    };
  } catch (e) {
    return {
      ok: false,
      status: 'falha',
      error: e?.message || 'Erro ao inspecionar live da Kick.',
      results: [],
    };
  }
}

module.exports = {
  SLOT_TO_ACC,
  ACC_TO_SLOT,
  SALDO_MINIMO_RESGATE,
  KICK_MAX_LIVES,
  CANAIS_PARCEIROS_PADRAO,
  RECOMPENSA_SECRET_LURE_1H,
  RECOMPENSAS_TWITCH_CATALOGO,
  RECOMPENSAS_TWITCH_PRIORIDADE,
  KICK_BONUS_CATALOGO,
  DEFAULT_BONUS_PREFS,
  normalizarBonusPrefs,
  textoBateBonusKick,
  selecionarCanaisKick2Lives,
  lerTokensContasSeguro,
  carregarCanaisParceirosTwitch,
  consultarSaldosTwitchGql,
  injetarCookiesTwitchParticao,
  resgatarNoPopoutTwitchElectron,
  selecionarAlvosTwitch,
  tentarResgateKickC1,
};
