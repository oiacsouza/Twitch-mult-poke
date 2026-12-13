'use strict';

const assert = require('assert');
const ag = require('../shared/aoe-goal');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

console.log('Testando shared/aoe-goal.js...');

test('Arbitragem real: Chave/Bicicleta/Shiny/Osso compensam vender em Gemas; MEGA Stone compensa em Gold', () => {
  const byId = new Map(ag.TRACKED_DROP_ITEMS.map((d) => [d.id, ag.analisarMelhorMoedaDrop(d, 3_600_000_000, 484)]));
  assert.strictEqual(byId.get(70011).bestCurrency, 'orbs', 'Frag. de Chave deve recomendar Gemas');
  assert.ok(byId.get(70011).advantagePct > 15, 'Chave em Gemas dá ~+19% mais AoE');
  assert.strictEqual(byId.get(70013).bestCurrency, 'orbs', 'Frag. de Bicicleta deve recomendar Gemas');
  assert.strictEqual(byId.get(70012).bestCurrency, 'orbs', 'Frag. de Shiny Stone deve recomendar Gemas');
  assert.strictEqual(byId.get(70018).bestCurrency, 'orbs', 'Osso do Sacrifício deve recomendar Gemas');
  assert.strictEqual(byId.get(70014).bestCurrency, 'gold', 'Frag. de MEGA Stone deve recomendar Gold');
});

test('Consolida Peças AoE (40530), Gold, Gemas e Drops entre PC Principal (C1) e Mini-PC (C2/C3)', () => {
  const res = ag.avaliarMetaAoe({
    accounts: [
      { id: 'c1', nick: 'sucodesaco', source: 'local', connected: true, gold: 1_800_000_000, orbs: 100, goldH: 3_100_000, aoeItems: { 40530: 2 } },
      { id: 'c2', nick: 'cubosdegelo', source: 'mini-pc', connected: true, gold: 900_000_000, orbs: 500, goldH: 2_000_000, aoeItems: { 70011: 2, 70013: 2 } },
      { id: 'c3', nick: 'caldodocana', source: 'mini-pc', connected: true, gold: 900_000_000, orbs: 120, goldH: 2_000_000, aoeItems: { 70012: 4, 70014: 1 } },
    ],
    config: { targetPieces: 10, aoePieceGold: 3_600_000_000, aoePieceOrbs: 484, extraGoldPerDay: 155_000_000 },
  });

  assert.strictEqual(res.ownedPieces, 2);
  assert.strictEqual(res.totalGold, 3_600_000_000);
  assert.strictEqual(res.goldAoeEquiv, 1);
  assert.strictEqual(res.totalOrbs, 720);
  assert.ok(res.dropsAoeEquiv > 1.2 && res.dropsAoeEquiv < 1.5, `Drops devem valer ~1.34 AoE, veio ${res.dropsAoeEquiv}`);
  assert.ok(res.totalAoeEquiv > 5.7, `Total equiv esperado ~5.83, veio ${res.totalAoeEquiv}`);
  assert.ok(res.buyNowAlerts.some((m) => m.includes('C2') && m.includes('500')), 'Deve avisar que C2 já pode comprar 1x AoE com Gemas sem transferir');
  assert.ok(res.etaDays > 0 && res.etaDays < 60);
});

test('extrairItensMetaAoe captura somente os 10 IDs rastreados (ignorando poções e pedras comuns)', () => {
  const picked = ag.extrairItensMetaAoe({ 40530: 2, 70011: 3, 70018: 10, 1001: 9999, 70000: 5 });
  assert.deepStrictEqual(picked, { 40530: 2, 70011: 3, 70018: 10 });
});

console.log(`PASS (${passed} testes de Meta AoE)`);
