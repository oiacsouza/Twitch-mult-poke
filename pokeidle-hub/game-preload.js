const { ipcRenderer, webFrame } = require('electron');

// Só injeta ponte passiva no domínio oficial do jogo
if (location.hostname === 'pokeidle.io' || location.hostname.endsWith('.pokeidle.io')) {
  let bootOpts = { mini: false, hidden: false, ultraLight: false };
  try {
    bootOpts = ipcRenderer.sendSync('hub:get-boot-opts') || bootOpts;
  } catch {}

  const pageHook = `
(() => {
  if (window.__pokeidleHubBridge) return;
  window.__pokeidleHubBridge = true;
  window.__pokeidleHubAutoUpdate = true;

  const __BOOT_MINI__ = ${Boolean(bootOpts.mini)};
  const __BOOT_HIDDEN__ = ${Boolean(bootOpts.hidden)};
  const __BOOT_ULTRA__ = ${Boolean(bootOpts.ultraLight)};

  // Garante no millisecond 0 (antes do app.js rodar) que Mini-PC em Sem Vídeo inicie direto no Modo Ultra sem montar Economia/Sprites
  if (__BOOT_MINI__ && __BOOT_HIDDEN__) {
    try {
      if (localStorage.getItem('cfg-economia') !== '0') localStorage.setItem('cfg-economia', '0');
      if (localStorage.getItem('cfg-ultra') !== '1') localStorage.setItem('cfg-ultra', '1');
      if (localStorage.getItem('cfg-otimizado') !== '1') localStorage.setItem('cfg-otimizado', '1');
      if (localStorage.getItem('cfg-janelas-cenario') !== '0') localStorage.setItem('cfg-janelas-cenario', '0');
      if (localStorage.getItem('cfg-luz-horario') !== '0') localStorage.setItem('cfg-luz-horario', '0');
      if (localStorage.getItem('cfg-golpes-hud') !== '0') localStorage.setItem('cfg-golpes-hud', '0');
    } catch {}
  }

  const OrigWS = window.WebSocket;
  const origFetch = window.fetch;
  const origRAF = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : null;
  const origCancelRAF = window.cancelAnimationFrame ? window.cancelAnimationFrame.bind(window) : null;
  let activeSocket = null;
  let lastMarketQueryAt = 0;
  let autoReloadOnUpdate = true;
  let ultraLightOn = __BOOT_ULTRA__ || (__BOOT_MINI__ && __BOOT_HIDDEN__);
  let ultraRafMinMs = (__BOOT_MINI__ && __BOOT_HIDDEN__) ? 1500 : (__BOOT_MINI__ ? 250 : 95);
  let bootVersao = null;
  let reloadDisparado = false;
  let pendingOpenDeal = null;
  const MIN_MARKET_QUERY_MS = 10000;

  // Limitador leve de rAF (configurável ~10 FPS normal, ~4 FPS mini-PC, ~2 FPS sem vídeo)
  if (origRAF && origCancelRAF) {
    let pendingCbs = new Map();
    let seqId = 1;
    let timerId = 0;
    let lastFlushAt = 0;

    const flushRaf = () => {
      timerId = 0;
      lastFlushAt = performance.now();
      const batch = [...pendingCbs.values()];
      pendingCbs.clear();
      const now = performance.now();
      for (const fn of batch) {
        try { fn(now); } catch {}
      }
    };

    window.requestAnimationFrame = function (cb) {
      if (!ultraLightOn) return origRAF(cb);
      const id = seqId++;
      pendingCbs.set(id, cb);
      if (!timerId) {
        const wait = Math.max(16, ultraRafMinMs - (performance.now() - lastFlushAt));
        timerId = window.setTimeout(flushRaf, wait);
      }
      return id;
    };

    window.cancelAnimationFrame = function (id) {
      if (pendingCbs.delete(id)) return;
      return origCancelRAF(id);
    };
  }

  function aplicarModoUltraLight(enabled, rafMs, opts = {}) {
    ultraLightOn = !!enabled;
    const parsedRaf = Number(rafMs);
    if (Number.isFinite(parsedRaf) && parsedRaf >= 30 && parsedRaf <= 2500) {
      ultraRafMinMs = parsedRaf;
    } else {
      ultraRafMinMs = 95;
    }
    const styleId = 'pokeidle-hub-lowcpu-css';
    const headlessId = 'pokeidle-hub-headless-css';
    let st = document.getElementById(styleId);
    let stHidden = document.getElementById(headlessId);
    if (ultraLightOn) {
      try {
        if (localStorage.getItem('cfg-otimizado') !== '1') localStorage.setItem('cfg-otimizado', '1');
        if (localStorage.getItem('cfg-janelas-cenario') !== '0') localStorage.setItem('cfg-janelas-cenario', '0');
        if (localStorage.getItem('cfg-luz-horario') !== '0') localStorage.setItem('cfg-luz-horario', '0');
        if (localStorage.getItem('cfg-golpes-hud') !== '0') localStorage.setItem('cfg-golpes-hud', '0');
      } catch {}
      if (!st) {
        st = document.createElement('style');
        st.id = styleId;
        st.textContent =
          '*, *::before, *::after {' +
          'animation: none !important;' +
          'transition: none !important;' +
          'box-shadow: none !important;' +
          'text-shadow: none !important;' +
          'backdrop-filter: none !important;' +
          '} canvas { image-rendering: pixelated; }';
        (document.head || document.documentElement).appendChild(st);
      }
      if (opts && opts.hidden) {
        if (!stHidden) {
          stHidden = document.createElement('style');
          stHidden.id = headlessId;
          stHidden.textContent = '#chat, #chat-painel, #p-chat, .campo-cenario, #cena-wrap, #toast { display: none !important; }';
          (document.head || document.documentElement).appendChild(stHidden);
        }
      } else if (stHidden) {
        stHidden.remove();
      }
    } else {
      if (st) st.remove();
      if (stHidden) stHidden.remove();
    }
  }
  if (ultraLightOn) {
    const iniciarCssBoot = () => aplicarModoUltraLight(true, ultraRafMinMs, { hidden: __BOOT_HIDDEN__, mini: __BOOT_MINI__ });
    if (document.documentElement) iniciarCssBoot();
    document.addEventListener('DOMContentLoaded', iniciarCssBoot, { once: true });
  }

  function detectarEcoOuUltraAtivo() {
    const root = document.documentElement;
    return root.classList.contains('modo-ultra') || root.classList.contains('modo-economia');
  }

  function definirEcoJogo(ligar) {
    try {
      const root = document.documentElement;
      const ultraOn = root.classList.contains('modo-ultra');
      const ecoOn = root.classList.contains('modo-economia');
      const ativoAntes = ultraOn || ecoOn;
      const desejado = typeof ligar === 'boolean' ? ligar : !ativoAntes;
      if ((desejado && ultraOn) || (!desejado && !ativoAntes)) {
        postToPreload('game-eco-state', { ativo: ativoAntes });
        return;
      }

      const abrirConfigDesempenho = (cb) => {
        const btnCfg = document.querySelector('#btn-config, .menu-topo button[data-modal="configuracoes"]');
        if (!btnCfg) return false;
        btnCfg.click();
        setTimeout(() => {
          try {
            document.querySelector('#cfg-aba-desempenho, .cfg-cat[data-cfg-cat="desempenho"]')?.click();
            cb();
            const modal = document.querySelector('#modal');
            if (modal && !modal.classList.contains('hidden')) {
              document.querySelector('#modal-fechar')?.click();
            }
          } catch {}
          setTimeout(() => {
            postToPreload('game-eco-state', { ativo: detectarEcoOuUltraAtivo() });
          }, 120);
        }, 160);
        return true;
      };

      if (desejado) {
        // Sai primeiro do antigo modo economia caso esteja ativo para migrar limpo ao Modo Ultra
        if (ecoOn) {
          const btnSairEco = document.querySelector('#eco-sair');
          if (btnSairEco) btnSairEco.click();
        }
        const disparou = abrirConfigDesempenho(() => {
          const swOpt = document.querySelector('#cfg-otimizado');
          if (swOpt && !swOpt.classList.contains('on')) swOpt.click();
          const swUltra = document.querySelector('#cfg-ultra');
          const swEco = document.querySelector('#cfg-economia');
          if (swUltra) {
            if (swEco && swEco.classList.contains('on')) swEco.click();
            if (!swUltra.classList.contains('on')) swUltra.click();
          } else if (swEco && !swEco.classList.contains('on')) {
            swEco.click();
          }
        });
        if (!disparou) {
          const btnEco = document.querySelector('#hunt-eco, #arena-eco');
          if (btnEco && btnEco.offsetParent !== null) btnEco.click();
        }
      } else {
        const btnSairUltra = document.querySelector('#ultra-sair');
        const btnSairEco = document.querySelector('#eco-sair');
        if (ultraOn && btnSairUltra) {
          btnSairUltra.click();
        } else if (ecoOn && btnSairEco) {
          btnSairEco.click();
        } else {
          abrirConfigDesempenho(() => {
            const swUltra = document.querySelector('#cfg-ultra');
            if (swUltra && swUltra.classList.contains('on')) swUltra.click();
            const swEco = document.querySelector('#cfg-economia');
            if (swEco && swEco.classList.contains('on')) swEco.click();
          });
          return;
        }
      }
      setTimeout(() => {
        postToPreload('game-eco-state', { ativo: detectarEcoOuUltraAtivo() });
      }, 260);
    } catch {}
  }
  const EVENTOS_BATALHA_UTEIS = new Set([
    'capturado', 'bossMorto', 'bossPerdeu', 'morte', 'levelup', 'evolucao', 'mega', 'misticoEntrou'
  ]);

  function postToPreload(type, payload) {
    try {
      window.postMessage({ source: 'pokeidle-hub-page', type, payload }, '*');
    } catch {}
  }

  function tentarAutoReload(origem, fromV, toV) {
    if (!autoReloadOnUpdate || reloadDisparado) return;
    const ultimo = Number(sessionStorage.getItem('__pokeidleHubReloadTs') || 0);
    if (Date.now() - ultimo < 20000) return;

    reloadDisparado = true;
    sessionStorage.setItem('__pokeidleHubReloadTs', String(Date.now()));
    postToPreload('auto-update-reload', { origem, from: fromV || null, to: toV || null });
  }

  // Intercepta /saude passivamente para detectar versão nova imediatamente
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const urlStr = String(typeof args[0] === 'string' ? args[0] : (args[0]?.url || ''));
      const p = origFetch.apply(this, args);
      if (urlStr.includes('/saude')) {
        p.then((res) => {
          if (!res || !res.ok) return;
          return res.clone().json().then((s) => {
            if (!s || !s.versao) return;
            if (!bootVersao) {
              bootVersao = s.versao;
            } else if (s.versao !== bootVersao) {
              tentarAutoReload('saude', bootVersao, s.versao);
            }
          }).catch(() => {});
        }).catch(() => {});
      }
      return p;
    };
  }

  // Observa também o banner oficial #aviso-versao ("Versão nova disponível")
  function checarBannerVersao() {
    const aviso = document.querySelector('#aviso-versao');
    if (aviso && !aviso.classList.contains('hidden')) {
      tentarAutoReload('banner', bootVersao, 'nova');
    }
  }
  const iniciarObservadorVersao = () => {
    // Polling leve a cada 5s evita MutationObserver(subtree) disparando em todo tick de batalha/chat
    setInterval(checarBannerVersao, 5000);
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciarObservadorVersao, { once: true });
  } else {
    iniciarObservadorVersao();
  }

  function fecharPaineisSobrepostosMercado(manterAvulso = false) {
    for (const [modalSel, closeSel] of [
      ['#ficha', '#ficha-fechar'],
      ['#perfil', '#perfil-fechar'],
      ['#guild-detalhe', '#guild-detalhe-fechar'],
    ]) {
      const ov = document.querySelector(modalSel);
      if (ov && !ov.classList.contains('hidden')) {
        const bt = document.querySelector(closeSel);
        if (bt) bt.click();
        else ov.classList.add('hidden');
      }
    }
    const folha = document.querySelector('.cm-folha');
    if (folha && (!manterAvulso || !folha.querySelector('.cm-avulso'))) {
      const fechar = folha.querySelector('.cm-fechar');
      if (fechar) fechar.click();
      else folha.remove();
    }
  }

  function garantirComunidadeNaVitrinePokemon(nome, tentativas = 0) {
    if (pendingOpenDeal?.timer) {
      clearTimeout(pendingOpenDeal.timer);
      pendingOpenDeal = null;
    }
    if (tentativas > 6) return;

    fecharPaineisSobrepostosMercado(false);
    const modal = document.querySelector('#modal');
    const caixa = modal?.querySelector('.modal-caixa');
    const communityAberto = !!(modal && !modal.classList.contains('hidden') && caixa?.dataset?.modal === 'community');

    if (!communityAberto) {
      document.querySelector('.menu-topo button[data-modal="community"], [data-modal="community"]')?.click();
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1), 180);
      return;
    }
    if (document.querySelector('.cm-avulso')) return;

    const meusBtn = document.querySelector('#cm-meus.on');
    if (meusBtn) {
      meusBtn.click();
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1), 150);
      return;
    }
    const favBtn = document.querySelector('#cm-favoritos.on, #cm-favoritos-atalho.on');
    if (favBtn) {
      favBtn.click();
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1), 150);
      return;
    }
    const tabPoke = document.querySelector('.cm-filtro[data-tipo="pokemon"]');
    if (tabPoke && !tabPoke.classList.contains('on')) {
      tabPoke.click();
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1), 150);
      return;
    }
    const limparBtn = document.querySelector('#cm-limpar:not(.hidden)');
    if (limparBtn) {
      limparBtn.click();
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1), 150);
      return;
    }
    const agregarBtn = document.querySelector('#cm-agregar.on');
    if (agregarBtn) {
      agregarBtn.click();
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1), 150);
      return;
    }

    const input = document.querySelector('#cm-busca');
    if (input) {
      input.focus();
      if (nome) {
        input.value = nome;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    const lista = document.querySelector('#cm-lista');
    if (lista) lista.scrollTop = 0;
  }

  function tratarRespostaAnuncioDireto(m) {
    if (!pendingOpenDeal || Number(m?.id) !== pendingOpenDeal.anuncioId) return;
    const nome = pendingOpenDeal.nome;
    clearTimeout(pendingOpenDeal.timer);
    pendingOpenDeal = null;
    if (!m.anuncio || m.anuncio.estado !== 'aberto' || m.anuncio.tipo === 'diamante') {
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, 0), 50);
    }
  }

  function filtrarEventosBatalha(evs) {
    const out = [];
    for (const e of evs) {
      if (!e || !EVENTOS_BATALHA_UTEIS.has(e.tipo || e.ev)) continue;
      const tipo = e.tipo || e.ev;
      if (tipo === 'morte') {
        if (e.quem !== 'selvagem' || !Array.isArray(e.drops) || !e.drops.length) continue;
        const temRaro = e.drops.some((d) =>
          d && (Number(d.itemId) === 70000 || /token|fragmento|osso|shiny/i.test(String(d.nome || '')))
        );
        if (!temRaro) continue;
      }
      out.push(e);
    }
    return out;
  }

  function inspecionarMensagemRecebida(raw) {
    try {
      if (typeof raw !== 'string') return;
      const head = raw.slice(0, 48);
      if (head.includes('"t":"chat"') || head.includes('"t": "chat"') || head.includes('"t":"pong"')) return;
      const m = JSON.parse(raw);
      if (!m || typeof m !== 'object') return;

      if ((m.t === 'welcome' || m.t === 'estado') && Array.isArray(m.estado?.twitch?.oficiais)) {
        postToPreload('twitch-partners', m.estado.twitch.oficiais);
      }
      if (m.t === 'welcome' && m.estado) {
        postToPreload('player-state', {
          nick: m.estado.nick,
          level: m.estado.level,
          gold: m.estado.gold,
          diamonds: m.estado.diamonds,
          orbs: m.estado.orbs,
          xp: m.estado.xp,
          xpNivel: m.estado.xpNivel,
          xpProximo: m.estado.xpProximo,
          pvp: m.estado.pvp || null,
          ecoActive: detectarEcoOuUltraAtivo(),
        });
      } else if (m.t === 'estado' && m.estado) {
        postToPreload('player-delta', {
          nick: m.estado.nick,
          level: m.estado.level,
          gold: m.estado.gold,
          diamonds: m.estado.diamonds,
          orbs: m.estado.orbs,
          xp: m.estado.xp,
          xpNivel: m.estado.xpNivel,
          xpProximo: m.estado.xpProximo,
          pvp: m.estado.pvp,
          ecoActive: detectarEcoOuUltraAtivo(),
        });
      } else if (m.t === 'market') {
        if (m.aba === 'anuncio') {
          tratarRespostaAnuncioDireto(m);
        } else if (!m.aba || m.aba === 'vitrine' || m.aba === 'favoritos') {
          postToPreload('market-packet', m);
        }
      } else if (m.t === 'pvp' || m.t === 'pvp.info' || m.t === 'pvp.resultado') {
        postToPreload('pvp-packet', {
          rank: m.rank || null,
          posicao: m.posicao ?? null,
          posicaoFinal: m.posicaoFinal ?? null,
          corteFinal: m.corteFinal ?? null,
        });
      } else if (m.t === 'batalha' && Array.isArray(m.ev)) {
        const uteis = filtrarEventosBatalha(m.ev);
        if (uteis.length) postToPreload('battle-events', uteis);
      }
    } catch {}
  }

  window.WebSocket = new Proxy(OrigWS, {
    construct(target, args, newTarget) {
      const ws = Reflect.construct(target, args, newTarget);
      if (String(args[0] || '').includes('pokeidle.io')) {
        activeSocket = ws;
        postToPreload('ws-status', { readyState: ws.readyState });
        ws.addEventListener('open', () => postToPreload('ws-status', { readyState: 1 }));
        ws.addEventListener('close', () => postToPreload('ws-status', { readyState: 3 }));
        ws.addEventListener('message', (ev) => inspecionarMensagemRecebida(ev.data));
      }
      return ws;
    },
  });

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.data?.source !== 'pokeidle-hub-preload') return;
    const { cmd, args } = ev.data;

    if (cmd === 'set-auto-reload') {
      autoReloadOnUpdate = args?.enabled !== false;
    } else if (cmd === 'set-ultra-light') {
      aplicarModoUltraLight(!!args?.enabled, args?.rafMs, args);
    } else if (cmd === 'set-game-eco') {
      definirEcoJogo(typeof args?.active === 'boolean' ? args.active : undefined);
    } else if (cmd === 'scan-market') {
      if (!activeSocket || activeSocket.readyState !== 1) {
        postToPreload('scan-skip', { reason: 'desconectado' });
        return;
      }
      const agora = Date.now();
      if (agora - lastMarketQueryAt < MIN_MARKET_QUERY_MS) {
        postToPreload('scan-skip', { reason: 'cooldown' });
        return;
      }
      const cmLista = document.querySelector('#cm-lista');
      const modalAberto = !!((cmLista && cmLista.offsetParent !== null) || document.querySelector('.cm-folha'));
      if (modalAberto && args?.pausarSeAberto !== false) {
        postToPreload('scan-skip', { reason: 'mercado_aberto_manual' });
        return;
      }
      lastMarketQueryAt = agora;
      const req = {
        t: 'market.listar',
        tipo: 'pokemon',
        moeda: args?.moeda === 'todas' ? '' : (args?.moeda || ''),
        busca: String(args?.busca || ''),
        ordem: args?.ordem || 'baratos',
        criterios: [],
        elementos: [],
        tiposUnidos: true,
        categoria: '',
        soShiny: !!args?.soShiny,
        soP5: !!args?.soP5,
        soMega: !!args?.soMega,
        soLendario: false,
        soTmElemental: false,
        soTmAoe: false,
        semOutland: !!args?.semOutland,
        nivelMin: '',
        nivelMax: args?.nivelMax ? String(args.nivelMax) : '',
        potenciaMin: args?.potenciaMin ? String(args.potenciaMin) : '',
        potenciaMax: '',
        qualidadeMin: '',
        notaMin: '',
        precoMin: '',
        precoMax: '',
        ivHpMin: '', ivHpMax: '', ivAtkMin: '', ivAtkMax: '',
        ivDefMin: '', ivDefMax: '', ivSpAtkMin: '', ivSpAtkMax: '',
        ivSpDefMin: '', ivSpDefMax: '', ivSpdMin: '', ivSpdMax: '',
        pagina: 0,
        especieId: 0,
      };
      activeSocket.send(JSON.stringify(req));
      postToPreload('scan-sent', { em: agora, busca: req.busca, moeda: req.moeda });
    } else if (cmd === 'toggle-game-eco') {
      definirEcoJogo();
    } else if (cmd === 'focus-market-search') {
      try {
        const input = document.querySelector('#cm-busca');
        if (input) {
          input.value = String(args?.busca || '');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      } catch {}
    } else if (cmd === 'open-market-deal') {
      try {
        const anuncioId = Number(args?.anuncioId);
        const nome = String(args?.nome || '').trim();
        if (pendingOpenDeal?.timer) {
          clearTimeout(pendingOpenDeal.timer);
          pendingOpenDeal = null;
        }

        fecharPaineisSobrepostosMercado(false);

        // Caminho 1: delegação nativa #chat-msgs (.m-anuncio-link) -> chama abrirAnuncioNoMercado(id)
        const chatMsgs = document.querySelector('#chat-msgs');
        if (chatMsgs && Number.isSafeInteger(anuncioId) && anuncioId > 0) {
          const link = document.createElement('button');
          link.type = 'button';
          link.className = 'm-anuncio-link';
          link.dataset.anuncio = String(anuncioId);
          link.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;';
          chatMsgs.appendChild(link);
          link.click();
          link.remove();

          pendingOpenDeal = {
            anuncioId,
            nome,
            timer: setTimeout(() => {
              pendingOpenDeal = null;
              if (!document.querySelector('.cm-avulso')) {
                garantirComunidadeNaVitrinePokemon(nome, 0);
              }
            }, 1000),
          };
          return;
        }

        // Caminho 2: sem anuncioId direto -> abre Comunidade na Vitrine Pokémon, limpa filtros e busca
        garantirComunidadeNaVitrinePokemon(nome, 0);
      } catch {}
    }
  });
})();
`;

  webFrame.executeJavaScript(pageHook).catch(() => {});

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.data?.source !== 'pokeidle-hub-page') return;
    ipcRenderer.send('game:event', ev.data);
  });

  ipcRenderer.on('game:command', (_ev, cmd, args) => {
    window.postMessage({ source: 'pokeidle-hub-preload', cmd, args }, '*');
  });
}
