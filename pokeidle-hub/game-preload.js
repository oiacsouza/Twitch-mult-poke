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
  let hiddenThrottleOn = __BOOT_HIDDEN__;
  let ultraRafMinMs = __BOOT_HIDDEN__ ? (__BOOT_MINI__ ? 2200 : 1500) : (__BOOT_MINI__ ? 250 : 95);
  let bootVersao = null;
  let reloadDisparado = false;
  let pendingOpenDeal = null;
  let lastHealthSig = '';
  let lastHealthEmitAt = 0;
  let lastWsMessageAt = 0;
  let lastWsCloseCode = 0;
  let lastSocketAlertKey = '';
  let lastSocketAlertText = '';
  let inGameCaptchaOpen = false;
  let lastMobKillEmitAt = 0;
  const MIN_MARKET_QUERY_MS = 10000;
  const RE_DROP_RARE = /token|fragmento|osso|shiny/i;
  const RE_RATE_LIMIT = /devagar|muitas mensagens|slow down|rate.?limit|too many/i;
  const SOCKET_LOGIN_ALERTS = new Set(['auth.sessaoInvalida', 'auth.precisaLogin', 'conta.saiuDeTodos', 'auth.contaExcluida']);
  const SOCKET_IP_LIMIT_ALERTS = new Set(['login.limiteOnlineIp', 'login.limiteOnlineIpLista']);
  const SOCKET_ALL_ALERTS = new Set([
    'auth.sessaoInvalida', 'auth.precisaLogin', 'conta.saiuDeTodos', 'auth.contaExcluida',
    'auth.contaBanida', 'auth.ipBanido', 'auth.provedorBanido',
    'login.limiteOnlineIp', 'login.limiteOnlineIpLista', 'termos.precisaAceite',
  ]);
  let lastPlayerDeltaSig = '';
  let lastPlayerDeltaAt = 0;
  let lastPlayerDeltaLevel = 0;
  let cancelUltraRafHook = null;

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
    cancelUltraRafHook = () => {
      if (timerId) {
        window.clearTimeout(timerId);
        timerId = 0;
      }
      if (pendingCbs.size) flushRaf();
    };

    window.requestAnimationFrame = function (cb) {
      if (!ultraLightOn && !hiddenThrottleOn) return origRAF(cb);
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

  // Pausa draw calls repetitivos de Canvas 2D (#cena e sprites.mjs setInterval 220ms) enquanto a aba está oculta,
  // mas SEMPRE permite canvases offscreen (slicing de sprite sheets) e o 1º frame de sprites estáticos (zero sprite quebrado!).
  try {
    const CtxProto = window.CanvasRenderingContext2D && window.CanvasRenderingContext2D.prototype;
    if (CtxProto && !CtxProto.__pokeidleHubCanvasGuarded) {
      CtxProto.__pokeidleHubCanvasGuarded = true;
      for (const methodName of ['drawImage', 'fillRect', 'clearRect', 'strokeRect', 'fillText', 'strokeText', 'putImageData']) {
        const origFn = CtxProto[methodName];
        if (typeof origFn !== 'function') continue;
        CtxProto[methodName] = function () {
          if (hiddenThrottleOn && this.canvas && this.canvas.isConnected) {
            if (this.canvas.id === 'cena' || this.__pokeidleDrawnOnce) return;
            if (methodName === 'drawImage' || methodName === 'putImageData') this.__pokeidleDrawnOnce = true;
          }
          return origFn.apply(this, arguments);
        };
      }
    }
  } catch {}

  function aplicarModoUltraLight(enabled, rafMs, opts = {}) {
    ultraLightOn = !!enabled;
    hiddenThrottleOn = !!(opts && opts.hidden);
    try {
      if (document.documentElement) {
        document.documentElement.dataset.pokeidleHubHidden = hiddenThrottleOn ? '1' : '0';
      }
    } catch {}
    const shouldThrottle = ultraLightOn || hiddenThrottleOn;
    const parsedRaf = Number(rafMs);
    if (Number.isFinite(parsedRaf) && parsedRaf >= 30 && parsedRaf <= 2500) {
      ultraRafMinMs = parsedRaf;
    } else {
      ultraRafMinMs = hiddenThrottleOn ? 1500 : 95;
    }
    const styleId = 'pokeidle-hub-lowcpu-css';
    const headlessId = 'pokeidle-hub-headless-css';
    let st = document.getElementById(styleId);
    let stHidden = document.getElementById(headlessId);
    if (shouldThrottle) {
      try {
        if (ultraLightOn || (opts && opts.mini)) {
          if (localStorage.getItem('cfg-otimizado') !== '1') localStorage.setItem('cfg-otimizado', '1');
          if (localStorage.getItem('cfg-janelas-cenario') !== '0') localStorage.setItem('cfg-janelas-cenario', '0');
          if (localStorage.getItem('cfg-luz-horario') !== '0') localStorage.setItem('cfg-luz-horario', '0');
          if (localStorage.getItem('cfg-golpes-hud') !== '0') localStorage.setItem('cfg-golpes-hud', '0');
          if (opts && opts.mini && localStorage.getItem('cfg-audio-mudo') !== '1') localStorage.setItem('cfg-audio-mudo', '1');
        }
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
      if (hiddenThrottleOn) {
        if (!stHidden) {
          stHidden = document.createElement('style');
          stHidden.id = headlessId;
          // No PC Principal evita display:none em #cena-wrap para não disparar ResizeObserver thrashing ao trocar de aba
          stHidden.textContent = (opts && opts.mini)
            ? '#chat, #chat-painel, #p-chat, .campo-cenario, #cena-wrap, #toast, .particulas, .fx-golpe { display: none !important; } canvas { visibility: hidden !important; pointer-events: none !important; }'
            : '#toast, .particulas, .fx-golpe { display: none !important; } canvas { visibility: hidden !important; pointer-events: none !important; }';
          (document.head || document.documentElement).appendChild(stHidden);
        }
      } else if (stHidden) {
        stHidden.remove();
      }
    } else {
      if (st) st.remove();
      if (stHidden) stHidden.remove();
      if (cancelUltraRafHook) cancelUltraRafHook();
    }
  }
  if (ultraLightOn || hiddenThrottleOn) {
    const iniciarCssBoot = () => aplicarModoUltraLight(ultraLightOn, ultraRafMinMs, { hidden: __BOOT_HIDDEN__, mini: __BOOT_MINI__ });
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

  function elVisivel(el) {
    if (!el) return false;
    try {
      if (el.classList && el.classList.contains('hidden')) return false;
      if (typeof el.closest === 'function' && el.closest('.hidden')) return false;
      return true;
    } catch {
      return false;
    }
  }

  function emitirSaudePagina(force) {
    try {
      const now = Date.now();
      const pathStr = String(location.pathname || '');
      const pathLow = pathStr.toLowerCase();
      const wsReadyNow = !!(activeSocket && activeSocket.readyState === 1);
      const isLoginPath = pathLow.startsWith('/login') || pathLow.startsWith('/entrar') || pathLow.startsWith('/auth');
      const loadingEl = document.querySelector('#carregando');
      const portalEl = document.querySelector('#portal');
      const loginEl = document.querySelector('#login');
      const sessaoTomadaEl = document.querySelector('#sessao-tomada');
      const alertaContaEl = document.querySelector('#alerta-conta');
      const desafioEl = document.querySelector('#desafio-humano');

      const loadingBoot = !wsReadyNow && elVisivel(loadingEl);
      const portalVisible = elVisivel(portalEl);
      // Nunca usar document.querySelector('input[type="password"]') cego: #login-senha já existe no DOM mesmo enquanto #login está .hidden durante #carregando!
      const loginFormVisible = (portalVisible && elVisivel(loginEl))
        || (portalVisible && !loadingBoot && elVisivel(document.querySelector('#form-entrar, #login-form, .login-form')));
      const sessionTakenDom = elVisivel(sessaoTomadaEl);
      const sessionTaken = !wsReadyNow && (sessionTakenDom || lastWsCloseCode === 4001);
      const ipLimitReached = !wsReadyNow && SOCKET_IP_LIMIT_ALERTS.has(lastSocketAlertKey);
      const socketNeedsLogin = !wsReadyNow && SOCKET_LOGIN_ALERTS.has(lastSocketAlertKey);

      let alertaTextNow = lastSocketAlertText;
      if (elVisivel(alertaContaEl)) {
        const tit = String(document.querySelector('#alerta-conta-titulo')?.textContent || '').trim();
        const txt = String(document.querySelector('#alerta-conta-texto')?.textContent || '').trim();
        const merged = [tit, txt].filter(Boolean).join(': ').slice(0, 140);
        if (merged) alertaTextNow = merged;
      }

      const hasChallengePage = !!document.querySelector('#challenge-running, #cf-please-wait');
      const hasInGameCaptcha = inGameCaptchaOpen || elVisivel(desafioEl);
      const hasLoginTurnstile = loginFormVisible && !!document.querySelector('.cf-turnstile iframe, #turnstile-entrar iframe');
      const captchaRequired = hasInGameCaptcha || hasChallengePage || hasLoginTurnstile;
      const loginRequired = !wsReadyNow && !loadingBoot && !sessionTaken && !ipLimitReached && (isLoginPath || loginFormVisible || socketNeedsLogin);

      const sig = [
        loginRequired ? '1' : '0',
        captchaRequired ? '1' : '0',
        sessionTaken ? '1' : '0',
        ipLimitReached ? '1' : '0',
        loadingBoot ? '1' : '0',
        String(lastWsCloseCode || 0),
        lastSocketAlertKey,
        pathStr,
        wsReadyNow ? '1' : '0',
        invState.initialized ? '1' : '0',
      ].join('|');
      if (!force && sig === lastHealthSig && now - lastHealthEmitAt < 25000) return;
      lastHealthSig = sig;
      lastHealthEmitAt = now;
      postToPreload('page-health', {
        loginRequired,
        captchaRequired,
        sessionTaken,
        ipLimitReached,
        loadingBoot,
        wsCloseCode: lastWsCloseCode || 0,
        socketAlertKey: lastSocketAlertKey || '',
        socketAlertText: alertaTextNow || '',
        pageUrl: String(location.origin || '') + pathStr,
        wsReady: wsReadyNow,
        initialized: !!invState.initialized,
        lastWsMsgAt: lastWsMessageAt,
        ts: now,
      });
    } catch {}
  }

  // Observa também o banner oficial #aviso-versao ("Versão nova disponível")
  function checarBannerVersao() {
    const aviso = document.querySelector('#aviso-versao');
    if (aviso && !aviso.classList.contains('hidden')) {
      tentarAutoReload('banner', bootVersao, 'nova');
    }
    emitirSaudePagina(false);
  }
  const iniciarObservadorVersao = () => {
    // Polling leve evita MutationObserver(subtree) disparando em todo tick de batalha/chat
    emitirSaudePagina(true);
    setInterval(checarBannerVersao, (__BOOT_MINI__ && __BOOT_HIDDEN__) ? 15000 : 5000);
  };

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

  function encontrarBotaoMercadoJogo() {
    const direto = document.querySelector('.menu-topo button[data-modal="community"], [data-modal="community"], .menu-topo button[data-modal="market"], [data-modal="market"]');
    if (direto) return direto;
    const botoes = document.querySelectorAll('.menu-topo button, nav button, header button');
    for (const b of botoes) {
      const txt = String(b.textContent || '').trim();
      if (/^(market|mercado|comunidade)$/i.test(txt)) return b;
    }
    return null;
  }

  function preencherCampoBuscaMercado(input, nome) {
    if (!input) return false;
    input.focus();
    const val = String(nome || '').trim();
    if (val) {
      try {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(input, val);
        else input.value = val;
      } catch {
        input.value = val;
      }
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return true;
  }

  function garantirComunidadeNaVitrinePokemon(nome, tentativas = 0, meta = null) {
    if (pendingOpenDeal?.timer) {
      clearTimeout(pendingOpenDeal.timer);
      pendingOpenDeal = null;
    }
    const anuncioId = Number(meta?.anuncioId || 0);
    const tipoAlvo = String(meta?.tipo || 'pokemon').toLowerCase();
    const itemIdAlvo = Number(meta?.itemId || 0);
    const isItemLike = tipoAlvo === 'item' || tipoAlvo === 'bicicleta' || itemIdAlvo > 0;
    const modeHint = String(meta?.mode || 'search');
    const customMsg = String(meta?.message || '');
    if (tentativas > 10) {
      postToPreload('open-market-deal-result', {
        ok: false,
        mode: 'failed',
        anuncioId,
        nome: String(nome || ''),
        error: 'O PokeIdle foi exibido, mas não foi possível abrir a tela do Mercado automaticamente (nome copiado p/ Ctrl+V).',
        ts: Date.now(),
      });
      return;
    }

    fecharPaineisSobrepostosMercado(false);
    const modal = document.querySelector('#modal');
    const caixa = modal?.querySelector('.modal-caixa');
    const communityAberto = !!(modal && !modal.classList.contains('hidden') && (caixa?.dataset?.modal === 'community' || !!document.querySelector('#cm-busca')));

    if (!communityAberto) {
      const btnMercado = encontrarBotaoMercadoJogo();
      if (btnMercado) btnMercado.click();
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1, meta), 200);
      return;
    }
    if (document.querySelector('.cm-avulso')) {
      postToPreload('open-market-deal-result', {
        ok: true,
        mode: 'direct',
        anuncioId,
        nome: String(nome || ''),
        message: customMsg || ('Anúncio ' + (anuncioId ? '#' + anuncioId + ' ' : '') + 'aberto no Mercado.'),
        ts: Date.now(),
      });
      return;
    }

    const meusBtn = document.querySelector('#cm-meus.on');
    if (meusBtn) {
      meusBtn.click();
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1, meta), 160);
      return;
    }
    const favBtn = document.querySelector('#cm-favoritos.on, #cm-favoritos-atalho.on');
    if (favBtn) {
      favBtn.click();
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1, meta), 160);
      return;
    }
    const desiredTab = isItemLike ? 'item' : 'pokemon';
    const tabAlvo = document.querySelector('.cm-filtro[data-tipo="' + desiredTab + '"]');
    if (tabAlvo && !tabAlvo.classList.contains('on')) {
      tabAlvo.click();
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1, meta), 180);
      return;
    }
    if (isItemLike) {
      // Se for Bicicleta (#70080–70084) ou Fragmento (#59194, #40530, #70011–70015), seleciona categoria se disponível
      const desiredCat = (tipoAlvo === 'bicicleta' || (itemIdAlvo >= 70080 && itemIdAlvo <= 70084))
        ? 'bicicleta'
        : ((itemIdAlvo === 59194 || itemIdAlvo === 40530 || (itemIdAlvo >= 70011 && itemIdAlvo <= 70015)) ? 'fragment' : '');
      if (desiredCat) {
        const catBtn = document.querySelector('.cm-filtro[data-cat="' + desiredCat + '"], .cm-filtro[data-categoria="' + desiredCat + '"]');
        if (catBtn && !catBtn.classList.contains('on')) {
          catBtn.click();
          setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1, meta), 180);
          return;
        }
      }
      // Se o card do item já estiver renderizado na lista, clica direto para abrir as ofertas
      if (itemIdAlvo > 0) {
        const cardItem = document.querySelector('[data-item-id="' + itemIdAlvo + '"], [data-item="' + itemIdAlvo + '"]');
        if (cardItem) {
          cardItem.click();
          postToPreload('open-market-deal-result', {
            ok: true,
            mode: 'item_direct',
            anuncioId,
            itemId: itemIdAlvo,
            nome: String(nome || ''),
            message: customMsg || ('Ofertas de "' + (nome || ('Item #' + itemIdAlvo)) + '" abertas no Mercado!'),
            ts: Date.now(),
          });
          return;
        }
      }
    } else {
      const limparBtn = document.querySelector('#cm-limpar:not(.hidden)');
      if (limparBtn) {
        limparBtn.click();
        setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1, meta), 160);
        return;
      }
      const agregarBtn = document.querySelector('#cm-agregar.on');
      if (agregarBtn) {
        agregarBtn.click();
        setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1, meta), 160);
        return;
      }
    }

    const input = document.querySelector('#cm-busca, .modal-caixa input.cm-busca, .modal-caixa input[placeholder*="buscar" i]');
    if (!input && tentativas < 6) {
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, tentativas + 1, meta), 160);
      return;
    }
    if (input && nome) {
      preencherCampoBuscaMercado(input, nome);
    }
    const lista = document.querySelector('#cm-lista');
    if (lista) lista.scrollTop = 0;
    postToPreload('open-market-deal-result', {
      ok: true,
      mode: modeHint,
      anuncioId,
      itemId: itemIdAlvo,
      nome: String(nome || ''),
      message: customMsg || (nome
        ? ('Mercado aberto filtrando "' + nome + '"' + (anuncioId ? ' (#' + anuncioId + ')' : '') + '.')
        : 'Mercado aberto no PokeIdle.'),
      ts: Date.now(),
    });
  }

  function tratarRespostaAnuncioDireto(m) {
    if (!pendingOpenDeal || Number(m?.id) !== pendingOpenDeal.anuncioId) return;
    const { nome, anuncioId, tipo, itemId } = pendingOpenDeal;
    clearTimeout(pendingOpenDeal.timer);
    pendingOpenDeal = null;
    if (!m.anuncio || m.anuncio.estado !== 'aberto' || m.anuncio.tipo === 'diamante') {
      const msg = 'Anúncio #' + anuncioId + ' já foi vendido ou encerrado — abrindo busca por "' + (nome || 'item') + '" no Mercado.';
      setTimeout(() => garantirComunidadeNaVitrinePokemon(nome, 0, { anuncioId, tipo, itemId, mode: 'search_sold', message: msg }), 50);
    } else {
      postToPreload('open-market-deal-result', {
        ok: true,
        mode: 'direct',
        anuncioId,
        itemId: itemId || 0,
        nome,
        message: 'Achadinho #' + anuncioId + (nome ? ' (' + nome + ')' : '') + ' aberto no Mercado!',
        ts: Date.now(),
      });
    }
  }

  function filtrarEventosBatalha(evs) {
    const out = [];
    for (const e of evs) {
      const tipo = e && (e.k || e.tipo || e.ev);
      if (!e || !EVENTOS_BATALHA_UTEIS.has(tipo)) continue;
      if (tipo === 'morte') {
        if (e.quem !== 'selvagem' || !Array.isArray(e.drops) || !e.drops.length) continue;
        const temRaro = e.drops.some((d) =>
          d && (Number(d.itemId) === 70000 || RE_DROP_RARE.test(String(d.nome || '')))
        );
        if (!temRaro) continue;
      }
      out.push(e);
    }
    return out;
  }

  const itemCatalogMap = new Map();
  let lastRoutinesEmitAt = 0;
  let lastRoutinesSig = '';
  let pendingPassClaim = null;

  const campoState = {
    slug: '',
    centro: false,
    alvo: null,
    mobs: new Map(),
    lastTowerEmitAt: 0,
    lastTowerSig: '',
  };

  const towerCdState = {
    activeId: null,
    syncedAt: 0,
    byPokemon: {},
    speciesAttacks: {},
    speciesSpeed: {},
    speciesIdByName: {},
    speciesLoading: false,
    speciesLoaded: false,
    dirty: false,
  };

  function normNomeEspecieLocal(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\\u0300-\\u036f]/g, '')
      .toLowerCase()
      .replace(/^shiny\\s+/i, '')
      .replace(/\\s+/g, ' ')
      .trim();
  }

  function cooldownComSpeedLocal(baseMs, baseSpeed, ivSpeed) {
    const cd = Math.max(400, Number(baseMs) || 10000);
    const spd = Math.max(0, Number(baseSpeed) || 0);
    const pot = Math.min(7, spd <= 120 ? spd / 20 : 6 + (spd - 120) / 40);
    const iv = Math.min(32, Math.max(1, Math.round(Number(ivSpeed) || 16)));
    return Math.max(400, Math.round(cd * (1 - (pot * iv / 32) / 100)));
  }

  function decairRecargasTorre(now) {
    if (!towerCdState.syncedAt) {
      towerCdState.syncedAt = now;
      return;
    }
    const elapsed = Math.max(0, now - towerCdState.syncedAt);
    if (elapsed <= 0) return;
    const next = {};
    for (const pkId of Object.keys(towerCdState.byPokemon)) {
      const mMap = towerCdState.byPokemon[pkId];
      if (!mMap || typeof mMap !== 'object') continue;
      const out = {};
      let hasAny = false;
      for (const mv of Object.keys(mMap)) {
        const left = Math.max(0, (Number(mMap[mv]) || 0) - elapsed);
        if (left > 0) {
          out[mv] = Math.round(left);
          hasAny = true;
        }
      }
      if (hasAny) next[pkId] = out;
    }
    towerCdState.byPokemon = next;
    towerCdState.syncedAt = now;
  }

  function aplicarRecargasTorre(ev) {
    if (!ev || typeof ev !== 'object') return;
    const now = Date.now();
    const next = {};
    const de = ev.de != null ? String(ev.de) : (invState.campos?.activeId != null ? String(invState.campos.activeId) : null);
    if (de && ev.ativo && typeof ev.ativo === 'object') {
      const out = {};
      for (const mv of Object.keys(ev.ativo)) {
        const ms = Number(ev.ativo[mv]) || 0;
        if (ms > 0) out[mv] = Math.round(ms);
      }
      next[de] = out;
    }
    if (ev.banco && typeof ev.banco === 'object') {
      for (const pkId of Object.keys(ev.banco)) {
        const saldo = ev.banco[pkId];
        if (!saldo || typeof saldo !== 'object') continue;
        const out = {};
        for (const mv of Object.keys(saldo)) {
          const ms = Number(saldo[mv]) || 0;
          if (ms > 0) out[mv] = Math.round(ms);
        }
        next[String(pkId)] = out;
      }
    }
    towerCdState.activeId = de;
    towerCdState.byPokemon = next;
    towerCdState.syncedAt = now;
    towerCdState.dirty = true;
  }

  function registrarAtaqueJogadorTorre(moveName) {
    if (!moveName || !invState.campos?.torre || invState.campos?.noCentro) return;
    const activeId = invState.campos?.activeId;
    if (activeId == null) return;
    const now = Date.now();
    decairRecargasTorre(now);
    const key = String(activeId);
    const pk = invState.pokemons.get(key);
    const spId = pk ? Number(pk.speciesId) || 0 : 0;
    const spMoves = spId ? towerCdState.speciesAttacks[spId] : null;
    const spSpeed = spId ? (Number(towerCdState.speciesSpeed[spId]) || 60) : 60;
    const ivSpd = pk?.ivs?.speed ?? 16;
    const mvLower = String(moveName).toLowerCase();
    let baseCd = 0;
    if (Array.isArray(spMoves)) {
      const found = spMoves.find((a) => a && String(a.name || '').toLowerCase() === mvLower);
      if (found && Number(found.cooldownMs) > 0) baseCd = Number(found.cooldownMs);
    }
    if (!baseCd) {
      if (mvLower.indexOf('z-move') >= 0 || mvLower.indexOf('zmove') >= 0) {
        baseCd = pk?.zmoveInicial === true ? 42000 : 60000;
      } else if (mvLower === 'investida' || mvLower === 'tackle') {
        baseCd = 2000;
      } else {
        // Fallback conservador para golpes 600/comuns antes de creatures.json terminar de carregar
        const nomes600 = ['petal bloom', 'cyclonic tide', 'ignition point', 'massive hurricane', 'hive crush', 'toxic deluge', 'static overload', 'crossing fissure', 'meteor fists', 'mental singularity', 'crumbling rain', 'untold nightmare', 'ice time', 'endless hollow', 'alloy breaker', 'eternal dragon', 'starlight charm', 'ultimate force', 'giga impact', 'blast burn', 'hydro cannon', 'frenzy plant', 'bolt strike', 'glacial lance', 'meteor assault', 'gunk shot', 'precipice blades', 'sky attack', 'prismatic laser', 'megahorn', 'rock wrecker', 'astral barrage', 'roar of time', 'wicked blow', 'steel beam', 'light of ruin'];
        baseCd = nomes600.indexOf(mvLower) >= 0 ? 60000 : 28000;
      }
    }
    const cdMs = mvLower === 'investida' ? Math.max(400, 2000 - (Number(ivSpd) || 16) * 10) : cooldownComSpeedLocal(baseCd, spSpeed, ivSpd);
    if (!towerCdState.byPokemon[key]) towerCdState.byPokemon[key] = {};
    towerCdState.byPokemon[key][String(moveName)] = cdMs;
    towerCdState.activeId = key;
    towerCdState.dirty = true;
  }

  function carregarGolpesEspeciesTorre() {
    if (towerCdState.speciesLoaded || towerCdState.speciesLoading) return;
    towerCdState.speciesLoading = true;
    const urls = [
      '/assets/creatures.json',
      '/assets/creatures-novos.json',
      '/assets/creatures-outland-novos.json',
      '/assets/creatures-formas.json',
    ];
    Promise.all(urls.map((u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null)))
      .then((results) => {
        for (const data of results) {
          if (!data) continue;
          const list = Array.isArray(data) ? data : (Array.isArray(data.creatures) ? data.creatures : []);
          for (const c of list) {
            if (!c) continue;
            const id = Number(c.pokeId ?? c.id);
            if (!id) continue;
            if (c.name) {
              const nm = normNomeEspecieLocal(c.name);
              if (nm && !towerCdState.speciesIdByName[nm]) towerCdState.speciesIdByName[nm] = id;
            }
            if (Number(c.baseSpeed) > 0) towerCdState.speciesSpeed[id] = Number(c.baseSpeed);
            if (Array.isArray(c.attacks) && c.attacks.length) {
              towerCdState.speciesAttacks[id] = c.attacks
                .filter((a) => a && a.name && Number(a.power) > 0)
                .map((a) => ({
                  name: String(a.name),
                  power: Number(a.power) || 0,
                  type: String(a.type || c.type1 || 'NORMAL').toUpperCase(),
                  category: String(a.category || 'PHYSICAL').toUpperCase(),
                  categoriaFixa: !!a.categoriaFixa,
                  learnLevel: Number(a.learnLevel) || 1,
                  cooldownMs: Number(a.cooldownMs) || 0,
                }));
            }
          }
        }
        towerCdState.speciesLoaded = true;
        towerCdState.speciesLoading = false;
        if (invState.campos?.torre && !invState.campos?.noCentro) {
          emitirTowerState(true);
        }
      })
      .catch(() => {
        towerCdState.speciesLoading = false;
      });
  }

  function aplicarCampoMensagem(m, isInit) {
    if (!m || typeof m !== 'object') return;
    if (isInit) {
      campoState.slug = String(m.slug || '');
      campoState.centro = !!m.centro;
      campoState.mobs.clear();
      campoState.alvo = null;
    }
    for (const b of Array.isArray(m.mobs) ? m.mobs : []) {
      if (!b || b.s == null) continue;
      let e = campoState.mobs.get(b.s);
      if (!e) {
        e = { slot: b.s };
        campoState.mobs.set(b.s, e);
      }
      if (b.hp !== undefined) e.hp = Number(b.hp);
      if (b.mhp !== undefined) e.maxHp = Number(b.mhp);
      if (b.n !== undefined) e.nome = String(b.n);
      if (b.nv !== undefined) e.level = Number(b.nv);
      if (b.sh !== undefined) e.shiny = !!b.sh;
      if (b.ch !== undefined) e.chefeTorre = !!b.ch;
      if (b.x !== undefined) e.morto = !!b.x;
      if (b.tr !== undefined) e.ehTreinador = !!b.tr;
      if (b.bn !== undefined) e.ehBoneco = !!b.bn;
      if (b.ti !== undefined) e.emTreino = true;
    }
    for (const slot of Array.isArray(m.fora) ? m.fora : []) {
      campoState.mobs.delete(slot);
    }
    if (m.alvo !== undefined) campoState.alvo = m.alvo;

    if (invState.campos?.torre || /^torre/i.test(campoState.slug)) {
      emitirTowerState(isInit);
    }
  }

  function lerEquipeDoDom() {
    const out = [];
    try {
      const rows = document.querySelectorAll('#time .poke-linha[data-id]');
      for (let i = 0; i < rows.length; i++) {
        const el = rows[i];
        const rawId = el.dataset.id;
        if (rawId == null || rawId === '') continue;
        const posNum = Number(el.dataset.pos);
        const slot = Number.isInteger(posNum) && posNum >= 1 ? posNum - 1 : i;
        const txt = String(el.textContent || '').replace(/\\s+/g, ' ').trim();
        const lvMatch = txt.match(/Nv\\.?\\s*([0-9][0-9.,]*)/i);
        const level = lvMatch ? (Number(lvMatch[1].replace(/[^\\d]/g, '')) || 1) : 1;
        const hpMatch = txt.match(/([0-9][0-9.,]*)\\s*\\/\\s*([0-9][0-9.,]*)/);
        const hp = hpMatch ? Number(hpMatch[1].replace(/[^\\d]/g, '')) : null;
        const maxHp = hpMatch ? Number(hpMatch[2].replace(/[^\\d]/g, '')) : null;
        const shiny = el.classList.contains('brilho-shiny') || /\\bShiny\\b/i.test(txt) || txt.includes('✨');
        let nome = '';
        const nomeEl = el.querySelector('.pl-nome, .poke-nome, [class*="nome"]');
        if (nomeEl && nomeEl.textContent) {
          nome = String(nomeEl.textContent).replace(/✨/g, '').replace(/\\bShiny\\b/ig, '').replace(/Nv\\.?\\s*[0-9.,]+.*$/i, '').trim();
        }
        if (!nome) {
          nome = txt
            .replace(/^\\d+\\s*/, '')
            .replace(/✨/g, '')
            .replace(/\\bShiny\\b/ig, '')
            .replace(/Nv\\.?\\s*[0-9.,]+.*$/i, '')
            .trim();
        }
        out.push({
          id: normalizarAdId(rawId),
          slot,
          nome,
          level,
          hp: Number.isFinite(hp) ? hp : null,
          maxHp: Number.isFinite(maxHp) ? maxHp : null,
          shiny,
          ativo: el.classList.contains('ativo'),
        });
      }
    } catch {}
    return out;
  }

  function emitirTowerState(force) {
    if (!invState.initialized && !document.querySelector('#time .poke-linha[data-id]')) return;
    const now = Date.now();
    const minInterval = towerCdState.dirty ? 320 : 450;
    if (!force && now - campoState.lastTowerEmitAt < minInterval) return;

    const c = invState.campos || {};
    const torre = c.torre && typeof c.torre === 'object' ? c.torre : null;
    const inTower = !!torre && !c.noCentro;
    if (inTower && !towerCdState.speciesLoaded && !towerCdState.speciesLoading) {
      carregarGolpesEspeciesTorre();
    }

    const mobs = [];
    if (inTower) {
      for (const m of campoState.mobs.values()) {
        if (!m || m.ehTreinador || m.ehBoneco || m.emTreino) continue;
        if (m.morto || (m.hp != null && m.hp <= 0)) continue;
        const mNm = normNomeEspecieLocal(m.nome || '');
        const mSpId = Number(m.speciesId) || (mNm ? (towerCdState.speciesIdByName[mNm] || 0) : 0);
        mobs.push({
          slot: m.slot,
          speciesId: mSpId || undefined,
          nome: m.nome || '',
          level: Number(m.level) || 0,
          hp: m.hp ?? null,
          maxHp: m.maxHp ?? null,
          chefeTorre: !!m.chefeTorre,
          morto: !!m.morto,
        });
      }
    }

    const pokemons = [];
    if (inTower) {
      const byId = new Map();
      const activeIdStr = c.activeId != null ? String(c.activeId) : null;
      for (const pk of invState.pokemons.values()) {
        if (!pk || pk.id == null) continue;
        // Apenas os 5 Pokémon já na Equipe (slot != null) — não lê nem mexe no Depot durante a Torre
        if (pk.slot == null && (activeIdStr == null || String(pk.id) !== activeIdStr)) continue;
        byId.set(String(pk.id), {
          id: pk.id,
          speciesId: Number(pk.speciesId) || 0,
          nome: String(pk.nome || pk.name || ''),
          level: Number(pk.level) || 1,
          hp: pk.hp != null ? Number(pk.hp) : null,
          maxHp: pk.maxHp != null ? Number(pk.maxHp) : null,
          potencia: Number(pk.potencia) || 1,
          quality: Number(pk.quality ?? pk.qualidade) || 1,
          shiny: !!pk.shiny,
          starter: !!pk.starter,
          slot: pk.slot ?? null,
          tmElemental: pk.tmElemental ?? pk.tm_elemental ?? null,
          tmFisico: typeof pk.tmFisico === 'boolean' ? pk.tmFisico : null,
          zmoveInicial: pk.zmoveInicial === true,
          tmAoe: !!(pk.tmAoe ?? pk.tm_aoe),
          ivs: pk.ivs || null,
          iv: pk.iv ?? pk.ivTotal ?? null,
          refino: pk.refino || null,
        });
      }
      // Fallback/reforço direto do DOM (#time): garante que TODOS os 5 Pokémon da equipe apareçam mesmo se o welcome foi perdido ou pkParcial atualizou só o ativo
      const domTeam = lerEquipeDoDom();
      for (const d of domTeam) {
        const key = String(d.id);
        const existing = byId.get(key);
        const invPk = invState.pokemons.get(key);
        if (existing) {
          if (existing.slot == null) existing.slot = d.slot;
          if (!existing.nome && d.nome) existing.nome = d.nome;
          if (existing.hp == null && d.hp != null) existing.hp = d.hp;
          if (existing.maxHp == null && d.maxHp != null) existing.maxHp = d.maxHp;
        } else if (invPk) {
          byId.set(key, {
            id: invPk.id,
            speciesId: Number(invPk.speciesId) || 0,
            nome: String(invPk.nome || invPk.name || d.nome || ''),
            level: Number(invPk.level) || d.level || 1,
            hp: invPk.hp != null ? Number(invPk.hp) : d.hp,
            maxHp: invPk.maxHp != null ? Number(invPk.maxHp) : d.maxHp,
            potencia: Number(invPk.potencia) || 1,
            quality: Number(invPk.quality ?? invPk.qualidade) || 1,
            shiny: !!invPk.shiny || !!d.shiny,
            starter: !!invPk.starter,
            slot: invPk.slot != null ? Number(invPk.slot) : d.slot,
            tmElemental: invPk.tmElemental ?? invPk.tm_elemental ?? null,
            tmFisico: typeof invPk.tmFisico === 'boolean' ? invPk.tmFisico : null,
            zmoveInicial: invPk.zmoveInicial === true,
            tmAoe: !!(invPk.tmAoe ?? invPk.tm_aoe),
            ivs: invPk.ivs || null,
            iv: invPk.iv ?? invPk.ivTotal ?? null,
            refino: invPk.refino || null,
          });
        } else {
          byId.set(key, {
            id: d.id,
            speciesId: 0,
            nome: d.nome || '',
            level: d.level || 1,
            hp: d.hp,
            maxHp: d.maxHp,
            potencia: 1,
            quality: 1.05,
            shiny: !!d.shiny,
            starter: false,
            slot: d.slot,
            tmElemental: null,
            tmFisico: null,
            zmoveInicial: false,
            tmAoe: false,
            ivs: null,
            iv: null,
            refino: null,
          });
        }
      }
      for (const item of byId.values()) pokemons.push(item);
      pokemons.sort((a, b) => ((a.slot ?? 99) - (b.slot ?? 99)));
    }

    // Cooldowns atuais e golpes apenas dos 5 Pokémon da equipe (payload compacto)
    let cooldownsByPokemon = null;
    let cooldownsSyncedAt = 0;
    const attacksBySpecies = {};
    if (inTower) {
      decairRecargasTorre(now);
      cooldownsSyncedAt = towerCdState.syncedAt || now;
      cooldownsByPokemon = {};
      for (const p of pokemons) {
        const key = String(p.id);
        cooldownsByPokemon[key] = Object.assign({}, towerCdState.byPokemon[key] || {});
        if (p.speciesId && towerCdState.speciesAttacks[p.speciesId]) {
          attacksBySpecies[p.speciesId] = towerCdState.speciesAttacks[p.speciesId];
        }
      }
      // Envia também os golpes reais das espécies inimigas vivas no andar (cobertura 4x e imunidade 0x!)
      for (const mb of mobs) {
        const sid = Number(mb.speciesId) || 0;
        if (sid && !attacksBySpecies[sid] && towerCdState.speciesAttacks[sid]) {
          attacksBySpecies[sid] = towerCdState.speciesAttacks[sid];
        }
      }
    }

    const sig = JSON.stringify([
      inTower,
      !!c.noCentro,
      torre?.andar ?? null,
      torre?.alvo ?? null,
      torre?.escolha?.tipo ?? null,
      torre?.escolha?.ate ?? null,
      torre?.bonus?.andar ?? null,
      torre?.bonus?.tipo ?? null,
      Array.isArray(torre?.aoe) ? torre.aoe.map(String) : [],
      c.activeId ?? null,
      campoState.alvo ?? null,
      mobs.map((x) => String(x.slot) + ':' + x.nome + ':' + (x.chefeTorre ? 1 : 0) + ':' + (x.hp != null && x.maxHp ? Math.round((x.hp / x.maxHp) * 10) : -1)),
      pokemons.map((p) => String(p.id) + ':' + String(p.slot ?? '-') + ':' + (p.hp != null && p.maxHp ? Math.round((p.hp / p.maxHp) * 40) : (p.hp != null && p.hp <= 0 ? 0 : -1))),
    ]);
    if (!force && !towerCdState.dirty && sig === campoState.lastTowerSig) return;
    campoState.lastTowerSig = sig;
    campoState.lastTowerEmitAt = now;
    towerCdState.dirty = false;

    postToPreload('tower-state', {
      inTower,
      noCentro: !!c.noCentro,
      torre: torre ? {
        andar: Number(torre.andar) || 0,
        alvo: Number(torre.alvo) || 0,
        rotacao: Number(torre.rotacao) || 0,
        aoe: Array.isArray(torre.aoe) ? torre.aoe : [],
        bonus: torre.bonus && typeof torre.bonus === 'object' ? { andar: Number(torre.bonus.andar) || 0, tipo: String(torre.bonus.tipo || '') } : null,
        escolha: torre.escolha && typeof torre.escolha === 'object' ? { tipo: String(torre.escolha.tipo || ''), ate: Number(torre.escolha.ate) || 0 } : null,
      } : null,
      trainerLevel: Number(c.level) || 0,
      activeId: c.activeId ?? null,
      postoIds: [...invState.postoIds],
      alvoSlot: campoState.alvo,
      mobs,
      pokemons,
      cooldownsByPokemon,
      cooldownsSyncedAt,
      attacksBySpecies,
    });
  }

  function executarTrocaTorreNoJogo(action) {
    if (!activeSocket || activeSocket.readyState !== 1) {
      postToPreload('tower-swap-sent', { ok: false, error: 'WebSocket desconectado.' });
      return;
    }
    if (!action || action.kind !== 'activate' || action.targetId == null) return;
    const invPk = invState.pokemons.get(String(action.targetId));
    const targetId = invPk ? invPk.id : normalizarAdId(action.targetId);
    // Na Torre só alterna entre os Pokémon da Equipe (team.active), nunca mexe no Depot
    activeSocket.send(JSON.stringify({ t: 'team.active', pokemonId: targetId }));
    postToPreload('tower-swap-sent', { ok: true, action });
  }

  function executarEscolhaTorreNoJogo(choice) {
    if (!activeSocket || activeSocket.readyState !== 1) {
      postToPreload('tower-choice-sent', { ok: false, error: 'WebSocket desconectado.' });
      return;
    }
    const opcao = String(choice?.opcao || '').trim().toLowerCase();
    if (!opcao || !['cura', 'reviver', 'aoe', 'dano', 'defesa'].includes(opcao)) return;
    const pkt = { t: 'torre.escolher', opcao };
    if ((opcao === 'aoe' || opcao === 'reviver') && choice?.pokemonId != null) {
      const invPk = invState.pokemons.get(String(choice.pokemonId));
      pkt.pokemonId = invPk ? invPk.id : normalizarAdId(choice.pokemonId);
    }
    activeSocket.send(JSON.stringify(pkt));
    postToPreload('tower-choice-sent', { ok: true, opcao, pokemonId: pkt.pokemonId ?? null });
  }

  function registrarCatalogoItens(m) {
    if (!m || typeof m !== 'object') return;
    if (Array.isArray(m.itensNossos)) {
      for (const it of m.itensNossos) {
        if (!it || it.id == null) continue;
        const id = Number(it.id);
        itemCatalogMap.set(id, {
          id,
          nome: String(it.nome || it.name || ('Item #' + id)),
          category: String(it.category || it.categoria || ''),
          npcPrice: Number(it.npcPrice) || 0,
        });
      }
    }
    const cat = m.mercado?.catalogo || m.dados?.mercado?.catalogo;
    if (Array.isArray(cat)) {
      for (const it of cat) {
        if (!it || it.id == null) continue;
        const id = Number(it.id);
        const prev = itemCatalogMap.get(id) || { id };
        itemCatalogMap.set(id, {
          id,
          nome: String(it.nome || it.name || prev.nome || ('Item #' + id)),
          category: String(it.categoria || it.category || prev.category || ''),
          npcPrice: Number(prev.npcPrice) || 0,
        });
      }
    }
  }

  function resolverNomeItem(itemId, fallback) {
    const id = Number(itemId) || 0;
    if (fallback && String(fallback).trim()) return String(fallback).trim();
    const meta = id > 0 ? itemCatalogMap.get(id) : null;
    if (meta && meta.nome) return meta.nome;
    return id > 0 ? ('Item #' + id) : 'Item';
  }

  function extrairDropsEventosBatalha(evs) {
    const drops = [];
    const zone = String(invState.campos?.huntSlug || '');
    for (const e of evs) {
      if (!e) continue;
      const tipo = e.k || e.tipo || e.ev;
      if (tipo === 'votoCreditado') {
        postToPreload('idlehub-vote-credited', { qtd: Number(e.qtd) || 1, ts: Date.now() });
      }
      if (tipo === 'morte' && e.quem === 'selvagem' && Array.isArray(e.drops) && e.drops.length) {
        for (const d of e.drops) {
          if (!d) continue;
          const itemId = Number(d.itemId ?? d.id) || 0;
          const qtd = Math.max(1, Number(d.qtd ?? d.qty ?? 1));
          drops.push({
            itemId,
            nome: resolverNomeItem(itemId, d.nome || d.name),
            qtd,
            zone,
            collected: true,
            source: String(e.nome || 'selvagem'),
            ts: Date.now(),
          });
        }
      }
    }
    return drops;
  }

  let lastItemCatalogSentSig = '';
  function emitirRoutinesState(force) {
    if (!invState.initialized) return;
    const now = Date.now();
    const minEmitMs = hiddenThrottleOn ? 5500 : 3500;
    if (!force && now - lastRoutinesEmitAt < minEmitMs) return;
    const c = invState.campos || {};
    const loja = c.loja && typeof c.loja === 'object' ? c.loja : {};
    const auto = c.automation && typeof c.automation === 'object' ? c.automation : null;
    const passe = c.passe && typeof c.passe === 'object' ? c.passe : null;
    const items = c.items && typeof c.items === 'object' ? c.items : null;
    const tw = c.twitch && typeof c.twitch === 'object' ? c.twitch : null;
    const kk = c.kick && typeof c.kick === 'object' ? c.kick : null;
    const zone = String(c.huntSlug || '');

    const catalogSig = String(itemCatalogMap.size) + ':' + (items ? Object.keys(items).length : 0);
    let relevantCatalog = null;
    if (force || catalogSig !== lastItemCatalogSentSig) {
      relevantCatalog = [];
      for (const it of itemCatalogMap.values()) {
        if (
          it.category === 'heal' ||
          it.category === 'revive' ||
          (items && items[it.id] > 0) ||
          it.id === 70000 ||
          it.id === 70070
        ) {
          relevantCatalog.push(it);
        }
      }
      lastItemCatalogSentSig = catalogSig;
    }

    const activeIdStr = c.activeId != null ? String(c.activeId) : null;
    const partyPokemons = [];
    for (const pk of invState.pokemons.values()) {
      if (!pk) continue;
      const isActive = activeIdStr != null && String(pk.id) === activeIdStr;
      if (isActive || pk.slot != null) {
        partyPokemons.push({
          id: String(pk.id),
          speciesId: Number(pk.speciesId) || 0,
          nome: String(pk.nome || pk.name || pk.nickname || pk.apelido || ''),
          level: Number(pk.level) || 1,
          xp: pk.xp != null ? Number(pk.xp) : null,
          xpNivel: pk.xpNivel != null ? Number(pk.xpNivel) : null,
          xpProximo: pk.xpProximo != null ? Number(pk.xpProximo) : null,
          slot: pk.slot != null ? Number(pk.slot) : null,
          active: isActive,
          shiny: !!pk.shiny,
          potencia: Number(pk.potencia) || 1,
          quality: pk.quality ?? pk.qualidade ?? null,
          ivs: pk.ivs && typeof pk.ivs === 'object' ? pk.ivs : null,
          refino: pk.refino && typeof pk.refino === 'object' ? pk.refino : null,
          stats: pk.stats && typeof pk.stats === 'object' ? pk.stats : null,
          xpShareHeld: !!pk.xpShareHeld,
          tmAoe: !!pk.tmAoe,
          tmElemental: pk.tmElemental || null,
        });
      }
    }
    partyPokemons.sort((a, b) => (Number(b.active) - Number(a.active)) || ((a.slot ?? 99) - (b.slot ?? 99)));

    const ds = c.diaSazonal && typeof c.diaSazonal === 'object' ? {
      tipo: c.diaSazonal.tipo ? String(c.diaSazonal.tipo).toUpperCase() : null,
      fim: Number(c.diaSazonal.fim) || 0,
      ultimos3: Array.isArray(c.diaSazonal.ultimos3) ? c.diaSazonal.ultimos3.slice(0, 3).map((x) => String(x).toUpperCase()) : [],
    } : null;

    const payload = {
      zone,
      noCentro: !!c.noCentro,
      inTower: !!(c.torre && !c.noCentro),
      inSafari: !!c.safari?.dentro,
      inBoss: !!c.boss?.arena,
      inMistico: !!c.mistico,
      outlandTier: Number(c.outlandTier) || 0,
      diaSazonal: ds,
      bonusXp: c.bonusXp && typeof c.bonusXp === 'object' ? c.bonusXp : null,
      ginasiosPodio: c.ginasiosPodio ?? c.ginasios ?? null,
      medianaServidor: Number(loja.medianaServidor) || 0,
      alvoAtrasados: Number(loja.alvoAtrasados) || 0,
      evento: c.evento && typeof c.evento === 'object' ? {
        xpTreinadorPct: Number(c.evento.xpTreinadorPct) || 0,
        xpPokemonPct: Number(c.evento.xpPokemonPct) || 0,
        farmPct: Number(c.evento.farmPct) || 0,
        terminaEm: Number(c.evento.terminaEm) || 0,
        minutos: Number(c.evento.minutos) || 0,
      } : null,
      extBestXpSlug: invState.extBestXpSlug || '',
      pvpAutoFila: typeof auto?.pvpAutoFila === 'boolean' ? auto.pvpAutoFila : null,
      pvpEmFila: typeof c.pvp?.fila?.na === 'boolean' ? c.pvp.fila.na : null,
      level: Number(c.level) || 0,
      nick: String(c.nick || ''),
      serverOffsetMs: invState.serverOffsetMs || 0,
      guildBonusPct: Number(c.guildBonusPct ?? c.guild?.bonusPct ?? 0) || 0,
      bicicleta: c.bicicleta && typeof c.bicicleta === 'object' ? {
        equipada: c.bicicleta.equipada ?? null,
        equipadaRar: c.bicicleta.equipadaRar ?? null,
        qtd: Array.isArray(c.bicicleta.lista) ? c.bicicleta.lista.length : 0,
      } : null,
      partyPokemons: partyPokemons.slice(0, 6),
      vip: {
        ativo: !!loja.vip,
        vipAte: Number(loja.vipAte) || 0,
      },
      passe: passe ? {
        ultimo: passe.ultimo ?? null,
        degrau: Number(passe.degrau) || 0,
        vipAte: Number(passe.vipAte) || 0,
        ultimoVip: passe.ultimoVip ?? null,
        ciclos: Number(passe.ciclos) || 0,
        total: Number(passe.total) || 0,
      } : null,
      automation: auto ? {
        autoPotion: typeof auto.autoPotion === 'boolean' ? auto.autoPotion : null,
        autoRevive: typeof auto.autoRevive === 'boolean' ? auto.autoRevive : null,
        autoVoltarHunt: typeof auto.autoVoltarHunt === 'boolean' ? auto.autoVoltarHunt : null,
        pvpAutoFila: typeof auto.pvpAutoFila === 'boolean' ? auto.pvpAutoFila : null,
        autoBallAteCapturar: !!auto.autoBallAteCapturar,
        autoBallSemParar: !!auto.autoBallSemParar,
        potionIds: Array.isArray(auto.potionIds) ? auto.potionIds.slice(0, 12) : [],
        reviveIds: Array.isArray(auto.reviveIds) ? auto.reviveIds.slice(0, 12) : [],
        hpLimiar: auto.hpLimiar != null ? Number(auto.hpLimiar) : null,
      } : null,
      items: items ? Object.assign({}, items) : null,
      itemCatalog: relevantCatalog ? relevantCatalog.slice(0, 260) : undefined,
      twitch: tw ? {
        vinculado: !!(tw.vinculado ?? tw.login),
        login: tw.login ? String(tw.login) : '',
        pct: Number(tw.pct) || 0,
        bonus: tw.bonus && typeof tw.bonus === 'object' ? Object.assign({}, tw.bonus) : {},
        oficiaisLive: Array.isArray(tw.oficiais) ? tw.oficiais.filter((o) => o && o.ativo !== false && o.aoVivo).map((o) => ({ login: String(o.login || '').toLowerCase(), nome: String(o.nome || o.login || '') })) : [],
      } : null,
      kick: kk ? {
        vinculado: !!(kk.vinculado ?? kk.login),
        login: kk.login ? String(kk.login) : '',
        pct: Number(kk.pct) || 0,
        minutos: Number(kk.minutos) || 60,
        bonus: kk.bonus && typeof kk.bonus === 'object' ? Object.assign({}, kk.bonus) : {},
        recompensas: Array.isArray(kk.recompensas) ? kk.recompensas.map((r) => ({ tipo: String(r.tipo || ''), custo: Number(r.custo) || 0 })) : [],
        oficiais: Array.isArray(kk.oficiais) ? kk.oficiais.map((o) => ({ slug: String(o.slug || o.login || '').toLowerCase(), nome: String(o.nome || o.slug || ''), ativo: o.ativo !== false, aoVivo: !!o.aoVivo })) : [],
      } : null,
    };

    const sig = JSON.stringify([payload.zone, payload.noCentro, payload.inTower, payload.inSafari, payload.inBoss, payload.inMistico, payload.diaSazonal?.tipo, payload.evento, payload.extBestXpSlug, payload.pvpAutoFila, payload.pvpEmFila, payload.level, payload.guildBonusPct, payload.bicicleta, payload.vip, payload.passe, payload.automation, payload.items, payload.partyPokemons, payload.twitch?.bonus, payload.kick?.bonus, payload.kick?.oficiais]);
    if (!force && sig === lastRoutinesSig) return;
    lastRoutinesSig = sig;
    lastRoutinesEmitAt = now;
    postToPreload('routines-state', payload);
  }

  async function consultarVotoIdleHubNaPagina() {
    try {
      const raw = localStorage.getItem('sessao');
      const sess = raw ? JSON.parse(raw) : null;
      if (!sess || !sess.token) {
        postToPreload('idlehub-vote-state', { ok: false, error: 'Sessão do jogo não encontrada (faça login).' });
        return;
      }
      const r = await fetch('/idlehub/me', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: sess.token }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        postToPreload('idlehub-vote-state', { ok: false, error: String(d?.erro || ('HTTP ' + r.status)) });
        return;
      }
      postToPreload('idlehub-vote-state', {
        ok: true,
        ativo: d.ativo !== false,
        esperaMs: Number(d.esperaMs) || 0,
        url: String(d.url || ''),
        votos: Number(d.votos) || 0,
        diamantes: Number(d.diamantes) || 0,
        noPar: Number(d.noPar) || 0,
        votosPorDiamante: Number(d.votosPorDiamante) || 0,
        porPar: Number(d.porPar) || 0,
        fetchedAt: Date.now(),
      });
    } catch (e) {
      postToPreload('idlehub-vote-state', { ok: false, error: String(e?.message || 'Falha ao consultar IdleHub') });
    }
  }

  const invState = {
    initialized: false,
    campos: {},
    pokemons: new Map(),
    pvpIds: new Set(),
    pvpTimeIds: [],
    pvpCasas: {},
    pvpInQueue: false,
    lastPvpSaveAt: 0,
    pendingPvpSave: false,
    pendingPvpSavePayload: null,
    postoIds: new Set(),
    mercado: {},
    serverOffsetMs: 0,
    lastEmitAt: 0,
    lastAutoSellWsAt: 0,
    lastMeusSyncAt: 0,
    meusSynced: false,
    extBestXpSlug: '',
    extBestXpAt: 0,
    lastHuntSelectAt: 0,
    flipSeq: 9100000,
    flipRateLimitUntil: 0,
    lastFlipQueryAt: 0,
    pendingFlipBuy: null,
    lastFlipEvolveAt: 0,
    lastHouseAction: null,
  };

  function agendarCalculoMelhorXpHunt() {
    try {
      if (__BOOT_MINI__ || __BOOT_HIDDEN__) return;
      const now = Date.now();
      if (now - invState.extBestXpAt < 60000) return;
      const pih = window.__pokeidleHunt;
      if (!pih || !pih.calculo || !pih.calculo.pronto || !pih.calculo.pronto() || !pih.carregarJogo || !pih.engine) return;
      const pk = pih.calculo.pkAtivo();
      if (!pk || !pk.stats) return;
      invState.extBestXpAt = now;
      pih.carregarJogo().then((jogo) => {
        try {
          const ctx = pih.calculo.contexto(jogo, pk);
          const res = pih.engine.analisar(pk, ctx, { ordem: 'xp', soLiberadas: true, regiao: '' });
          const melhor = (res && Array.isArray(res.linhas) ? res.linhas : []).find((l) => l && !l.inviavel && l.liberada !== false && l.regiao !== 'outland' && l.area !== 'outland');
          if (melhor && melhor.slug && melhor.slug !== invState.extBestXpSlug) {
            invState.extBestXpSlug = String(melhor.slug);
            emitirRoutinesState(true);
          }
        } catch {}
      }).catch(() => {});
    } catch {}
  }

  function extrairIdsLista(val) {
    const out = new Set();
    if (!Array.isArray(val)) return out;
    for (const item of val) {
      const raw = item && typeof item === 'object' ? (item.id ?? item.pokemonId) : item;
      if (raw != null && raw !== '') out.add(String(raw));
    }
    return out;
  }

  function extrairIdOrdenadoLista(val) {
    const out = [];
    if (!Array.isArray(val)) return out;
    for (const item of val) {
      const raw = item && typeof item === 'object' ? (item.id ?? item.pokemonId) : item;
      if (raw != null && raw !== '') out.push(raw);
    }
    return out;
  }

  function normalizarMapaCasasLocal(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [k, v] of Object.entries(raw)) {
      const n = Number(v);
      if (Number.isInteger(n) && n >= 0 && n < 30) out[String(k)] = n;
    }
    return out;
  }

  function emitirInventorySync(force) {
    if (!invState.initialized) return;
    const now = Date.now();
    const minGapMs = hiddenThrottleOn ? 12000 : 4000;
    if (!force && now - invState.lastEmitAt < minGapMs) return;
    invState.lastEmitAt = now;
    const casasRaw = invState.campos.casa?.lista ?? invState.campos.eu?.casa?.lista ?? invState.campos.casas?.lista;
    const casas = Array.isArray(casasRaw)
      ? casasRaw.filter((c) => c && c.id != null).map((c) => ({
          id: Number(c.id),
          rar: String(c.rar || 'comum'),
          emUso: c.emUso !== false,
          anunciada: !!c.anunciada,
          postos: Array.isArray(c.postos) ? c.postos.map((x) => (x != null && x !== '' ? x : null)) : [],
        }))
      : [];
    const pokemons = [];
    for (const pk of invState.pokemons.values()) {
      pokemons.push({
        id: pk.id,
        speciesId: pk.speciesId,
        nome: pk.nome || pk.name || null,
        level: pk.level,
        xp: pk.xp != null ? Number(pk.xp) : null,
        xpNivel: pk.xpNivel != null ? Number(pk.xpNivel) : null,
        xpProximo: pk.xpProximo != null ? Number(pk.xpProximo) : null,
        potencia: pk.potencia,
        quality: pk.quality ?? pk.qualidade ?? null,
        nota: pk.nota ?? null,
        shiny: !!pk.shiny,
        starter: !!pk.starter,
        slot: pk.slot ?? null,
        heldItemId: pk.heldItemId ?? null,
        skinVestida: !!pk.skinVestida,
        xpShareHeld: !!pk.xpShareHeld,
        outland: typeof pk.outland === 'boolean' ? pk.outland : undefined,
        nickname: pk.nickname || pk.apelido || null,
        refino: pk.refino || null,
        tmElemental: pk.tmElemental || null,
        tmAoe: !!pk.tmAoe,
        iv: pk.iv ?? pk.ivTotal ?? null,
        ivSum: pk.ivSum ?? pk.ivsTotal ?? null,
        ivs: pk.ivs || null,
      });
    }
    postToPreload('inventory-sync', {
      activeId: invState.campos.activeId ?? null,
      gold: Number(invState.campos.gold ?? 0),
      pvpIds: [...invState.pvpIds],
      pvpTimeIds: [...invState.pvpTimeIds],
      pvpCasas: { ...invState.pvpCasas },
      pvpAutoFila: typeof invState.campos?.automation?.pvpAutoFila === 'boolean' ? invState.campos.automation.pvpAutoFila : null,
      postoIds: [...invState.postoIds],
      casas,
      mercado: invState.mercado || {},
      items: invState.campos?.items ? Object.assign({}, invState.campos.items) : {},
      serverOffsetMs: invState.serverOffsetMs || 0,
      meusSynced: !!invState.meusSynced,
      pokemons,
    });
  }

  function atualizarInventarioLocal(m) {
    const srvNow = Number(m?.agora ?? m?.servidorAgora ?? m?.estado?.agora);
    if (Number.isFinite(srvNow) && srvNow > 1e12) {
      invState.serverOffsetMs = Date.now() - srvNow;
    }
    if (m?.t === 'welcome') {
      registrarCatalogoItens(m);
      if (Array.isArray(m.hunts) && m.hunts.length) {
        try {
          const huntsCompact = m.hunts
            .filter((h) => h && h.slug)
            .map((h) => ({
              slug: String(h.slug),
              nome: String(h.nome || h.slug),
              area: String(h.area || ''),
              regiao: String(h.regiao || h.area || ''),
              nivel: Number(h.nivel) || 1,
            }));
          postToPreload('hunts-catalog', { hunts: huntsCompact, ts: Date.now() });

          const huntsFull = m.hunts
            .filter((h) => h && h.slug)
            .map((h) => ({
              slug: String(h.slug),
              nome: String(h.nome || h.slug),
              area: String(h.area || ''),
              regiao: String(h.regiao || h.area || ''),
              nivel: Number(h.nivel) || 1,
              totalSpawns: Number(h.totalSpawns) || 0,
              especies: Array.isArray(h.especies)
                ? h.especies.filter((e) => e && Number(e.pokeId) > 0).map((e) => ({ pokeId: Number(e.pokeId), pontos: Number(e.pontos) || 1 }))
                : [],
            }));
          postToPreload('hunts-full-catalog', {
            hunts: huntsFull,
            consts: {
              tabelaTipos: m.tabelaTipos && typeof m.tabelaTipos === 'object' ? m.tabelaTipos : {},
              ampliacaoHunt: Number(m.ampliacaoHunt) || 1.5,
              multHpSelvagem: Number(m.multHpSelvagem) || 5,
              multDanoSelvagem: Number(m.multDanoSelvagem) || 1.8,
              tiposBoost: Array.isArray(m.tiposBoost) ? m.tiposBoost : [],
            },
            ts: Date.now(),
          });
        } catch {}
      }
      if (m.mercado && typeof m.mercado === 'object') {
        invState.mercado = Object.assign({}, m.mercado);
      }
    }
    const parcial = m?.estado;
    if (!parcial || typeof parcial !== 'object') return;

    const { cheio, pokemons: lista, pkMud, pkParcial, pkFora, dexMud, dexFora, ...resto } = parcial;
    if (cheio || !invState.initialized) {
      if (cheio) {
        invState.campos = resto;
      } else {
        Object.assign(invState.campos, resto);
      }
      if (Array.isArray(lista)) {
        invState.pokemons = new Map(
          lista.filter((k) => k && k.id != null).map((k) => [String(k.id), k])
        );
      }
      if (Array.isArray(pkMud)) {
        for (const k of pkMud) if (k && k.id != null) invState.pokemons.set(String(k.id), k);
      }
      if (Array.isArray(pkParcial)) {
        for (const r of pkParcial) {
          if (!r || r.id == null) continue;
          const prev = invState.pokemons.get(String(r.id));
          if (prev) invState.pokemons.set(String(r.id), Object.assign({}, prev, r));
        }
      }
      if (Array.isArray(pkFora)) {
        for (const id of pkFora) invState.pokemons.delete(String(id));
      }
      invState.initialized = true;
    } else {
      const prevItems = invState.campos.items;
      const prevAuto = invState.campos.automation;
      const prevLoja = invState.campos.loja;
      const prevCasa = invState.campos.casa;
      const prevBici = invState.campos.bicicleta;
      const prevTorre = invState.campos.torre;
      Object.assign(invState.campos, resto);
      if (resto.bicicleta && typeof resto.bicicleta === 'object' && prevBici && typeof prevBici === 'object') {
        invState.campos.bicicleta = Object.assign({}, prevBici, resto.bicicleta);
      }
      if (resto.torre && typeof resto.torre === 'object' && prevTorre && typeof prevTorre === 'object') {
        const mergedTorre = Object.assign({}, resto.torre);
        const sameFloor = Number(mergedTorre.andar) === Number(prevTorre.andar);
        if (!mergedTorre.escolha && prevTorre.escolha && sameFloor && mergedTorre.subirEm == null && Number(prevTorre.escolha.ate) > Date.now()) {
          mergedTorre.escolha = prevTorre.escolha;
        }
        if (!Array.isArray(mergedTorre.aoe) && Array.isArray(prevTorre.aoe)) {
          mergedTorre.aoe = prevTorre.aoe;
        }
        invState.campos.torre = mergedTorre;
      }
      if (resto.items && typeof resto.items === 'object' && prevItems && typeof prevItems === 'object') {
        invState.campos.items = Object.assign({}, prevItems, resto.items);
      }
      if (resto.automation && typeof resto.automation === 'object' && prevAuto && typeof prevAuto === 'object') {
        invState.campos.automation = Object.assign({}, prevAuto, resto.automation);
      }
      if (resto.loja && typeof resto.loja === 'object' && prevLoja && typeof prevLoja === 'object') {
        invState.campos.loja = Object.assign({}, prevLoja, resto.loja);
      }
      if (resto.casa && typeof resto.casa === 'object' && prevCasa && typeof prevCasa === 'object') {
        invState.campos.casa = Object.assign({}, prevCasa, resto.casa);
      }
      if (Array.isArray(lista)) {
        invState.pokemons = new Map(
          lista.filter((k) => k && k.id != null).map((k) => [String(k.id), k])
        );
      }
      let pkMudEstrutural = false;
      if (Array.isArray(pkMud)) {
        for (const k of pkMud) {
          if (!k || k.id == null) continue;
          const prev = invState.pokemons.get(String(k.id));
          if (!prev || prev.slot !== k.slot || prev.speciesId !== k.speciesId || !!prev.shiny !== !!k.shiny) {
            pkMudEstrutural = true;
          }
          invState.pokemons.set(String(k.id), k);
        }
      }
      if (Array.isArray(pkParcial)) {
        for (const r of pkParcial) {
          if (!r || r.id == null) continue;
          const prev = invState.pokemons.get(String(r.id));
          if (prev) invState.pokemons.set(String(r.id), Object.assign({}, prev, r));
        }
      }
      if (Array.isArray(pkFora)) {
        for (const id of pkFora) invState.pokemons.delete(String(id));
      }
      invState._lastPkMudEstrutural = pkMudEstrutural;
    }

    if (resto.mercado && typeof resto.mercado === 'object') {
      invState.mercado = Object.assign({}, invState.mercado, resto.mercado);
    }
    if (Array.isArray(invState.campos.pvpTime)) {
      invState.pvpTimeIds = extrairIdOrdenadoLista(invState.campos.pvpTime);
      invState.pvpIds = extrairIdsLista(invState.campos.pvpTime);
    } else if (Array.isArray(invState.campos.pvp?.time)) {
      invState.pvpTimeIds = extrairIdOrdenadoLista(invState.campos.pvp.time);
      invState.pvpIds = extrairIdsLista(invState.campos.pvp.time);
    }
    if (invState.campos.pvpCasas && typeof invState.campos.pvpCasas === 'object') {
      invState.pvpCasas = normalizarMapaCasasLocal(invState.campos.pvpCasas);
    } else if (invState.campos.pvp?.casas && typeof invState.campos.pvp.casas === 'object') {
      invState.pvpCasas = normalizarMapaCasasLocal(invState.campos.pvp.casas);
    }
    const casas = invState.campos.casa?.lista ?? invState.campos.eu?.casa?.lista ?? invState.campos.casas?.lista;
    if (Array.isArray(casas)) {
      const nextPostos = new Set();
      for (const c of casas) {
        if (Array.isArray(c?.postos)) {
          for (const id of c.postos) if (id != null && id !== '') nextPostos.add(String(id));
        }
      }
      invState.postoIds = nextPostos;
    }

    const mudancaForte =
      m.t === 'welcome' ||
      !!cheio ||
      Array.isArray(lista) ||
      !!invState._lastPkMudEstrutural ||
      (Array.isArray(pkFora) && pkFora.length > 0) ||
      Object.prototype.hasOwnProperty.call(resto, 'casa') ||
      Object.prototype.hasOwnProperty.call(resto, 'activeId');
    invState._lastPkMudEstrutural = false;
    const invMinMs = hiddenThrottleOn ? 45000 : 20000;
    if (mudancaForte || Date.now() - invState.lastEmitAt >= invMinMs) {
      emitirInventorySync(mudancaForte);
    }
    // Só fura o throttle de routines-state em mudanças reais de estado/zona/automação (NUNCA a cada abate de XP em pkMud!)
    const mudouRotinaCritica =
      m.t === 'welcome' ||
      !!cheio ||
      Object.prototype.hasOwnProperty.call(resto, 'activeId') ||
      Object.prototype.hasOwnProperty.call(resto, 'automation') ||
      Object.prototype.hasOwnProperty.call(resto, 'loja') ||
      Object.prototype.hasOwnProperty.call(resto, 'passe') ||
      Object.prototype.hasOwnProperty.call(resto, 'huntSlug') ||
      Object.prototype.hasOwnProperty.call(resto, 'evento') ||
      Object.prototype.hasOwnProperty.call(resto, 'torre') ||
      Object.prototype.hasOwnProperty.call(resto, 'noCentro') ||
      Object.prototype.hasOwnProperty.call(resto, 'bicicleta') ||
      Object.prototype.hasOwnProperty.call(resto, 'guildBonusPct') ||
      Object.prototype.hasOwnProperty.call(resto, 'twitch') ||
      Object.prototype.hasOwnProperty.call(resto, 'kick');
    emitirRoutinesState(mudouRotinaCritica);
    agendarCalculoMelhorXpHunt();
    if (
      m.t === 'welcome' ||
      !!cheio ||
      Object.prototype.hasOwnProperty.call(resto, 'torre') ||
      Object.prototype.hasOwnProperty.call(resto, 'noCentro') ||
      Object.prototype.hasOwnProperty.call(resto, 'activeId') ||
      (invState.campos?.torre && ((Array.isArray(pkMud) && pkMud.length > 0) || (Array.isArray(pkParcial) && pkParcial.length > 0)))
    ) {
      emitirTowerState(Object.prototype.hasOwnProperty.call(resto, 'torre') || Object.prototype.hasOwnProperty.call(resto, 'noCentro'));
    }
  }

  function normalizarAdId(raw) {
    const n = Number(raw);
    return Number.isFinite(n) && String(n) === String(raw) ? n : raw;
  }

  const lastMeusMap = new Map();

  function ehOutlandSpeciesId(sid) {
    const n = Number(sid);
    return Number.isFinite(n) && ((n >= 2001 && n < 3000) || (n >= 10501 && n < 10548));
  }

  function pokemonPermitidoParaEnvio(pkId) {
    const pk = invState.pokemons.get(String(pkId));
    if (!pk) return { ok: false, chave: 'missing', msg: 'Pokémon não encontrado no depósito local.' };
    if (pk.shiny) return { ok: false, chave: 'shiny_blocked', msg: 'Bloqueio estrito: nunca vendemos Shiny!' };
    if (!ehOutlandSpeciesId(pk.speciesId)) {
      return { ok: false, chave: 'not_outland', msg: 'Bloqueio estrito: somente Pokémon Outland (#2001+)!' };
    }
    if (
      pk.starter === true ||
      pk.slot != null ||
      (invState.campos.activeId != null && String(invState.campos.activeId) === String(pk.id)) ||
      invState.pvpIds.has(String(pk.id)) ||
      invState.postoIds.has(String(pk.id)) ||
      pk.skinVestida ||
      pk.xpShareHeld ||
      Number(pk.heldItemId) > 0
    ) {
      return { ok: false, chave: 'protected', msg: 'Bloqueio estrito: Pokémon ativo/equipe/PvP/equipado protegido.' };
    }
    return { ok: true, pk };
  }

  function pokemonPermitidoParaCasaVenda(pkId, requireOutOfHouse) {
    const pk = invState.pokemons.get(String(pkId));
    if (!pk) return { ok: false, chave: 'missing', msg: 'Pokémon não encontrado no depósito local.' };
    if (pk.shiny === true) return { ok: false, chave: 'shiny_blocked', msg: 'Bloqueio estrito: nunca mexemos em Shiny!' };
    if (
      pk.starter === true ||
      pk.slot != null ||
      (invState.campos.activeId != null && String(invState.campos.activeId) === String(pk.id)) ||
      invState.pvpIds.has(String(pk.id)) ||
      pk.skinVestida ||
      pk.xpShareHeld ||
      Number(pk.heldItemId) > 0
    ) {
      return { ok: false, chave: 'protected', msg: 'Bloqueio estrito: Pokémon da Equipe/Ativo/PvP/Inicial/Equipado protegido.' };
    }
    if (requireOutOfHouse && invState.postoIds.has(String(pk.id))) {
      return { ok: false, chave: 'still_in_house', msg: 'Pokémon ainda está em uma Casa.' };
    }
    return { ok: true, pk };
  }

  function enviarComandoCasaVenda(cmd, rawArgs) {
    const a = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const now = Date.now();
    if (cmd === 'house-sync') {
      emitirInventorySync(true);
      if (activeSocket && activeSocket.readyState === 1 && now - invState.lastMeusSyncAt >= 2000) {
        invState.lastMeusSyncAt = now;
        activeSocket.send(JSON.stringify({ t: 'market.meus' }));
      }
      return;
    }
    if (!activeSocket || activeSocket.readyState !== 1) {
      postToPreload('house-ws-error', { chave: 'ws_offline', msg: 'WebSocket desconectado.' });
      return;
    }
    if (now - invState.lastAutoSellWsAt < 2200) {
      postToPreload('house-ws-skip', { cmd, reason: 'cooldown' });
      return;
    }

    if (cmd === 'house-unassign') {
      const check = pokemonPermitidoParaCasaVenda(a.pokemonId, false);
      if (!check.ok) {
        postToPreload('house-ws-error', { chave: check.chave, msg: check.msg });
        return;
      }
      const casaId = Number(a.casaId);
      const slot = Number(a.slot);
      if (!Number.isFinite(casaId) || casaId <= 0 || !Number.isFinite(slot) || slot < 0) return;
      invState.lastAutoSellWsAt = now;
      invState.lastHouseAction = { kind: 'unassign', pokemonId: String(a.pokemonId), at: now };
      activeSocket.send(JSON.stringify({ t: 'xpshare.escolher', casaId, slot, pokemonId: null }));
      postToPreload('house-ws-sent', { kind: 'unassign', casaId, slot, pokemonId: String(a.pokemonId) });
    } else if (cmd === 'house-create') {
      const check = pokemonPermitidoParaCasaVenda(a.pokemonId, true);
      if (!check.ok) {
        postToPreload('house-ws-error', { kind: 'create', pokemonId: String(a.pokemonId), chave: check.chave, msg: check.msg });
        return;
      }
      const minLv = Math.max(2, Math.floor(Number(a.minLevel) || 1000));
      if ((Number(check.pk.level) || 1) < minLv) {
        postToPreload('house-ws-error', { kind: 'create', pokemonId: String(a.pokemonId), chave: 'level_low', msg: 'Pokémon ainda não atingiu o nível alvo.' });
        return;
      }
      invState.lastAutoSellWsAt = now;
      invState.lastHouseAction = { kind: 'create', pokemonId: String(a.pokemonId), at: now };
      const preco = Math.max(2, Math.floor(Number(a.preco) || 0));
      const dias = Math.max(1, Math.min(30, Math.floor(Number(a.dias) || 10)));
      activeSocket.send(JSON.stringify({
        t: 'market.criar',
        tipo: 'pokemon',
        pokemonId: check.pk.id,
        casaId: null,
        bicicletaId: null,
        qtd: 1,
        preco,
        moeda: 'gold',
        dias,
      }));
      postToPreload('house-ws-sent', { kind: 'create', pokemonId: String(a.pokemonId), preco, dias });
    } else if (cmd === 'house-edit') {
      const ad = lastMeusMap.get(String(a.id));
      if (!ad || ad.tipo !== 'pokemon' || ad.moeda !== 'gold' || ad.ficha?.shiny) {
        postToPreload('house-ws-error', {
          kind: 'edit',
          adId: String(a.id),
          chave: 'ad_safety_block',
          msg: 'Bloqueio estrito: só editamos anúncios confirmados de Pokémon não-Shiny em Gold.',
        });
        return;
      }
      invState.lastAutoSellWsAt = now;
      invState.lastHouseAction = { kind: 'edit', adId: String(a.id), at: now };
      const id = normalizarAdId(a.id);
      const preco = Math.max(2, Math.floor(Number(a.preco) || 0));
      activeSocket.send(JSON.stringify({ t: 'market.editar', id, preco, moeda: 'gold' }));
      postToPreload('house-ws-sent', { kind: 'edit', id: String(a.id), preco });
    }
  }

  function enviarComandoAutoSell(cmd, rawArgs) {
    const a = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const now = Date.now();
    if (cmd === 'autosell-sync') {
      emitirInventorySync(true);
      if (activeSocket && activeSocket.readyState === 1 && now - invState.lastMeusSyncAt >= 2000) {
        invState.lastMeusSyncAt = now;
        activeSocket.send(JSON.stringify({ t: 'market.meus' }));
      }
      return;
    }
    if (!activeSocket || activeSocket.readyState !== 1) {
      postToPreload('market-erro', { chave: 'ws_offline', msg: 'WebSocket desconectado.' });
      return;
    }
    if (now - invState.lastAutoSellWsAt < 2400) {
      postToPreload('autosell-ws-skip', { cmd, reason: 'cooldown' });
      return;
    }

    if (cmd === 'autosell-create') {
      const check = pokemonPermitidoParaEnvio(a.pokemonId);
      if (!check.ok) {
        postToPreload('market-erro', { chave: check.chave, msg: check.msg });
        return;
      }
      invState.lastAutoSellWsAt = now;
      const preco = Math.max(2, Math.floor(Number(a.preco) || 0));
      const dias = Math.max(1, Math.min(30, Math.floor(Number(a.dias) || 10)));
      activeSocket.send(JSON.stringify({
        t: 'market.criar',
        tipo: 'pokemon',
        pokemonId: check.pk.id,
        casaId: null,
        bicicletaId: null,
        qtd: 1,
        preco,
        moeda: 'gold',
        dias,
      }));
      postToPreload('autosell-ws-sent', { kind: 'create', pokemonId: String(a.pokemonId), preco, dias });
    } else if (cmd === 'autosell-edit' || cmd === 'autosell-cancel') {
      const ad = lastMeusMap.get(String(a.id));
      if (!ad || ad.tipo !== 'pokemon' || ad.ficha?.shiny || !ehOutlandSpeciesId(ad.ficha?.speciesId)) {
        postToPreload('market-erro', {
          chave: 'ad_safety_block',
          msg: 'Bloqueio estrito: só editamos/cancelamos anúncios confirmados como Outland não-Shiny.',
        });
        return;
      }
      invState.lastAutoSellWsAt = now;
      const id = normalizarAdId(a.id);
      if (cmd === 'autosell-edit') {
        const preco = Math.max(2, Math.floor(Number(a.preco) || 0));
        activeSocket.send(JSON.stringify({ t: 'market.editar', id, preco, moeda: 'gold' }));
        postToPreload('autosell-ws-sent', { kind: 'edit', id: String(a.id), preco });
      } else {
        activeSocket.send(JSON.stringify({ t: 'market.cancelar', id }));
        postToPreload('autosell-ws-sent', { kind: 'cancel', id: String(a.id) });
      }
    }
  }

  function resolverFlipBuyTimeout(id) {
    const p = invState.pendingFlipBuy;
    if (!p || Number(p.id) !== Number(id)) return;
    invState.pendingFlipBuy = null;
    postToPreload('flip-buy-result', {
      ok: false,
      id: p.id,
      status: 'timeout',
      error: 'Sem confirmação do servidor após envio de compra.',
      ts: Date.now(),
    });
  }

  function enviarComandoFlip(cmd, rawArgs) {
    const a = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const now = Date.now();
    if (!activeSocket || activeSocket.readyState !== 1) {
      if (cmd === 'flip-buy') {
        postToPreload('flip-buy-result', { ok: false, id: Number(a.id) || 0, status: 'offline', error: 'WebSocket desconectado.', ts: now });
      } else if (cmd === 'flip-evolve') {
        postToPreload('flip-evolve-result', { ok: false, pokemonId: a.pokemonId || null, error: 'WebSocket desconectado.', ts: now });
      } else {
        postToPreload('flip-poll-skip', { cmd, reason: 'ws_offline' });
      }
      return;
    }

    if (cmd === 'flip-fetch-items' || cmd === 'flip-fetch-history' || cmd === 'flip-fetch-listings') {
      if (now < invState.flipRateLimitUntil) {
        postToPreload('flip-poll-skip', { cmd, reason: 'rate_limit', until: invState.flipRateLimitUntil });
        return;
      }
      const minGap = Math.max(2500, Number(a.minGapMs) || 3000);
      if (now - invState.lastFlipQueryAt < minGap) {
        postToPreload('flip-poll-skip', { cmd, reason: 'cooldown' });
        return;
      }
      const cmLista = document.querySelector('#cm-lista');
      const modalAberto = !!((cmLista && cmLista.offsetParent !== null) || document.querySelector('.cm-folha'));
      if (modalAberto && a.pausarSeAberto !== false && cmd === 'flip-fetch-listings') {
        postToPreload('flip-poll-skip', { cmd, reason: 'mercado_aberto_manual' });
        return;
      }
      invState.lastFlipQueryAt = now;
      if (cmd === 'flip-fetch-items') {
        activeSocket.send(JSON.stringify({ t: 'market.itens' }));
        postToPreload('flip-poll-sent', { cmd, ts: now });
      } else if (cmd === 'flip-fetch-history') {
        const busca = String(a.busca || '').trim().slice(0, 40);
        if (!busca) return;
        const seq = ++invState.flipSeq;
        const pkt = {
          t: 'market.historicoGlobal',
          seq,
          pagina: Math.max(0, Math.min(20, Math.floor(Number(a.pagina) || 0))),
          tipo: 'pokemon',
          moeda: a.moeda === 'orb' ? 'orb' : 'gold',
          busca,
        };
        if (a.soP5) pkt.soP5 = 1;
        if (a.soShiny) pkt.soShiny = 1;
        activeSocket.send(JSON.stringify(pkt));
        postToPreload('flip-poll-sent', { cmd, busca, moeda: pkt.moeda, seq, ts: now });
      } else {
        const req = {
          t: 'market.listar',
          tipo: 'pokemon',
          moeda: a.moeda === 'orb' ? 'orb' : 'gold',
          busca: String(a.busca || '').trim().slice(0, 40),
          ordem: a.ordem || 'baratos',
          criterios: [],
          elementos: [],
          categoria: '',
          soShiny: !!a.soShiny,
          soP5: !!a.soP5,
          soMega: false,
          soLendario: false,
          soTmElemental: false,
          soTmAoe: false,
          semOutland: true,
          nivelMin: '',
          nivelMax: a.nivelMax ? String(a.nivelMax) : '',
          notaMin: a.notaMin ? String(a.notaMin) : '',
          notaMax: '',
          ivMin: '', ivMax: '',
          potenciaMin: '', potenciaMax: '',
          qualidadeMin: '', qualidadeMax: '',
          precoMin: '',
          precoMax: a.precoMax ? String(a.precoMax) : '',
          pagina: Math.max(0, Math.floor(Number(a.pagina) || 0)),
          especieId: Number(a.especieId) || 0,
        };
        activeSocket.send(JSON.stringify(req));
        postToPreload('flip-poll-sent', { cmd, busca: req.busca, moeda: req.moeda, ts: now });
      }
    } else if (cmd === 'flip-buy') {
      const id = normalizarAdId(a.id);
      const preco = Math.floor(Number(a.preco) || 0);
      const moeda = a.moeda === 'orb' ? 'orb' : (a.moeda === 'gold' ? 'gold' : null);
      if (!Number.isSafeInteger(id) || id <= 0 || preco <= 0 || !moeda) {
        postToPreload('flip-buy-result', { ok: false, id: id || 0, status: 'invalid', error: 'Parâmetros de compra inválidos.', ts: now });
        return;
      }
      if (now < invState.flipRateLimitUntil) {
        postToPreload('flip-buy-result', { ok: false, id, status: 'rate_limit', error: 'Cooldown ativo por limite de mensagens.', ts: now });
        return;
      }
      if (invState.pendingFlipBuy?.timer) clearTimeout(invState.pendingFlipBuy.timer);
      invState.pendingFlipBuy = {
        id,
        preco,
        moeda,
        at: now,
        timer: setTimeout(() => resolverFlipBuyTimeout(id), 12000),
      };
      activeSocket.send(JSON.stringify({ t: 'market.comprar', id, qtd: 1, preco, moeda, sorteioUi: 1 }));
      postToPreload('flip-buy-sent', { id, preco, moeda, ts: now });
    } else if (cmd === 'flip-evolve') {
      if (now - invState.lastFlipEvolveAt < 1800) {
        postToPreload('flip-evolve-result', { ok: false, pokemonId: a.pokemonId || null, error: 'Aguarde cooldown de evolução.', ts: now });
        return;
      }
      const pk = invState.pokemons.get(String(a.pokemonId));
      const alvoId = Math.floor(Number(a.alvoId) || 0);
      if (!pk || alvoId <= 0) {
        postToPreload('flip-evolve-result', { ok: false, pokemonId: a.pokemonId || null, error: 'Pokémon ou evolução alvo inválidos.', ts: now });
        return;
      }
      if (pk.shiny || pk.starter || pk.slot != null || invState.pvpIds.has(String(pk.id)) || invState.postoIds.has(String(pk.id))) {
        postToPreload('flip-evolve-result', { ok: false, pokemonId: String(pk.id), error: 'Bloqueio: Shiny, Equipe, PvP, Inicial ou Casa em uso não pode evoluir pelo Flip.', ts: now });
        return;
      }
      if (a.reqLevel && (Number(pk.level) || 1) < Number(a.reqLevel)) {
        postToPreload('flip-evolve-result', { ok: false, pokemonId: String(pk.id), error: 'Nível insuficiente para evoluir (precisa Nv ' + a.reqLevel + ').', ts: now });
        return;
      }
      if (a.stoneId) {
        const bagQtd = Number(invState.campos?.items?.[a.stoneId] ?? invState.campos?.items?.[String(a.stoneId)] ?? 0);
        if (bagQtd < 1) {
          postToPreload('flip-evolve-result', { ok: false, pokemonId: String(pk.id), error: 'Pedra #' + a.stoneId + ' ausente na mochila.', ts: now });
          return;
        }
      }
      invState.lastFlipEvolveAt = now;
      activeSocket.send(JSON.stringify({ t: 'pokemon.evoluir', pokemonId: pk.id, alvoId }));
      postToPreload('flip-evolve-result', { ok: true, sent: true, pokemonId: String(pk.id), alvoId, ts: now });
    }
  }

  function inspecionarMensagemRecebida(raw) {
    try {
      if (typeof raw !== 'string') return;
      const head = raw.slice(0, 48);
      if (head.includes('"t":"chat"') || head.includes('"t": "chat"') || head.includes('"t":"pong"') || head.includes('"t":"ping"')) return;
      const m = JSON.parse(raw);
      if (!m || typeof m !== 'object') return;

      if (m.t === 'captcha.pedir') {
        inGameCaptchaOpen = true;
        setTimeout(() => emitirSaudePagina(true), 120);
        return;
      }
      if (m.t === 'captcha.ok') {
        inGameCaptchaOpen = false;
        setTimeout(() => emitirSaudePagina(true), 120);
        return;
      }
      if (m.t === 'welcome' || m.t === 'estado') {
        atualizarInventarioLocal(m);
      }
      if ((m.t === 'welcome' || m.t === 'estado') && Array.isArray(m.estado?.twitch?.oficiais)) {
        postToPreload('twitch-partners', m.estado.twitch.oficiais);
      }
      if (m.t === 'welcome' && m.estado) {
        inGameCaptchaOpen = false;
        lastWsCloseCode = 0;
        lastSocketAlertKey = '';
        lastSocketAlertText = '';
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
        setTimeout(() => emitirSaudePagina(true), 180);
      } else if (m.t === 'estado' && m.estado) {
        const ecoActive = detectarEcoOuUltraAtivo();
        const est = m.estado;
        const pSig = [est.nick, est.level, est.gold, est.diamonds, est.orbs, est.xp, est.xpNivel, est.xpProximo, est.pvp ? (est.pvp.pontos + ':' + est.pvp.posicao) : '', ecoActive].join('|');
        const nowDelta = Date.now();
        const lvlNow = Number(est.level) || 0;
        const lvlChanged = lvlNow > 0 && lvlNow !== lastPlayerDeltaLevel;
        const minDeltaMs = hiddenThrottleOn ? 2000 : 500;
        if (pSig !== lastPlayerDeltaSig && (lvlChanged || nowDelta - lastPlayerDeltaAt >= minDeltaMs)) {
          lastPlayerDeltaSig = pSig;
          lastPlayerDeltaAt = nowDelta;
          if (lvlNow > 0) lastPlayerDeltaLevel = lvlNow;
          postToPreload('player-delta', {
            nick: est.nick,
            level: est.level,
            gold: est.gold,
            diamonds: est.diamonds,
            orbs: est.orbs,
            xp: est.xp,
            xpNivel: est.xpNivel,
            xpProximo: est.xpProximo,
            pvp: est.pvp,
            ecoActive,
          });
        }
      } else if (m.t === 'market') {
        if (m.aba === 'meus') {
          invState.meusSynced = true;
          lastMeusMap.clear();
          const linhas = Array.isArray(m.linhas) ? m.linhas : [];
          for (const ad of linhas) {
            if (ad && ad.id != null) lastMeusMap.set(String(ad.id), ad);
          }
          postToPreload('market-meus', {
            linhas,
            agora: m.agora ?? null,
          });
        } else if (m.aba === 'criado') {
          postToPreload('market-created', { ok: true, id: m.id ?? m.anuncioId ?? null });
        } else if (m.aba === 'anuncio') {
          tratarRespostaAnuncioDireto(m);
        } else if (m.aba === 'historicoGlobal') {
          postToPreload('flip-market-data', {
            kind: 'history',
            seq: m.seq ?? null,
            moeda: m.moeda || null,
            pagina: m.pagina ?? 0,
            temMais: !!m.temMais,
            linhas: Array.isArray(m.linhas) ? m.linhas : [],
            agora: m.agora ?? null,
          });
        } else if (m.aba === 'itens') {
          postToPreload('flip-market-data', {
            kind: 'items',
            nossa: true,
            resumo: m.resumo || {},
            medias: m.medias || {},
            agora: m.agora ?? null,
          });
        } else if (m.aba === 'item' && Number(m.itemId) > 0) {
          postToPreload('strategy-item-offers', {
            itemId: Number(m.itemId),
            moeda: m.moeda === 'orb' ? 'orb' : 'gold',
            linhas: Array.isArray(m.linhas) ? m.linhas.slice(0, 12) : [],
            agora: m.agora ?? null,
          });
        } else if (!m.aba || m.aba === 'vitrine' || m.aba === 'favoritos') {
          postToPreload('market-packet', m);
        }
      } else if (m.t === 'pvp' || m.t === 'pvp.info' || m.t === 'pvp.resultado') {
        const timeList = Array.isArray(m.timeSalvo) ? m.timeSalvo : (Array.isArray(m.time) ? m.time : null);
        if (timeList) {
          invState.pvpTimeIds = extrairIdOrdenadoLista(timeList);
          invState.pvpIds = extrairIdsLista(timeList);
        }
        const casasRaw = (m.casasSalvas && typeof m.casasSalvas === 'object')
          ? m.casasSalvas
          : ((m.casas && typeof m.casas === 'object') ? m.casas : null);
        if (casasRaw) {
          invState.pvpCasas = normalizarMapaCasasLocal(casasRaw);
        }
        if (timeList || casasRaw) {
          emitirInventorySync(true);
        }
        if (m.fila && typeof m.fila.na === 'boolean') {
          invState.pvpInQueue = !!m.fila.na;
        }
        if (invState.pendingPvpSave && (m.timeSalvo !== undefined || m.casasSalvas !== undefined || m.recusa)) {
          const ctx = invState.pendingPvpSavePayload;
          if (m.recusa && ctx && !ctx.retriedOutOfQueue && invState.pvpInQueue && activeSocket && activeSocket.readyState === 1) {
            ctx.retriedOutOfQueue = true;
            activeSocket.send(JSON.stringify({ t: 'pvp.fila.sair' }));
            setTimeout(() => {
              if (!activeSocket || activeSocket.readyState !== 1) return;
              activeSocket.send(JSON.stringify({ t: 'pvp.time.salvar', pokemonIds: ctx.pokemonIds, casas: ctx.casas }));
              setTimeout(() => {
                if (activeSocket && activeSocket.readyState === 1) {
                  activeSocket.send(JSON.stringify({ t: 'pvp.fila.entrar' }));
                }
              }, 450);
            }, 320);
            postToPreload('pvp-packet', {
              rank: m.rank || null,
              posicao: m.posicao ?? null,
              posicaoFinal: m.posicaoFinal ?? null,
              corteFinal: m.corteFinal ?? null,
              totalClassificados: m.totalClassificados ?? null,
              fila: m.fila || null,
              timeIds: [...invState.pvpTimeIds],
              casas: { ...invState.pvpCasas },
              pvpAutoFila: typeof invState.campos?.automation?.pvpAutoFila === 'boolean' ? invState.campos.automation.pvpAutoFila : null,
              historico: Array.isArray(m.historico) ? m.historico.slice(0, 10) : null,
              partida: null,
              recusa: m.recusa || null,
            });
            return;
          }
          invState.pendingPvpSave = false;
          invState.pendingPvpSavePayload = null;
          postToPreload('pvp-save-result', {
            ok: !m.recusa,
            casas: { ...invState.pvpCasas },
            timeIds: [...invState.pvpTimeIds],
            error: m.recusa ? String(m.recusa.msg || m.recusa.chave || 'Servidor recusou alteração de posicionamento.') : null,
            ts: Date.now(),
          });
        }
        const partidaCompacta = m.partida && typeof m.partida === 'object' ? {
          id: m.partida.id ?? null,
          venci: !!m.partida.venci,
          delta: Number(m.partida.delta ?? 0),
          pontos: m.partida.pontos ?? null,
          oponente: m.partida.oponente || null,
          duracaoMs: Number(m.partida.duracaoMs) || 0,
        } : null;
        postToPreload('pvp-packet', {
          rank: m.rank || null,
          posicao: m.posicao ?? null,
          posicaoFinal: m.posicaoFinal ?? null,
          corteFinal: m.corteFinal ?? null,
          totalClassificados: m.totalClassificados ?? null,
          fila: m.fila || null,
          timeIds: [...invState.pvpTimeIds],
          casas: { ...invState.pvpCasas },
          pvpAutoFila: typeof invState.campos?.automation?.pvpAutoFila === 'boolean' ? invState.campos.automation.pvpAutoFila : null,
          historico: Array.isArray(m.historico) ? m.historico.slice(0, 10) : null,
          partida: partidaCompacta,
          recusa: m.recusa || null,
        });
      } else if (m.t === 'torre' && m.info && typeof m.info === 'object') {
        postToPreload('tower-info', {
          ligada: !!m.info.ligada,
          usadaHoje: !!m.info.usadaHoje,
          ativa: !!m.info.ativa,
          rotacao: Number(m.info.rotacao) || 1,
          rotacaoAmanha: Number(m.info.rotacaoAmanha) || 1,
          proximaVirada: Number(m.info.proximaVirada) || 0,
          tokens: Number(m.info.tokens ?? invState.campos?.items?.[70000] ?? 0) || 0,
          hoje: m.info.hoje && typeof m.info.hoje === 'object' ? m.info.hoje : null,
          recordeSemana: m.info.recordeSemana && typeof m.info.recordeSemana === 'object' ? m.info.recordeSemana : null,
          marcos: Array.isArray(m.info.marcos) ? m.info.marcos : [],
          ts: Date.now(),
        });
      } else if (m.t === 'campo.init') {
        aplicarCampoMensagem(m, true);
      } else if (m.t === 'campo') {
        aplicarCampoMensagem(m, false);
      } else if (m.t === 'batalha' && Array.isArray(m.ev)) {
        const uteis = [];
        const allDrops = [];
        let wildKilled = false;
        let wildKillName = '';
        let mudouRecargaTorre = false;
        const pFlip = invState.pendingFlipBuy;
        for (const e of m.ev) {
          if (!e || typeof e !== 'object') continue;
          const tipo = e.k || e.tipo || e.ev;
          if (tipo === 'morte' && e.quem === 'selvagem') {
            wildKilled = true;
            if (!wildKillName && e.nome) wildKillName = String(e.nome);
          }
          if (EVENTOS_BATALHA_UTEIS.has(tipo)) {
            if (tipo === 'morte') {
              if (e.quem === 'selvagem' && Array.isArray(e.drops) && e.drops.length) {
                if (e.drops.some((d) => d && (Number(d.itemId) === 70000 || RE_DROP_RARE.test(String(d.nome || ''))))) {
                  uteis.push(e);
                }
              }
            } else {
              uteis.push(e);
            }
          }
          if (tipo === 'morte' && e.quem === 'selvagem' && Array.isArray(e.drops) && e.drops.length) {
            for (const d of e.drops) {
              if (!d) continue;
              const qtd = Number(d.qtd ?? d.quantidade ?? 1);
              if (qtd > 0) allDrops.push({ itemId: d.itemId ?? d.id ?? null, nome: d.nome || '', qtd, origem: d.origem || 'hunt' });
            }
          }
          if (e.k === 'recargas') {
            aplicarRecargasTorre(e);
            mudouRecargaTorre = true;
          } else if (e.k === 'ataque' && e.por === 'jogador' && e.golpe) {
            registrarAtaqueJogadorTorre(e.golpe);
            mudouRecargaTorre = true;
          } else if (e.k === 'morte' && e.quem === 'jogador' && invState.campos?.torre) {
            towerCdState.dirty = true;
            mudouRecargaTorre = true;
          } else if (e.k === 'torreLimpo' && invState.campos?.torre) {
            if (!e.ultimo && e.escolha && typeof e.escolha === 'object') {
              invState.campos.torre = Object.assign({}, invState.campos.torre, {
                andar: Number(e.andar) || invState.campos.torre.andar,
                escolha: { tipo: String(e.escolha.tipo || ''), ate: Number(e.escolha.ate) || 0 },
              });
            }
            towerCdState.dirty = true;
            mudouRecargaTorre = true;
          } else if (e.k === 'torreEscolha') {
            if (invState.campos?.torre) {
              const prevAoe = Array.isArray(invState.campos.torre.aoe) ? [...invState.campos.torre.aoe] : [];
              if (e.opcao === 'aoe' && e.id != null && !prevAoe.map(String).includes(String(e.id))) {
                prevAoe.push(e.id);
              }
              invState.campos.torre = Object.assign({}, invState.campos.torre, { escolha: null, aoe: prevAoe });
            }
            postToPreload('tower-choice-applied', {
              opcao: String(e.opcao || ''),
              pokemonId: e.id ?? null,
              andar: Number(e.andar) || 0,
              curados: Number(e.curados) || 0,
              hp: Number(e.hp) || 0,
              padrao: !!e.padrao,
              ts: Date.now(),
            });
            towerCdState.dirty = true;
            mudouRecargaTorre = true;
          } else if (e.k === 'torreAndar' && invState.campos?.torre) {
            invState.campos.torre = Object.assign({}, invState.campos.torre, {
              andar: Number(e.andar) || invState.campos.torre.andar,
              escolha: null,
            });
            towerCdState.dirty = true;
            mudouRecargaTorre = true;
          } else if (pFlip && e.k === 'marketComprado') {
            const idAviso = Number(e.id != null ? e.id : e.anuncioId);
            if (!Number.isFinite(idAviso) || idAviso <= 0 || idAviso === Number(pFlip.id)) {
              if (pFlip.timer) clearTimeout(pFlip.timer);
              invState.pendingFlipBuy = null;
              postToPreload('flip-buy-result', {
                ok: true,
                id: pFlip.id,
                preco: pFlip.preco,
                moeda: pFlip.moeda,
                status: 'bought',
                pokemonId: e.pokemonId ?? null,
                ts: Date.now(),
              });
            }
          } else if (pFlip && e.k === 'mktSorteio') {
            if (!e.id || Number(e.id) === Number(pFlip.id)) {
              if (e.fase === 'entrou') {
                postToPreload('flip-buy-result', {
                  ok: true,
                  pending: true,
                  id: pFlip.id,
                  status: 'sorteio',
                  ts: Date.now(),
                });
              } else if (e.fase === 'fim') {
                if (pFlip.timer) clearTimeout(pFlip.timer);
                invState.pendingFlipBuy = null;
                postToPreload('flip-buy-result', {
                  ok: e.ok === true,
                  id: pFlip.id,
                  preco: pFlip.preco,
                  moeda: pFlip.moeda,
                  status: e.ok === true ? 'bought' : (e.perdeu ? 'lost_sorteio' : 'erro'),
                  error: e.ok === true ? null : String(e.msg || (e.perdeu ? 'Perdeu o sorteio da compra.' : 'Falha no sorteio.')),
                  ts: Date.now(),
                });
              }
            }
          }
        }
        if (uteis.length) postToPreload('battle-events', uteis);
        if (allDrops.length) postToPreload('item-drops', allDrops);
        if (wildKilled) {
          const nowKill = Date.now();
          if (nowKill - lastMobKillEmitAt >= 8000) {
            lastMobKillEmitAt = nowKill;
            postToPreload('combat-progress', { kind: 'abate', nome: wildKillName, ts: nowKill });
          }
        }
        if (mudouRecargaTorre && invState.campos?.torre && !invState.campos?.noCentro) {
          emitirTowerState(true);
        }
      } else if (m.t === 'passe') {
        if (pendingPassClaim) {
          clearTimeout(pendingPassClaim.timer);
          pendingPassClaim = null;
        }
        postToPreload('battle-pass-result', {
          ok: true,
          resgate: m.resgate || null,
          ts: Date.now(),
        });
        emitirRoutinesState(true);
      } else if (m.t === 'erro') {
        const errKey = String(m.chave || '');
        const errText = String(m.msg || m.chave || '');
        if (errKey && SOCKET_ALL_ALERTS.has(errKey)) {
          lastSocketAlertKey = errKey;
          lastSocketAlertText = String(m.msg || errKey).slice(0, 140);
          setTimeout(() => emitirSaudePagina(true), 150);
        }
        if (RE_RATE_LIMIT.test(errText)) {
          invState.flipRateLimitUntil = Date.now() + 180000;
          postToPreload('flip-rate-limit', { until: invState.flipRateLimitUntil, msg: errText });
        }
        if (invState.pendingFlipBuy && Date.now() - invState.pendingFlipBuy.at < 12000) {
          const p = invState.pendingFlipBuy;
          if (RE_RATE_LIMIT.test(errText)) {
            if (p.timer) clearTimeout(p.timer);
            invState.pendingFlipBuy = null;
            postToPreload('flip-buy-result', { ok: false, id: p.id, status: 'rate_limit', error: errText, ts: Date.now() });
          } else if (/sorteio/i.test(errText)) {
            postToPreload('flip-buy-result', { ok: true, pending: true, id: p.id, status: 'sorteio', error: errText, ts: Date.now() });
          } else {
            if (p.timer) clearTimeout(p.timer);
            invState.pendingFlipBuy = null;
            postToPreload('flip-buy-result', {
              ok: false,
              id: p.id,
              status: /retencao|retido/i.test(errText) ? 'retido' : 'erro',
              error: errText || 'Erro ao comprar anúncio',
              ts: Date.now(),
            });
          }
        }
        if (invState.pendingPvpSave && Date.now() - invState.lastPvpSaveAt < 7500) {
          invState.pendingPvpSave = false;
          invState.pendingPvpSavePayload = null;
          postToPreload('pvp-save-result', {
            ok: false,
            error: String(m.msg || m.chave || 'Erro ao salvar posicionamento PvP'),
            ts: Date.now(),
          });
        } else if (invState.pendingPvpSave && Date.now() - invState.lastPvpSaveAt >= 12000) {
          invState.pendingPvpSave = false;
          invState.pendingPvpSavePayload = null;
        }
        if (pendingPassClaim && Date.now() - pendingPassClaim.at < 7000) {
          clearTimeout(pendingPassClaim.timer);
          pendingPassClaim = null;
          postToPreload('battle-pass-result', {
            ok: false,
            error: String(m.msg || m.chave || 'Erro ao resgatar passe'),
            ts: Date.now(),
          });
        }
        if (/torre\.escolha/i.test(errText)) {
          postToPreload('tower-choice-error', { chave: m.chave || null, msg: errText, ts: Date.now() });
        }
        if (invState.lastHouseAction && Date.now() - invState.lastHouseAction.at < 8000) {
          const ha = invState.lastHouseAction;
          invState.lastHouseAction = null;
          postToPreload('house-ws-error', {
            kind: ha.kind,
            pokemonId: ha.pokemonId || null,
            adId: ha.adId || null,
            chave: m.chave || 'server_error',
            msg: errText || 'Servidor recusou ação da Casa.',
            ts: Date.now(),
          });
        }
        postToPreload('market-erro', { chave: m.chave || null, msg: m.msg || null, params: m.params || null });
      }
    } catch {}
  }

  window.WebSocket = new Proxy(OrigWS, {
    construct(target, args, newTarget) {
      const ws = Reflect.construct(target, args, newTarget);
      if (String(args[0] || '').includes('pokeidle.io')) {
        activeSocket = ws;
        invState.meusSynced = false;
        postToPreload('ws-status', { readyState: ws.readyState });
        ws.addEventListener('open', () => {
          lastWsMessageAt = Date.now();
          lastWsCloseCode = 0;
          lastSocketAlertKey = '';
          lastSocketAlertText = '';
          lastPlayerDeltaSig = '';
          lastRoutinesSig = '';
          postToPreload('ws-status', { readyState: 1 });
          emitirSaudePagina(true);
        });
        ws.addEventListener('close', (ev) => {
          if (activeSocket === ws) activeSocket = null;
          const code = Number(ev?.code) || 0;
          lastWsCloseCode = code;
          postToPreload('ws-status', {
            readyState: 3,
            code,
            reason: String(ev?.reason || '').slice(0, 120),
          });
          emitirSaudePagina(true);
          setTimeout(() => emitirSaudePagina(true), 180);
        });
        ws.addEventListener('message', (ev) => {
          lastWsMessageAt = Date.now();
          inspecionarMensagemRecebida(ev.data);
        });
      }
      return ws;
    },
  });

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.data?.source !== 'pokeidle-hub-preload') return;
    const { cmd, args } = ev.data;

    if (cmd === 'set-auto-reload') {
      autoReloadOnUpdate = args?.enabled !== false;
    } else if (cmd === 'reclaim-session-soft') {
      try {
        const now = Date.now();
        const sessaoTomadaEl = document.querySelector('#sessao-tomada');
        const btnJogarAqui = document.querySelector('#sessao-tomada-jogar');
        const alertaContaEl = document.querySelector('#alerta-conta');
        const loadingEl = document.querySelector('#carregando');
        const portalEl = document.querySelector('#portal');
        const loginEl = document.querySelector('#login');
        const desafioEl = document.querySelector('#desafio-humano');

        if (elVisivel(sessaoTomadaEl) && btnJogarAqui) {
          lastWsCloseCode = 0;
          lastSocketAlertKey = '';
          lastSocketAlertText = '';
          btnJogarAqui.click();
          postToPreload('reclaim-session-result', { ok: true, mode: 'clicked-sessao-tomada', ts: now });
          setTimeout(() => emitirSaudePagina(true), 450);
          setTimeout(() => emitirSaudePagina(true), 2200);
          return;
        }
        if (elVisivel(alertaContaEl) && SOCKET_IP_LIMIT_ALERTS.has(lastSocketAlertKey)) {
          const btnRetry = document.querySelector('#alerta-conta-botoes .principal');
          if (btnRetry && !btnRetry.disabled) {
            lastSocketAlertKey = '';
            lastSocketAlertText = '';
            btnRetry.click();
            postToPreload('reclaim-session-result', { ok: true, mode: 'clicked-ip-retry', ts: now });
            setTimeout(() => emitirSaudePagina(true), 600);
            return;
          }
        }
        if (inGameCaptchaOpen || elVisivel(desafioEl) || document.querySelector('#challenge-running, #cf-please-wait')) {
          emitirSaudePagina(true);
          postToPreload('reclaim-session-result', { ok: false, mode: 'captcha_required', ts: now });
          return;
        }
        if (elVisivel(loadingEl)) {
          emitirSaudePagina(true);
          postToPreload('reclaim-session-result', { ok: true, mode: 'booting', ts: now });
          return;
        }
        if ((elVisivel(portalEl) && elVisivel(loginEl)) || SOCKET_LOGIN_ALERTS.has(lastSocketAlertKey)) {
          emitirSaudePagina(true);
          postToPreload('reclaim-session-result', { ok: false, mode: 'need_login', ts: now });
          return;
        }
        if (activeSocket && activeSocket.readyState === 1) {
          try { activeSocket.send(JSON.stringify({ t: 'ping' })); } catch {}
          emitirSaudePagina(true);
          postToPreload('reclaim-session-result', {
            ok: true,
            mode: 'ws-already-open',
            noCentro: !!invState.campos?.noCentro,
            ts: now,
          });
          return;
        }
        emitirSaudePagina(true);
        postToPreload('reclaim-session-result', { ok: false, mode: 'needs-reload', ts: now });
      } catch (e) {
        postToPreload('reclaim-session-result', { ok: false, mode: 'needs-reload', error: String(e?.message || ''), ts: Date.now() });
      }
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
        const tipo = String(args?.tipo || 'pokemon').toLowerCase();
        const itemId = Number(args?.itemId) || 0;
        if (pendingOpenDeal?.timer) {
          clearTimeout(pendingOpenDeal.timer);
          pendingOpenDeal = null;
        }

        if (!activeSocket || activeSocket.readyState !== 1) {
          postToPreload('open-market-deal-result', {
            ok: false,
            mode: 'disconnected',
            anuncioId: Number.isFinite(anuncioId) ? anuncioId : 0,
            nome,
            error: 'PokeIdle exibido, mas o WebSocket da conta ainda não está conectado. Faça login ou aguarde reconectar.',
            ts: Date.now(),
          });
          return;
        }

        fecharPaineisSobrepostosMercado(false);

        // Caminho 1: delegação nativa #chat-msgs (.m-anuncio-link) -> chama abrirAnuncioNoMercado(id)
        const chatMsgs = document.querySelector('#chat-msgs');
        if (chatMsgs && Number.isSafeInteger(anuncioId) && anuncioId > 0) {
          const link = document.createElement('button');
          link.type = 'button';
          link.className = 'm-anuncio-link';
          link.dataset.anuncio = String(anuncioId);
          link.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;';
          chatMsgs.appendChild(link);
          link.click();
          link.remove();

          pendingOpenDeal = {
            anuncioId,
            nome,
            tipo,
            itemId,
            timer: setTimeout(() => {
              pendingOpenDeal = null;
              if (document.querySelector('.cm-avulso')) {
                postToPreload('open-market-deal-result', {
                  ok: true,
                  mode: 'direct',
                  anuncioId,
                  nome,
                  message: 'Achadinho #' + anuncioId + (nome ? ' (' + nome + ')' : '') + ' aberto no Mercado!',
                  ts: Date.now(),
                });
              } else {
                garantirComunidadeNaVitrinePokemon(nome, 0, { anuncioId, tipo, itemId, mode: 'search' });
              }
            }, 1100),
          };
          return;
        }

        // Caminho 2: sem anuncioId direto ou #chat-msgs ausente -> abre Comunidade na aba certa (pokemon/item/bicicleta)
        garantirComunidadeNaVitrinePokemon(nome, 0, {
          anuncioId: Number.isFinite(anuncioId) ? anuncioId : 0,
          tipo,
          itemId,
          mode: 'search',
        });
      } catch (err) {
        postToPreload('open-market-deal-result', {
          ok: false,
          mode: 'error',
          anuncioId: Number(args?.anuncioId || 0),
          nome: String(args?.nome || ''),
          error: err?.message || 'Erro ao tentar abrir o anúncio no PokeIdle.',
          ts: Date.now(),
        });
      }
    } else if (
      cmd === 'autosell-sync' ||
      cmd === 'autosell-create' ||
      cmd === 'autosell-edit' ||
      cmd === 'autosell-cancel'
    ) {
      try {
        enviarComandoAutoSell(cmd, ev.data?.args);
      } catch {}
    } else if (
      cmd === 'house-sync' ||
      cmd === 'house-unassign' ||
      cmd === 'house-create' ||
      cmd === 'house-edit'
    ) {
      try {
        enviarComandoCasaVenda(cmd, ev.data?.args);
      } catch {}
    } else if (cmd === 'sync-routines-state') {
      emitirRoutinesState(true);
    } else if (cmd === 'fetch-pvp-info') {
      if (activeSocket && activeSocket.readyState === 1) {
        const full = !!(args && args.full);
        activeSocket.send(JSON.stringify(full ? { t: 'pvp.info' } : { t: 'pvp.info', soCaixa: 1 }));
      }
    } else if (cmd === 'pvp-save-casas') {
      try {
        const a = args && typeof args === 'object' ? args : {};
        if (!activeSocket || activeSocket.readyState !== 1) {
          postToPreload('pvp-save-result', { ok: false, error: 'WebSocket desconectado.', ts: Date.now() });
          return;
        }
        const now = Date.now();
        if (now - invState.lastPvpSaveAt < 5000) {
          postToPreload('pvp-save-result', { ok: false, error: 'Aguarde cooldown de 5s para salvar PvP.', ts: Date.now() });
          return;
        }
        if (!invState.pvpTimeIds.length) {
          postToPreload('pvp-save-result', { ok: false, error: 'Time PvP ainda não sincronizado. Abra PvP ou clique Atualizar.', ts: Date.now() });
          return;
        }
        if (Array.isArray(a.expectedIds) && a.expectedIds.length) {
          const curSet = new Set(invState.pvpTimeIds.map(String));
          const sameTeam = a.expectedIds.length === curSet.size && a.expectedIds.every((id) => curSet.has(String(id)));
          if (!sameTeam) {
            postToPreload('pvp-save-result', { ok: false, error: 'Time PvP mudou no servidor; sincronize antes de reposicionar.', ts: Date.now() });
            return;
          }
        }
        const rawCasas = a.casas && typeof a.casas === 'object' ? a.casas : {};
        const cleanCasas = {};
        const usadas = new Set();
        for (const id of invState.pvpTimeIds) {
          const k = String(id);
          const c = Number(rawCasas[k]);
          if (!Number.isInteger(c) || c < 0 || c >= 30 || usadas.has(c)) {
            postToPreload('pvp-save-result', { ok: false, error: 'Mapa de casas inválido ou duplicado.', ts: Date.now() });
            return;
          }
          usadas.add(c);
          cleanCasas[k] = c;
        }
        invState.lastPvpSaveAt = now;
        invState.pendingPvpSave = true;
        invState.pendingPvpSavePayload = { pokemonIds: [...invState.pvpTimeIds], casas: cleanCasas, retriedOutOfQueue: false };
        activeSocket.send(JSON.stringify({ t: 'pvp.time.salvar', pokemonIds: [...invState.pvpTimeIds], casas: cleanCasas }));
        postToPreload('pvp-save-sent', { casas: cleanCasas, timeIds: [...invState.pvpTimeIds], ts: now });
      } catch (e) {
        invState.pendingPvpSave = false;
        invState.pendingPvpSavePayload = null;
        postToPreload('pvp-save-result', { ok: false, error: e?.message || 'Falha ao enviar posicionamento PvP.', ts: Date.now() });
      }
    } else if (cmd === 'tower-swap') {
      try { executarTrocaTorreNoJogo(args); } catch {}
    } else if (cmd === 'tower-choose') {
      try { executarEscolhaTorreNoJogo(args); } catch {}
    } else if (cmd === 'sync-tower-state') {
      emitirTowerState(true);
    } else if (cmd === 'tower-fetch-info') {
      if (activeSocket && activeSocket.readyState === 1) {
        activeSocket.send(JSON.stringify({ t: 'torre.info' }));
      }
    } else if (cmd === 'tower-enter') {
      if (!activeSocket || activeSocket.readyState !== 1) return;
      const alvo = Number(args?.alvo) || 30;
      if (![10, 20, 30, 40, 50, 60, 100].includes(alvo)) return;
      const enviarEntrada = () => {
        if (!activeSocket || activeSocket.readyState !== 1) return;
        activeSocket.send(JSON.stringify({ t: 'torre.entrar', alvo }));
        setTimeout(() => {
          if (activeSocket && activeSocket.readyState === 1) activeSocket.send(JSON.stringify({ t: 'torre.info' }));
        }, 1200);
      };
      if (args?.goCentroFirst !== false) {
        if (!invState.campos?.noCentro) {
          activeSocket.send(JSON.stringify({ t: 'centro.ir' }));
          setTimeout(() => {
            if (!activeSocket || activeSocket.readyState !== 1) return;
            activeSocket.send(JSON.stringify({ t: 'centro.curar' }));
            setTimeout(enviarEntrada, 650);
          }, 650);
        } else {
          activeSocket.send(JSON.stringify({ t: 'centro.curar' }));
          setTimeout(enviarEntrada, 550);
        }
      } else {
        enviarEntrada();
      }
    } else if (cmd === 'tower-exit') {
      if (activeSocket && activeSocket.readyState === 1) {
        activeSocket.send(JSON.stringify({ t: 'torre.sair' }));
      }
    } else if (cmd === 'go-centro-heal') {
      if (!activeSocket || activeSocket.readyState !== 1) return;
      if (!invState.campos?.noCentro) {
        activeSocket.send(JSON.stringify({ t: 'centro.ir' }));
        setTimeout(() => {
          if (activeSocket && activeSocket.readyState === 1) activeSocket.send(JSON.stringify({ t: 'centro.curar' }));
        }, 600);
      } else {
        activeSocket.send(JSON.stringify({ t: 'centro.curar' }));
      }
    } else if (cmd === 'claim-battle-pass') {
      if (!activeSocket || activeSocket.readyState !== 1) {
        postToPreload('battle-pass-result', { ok: false, error: 'WebSocket desconectado.', ts: Date.now() });
        return;
      }
      if (pendingPassClaim?.timer) clearTimeout(pendingPassClaim.timer);
      pendingPassClaim = {
        at: Date.now(),
        timer: setTimeout(() => {
          pendingPassClaim = null;
          postToPreload('battle-pass-result', { ok: false, error: 'Sem resposta do servidor (talvez já resgatado hoje).', ts: Date.now() });
        }, 7500),
      };
      activeSocket.send(JSON.stringify({ t: 'passe.resgatar' }));
    } else if (cmd === 'check-idlehub-vote') {
      consultarVotoIdleHubNaPagina();
    } else if (cmd === 'set-automation') {
      if (!activeSocket || activeSocket.readyState !== 1) return;
      const patch = args && typeof args === 'object' ? args : {};
      const cur = invState.campos?.automation && typeof invState.campos.automation === 'object' ? invState.campos.automation : {};
      const fields = ['autoBallAteCapturar', 'autoBallSemParar', 'autoBall', 'ballIds', 'autoRevive', 'reviveIds', 'autoPotion', 'potionIds', 'hpLimiar', 'autoVoltarHunt', 'pvpAutoFila'];
      const pkt = { t: 'auto.set' };
      for (const f of fields) {
        if (Object.prototype.hasOwnProperty.call(cur, f)) pkt[f] = cur[f];
      }
      Object.assign(pkt, patch);
      activeSocket.send(JSON.stringify(pkt));
    } else if (
      cmd === 'flip-fetch-items' ||
      cmd === 'flip-fetch-history' ||
      cmd === 'flip-fetch-listings' ||
      cmd === 'flip-buy' ||
      cmd === 'flip-evolve'
    ) {
      try {
        enviarComandoFlip(cmd, ev.data?.args);
      } catch {}
    } else if (cmd === 'strategy-fetch-item-offers') {
      try {
        if (!activeSocket || activeSocket.readyState !== 1) return;
        const now = Date.now();
        if (now < invState.flipRateLimitUntil || now - invState.lastFlipQueryAt < 2500) return;
        const itemId = Math.floor(Number(args?.itemId) || 0);
        if (itemId <= 0) return;
        invState.lastFlipQueryAt = now;
        const moeda = args?.moeda === 'orb' ? 'orb' : 'gold';
        activeSocket.send(JSON.stringify({ t: 'market.item', itemId, moeda }));
      } catch {}
    } else if (cmd === 'select-hunt') {
      if (!activeSocket || activeSocket.readyState !== 1) {
        postToPreload('hunt-select-sent', { ok: false, error: 'WebSocket desconectado.', slug: args?.slug || '' });
        return;
      }
      const c = invState.campos || {};
      if (c.torre || c.safari?.dentro || c.boss?.arena || c.mistico) {
        postToPreload('hunt-select-sent', { ok: false, error: 'Conta em Torre/Boss/Safari — troca adiada.', slug: args?.slug || '' });
        return;
      }
      const slug = String(args?.slug || '').trim();
      if (!slug) return;
      const now = Date.now();
      if (now - invState.lastHuntSelectAt < 8000) return;
      invState.lastHuntSelectAt = now;
      activeSocket.send(JSON.stringify({ t: 'hunt.select', slug }));
      postToPreload('hunt-select-sent', { ok: true, slug, ts: now });
    }
  });

  // Captura passiva de pacotes interceptados por extensões (ex: Radar de Mercado usando stopImmediatePropagation)
  document.addEventListener('rdm:vendas', (ev) => {
    try {
      const d = typeof ev.detail === 'string' ? JSON.parse(ev.detail) : ev.detail;
      if (d && Array.isArray(d.linhas) && d.linhas.length && d.seq != null) {
        postToPreload('flip-market-data', {
          kind: 'history',
          seq: d.seq ?? null,
          temMais: !!d.temMais,
          linhas: d.linhas,
          fromRdm: true,
        });
      }
    } catch {}
  });
  document.addEventListener('rdm:itens', (ev) => {
    try {
      const d = typeof ev.detail === 'string' ? JSON.parse(ev.detail) : ev.detail;
      if (d && (d.resumo || d.medias)) {
        postToPreload('flip-market-data', {
          kind: 'items',
          nossa: !!d.nossa,
          resumo: d.resumo || {},
          medias: d.medias || {},
          fromRdm: true,
        });
      }
    } catch {}
  });

  // Inicia observador de saúde/versão após todas as declarações (invState, WebSocket proxy) para evitar TDZ
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', iniciarObservadorVersao, { once: true });
  } else {
    iniciarObservadorVersao();
  }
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
