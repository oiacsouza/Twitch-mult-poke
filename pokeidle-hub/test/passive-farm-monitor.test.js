'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  extrairUltimaSessaoHuntDeTexto,
  inspecionarSessaoDiscoPokeIdle,
  migrarSessoesLegadasPokeIdle,
  PassiveFarmMonitor,
} = require('../shared/passive-farm-monitor');

function writeFakeWal(partDir, rawContent, mtimeMs = Date.now()) {
  const ldbDir = path.join(partDir, 'Local Storage', 'leveldb');
  fs.mkdirSync(ldbDir, { recursive: true });
  const logFile = path.join(ldbDir, '000010.log');
  fs.writeFileSync(logFile, Buffer.from(rawContent, 'latin1'));
  const dt = new Date(mtimeMs);
  fs.utimesSync(logFile, dt, dt);
  return logFile;
}

test('extrairUltimaSessaoHuntDeTexto faz parse balanceado com objetos aninhados reais do PokeIdle', () => {
  const sample =
    '_https://pokeidle.io\x00\x01sessao-hunt:sucodesaco\xa8\x03\x01' +
    '{"xpTreinador":180040898431,"xpPokemon":182828326819,"gold":260201885,"abates":50148,"capturas":443,' +
    '"shiniesVistos":2,"shinies":0,"bossTokens":2,"fragChave":1,"fragShiny":0,"fragBicicleta":3,' +
    '"bolas":{"4":50121},"pocoes":{"200":187828,"70070":1897},"revives":{"205":35},"tokens":{},"ms":123774217}\x01\x18';
  const parsed = extrairUltimaSessaoHuntDeTexto(sample);
  assert.ok(parsed);
  assert.equal(parsed.nick, 'sucodesaco');
  assert.equal(parsed.abates, 50148);
  assert.equal(parsed.bossTokens, 2);
  assert.equal(parsed.fragBicicleta, 3);
});

test('migrarSessoesLegadasPokeIdle recupera pokeidle-principal e pokeidle-conta2..4 quando pokeidle-c1..c4 estão deslogadas', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pokedeck-mig-test-'));
  try {
    // Simula o cenário exato do Mini-PC hoje: pokeidle-c1 criada vazia (só visitou tela de login) e pokeidle-principal logada
    const emptyC1 = path.join(tmp, 'Partitions', 'pokeidle-c1');
    writeFakeWal(emptyC1, '_https://pokeidle.io\x00\x01lastExternalReferrerTime\x0012345');
    assert.equal(inspecionarSessaoDiscoPokeIdle(emptyC1).hasLogin, false);

    const legacyC1 = path.join(tmp, 'Partitions', 'pokeidle-principal');
    writeFakeWal(
      legacyC1,
      '_https://pokeidle.io\x00\x01sessao-hunt:sucodesaco\x01{"xpTreinador":1000,"abates":55,"bolas":{"4":55},"ms":9000}',
    );
    const legacyC2 = path.join(tmp, 'Partitions', 'pokeidle-conta2');
    writeFakeWal(
      legacyC2,
      '_https://pokeidle.io\x00\x01sessao-hunt:cubosdegrelo\x01{"xpTreinador":2000,"abates":88,"bolas":{"4":88},"ms":9000}',
    );

    const migrated = migrarSessoesLegadasPokeIdle({ userDataDir: tmp });
    assert.equal(migrated.length, 2);
    assert.equal(migrated[0].slotId, 'c1');
    assert.equal(migrated[0].nick, 'sucodesaco');
    assert.equal(migrated[1].slotId, 'c2');
    assert.equal(migrated[1].nick, 'cubosdegrelo');

    // Confirma que pokeidle-c1 agora tem o login recuperado e que uma 2ª execução não sobrescreve
    const afterC1 = inspecionarSessaoDiscoPokeIdle(emptyC1);
    assert.equal(afterC1.hasLogin, true);
    assert.equal(afterC1.nick, 'sucodesaco');
    assert.equal(migrarSessoesLegadasPokeIdle({ userDataDir: tmp }).length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('PassiveFarmMonitor diferencia SEM LOGIN, SEM PROGRESSO (parada) e FARM CONFIRMADO (abates subindo)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pokedeck-farm-test-'));
  try {
    const mon = new PassiveFarmMonitor({ userDataDir: tmp });
    const t0 = 1_700_000_000_000;

    // 1) Conta c1 aberta SEM login salvo -> acusa SEM LOGIN (nunca mente "Farm Ativo"!)
    const c1Dir = path.join(tmp, 'Partitions', 'pokeidle-c1');
    writeFakeWal(c1Dir, '_https://pokeidle.io\x00\x01cm-filtros\x00{}', t0);
    mon.resetForConnect('c1', t0);
    const stNoLogin = mon.pollAccount({ id: 'c1', connected: true, connectedAt: t0, lastLoadedAt: t0, loading: false }, t0 + 8_000);
    assert.equal(stNoLogin.farmState, 'no_login');
    assert.equal(stNoLogin.farmConfirmed, false);
    assert.equal(stNoLogin.needsLogin, true);

    // 2) Conta c2 aberta COM login antigo (500 abates de ontem), mas presa em Sessão 4001 / Centro (0 abates novos)
    const c2Dir = path.join(tmp, 'Partitions', 'pokeidle-c2');
    writeFakeWal(c2Dir, '_https://pokeidle.io\x00\x01sessao-hunt:cubosdegrelo\x01{"xpTreinador":50000,"abates":500,"ms":10000}', t0 - 3600_000);
    mon.resetForConnect('c2', t0);
    const stWarm = mon.pollAccount({ id: 'c2', connected: true, connectedAt: t0, lastLoadedAt: t0, loading: false }, t0 + 15_000);
    assert.equal(stWarm.farmState, 'warming');
    assert.equal(stWarm.farmConfirmed, false);

    const stStalled = mon.pollAccount({ id: 'c2', connected: true, connectedAt: t0, lastLoadedAt: t0, loading: false }, t0 + 50_000);
    assert.equal(stStalled.farmState, 'stalled');
    assert.equal(stStalled.farmConfirmed, false);
    assert.equal(stStalled.statusLabel, 'SEM PROGRESSO!');

    // 3) Agora c2 mata monstros de verdade (500 -> 514 abates) -> acende FARM CONFIRMADO!
    writeFakeWal(c2Dir, '_https://pokeidle.io\x00\x01sessao-hunt:cubosdegrelo\x01{"xpTreinador":68000,"abates":514,"ms":22000}', t0 + 55_000);
    const stFarming = mon.pollAccount({ id: 'c2', connected: true, connectedAt: t0, lastLoadedAt: t0, loading: false }, t0 + 56_000);
    assert.equal(stFarming.farmState, 'farming');
    assert.equal(stFarming.farmConfirmed, true);
    assert.equal(stFarming.sessionKillsDelta, 14);
    assert.equal(stFarming.nick, 'cubosdegrelo');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
