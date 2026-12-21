(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PokeIdleEvaluator = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const EXPO_QUALIDADE = { hp: 0.95, atk: 0.8, def: 0.8, spAtk: 0.8, spDef: 0.8, speed: 0.95 };
  const POT_MULT = [1, 1.05, 1.1, 1.25, 2];
  const SHINY_MULT = 3;
  const LENDARIO_MULT = 4;
  const ARENA_NIVEL_CHEIO = 150;
  const ARENA_EXPO_GINASIO = 0.45;
  const GINASIO_ESCALA_FORCA = 1e7;
  const STAT_KEYS = ['hp', 'atk', 'def', 'spAtk', 'spDef', 'speed'];

  function multNascenca(potencia, shiny, lendario) {
    const idx = Math.max(1, Math.min(5, Math.round(Number(potencia) || 1))) - 1;
    return POT_MULT[idx] * (shiny ? SHINY_MULT : 1) * (lendario ? LENDARIO_MULT : 1);
  }

  function nivelPvp(level) {
    const n = Math.max(1, Math.floor(Number(level) || 1));
    if (n <= ARENA_NIVEL_CHEIO) return n;
    return Math.max(ARENA_NIVEL_CHEIO, Math.round(ARENA_NIVEL_CHEIO * Math.pow(n / ARENA_NIVEL_CHEIO, ARENA_EXPO_GINASIO)));
  }

  function resolverIvs(pk) {
    if (pk && Array.isArray(pk.ivs) && pk.ivs.length >= 6) {
      return {
        hp: Number(pk.ivs[0]) || 1,
        atk: Number(pk.ivs[1]) || 1,
        def: Number(pk.ivs[2]) || 1,
        spAtk: Number(pk.ivs[3]) || 1,
        spDef: Number(pk.ivs[4]) || 1,
        speed: Number(pk.ivs[5]) || 1,
      };
    }
    if (pk && pk.ivs && typeof pk.ivs === 'object') {
      return {
        hp: Number(pk.ivs.hp) || 1,
        atk: Number(pk.ivs.atk) || 1,
        def: Number(pk.ivs.def) || 1,
        spAtk: Number(pk.ivs.spAtk) || 1,
        spDef: Number(pk.ivs.spDef) || 1,
        speed: Number(pk.ivs.speed ?? pk.ivs.spd) || 1,
      };
    }
    const total = Math.max(6, Math.min(192, Math.round(Number(pk?.iv ?? pk?.ivTotal) || 96)));
    const med = Math.floor(total / 6);
    const rest = total - med * 6;
    const out = {};
    STAT_KEYS.forEach((k, i) => { out[k] = med + (i < rest ? 1 : 0); });
    return out;
  }

  function calcularStatsNoNivel(pk, esp, nivelBruto) {
    if (!esp) return null;
    const nivel = Math.max(1, Math.floor(Number(nivelBruto) || 1));
    const q = Math.max(0.8, Math.min(1.8, Number(pk?.quality ?? pk?.qualidade) || 1));
    const pot = Math.max(1, Math.min(5, Math.round(Number(pk?.potencia) || 1)));
    const mult = multNascenca(pot, !!pk?.shiny, !!esp.lendario);
    const ivs = resolverIvs(pk);
    const ref = pk?.refino || {};

    const out = {};
    for (const k of STAT_KEYS) {
      const base = (Number(esp[k]) || 50) + (k !== 'speed' ? (Number(ref[k]) || 0) : 0);
      out[k] = Math.round((base + 2 * ivs[k]) * (nivel / 100) * Math.pow(q, EXPO_QUALIDADE[k]) * mult);
    }
    return out;
  }

  function calcularPoderPvp(pk, esp, levelOverride = null) {
    if (!esp) return 0;
    const nvEf = nivelPvp(levelOverride ?? pk?.level ?? 150);
    const st = calcularStatsNoNivel(pk, esp, nvEf);
    if (!st) return 0;
    const move = pk?.tmElemental
      ? { power: 1800, cooldownMs: 60000 }
      : (esp.bestMove && esp.bestMove.power >= 100 ? esp.bestMove : { power: 600, cooldownMs: 60000 });
    const atk = Math.max(st.atk, st.spAtk);
    const def = (st.def + st.spDef) / 2;
    const dps = (((2 * nvEf) / 5 + 2) * move.power * atk) / 50 / (Math.max(400, move.cooldownMs) / 1000);
    const hpC = Math.max(24, Math.round(st.hp * 12));
    return Math.max(1, Math.round((dps * hpC * def) / GINASIO_ESCALA_FORCA));
  }

  function calcularAtkOutland(pk, esp, levelAlvo = 1521) {
    const st = calcularStatsNoNivel(pk, esp, levelAlvo);
    return st ? st.atk : 0;
  }

  function calcularCustoBeneficio(pwr1500, preco, moeda) {
    const p = Number(preco) || 0;
    if (p <= 0 || !pwr1500) return { valor: 0, texto: '' };
    if (moeda === 'orb') {
      const v = Math.round(pwr1500 / p);
      return { valor: v, texto: `${v} PvP/💎` };
    }
    const milhoes = p / 1e6;
    if (milhoes <= 0) return { valor: 0, texto: '' };
    const v = Math.round(pwr1500 / milhoes);
    return { valor: v, texto: `${v} PvP/1M🪙` };
  }

  function resumoFicha(anuncio, pokedexMap) {
    const pk = anuncio?.ficha || anuncio || {};
    const speciesId = Number(pk.speciesId || 0);
    const esp = pokedexMap?.[speciesId] || pokedexMap?.[String(speciesId)] || null;
    const ivs = resolverIvs(pk);
    const ivSum = STAT_KEYS.reduce((s, k) => s + ivs[k], 0);
    const q = Number(pk.quality ?? pk.qualidade) || 1;
    const pot = Math.max(1, Math.min(5, Math.round(Number(pk.potencia) || 1)));
    const lv = Number(pk.level) || 1;
    const preco = Number(anuncio?.preco) || 0;
    const moeda = anuncio?.moeda || 'gold';
    const nome = pk.nome || pk.name || esp?.name || `#${speciesId}`;

    const pwrAtual = calcularPoderPvp(pk, esp, lv);
    const pwr1500 = calcularPoderPvp(pk, esp, 1500);
    const atk1521 = calcularAtkOutland(pk, esp, 1521);
    const cdInvestidaSeg = Number(((2000 - ivs.speed * 10) / 1000).toFixed(2));
    const cb = calcularCustoBeneficio(pwr1500, preco, moeda);

    return {
      anuncioId: anuncio?.id ?? null,
      vendedor: anuncio?.vendedor ?? '',
      preco,
      moeda,
      speciesId,
      nome,
      level: lv,
      potencia: pot,
      quality: q,
      shiny: !!pk.shiny,
      nota: pk.nota != null ? Number(pk.nota) : null,
      tmElemental: pk.tmElemental || null,
      tmAoe: !!pk.tmAoe,
      ivs,
      refino: pk.refino || null,
      ivSum,
      alc: esp?.alc ?? 1,
      pas: esp?.pasNome || null,
      bst: esp?.bst ?? 0,
      tipos: esp ? [esp.t1, esp.t2].filter(Boolean) : (pk.tipos || []),
      outland: !!esp?.outland,
      mega: !!esp?.mega,
      pwrAtual,
      pwr1500,
      atk1521,
      cdInvestidaSeg,
      custoBeneficio: cb.valor,
      custoBeneficioTxt: cb.texto,
    };
  }

  function compararFichas(a, b) {
    if (!a || !b) return null;
    const pct = (va, vb) => {
      if (!va && !vb) return 0;
      if (!va) return 100;
      return Number((((vb - va) / va) * 100).toFixed(1));
    };
    return {
      pwrAtualDiff: (b.pwrAtual || 0) - (a.pwrAtual || 0),
      pwrAtualPct: pct(a.pwrAtual || 0, b.pwrAtual || 0),
      pwr1500Diff: (b.pwr1500 || 0) - (a.pwr1500 || 0),
      pwr1500Pct: pct(a.pwr1500 || 0, b.pwr1500 || 0),
      atk1521Diff: (b.atk1521 || 0) - (a.atk1521 || 0),
      atk1521Pct: pct(a.atk1521 || 0, b.atk1521 || 0),
      alcDiff: (b.alc || 1) - (a.alc || 1),
      ivSumDiff: (b.ivSum || 0) - (a.ivSum || 0),
      cdDiffSeg: Number(((b.cdInvestidaSeg || 0) - (a.cdInvestidaSeg || 0)).toFixed(2)),
    };
  }

  function normalizarTexto(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function anuncioBateRegra(resumo, regra) {
    if (!regra || regra.ativa === false) return false;
    if (regra.apenasShiny && !resumo.shiny) return false;
    if (regra.apenasMega && !resumo.mega) return false;
    if (regra.apenasZMove && !resumo.tmElemental) return false;
    if (regra.apenasAoe && !resumo.tmAoe) return false;
    if (regra.semOutland && resumo.outland) return false;
    if (regra.potMin && resumo.potencia < Number(regra.potMin)) return false;
    if (regra.qualMin && resumo.quality < Number(regra.qualMin)) return false;
    if (regra.notaMin && (resumo.nota == null || resumo.nota < Number(regra.notaMin))) return false;
    if (regra.ivTotalMin && resumo.ivSum < Number(regra.ivTotalMin)) return false;
    if (regra.ivAtkMin && resumo.ivs.atk < Number(regra.ivAtkMin)) return false;
    if (regra.ivSpAtkMin && resumo.ivs.spAtk < Number(regra.ivSpAtkMin)) return false;
    if (regra.ivSpdMin && resumo.ivs.speed < Number(regra.ivSpdMin)) return false;
    if (regra.alcMin && resumo.alc < Number(regra.alcMin)) return false;
    if (regra.pwr1500Min && resumo.pwr1500 < Number(regra.pwr1500Min)) return false;
    if (regra.nvMin && resumo.level < Number(regra.nvMin)) return false;
    if (regra.nvMax && resumo.level > Number(regra.nvMax)) return false;
    if (regra.apenasComPassiva && !resumo.pas) return false;

    if (regra.moeda && regra.moeda !== 'todas' && resumo.moeda !== regra.moeda) return false;
    if (regra.moeda === 'orb' && regra.precoMaxOrb > 0 && resumo.preco > Number(regra.precoMaxOrb)) return false;
    if (regra.moeda === 'gold' && regra.precoMaxGold > 0 && resumo.preco > Number(regra.precoMaxGold)) return false;
    if (regra.moeda === 'todas') {
      if (resumo.moeda === 'orb' && regra.precoMaxOrb > 0 && resumo.preco > Number(regra.precoMaxOrb)) return false;
      if (resumo.moeda === 'gold' && regra.precoMaxGold > 0 && resumo.preco > Number(regra.precoMaxGold)) return false;
    }

    const filtroEspecies = normalizarTexto(regra.especies);
    if (filtroEspecies) {
      const alvos = filtroEspecies.split(',').map(x => x.trim()).filter(Boolean);
      const nomeNorm = normalizarTexto(resumo.nome);
      const bate = alvos.some(a => nomeNorm.includes(a) || String(resumo.speciesId) === a);
      if (!bate) return false;
    }
    return true;
  }

  function avaliarAnuncio(anuncio, regras, pokedexMap) {
    const resumo = resumoFicha(anuncio, pokedexMap);
    const matched = (regras || []).filter(r => anuncioBateRegra(resumo, r));
    return { resumo, matched };
  }

  const ABAS_MERCADO_ANUNCIOS_ABERTOS = new Set(['vitrine', 'favoritos']);

  /**
   * Filtra pacotes `t: 'market'` garantindo apenas anúncios Pokémon abertos e com preço válido.
   * Rejeita Histórico de Compras/Vendas, Tabela de Preços, Meus Anúncios, Agrupar Espécies e Leilão.
   */
  function filtrarLinhasMercadoAbertas(packet, meuNick = '') {
    if (!packet || !Array.isArray(packet.linhas)) return [];
    const aba = packet.aba != null ? String(packet.aba) : '';
    if (aba && !ABAS_MERCADO_ANUNCIOS_ABERTOS.has(aba)) return [];

    const nickNorm = normalizarTexto(meuNick);
    return packet.linhas.filter((a) => {
      if (!a || a.tipo !== 'pokemon') return false;
      if (!a.ficha || typeof a.ficha !== 'object' || Number(a.ficha.speciesId) <= 0) return false;
      if (aba ? (a.estado && a.estado !== 'aberto') : a.estado !== 'aberto') return false;
      if (!(Number(a.preco) > 0)) return false;
      if (a.moeda !== 'orb' && a.moeda !== 'gold') return false;
      if (nickNorm && a.vendedor && normalizarTexto(a.vendedor) === nickNorm) return false;
      return true;
    });
  }

  // Tabela oficial de efetividade do PokeIdle (shared__tipo-efetividade.mjs)
  const DIAGONAL_DE_TIPOS = {
    FIRE: 0.5, WATER: 0.5, ELECTRIC: 0.5, GRASS: 0.5, ICE: 0.5,
    POISON: 0.5, PSYCHIC: 0.5, DARK: 0.5, STEEL: 0.5, GHOST: 2, DRAGON: 2,
  };
  const TABELA_TIPOS = {
    NORMAL: { ROCK: 0.5, STEEL: 0.5, GHOST: 0 },
    FIRE: { WATER: 0.5, GRASS: 2, ICE: 2, BUG: 2, ROCK: 0.5, DRAGON: 0.5, STEEL: 2 },
    WATER: { FIRE: 2, GRASS: 0.5, GROUND: 2, ROCK: 2, DRAGON: 0.5 },
    ELECTRIC: { WATER: 2, GRASS: 0.5, GROUND: 0, FLYING: 2, DRAGON: 0.5 },
    GRASS: { FIRE: 0.5, WATER: 2, POISON: 0.5, GROUND: 2, FLYING: 0.5, BUG: 0.5, ROCK: 2, DRAGON: 0.5, STEEL: 0.5 },
    ICE: { FIRE: 0.5, WATER: 0.5, GRASS: 2, GROUND: 2, FLYING: 2, DRAGON: 2, STEEL: 0.5 },
    FIGHTING: { NORMAL: 2, ICE: 2, POISON: 0.5, FLYING: 0.5, PSYCHIC: 0.5, BUG: 0.5, ROCK: 2, GHOST: 0, DARK: 2, STEEL: 2, FAIRY: 0.5 },
    POISON: { GRASS: 2, GROUND: 0.5, ROCK: 0.5, GHOST: 0.5, STEEL: 0, FAIRY: 2 },
    GROUND: { FIRE: 2, ELECTRIC: 2, GRASS: 0.5, POISON: 2, FLYING: 0, BUG: 0.5, ROCK: 2, STEEL: 2 },
    FLYING: { ELECTRIC: 0.5, GRASS: 2, FIGHTING: 2, BUG: 2, ROCK: 0.5, STEEL: 0.5 },
    PSYCHIC: { FIGHTING: 2, POISON: 2, DARK: 0, STEEL: 0.5 },
    BUG: { FIRE: 0.5, GRASS: 2, FIGHTING: 0.5, POISON: 0.5, FLYING: 0.5, PSYCHIC: 2, GHOST: 0.5, DARK: 2, STEEL: 0.5, FAIRY: 0.5 },
    ROCK: { FIRE: 2, ICE: 2, FIGHTING: 0.5, GROUND: 0.5, FLYING: 2, BUG: 2, STEEL: 0.5 },
    GHOST: { NORMAL: 0, PSYCHIC: 2, DARK: 0.5 },
    DRAGON: { STEEL: 0.5, FAIRY: 0 },
    DARK: { FIGHTING: 0.5, PSYCHIC: 2, GHOST: 2, FAIRY: 0.5 },
    STEEL: { FIRE: 0.5, WATER: 0.5, ELECTRIC: 0.5, ICE: 2, ROCK: 2, FAIRY: 2 },
    FAIRY: { FIRE: 0.5, FIGHTING: 2, POISON: 0.5, DRAGON: 2, DARK: 2, STEEL: 0.5 },
  };

  function multTipo(atq, def) {
    const a = String(atq || '').toUpperCase();
    const d = String(def || '').toUpperCase();
    if (!a || !d) return 1;
    if (d === a) return DIAGONAL_DE_TIPOS[a] ?? 1;
    const val = TABELA_TIPOS[a]?.[d];
    return val !== undefined ? val : 1;
  }

  function efetividadeTipo(atq, def1, def2) {
    let v = multTipo(atq, def1);
    if (def2 && def2 !== def1) v *= multTipo(atq, def2);
    return v;
  }

  function parseNumPt(s) {
    const cleaned = String(s || '').replace(/\s+/g, '').replace(/,/g, (m, idx, full) => {
      // "1,318" (milhar) vs "1,045" (decimal): em fichas do PokeIdle Nv/HP usam vírgula de milhar e ponto decimal
      return /\d,\d{3}$/.test(full) && !full.includes('.') ? '' : '.';
    });
    return Number(cleaned);
  }

  function parseFichaTexto(texto, pokedexMap) {
    const raw = String(texto || '').trim();
    if (!raw) return null;

    let speciesId = 0;
    const idMatch = raw.match(/\(#(\d+)\)/) || raw.match(/Esp[ée]cie:\s*#?(\d+)/i);
    if (idMatch) speciesId = Number(idMatch[1]);

    let nome = '';
    const espLine = raw.match(/Esp[ée]cie:\s*([^\(#\r\n]+)/i) || raw.match(/^#\s*([^\n—\-]+)/m);
    if (espLine) nome = espLine[1].trim();

    if ((!speciesId || !pokedexMap?.[speciesId]) && pokedexMap && nome) {
      const nNorm = normalizarTexto(nome);
      const found = Object.values(pokedexMap).find((e) => normalizarTexto(e.name) === nNorm);
      if (found) speciesId = found.id;
    }
    const esp = pokedexMap?.[speciesId] || null;
    if (!esp && !speciesId) return null;

    const lvMatch = raw.match(/N[íi]vel:\s*([\d.,]+)/i) || raw.match(/\bNv\.?\s*([\d.,]+)/i);
    const level = lvMatch ? Math.max(1, Math.round(Number(lvMatch[1].replace(/[.,](?=\d{3}\b)/g, '').replace(',', '.')) || 1)) : 1000;

    const potMatch = raw.match(/Pot[êe]ncia:\s*P?([1-5])/i) || raw.match(/\bP([1-5])\b/);
    const potencia = potMatch ? Number(potMatch[1]) : 1;

    const qualMatch = raw.match(/Qualidade:\s*([0-9]+[.,][0-9]+)/i);
    const quality = qualMatch ? Math.max(0.8, Math.min(1.8, Number(qualMatch[1].replace(',', '.')) || 1)) : 1;

    const shiny = /Shiny:\s*(sim|yes|true|✨)|✨/i.test(raw);
    const notaMatch = raw.match(/Nota da Calculadora:\s*([0-9]+[.,][0-9]+)/i);
    const nota = notaMatch ? Number(notaMatch[1].replace(',', '.')) : null;
    const tmAoe = /TM AoE:\s*(sim|yes|true)/i.test(raw);
    const zMatch = raw.match(/Z-Move:\s*([^\r\n(]+)/i);
    const tmElemental = zMatch && !/nenhum|sem|none/i.test(zMatch[1]) ? zMatch[1].trim() : null;

    const ivs = { hp: 16, atk: 16, def: 16, spAtk: 16, spDef: 16, speed: 16 };
    const refino = { hp: 0, atk: 0, def: 0, spAtk: 0, spDef: 0, speed: 0 };
    let temRefino = false;

    const linhas = raw.split(/\r?\n/);
    let idxRefino = -1;
    let idxIv = -1;
    let idxAtual = -1;

    for (const linha of linhas) {
      if (!linha.trim().startsWith('|')) continue;
      const cells = linha.split('|').slice(1, -1).map((c) => c.trim());
      if (cells.length < 3) continue;

      // Cabeçalho da tabela de stats (detecta dinamicamente se existe coluna Refino antes de IV)
      if (/^stat$/i.test(cells[0]) || cells.some((c) => /^iv\b/i.test(c))) {
        idxRefino = cells.findIndex((c) => /refin/i.test(c));
        idxIv = cells.findIndex((c) => /^iv\b/i.test(c));
        idxAtual = cells.findIndex((c) => /atual|current/i.test(c));
        continue;
      }
      if (/^-+$/.test(cells[0])) continue;

      const statRaw = cells[0].toUpperCase().replace(/\s+/g, '');
      const statKey = statRaw === 'HP' ? 'hp'
        : statRaw === 'ATK' ? 'atk'
          : statRaw === 'DEF' ? 'def'
            : statRaw === 'SP.ATK' || statRaw === 'SPATK' ? 'spAtk'
              : statRaw === 'SP.DEF' || statRaw === 'SPDEF' ? 'spDef'
                : statRaw === 'SPD' ? 'speed'
                  : null;
      if (!statKey) continue;

      const parseNumCel = (txt) => Number(String(txt || '').replace(/^\+/, '').replace(/,/g, ''));

      // Se detectamos pelo cabeçalho os índices exatos, usa direto; caso contrário infere pelo total de colunas
      const colRef = idxRefino >= 0 ? idxRefino : (cells.length >= 5 ? 2 : -1);
      const colIv = idxIv >= 0 ? idxIv : (colRef >= 0 ? 3 : 2);

      if (colRef >= 0 && cells[colRef] !== undefined) {
        const rv = parseNumCel(cells[colRef]);
        if (Number.isFinite(rv) && rv > 0) {
          refino[statKey] = rv;
          temRefino = true;
        }
      }
      if (colIv >= 0 && colIv < cells.length && colIv !== idxAtual) {
        const ivVal = parseNumCel(cells[colIv]);
        if (Number.isFinite(ivVal) && ivVal >= 1 && ivVal <= 32) {
          ivs[statKey] = Math.round(ivVal);
        }
      }
    }

    return {
      speciesId: esp ? esp.id : speciesId,
      nome: esp ? esp.name : nome,
      level,
      potencia,
      quality,
      shiny,
      nota,
      tmElemental,
      tmAoe,
      ivs,
      refino: temRefino ? refino : null,
    };
  }

  const PERFIL_TIME_PADRAO = {
    nick: 'sucodesaco',
    posicao: 601,
    winratePct: 51.6,
    meleeCount: 4,
    objetivo: 'Mega Meta (Ttar / Zard Y / Blast) com Z-Move/AoE para Top 500',
    blastoisePwr1500: 38630,
    timeResumo: 'Shiny Whiscash 1🗡️ | Shiny Infernape 1🗡️ | Shiny Abomasnow 1🗡️ | Shiny Clefable 1🗡️ | Shiny Magnezone 4🏹',
    counters: ['Mega Charizard X (27.0% WR)', 'Mega Charizard Y (36.2% WR)', 'Mega Blastoise (39.7% WR)'],
    tiposJaNoTime: ['WATER', 'GROUND', 'FIRE', 'FIGHTING', 'GRASS', 'ICE', 'FAIRY', 'ELECTRIC', 'STEEL'],
  };

  function analisarParaTime(resumoOuPk, perfilArg, pokedexMap) {
    const perfil = { ...PERFIL_TIME_PADRAO, ...(perfilArg || {}) };
    const resumo = resumoOuPk && resumoOuPk.pwr1500 !== undefined
      ? resumoOuPk
      : resumoFicha(resumoOuPk, pokedexMap);
    const espAtual = pokedexMap?.[resumo.speciesId] || null;
    if (!espAtual) {
      return {
        notaEncaixe: '?',
        veredito: 'Espécie desconhecida',
        pros: [],
        contras: ['Espécie não encontrada na Pokédex local.'],
        pwr1500Final: resumo.pwr1500,
        pwr1500IdealIvs: resumo.pwr1500,
        perdaIvsPct: 0,
      };
    }

    const finalId = Array.isArray(espAtual.evoFinais) && espAtual.evoFinais.length
      ? espAtual.evoFinais[0]
      : espAtual.id;
    const espFinal = pokedexMap?.[finalId] || espAtual;
    const megaId = Array.isArray(espFinal.megaIds) && espFinal.megaIds.length ? espFinal.megaIds[0] : null;
    const espMega = megaId ? pokedexMap?.[megaId] : null;

    const pkBase = {
      speciesId: espFinal.id,
      level: 1500,
      potencia: resumo.potencia,
      quality: resumo.quality,
      shiny: resumo.shiny,
      tmElemental: resumo.tmElemental,
      ivs: resumo.ivs,
      refino: resumo.refino || null,
    };
    const pwr1500Final = calcularPoderPvp(pkBase, espFinal, 1500);
    const st1500Final = calcularStatsNoNivel(pkBase, espFinal, 1500);
    const pwr1500Mega = espMega ? calcularPoderPvp({ ...pkBase, speciesId: espMega.id }, espMega, 1500) : null;

    const move = espFinal.bestMove || { category: 'PHYSICAL', type: espFinal.t1 };
    const statOfensivo = move.category === 'SPECIAL' ? 'spAtk' : 'atk';
    const rotuloStatOfensivo = move.category === 'SPECIAL' ? 'SP.ATK' : 'ATK';
    const ivOfensivo = resumo.ivs[statOfensivo];
    const ivsIdeais = {
      ...resumo.ivs,
      [statOfensivo]: 31,
      def: Math.max(resumo.ivs.def, 20),
      spDef: Math.max(resumo.ivs.spDef, 20),
    };
    const pwr1500IdealIvs = calcularPoderPvp({ ...pkBase, ivs: ivsIdeais }, espFinal, 1500);
    const perdaIvsPct = pwr1500IdealIvs > 0
      ? Math.max(0, Number((((pwr1500IdealIvs - pwr1500Final) / pwr1500IdealIvs) * 100).toFixed(1)))
      : 0;

    const pros = [];
    const contras = [];
    let score = 50;

    // 1. Alcance PvP (destacando quando a pré-evolução é Ranged mas a evolução vira Melee!)
    if (espFinal.alc >= 3) {
      pros.push(`Alcance ${espFinal.alc}🏹 (seguro atrás dos melees)`);
      score += 20;
    } else if (espFinal.alc === 2) {
      pros.push('Alcance 2🏹 (médio alcance)');
      score += 10;
    } else if (espAtual.id !== espFinal.id && espAtual.alc >= 2) {
      contras.push(`${espAtual.name} é ${espAtual.alc}🏹, mas ao evoluir p/ ${espFinal.name} vira 1🗡️ Melee (ficariam ${perfil.meleeCount + 1}/5 melees)`);
      score -= 35;
    } else {
      contras.push(`Melee (1🗡️): com ${perfil.meleeCount} melees já no time, deixa o time todo na linha de frente`);
      score -= 35;
    }

    // 2. Poder PvP vs Blastoise atual
    const refPwr = Number(perfil.blastoisePwr1500) || 38630;
    if (pwr1500Final >= refPwr * 2) {
      pros.push(`PvP Nv 1.500 = ${pwr1500Final.toLocaleString('pt-BR')} (${(pwr1500Final / refPwr).toFixed(1)}× o Blastoise atual)`);
      score += 18;
    } else if (pwr1500Final >= refPwr) {
      pros.push(`PvP Nv 1.500 = ${pwr1500Final.toLocaleString('pt-BR')} (acima do Blastoise atual)`);
      score += 8;
    } else {
      contras.push(`PvP Nv 1.500 = ${pwr1500Final.toLocaleString('pt-BR')} (abaixo do Blastoise atual ${refPwr.toLocaleString('pt-BR')})`);
      score -= 22;
    }

    // 3. Alinhamento IV x Categoria do Golpe + Defesas
    if (ivOfensivo < 10) {
      contras.push(`${rotuloStatOfensivo} IV ${ivOfensivo} em golpe ${move.category} (perde ${perdaIvsPct}% vs IV ideal)`);
      score -= 24;
    } else if (ivOfensivo >= 22) {
      pros.push(`${rotuloStatOfensivo} IV ${ivOfensivo} ótimo para golpe ${move.category}`);
      score += 10;
    }

    if ((espFinal.spDef <= 55 && resumo.ivs.spDef < 12) || resumo.ivs.spDef <= 5) {
      contras.push(`SP.DEF frágil (${st1500Final.spDef} no Nv 1.500, base ${espFinal.spDef} + IV ${resumo.ivs.spDef})`);
      score -= 16;
    }
    if ((espFinal.def <= 65 && resumo.ivs.def < 10) || resumo.ivs.def <= 5) {
      contras.push(`DEF baixa (${st1500Final.def} no Nv 1.500, IV ${resumo.ivs.def})`);
      score -= 12;
    }

    // 4. Matchup específico contra Charizard / Mega Zard X / Garchomp (Tracker!)
    const hitZardY = Math.max(
      efetividadeTipo(move.type, 'FIRE', 'FLYING'),
      efetividadeTipo(espFinal.t1, 'FIRE', 'FLYING'),
      espFinal.t2 ? efetividadeTipo(espFinal.t2, 'FIRE', 'FLYING') : 0,
    );
    const hitZardX = Math.max(
      efetividadeTipo(move.type, 'FIRE', 'DRAGON'),
      efetividadeTipo(espFinal.t1, 'FIRE', 'DRAGON'),
      espFinal.t2 ? efetividadeTipo(espFinal.t2, 'FIRE', 'DRAGON') : 0,
    );
    const takeFire = efetividadeTipo('FIRE', espFinal.t1, espFinal.t2);

    if (hitZardY >= 2 && hitZardX >= 2) {
      pros.push(`Forte contra os 2 Charizards (${hitZardY}× no Zard/Y e ${hitZardX}× no Mega Zard X!)`);
      score += 18;
    } else if (hitZardY >= 2 && hitZardX < 1) {
      contras.push(`Bate ${hitZardY}× no Charizard/Y, mas Mega Charizard X resiste (${hitZardX}×)`);
      score -= 8;
    }
    if (takeFire <= 0.5) {
      pros.push(`Resiste Fogo (${takeFire}×)`);
      score += 6;
    } else if (takeFire >= 2) {
      contras.push(`Toma ${takeFire}× de Fogo`);
      score -= 18;
    } else if ((espFinal.t1 === 'WATER' && espFinal.t2 === 'ICE') || (espFinal.t1 === 'ICE' && espFinal.t2 === 'WATER')) {
      contras.push('ICE anula resistência a Fogo (toma 1× neutro) e já tem Abomasnow ICE');
      score -= 14;
    }

    // 5. Passiva & Qualidade/Potência
    if (espFinal.pasNome) {
      pros.push(`Passiva: ${espFinal.pasNome}`);
      score += 8;
    } else {
      contras.push('Sem passiva PvP');
    }
    if (resumo.shiny) score += 8;
    if (resumo.potencia >= 4) score += 8;
    const limitePrecoAltoOrb = resumo.shiny ? 2500 : 700;
    if (resumo.moeda === 'orb' && resumo.preco >= limitePrecoAltoOrb && score < 65) {
      contras.push(`Preço alto (${resumo.preco} 💎) para os pontos fracos acima`);
      score -= 10;
    }

    const notaEncaixe = score >= 80 ? 'S' : score >= 65 ? 'A' : score >= 45 ? 'B' : score >= 25 ? 'C' : 'D';
    const veredito = score >= 65
      ? 'Bom encaixe para o time!'
      : score >= 45
        ? 'Aceitável só se estiver barato'
        : 'Não encaixa bem no seu time';

    return {
      espAtual,
      espFinal,
      espMega,
      pwr1500Final,
      pwr1500Mega,
      pwr1500IdealIvs,
      perdaIvsPct,
      notaEncaixe,
      score,
      veredito,
      pros,
      contras,
    };
  }

  function gerarPromptEnxuto(resumo, analise, perfilArg, pokedexMap) {
    const perfil = { ...PERFIL_TIME_PADRAO, ...(perfilArg || {}) };
    const a = analise || analisarParaTime(resumo, perfil, pokedexMap);
    const esp = a.espAtual || pokedexMap?.[resumo.speciesId];
    const espF = a.espFinal || esp;
    const precoTxt = resumo.preco > 0
      ? (resumo.moeda === 'orb' ? `💎${resumo.preco}` : `🪙${resumo.preco}`)
      : 'sem preço';
    const evoTxt = espF && esp && espF.id !== esp.id ? `->${espF.name}(${espF.alc}🏹)` : `(${espF?.alc ?? resumo.alc}🏹)`;
    const megaTxt = a.espMega ? `|M:${a.espMega.name}(${a.espMega.alc}🏹,${a.pwr1500Mega})` : '';
    const passTxt = espF?.pasNome || 's/pas';
    const golpeTxt = espF?.bestMove ? `${espF.bestMove.category === 'SPECIAL' ? 'SpA' : 'ATK'}/${espF.bestMove.type}` : '?';
    const alertasTxt = a.contras.length ? a.contras.slice(0, 2).join('; ').slice(0, 110) : 'ok';
    const timeShort = String(perfil.timeResumo || '')
      .replace(/Shiny /g, '✨')
      .replace(/\s*\([^)]+\)/g, '');

    return [
      `Avalie PokeIdle (curto: Compro/Passo+pq):`,
      `TIME(${perfil.nick}#${perfil.posicao},vs ${perfil.counters.join('/')}): ${timeShort} | Meta:${perfil.objetivo}`,
      `CAND:${resumo.nome}${evoTxt} ${resumo.shiny ? '✨' : ''}P${resumo.potencia} Q${resumo.quality.toFixed(2)} Nv${resumo.level} ${precoTxt} ${passTxt} ${golpeTxt}${megaTxt}`,
      `IV(${resumo.ivSum}):${resumo.ivs.hp}/${resumo.ivs.atk}/${resumo.ivs.def}/${resumo.ivs.spAtk}/${resumo.ivs.spDef}/${resumo.ivs.speed} PvP1500=${a.pwr1500Final}(ideal=${a.pwr1500IdealIvs},Blast=${perfil.blastoisePwr1500})`,
      `REGRAS: Stat=(base+2IV)*(nv/100)*Q^exp*pot*shiny; Nv>150^0.45; SpA/ATK=golpe.`,
      `LOCAL(${a.notaEncaixe}): ${alertasTxt}`,
    ].join('\n');
  }

  const PRESETS_PADRAO = [
    {
      id: 'preset-lista-pvp-alvos',
      nome: 'Lista PvP Prioritária ✨ (Ttar · Zard Y · Blast · Meganium)',
      ativa: true,
      especies: 'mega tyranitar, mega charizard y, mega blastoise, mega meganium',
      apenasShiny: true,
      apenasMega: true,
      apenasZMove: false,
      apenasAoe: false,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 1,
      potMin: 1,
      qualMin: 1.1,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 21000,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-radar-mega-meta',
      nome: 'Mega Meta S+/S/A ✨ (Ttar · Zard Y · Blast · Meganium)',
      ativa: true,
      especies: 'mega tyranitar, mega charizard y, mega blastoise, mega meganium, mega swampert, mega garchomp, mega gyarados, mega dragonite, mega venusaur',
      apenasShiny: true,
      apenasMega: true,
      apenasZMove: false,
      apenasAoe: false,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 1,
      potMin: 1,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 15000,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-radar-zmove-aoe',
      nome: 'Carry Shiny c/ ⚡ Z-Move (<= 16.000 💎)',
      ativa: true,
      especies: '',
      apenasShiny: true,
      apenasMega: false,
      apenasZMove: true,
      apenasAoe: false,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 1,
      potMin: 1,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 16000,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-ranged-anti-zard',
      nome: 'Backline 3🏹+ ✨ Shiny (Top 500)',
      ativa: true,
      especies: 'omastar, omanyte, clawitzer, clauncher, gorebyss, clamperl, starmie, staryu, slowking, golduck, psyduck, wash rotom, pelipper, jynx, smoochum, psy jynx, porygon-z, porygon, porygon2, alakazam, kadabra, abra, ampharos, mareep, manectric, electrike, gengar, haunter, gastly, houndoom, houndour',
      apenasShiny: true,
      apenasMega: false,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 2,
      potMin: 1,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 4000,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-ranged-p4p5',
      nome: 'Backline 3🏹+ P4/P5 (Troca Blastoise)',
      ativa: true,
      especies: 'omastar, omanyte, clawitzer, clauncher, gorebyss, clamperl, starmie, staryu, slowking, golduck, psyduck, wash rotom, jynx, smoochum, psy jynx, porygon-z, porygon, porygon2, alakazam, kadabra, abra, gengar, haunter, gastly, houndoom, manectric',
      apenasShiny: false,
      apenasMega: false,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 2,
      potMin: 4,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 1800,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-mega-top500',
      nome: 'Mega Pronto Top 500 (<= 3.000 💎)',
      ativa: true,
      especies: 'mega venusaur, mega blastoise, mega alakazam, mega charizard y, mega ampharos, mega gengar, mega houndoom, mega steelix, mega tyranitar, mega garchomp, mega scizor, mega aggron, mega gyarados, mega salamence',
      apenasShiny: false,
      apenasMega: true,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 1,
      potMin: 2,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 3000,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-tank-passiva',
      nome: 'Tank / Passiva PvP (Troca Wormadam)',
      ativa: true,
      especies: 'bastiodon, golem, omastar, clawitzer, gorebyss, psy jynx, jynx, slowking, golduck, whiscash, revavroom, vileplume',
      apenasShiny: false,
      apenasMega: false,
      apenasComPassiva: true,
      semOutland: false,
      alcMin: 1,
      potMin: 4,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 2500,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-pechincha-shiny',
      nome: 'Snipe Shiny Abaixo do Piso (<= 850 💎)',
      ativa: true,
      especies: '',
      apenasShiny: true,
      apenasMega: false,
      apenasComPassiva: false,
      semOutland: true,
      alcMin: 1,
      potMin: 1,
      qualMin: 0,
      nvMax: 0,
      moeda: 'orb',
      precoMaxOrb: 850,
      precoMaxGold: 0,
      buscaServidor: '',
      ordemServidor: 'baratos',
    },
    {
      id: 'preset-outland-conta2',
      nome: 'Outland P4/P5 (<= 500 💎 / 350M 🪙)',
      ativa: false,
      especies: 'rhyperior, rhydon, kingler, gyarados, golem',
      apenasShiny: false,
      apenasMega: false,
      apenasComPassiva: false,
      semOutland: false,
      alcMin: 1,
      potMin: 4,
      qualMin: 1.2,
      nvMax: 1526,
      moeda: 'todas',
      precoMaxOrb: 500,
      precoMaxGold: 350000000,
      buscaServidor: 'rhyperior',
      ordemServidor: 'baratos',
    },
  ];

  return {
    nivelPvp,
    calcularStatsNoNivel,
    calcularPoderPvp,
    calcularAtkOutland,
    resumoFicha,
    compararFichas,
    efetividadeTipo,
    parseFichaTexto,
    analisarParaTime,
    gerarPromptEnxuto,
    PERFIL_TIME_PADRAO,
    anuncioBateRegra,
    avaliarAnuncio,
    filtrarLinhasMercadoAbertas,
    PRESETS_PADRAO,
  };
}));
