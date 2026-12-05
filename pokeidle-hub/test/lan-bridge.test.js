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
      runCommand: (b) => ({ cmdOk: b.action }),
      captureSnapshot: (id) => ({ ok: true, accountId: id, dataUrl: 'data:image/jpeg;base64,AA==' }),
      sendInput: (b) => ({ ok: true, x: b.x, y: b.y }),
      getAutoSell: (accId) => ({ updatedAt: 123, accounts: { [accId || 'c2']: { rule: { enabled: true } } } }),
      handleAutoSell: (b) => ({ actionOk: b.action, accounts: b.accounts || {} }),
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

    console.log(`lan-bridge.test.js PASS (port=${info.port}, authGuard=401, connect/disconnect/snapshot/autosell=OK)`);
  } finally {
    srv.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
