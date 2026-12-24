'use strict';

const fs = require('fs');
const path = require('path');
const flipPlanner = require('./flip-planner');

const MAX_SALES_PER_SPECIES = 40;
const MAX_LISTINGS_PER_SPECIES = 50;
const LISTING_TTL_MS = 20 * 60_000;
const SALES_TTL_MS = 14 * 86_400_000;
const SAVE_DEBOUNCE_MS = 15_000;
const ITEMS_REFRESH_MS = 10 * 60_000;
const HISTORY_REFRESH_MS = 18 * 60_000;
const LISTINGS_REFRESH_MS = 75_000;
const MIN_POLL_GAP_MS = 3800;

function diaKeyBr(nowMs = Date.now()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(nowMs));
  } catch {
    return new Date(nowMs).toISOString().slice(0, 10);
  }
}

function normName(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function safeInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
}

class FlipService {
  constructor({
    cachePath,
    catalogPath,
    getPokedexMap,
    getAccountRuntime,
    sendGameCommand,
    onStateChanged,
    isBlocked = () => false,
  }) {
    this.cachePath = cachePath;
    this.catalogPath = catalogPath || path.join(__dirname, '..', 'data', 'flip-catalog.json');
    this.getPokedexMap = getPokedexMap;
    this.getAccountRuntime = getAccountRuntime;
    this.sendGameCommand = sendGameCommand;
    this.onStateChanged = typeof onStateChanged === 'function' ? onStateChanged : () => {};
    this.isBlocked = isBlocked;

    this.catalog = this._loadCatalog();
    this.config = flipPlanner.normalizarConfigFlip({});
    this.cache = {
      itemPrices: {},
      salesBySpecies: {},
      listingsBySpecies: {},
      dailySpend: { dateKey: diaKeyBr(), spentGold: 0, buysCount: 0 },
      boughtHistory: [],
      decisionLog: [],
    };
    this.runtime = {
      itemsSyncedAt: 0,
      historySyncedAt: {},
      listingsSyncedAt: {},
      rateLimitUntil: 0,
      lastPollAt: 0,
      pollCursor: 0,
      pollPhase: 'history',
      lastPollSpecies: '',
      pendingBuy: null,
      attemptedBuyIds: new Set(),
      loggedDealsIds: new Set(),
      retainTimers: new Map(),
      activeOpportunities: [],
      shinyListingsById: new Map(),
      itemListingsByItemId: {},
    };

    this._nameToId = null;
    this._saveTimer = null;
    this._savingAsync = false;
    this._saveQueuedAgain = false;
    this._rankingDirty = true;
    this._cachedRanking = null;
    this._cachedStoneQuotes = null;
    this._cachedRankingSig = '';
    this._cachedRankingAt = 0;
    this._lastPruneListingsAt = 0;
    this._loadDiskCache();
  }

  _loadCatalog() {
    let rawCat = { edges: {}, ancestors: {}, stones: [], baselineRef: {} };
    try {
      rawCat = JSON.parse(fs.readFileSync(this.catalogPath, 'utf8'));
    } catch {}
    const byId = {};
    if (Array.isArray(rawCat.stones)) {
      for (const s of rawCat.stones) {
        if (s && s.id != null) byId[String(s.id)] = s;
      }
    } else if (rawCat.stones && typeof rawCat.stones === 'object') {
      Object.assign(byId, rawCat.stones);
    }
    this._stonesById = byId;
    return rawCat;
  }

  _ensureNameMap() {
    if (this._nameToId) return this._nameToId;
    const map = new Map();
    const pdx = this.getPokedexMap?.() || {};
    const sorted = Object.values(pdx).filter((sp) => sp && sp.id && sp.name && !sp.outland && !sp.mega).sort((a, b) => Number(a.id) - Number(b.id));
    for (const sp of sorted) {
      const key = normName(sp.name);
      if (!map.has(key)) map.set(key, Number(sp.id));
    }
    this._nameToId = map;
    return map;
  }

  _resolveSpeciesId(ficha) {
    const rawId = Number(ficha?.speciesId || 0);
    if (rawId > 0) return rawId;
    const k = normName(ficha?.nome || ficha?.name);
    if (!k) return 0;
    return this._ensureNameMap().get(k) || 0;
  }

  _loadDiskCache() {
    if (!this.cachePath) return;
    try {
      if (!fs.existsSync(this.cachePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.cachePath, 'utf8'));
      if (!raw || typeof raw !== 'object') return;
      if (raw.itemPrices && typeof raw.itemPrices === 'object') this.cache.itemPrices = raw.itemPrices;
      let pruned = false;
      if (raw.salesBySpecies && typeof raw.salesBySpecies === 'object') {
        const cutoff = Date.now() - SALES_TTL_MS;
        const nextSales = {};
        for (const [k, arr] of Object.entries(raw.salesBySpecies)) {
          if (!Array.isArray(arr) || !arr.length) {
            pruned = true;
            continue;
          }
          const fresh = arr.filter((s) => s && Number(s.em) >= cutoff);
          if (fresh.length !== arr.length || fresh.length > MAX_SALES_PER_SPECIES) pruned = true;
          if (fresh.length) {
            fresh.sort((a, b) => (Number(b.em) || 0) - (Number(a.em) || 0));
            nextSales[k] = fresh.slice(0, MAX_SALES_PER_SPECIES);
          }
        }
        this.cache.salesBySpecies = nextSales;
      }
      if (raw.dailySpend && typeof raw.dailySpend === 'object') this.cache.dailySpend = raw.dailySpend;
      if (Array.isArray(raw.boughtHistory)) this.cache.boughtHistory = raw.boughtHistory.slice(0, 60);
      if (Array.isArray(raw.decisionLog)) this.cache.decisionLog = raw.decisionLog.slice(0, 80);
      this._rollDailyBudget();
      this._rankingDirty = true;
      if (pruned) this._scheduleSave();
    } catch {}
  }

  _buildDiskPayload() {
    return {
      savedAt: Date.now(),
      itemPrices: this.cache.itemPrices,
      salesBySpecies: this.cache.salesBySpecies,
      dailySpend: this.cache.dailySpend,
      boughtHistory: this.cache.boughtHistory.slice(0, 60),
      decisionLog: this.cache.decisionLog.slice(0, 80),
    };
  }

  _scheduleSave() {
    if (!this.cachePath || this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this.flushDiskCacheAsync();
    }, SAVE_DEBOUNCE_MS);
  }

  async flushDiskCacheAsync() {
    if (!this.cachePath) return;
    if (this._savingAsync) {
      this._saveQueuedAgain = true;
      return;
    }
    this._savingAsync = true;
    try {
      const dir = path.dirname(this.cachePath);
      await fs.promises.mkdir(dir, { recursive: true });
      const json = JSON.stringify(this._buildDiskPayload());
      const tmp = `${this.cachePath}.tmp`;
      await fs.promises.writeFile(tmp, json, 'utf8');
      await fs.promises.rename(tmp, this.cachePath);
    } catch {} finally {
      this._savingAsync = false;
      if (this._saveQueuedAgain) {
        this._saveQueuedAgain = false;
        this._scheduleSave();
      }
    }
  }

  flushDiskCache() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (!this.cachePath) return;
    try {
      const dir = path.dirname(this.cachePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.cachePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this._buildDiskPayload()), 'utf8');
      fs.renameSync(tmp, this.cachePath);
    } catch {}
  }

  _rollDailyBudget(nowMs = Date.now()) {
    const today = diaKeyBr(nowMs);
    if (this.cache.dailySpend?.dateKey !== today) {
      this.cache.dailySpend = { dateKey: today, spentGold: 0, buysCount: 0 };
    }
    return this.cache.dailySpend;
  }

  appendLog(level, summary, extra = {}) {
    const entry = {
      ts: Date.now(),
      level: String(level || 'info'),
      summary: String(summary || ''),
      speciesName: extra.speciesName || null,
      anuncioId: extra.anuncioId || null,
      buyPrice: extra.buyPrice || null,
    };
    this.cache.decisionLog.unshift(entry);
    if (this.cache.decisionLog.length > 80) this.cache.decisionLog.length = 80;
    this._scheduleSave();
  }

  setConfig(rawPatch) {
    this.config = flipPlanner.normalizarConfigFlip({ ...this.config, ...(rawPatch || {}) });
    if (!this.config.autoBuyEnabled) {
      for (const t of this.runtime.retainTimers.values()) clearTimeout(t);
      this.runtime.retainTimers.clear();
    }
    this._rankingDirty = true;
    this._recomputeOpportunities();
    this.onStateChanged();
    return this.config;
  }

  clearDecisionLog() {
    this.cache.decisionLog = [];
    this._scheduleSave();
    this.onStateChanged();
  }

  onRateLimit(payload) {
    const until = Number(payload?.until) || (Date.now() + 180_000);
    this.runtime.rateLimitUntil = Math.max(this.runtime.rateLimitUntil, until);
    this.appendLog('wait', `Limite de mensagens do jogo detectado — Flip pausado por ${Math.ceil((until - Date.now()) / 1000)}s.`);
    this.onStateChanged();
  }

  onMarketData(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.kind === 'items') {
      this._ingestItemsSummary(payload);
    } else if (payload.kind === 'history') {
      this._ingestSalesHistory(payload.linhas || []);
    }
    this._recomputeOpportunities();
    this.onStateChanged();
  }

  _ingestItemsSummary(d) {
    const resumo = d.resumo && typeof d.resumo === 'object' ? d.resumo : {};
    const medias = d.medias && typeof d.medias === 'object' ? d.medias : {};
    const now = Date.now();
    const stoneIds = Object.keys(this._stonesById || {});
    let updated = 0;

    const allIds = new Set([...stoneIds, ...Object.keys(resumo), ...Object.keys(medias)]);
    for (const id of allIds) {
      const r = resumo[id] || {};
      const mg = Number(medias[id]?.gold?.media);
      const minG = Number(r.minGold);
      const mediaGold = Number.isFinite(mg) && mg > 0 ? Math.round(mg) : null;
      const minGold = Number.isFinite(minG) && minG > 0 ? Math.round(minG) : null;
      const refGold = mediaGold ?? minGold;

      const mo = Number(medias[id]?.orb?.media);
      const minO = Number(r.minOrb);
      const mediaOrb = Number.isFinite(mo) && mo > 0 ? Math.round(mo) : null;
      const minOrb = Number.isFinite(minO) && minO > 0 ? Math.round(minO) : null;
      const refOrb = minOrb ?? mediaOrb;

      const anuncios = Number.isFinite(Number(r.anuncios)) ? Math.max(0, Math.round(Number(r.anuncios))) : null;
      const unidades = Number.isFinite(Number(r.unidades)) ? Math.max(0, Math.round(Number(r.unidades))) : null;

      if (refGold != null || refOrb != null) {
        this.cache.itemPrices[id] = {
          minGold,
          mediaGold,
          refGold,
          minOrb,
          mediaOrb,
          refOrb,
          anuncios,
          unidades,
          updatedAt: now,
        };
        updated++;
      }
    }
    if ((d.nossa || Object.keys(resumo).length > 10) && Object.keys(resumo).length > 0) {
      this.runtime.itemsSyncedAt = now;
    } else if (updated > 0 && !this.runtime.itemsSyncedAt) {
      this.runtime.itemsSyncedAt = now;
    }
    if (updated > 0) {
      this._rankingDirty = true;
      this._scheduleSave();
    }
  }

  onItemOffers(payload) {
    if (!payload || !Number(payload.itemId)) return;
    const itemId = Number(payload.itemId);
    const moeda = payload.moeda === 'orb' ? 'orb' : 'gold';
    const linhas = Array.isArray(payload.linhas) ? payload.linhas : [];
    const now = Date.now();
    const prev = Array.isArray(this.runtime.itemListingsByItemId[itemId]) ? this.runtime.itemListingsByItemId[itemId] : [];
    const kept = prev.filter((x) => x.moeda !== moeda && now - (x.seenAt || 0) < LISTING_TTL_MS);
    const mapped = linhas.slice(0, 12).map((l) => ({
      id: Number(l.id) || 0,
      itemId,
      moeda,
      preco: Math.round(Number(l.preco) || 0),
      qtd: Math.max(1, Math.round(Number(l.qtd) || 1)),
      vendedor: String(l.vendedor || l.vendedorNick || l.nick || ''),
      seenAt: now,
    })).filter((x) => x.preco > 0);
    this.runtime.itemListingsByItemId[itemId] = [...kept, ...mapped]
      .sort((a, b) => (a.moeda === b.moeda ? a.preco - b.preco : a.moeda.localeCompare(b.moeda)))
      .slice(0, 20);
    this.onStateChanged();
  }

  getMarketItemPrices() {
    return this.cache.itemPrices || {};
  }

  getItemListingsMap() {
    const now = Date.now();
    const out = {};
    for (const [k, arr] of Object.entries(this.runtime.itemListingsByItemId || {})) {
      const fresh = (arr || []).filter((x) => now - (x.seenAt || 0) < LISTING_TTL_MS);
      if (fresh.length) out[k] = fresh;
    }
    return out;
  }

  getShinyListings() {
    const now = Date.now();
    const out = [];
    for (const [id, rec] of this.runtime.shinyListingsById.entries()) {
      if (now - (rec.seenAt || 0) > LISTING_TTL_MS) {
        this.runtime.shinyListingsById.delete(id);
        continue;
      }
      out.push(rec);
    }
    return out;
  }

  _ingestSalesHistory(linhas) {
    if (!Array.isArray(linhas) || !linhas.length) return;
    const now = Date.now();
    const cutoff = now - SALES_TTL_MS;
    const touched = new Set();

    for (const l of linhas) {
      const f = l?.ficha;
      if (!f || (l.tipo && l.tipo !== 'pokemon')) continue;
      const moeda = l.moeda === 'orb' ? 'orb' : (l.moeda === 'gold' ? 'gold' : null);
      if (!moeda) continue;
      const bruto = Number(l.bruto ?? l.valor ?? l.preco ?? 0);
      const qtd = Math.max(1, Number(l.qtd) || 1);
      const preco = Math.round(bruto / qtd);
      const em = Number(l.em) || 0;
      if (!(preco > 0) || !(em >= cutoff)) continue;

      const sid = this._resolveSpeciesId(f);
      if (!sid || flipPlanner.ehOutlandSpeciesId(sid)) continue;
      const key = String(sid);
      const list = Array.isArray(this.cache.salesBySpecies[key]) ? this.cache.salesBySpecies[key] : [];
      const saleId = l.id != null ? String(l.id) : `${moeda}_${em}_${preco}_${f.level || 1}_${Math.round((Number(f.nota) || 0) * 1000)}`;
      if (list.some((x) => x.id === saleId)) continue;

      list.push({
        id: saleId,
        speciesId: sid,
        nome: String(f.nome || this.getPokedexMap?.()?.[sid]?.name || `#${sid}`),
        moeda,
        preco,
        level: Math.max(1, safeInt(f.level) || 1),
        nota: Number.isFinite(Number(f.nota)) ? Math.round(Number(f.nota) * 1000) / 1000 : null,
        potencia: Number(f.potencia) || 1,
        shiny: !!f.shiny,
        em,
      });
      this.cache.salesBySpecies[key] = list;
      this.runtime.historySyncedAt[key] = now;
      touched.add(key);
    }

    for (const key of touched) {
      const dedup = new Map();
      for (const s of this.cache.salesBySpecies[key]) {
        if (s.em >= cutoff) dedup.set(s.id, s);
      }
      this.cache.salesBySpecies[key] = [...dedup.values()]
        .sort((a, b) => b.em - a.em)
        .slice(0, MAX_SALES_PER_SPECIES);
    }
    if (touched.size > 0) {
      this._rankingDirty = true;
      this._scheduleSave();
    }
  }

  onMarketPacket(pkt) {
    if (!pkt || !Array.isArray(pkt.linhas)) return;
    const now = Date.now();
    const pdx = this.getPokedexMap?.() || {};
    const touched = new Set();

    // Limpa anúncios expirados (no máximo a cada 20s)
    if (now - this._lastPruneListingsAt > 20_000) {
      this._lastPruneListingsAt = now;
      for (const [k, arr] of Object.entries(this.cache.listingsBySpecies)) {
        const fresh = (arr || []).filter((x) => now - (x.seenAt || 0) < LISTING_TTL_MS);
        if (fresh.length) this.cache.listingsBySpecies[k] = fresh;
        else delete this.cache.listingsBySpecies[k];
      }
    }

    const newOffers = [];
    for (const l of pkt.linhas) {
      const f = l?.ficha;
      if (!f || (l.tipo && l.tipo !== 'pokemon') || l.id == null) continue;
      if (l.estado && l.estado !== 'aberto') continue;
      const moeda = l.moeda === 'orb' ? 'orb' : (l.moeda === 'gold' ? 'gold' : null);
      const preco = Number(l.preco) || 0;
      if (!moeda || !(preco > 0)) continue;
      const sid = this._resolveSpeciesId(f);
      if (!sid || flipPlanner.ehOutlandSpeciesId(sid)) continue;

      const nota = flipPlanner.notaDePokemonExata(f, sid, pdx, this.catalog);
      const rec = {
        id: Number(l.id),
        speciesId: sid,
        nome: String(f.nome || pdx[sid]?.name || `#${sid}`),
        moeda,
        preco: Math.round(preco),
        level: Math.max(1, safeInt(f.level) || 1),
        nota,
        potencia: Number(f.potencia) || 1,
        shiny: !!f.shiny,
        compravelEm: l.compravelEm != null ? Number(l.compravelEm) : null,
        criadoEm: l.criadoEm != null ? Number(l.criadoEm) : null,
        estado: l.estado || 'aberto',
        seenAt: now,
        ficha: f,
        vendedor: l.vendedor || l.vendedorNick || l.nick || '',
      };

      const key = String(sid);
      const cur = Array.isArray(this.cache.listingsBySpecies[key]) ? this.cache.listingsBySpecies[key] : [];
      const next = cur.filter((x) => x.id !== rec.id);
      next.push(rec);
      next.sort((a, b) => a.preco - b.preco);
      this.cache.listingsBySpecies[key] = next.slice(0, MAX_LISTINGS_PER_SPECIES);
      this.runtime.listingsSyncedAt[key] = now;
      if (rec.shiny) {
        this.runtime.shinyListingsById.set(String(rec.id), rec);
        if (this.runtime.shinyListingsById.size > 160) {
          const firstKey = this.runtime.shinyListingsById.keys().next().value;
          this.runtime.shinyListingsById.delete(firstKey);
        }
      }
      touched.add(key);
      newOffers.push(rec);
    }

    if (Number(pkt.especieId) > 0) {
      this.runtime.listingsSyncedAt[String(pkt.especieId)] = now;
    }

    this._recomputeOpportunities();

    if (newOffers.length > 0 && this.config.autoBuyEnabled && !this.isBlocked()) {
      this._evaluateAutoBuyBatch(newOffers, now);
    }
    this.onStateChanged();
  }

  _effectiveConfigWithLiveXp(runtime) {
    const cfg = { ...this.config };
    if (runtime?.huntXpPerHour > 0) cfg.huntXpPerHour = runtime.huntXpPerHour;
    if (runtime?.houseRarity) cfg.houseRarity = runtime.houseRarity;
    return cfg;
  }

  _recomputeOpportunities() {
    const rt = this.getAccountRuntime?.() || {};
    const cfg = this._effectiveConfigWithLiveXp(rt);
    const pdx = this.getPokedexMap?.() || {};
    const now = Date.now();
    const opps = [];

    for (const arr of Object.values(this.cache.listingsBySpecies)) {
      for (const rec of arr || []) {
        if (now - (rec.seenAt || 0) > LISTING_TTL_MS) continue;
        const opp = flipPlanner.avaliarOfertaFlip({
          anuncio: rec,
          pokedexMap: pdx,
          flipCatalog: this.catalog,
          marketCache: this.cache,
          bagItems: rt.items || {},
          config: cfg,
          nowMs: now,
        });
        if (!opp) continue;
        const dec = this._checkBuyDecision(opp, rec.vendedor || '', rt, cfg);
        if (opp.passesNota && (opp.achadinho?.tier === 'INSANO' || opp.achadinho?.tier === 'ACHADINHO')) {
          const dKey = String(opp.anuncioId);
          if (!this.runtime.loggedDealsIds.has(dKey)) {
            this.runtime.loggedDealsIds.add(dKey);
            if (this.runtime.loggedDealsIds.size > 400) {
              const first = this.runtime.loggedDealsIds.values().next().value;
              this.runtime.loggedDealsIds.delete(first);
            }
            this.appendLog('deal', `[${opp.achadinho.tier}] ${opp.speciesName} Nv ${opp.level} (N ${opp.notaAtual?.toFixed(2) ?? '--'}): ${opp.motivoOportunidade}`, {
              speciesName: opp.speciesName,
              anuncioId: opp.anuncioId,
              buyPrice: opp.buyPrice,
            });
          }
        }
        opps.push({ ...opp, decision: dec });
      }
    }

    opps.sort((a, b) => {
      const aOk = a.passesNota ? 1 : 0;
      const bOk = b.passesNota ? 1 : 0;
      if (bOk !== aOk) return bOk - aOk;
      const aScore = a.achadinho?.score || 0;
      const bScore = b.achadinho?.score || 0;
      if (Math.abs(bScore - aScore) > 4) return bScore - aScore;
      return (b.netProfitGold ?? -1e18) - (a.netProfitGold ?? -1e18);
    });
    this.runtime.activeOpportunities = opps.slice(0, 50);
  }

  _checkBuyDecision(opp, sellerNick, rt, cfg) {
    const daily = this._rollDailyBudget();
    const serverNowMs = Date.now() - (Number(rt.serverOffsetMs) || 0);
    return flipPlanner.decidirCompraAutoFlip({
      opp,
      config: cfg,
      accountGold: Number(rt.gold) || 0,
      spentTodayGold: daily.spentGold || 0,
      buysTodayCount: daily.buysCount || 0,
      currentFlipStockCount: Number(rt.currentFlipStockCount) || 0,
      alreadyAttemptedIds: this.runtime.attemptedBuyIds,
      ownNick: rt.nick || '',
      sellerNick,
      serverNowMs,
    });
  }

  _evaluateAutoBuyBatch(listings, nowMs) {
    if (this.runtime.pendingBuy || !this.config.autoBuyEnabled || this.isBlocked()) return;
    if (nowMs < this.runtime.rateLimitUntil) return;
    const rt = this.getAccountRuntime?.() || {};
    if (!rt.connected || !rt.wsReady) return;
    const cfg = this._effectiveConfigWithLiveXp(rt);
    const pdx = this.getPokedexMap?.() || {};

    const candidates = [];
    for (const rec of listings) {
      const opp = flipPlanner.avaliarOfertaFlip({
        anuncio: rec,
        pokedexMap: pdx,
        flipCatalog: this.catalog,
        marketCache: this.cache,
        bagItems: rt.items || {},
        config: cfg,
        nowMs,
      });
      if (!opp) continue;
      const dec = this._checkBuyDecision(opp, rec.vendedor || '', rt, cfg);
      if (dec.shouldBuy || dec.action === 'schedule_retain') {
        candidates.push({ opp, dec, sellerNick: rec.vendedor || '' });
      }
    }
    if (!candidates.length) return;

    candidates.sort((a, b) => (b.opp.netProfitGold || 0) - (a.opp.netProfitGold || 0));
    const chosen = candidates[0];
    if (chosen.dec.action === 'schedule_retain') {
      this._scheduleRetainedBuy(chosen.opp, chosen.dec.waitMs, chosen.sellerNick);
      return;
    }
    if (chosen.dec.shouldBuy) {
      this._dispatchBuy(chosen.opp, 'auto');
    }
  }

  _scheduleRetainedBuy(opp, waitMs, sellerNick) {
    const idKey = String(opp.anuncioId);
    if (this.runtime.retainTimers.has(idKey) || this.runtime.attemptedBuyIds.has(idKey)) return;
    const delay = Math.min(180_000, Math.max(250, Number(waitMs) || 1000));
    this.appendLog(
      'wait',
      `Retenção: agendada compra auto de ${opp.speciesName} (Nv ${opp.level}) em ${Math.ceil(delay / 1000)}s.`,
      { speciesName: opp.speciesName, anuncioId: opp.anuncioId, buyPrice: opp.buyPrice },
    );
    const t = setTimeout(() => {
      this.runtime.retainTimers.delete(idKey);
      if (!this.config.autoBuyEnabled || this.runtime.pendingBuy || this.isBlocked()) return;
      const rt = this.getAccountRuntime?.() || {};
      const cfg = this._effectiveConfigWithLiveXp(rt);
      const freshDec = this._checkBuyDecision(opp, sellerNick, rt, cfg);
      if (freshDec.shouldBuy) {
        this._dispatchBuy(opp, 'auto-retain');
      } else {
        this.appendLog('skip', `Retenção encerrada sem compra (${opp.speciesName}): ${freshDec.reasons.join('; ')}`, {
          speciesName: opp.speciesName,
          anuncioId: opp.anuncioId,
          buyPrice: opp.buyPrice,
        });
        this.onStateChanged();
      }
    }, delay);
    this.runtime.retainTimers.set(idKey, t);
  }

  _dispatchBuy(opp, mode = 'manual') {
    const idKey = String(opp.anuncioId);
    if (this.runtime.pendingBuy) {
      return { ok: false, error: 'Já existe uma compra em andamento.' };
    }
    const rt = this.getAccountRuntime?.() || {};
    if (!rt.connected || !rt.wsReady) {
      return { ok: false, error: 'Conta C1 offline no jogo.' };
    }
    this.runtime.attemptedBuyIds.add(idKey);
    this.runtime.pendingBuy = {
      id: opp.anuncioId,
      speciesId: opp.speciesId,
      speciesName: opp.speciesName,
      finalSpeciesId: opp.finalSpeciesId,
      finalName: opp.finalName,
      buyPrice: opp.buyPrice,
      moeda: opp.moeda,
      steps: opp.steps || [],
      mode,
      startedAt: Date.now(),
    };
    this.appendLog(
      'info',
      `[${mode.toUpperCase()}] Enviando compra de ${opp.speciesName} (Nv ${opp.level}, Nota ${opp.notaAtual?.toFixed(2) || '--'}) -> ${opp.finalName}...`,
      { speciesName: opp.speciesName, anuncioId: opp.anuncioId, buyPrice: opp.buyPrice },
    );
    this.sendGameCommand('flip-buy', {
      id: opp.anuncioId,
      preco: opp.buyPrice,
      moeda: opp.moeda,
    });
    this.onStateChanged();
    return { ok: true, pending: true };
  }

  buyOpportunityManual(anuncioId) {
    const opp = this.runtime.activeOpportunities.find((o) => Number(o.anuncioId) === Number(anuncioId));
    if (!opp) return { ok: false, error: 'Oportunidade não está mais na lista ativa.' };
    return this._dispatchBuy(opp, 'manual');
  }

  onBuyResult(res) {
    const p = this.runtime.pendingBuy;
    if (!p || (res?.id && Number(res.id) !== Number(p.id))) return;

    if (res.pending && res.status === 'sorteio') {
      this.appendLog('wait', `Anúncio #${p.id} (${p.speciesName}) entrou no sorteio — aguardando resultado.`, {
        speciesName: p.speciesName,
        anuncioId: p.id,
        buyPrice: p.buyPrice,
      });
      this.onStateChanged();
      return;
    }

    this.runtime.pendingBuy = null;
    if (res.ok) {
      const daily = this._rollDailyBudget();
      daily.spentGold += p.buyPrice;
      daily.buysCount += 1;
      this.cache.boughtHistory.unshift({
        anuncioId: p.id,
        pokemonId: res.pokemonId || null,
        speciesId: p.speciesId,
        finalSpeciesId: p.finalSpeciesId,
        speciesName: p.speciesName,
        finalName: p.finalName,
        buyPrice: p.buyPrice,
        moeda: p.moeda,
        steps: p.steps,
        mode: p.mode,
        boughtAt: Date.now(),
      });
      if (this.cache.boughtHistory.length > 60) this.cache.boughtHistory.length = 60;
      this.appendLog('buy', `COMPRADO #${p.id}: ${p.speciesName} -> ${p.finalName} (${p.mode}).`, {
        speciesName: p.speciesName,
        anuncioId: p.id,
        buyPrice: p.buyPrice,
      });
      // Remove da vitrine local para não reaparecer
      for (const [k, arr] of Object.entries(this.cache.listingsBySpecies)) {
        this.cache.listingsBySpecies[k] = (arr || []).filter((x) => Number(x.id) !== Number(p.id));
      }
      this._scheduleSave();
      this.sendGameCommand('house-sync', {});
    } else {
      this.appendLog('skip', `Compra #${p.id} (${p.speciesName}) não concluída (${res.status || 'erro'}): ${res.error || 'recusado'}.`, {
        speciesName: p.speciesName,
        anuncioId: p.id,
        buyPrice: p.buyPrice,
      });
    }
    this._recomputeOpportunities();
    this.onStateChanged();
  }

  evolvePokemon(pokemonId, alvoId, stoneId, reqLevel) {
    const rt = this.getAccountRuntime?.() || {};
    if (!rt.connected || !rt.wsReady) return { ok: false, error: 'Conta C1 offline no jogo.' };
    this.sendGameCommand('flip-evolve', { pokemonId, alvoId, stoneId, reqLevel });
    this.appendLog('evolve', `Solicitada evolução do Pokémon #${pokemonId} -> espécie #${alvoId}.`);
    this.onStateChanged();
    return { ok: true };
  }

  _buildReadyToEvolve(rt, cfg) {
    const pdx = this.getPokedexMap?.() || {};
    const pvpSet = new Set((rt.pvpIds || []).map(String));
    const postoSet = new Set((rt.postoIds || []).map(String));
    const watchSet = new Set(cfg.watchFinalIds || []);
    const bagItems = rt.items || {};
    const boughtBySpecies = new Set((this.cache.boughtHistory || []).map((b) => Number(b.speciesId)));
    const ready = [];

    for (const pk of rt.pokemons || []) {
      if (!pk || pk.id == null || pk.shiny || pk.starter || pk.slot != null || pk.heldItemId) continue;
      const pid = String(pk.id);
      if (pvpSet.has(pid) || postoSet.has(pid) || String(rt.activeId || '') === pid) continue;

      const sid = Number(pk.speciesId || 0);
      if (!sid || flipPlanner.ehOutlandSpeciesId(sid)) continue;
      const paths = flipPlanner.listarCaminhosParaFinal(sid, this.catalog, { isShiny: false, targetLevel: cfg.targetLevel });
      const matching = paths.filter((p) => p.stepsCount > 0 && (watchSet.has(p.finalSpeciesId) || boughtBySpecies.has(sid)));
      if (!matching.length) continue;

      const nota = flipPlanner.notaDePokemonExata(pk, sid, pdx, this.catalog);
      if (nota == null || nota < cfg.minNota) continue;

      const step = matching[0].steps[0];
      const bagQtd = Math.max(0, Math.floor(Number(bagItems[step.stoneId] ?? bagItems[String(step.stoneId)] ?? 0)));
      const level = Math.max(1, Number(pk.level) || 1);
      ready.push({
        pokemonId: pid,
        speciesId: sid,
        nome: String(pk.nome || pdx[sid]?.name || `#${sid}`),
        level,
        nota,
        nextId: step.toId,
        nextName: step.toName,
        finalName: pdx[matching[0].finalSpeciesId]?.name || step.toName,
        reqLevel: step.level,
        stoneId: step.stoneId,
        stoneName: step.stoneName,
        bagOwned: bagQtd,
        canEvolveNow: level >= step.level && bagQtd >= 1,
      });
    }
    return ready.sort((a, b) => Number(b.canEvolveNow) - Number(a.canEvolveNow) || b.nota - a.nota).slice(0, 20);
  }

  triggerSyncNow() {
    this.runtime.itemsSyncedAt = 0;
    this.runtime.lastPollAt = 0;
    // Prioriza os 5 pedidos principais quando usuário força sync manual
    for (const fid of flipPlanner.REQUESTED_FINAL_IDS) {
      delete this.runtime.historySyncedAt[String(fid)];
    }
    this.pollNext(Date.now(), true);
    this.onStateChanged();
    return { ok: true };
  }

  pollNext(now = Date.now(), force = false) {
    if (this.isBlocked() || (!this.config.pollEnabled && !force)) return false;
    if (now < this.runtime.rateLimitUntil) return false;
    if (!force && now - this.runtime.lastPollAt < MIN_POLL_GAP_MS) return false;

    const rt = this.getAccountRuntime?.() || {};
    if (!rt.connected || !rt.wsReady) return false;
    const pdx = this.getPokedexMap?.() || {};
    const cfg = this._effectiveConfigWithLiveXp(rt);

    // 1) Atualiza cotação das Pedras de Evolução (`market.itens`) primeiro
    if (!this.runtime.itemsSyncedAt || now - this.runtime.itemsSyncedAt > ITEMS_REFRESH_MS) {
      this.runtime.lastPollAt = now;
      this.runtime.lastPollSpecies = 'Pedras (market.itens)';
      this.sendGameCommand('flip-fetch-items', { minGapMs: 2800 });
      return true;
    }

    // 2) Constrói lista ordenada de espécies finais (5 solicitadas primeiro, depois top peers)
    const watchList = [
      ...flipPlanner.REQUESTED_FINAL_IDS,
      ...cfg.watchFinalIds.filter((id) => !flipPlanner.REQUESTED_FINAL_IDS.includes(id)),
    ].filter((id) => pdx[id] && !pdx[id].outland && !pdx[id].mega);

    for (const fid of watchList) {
      const key = String(fid);
      const lastH = this.runtime.historySyncedAt[key] || 0;
      if (!lastH || now - lastH > HISTORY_REFRESH_MS) {
        this.runtime.lastPollAt = now;
        this.runtime.historySyncedAt[key] = now; // marca tentativa para avançar o cursor mesmo se houver 0 vendas recentes
        this.runtime.lastPollSpecies = `${pdx[fid].name} (histórico)`;
        this.sendGameCommand('flip-fetch-history', {
          busca: pdx[fid].name,
          moeda: cfg.moeda,
          pagina: 0,
          soP5: cfg.allowP5,
          soShiny: cfg.allowShiny,
          minGapMs: 3000,
        });
        return true;
      }
    }

    // 2.5) Atualiza histórico real das pré-evoluções prioritárias (permite ref 'blend' vendas+pares p/ achadinhos!)
    const preCandidates = [];
    const seenPre = new Set();
    for (const fid of watchList) {
      for (const en of flipPlanner.resolverEntradasParaFinal(fid, this.catalog, pdx)) {
        if (en.stepsCount === 0 && !cfg.allowFinalLowLevel) continue;
        if (!seenPre.has(en.speciesId)) {
          seenPre.add(en.speciesId);
          preCandidates.push(en);
        }
      }
    }
    const prioPreSet = new Set();
    for (const fid of [...flipPlanner.REQUESTED_FINAL_IDS, 471, 464, 466, 979, 282, 475]) {
      for (const en of flipPlanner.resolverEntradasParaFinal(fid, this.catalog, pdx)) {
        if (en.stepsCount > 0) prioPreSet.add(en.speciesId);
      }
    }
    for (const en of preCandidates) {
      if (!prioPreSet.has(en.speciesId)) continue;
      const key = String(en.speciesId);
      const lastPreH = this.runtime.historySyncedAt[key] || 0;
      if (!lastPreH || now - lastPreH > HISTORY_REFRESH_MS * 2.5) {
        this.runtime.lastPollAt = now;
        this.runtime.historySyncedAt[key] = now;
        this.runtime.lastPollSpecies = `${en.name} (hist. pré-evo)`;
        this.sendGameCommand('flip-fetch-history', {
          busca: en.name,
          moeda: cfg.moeda,
          pagina: 0,
          soP5: cfg.allowP5,
          soShiny: cfg.allowShiny,
          minGapMs: 3000,
        });
        return true;
      }
    }

    // 3) Varre ofertas abertas das pré-evoluções / alvos monitorados na vitrine do mercado
    if (!preCandidates.length) return false;

    for (let i = 0; i < preCandidates.length; i++) {
      const idx = (this.runtime.pollCursor + i) % preCandidates.length;
      const en = preCandidates[idx];
      const lastL = this.runtime.listingsSyncedAt[String(en.speciesId)] || 0;
      if (!lastL || now - lastL > LISTINGS_REFRESH_MS) {
        this.runtime.pollCursor = (idx + 1) % preCandidates.length;
        this.runtime.lastPollAt = now;
        this.runtime.listingsSyncedAt[String(en.speciesId)] = now;
        this.runtime.lastPollSpecies = `${en.name} (ofertas)`;
        this.sendGameCommand('flip-fetch-listings', {
          busca: '',
          especieId: en.speciesId,
          moeda: cfg.moeda,
          ordem: 'baratos',
          nivelMax: cfg.maxBuyLevel,
          notaMin: cfg.notaMode === 'evolved' ? 3.5 : cfg.minNota,
          soShiny: cfg.allowShiny,
          soP5: cfg.allowP5,
          pausarSeAberto: true,
          minGapMs: 3200,
        });
        return true;
      }
    }
    return false;
  }

  getSnapshot() {
    const rt = this.getAccountRuntime?.() || {};
    const cfg = this._effectiveConfigWithLiveXp(rt);
    const pdx = this.getPokedexMap?.() || {};
    const daily = this._rollDailyBudget();
    const bagItems = rt.items || {};
    const nowMs = Date.now();
    const stoneBagSig = Object.keys(this._stonesById || {})
      .map((id) => `${id}:${Math.floor(Number(bagItems[id] ?? 0))}`)
      .join(',');
    const rankingSig = `${cfg.huntXpPerHour}|${cfg.houseRarity}|${cfg.moeda}|${cfg.stonePricingMode}|${cfg.minNota}|${stoneBagSig}`;

    let ranking = this._cachedRanking;
    let stoneQuotes = this._cachedStoneQuotes;
    if (this._rankingDirty || !ranking || !stoneQuotes || this._cachedRankingSig !== rankingSig || (nowMs - this._cachedRankingAt) > 30_000) {
      ranking = flipPlanner.ranquearLinhagensFlip({
        pokedexMap: pdx,
        flipCatalog: this.catalog,
        marketCache: this.cache,
        bagItems,
        config: cfg,
      });
      const usedStoneIds = new Set();
      for (const r of ranking.slice(0, 20)) {
        for (const e of r.entries || []) {
          for (const s of e.stones?.stonesNeeded || []) usedStoneIds.add(String(s.itemId));
        }
      }
      stoneQuotes = [...usedStoneIds].map((id) => {
        const cat = this._stonesById?.[id];
        const q = this.cache.itemPrices?.[id] || null;
        return {
          itemId: Number(id),
          name: cat?.name || `Pedra #${id}`,
          minGold: q?.minGold ?? null,
          mediaGold: q?.mediaGold ?? null,
          refGold: q?.refGold ?? null,
          bagOwned: Math.max(0, Math.floor(Number(bagItems[id] ?? 0))),
        };
      }).sort((a, b) => a.name.localeCompare(b.name));
      this._cachedRanking = ranking;
      this._cachedStoneQuotes = stoneQuotes;
      this._cachedRankingSig = rankingSig;
      this._cachedRankingAt = nowMs;
      this._rankingDirty = false;
    }

    const liveRanked = ranking.filter((r) => r.dataStatus === 'live');
    const syncedFinalsCount = cfg.watchFinalIds.filter((id) => (this.runtime.historySyncedAt[String(id)] || 0) > 0 || (this.cache.salesBySpecies[String(id)]?.length || 0) > 0).length;
    const totalSalesCount = Object.values(this.cache.salesBySpecies).reduce((s, a) => s + (Array.isArray(a) ? a.length : 0), 0);

    return {
      config: cfg,
      sync: {
        pollEnabled: cfg.pollEnabled,
        autoBuyEnabled: cfg.autoBuyEnabled,
        rateLimitUntil: this.runtime.rateLimitUntil,
        itemsSyncedAt: this.runtime.itemsSyncedAt || null,
        syncedFinalsCount,
        totalWatchCount: cfg.watchFinalIds.length,
        liveRankedCount: liveRanked.length,
        salesStoredCount: totalSalesCount,
        lastPollSpecies: this.runtime.lastPollSpecies || '',
        pendingBuy: this.runtime.pendingBuy ? {
          id: this.runtime.pendingBuy.id,
          speciesName: this.runtime.pendingBuy.speciesName,
          buyPrice: this.runtime.pendingBuy.buyPrice,
        } : null,
      },
      account: {
        connected: !!rt.connected,
        wsReady: !!rt.wsReady,
        nick: rt.nick || '',
        gold: Number(rt.gold) || 0,
        huntXpPerHour: cfg.huntXpPerHour,
        houseRarity: cfg.houseRarity,
        currentFlipStockCount: Number(rt.currentFlipStockCount) || 0,
      },
      dailySpend: {
        ...daily,
        budgetRemainingGold: Math.max(0, cfg.dailyBudgetGold - (daily.spentGold || 0)),
        buysRemaining: Math.max(0, cfg.maxDailyBuys - (daily.buysCount || 0)),
      },
      stoneQuotes,
      ranking: ranking.slice(0, 35),
      opportunities: this.runtime.activeOpportunities,
      achadinhosCount: this.runtime.activeOpportunities.filter((o) => o.passesNota && (o.achadinho?.tier === 'INSANO' || o.achadinho?.tier === 'ACHADINHO' || o.achadinho?.tier === 'BOM')).length,
      insanoCount: this.runtime.activeOpportunities.filter((o) => o.passesNota && o.achadinho?.tier === 'INSANO').length,
      readyToEvolve: this._buildReadyToEvolve(rt, cfg),
      boughtHistory: this.cache.boughtHistory.slice(0, 20),
      decisionLog: this.cache.decisionLog.slice(0, 50),
    };
  }
}

module.exports = {
  FlipService,
  diaKeyBr,
};
