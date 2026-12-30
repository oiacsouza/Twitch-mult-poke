'use strict';

/**
 * Monitor Passivo de Sessão & Farm Real (100% Fora do Jogo — Zero Injeção)
 *
 * - Lê APENAS os arquivos locais do Chromium no disco (`Partitions/<nome>/Local Storage/leveldb/*.log`)
 *   que o próprio PokeIdle grava nativamente a cada ~15–30s (`sessao-hunt:<nick>`).
 * - ZERO preload, ZERO extensão, ZERO executeJavaScript, ZERO webRequest na aba do jogo.
 * - Também faz a migração automática e segura de sessões logadas das partições legadas
 *   (`pokeidle-principal`, `pokeidle-conta2..4`) para `pokeidle-c1..c4` quando `pokeidle-c1..c4`
 *   estiverem vazias/deslogadas (caso exato da atualização do Mini-PC).
 */

const fs = require('fs');
const path = require('path');

const LEGACY_PARTITION_CANDIDATES = {
  c1: ['pokeidle-principal', 'persist_c1', 'c1', 'conta1'],
  c2: ['pokeidle-conta2', 'persist_c2', 'c2', 'conta2'],
  c3: ['pokeidle-conta3', 'persist_c3', 'c3', 'conta3'],
  c4: ['pokeidle-conta4', 'persist_c4', 'c4', 'conta4'],
};

const STORAGE_DIRS_TO_MIGRATE = [
  'Local Storage',
  'Network',
  'IndexedDB',
  'Session Storage',
];

const STORAGE_FILES_TO_MIGRATE = [
  'Cookies',
  'Cookies-journal',
  'Preferences',
];

/**
 * Extrai o último objeto JSON balanceado `{...}` logo após `sessao-hunt:<nick>` em um buffer Latin1.
 */
function extrairUltimaSessaoHuntDeTexto(rawLatin1) {
  if (!rawLatin1 || typeof rawLatin1 !== 'string') return null;
  const marker = 'sessao-hunt:';
  let searchEnd = rawLatin1.length;

  while (searchEnd > 0) {
    const idx = rawLatin1.lastIndexOf(marker, searchEnd - 1);
    if (idx < 0) break;
    searchEnd = idx;

    const after = rawLatin1.slice(idx + marker.length, idx + marker.length + 1400);
    const nickMatch = after.match(/^([a-zA-Z0-9_.-]{2,28})/);
    if (!nickMatch) continue;
    const nick = nickMatch[1];

    const braceStart = after.indexOf('{', nick.length);
    if (braceStart < 0 || braceStart > nick.length + 24) continue;

    let depth = 0;
    let inStr = false;
    let esc = false;
    let braceEnd = -1;
    for (let i = braceStart; i < after.length; i++) {
      const ch = after[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        inStr = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          braceEnd = i;
          break;
        }
      }
    }

    if (braceEnd > braceStart) {
      const jsonStr = after.slice(braceStart, braceEnd + 1);
      try {
        const parsed = JSON.parse(jsonStr);
        if (parsed && typeof parsed === 'object' && ('abates' in parsed || 'xpTreinador' in parsed || 'ms' in parsed)) {
          return {
            nick,
            xpTreinador: Number(parsed.xpTreinador) || 0,
            xpPokemon: Number(parsed.xpPokemon) || 0,
            gold: Number(parsed.gold) || 0,
            abates: Number(parsed.abates) || 0,
            capturas: Number(parsed.capturas) || 0,
            shiniesVistos: Number(parsed.shiniesVistos) || 0,
            shinies: Number(parsed.shinies) || 0,
            bossTokens: Number(parsed.bossTokens) || 0,
            fragChave: Number(parsed.fragChave) || 0,
            fragShiny: Number(parsed.fragShiny) || 0,
            fragBicicleta: Number(parsed.fragBicicleta) || 0,
            ossoSacrificio: Number(parsed.ossoSacrificio) || 0,
            fragMega: Number(parsed.fragMega) || 0,
            fragMegaShiny: Number(parsed.fragMegaShiny) || 0,
            tmPeca: Number(parsed.tmPeca) || 0,
            tmPecaAoe: Number(parsed.tmPecaAoe) || 0,
            ticketMistico: Number(parsed.ticketMistico) || 0,
            ticketSafari: Number(parsed.ticketSafari) || 0,
            fragOvoShiny: Number(parsed.fragOvoShiny) || 0,
            ms: Number(parsed.ms) || 0,
          };
        }
      } catch {}
    }
  }
  return null;
}

/**
 * Verifica no disco se um diretório de partição possui login/sessão salva do PokeIdle.
 */
function inspecionarSessaoDiscoPokeIdle(partitionDir) {
  const result = {
    exists: false,
    hasLogin: false,
    nick: '',
    latestLogMtimeMs: 0,
    latestLogSize: 0,
    hunt: null,
  };
  if (!partitionDir || !fs.existsSync(partitionDir)) return result;
  result.exists = true;

  // 1) Checa Local Storage/leveldb
  const ldbDir = path.join(partitionDir, 'Local Storage', 'leveldb');
  if (fs.existsSync(ldbDir)) {
    let entries = [];
    try { entries = fs.readdirSync(ldbDir); } catch {}
    const logFiles = entries.filter((f) => /\.log$/i.test(f)).sort();
    const ldbFiles = entries.filter((f) => /\.ldb$/i.test(f)).sort();

    // Lê os .log (WAL descomprimido — onde ficam os dados vivos mais recentes)
    for (const f of logFiles) {
      const full = path.join(ldbDir, f);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs >= result.latestLogMtimeMs) {
          result.latestLogMtimeMs = st.mtimeMs;
          result.latestLogSize = st.size;
        }
        if (st.size > 0 && st.size <= 8 * 1024 * 1024) {
          const raw = fs.readFileSync(full).toString('latin1');
          if (raw.includes('pokeidle.io')) {
            if (raw.includes('sessao-hunt:') || raw.includes('capturas-hist:') || /"token"\s*:\s*"[A-Za-z0-9._-]{12,}"/.test(raw)) {
              result.hasLogin = true;
            }
          }
          const hunt = extrairUltimaSessaoHuntDeTexto(raw);
          if (hunt) {
            result.hasLogin = true;
            result.nick = hunt.nick;
            result.hunt = hunt;
          }
        }
      } catch {}
    }

    // Se o .log acabou de rotacionar para .ldb e ainda não tem entrada nova no .log, confirma login pelos .ldb
    if (!result.hasLogin || !result.nick) {
      for (let i = ldbFiles.length - 1; i >= 0; i--) {
        const full = path.join(ldbDir, ldbFiles[i]);
        try {
          const st = fs.statSync(full);
          if (st.size <= 0 || st.size > 8 * 1024 * 1024) continue;
          const raw = fs.readFileSync(full).toString('latin1');
          if (raw.includes('pokeidle.io') && (raw.includes('sessao-hunt:') || raw.includes('capturas-hist:'))) {
            result.hasLogin = true;
            if (!result.nick) {
              const m = raw.match(/(?:sessao-hunt|capturas-hist):([a-zA-Z0-9_.-]{2,28})/);
              if (m) result.nick = m[1];
            }
            break;
          }
        } catch {}
      }
    }
  }

  // 2) Fallback: verifica cookie pk_ap no SQLite caso não esteja aberto/travado
  if (!result.hasLogin) {
    for (const rel of [path.join('Network', 'Cookies'), 'Cookies']) {
      const cf = path.join(partitionDir, rel);
      if (!fs.existsSync(cf)) continue;
      try {
        const raw = fs.readFileSync(cf).toString('latin1');
        if (raw.includes('pokeidle.io') && raw.includes('pk_ap')) {
          result.hasLogin = true;
          break;
        }
      } catch {}
    }
  }

  return result;
}

/**
 * Migra automaticamente sessões logadas de `pokeidle-principal` / `pokeidle-conta2..4`
 * para `pokeidle-c1..c4` ANTES do Electron abrir as partições, somente quando a partição
 * destino ainda não possuir login salvo do PokeIdle.
 */
function migrarSessoesLegadasPokeIdle({ userDataDir, extraUserDataDirs = [], slots = ['c1', 'c2', 'c3', 'c4'] }) {
  const migrated = [];
  if (!userDataDir) return migrated;
  const targetPartitionsRoot = path.join(userDataDir, 'Partitions');
  const searchRoots = [
    targetPartitionsRoot,
    ...extraUserDataDirs.filter(Boolean).map((d) => path.join(d, 'Partitions')),
  ];

  for (const slotId of slots) {
    const targetName = `pokeidle-${slotId}`;
    const targetDir = path.join(targetPartitionsRoot, targetName);
    const targetInfo = inspecionarSessaoDiscoPokeIdle(targetDir);
    if (targetInfo.hasLogin) continue; // Já está logada, nunca sobrescreve!

    const candidates = LEGACY_PARTITION_CANDIDATES[slotId] || [];
    let bestLegacyDir = null;
    let bestLegacyNick = '';

    for (const root of searchRoots) {
      if (!fs.existsSync(root)) continue;
      // Também permite migrar pokeidle-cN de outro perfil (ex.: ~/.config/Electron -> ~/.config/pokeidle-hub-mini)
      const namesToCheck = root === targetPartitionsRoot ? candidates : [targetName, ...candidates];
      for (const candName of namesToCheck) {
        const candDir = path.join(root, candName);
        if (path.resolve(candDir) === path.resolve(targetDir)) continue;
        const info = inspecionarSessaoDiscoPokeIdle(candDir);
        if (info.hasLogin) {
          bestLegacyDir = candDir;
          bestLegacyNick = info.nick || '';
          break;
        }
      }
      if (bestLegacyDir) break;
    }

    if (!bestLegacyDir) continue;

    try {
      fs.mkdirSync(targetDir, { recursive: true });
      for (const subDir of STORAGE_DIRS_TO_MIGRATE) {
        const src = path.join(bestLegacyDir, subDir);
        const dst = path.join(targetDir, subDir);
        if (!fs.existsSync(src)) continue;
        // Remove destino vazio antes de copiar LevelDB para não corromper MANIFEST/CURRENT!
        fs.rmSync(dst, { recursive: true, force: true });
        fs.cpSync(src, dst, { recursive: true });
      }
      for (const fileName of STORAGE_FILES_TO_MIGRATE) {
        const src = path.join(bestLegacyDir, fileName);
        const dst = path.join(targetDir, fileName);
        if (!fs.existsSync(src)) continue;
        fs.rmSync(dst, { force: true });
        fs.cpSync(src, dst);
      }
      migrated.push({ slotId, from: bestLegacyDir, to: targetDir, nick: bestLegacyNick });
    } catch (err) {
      console.error(`[PokéDeck] Falha ao migrar sessão de ${slotId} (${bestLegacyDir}):`, err?.message || err);
    }
  }

  return migrated;
}

/**
 * Gerenciador em memória do progresso real observado por conta (0 contato com a aba).
 */
class PassiveFarmMonitor {
  constructor({ userDataDir }) {
    this.userDataDir = userDataDir;
    this.byAccount = new Map();
  }

  resetForConnect(accountId, nowMs = Date.now()) {
    const partDir = path.join(this.userDataDir, 'Partitions', `pokeidle-${accountId}`);
    const snap = inspecionarSessaoDiscoPokeIdle(partDir);
    this.byAccount.set(accountId, {
      connectedAt: nowMs,
      hasSavedLogin: snap.hasLogin,
      cookieAuthOk: null,
      nick: snap.nick || '',
      lastWalMtimeMs: snap.latestLogMtimeMs || 0,
      lastWalSize: snap.latestLogSize || 0,
      baselineHunt: snap.hunt ? { ...snap.hunt } : null,
      lastHunt: snap.hunt ? { ...snap.hunt } : null,
      firstProgressHunt: null,
      firstProgressAt: 0,
      lastProgressAt: 0,
      sessionKillsDelta: 0,
      sessionXpDelta: 0,
      sessionGoldDelta: 0,
      xpPerHour: 0,
      killsPerMin: 0,
      autoHealReloadAt: 0,
    });
  }

  setCookieAuth(accountId, hasAuthCookie) {
    const st = this.byAccount.get(accountId);
    if (st && typeof hasAuthCookie === 'boolean') {
      st.cookieAuthOk = hasAuthCookie;
      if (hasAuthCookie) st.hasSavedLogin = true;
    }
  }

  pollAccount(account, nowMs = Date.now()) {
    const id = account.id;
    if (!account.connected) {
      const partDir = path.join(this.userDataDir, 'Partitions', `pokeidle-${id}`);
      const prev = this.byAccount.get(id);
      if (!prev) {
        const disk = inspecionarSessaoDiscoPokeIdle(partDir);
        this.byAccount.set(id, {
          connectedAt: 0,
          hasSavedLogin: disk.hasLogin,
          cookieAuthOk: null,
          nick: disk.nick || '',
          lastWalMtimeMs: disk.latestLogMtimeMs,
          lastWalSize: disk.latestLogSize,
          baselineHunt: disk.hunt,
          lastHunt: disk.hunt,
          firstProgressHunt: null,
          firstProgressAt: 0,
          lastProgressAt: 0,
          sessionKillsDelta: 0,
          sessionXpDelta: 0,
          sessionGoldDelta: 0,
          xpPerHour: 0,
          killsPerMin: 0,
          autoHealReloadAt: 0,
        });
      }
      return this.buildStatus(account, nowMs);
    }

    if (!this.byAccount.has(id) || !this.byAccount.get(id).connectedAt) {
      this.resetForConnect(id, account.connectedAt || nowMs);
    }

    const st = this.byAccount.get(id);
    const partDir = path.join(this.userDataDir, 'Partitions', `pokeidle-${id}`);
    const ldbDir = path.join(partDir, 'Local Storage', 'leveldb');

    // Checa mtime/size do .log antes de reler o arquivo (custo ~0 de CPU/IO!)
    let needRead = false;
    if (fs.existsSync(ldbDir)) {
      try {
        for (const f of fs.readdirSync(ldbDir)) {
          if (!/\.log$/i.test(f)) continue;
          const fst = fs.statSync(path.join(ldbDir, f));
          if (fst.mtimeMs > st.lastWalMtimeMs || fst.size !== st.lastWalSize) {
            needRead = true;
            break;
          }
        }
      } catch {}
    }

    if (needRead) {
      const snap = inspecionarSessaoDiscoPokeIdle(partDir);
      st.lastWalMtimeMs = snap.latestLogMtimeMs;
      st.lastWalSize = snap.latestLogSize;
      if (snap.hasLogin) st.hasSavedLogin = true;
      if (snap.nick) st.nick = snap.nick;

      if (snap.hunt) {
        const prev = st.lastHunt;
        // Detecta progresso real: abates, XP, ouro ou contador ms avançaram (ou resetou sessão nova com abates > 0)
        const progressed = !prev
          ? (snap.hunt.abates > 0 || snap.hunt.xpTreinador > 0)
          : (
            snap.hunt.abates > prev.abates ||
            snap.hunt.xpTreinador > prev.xpTreinador ||
            snap.hunt.xpPokemon > prev.xpPokemon ||
            snap.hunt.ms > prev.ms ||
            (snap.hunt.abates < prev.abates && snap.hunt.abates > 0)
          );

        if (progressed) {
          st.lastProgressAt = nowMs;
          if (!st.firstProgressAt || (prev && snap.hunt.abates < prev.abates)) {
            st.firstProgressAt = nowMs;
            st.firstProgressHunt = { ...snap.hunt };
          } else if (st.firstProgressHunt) {
            const dtHours = (nowMs - st.firstProgressAt) / 3_600_000;
            const dKills = Math.max(0, snap.hunt.abates - st.firstProgressHunt.abates);
            const dXp = Math.max(
              0,
              Math.max(snap.hunt.xpTreinador - st.firstProgressHunt.xpTreinador, snap.hunt.xpPokemon - st.firstProgressHunt.xpPokemon),
            );
            if (dtHours >= 15 / 3600) {
              st.xpPerHour = Math.round(dXp / dtHours);
              st.killsPerMin = Number((dKills / (dtHours * 60)).toFixed(1));
            }
          }

          const base = st.baselineHunt;
          if (base && snap.hunt.abates >= base.abates) {
            st.sessionKillsDelta = snap.hunt.abates - base.abates;
            st.sessionXpDelta = Math.max(snap.hunt.xpTreinador - base.xpTreinador, snap.hunt.xpPokemon - base.xpPokemon);
            st.sessionGoldDelta = Math.max(0, snap.hunt.gold - base.gold);
          } else {
            st.sessionKillsDelta = snap.hunt.abates;
            st.sessionXpDelta = Math.max(snap.hunt.xpTreinador, snap.hunt.xpPokemon);
            st.sessionGoldDelta = snap.hunt.gold;
          }
        }
        st.lastHunt = { ...snap.hunt };
      }
    }

    return this.buildStatus(account, nowMs);
  }

  buildStatus(account, nowMs = Date.now()) {
    const st = this.byAccount.get(account.id) || {};
    const hunt = st.lastHunt || null;
    const outlandDrops = hunt
      ? (hunt.bossTokens + hunt.fragChave + hunt.fragShiny + hunt.fragBicicleta + hunt.ossoSacrificio + hunt.fragMega + hunt.fragMegaShiny + hunt.tmPeca + hunt.tmPecaAoe + hunt.fragOvoShiny)
      : 0;
    const lootSummary = hunt ? {
      bossTokens: hunt.bossTokens || 0,
      fragChave: hunt.fragChave || 0,
      fragShiny: hunt.fragShiny || 0,
      fragBicicleta: hunt.fragBicicleta || 0,
      ossoSacrificio: hunt.ossoSacrificio || 0,
      fragMega: (hunt.fragMega || 0) + (hunt.fragMegaShiny || 0),
      tmPecaAoe: hunt.tmPecaAoe || 0,
      tmPeca: hunt.tmPeca || 0,
      fragOvoShiny: hunt.fragOvoShiny || 0,
    } : null;
    const extra = {
      sessionGoldDelta: st.sessionGoldDelta || 0,
      sessionXpDelta: st.sessionXpDelta || 0,
      capturas: hunt?.capturas || 0,
      everFarmedThisRun: !!st.firstProgressAt,
      loot: lootSummary,
    };

    if (!account.connected) {
      return {
        farmState: 'offline',
        farmConfirmed: false,
        needsLogin: !st.hasSavedLogin,
        nick: st.nick || '',
        lastProgressAt: 0,
        sessionKillsDelta: 0,
        xpPerHour: 0,
        killsPerMin: 0,
        totalKills: hunt?.abates || 0,
        shinies: hunt?.shinies || 0,
        outlandDrops,
        ...extra,
        statusLabel: 'Offline',
        statusDetail: st.hasSavedLogin
          ? (st.nick ? `Pausada (@${st.nick})` : 'Pausada (sessão salva)')
          : 'Sem login salvo nesta conta',
      };
    }

    if (account.loadError) {
      return {
        farmState: 'error',
        farmConfirmed: false,
        needsLogin: false,
        nick: st.nick || '',
        lastProgressAt: st.lastProgressAt || 0,
        sessionKillsDelta: st.sessionKillsDelta || 0,
        xpPerHour: st.xpPerHour || 0,
        killsPerMin: st.killsPerMin || 0,
        totalKills: hunt?.abates || 0,
        shinies: hunt?.shinies || 0,
        outlandDrops,
        ...extra,
        statusLabel: 'Erro de Rede',
        statusDetail: account.loadError,
      };
    }

    if (account.loading) {
      return {
        farmState: 'loading',
        farmConfirmed: false,
        needsLogin: false,
        nick: st.nick || '',
        lastProgressAt: st.lastProgressAt || 0,
        sessionKillsDelta: st.sessionKillsDelta || 0,
        xpPerHour: st.xpPerHour || 0,
        killsPerMin: st.killsPerMin || 0,
        totalKills: hunt?.abates || 0,
        shinies: hunt?.shinies || 0,
        outlandDrops,
        ...extra,
        statusLabel: 'Carregando...',
        statusDetail: 'Abrindo PokeIdle...',
      };
    }

    const sinceLoadMs = Math.max(0, nowMs - (account.lastLoadedAt || account.connectedAt || nowMs));
    const hasLogin = !!st.hasSavedLogin || st.cookieAuthOk === true;

    if (!hasLogin && sinceLoadMs >= 5_000) {
      return {
        farmState: 'no_login',
        farmConfirmed: false,
        needsLogin: true,
        nick: '',
        lastProgressAt: 0,
        sessionKillsDelta: 0,
        xpPerHour: 0,
        killsPerMin: 0,
        totalKills: 0,
        shinies: 0,
        outlandDrops: 0,
        ...extra,
        statusLabel: 'SEM LOGIN',
        statusDetail: 'Clique em "Ver Tela" para entrar na conta',
      };
    }

    const recentProgress = st.lastProgressAt > 0 && (nowMs - st.lastProgressAt < 90_000);
    if (recentProgress) {
      const secAgo = Math.max(1, Math.round((nowMs - st.lastProgressAt) / 1000));
      return {
        farmState: 'farming',
        farmConfirmed: true,
        needsLogin: false,
        nick: st.nick || '',
        lastProgressAt: st.lastProgressAt,
        sessionKillsDelta: st.sessionKillsDelta || 0,
        xpPerHour: st.xpPerHour || 0,
        killsPerMin: st.killsPerMin || 0,
        totalKills: hunt?.abates || 0,
        shinies: hunt?.shinies || 0,
        outlandDrops,
        ...extra,
        statusLabel: 'Farm Confirmado',
        statusDetail: `${st.nick ? `@${st.nick} · ` : ''}+${(st.sessionKillsDelta || 0).toLocaleString('pt-BR')} abates (há ${secAgo}s)`,
      };
    }

    if (sinceLoadMs < 45_000) {
      return {
        farmState: 'warming',
        farmConfirmed: false,
        needsLogin: false,
        nick: st.nick || '',
        lastProgressAt: st.lastProgressAt || 0,
        sessionKillsDelta: st.sessionKillsDelta || 0,
        xpPerHour: st.xpPerHour || 0,
        killsPerMin: st.killsPerMin || 0,
        totalKills: hunt?.abates || 0,
        shinies: hunt?.shinies || 0,
        outlandDrops,
        ...extra,
        statusLabel: 'Aguardando Farm...',
        statusDetail: `${st.nick ? `@${st.nick} · ` : ''}esperando 1º abate p/ confirmar`,
      };
    }

    return {
      farmState: 'stalled',
      farmConfirmed: false,
      needsLogin: false,
      nick: st.nick || '',
      lastProgressAt: st.lastProgressAt || 0,
      sessionKillsDelta: st.sessionKillsDelta || 0,
      xpPerHour: st.xpPerHour || 0,
      killsPerMin: st.killsPerMin || 0,
      totalKills: hunt?.abates || 0,
      shinies: hunt?.shinies || 0,
      outlandDrops,
      ...extra,
      statusLabel: st.firstProgressAt ? 'Pausada / Aberta Fora' : 'SEM PROGRESSO!',
      statusDetail: st.firstProgressAt
        ? 'Parou de abater (aberta no celular ou Centro — toque "Voltar p/ Mini-PC" ao terminar)'
        : '0 abates em >45s (verifique login/Centro/Sessão 4001 em "Ver Tela")',
    };
  }
}

module.exports = {
  LEGACY_PARTITION_CANDIDATES,
  extrairUltimaSessaoHuntDeTexto,
  inspecionarSessaoDiscoPokeIdle,
  migrarSessoesLegadasPokeIdle,
  PassiveFarmMonitor,
};
