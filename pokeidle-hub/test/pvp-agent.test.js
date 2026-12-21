'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const optimizer = require('../shared/pvp-optimizer');
const memMod = require('../shared/pvp-agent-memory');
const aiBridge = require('../shared/pvp-ai-bridge');
const { PvpAgentService } = require('../shared/pvp-agent-service');

const pokedex = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'pokedex.json'), 'utf8'));

let passed = 0;
function test(name, fn) {
  const res = fn();
  if (res && typeof res.then === 'function') {
    throw new Error(`Use testAsync para testes assíncronos: ${name}`);
  }
  passed++;
  console.log(`  ✓ ${name}`);
}

async function testAsync(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const sampleTeamIds = [101, 102, 103, 104, 105];
const samplePokemons = [
  { id: 101, speciesId: 392, nome: 'Infernape', level: 598, potencia: 1, quality: 1.2, shiny: true },
  { id: 102, speciesId: 248, nome: 'Tyranitar', level: 607, potencia: 1, quality: 1.2, shiny: true },
  { id: 103, speciesId: 340, nome: 'Whiscash', level: 561, potencia: 1, quality: 1.1, shiny: true },
  { id: 104, speciesId: 36, nome: 'Clefable', level: 524, potencia: 1, quality: 1.15, shiny: true },
  { id: 105, speciesId: 462, nome: 'Magnezone', level: 480, potencia: 1, quality: 1.1, shiny: true },
];
const initialCasas = { '101': 2, '102': 3, '103': 9, '104': 17, '105': 23 };

const fakeTop200 = {
  semana: '2026-12-14',
  jogadores: [
    {
      nick: 'joaogotty',
      pos: 1,
      pontos: 21844,
      vitorias: 3156,
      derrotas: 764,
      pks: [
        { speciesId: 3248, nome: 'Mega Tyranitar', casa: 27, alcance: 1 },
        { speciesId: 3036, nome: 'Mega Clefable', casa: 24, alcance: 3 },
        { speciesId: 392, nome: 'Infernape', casa: 0, alcance: 1 },
        { speciesId: 340, nome: 'Whiscash', casa: 7, alcance: 2 },
        { speciesId: 462, nome: 'Magnezone', casa: 23, alcance: 3 },
      ],
    },
    {
      nick: 'tftoddy',
      pos: 3,
      pontos: 21560,
      vitorias: 5354,
      derrotas: 4301,
      pks: [
        { speciesId: 289, nome: 'Slaking', casa: 5, alcance: 1 },
        { speciesId: 3036, nome: 'Mega Clefable', casa: 24, alcance: 3 },
        { speciesId: 3006, nome: 'Mega Charizard Y', casa: 27, alcance: 4 },
        { speciesId: 340, nome: 'Whiscash', casa: 12, alcance: 2 },
        { speciesId: 3248, nome: 'Mega Tyranitar', casa: 0, alcance: 1 },
      ],
    },
  ],
  outros: [],
};

(async () => {
  console.log('Testando Agente PvP Top 500 (Otimizador 0-Token + Memória Multi-Modelo)...');

  test('Geometria do tabuleiro tem exatamente 30 casas (0..29) e prioridades completas', () => {
    assert.strictEqual(optimizer.TOTAL_CASAS, 30);
    assert.strictEqual(optimizer.CASAS_TABULEIRO.length, 30);
    for (const alc of [1, 2, 3, 4]) {
      const s = new Set(optimizer.PRIORIDADE_POR_ALCANCE[alc]);
      assert.strictEqual(s.size, 30, `Alcance ${alc} deve cobrir todas as 30 casas`);
    }
  });

  test('Validação estrita rejeita casas inválidas, duplicadas ou tamanho errado sem alterar pokemonIds', () => {
    const members = optimizer.resolverMembrosTime(sampleTeamIds, samplePokemons, pokedex, initialCasas);
    assert.strictEqual(members.length, 5);
    assert.strictEqual(optimizer.validarListaCasasStrict(members, [0, 5, 12, 23, 27]).ok, true);
    assert.strictEqual(optimizer.validarListaCasasStrict(members, [0, 0, 12, 23, 27]).ok, false);
    assert.strictEqual(optimizer.validarListaCasasStrict(members, [0, 5, 12, 23, 30]).ok, false);
    assert.strictEqual(optimizer.validarListaCasasStrict(members, [0, 5, 12, 23]).ok, false);
  });

  test('Parser Top 200 mapeia Megas para espécie base e gera candidatas distintas', () => {
    const members = optimizer.resolverMembrosTime(sampleTeamIds, samplePokemons, pokedex, initialCasas);
    const meta = optimizer.analisarMetaTop200(fakeTop200);
    assert.strictEqual(meta.totalFormacoes, 2);

    const ttar = members.find((m) => m.speciesId === 248);
    const pref = optimizer.preferenciaCasasParaMembro(ttar, meta);
    assert.ok(pref.ordered.includes(27) || pref.ordered.includes(0));

    const cands = optimizer.gerarFormacoesCandidatas({ members, metaIndex: meta, currentCasas: initialCasas });
    assert.ok(cands.length >= 5, 'Deve gerar consenso Top 200, clones, anti-AoE, spread-diamante e proteção');
    for (const c of cands) {
      const check = optimizer.validarListaCasasStrict(members, c.casas);
      assert.strictEqual(check.ok, true, `Candidata ${c.id} deve ter 5 casas válidas e únicas`);
      // Magnezone (105, alc=4) nunca deve ir para F0/F1 (0..13) em nenhuma candidata
      assert.ok(c.casas['105'] >= 14, `Candidata ${c.id} colocou sniper alc=4 em c${c.casas['105']}`);
    }
    const spread = cands.find((c) => c.id === 'spread-diamante');
    assert.ok(spread);
    assert.strictEqual(optimizer.avaliarQualidadeLayout(members, spread.casas).adjPairs <= 1, true);
  });

  test('Bandit 0-token troca formação ao bater streak de derrota ou 0-dano e evita duplicação de partidas', () => {
    const members = optimizer.resolverMembrosTime(sampleTeamIds, samplePokemons, pokedex, initialCasas);
    const meta = optimizer.analisarMetaTop200(fakeTop200);
    const memory = memMod.createEmptyMemory('sucodesaco');

    const matchLoss = {
      em: '2026-12-15T02:21:08.653Z',
      venci: false,
      delta: -6,
      motivo: 'wipe',
      duracaoMs: 50000,
      oponente: { nick: 'cabrabanguela', pontos: 3007 },
      eu: {
        pks: [
          { id: 392, nome: 'Infernape', dano: 0, recebido: 40000, golpes: 0, caiu: 1 },
          { id: 248, nome: 'Tyranitar', dano: 20000, recebido: 40000, golpes: 20, caiu: 1 },
        ],
        maior: { pokemon: 'Tyranitar', valor: 20000 },
      },
      ele: { maior: { pokemon: 'Torterra', valor: 19000 } },
    };

    const r1 = memMod.ingestMatchResult(memory, matchLoss, members, initialCasas);
    assert.strictEqual(r1.added, true);
    const rDup = memMod.ingestMatchResult(memory, matchLoss, members, initialCasas);
    assert.strictEqual(rDup.added, false, 'Partida repetida não deve ser contada 2 vezes');

    assert.ok(memory.learnings.some((l) => l.rule.includes('Infernape') && l.rule.includes('0 dano')));

    const matchLoss2 = { ...matchLoss, em: '2026-12-15T02:24:00.000Z' };
    memMod.ingestMatchResult(memory, matchLoss2, members, initialCasas);

    const dec = optimizer.decidirProximoPosicionamento({
      members,
      currentCasas: initialCasas,
      memory,
      metaIndex: meta,
      config: { enabled: true, autoApply: true, lossStreakTrigger: 2, minMatchesBeforeSwitch: 3 },
    });
    assert.strictEqual(dec.shouldChange, true);
    assert.ok(dec.bestCandidate);
  });

  test('Prompt enxuto fica abaixo de 450 tokens e mantém memória entre Claude -> Codex -> Gemini', () => {
    const members = optimizer.resolverMembrosTime(sampleTeamIds, samplePokemons, pokedex, initialCasas);
    const meta = optimizer.analisarMetaTop200(fakeTop200);
    const memory = memMod.createEmptyMemory('sucodesaco');

    memMod.addLearning(memory, { model: 'claude:claude-sonnet-4-6', rule: 'Separar Infernape em flanco 0 para fugir de AoE central.' });
    const { prompt, tokensEst } = aiBridge.buildCompactPrompt({
      memory,
      members,
      currentCasas: initialCasas,
      metaIndex: meta,
      rank: { posicao: 637, pontos: 3001, winrate: 0.526 },
    });

    assert.ok(tokensEst <= 450, `Prompt deve ser enxuto (<=450 tokens), obteve ${tokensEst}`);
    assert.ok(prompt.includes('Separar Infernape'), 'Próximo modelo (ex: Codex) deve receber a lição do Claude na memória');

    const parsed = aiBridge.parseAiRecommendation('```json\n{"casas":[0,5,12,24,27],"regra":"Clefable em c24","motivo":"Evita foco"}\n```', members);
    assert.strictEqual(parsed.ok, true);
    assert.deepStrictEqual(parsed.casas, { '101': 0, '102': 5, '103': 12, '104': 24, '105': 27 });

    // Orçamento diário bloqueia chamadas excedentes
    memory.aiBudget.callsToday = 5;
    const blocked = aiBridge.canCallAi(memory, { aiProvider: 'claude', aiMaxCallsPerDay: 5 }, { manual: true });
    assert.strictEqual(blocked.allowed, false);
    assert.strictEqual(blocked.reason, 'daily_cap_reached');

    // Monitor de tokens: parser do Codex + teto aiMaxTokensPerDay + status warn/blocked
    assert.strictEqual(aiBridge.parseCodexTokensUsed('tokens used\n2.273\n{"ok":true}'), 2273);
    assert.strictEqual(aiBridge.parseCodexTokensUsed('tokens used\n3,637\n'), 3637);
    memory.aiBudget.callsToday = 2;
    memory.aiBudget.tokensEstToday = 8000;
    const warnStatus = aiBridge.computeBudgetStatus(memory, { aiProvider: 'codex', aiMaxCallsPerDay: 5, aiMaxTokensPerDay: 10000 });
    assert.strictEqual(warnStatus.tokensPct, 80);
    assert.strictEqual(warnStatus.warnLevel, 'warn');

    memory.aiBudget.tokensEstToday = 10000;
    const tokBlocked = aiBridge.canCallAi(memory, { aiProvider: 'codex', aiMaxCallsPerDay: 5, aiMaxTokensPerDay: 10000 }, { manual: true });
    assert.strictEqual(tokBlocked.allowed, false);
    assert.strictEqual(tokBlocked.reason, 'token_cap_reached');
  });

  await testAsync('PvpAgentService persiste memória, respeita fila PvP e nunca expõe API keys no snapshot', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pvp-agent-test-'));
    const sentPayloads = [];
    const svc = new PvpAgentService({
      dataDir: tmpDir,
      getPokedexMap: () => pokedex,
      sendCasasToGame: (expectedIds, casas) => {
        sentPayloads.push({ expectedIds, casas });
        return { ok: true };
      },
      fetchJson: async (url) => (url.includes('posicionamento') ? fakeTop200 : null),
    });

    svc.setConfig(
      { enabled: true, autoApply: true, aiProvider: 'claude', lossStreakTrigger: 2, aiMaxTokensPerDay: 5000 },
      { claude: 'sk-ant-segredo-123' },
    );
    await svc.refreshTop200(true);
    svc.updateLiveState({
      connected: true,
      nick: 'sucodesaco',
      pvpTimeIds: sampleTeamIds,
      pvpCasas: initialCasas,
      pokemons: samplePokemons,
      emFila: true,
      pvpAutoFila: true,
    });

    const extRes = svc.applyExternalAiJson('{"casas":[5,0,12,24,27],"regra":"Teste fila","motivo":"Anti-AoE"}', 'codex-cli');
    assert.strictEqual(extRes.ok, true);
    assert.strictEqual(sentPayloads.length, 1, 'Deve enviar imediatamente sem travar na fila');
    assert.deepStrictEqual(sentPayloads[0].expectedIds, sampleTeamIds);
    assert.deepStrictEqual(sentPayloads[0].casas, { '101': 5, '102': 0, '103': 12, '104': 24, '105': 27 });

    memMod.recordAiCall(svc.memory, { provider: 'codex', model: 'padrao(cli)', tokensEst: 2273, promptTokensEst: 300 });
    assert.strictEqual(svc.buildSnapshot().budgetStatus.tokensToday, 2273);
    assert.strictEqual(svc.buildSnapshot().live.pvpAutoFila, true);
    svc.resetAiBudget();
    assert.strictEqual(svc.buildSnapshot().budgetStatus.tokensToday, 0);

    const snap = svc.buildSnapshot();
    assert.strictEqual(snap.apiKeysConfigured.claude, true);
    assert.strictEqual(JSON.stringify(snap).includes('sk-ant-segredo-123'), false, 'Snapshot nunca pode expor API key');
    assert.strictEqual(fs.existsSync(path.join(tmpDir, 'playbook.md')), true);
    assert.strictEqual(fs.readFileSync(path.join(tmpDir, 'playbook.md'), 'utf8').includes('Teste fila'), true);
    assert.strictEqual(fs.readFileSync(path.join(tmpDir, 'memory.json'), 'utf8').includes('sk-ant-segredo-123'), false);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  console.log(`pvp-agent.test.js PASS (${passed} testes)`);
})();
