'use strict';

const os = require('os');
const { spawn } = require('child_process');
const optimizer = require('./pvp-optimizer');

const DEFAULT_MODELS = Object.freeze({
  local: 'ucb1-top200',
  ollama: 'qwen2.5:7b',
  claude: 'claude-sonnet-4-6',
  codex: 'gpt-4o-mini',
  gemini: 'gemini-2.5-flash',
});

function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 3.8);
}

/**
 * Monta prompt ultra-enxuto (~250-380 tokens) a partir da memória compartilhada,
 * garantindo troca de modelos (Claude/Codex/Gemini/Ollama) sem desperdício de contexto.
 */
function buildCompactPrompt({ memory, members = [], currentCasas = {}, metaIndex = null, rank = null }) {
  const curCasas = optimizer.normalizarCasasParaTime(members, currentCasas);
  const rankStr = rank
    ? `#${rank.posicao ?? '?'} ${rank.pontos ?? '?'}PR WR:${rank.winrate != null ? Math.round(Number(rank.winrate) * 100) : '?'}%`
    : 'rank:?';

  const teamLine = members.map((m) => {
    const tel = memory?.speciesTelemetry?.[String(m.speciesId)] || memory?.speciesTelemetry?.[m.nome];
    const extra = tel && tel.entries > 0
      ? `,${Math.round(tel.dmgSum / tel.entries / 1000)}k,${Math.round((tel.survSum / tel.entries) * 100)}%v${tel.zeroDmg ? `,0d=${tel.zeroDmg}` : ''}`
      : '';
    return `${m.slot}:${m.nome}(a${m.alc},c${curCasas[m.idStr]}${extra})`;
  }).join(' | ');

  const top200Line = metaIndex && metaIndex.totalFormacoes > 0
    ? members.map((m) => {
        const pref = optimizer.preferenciaCasasParaMembro(m, metaIndex).exactTop.slice(0, 3).map((x) => x.casa);
        return `${m.nome.split(' ').pop()}:${pref.length ? pref.join('/') : '-'}`;
      }).join(' ')
    : 'sem-cache-top200';

  const teamSig = optimizer.assinaturaTime(members);
  const testedForms = (memory?.formations || [])
    .filter((f) => f.teamSignature === teamSig && (f.stats?.matches || 0) > 0)
    .sort((a, b) => ((b.stats.wins || 0) / Math.max(1, b.stats.matches)) - ((a.stats.wins || 0) / Math.max(1, a.stats.matches)))
    .slice(0, 4)
    .map((f) => {
      const m = f.stats.matches;
      const arr = members.map((mb) => f.casas?.[mb.idStr] ?? '?').join(',');
      return `[${arr}]=>${f.stats.wins}V-${f.stats.losses}D(${f.stats.prDeltaSum >= 0 ? '+' : ''}${f.stats.prDeltaSum})`;
    })
    .join(' ; ') || 'nenhuma';

  const losses = (memory?.matchHistory || [])
    .filter((h) => !h.venci)
    .slice(0, 4)
    .map((h) => {
      const z = h.zeroDmgNomes?.length ? `0d:[${h.zeroDmgNomes.join(',')}]` : '';
      return `vs ${h.oponente}(${h.mvpRival || '?'})${z ? ' ' + z : ''}`;
    })
    .join(' | ') || 'sem derrotas recentes';

  const lessons = (memory?.learnings || [])
    .slice(0, 3)
    .map((l) => l.rule.slice(0, 95))
    .join(' / ') || 'nenhuma';

  const prompt = [
    `PokeIdle PvP -> Meta Top${memory?.goalRank || 500}. Tabuleiro 30 casas: F0(0-5 frente) F1(6-13) F2(14-21) F3(22-25) F4(26-29 fundo).`,
    `EU: ${rankStr}`,
    `TIME(slot:nome(alc,casa,dmg,vivo%)): ${teamLine}`,
    `TOP200_CASAS: ${top200Line}`,
    `TESTADAS: ${testedForms}`,
    `DERROTAS: ${losses}`,
    `MEMORIA: ${lessons}`,
    `REGRAS: NUNCA coloque alc>=3 em F0/F1(0-13); evite >=3 pks colados (toma AoE); tire 0d alto do bloco central.`,
    `Responda APENAS JSON valido com ${members.length} casas inteiras distintas (0..29) na ordem dos slots 0..${members.length - 1}: {"casas":[...],"regra":"<=110 chars","motivo":"<=90 chars"}`,
  ].join('\n');

  return {
    prompt,
    tokensEst: estimateTokens(prompt),
  };
}

/**
 * Extrai e valida estritamente as casas (0..29, sem duplicatas) mantendo exatamente os mesmos 5 Pokémon.
 */
function parseAiRecommendation(rawText, members = []) {
  const txt = String(rawText || '').trim();
  if (!txt) return { ok: false, error: 'Resposta vazia da IA.' };

  let jsonObj = null;
  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : txt;

  try {
    jsonObj = JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        jsonObj = JSON.parse(candidate.slice(start, end + 1));
      } catch {}
    }
  }

  if (!jsonObj || typeof jsonObj !== 'object') {
    return { ok: false, error: 'Não foi possível interpretar JSON válido na resposta da IA.' };
  }

  const check = optimizer.validarListaCasasStrict(members, jsonObj.casas);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }

  return {
    ok: true,
    casas: check.casas,
    regra: String(jsonObj.regra || '').trim().slice(0, 160),
    motivo: String(jsonObj.motivo || '').trim().slice(0, 140),
  };
}

function parseCodexTokensUsed(raw) {
  const m = String(raw || '').match(/tokens\s+used[\s:=]*([\d.,]+)/i);
  if (!m) return null;
  const normalized = m[1].replace(/[.,](?=\d{3}(?:\D|$))/g, '').replace(/[^\d]/g, '');
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function computeBudgetStatus(memory, config) {
  const cfg = optimizer.normalizarConfigAgente(config);
  const b = memory?.aiBudget || {};
  const callsToday = Number(b.callsToday) || 0;
  const tokensToday = Number(b.tokensEstToday) || 0;
  const maxCalls = Number(cfg.aiMaxCallsPerDay) || 0;
  const maxTokens = Number(cfg.aiMaxTokensPerDay) || 0;
  const isFree = cfg.aiProvider === 'local' || cfg.aiProvider === 'ollama';

  const callsPct = !isFree && maxCalls > 0 ? Math.min(100, Math.round((callsToday / maxCalls) * 100)) : 0;
  const tokensPct = !isFree && maxTokens > 0 ? Math.min(100, Math.round((tokensToday / maxTokens) * 100)) : 0;
  const peakPct = Math.max(callsPct, tokensPct);

  let warnLevel = 'ok';
  if (!isFree && ((maxCalls > 0 && callsToday >= maxCalls) || (maxTokens > 0 && tokensToday >= maxTokens))) {
    warnLevel = 'blocked';
  } else if (!isFree && peakPct >= 75) {
    warnLevel = 'warn';
  }

  return {
    isFree,
    callsToday,
    maxCalls,
    callsPct,
    remainingCalls: !isFree && maxCalls > 0 ? Math.max(0, maxCalls - callsToday) : null,
    tokensToday,
    maxTokens,
    tokensPct,
    remainingTokens: !isFree && maxTokens > 0 ? Math.max(0, maxTokens - tokensToday) : null,
    warnLevel,
  };
}

function canCallAi(memory, config, { manual = false, nowMs = Date.now() } = {}) {
  const cfg = optimizer.normalizarConfigAgente(config);
  if (cfg.aiProvider === 'local') {
    return { allowed: false, reason: 'provider_local', message: 'Modo atual é Motor Local (0 tokens).' };
  }

  const budget = memory?.aiBudget || {};
  const isFreeLocal = cfg.aiProvider === 'ollama';

  if (!isFreeLocal && cfg.aiMaxCallsPerDay <= 0) {
    return { allowed: false, reason: 'cap_zero', message: 'Orçamento diário da IA está em 0 chamadas/dia.' };
  }

  if (!isFreeLocal && (budget.callsToday || 0) >= cfg.aiMaxCallsPerDay) {
    return {
      allowed: false,
      reason: 'daily_cap_reached',
      message: `Limite diário de chamadas atingido (${budget.callsToday}/${cfg.aiMaxCallsPerDay} hoje).`,
    };
  }

  if (!isFreeLocal && cfg.aiMaxTokensPerDay > 0 && (budget.tokensEstToday || 0) >= cfg.aiMaxTokensPerDay) {
    return {
      allowed: false,
      reason: 'token_cap_reached',
      message: `Limite diário de tokens atingido (${budget.tokensEstToday}/${cfg.aiMaxTokensPerDay} tokens hoje).`,
    };
  }

  if (!manual && budget.lastCallAt) {
    const minMs = cfg.aiMinIntervalMin * 60 * 1000;
    if (nowMs - budget.lastCallAt < minMs) {
      return {
        allowed: false,
        reason: 'ai_cooldown',
        message: `Aguardando intervalo mínimo de ${cfg.aiMinIntervalMin} min entre consultas.`,
      };
    }
  }

  return { allowed: true };
}

function runCli(bin, args, stdinText = '', timeoutMs = 45000, cwd = undefined) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const child = spawn(bin, args, {
      shell: process.platform === 'win32',
      windowsHide: true,
      cwd: cwd || undefined,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ ok: false, error: `Timeout (${Math.round(timeoutMs / 1000)}s) aguardando CLI '${bin}'.` });
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      if (stdout.length < 256 * 1024) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      const msg = err.code === 'ENOENT'
        ? `CLI '${bin}' não encontrado no PATH do Windows.`
        : String(err.message || 'Falha ao iniciar CLI.');
      finish({ ok: false, error: msg.trim().slice(0, 260) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !stdout.trim()) {
        const rawErr = String(stderr || `CLI '${bin}' saiu com código ${code}.`).trim();
        const notFound = /not recognized|não é reconhecido|cannot find|enoent/i.test(rawErr);
        const msg = notFound ? `CLI '${bin}' não encontrado no PATH do Windows.` : rawErr;
        finish({ ok: false, error: msg.slice(0, 280) });
        return;
      }
      finish({ ok: true, text: stdout.trim() || stderr.trim(), metaText: stderr });
    });

    try {
      if (stdinText) child.stdin.write(stdinText);
      child.stdin.end();
    } catch {}
  });
}

async function listOllamaModels(ollamaUrl = 'http://127.0.0.1:11434') {
  const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  try {
    const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return { ok: false, models: [], error: `Ollama HTTP ${res.status}` };
    const data = await res.json().catch(() => null);
    const models = Array.isArray(data?.models) ? data.models.map((m) => m.name).filter(Boolean) : [];
    return { ok: true, models };
  } catch (e) {
    return { ok: false, models: [], error: e?.message || 'Ollama offline' };
  }
}

async function callProvider({ provider, model, mode = 'api', apiKey = '', ollamaUrl = 'http://127.0.0.1:11434', prompt }) {
  const p = String(provider || 'local').toLowerCase();
  const chosenModel = String(model || DEFAULT_MODELS[p] || '').trim();
  const inputTok = estimateTokens(prompt);

  if (p === 'local') {
    return { ok: false, error: 'Provedor local não usa chamada de LLM.' };
  }

  if (p === 'ollama') {
    const base = String(ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: chosenModel || DEFAULT_MODELS.ollama,
        stream: false,
        format: 'json',
        options: { temperature: 0.2, num_predict: 220 },
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(30000),
    });
    const d = await res.json().catch(() => null);
    if (!res.ok || !d) {
      return { ok: false, error: d?.error || `Ollama HTTP ${res.status}` };
    }
    const text = d.message?.content || d.response || '';
    const tokensEst = (Number(d.prompt_eval_count) || inputTok) + (Number(d.eval_count) || estimateTokens(text));
    return { ok: true, rawText: text, tokensEst, provider: p, model: chosenModel || DEFAULT_MODELS.ollama };
  }

  if (mode === 'cli') {
    const cliModel = String(model || '').trim();
    const argsByProvider = {
      claude: ['-p', 'Responda apenas com o JSON pedido no stdin.', '--output-format', 'text', ...(cliModel ? ['--model', cliModel] : [])],
      codex: ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--config', 'approval_policy="never"', ...(cliModel ? ['-m', cliModel] : []), '-'],
      gemini: ['-p', 'Responda apenas com o JSON pedido no stdin.', ...(cliModel ? ['-m', cliModel] : [])],
    };
    const binMap = { claude: 'claude', codex: 'codex', gemini: 'gemini' };
    const bin = binMap[p];
    if (!bin) return { ok: false, error: `CLI não suportado para ${p}.` };
    // Executa fora do repo no Codex para não carregar AGENTS.md/contexto extra e economizar tokens
    const cliCwd = p === 'codex' ? os.tmpdir() : undefined;
    const cliRes = await runCli(bin, argsByProvider[p], prompt, 45000, cliCwd);
    if (!cliRes.ok) return { ok: false, error: cliRes.error };
    const reportedTok = p === 'codex'
      ? parseCodexTokensUsed(`${cliRes.metaText || ''}\n${cliRes.text || ''}`)
      : null;
    return {
      ok: true,
      rawText: cliRes.text,
      tokensEst: reportedTok || (inputTok + estimateTokens(cliRes.text)),
      provider: p,
      model: `${cliModel || 'padrao'}(cli)`,
    };
  }

  // Modo API direta (chaves ficam exclusivamente no userData local, nunca na memória compartilhada)
  const key = String(apiKey || '').trim();
  if (!key) {
    return { ok: false, error: `Informe a API Key de ${p} ou alterne para modo CLI / Ollama / Local.` };
  }

  if (p === 'claude') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: chosenModel || DEFAULT_MODELS.claude,
        max_tokens: 240,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(25000),
    });
    const d = await res.json().catch(() => null);
    if (!res.ok || !d) return { ok: false, error: d?.error?.message || `Claude HTTP ${res.status}` };
    const text = (Array.isArray(d.content) ? d.content : []).map((c) => c?.text || '').join('\n').trim();
    const tokensEst = (Number(d.usage?.input_tokens) || inputTok) + (Number(d.usage?.output_tokens) || estimateTokens(text));
    return { ok: true, rawText: text, tokensEst, provider: p, model: chosenModel || DEFAULT_MODELS.claude };
  }

  if (p === 'codex') {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: chosenModel || DEFAULT_MODELS.codex,
        max_completion_tokens: 240,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: AbortSignal.timeout(25000),
    });
    const d = await res.json().catch(() => null);
    if (!res.ok || !d) return { ok: false, error: d?.error?.message || `OpenAI HTTP ${res.status}` };
    const text = d.choices?.[0]?.message?.content || '';
    const tokensEst = Number(d.usage?.total_tokens) || (inputTok + estimateTokens(text));
    return { ok: true, rawText: text, tokensEst, provider: p, model: chosenModel || DEFAULT_MODELS.codex };
  }

  if (p === 'gemini') {
    const mName = encodeURIComponent(chosenModel || DEFAULT_MODELS.gemini);
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${mName}:generateContent?key=${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          maxOutputTokens: 240,
          temperature: 0.2,
          responseMimeType: 'application/json',
        },
      }),
      signal: AbortSignal.timeout(25000),
    });
    const d = await res.json().catch(() => null);
    if (!res.ok || !d) return { ok: false, error: d?.error?.message || `Gemini HTTP ${res.status}` };
    const text = (d.candidates?.[0]?.content?.parts || []).map((pt) => pt?.text || '').join('\n').trim();
    const tokensEst = Number(d.usageMetadata?.totalTokenCount) || (inputTok + estimateTokens(text));
    return { ok: true, rawText: text, tokensEst, provider: p, model: chosenModel || DEFAULT_MODELS.gemini };
  }

  return { ok: false, error: `Provedor desconhecido: ${p}` };
}

async function consultAiOptimizer({ memory, config, apiKeys = {}, members = [], currentCasas = {}, metaIndex = null, rank = null, manual = false }) {
  const gate = canCallAi(memory, config, { manual });
  if (!gate.allowed) {
    return { ok: false, blocked: true, reason: gate.reason, error: gate.message };
  }

  const { prompt, tokensEst: promptTok } = buildCompactPrompt({ memory, members, currentCasas, metaIndex, rank });
  const cfg = optimizer.normalizarConfigAgente(config);
  const apiKey = apiKeys?.[cfg.aiProvider] || '';

  const callRes = await callProvider({
    provider: cfg.aiProvider,
    model: cfg.aiModel,
    mode: cfg.aiMode,
    apiKey,
    ollamaUrl: cfg.ollamaUrl,
    prompt,
  });

  if (!callRes.ok) {
    return { ok: false, error: callRes.error, promptTokensEst: promptTok };
  }

  const parsed = parseAiRecommendation(callRes.rawText, members);
  if (!parsed.ok) {
    return {
      ok: false,
      error: parsed.error,
      rawText: callRes.rawText,
      tokensEst: callRes.tokensEst,
      promptTokensEst: promptTok,
      provider: callRes.provider,
      model: callRes.model,
    };
  }

  return {
    ok: true,
    casas: parsed.casas,
    regra: parsed.regra,
    motivo: parsed.motivo,
    tokensEst: callRes.tokensEst,
    promptTokensEst: promptTok,
    provider: callRes.provider,
    model: callRes.model,
  };
}

module.exports = {
  DEFAULT_MODELS,
  estimateTokens,
  parseCodexTokensUsed,
  computeBudgetStatus,
  buildCompactPrompt,
  parseAiRecommendation,
  canCallAi,
  listOllamaModels,
  consultAiOptimizer,
};
