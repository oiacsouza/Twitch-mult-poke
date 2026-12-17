'use strict';

const http = require('http');
const os = require('os');
const crypto = require('crypto');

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
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON'));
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
      const reqToken = req.headers['x-hub-token'] || String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (!tokensEqual(reqToken, authToken)) {
        return sendJson(res, 401, { ok: false, error: 'Token inválido ou ausente' });
      }

      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = urlObj.pathname;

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

      return sendJson(res, 404, { ok: false, error: 'Endpoint não encontrado' });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e?.message || 'Erro interno' });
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
