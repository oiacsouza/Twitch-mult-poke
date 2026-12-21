'use strict';

const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MOBILE_DIR = path.join(__dirname, '..', 'mobile');
const MOBILE_STATIC_FILES = {
  '/mobile': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/mobile/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/mobile/mobile.css': { file: 'mobile.css', type: 'text/css; charset=utf-8' },
  '/mobile/mobile.js': { file: 'mobile.js', type: 'application/javascript; charset=utf-8' },
  '/mobile/manifest.json': { file: 'manifest.json', type: 'application/manifest+json; charset=utf-8' },
  '/mobile/icon.svg': { file: 'icon.svg', type: 'image/svg+xml' },
};

function sendMobileStatic(res, entry) {
  const fullPath = path.join(MOBILE_DIR, entry.file);
  try {
    const content = fs.readFileSync(fullPath);
    res.writeHead(200, {
      'Content-Type': entry.type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    });
    res.end(content);
  } catch {
    sendJson(res, 404, { ok: false, error: 'Asset mobile não encontrado' });
  }
}

/** Lista endereços IPv4 locais (LAN) da máquina. */
function getLanIps() {
  const ips = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (info && info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return ips;
}

function generateToken() {
  return crypto.randomBytes(12).toString('hex');
}

function tokensEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb || sa.length !== sb.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(sa), Buffer.from(sb));
  } catch {
    return false;
  }
}

function readJsonBody(req, maxBytes = 262144) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        const err = new Error('Body too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('JSON object expected');
          err.statusCode = 400;
          return reject(err);
        }
        resolve(parsed);
      } catch {
        const err = new Error('Invalid JSON');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * Sobe servidor HTTP JSON na rede local protegido por token (x-hub-token).
 */
function createLanServer({ port = 4789, host = '0.0.0.0', token, handlers }) {
  const authToken = String(token || generateToken());
  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = urlObj.pathname;

      // Painel móvel estático (shell HTML/CSS/JS sem segredos; dados só via /api/* autenticado).
      if (req.method === 'GET' && pathname === '/') {
        res.writeHead(302, { Location: '/mobile', 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (req.method === 'GET' && MOBILE_STATIC_FILES[pathname]) {
        return sendMobileStatic(res, MOBILE_STATIC_FILES[pathname]);
      }

      const reqToken = req.headers['x-hub-token'] || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (!tokensEqual(reqToken, authToken)) {
        return sendJson(res, 401, { ok: false, error: 'Token inválido ou ausente' });
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        const st = await handlers.getState();
        return sendJson(res, 200, { ok: true, ...st });
      }

      if (req.method === 'POST' && pathname === '/api/connect') {
        const body = await readJsonBody(req);
        const st = await handlers.connectAccount(body.accountId, body);
        return sendJson(res, 200, { ok: true, ...st });
      }

      if (req.method === 'POST' && pathname === '/api/disconnect') {
        const body = await readJsonBody(req);
        const st = await handlers.disconnectAccount(body.accountId);
        return sendJson(res, 200, { ok: true, ...st });
      }

      if (req.method === 'POST' && pathname === '/api/command') {
        const body = await readJsonBody(req);
        const resCmd = await handlers.runCommand(body);
        return sendJson(res, 200, { ok: true, ...resCmd });
      }

      if (req.method === 'GET' && pathname === '/api/snapshot') {
        const accId = urlObj.searchParams.get('accountId') || 'c2';
        const snap = await handlers.captureSnapshot(accId);
        return sendJson(res, snap.ok ? 200 : 400, snap);
      }

      if (req.method === 'POST' && pathname === '/api/input') {
        const body = await readJsonBody(req);
        const r = await handlers.sendInput(body);
        return sendJson(res, r.ok ? 200 : 400, r);
      }

      if (req.method === 'GET' && pathname === '/api/autosell') {
        if (!handlers.getAutoSell) {
          return sendJson(res, 404, { ok: false, error: 'Auto-Venda indisponível neste host' });
        }
        const accId = urlObj.searchParams.get('accountId') || null;
        const data = await handlers.getAutoSell(accId);
        return sendJson(res, 200, { ok: true, ...data });
      }

      if (req.method === 'POST' && pathname === '/api/autosell') {
        if (!handlers.handleAutoSell) {
          return sendJson(res, 404, { ok: false, error: 'Auto-Venda indisponível neste host' });
        }
        const body = await readJsonBody(req);
        const r = await handlers.handleAutoSell(body);
        return sendJson(res, r?.ok === false ? 400 : 200, { ok: r?.ok !== false, ...r });
      }

      if (req.method === 'GET' && pathname === '/api/routines') {
        if (!handlers.getRoutines) {
          return sendJson(res, 404, { ok: false, error: 'Rotinas indisponíveis neste host' });
        }
        const data = await handlers.getRoutines();
        return sendJson(res, 200, { ok: true, ...data });
      }

      if (req.method === 'POST' && pathname === '/api/routines') {
        if (!handlers.handleRoutines) {
          return sendJson(res, 404, { ok: false, error: 'Rotinas indisponíveis neste host' });
        }
        const body = await readJsonBody(req);
        const r = await handlers.handleRoutines(body);
        return sendJson(res, r?.ok === false ? 400 : 200, { ok: r?.ok !== false, ...r });
      }

      if (req.method === 'GET' && pathname === '/api/event-xp') {
        if (!handlers.getEventXp) {
          return sendJson(res, 404, { ok: false, error: 'Evento XP indisponível neste host' });
        }
        const data = await handlers.getEventXp();
        return sendJson(res, 200, { ok: true, ...data });
      }

      if (req.method === 'POST' && pathname === '/api/event-xp') {
        if (!handlers.handleEventXp) {
          return sendJson(res, 404, { ok: false, error: 'Evento XP indisponível neste host' });
        }
        const body = await readJsonBody(req);
        const r = await handlers.handleEventXp(body);
        return sendJson(res, r?.ok === false ? 400 : 200, { ok: r?.ok !== false, ...r });
      }

      if (req.method === 'GET' && pathname === '/api/mobile/state') {
        if (!handlers.getMobileState) {
          return sendJson(res, 404, { ok: false, error: 'Painel móvel indisponível neste host' });
        }
        const data = await handlers.getMobileState();
        return sendJson(res, 200, { ok: true, ...data });
      }

      if (req.method === 'POST' && pathname === '/api/mobile/return-to-mini') {
        if (!handlers.returnToMini) {
          return sendJson(res, 404, { ok: false, error: 'Retorno ao Mini-PC indisponível neste host' });
        }
        const body = await readJsonBody(req);
        const accId = String(body?.accountId || '').trim().toLowerCase();
        if (!['c1', 'c2', 'c3', 'c4'].includes(accId)) {
          return sendJson(res, 400, { ok: false, error: 'Conta inválida (use c1, c2, c3 ou c4).' });
        }
        const r = await handlers.returnToMini(accId, body);
        const status = r?.ok === false ? (Number(r.statusCode) || 400) : 200;
        return sendJson(res, status, { ok: r?.ok !== false, ...r });
      }

      return sendJson(res, 404, { ok: false, error: 'Endpoint não encontrado' });
    } catch (e) {
      const status = Number(e?.statusCode) || 500;
      return sendJson(res, status, { ok: false, error: e?.message || 'Erro interno' });
    }
  });

  return {
    token: authToken,
    start() {
      return new Promise((resolve) => {
        server.once('error', (err) => {
          resolve({ ok: false, port, error: err.message, ips: getLanIps() });
        });
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({
            ok: true,
            port: typeof addr === 'object' && addr ? addr.port : port,
            ips: getLanIps(),
            token: authToken,
          });
        });
      });
    },
    close() {
      try { server.closeAllConnections?.(); } catch {}
      try { server.close(); } catch {}
    },
  };
}

/** Normaliza host:porta informado pelo usuário para URL http:// válida. */
function normalizeLanEndpoint(rawHost) {
  let s = String(rawHost || '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.port) parsed.port = '4789';
  return parsed.origin;
}

/** Cliente HTTP seguro (usado apenas no Main process do PC principal). */
async function callLanApi(endpoint, token, route, method = 'GET', body = null, timeoutMs = 4500) {
  const origin = normalizeLanEndpoint(endpoint);
  if (!origin) return { ok: false, error: 'Endereço do Mini-PC inválido (ex: 192.168.1.50:4789).' };
  const headers = { 'x-hub-token': String(token || '').trim() };
  const opts = {
    method,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (body !== null && method !== 'GET') {
    headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  try {
    const r = await fetch(`${origin}${route}`, opts);
    const data = await r.json().catch(() => null);
    if (!r.ok || !data?.ok) {
      return { ok: false, error: data?.error || `HTTP ${r.status}` };
    }
    return data;
  } catch (e) {
    return { ok: false, error: e?.message || 'Falha de rede ao falar com Mini-PC' };
  }
}

module.exports = {
  getLanIps,
  generateToken,
  createLanServer,
  normalizeLanEndpoint,
  callLanApi,
};
