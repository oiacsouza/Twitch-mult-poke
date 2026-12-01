const grade = document.getElementById('grade');
const status = document.getElementById('status');
const barraContas = document.getElementById('barra-contas');
const btnModoEco = document.getElementById('btn-modo-eco');
const modalToken = document.getElementById('modal-token');
const modalTitulo = document.getElementById('modal-titulo');
const inputToken = document.getElementById('input-token');
const btnSalvarToken = document.getElementById('btn-salvar-token');
const btnCancelarToken = document.getElementById('btn-cancelar-token');

const cards = {};
let contasAtuais = [];
let livesAtuais = [];
let slotSelecionadoModal = 1;
let intervalo = 60;
let consultando = false;

let modoUltraEco = localStorage.getItem('modoUltraEco') === 'true';

const UA_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/131.0.0.0 Safari/537.36';

// ─── Modo Eco ───────────────────────────────────────────────────────────────

function atualizarBotaoModo() {
  if (!btnModoEco) return;
  if (modoUltraEco) {
    btnModoEco.textContent = '⚡ Modo: Ultra-Eco (Vídeo Miniatura 160p)';
    btnModoEco.style.borderColor = '#00c853';
    btnModoEco.style.color = '#00c853';
  } else {
    btnModoEco.textContent = '📺 Modo: Vídeo Visível 160p + Chat';
    btnModoEco.style.borderColor = '#29b6f6';
    btnModoEco.style.color = '#29b6f6';
  }
}

if (btnModoEco) {
  atualizarBotaoModo();
  btnModoEco.addEventListener('click', () => {
    modoUltraEco = !modoUltraEco;
    localStorage.setItem('modoUltraEco', String(modoUltraEco));
    atualizarBotaoModo();
    for (const cardObj of Object.values(cards)) {
      for (const celula of Object.values(cardObj.celulas)) {
        celula.player.executeJavaScript(`
          if (typeof window.__setModoUltraEco === 'function') {
            window.__setModoUltraEco(${modoUltraEco});
          }
        `).catch(() => {});
      }
    }
  });
}

// ─── Barra Superior das 4 Contas ────────────────────────────────────────────

function renderizarBarraContas() {
  barraContas.innerHTML = '';

  for (const conta of contasAtuais) {
    const box = document.createElement('div');
    box.className = `slot-conta ${conta.logado ? 'conectada' : ''}`;

    const dot = document.createElement('span');
    dot.className = 'dot';

    const label = document.createElement('span');
    label.className = 'slot-nome';
    label.textContent = conta.logado
      ? `${conta.id}: ${conta.usuario}`
      : `Conta ${conta.id}: Vazia`;

    const btnTok = document.createElement('button');
    btnTok.className = 'btn-secundario';
    btnTok.textContent = '🔑 Token';
    btnTok.title = `Colar auth-token para a Conta ${conta.id}`;
    btnTok.addEventListener('click', () => abrirModalToken(conta.id));

    const btnLog = document.createElement('button');
    btnLog.textContent = conta.logado ? 'Trocar' : 'Entrar';
    btnLog.addEventListener('click', () => window.twitchMod.login(conta.id));

    box.append(dot, label, btnTok, btnLog);

    if (conta.logado) {
      const btnSair = document.createElement('button');
      btnSair.className = 'btn-sair';
      btnSair.textContent = '✕';
      btnSair.title = `Desconectar Conta ${conta.id}`;
      btnSair.addEventListener('click', async () => {
        if (confirm(`Deseja desconectar a Conta ${conta.id} (${conta.usuario})?`)) {
          await window.twitchMod.deslogarConta(conta.id);
        }
      });
      box.appendChild(btnSair);
    }

    barraContas.appendChild(box);
  }
}

// ─── Modal de Token por Slot ────────────────────────────────────────────────

function abrirModalToken(slotId) {
  slotSelecionadoModal = slotId;
  if (modalTitulo) {
    modalTitulo.textContent = `🔑 Conectar Conta ${slotId} com Token`;
  }
  inputToken.value = '';
  modalToken.showModal();
  inputToken.focus();
}

if (btnCancelarToken) {
  btnCancelarToken.addEventListener('click', () => modalToken.close());
}

if (btnSalvarToken) {
  btnSalvarToken.addEventListener('click', async () => {
    const val = inputToken.value.trim();
    if (!val) {
      alert('Por favor, cole o auth-token.');
      return;
    }

    btnSalvarToken.textContent = 'Validando…';
    btnSalvarToken.disabled = true;

    try {
      const res = await window.twitchMod.salvarAuthToken(slotSelecionadoModal, val);
      if (res && res.sucesso) {
        modalToken.close();
        alert(`Conta ${slotSelecionadoModal} (${res.usuario}) conectada com sucesso!`);
      } else {
        alert('Erro ao validar token: ' + (res?.erro || 'Tente novamente'));
      }
    } catch (e) {
      alert('Erro inesperado: ' + e.message);
    } finally {
      btnSalvarToken.textContent = 'Salvar e Conectar';
      btnSalvarToken.disabled = false;
    }
  });
}

// ─── Script Injetado (160p Automático + Chat Ativo + Limpeza de RAM) ────────

function gerarScriptInjecao(iniciarEmUltraEco) {
  return `
(function() {
  try {
    localStorage.setItem('video-quality', '{"default":"160p30"}');
    localStorage.setItem('mature', 'true');
  } catch (e) {}

  try {
    Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
    Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
  } catch (e) {}

  let styleEco = document.getElementById('twitch-mod-ultra-eco');
  if (!styleEco) {
    styleEco = document.createElement('style');
    styleEco.id = 'twitch-mod-ultra-eco';
    document.head.appendChild(styleEco);
  }

  window.__setModoUltraEco = function(ativo) {
    if (ativo) {
      styleEco.textContent = \`
        * { animation: none !important; transition: none !important; }
        video {
          width: 32px !important;
          height: 18px !important;
          opacity: 0.15 !important;
          position: fixed !important;
          bottom: 4px !important;
          left: 4px !important;
          z-index: 9999 !important;
          pointer-events: none !important;
        }
        .video-player__container::before {
          content: "⚡ ULTRA-ECO 160p ATIVO";
          display: flex;
          align-items: center;
          justify-content: center;
          position: absolute;
          inset: 0;
          background: #0e0e10;
          color: #00c853;
          font-size: 20px;
          font-weight: bold;
          z-index: 5;
        }
      \`;
    } else {
      styleEco.textContent = '';
    }
  };

  window.__setModoUltraEco(${Boolean(iniciarEmUltraEco)});

  function limparDomPesado() {
    const seletoresLixo = [
      '#side-nav',
      '[data-a-target="side-nav-bar"]',
      '.channel-info-content ~ div',
      '.about-section',
      '.extensions-video-overlay-size-container'
    ];
    for (const sel of seletoresLixo) {
      document.querySelectorAll(sel).forEach(el => el.remove());
    }

    const chatContainer = document.querySelector('.chat-scrollable-area__message-container');
    if (chatContainer) {
      while (chatContainer.children.length > 10) {
        chatContainer.removeChild(chatContainer.firstElementChild);
      }
    }
  }

  function dispensarAvisosEAbrirChat() {
    const seletores = [
      '[data-a-target="content-classification-gate-overlay-start-watching-button"]',
      'button[data-a-target="player-overlay-mature-accept"]',
      '[data-a-target="consent-banner-accept"]',
      'button.consent-banner__accept'
    ];
    for (const sel of seletores) {
      const btn = document.querySelector(sel);
      if (btn) btn.click();
    }

    const btnExpandirChat = document.querySelector('button[data-a-target="right-column__toggle-collapse-btn"]');
    const colunaDireita = document.querySelector('.right-column--collapsed');
    if (colunaDireita && btnExpandirChat) {
      btnExpandirChat.click();
    }
  }

  let tentandoMenu = false;
  let tentativasMenu = 0;

  function tentarViaReactFiber() {
    const alvos = document.querySelectorAll('[data-a-target="video-player"], .video-player__container, .video-ref, video');
    for (const nodo of alvos) {
      let el = nodo;
      while (el) {
        const keys = Object.keys(el).filter(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
        for (const k of keys) {
          let fiber = el[k];
          let prof = 0;
          while (fiber && prof < 25) {
            prof++;
            const p1 = fiber.memoizedProps?.mediaPlayerInstance || fiber.memoizedProps?.player;
            const p2 = fiber.stateNode?.mediaPlayerInstance || fiber.stateNode?.player;
            const player = p1 || p2;

            if (player && typeof player.getQualities === 'function' && typeof player.setQuality === 'function') {
              const qualities = player.getQualities() || [];
              const validas = qualities.filter(q => q.group && q.group !== 'auto');
              if (validas.length > 0) {
                const menor = validas.find(q => q.group.includes('160') || (q.name && q.name.includes('160'))) ||
                              validas[validas.length - 1];
                if (menor) {
                  player.setQuality(menor.group);
                  if (typeof player.setMuted === 'function') player.setMuted(false);
                  if (typeof player.setVolume === 'function') player.setVolume(0.05);
                  return true;
                }
              }
            }
            fiber = fiber.return;
          }
        }
        el = el.parentElement;
      }
    }
    return false;
  }

  function tentarViaMenuEngrenagem() {
    if (tentandoMenu || tentativasMenu >= 5) return;
    const settingsBtn = document.querySelector('button[data-a-target="player-settings-button"]');
    if (!settingsBtn) return;

    tentandoMenu = true;
    tentativasMenu++;
    settingsBtn.click();

    setTimeout(() => {
      const itemQualidade =
        document.querySelector('[data-a-target="player-settings-menu-item-quality"]') ||
        Array.from(document.querySelectorAll('[data-a-target="player-settings-menu"] button, [role="menuitem"]')).find(b => {
          const t = (b.textContent || '').toLowerCase();
          return t.includes('qualidade') || t.includes('quality');
        });

      if (!itemQualidade) {
        settingsBtn.click();
        tentandoMenu = false;
        return;
      }

      itemQualidade.click();

      setTimeout(() => {
        const opcoesSubmenu = Array.from(
          document.querySelectorAll('[data-a-target="player-settings-submenu-quality-option"], [data-a-target="player-settings-menu"] input[type="radio"]')
        );

        let alvo = opcoesSubmenu.find(el => {
          const container = el.closest('[data-a-target="player-settings-submenu-quality-option"]') || el.parentElement;
          return (container?.textContent || '').includes('160p');
        });

        if (!alvo && opcoesSubmenu.length > 1) {
          alvo = opcoesSubmenu[opcoesSubmenu.length - 1];
        }

        if (alvo) {
          const radioOuLabel = alvo.querySelector('input[type="radio"], label') || alvo;
          radioOuLabel.click();
        }

        setTimeout(() => {
          const menuAberto = document.querySelector('[data-a-target="player-settings-menu"]');
          if (menuAberto) settingsBtn.click();
          tentandoMenu = false;
        }, 200);
      }, 250);
    }, 250);
  }

  function gerenciarVideoEQualidade() {
    try {
      localStorage.setItem('video-quality', '{"default":"160p30"}');
    } catch (e) {}

    const video = document.querySelector('video');
    if (!video) return;

    video.muted = false;
    video.volume = 0.05;
    if (video.paused) video.play().catch(() => {});

    const alturaAtual = video.videoHeight || 0;
    if (alturaAtual === 0 || alturaAtual > 180) {
      const mudouPorFiber = tentarViaReactFiber();
      if (!mudouPorFiber && alturaAtual > 180) {
        tentarViaMenuEngrenagem();
      }
    }
  }

  setInterval(() => {
    dispensarAvisosEAbrirChat();
    gerenciarVideoEQualidade();
    limparDomPesado();
  }, 2500);
})();
`;
}

// ─── Criar Célula de uma Conta dentro do Card do Canal ──────────────────────

function criarCelulaConta(canalNome, conta) {
  const celula = document.createElement('div');
  celula.className = 'celula-conta';

  const topo = document.createElement('div');
  topo.className = 'celula-topo';

  const nomeUser = document.createElement('span');
  nomeUser.className = 'celula-usuario';
  nomeUser.textContent = `👤${conta.id}: ${conta.usuario}`;

  const tagChat = document.createElement('span');
  tagChat.className = 'tag-mini';
  tagChat.style.borderColor = '#f59e0b';
  tagChat.style.color = '#fbbf24';
  tagChat.textContent = '💬...';

  const tagRes = document.createElement('span');
  tagRes.className = 'tag-mini';
  tagRes.textContent = '160p...';

  const player = document.createElement('webview');
  player.className = 'player';
  player.setAttribute('partition', conta.partition);
  player.setAttribute('src', `https://www.twitch.tv/${encodeURIComponent(canalNome)}`);
  player.setAttribute('useragent', UA_CHROME);
  player.setAttribute('webpreferences', 'contextIsolation=yes,nodeIntegration=no,backgroundThrottling=no');

  player.addEventListener('dom-ready', () => {
    player.setAudioMuted(true);
    // Zoom 0.30 garante largura interna >1000px mesmo na grade 2x2, mantendo o Chat aberto!
    player.setZoomFactor(0.30);
    player.executeJavaScript(gerarScriptInjecao(modoUltraEco)).catch(() => {});
    checarStatusCelula();
  });

  async function checarStatusCelula() {
    try {
      player.setAudioMuted(true);
      const info = await player.executeJavaScript(`
        (function() {
          const chatContainer = document.querySelector('[data-a-target="chat-scroller"], .chat-scrollable-area__message-container, [data-test-selector="chat-room-component-layout"]');
          const video = document.querySelector('video');
          return {
            chatAtivo: Boolean(chatContainer),
            alturaVideo: video ? (video.videoHeight || 0) : 0
          };
        })()
      `);

      if (info) {
        if (info.chatAtivo) {
          tagChat.style.borderColor = '#00c853';
          tagChat.style.color = '#00c853';
          tagChat.textContent = '💬 OK';
        }
        if (info.alturaVideo > 0) {
          const baixa = info.alturaVideo <= 180;
          tagRes.style.borderColor = baixa ? '#00c853' : '#29b6f6';
          tagRes.style.color = baixa ? '#00c853' : '#29b6f6';
          tagRes.textContent = `${baixa ? '🟢' : '📺'} ${info.alturaVideo}p`;
        }
      }
    } catch {}
  }

  const intervalCheck = setInterval(checarStatusCelula, 4500);

  player.addEventListener('new-window', (evento) => {
    evento.preventDefault();
    window.twitchMod.abrirExterno(evento.url);
  });

  topo.append(nomeUser, tagChat, tagRes);
  celula.append(topo, player);

  return {
    celula,
    player,
    nomeUser,
    usuario: conta.usuario,
    intervalCheck
  };
}

// ─── Gerenciar Card do Canal e Sincronizar as 4 Contas nele ─────────────────

function sincronizarCelulasDoCanal(registroCanal) {
  const contasLogadas = contasAtuais.filter(c => c.logado);

  // Se nenhuma conta estiver logada ainda, usa o Slot 1 como padrão
  const listaAlvo = contasLogadas.length > 0 ? contasLogadas : [contasAtuais[0]].filter(Boolean);
  const idsAtivos = listaAlvo.map(c => String(c.id));

  // Remove células de contas que foram desconectadas
  for (const [slotId, celObj] of Object.entries(registroCanal.celulas)) {
    if (!idsAtivos.includes(slotId)) {
      try {
        clearInterval(celObj.intervalCheck);
        celObj.player.stop();
        celObj.player.src = 'about:blank';
      } catch {}
      celObj.celula.remove();
      delete registroCanal.celulas[slotId];
    }
  }

  // Adiciona ou atualiza células das contas logadas
  for (const conta of listaAlvo) {
    const existente = registroCanal.celulas[conta.id];
    if (existente) {
      if (existente.usuario !== conta.usuario) {
        existente.usuario = conta.usuario;
        existente.nomeUser.textContent = `👤${conta.id}: ${conta.usuario || 'Não logado'}`;
        try {
          existente.player.loadURL(`https://www.twitch.tv/${encodeURIComponent(registroCanal.canal)}`);
        } catch {}
      }
    } else {
      const novaCelula = criarCelulaConta(registroCanal.canal, conta);
      registroCanal.celulas[conta.id] = novaCelula;
      registroCanal.subgrade.appendChild(novaCelula.celula);
    }
  }
}

function criarCardCanal(live) {
  const card = document.createElement('article');
  card.className = 'card';
  card.dataset.canal = live.canal;

  const topo = document.createElement('div');
  topo.className = 'card-topo';

  const canal = document.createElement('span');
  canal.className = 'canal';
  canal.textContent = `🟣 ${live.canal}`;

  const meta = document.createElement('span');
  meta.className = 'meta';
  meta.textContent = live.jogo || live.titulo || '';

  const selo = document.createElement('span');
  selo.className = 'selo';
  selo.textContent = 'AO VIVO';

  const subgrade = document.createElement('div');
  subgrade.className = 'subgrade-contas';

  topo.append(canal, meta, selo);
  card.append(topo, subgrade);

  const registro = {
    canal: live.canal,
    card,
    meta,
    subgrade,
    celulas: {}
  };

  sincronizarCelulasDoCanal(registro);
  return registro;
}

// ─── Gerenciamento Geral da Grade ───────────────────────────────────────────

function atualizarVazio() {
  const vazio = document.getElementById('vazio');
  const quantidade = Object.keys(cards).length;

  if (quantidade === 0 && !vazio) {
    const novo = document.createElement('div');
    novo.id = 'vazio';
    novo.innerHTML = '<strong>Nenhum canal configurado está ao vivo agora.</strong><span>Verifique config.json para adicionar mais streamers.</span>';
    grade.appendChild(novo);
  }

  if (quantidade > 0 && vazio) {
    vazio.remove();
  }
}

function adicionarOuAtualizar(live) {
  const existente = cards[live.canal];
  if (existente) {
    existente.meta.textContent = live.jogo || live.titulo || '';
    sincronizarCelulasDoCanal(existente);
    return;
  }

  cards[live.canal] = criarCardCanal(live);
  grade.appendChild(cards[live.canal].card);
}

function removerCanal(canal) {
  const registro = cards[canal];
  if (!registro) return;

  for (const celObj of Object.values(registro.celulas)) {
    try {
      clearInterval(celObj.intervalCheck);
      celObj.player.stop();
      celObj.player.src = 'about:blank';
    } catch {}
  }

  registro.card.remove();
  delete cards[canal];
}

// ─── Consulta Periódica de Lives ────────────────────────────────────────────

async function atualizar() {
  if (consultando) return;
  consultando = true;

  try {
    status.textContent = 'Verificando lives…';

    const lives = await window.twitchMod.getLives();
    livesAtuais = lives;
    const online = lives.map(live => live.canal.toLowerCase());

    for (const live of lives) {
      live.canal = live.canal.toLowerCase();
      adicionarOuAtualizar(live);
    }

    for (const canal of Object.keys(cards)) {
      if (!online.includes(canal)) {
        removerCanal(canal);
      }
    }

    atualizarVazio();

    const qtdContas = contasAtuais.filter(c => c.logado).length;
    const hora = new Date().toLocaleTimeString('pt-BR');
    status.textContent = `${online.length} live(s) × ${qtdContas} conta(s) — ${hora}`;
  } catch (erro) {
    status.textContent = `Erro: ${erro.message}`;
  } finally {
    consultando = false;
  }
}

async function iniciar() {
  try {
    contasAtuais = await window.twitchMod.checarContas();
    renderizarBarraContas();

    const cfg = await window.twitchMod.getConfig();
    intervalo = Math.max(30, Number(cfg.intervalo) || 60);

    await atualizar();
    setInterval(atualizar, intervalo * 1000);
  } catch (erro) {
    status.textContent = `Erro: ${erro.message}`;
  }
}

if (typeof window.twitchMod.aoAtualizarContas === 'function') {
  window.twitchMod.aoAtualizarContas((novasContas) => {
    contasAtuais = novasContas;
    renderizarBarraContas();
    for (const registro of Object.values(cards)) {
      sincronizarCelulasDoCanal(registro);
    }
  });
}

iniciar();