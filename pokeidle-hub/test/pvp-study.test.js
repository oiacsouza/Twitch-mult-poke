'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const optimizer = require('../shared/pvp-optimizer');
const { PvpStudyService } = require('../shared/pvp-study-service');
const pokedex = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'pokedex.json'), 'utf8'));

test('distanciaV1588, familiaSpeciesId e espelhamento horizontal funcionam com precisão', () => {
  assert.equal(optimizer.distanciaV1588(0, 1), 1);
  assert.equal(optimizer.distanciaV1588(0, 7), 1);
  assert.equal(optimizer.distanciaV1588(0, 6), 1.5);
  assert.equal(optimizer.distanciaV1588(0, 8), 1.5);
  assert.equal(optimizer.distanciaV1588(0, 9), 2.5);

  // Famílias Mega / X / Z / Alola / Galar
  assert.equal(optimizer.familiaSpeciesId(3065), 65);
  assert.equal(optimizer.familiaSpeciesId(9006), 6);
  assert.equal(optimizer.familiaSpeciesId(4026), 26);
  assert.equal(optimizer.familiaSpeciesId(5110), 110);

  // Simetria horizontal exata nas 5 fileiras
  assert.equal(optimizer.espelharCasaHorizontal(0), 5);
  assert.equal(optimizer.espelharCasaHorizontal(6), 13);
  assert.equal(optimizer.espelharCasaHorizontal(14), 21);
  assert.equal(optimizer.espelharCasaHorizontal(22), 25);
  assert.equal(optimizer.espelharCasaHorizontal(26), 29);
  for (let c = 0; c < 30; c++) {
    assert.equal(optimizer.espelharCasaHorizontal(optimizer.espelharCasaHorizontal(c)), c);
  }
});

test('analisarFormacaoV1588 diferencia Formação 2 (60% WR real) da Formação 4 (34% WR real 1v5) e Formação 5 (51% WR)', () => {
  const members = [
    { idStr: 'sp_36', speciesId: 36, nome: 'Clefable', alc: 1, pasNome: 'Magic Guard' },
    { idStr: 'sp_192', speciesId: 192, nome: 'Sunflora', alc: 2, pasNome: 'Leech Seed' },
    { idStr: 'sp_237', speciesId: 237, nome: 'Hitmontop', alc: 1, pasNome: 'Rock Smash' },
    { idStr: 'sp_248', speciesId: 248, nome: 'Tyranitar', alc: 1, pasNome: 'Sand Stream' },
    { idStr: 'sp_323', speciesId: 323, nome: 'Camerupt', alc: 2, pasNome: 'Solid Rock' },
  ];

  // Formação 2 real (60% WR · 34V-23D): Pinça Flancos
  const f2 = optimizer.analisarFormacaoV1588(members, {
    sp_36: 0, sp_192: 15, sp_237: 5, sp_248: 6, sp_323: 20,
  });
  // Formação 4 real (34% WR · 11V-21D): Hitmontop sozinho 1v5 na frente + Tyranitar preso em F3 (22)
  const f4 = optimizer.analisarFormacaoV1588(members, {
    sp_36: 17, sp_192: 15, sp_237: 1, sp_248: 22, sp_323: 20,
  });
  // Formação 5 real (51% WR · 27V-26D): Trio colado 1,2,3 em F0 + Sunflora alc=2 presa em F4 (29)
  const f5 = optimizer.analisarFormacaoV1588(members, {
    sp_36: 2, sp_192: 29, sp_237: 3, sp_248: 1, sp_323: 17,
  });

  assert.ok(f2.score >= 95, `Formação 2 (60% WR) deve pontuar >= 95, obteve ${f2.score}`);
  assert.ok(f4.score <= 70, `Formação 4 (34% WR) deve ser penalizada <= 70, obteve ${f4.score}`);
  assert.ok(f5.score <= 65, `Formação 5 (trio colado + Sunflora F4) deve ser penalizada <= 65, obteve ${f5.score}`);
  assert.ok(f4.alerts.some((a) => /1v5/i.test(a)));
  assert.ok(f4.alerts.some((a) => /Tyranitar/i.test(a)));
  assert.ok(f5.alerts.some((a) => /F4/i.test(a)));
});

test('PvpStudyService gerencia os 5 slots do Rodízio Winrate, detecta Formação 4 ruim e sugere substituta inédita', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pvp-study-'));
  try {
    const svc = new PvpStudyService({ dataDir: tmpDir, pokedex });
    svc.metaIndex = optimizer.analisarMetaTop200({
      semana: '2026-12-28',
      jogadores: [
        {
          nick: 'Pro1', pos: 5, pontos: 3100, vitorias: 120, derrotas: 80,
          pks: [
            { speciesId: 36, nome: 'Clefable', casa: 17, alcance: 1 },
            { speciesId: 192, nome: 'Sunflora', casa: 15, alcance: 2 },
            { speciesId: 3248, nome: 'Mega Tyranitar', casa: 5, alcance: 1 },
            { speciesId: 3323, nome: 'Mega Camerupt', casa: 20, alcance: 2 },
            { speciesId: 237, nome: 'Hitmontop', casa: 0, alcance: 1 },
          ],
        },
      ],
    });

    const mockTracker = {
      jogador: { nick: 'sucodesaco' },
      rank: { posicao: 429, pontos: 3179, winrate: 0.522, vitorias: 780, derrotas: 713 },
      counters: [
        { id: 3006, nome: 'Mega Charizard Y', tipos: ['FIRE', 'FLYING'], partidas: 35, winrate: 0.38 },
      ],
      partidas: [
        {
          id: 9100,
          em: '2026-12-29T03:00:00.000Z',
          venci: true,
          delta: 9,
          duracaoMs: 40000,
          oponente: { nick: 'rivalTop', pontos: 3190 },
          eu: {
            pks: [
              { id: 36, nome: 'Clefable', nivel: 2979, dano: 22400, recebido: 90000, golpes: 12, caiu: 1 },
              { id: 192, nome: 'Sunflora', nivel: 4320, dano: 71400, recebido: 15000, golpes: 18, caiu: 0 },
              { id: 237, nome: 'Hitmontop', nivel: 4100, dano: 72500, recebido: 48000, golpes: 16, caiu: 0 },
              { id: 248, nome: 'Tyranitar', nivel: 4404, dano: 42000, recebido: 65000, golpes: 14, caiu: 1 },
              { id: 323, nome: 'Camerupt', nivel: 4120, dano: 18600, recebido: 40000, golpes: 9, caiu: 1 },
            ],
          },
          ele: { pks: [{ id: 3006, nome: 'Mega Charizard Y' }] },
        },
      ],
    };

    svc.ingestTrackerPayload(mockTracker);
    const snap = svc.getSnapshot();
    assert.equal(snap.manualOnly, true);
    assert.equal(snap.members.length, 5);
    assert.ok(snap.rodizio);
    assert.equal(snap.rodizio.slots.length, 5);
    assert.equal(snap.rodizio.activeSlot, 3);
    assert.equal(snap.rodizio.nextSlotInOrder, 4);
    assert.equal(snap.rodizio.nextIsDanger, true);

    const slot2 = snap.rodizio.slots.find((s) => s.slot === 2);
    const slot4 = snap.rodizio.slots.find((s) => s.slot === 4);
    assert.equal(slot2.verdict.code, 'elite');
    assert.equal(slot4.verdict.code, 'replace_now');

    // Sugere substituta para a Formação 4 que NÃO repita a Formação 2 nem outros slots
    const sug = svc.suggestReplacementForRodizioSlot(4);
    assert.equal(sug.ok, true);
    assert.notEqual(sug.suggested.sig, slot2.sig);
    assert.notEqual(sug.suggested.sig, slot4.sig);
    assert.ok(sug.suggested.analysis.score >= 90);

    // Salva a substituta na Formação 4 e zera o placar antigo (11V-21D -> 0V-0D)
    const saved = svc.savePreviewIntoRodizioSlot(4, { resetStats: true });
    assert.equal(saved.ok, true);
    const slot4After = saved.state.rodizio.slots.find((s) => s.slot === 4);
    assert.equal(slot4After.wins, 0);
    assert.equal(slot4After.losses, 0);
    assert.equal(slot4After.editCooldownMinLeft, 30);
    assert.equal(saved.state.rodizio.nextIsDanger, false);

    const pb = fs.readFileSync(path.join(tmpDir, 'playbook.md'), 'utf8');
    assert.ok(!pb.includes('undefined%'));
    assert.ok(pb.includes('Formação 4'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
