'use strict';

const assert = require('assert');
const lan = require('../shared/lan-bridge');

async function run() {
  const secret = 'tok-' + lan.generateToken();
  let connectedIds = new Set(['c2']);

  const srv = lan.createLanServer({
    host: '127.0.0.1',
    port: 0,
    token: secret,
    handlers: {
      getState: () => ({
        mode: 'mini',
        ramMb: 180,
        cpuPct: 3.2,
        accounts: ['c1', 'c2', 'c3', 'c4'].map((id) => ({
          id,
          connected: connectedIds.has(id),
          videoMode: 'headless',
        })),
      }),
      connectAccount: (id) => {
        connectedIds.add(id);
        return { accounts: [...connectedIds] };
      },
      disconnectAccount: (id) => {
        connectedIds.delete(id);
        return { accounts: [...connectedIds] };
      },
      runCommand: (b) => {
        if (b.action === 'fail-offline') return { ok: false, statusCode: 400, error: 'Conta desconectada neste host.' };
        return { cmdOk: b.action };
      },
      captureSnapshot: (id) => ({ ok: true, accountId: id, dataUrl: 'data:image/jpeg;base64,AA==' }),
      sendInput: (b) => ({ ok: true, x: b.x, y: b.y }),
      getAutoSell: (accId) => ({ updatedAt: 123, accounts: { [accId || 'c2']: { rule: { enabled: true } } } }),
      handleAutoSell: (b) => ({ actionOk: b.action, accounts: b.accounts || {} }),
      getRoutines: () => ({
        ok: true,
        accounts: [{ id: 'c1', connected: true, wsReady: true, health: { state: 'healthy', status: 'concluido', needsAttention: false } }],
      }),
      handleRoutines: (b) => ({ ok: true, action: b.action, accountId: b.accountId }),
      getEventXp: () => ({
        ok: true,
        config: { enabled: true, ruleMode: 'xp_gt_farm' },
        accounts: { c2: { currentHuntSlug: 'snorlax' } },
      }),
      handleEventXp: (b) => ({ ok: true, action: b.action, state: { config: b.config || {} } }),
      getMobileState: () => ({
        hostMode: 'mini',
        miniPc: { available: true, statusLabel: 'Mini-PC ativo' },
        accounts: [{ id: 'c1', progressStatus: 'nao_confirmado' }],
      }),
      returnToMini: (accountId) => ({ ok: true, accountId, duplicate: false }),
      mobileAction: (body) => {
        if (body.action === 'flip-buy' && body.confirmed !== true) return { ok: false, statusCode: 400, error: 'Confirmação obrigatória' };
        return { ok: true, action: body.action, pending: true };
      },
    },
  });

  const info = await srv.start();
  assert.strictEqual(info.ok, true);
  const endpoint = `127.0.0.1:${info.port}`;

  try {
    const unauth = await lan.callLanApi(endpoint, 'wrong-token', '/api/state', 'GET');
    assert.strictEqual(unauth.ok, false);

    const st1 = await lan.callLanApi(endpoint, secret, '/api/state', 'GET');
    assert.strictEqual(st1.ok, true);
    assert.strictEqual(st1.mode, 'mini');
    assert.strictEqual(st1.accounts.find((a) => a.id === 'c2').connected, true);

    const conn = await lan.callLanApi(endpoint, secret, '/api/connect', 'POST', { accountId: 'c3' });
    assert.strictEqual(conn.ok, true);
    assert(conn.accounts.includes('c3'));

    const disc = await lan.callLanApi(endpoint, secret, '/api/disconnect', 'POST', { accountId: 'c2' });
    assert.strictEqual(disc.ok, true);
    assert(!disc.accounts.includes('c2'));

    const snap = await lan.callLanApi(endpoint, secret, '/api/snapshot?accountId=c3', 'GET');
    assert.strictEqual(snap.ok, true);
    assert.strictEqual(snap.accountId, 'c3');

    const asGet = await lan.callLanApi(endpoint, secret, '/api/autosell?accountId=c2', 'GET');
    assert.strictEqual(asGet.ok, true);
    assert.strictEqual(asGet.accounts.c2.rule.enabled, true);

    const asPost = await lan.callLanApi(endpoint, secret, '/api/autosell', 'POST', { action: 'merge-state', accounts: { c2: {} } });
    assert.strictEqual(asPost.ok, true);
    assert.strictEqual(asPost.actionOk, 'merge-state');

    const cmdCache = await lan.callLanApi(endpoint, secret, '/api/command', 'POST', { action: 'clean-cache' });
    assert.strictEqual(cmdCache.ok, true);
    assert.strictEqual(cmdCache.cmdOk, 'clean-cache');

    const cmdFail = await lan.callLanApi(endpoint, secret, '/api/command', 'POST', { action: 'fail-offline' });
    assert.strictEqual(cmdFail.ok, false, '/api/command deve propagar erro quando runCommand retornar ok:false');
    assert(String(cmdFail.error || '').includes('desconectada'));

    const rtGet = await lan.callLanApi(endpoint, secret, '/api/routines', 'GET');
    assert.strictEqual(rtGet.ok, true);
    assert.strictEqual(rtGet.accounts[0].health.state, 'healthy');

    const rtPost = await lan.callLanApi(endpoint, secret, '/api/routines', 'POST', { action: 'set-automation', accountId: 'c1', patch: { pvpAutoFila: true } });
    assert.strictEqual(rtPost.ok, true);
    assert.strictEqual(rtPost.action, 'set-automation');

    const evGet = await lan.callLanApi(endpoint, secret, '/api/event-xp', 'GET');
    assert.strictEqual(evGet.ok, true);
    assert.strictEqual(evGet.accounts.c2.currentHuntSlug, 'snorlax');

    const evPost = await lan.callLanApi(endpoint, secret, '/api/event-xp', 'POST', { action: 'sync-config', config: { enabled: true, ruleMode: 'xp_only' } });
    assert.strictEqual(evPost.ok, true);
    assert.strictEqual(evPost.state.config.ruleMode, 'xp_only');

    // Painel móvel estático (shell HTML/CSS/JS sem token; API exige 401 sem token).
    const htmlRes = await fetch(`http://${endpoint}/mobile`);
    assert.strictEqual(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert(htmlText.includes('PokéDeck Mobile'));
    assert(!htmlText.includes(secret), 'Token nunca pode vazar no HTML estático');

    const headRes = await fetch(`http://${endpoint}/mobile`, { method: 'HEAD' });
    assert.strictEqual(headRes.status, 200);
    const idxRes = await fetch(`http://${endpoint}/mobile/index.html`);
    assert.strictEqual(idxRes.status, 200);

    const rootRes = await fetch(`http://${endpoint}/`, { redirect: 'manual' });
    assert.strictEqual(rootRes.status, 302);
    assert.strictEqual(rootRes.headers.get('location'), '/mobile');

    const cssRes = await fetch(`http://${endpoint}/mobile/mobile.css`);
    assert.strictEqual(cssRes.status, 200);
    const jsRes = await fetch(`http://${endpoint}/mobile/mobile.js`);
    assert.strictEqual(jsRes.status, 200);

    const mobUnauth = await lan.callLanApi(endpoint, 'wrong-token', '/api/mobile/state', 'GET');
    assert.strictEqual(mobUnauth.ok, false);

    const mobRetUnauth = await lan.callLanApi(endpoint, 'wrong-token', '/api/mobile/return-to-mini', 'POST', { accountId: 'c1' });
    assert.strictEqual(mobRetUnauth.ok, false);

    const mobState = await lan.callLanApi(endpoint, secret, '/api/mobile/state', 'GET');
    assert.strictEqual(mobState.ok, true);
    assert.strictEqual(mobState.miniPc.available, true);

    const mobBadAcc = await lan.callLanApi(endpoint, secret, '/api/mobile/return-to-mini', 'POST', { accountId: 'c9' });
    assert.strictEqual(mobBadAcc.ok, false);

    const mobRet = await lan.callLanApi(endpoint, secret, '/api/mobile/return-to-mini', 'POST', { accountId: 'c2' });
    assert.strictEqual(mobRet.ok, true);
    assert.strictEqual(mobRet.accountId, 'c2');

    const mobActUnauth = await lan.callLanApi(endpoint, 'wrong-token', '/api/mobile/action', 'POST', { action: 'clean-cache' });
    assert.strictEqual(mobActUnauth.ok, false);
    const mobActBuyBlocked = await lan.callLanApi(endpoint, secret, '/api/mobile/action', 'POST', { action: 'flip-buy', anuncioId: 1 });
    assert.strictEqual(mobActBuyBlocked.ok, false);
    const mobActOk = await lan.callLanApi(endpoint, secret, '/api/mobile/action', 'POST', { action: 'clean-cache' });
    assert.strictEqual(mobActOk.ok, true);
    assert.strictEqual(mobActOk.action, 'clean-cache');

    // Helpers de rede / Tailscale (URL fixa fora de casa sem mudar ao reiniciar)
    assert.strictEqual(lan.isTailscaleIp('100.64.0.1'), true);
    assert.strictEqual(lan.isTailscaleIp('100.101.42.9'), true);
    assert.strictEqual(lan.isTailscaleIp('100.127.255.254'), true);
    assert.strictEqual(lan.isTailscaleIp('100.63.1.1'), false);
    assert.strictEqual(lan.isTailscaleIp('192.168.18.11'), false);

    const urlsHttps = lan.buildMobileUrls({
      port: 4789,
      lanIps: ['192.168.18.11'],
      tailscaleIp: '100.90.12.34',
      tailscaleDns: 'oiacserver.tail1234.ts.net.',
      tailscaleServeActive: true,
    });
    assert.strictEqual(urlsHttps.localUrl, 'http://192.168.18.11:4789/mobile');
    assert.strictEqual(urlsHttps.remoteUrl, 'https://oiacserver.tail1234.ts.net/mobile');
    assert.strictEqual(urlsHttps.remoteMode, 'tailscale-https');

    const urlsIp = lan.buildMobileUrls({
      port: 4789,
      lanIps: ['192.168.18.11'],
      tailscaleIp: '100.90.12.34',
      tailscaleDns: 'oiacserver.tail1234.ts.net',
      tailscaleServeActive: false,
    });
    assert.strictEqual(urlsIp.remoteUrl, 'http://100.90.12.34:4789/mobile');
    assert.strictEqual(urlsIp.remoteMode, 'tailscale-ip');

    console.log(`lan-bridge.test.js PASS (port=${info.port}, authGuard=401, mobileShell+API=OK, tailscaleUrls=OK, connect/disconnect/snapshot/autosell/routines/event-xp/command=OK)`);
  } finally {
    srv.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
