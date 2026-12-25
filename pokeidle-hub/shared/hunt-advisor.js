'use strict';

/**
 * Analisador /hunt (estilo pokeidleguide.io/#hunt) em Node puro reutilizando
 * os módulos oficiais do jogo embutidos em extensions/hunt-for-pokeidle/src/
 * (jogo-bundle.js, ritmo.js, engine.js) — zero extensão no navegador do Mini-PC,
 * zero duplicação de fórmulas e suporte nativo à Tipagem do Dia (diaSazonal.tipo),
 * AoE, Prey, Bestiário, Pódio de Ginásio, Bicicleta, VIP, Eventos e sobrevivência.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const EXT_SRC_DIR = path.join(__dirname, '..', 'extensions', 'hunt-for-pokeidle', 'src');
const CREATURES_CACHE_TTL_MS = 24 * 3600_000;

const TIPOS_SAZONAIS = Object.freeze([
  'NORMAL', 'FIRE', 'WATER', 'GRASS', 'ELECTRIC', 'ICE', 'FIGHTING', 'POISON', 'GROUND',
  'FLYING', 'PSYCHIC', 'BUG', 'ROCK', 'GHOST', 'DRAGON', 'DARK', 'STEEL', 'FAIRY',
]);

const TIPO_PT = Object.freeze({
  NORMAL: 'Normal', FIRE: 'Fogo', WATER: 'Água', GRASS: 'Planta', ELECTRIC: 'Elétrico',
  ICE: 'Gelo', FIGHTING: 'Lutador', POISON: 'Veneno', GROUND: 'Terra', FLYING: 'Voador',
  PSYCHIC: 'Psíquico', BUG: 'Inseto', ROCK: 'Pedra', GHOST: 'Fantasma', DRAGON: 'Dragão',
  DARK: 'Sombrio', STEEL: 'Aço', FAIRY: 'Fada',
});

const POTENCIA_MULT = Object.freeze({ 1: 1, 2: 1.05, 3: 1.1, 4: 1.25, 5: 2 });

let cachedRuntime = null;
let cachedEspecies = null;
let cachedEspeciesAt = 0;
let loadingEspeciesPromise = null;

function carregarMotorOficial() {
  if (cachedRuntime) return cachedRuntime;

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    RegExp,
    Error,
    Promise,
    Intl,
    performance: { now: () => Date.now() },
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);

  // Prepara ganchos que jogo-bundle.js, ritmo.js, game.js e engine.js esperam em globalThis.__pokeidleHunt
  let capturedMod = null;
  sandbox.__pokeidleHunt = {
    definirModulosDoJogo(mod) {
      capturedMod = mod;
    },
  };

  for (const fname of ['jogo-bundle.js', 'ritmo.js', 'engine.js']) {
    const code = fs.readFileSync(path.join(EXT_SRC_DIR, fname), 'utf8');
    vm.runInContext(code, ctx, { filename: fname });
  }

  // Também carrega _montarCatalogo de game.js (sem disparar fetch)
  const gameCode = fs.readFileSync(path.join(EXT_SRC_DIR, 'game.js'), 'utf8');
  vm.runInContext(gameCode, ctx, { filename: 'game.js' });

  const pih = sandbox.__pokeidleHunt;
  if (!capturedMod || !pih?.engine?.analisar || !pih?._montarCatalogo) {
    throw new Error('Falha ao inicializar motor oficial do /hunt.');
  }

  cachedRuntime = {
    mod: capturedMod,
    ritmo: pih.ritmo || null,
    engine: pih.engine,
    montarCatalogo: pih._montarCatalogo,
  };
  return cachedRuntime;
}

async function fetchJsonSafe(url, optional = false) {
  const r = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) {
    if (optional) return null;
    throw new Error(`${url}: HTTP ${r.status}`);
  }
  return r.json();
}

async function obterCatalogoEspecies({ userDataDir = '', forceRefresh = false, fontesOverride = null } = {}) {
  const rt = carregarMotorOficial();
  if (fontesOverride) {
    return rt.montarCatalogo(rt.mod, fontesOverride);
  }
  const now = Date.now();
  if (!forceRefresh && cachedEspecies && (now - cachedEspeciesAt) < CREATURES_CACHE_TTL_MS) {
    return cachedEspecies;
  }

  const cacheFile = userDataDir ? path.join(userDataDir, 'hunt-creatures-cache.json') : '';
  if (!forceRefresh && cacheFile && fs.existsSync(cacheFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (raw?.fontes?.cr?.creatures?.length && (now - (Number(raw.savedAt) || 0)) < CREATURES_CACHE_TTL_MS) {
        cachedEspecies = rt.montarCatalogo(rt.mod, raw.fontes);
        cachedEspeciesAt = Number(raw.savedAt) || now;
        return cachedEspecies;
      }
    } catch {}
  }

  if (loadingEspeciesPromise) return loadingEspeciesPromise;
  loadingEspeciesPromise = (async () => {
    try {
      const base = 'https://pokeidle.io/';
      const [cr, novos, outlandNovos, formas, overrides] = await Promise.all([
        fetchJsonSafe(`${base}assets/creatures.json`, false),
        fetchJsonSafe(`${base}assets/creatures-novos.json`, true),
        fetchJsonSafe(`${base}assets/creatures-outland-novos.json`, true),
        fetchJsonSafe(`${base}assets/creatures-formas.json`, true),
        fetchJsonSafe(`${base}assets/creatures-audit-overrides.json`, true),
      ]);
      const fontes = { cr, novos, outlandNovos, formas, overrides };
      const especies = rt.montarCatalogo(rt.mod, fontes);
      cachedEspecies = especies;
      cachedEspeciesAt = Date.now();
      if (cacheFile) {
        fs.promises.writeFile(cacheFile, JSON.stringify({ savedAt: cachedEspeciesAt, fontes }), 'utf8').catch(() => {});
      }
      return especies;
    } catch (err) {
      // Fallback para cache em disco mesmo vencido se sem internet
      if (cacheFile && fs.existsSync(cacheFile)) {
        try {
          const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
          if (raw?.fontes?.cr?.creatures?.length) {
            cachedEspecies = rt.montarCatalogo(rt.mod, raw.fontes);
            cachedEspeciesAt = Date.now();
            return cachedEspecies;
          }
        } catch {}
      }
      throw err;
    } finally {
      loadingEspeciesPromise = null;
    }
  })();
  return loadingEspeciesPromise;
}

function calcularStatsPokemonSeNecessario(pk, esp) {
  if (pk?.stats && typeof pk.stats === 'object' && Number(pk.stats.hp) > 0 && Number(pk.stats.atk) > 0) {
    return pk.stats;
  }
  const lv = Math.max(1, Number(pk?.level) || 1);
  const q = Math.max(0.8, Math.min(1.8, Number(pk?.quality ?? pk?.qualidade) || 1));
  const pot = POTENCIA_MULT[Number(pk?.potencia) || 1] || 1;
  const shinyMult = pk?.shiny ? 3 : 1;
  const lendMult = esp?.legendary || esp?.mythical || esp?.lendario ? 4 : 1;
  const mult = pot * shinyMult * lendMult;
  const ivs = pk?.ivs && typeof pk.ivs === 'object' ? pk.ivs : {};
  const ref = pk?.refino && typeof pk.refino === 'object' ? pk.refino : {};

  const calc = (baseKey, ivKey, refKey, exp) => {
    const base = Number(esp?.[baseKey]) || 60;
    const iv = Math.max(1, Math.min(32, Number(ivs[ivKey]) || 16));
    const rf = refKey ? Math.max(0, Number(ref[refKey]) || 0) : 0;
    return Math.max(1, Math.round((base + rf + 2 * iv) * (lv / 100) * Math.pow(q, exp) * mult));
  };

  return {
    hp: calc('baseHp', 'hp', 'hp', 0.95),
    atk: calc('baseAtk', 'atk', 'atk', 0.8),
    def: calc('baseDef', 'def', 'def', 0.8),
    spAtk: calc('baseSpAtk', 'spAtk', 'spAtk', 0.8),
    spDef: calc('baseSpDef', 'spDef', 'spDef', 0.8),
    speed: calc('baseSpeed', 'speed', null, 0.95),
  };
}

function resolverMultiplicadorBicicleta(bicicleta) {
  const rar = String(bicicleta?.equipadaRar || '').toLowerCase();
  if (!rar) return 1;
  if (rar === 'mitica' || rar === 'mítica' || rar === 'mythic') return 1.7;
  if (rar === 'lendaria' || rar === 'lendária' || rar === 'legendary') return 1.5;
  if (rar === 'epica' || rar === 'épica' || rar === 'epic') return 1.35;
  if (rar === 'rara' || rar === 'rare') return 1.2;
  if (rar === 'incomum' || rar === 'uncommon') return 1.12;
  if (rar === 'comum' || rar === 'common') return 1.08;
  return 1;
}

/**
 * Analisa e ranqueia hunts para um Pokémon de uma conta usando o motor oficial do PokeIdle.
 */
async function analisarHuntsConta({
  accountId = 'c1',
  trainerLevel = 1,
  currentZoneSlug = '',
  pokemon = null,
  hunts = [],
  consts = {},
  diaSazonal = null,
  bonusXp = null,
  vip = null,
  evento = null,
  guildBonusPct = 0,
  twitch = null,
  kick = null,
  bicicleta = null,
  ginasiosPodio = null,
  medianaServidor = 0,
  alvoAtrasados = 0,
  automation = null,
  userDataDir = '',
  fontesOverride = null,
  opts = {},
} = {}) {
  if (!pokemon || !Number(pokemon.speciesId)) {
    return { ok: false, error: 'Pokémon ativo não encontrado para esta conta. Aguarde a conta conectar.' };
  }
  const huntsArr = Array.isArray(hunts) ? hunts.filter((h) => h && h.slug && Array.isArray(h.especies) && h.especies.length) : [];
  if (!huntsArr.length) {
    return { ok: false, error: 'Catálogo detalhado de hunts ainda não sincronizado (conecte ou recarregue 1 conta para capturar m.hunts).' };
  }

  const rt = carregarMotorOficial();
  const especies = await obterCatalogoEspecies({ userDataDir, fontesOverride });
  const esp = especies.get(Number(pokemon.speciesId));
  if (!esp) {
    return { ok: false, error: `Espécie #${pokemon.speciesId} (${pokemon.nome || '?'}) não encontrada no catálogo oficial.` };
  }

  const stats = calcularStatsPokemonSeNecessario(pokemon, esp);
  const pkObj = {
    ...pokemon,
    speciesId: Number(pokemon.speciesId),
    nome: pokemon.nome || esp.name || `#${pokemon.speciesId}`,
    level: Math.max(1, Number(pokemon.level) || 1),
    stats,
    ivs: pokemon.ivs && typeof pokemon.ivs === 'object' ? pokemon.ivs : { hp: 16, atk: 16, def: 16, spAtk: 16, spDef: 16, speed: 16 },
    tmAoe: !!pokemon.tmAoe,
    tmElemental: pokemon.tmElemental || null,
  };

  // Resolve Tipagem do Dia: 'auto' usa diaSazonal.tipo do jogo; 'none' desativa; tipo válido força simulação
  const rawOverride = String(opts.tipoDoDiaOverride || 'auto').toUpperCase();
  const gameTipoDia = TIPOS_SAZONAIS.includes(String(diaSazonal?.tipo || '').toUpperCase())
    ? String(diaSazonal.tipo).toUpperCase()
    : null;
  let tipoDoDiaAplicado = null;
  if (rawOverride === 'AUTO' || !rawOverride) {
    tipoDoDiaAplicado = gameTipoDia;
  } else if (rawOverride === 'NONE' || rawOverride === 'OFF') {
    tipoDoDiaAplicado = null;
  } else if (TIPOS_SAZONAIS.includes(rawOverride)) {
    tipoDoDiaAplicado = rawOverride;
  } else {
    tipoDoDiaAplicado = gameTipoDia;
  }

  const ordemRaw = String(opts.ordem || 'xp').toLowerCase();
  const engineOrdem = ordemRaw === 'ouro' ? 'ouro' : (ordemRaw === 'shiny' ? 'shiny' : 'xp');
  const areaFiltro = String(opts.area || 'mapa').toLowerCase(); // 'mapa' | 'outland' | 'todas'
  const soLiberadas = opts.soLiberadas !== false;
  const comPocao = opts.comPocao !== false;
  const limit = Math.max(5, Math.min(40, Number(opts.limit) || 15));

  const eu = {
    level: Math.max(1, Number(trainerLevel) || pkObj.level),
    bonusXp: bonusXp && typeof bonusXp === 'object' ? bonusXp : null,
    loja: {
      vip: !!vip?.ativo,
      vipAte: Number(vip?.vipAte) || 0,
      medianaServidor: Number(medianaServidor) || 0,
      alvoAtrasados: Number(alvoAtrasados) || Number(medianaServidor) || 0,
    },
    evento: evento || null,
    guildBonusPct: Number(guildBonusPct) || 0,
    twitch: twitch || null,
    kick: kick || null,
    ginasiosPodio: ginasiosPodio || null,
    automation: automation || null,
    diaSazonal: tipoDoDiaAplicado ? { tipo: tipoDoDiaAplicado, fim: Number(diaSazonal?.fim) || 0 } : null,
  };

  // Separa hunts de Mapa (onde Dia Sazonal aplica) vs Outland (onde Dia Sazonal NÃO aplica)
  const mapaHunts = huntsArr.filter((h) => String(h.area || h.regiao || '').toLowerCase() !== 'outland');
  const outlandHunts = huntsArr.filter((h) => String(h.area || h.regiao || '').toLowerCase() === 'outland');

  const baseCtx = {
    mod: rt.mod,
    especies,
    huntsDoJogo: huntsArr,
    consts: {
      tabelaTipos: consts?.tabelaTipos || {},
      ampliacaoHunt: Number(consts?.ampliacaoHunt) || 1.5,
      multHpSelvagem: Number(consts?.multHpSelvagem) || 5,
      multDanoSelvagem: Number(consts?.multDanoSelvagem) || 1.8,
      tiposBoost: Array.isArray(consts?.tiposBoost) ? consts.tiposBoost : [],
    },
    eu,
    ritmo: rt.ritmo,
  };

  let allLinhas = [];
  let resMeta = null;

  if ((areaFiltro === 'mapa' || areaFiltro === 'todas') && mapaHunts.length) {
    const rMapa = rt.engine.analisar(pkObj, { ...baseCtx, hunts: mapaHunts }, {
      comPocao,
      ordem: engineOrdem,
      soLiberadas,
      tipoDoDia: tipoDoDiaAplicado,
    });
    resMeta = rMapa;
    allLinhas.push(...rMapa.linhas.map((l) => ({ ...l, isOutland: false })));
  }

  if ((areaFiltro === 'outland' || areaFiltro === 'todas') && outlandHunts.length) {
    // Na Outland o Dia Sazonal não entra (somente nas hunts do Mapa)
    const rOut = rt.engine.analisar(pkObj, { ...baseCtx, hunts: outlandHunts }, {
      comPocao,
      ordem: engineOrdem,
      soLiberadas,
      tipoDoDia: null,
    });
    if (!resMeta) resMeta = rOut;
    allLinhas.push(...rOut.linhas.map((l) => ({ ...l, isOutland: true })));
  }

  // Aplica fator leve de bicicleta sobre o tempo morto de caminhada (transparente no retorno)
  const bikeMult = resolverMultiplicadorBicicleta(bicicleta);
  const bikeSpeedBoost = bikeMult > 1 ? (1 + (bikeMult - 1) * 0.45) : 1;

  const formatRow = (l, idx) => {
    const kph = (Number(l.kph) || 0) * bikeSpeedBoost;
    const xpPokemonH = (Number(l.xpPokemonH) || 0) * bikeSpeedBoost;
    const xpTreinadorH = (Number(l.xpTreinadorH) || 0) * bikeSpeedBoost;
    const ouroH = (Number(l.ouroH) || 0) * bikeSpeedBoost;
    const mobTipos = [];
    for (const sp of (l.hunt?.especies || [])) {
      const mEsp = especies.get(Number(sp.pokeId));
      if (mEsp?.type1 && !mobTipos.includes(mEsp.type1)) mobTipos.push(mEsp.type1);
      if (mEsp?.type2 && !mobTipos.includes(mEsp.type2)) mobTipos.push(mEsp.type2);
    }
    const mobTemTipoDia = !!(tipoDoDiaAplicado && !l.isOutland && mobTipos.includes(tipoDoDiaAplicado));
    return {
      rank: idx + 1,
      slug: String(l.slug),
      nome: String(l.nome || l.slug),
      nivel: Number(l.nivel) || 1,
      regiao: String(l.regiao || ''),
      isOutland: !!l.isOutland,
      liberada: !!l.liberada,
      inviavel: !!l.inviavel,
      motivo: l.motivo || null,
      xpTreinadorH: Math.round(xpTreinadorH),
      xpPokemonH: Math.round(xpPokemonH),
      ouroH: Math.round(ouroH),
      kph: Math.round(kph),
      ttk: Number.isFinite(l.ttk) ? Math.round(l.ttk * 100) / 100 : null,
      mortesH: Math.round((Number(l.mortesH) || 0) * 10) / 10,
      umHit: !!l.umHit,
      hitPct: Math.round((Number(l.hitPct) || 0) * 100),
      efetividade: Math.round((Number(l.efetividade) || 1) * 100) / 100,
      melhorGolpe: l.melhorGolpe ? `${l.melhorGolpe.nome} (${l.melhorGolpe.tipo})` : '',
      mobTipos: mobTipos.slice(0, 3),
      mobTemTipoDia,
      isCurrent: !!currentZoneSlug && String(l.slug) === String(currentZoneSlug),
    };
  };

  // Ordenação final
  const metricKey = ordemRaw === 'ouro' ? 'ouroH' : (ordemRaw === 'kph' ? 'kph' : 'xpTreinadorH');
  allLinhas.sort((a, b) => {
    if (a.inviavel !== b.inviavel) return Number(a.inviavel) - Number(b.inviavel);
    const va = ordemRaw === 'ouro' ? a.ouroH : (ordemRaw === 'kph' ? a.kph : a.xpTreinadorH);
    const vb = ordemRaw === 'ouro' ? b.ouroH : (ordemRaw === 'kph' ? b.kph : b.xpTreinadorH);
    return (vb - va) || (b.xpPokemonH - a.xpPokemonH) || (a.nivel - b.nivel);
  });

  const rows = allLinhas.map(formatRow);
  const bestRow = rows.find((r) => !r.inviavel && r.liberada) || rows[0] || null;

  // Se a hunt atual não estava no filtro (ex: conta está em Outland mas filtro = Mapa), busca ela separadamente p/ comparação honesta
  let currentRow = rows.find((r) => r.isCurrent) || null;
  if (!currentRow && currentZoneSlug) {
    const curHunt = huntsArr.find((h) => h.slug === currentZoneSlug);
    if (curHunt) {
      const curIsOut = String(curHunt.area || curHunt.regiao || '').toLowerCase() === 'outland';
      const rCur = rt.engine.analisar(pkObj, { ...baseCtx, hunts: [curHunt] }, {
        comPocao,
        ordem: engineOrdem,
        soLiberadas: false,
        tipoDoDia: curIsOut ? null : tipoDoDiaAplicado,
      });
      if (rCur?.linhas?.[0]) {
        currentRow = formatRow({ ...rCur.linhas[0], isOutland: curIsOut }, -1);
        currentRow.rank = null;
      }
    }
  }

  let recommendation = {
    action: 'MANTER',
    deltaPct: 0,
    summary: 'Análise concluída.',
    targetSlug: bestRow?.slug || '',
    targetName: bestRow?.nome || '',
  };

  if (bestRow && currentRow) {
    const curVal = Number(currentRow[metricKey]) || 0;
    const bestVal = Number(bestRow[metricKey]) || 0;
    const deltaPct = curVal > 0 ? Math.round(((bestVal - curVal) / curVal) * 1000) / 10 : (bestVal > 0 ? 100 : 0);
    if (currentRow.slug === bestRow.slug) {
      recommendation = {
        action: 'OTIMO',
        deltaPct: 0,
        summary: `Já está na #1 hunt (${bestRow.nome}) para ${pkObj.nome} com a tipagem de hoje!`,
        targetSlug: bestRow.slug,
        targetName: bestRow.nome,
      };
    } else if (deltaPct >= 8) {
      recommendation = {
        action: 'TROCAR',
        deltaPct,
        summary: `Trocar para ${bestRow.nome} (Nv ${bestRow.nivel}) rende +${deltaPct}% ${ordemRaw === 'ouro' ? 'Ouro/h' : 'XP/h'} agora.`,
        targetSlug: bestRow.slug,
        targetName: bestRow.nome,
      };
    } else if (deltaPct > 0) {
      recommendation = {
        action: 'MANTER',
        deltaPct,
        summary: `${currentRow.nome} está próxima do topo (${bestRow.nome} é apenas +${deltaPct}% maior).`,
        targetSlug: bestRow.slug,
        targetName: bestRow.nome,
      };
    } else {
      recommendation = {
        action: 'OTIMO',
        deltaPct,
        summary: `Sua hunt atual (${currentRow.nome}) está excelente para ${pkObj.nome}.`,
        targetSlug: currentRow.slug,
        targetName: currentRow.nome,
      };
    }
  } else if (bestRow) {
    recommendation = {
      action: 'TROCAR',
      deltaPct: 100,
      summary: `Melhor opção agora: ${bestRow.nome} (Nv ${bestRow.nivel}) — ${bestRow.xpTreinadorH.toLocaleString('pt-BR')} XP/h est.`,
      targetSlug: bestRow.slug,
      targetName: bestRow.nome,
    };
  }

  const pkTipos = [esp.type1, esp.type2].filter(Boolean);
  const pkTemTipoDia = !!(tipoDoDiaAplicado && pkTipos.includes(tipoDoDiaAplicado));

  return {
    ok: true,
    accountId: String(accountId || 'c1').toLowerCase(),
    analyzedAt: Date.now(),
    calcMs: resMeta?.ms ?? 0,
    pokemon: {
      id: String(pkObj.id || ''),
      speciesId: pkObj.speciesId,
      nome: pkObj.nome,
      level: pkObj.level,
      shiny: !!pkObj.shiny,
      tmAoe: !!pkObj.tmAoe,
      tmElemental: pkObj.tmElemental || null,
      tipos: pkTipos,
      temTipoDia: pkTemTipoDia,
    },
    diaSazonal: {
      tipoJogo: gameTipoDia,
      tipoAplicado: tipoDoDiaAplicado,
      tipoLabel: tipoDoDiaAplicado ? (TIPO_PT[tipoDoDiaAplicado] || tipoDoDiaAplicado) : 'Desativado',
      fim: Number(diaSazonal?.fim) || 0,
      ultimos3: Array.isArray(diaSazonal?.ultimos3) ? diaSazonal.ultimos3 : [],
      escudoNovato: !!resMeta?.escudo,
      pkBuff2x: pkTemTipoDia,
    },
    bonusXp: {
      treinador: Math.round(((resMeta?.bonusXp?.treinador) || 1) * 100) / 100,
      pokemon: Math.round(((resMeta?.bonusXp?.pokemon) || 1) * 100) / 100,
      itens: Array.isArray(resMeta?.bonusXp?.itens) ? resMeta.bonusXp.itens : [],
    },
    bicicleta: bicicleta?.equipadaRar ? { rar: bicicleta.equipadaRar, mult: bikeMult } : null,
    ordem: ordemRaw,
    area: areaFiltro,
    totalAvaliadas: rows.length,
    currentHunt: currentRow,
    bestHunt: bestRow,
    recommendation,
    topHunts: rows.slice(0, limit),
  };
}

module.exports = {
  TIPOS_SAZONAIS,
  TIPO_PT,
  carregarMotorOficial,
  obterCatalogoEspecies,
  calcularStatsPokemonSeNecessario,
  resolverMultiplicadorBicicleta,
  analisarHuntsConta,
};
