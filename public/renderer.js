const grade = document.getElementById('grade');
const painelOculto = document.getElementById('painel-oculto');
const status = document.getElementById('status');
const barraContas = document.getElementById('barra-contas');
const btnModoEco = document.getElementById('btn-modo-eco');
const btnOcultarPlayers = document.getElementById('btn-ocultar-players');
const selPerfilFarm = document.getElementById('sel-perfil-farm');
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
let maxLivesSimultaneas = 2;
let maxContasAtivas = 4;
let modoRodizio = true;
let rodizioSecIndex = 0;
let consultando = false;
let saldosCache = { saldosPorConta: {}, parceirosMap: {} };
let lastPainelRenderAt = 0;
let painelRenderTimer = null;
const lastDeslogadoReparoAt = {};
const repararSlotEmAndamento = new Set();

// Padrão: Painel Oculto + Ultra-Eco + C1 Fixa + Rodízio C2-C4 (só 3 players pro i3-5005U)
let modoUltraEco = localStorage.getItem('modoUltraEco') !== 'false';
let modoOculto = localStorage.getItem('ocultarPlayers') !== 'false';
if (!localStorage.getItem('perfilFarmMigradoV2')) {
  if (localStorage.getItem('perfilFarm') === '4-2') {
    localStorage.setItem('perfilFarm', 'rot-1');
  }
  localStorage.setItem('perfilFarmMigradoV2', '1');
}
let perfilFarm = localStorage.getItem('perfilFarm') || 'rot-1';

const ULTRA_ECO_CSS = `
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
    box-shadow: none !important;
    text-shadow: none !important;
  }
  video {
    width: 160px !important;
    height: 90px !important;
    opacity: 0.08 !important;
    pointer-events: none !important;
  }
  .chat-scrollable-area__message-container,
  #side-nav,
  [data-a-target="side-nav-bar"],
  .channel-info-content,
  .about-section,
  .extensions-video-overlay-size-container,
  .channel-leaderboard {
    display: none !important;
  }
  .chat-list--default {
    contain: strict !important;
  }
  body, .tw-root--theme-light, .tw-root--theme-dark {
    background: #0e0e10 !important;
    color: #efeff1 !important;
  }
`;

const UA_CHROME = navigator.userAgent
  .replace(/\s*Electron\/[^\s]+/gi, '')
  .replace(/\s*twitch-mod\/[^\s]+/gi, '')
  .trim();

function aplicarPerfilFarm(val) {
  perfilFarm = val || 'rot-1';
  if (perfilFarm === 'rot-1') {
    modoRodizio = true;
    maxContasAtivas = 4;
    maxLivesSimultaneas = 2;
    return;
  }
  modoRodizio = false;
  const [cStr, lStr] = String(perfilFarm).split('-');
  maxContasAtivas = Math.max(1, Math.min(4, Number(cStr) || 4));
  maxLivesSimultaneas = Math.max(1, Math.min(2, Number(lStr) || 2));
}
aplicarPerfilFarm(perfilFarm);

function atualizarVisualModoOculto() {
  if (grade) grade.classList.toggle('players-ocultos', modoOculto);
  if (painelOculto) painelOculto.classList.toggle('ativo', modoOculto);
  if (btnOcultarPlayers) {
    btnOcultarPlayers.textContent = modoOculto ? '📺 Mostrar Players' : '🙈 Painel Sem Vídeo';
    btnOcultarPlayers.style.borderColor = modoOculto ? '#00c853' : '#4b4b54';
    btnOcultarPlayers.style.color = modoOculto ? '#00c853' : '#e4e4e7';
  }
  try { window.twitchMod?.setWebviewFps?.(modoOculto ? 1 : 15); } catch {}
  renderizarPainelOculto();
}

if (btnOcultarPlayers) {
  btnOcultarPlayers.addEventListener('click', () => {
    modoOculto = !modoOculto;
    localStorage.setItem('ocultarPlayers', String(modoOculto));
    atualizarVisualModoOculto();
  });
}

if (selPerfilFarm) {
  selPerfilFarm.value = perfilFarm;
  selPerfilFarm.addEventListener('change', () => {
    aplicarPerfilFarm(selPerfilFarm.value);
    localStorage.setItem('perfilFarm', perfilFarm);
    atualizar();
  });
}

// ─── Modo Eco ───────────────────────────────────────────────────────────────

function atualizarBotaoModo() {
  if (!btnModoEco) return;
  if (modoUltraEco) {
    btnModoEco.textContent = '⚡ Ultra-Eco: ON (Sem Render)';
    btnModoEco.style.borderColor = '#00c853';
    btnModoEco.style.color = '#00c853';
  } else {
    btnModoEco.textContent = '📺 Ultra-Eco: OFF (160p Visível)';
    btnModoEco.style.borderColor = '#29b6f6';
    btnModoEco.style.color = '#29b6f6';
  }
}

async function aplicarCssEcoCelula(celObj) {
  if (!celObj?.player) return;
  try {
    if (modoUltraEco && !celObj.cssKey) {
      celObj.cssKey = await celObj.player.insertCSS(ULTRA_ECO_CSS);
    } else if (!modoUltraEco && celObj.cssKey) {
      await celObj.player.removeInsertedCSS(celObj.cssKey);
      celObj.cssKey = null;
    }
  } catch {}
}

if (btnModoEco) {
  atualizarBotaoModo();
  btnModoEco.addEventListener('click', () => {
    modoUltraEco = !modoUltraEco;
    localStorage.setItem('modoUltraEco', String(modoUltraEco));
    atualizarBotaoModo();
    for (const cardObj of Object.values(cards)) {
      for (const celula of Object.values(cardObj.celulas)) {
        aplicarCssEcoCelula(celula);
      }
    }
  });
}

atualizarVisualModoOculto();

// ─── Barra Superior das 4 Contas ────────────────────────────────────────────

function renderizarBarraContas() {
  barraContas.innerHTML = '';

  for (const conta of contasAtuais) {
    const box = document.createElement('div');
    box.className = `slot-conta ${conta.logado ? 'conectada' : ''}`;
    if (conta.tokenInvalido) {
      box.style.borderColor = '#e91916';
      box.style.background = 'rgba(233, 25, 22, 0.14)';
    }

    const dot = document.createElement('span');
    dot.className = 'dot';

    const label = document.createElement('span');
    label.className = 'slot-nome';
    label.textContent = conta.logado
      ? `${conta.id}: ${conta.usuario}`
      : (conta.tokenInvalido ? `⚠️ ${conta.id}: Token expirado` : `Conta ${conta.id}: Vazia`);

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

// ─── Script Injetado (CSP-safe: CSS via insertCSS; JS foca qualidade/baús) ────

function gerarScriptInjecao() {
  return `
(function() {
  if (window.__twitchModInjetado) return;
  window.__twitchModInjetado = true;
  try {
    localStorage.setItem('video-quality', '{"default":"160p30"}');
    localStorage.setItem('lowLatencyModeEnabled', 'false');
    localStorage.setItem('twilight.theme', '1');
    localStorage.setItem('mature', 'true');
  } catch (e) {}

  try {
    Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
    Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
    document.hasFocus = () => true;
  } catch (e) {}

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
      while (chatContainer.children.length > 2) {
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

  function coletarBauEVerificarErros() {
    // Coleta baú verde (+50 pontos a cada 15 min) com segurança para não abrir a loja
    const botoes = document.querySelectorAll(
      'button[aria-label*="Claim Bonus" i], button[aria-label*="Resgatar bônus" i], [data-test-selector="community-points-summary"] button'
    );
    for (const b of botoes) {
      if (b.disabled) continue;
      const temIconeBau = Boolean(b.querySelector('.claimable-bonus__icon, [class*="claimable-bonus"]'));
      const aria = (b.getAttribute('aria-label') || '').toLowerCase();
      if (temIconeBau || aria.includes('claim bonus') || aria.includes('resgatar bônus') || aria.includes('recompensa de pontos')) {
        b.click();
        window.__twitchModBaus = (window.__twitchModBaus || 0) + 1;
      }
    }

    // Se player exibiu erro (#1000/#2000/#3000/#4000), clica no reload nativo do player
    const btnErro = document.querySelector('[data-a-target="player-error-reload-button"], button[data-test-selector="player-reload-button"]');
    if (btnErro) btnErro.click();
  }

  function executarRotinaLeveWebview() {
    dispensarAvisosEAbrirChat();
    gerenciarVideoEQualidade();
    coletarBauEVerificarErros();
    limparDomPesado();
  }

  setTimeout(executarRotinaLeveWebview, 3000);
  setInterval(executarRotinaLeveWebview, 15000);
})();
`;
}

// ─── Criar Célula de uma Conta dentro do Card do Canal ──────────────────────

function atualizarTotalBausUi() {
  let total = 0;
  for (const reg of Object.values(cards)) {
    for (const cel of Object.values(reg.celulas)) {
      total += Number(cel.baus || 0);
    }
  }
  const el = document.getElementById('lbl-baus-total');
  if (el) el.textContent = `🎁 ${total} baú(s)`;
}

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function agendarRenderPainelOculto(imediato = false) {
  if (!painelOculto || !modoOculto || document.hidden) return;
  const agora = Date.now();
  if (imediato || agora - lastPainelRenderAt >= 2800) {
    lastPainelRenderAt = agora;
    if (painelRenderTimer) { clearTimeout(painelRenderTimer); painelRenderTimer = null; }
    renderizarPainelOculto();
  } else if (!painelRenderTimer) {
    painelRenderTimer = setTimeout(() => {
      painelRenderTimer = null;
      lastPainelRenderAt = Date.now();
      renderizarPainelOculto();
    }, 2800 - (agora - lastPainelRenderAt));
  }
}

function renderizarPainelOculto() {
  if (!painelOculto || !modoOculto) return;
  const listaCards = Object.values(cards);
  if (!listaCards.length) {
    painelOculto.innerHTML = '<div class="painel-card"><b>Aguardando lives parceiras do PokéIdle ficarem online...</b></div>';
    return;
  }

  painelOculto.innerHTML = '';
  for (const reg of listaCards) {
    const box = document.createElement('div');
    box.className = 'painel-card';
    box.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span>🟣 <b>${escHtml(reg.canal)}</b> <span style="color:#adadb8;font-size:11px;">${escHtml(reg.meta?.textContent || '')}</span></span>
        <span class="selo">AO VIVO · 160p TRAVADO</span>
      </div>
      <div class="painel-grid"></div>
    `;
    const grid = box.querySelector('.painel-grid');
    const cels = Object.values(reg.celulas);
    for (const c of cels) {
      const cellEl = document.createElement('div');
      cellEl.className = 'painel-cell';
      const tempoStr = c.ultimoTempoVideo > 0 ? `${Math.round(c.ultimoTempoVideo)}s` : 'carregando';
      cellEl.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <b>👤C${escHtml(c.contaId)}: ${escHtml(c.usuario || 'Não logado')}</b>
          <button class="btn-secundario btn-rec" style="min-height:22px;padding:0 6px;">🔄</button>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:5px;">
          <span class="tag-mini" style="border-color:${c.chatOk ? '#00c853' : '#f59e0b'};color:${c.chatOk ? '#00c853' : '#fbbf24'}">${escHtml(c.chatTxt || '⏳ fila')}</span>
          <span class="tag-mini" style="border-color:${c.resOk ? '#00c853' : '#29b6f6'};color:${c.resOk ? '#00c853' : '#29b6f6'}">${escHtml(c.resTxt || '160p...')}</span>
          <span class="tag-mini" style="border-color:#00c853;color:#00c853">🎁${c.baus || 0}</span>
          <span class="tag-mini" style="border-color:#a855f7;color:#d8b4fe">${escHtml(c.saldoTxt || '💰--')}</span>
        </div>
        <div style="color:#adadb8;font-size:11px;">Player: ${tempoStr}</div>
      `;
      cellEl.querySelector('.btn-rec').onclick = () => {
        try {
          if (!c.player.getAttribute('src') && c.loadItem?.url) {
            c.player.setAttribute('src', c.loadItem.url);
          } else {
            c.player.reload();
          }
        } catch {}
      };
      grid.appendChild(cellEl);
    }
    painelOculto.appendChild(box);
  }
}

// Fila sequencial estrita: só inicia o próximo <webview> quando o anterior terminar dom-ready + pausa curta
const filaCarga = [];
let carregandoWebview = false;
let filaTimerAgendado = null;

function agendarProcessamentoFila(ms = 120) {
  if (filaTimerAgendado) return;
  filaTimerAgendado = setTimeout(() => {
    filaTimerAgendado = null;
    processarFilaCarga();
  }, ms);
}

function processarFilaCarga() {
  if (carregandoWebview || !filaCarga.length) return;
  filaCarga.sort((a, b) => Number(a.contaId) - Number(b.contaId));
  const item = filaCarga.shift();
  if (!item || !item.player || item.cancelado) {
    agendarProcessamentoFila(80);
    return;
  }
  if (!item.player.isConnected) {
    if ((item.retries = (item.retries || 0) + 1) <= 30) {
      filaCarga.unshift(item);
      agendarProcessamentoFila(150);
      return;
    }
    agendarProcessamentoFila(80);
    return;
  }

  carregandoWebview = true;
  if (item.registroCel && !item.registroCel.chatOk) {
    item.registroCel.chatTxt = '⏳ abrindo...';
    agendarRenderPainelOculto();
  }
  let liberou = false;
  const liberar = () => {
    if (liberou) return;
    liberou = true;
    item.player.removeEventListener('dom-ready', onPronto);
    clearTimeout(maxTimer);
    setTimeout(() => {
      carregandoWebview = false;
      processarFilaCarga();
    }, 2500);
  };
  const onPronto = () => liberar();
  const maxTimer = setTimeout(liberar, 8000);
  item.player.addEventListener('dom-ready', onPronto, { once: true });
  try {
    item.player.setAttribute('src', item.url);
  } catch {
    liberar();
  }
}

function agendarCargaWebview(player, url, contaId, registroCel = null) {
  const item = { player, url, contaId, registroCel, cancelado: false, retries: 0 };
  filaCarga.push(item);
  // Aguarda card ser anexado ao DOM (#grade.appendChild) antes de disparar
  agendarProcessamentoFila(120);
  return item;
}

function desligarCelula(celObj) {
  if (!celObj) return;
  try {
    if (celObj.loadItem) celObj.loadItem.cancelado = true;
    if (celObj.intervalCheck) clearInterval(celObj.intervalCheck);
    celObj.player?.stop?.();
    if (celObj.player) celObj.player.src = 'about:blank';
  } catch {}
}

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
  tagChat.textContent = '⏳...';

  const tagRes = document.createElement('span');
  tagRes.className = 'tag-mini';
  tagRes.textContent = '160p...';

  const tagBau = document.createElement('span');
  tagBau.className = 'tag-mini';
  tagBau.style.borderColor = '#00c853';
  tagBau.style.color = '#00c853';
  tagBau.textContent = '🎁0';

  const tagSaldo = document.createElement('span');
  tagSaldo.className = 'tag-mini';
  tagSaldo.style.borderColor = '#a855f7';
  tagSaldo.style.color = '#d8b4fe';
  const saldoIni = saldosCache.saldosPorConta?.[conta.id]?.[canalNome];
  const saldoIniTxt = saldoIni !== undefined ? `💰${Number(saldoIni).toLocaleString('pt-BR')}` : '💰--';
  tagSaldo.textContent = saldoIniTxt;

  const player = document.createElement('webview');
  player.className = 'player';
  player.setAttribute('partition', conta.partition);
  player.setAttribute('useragent', UA_CHROME);
  player.setAttribute('webpreferences', 'contextIsolation=yes,nodeIntegration=no');

  const registroCel = {
    contaId: conta.id,
    celula,
    player,
    nomeUser,
    tagChat,
    tagRes,
    tagBau,
    tagSaldo,
    usuario: conta.usuario,
    chatOk: false,
    chatTxt: '⏳ fila',
    resOk: false,
    resTxt: '160p...',
    saldoTxt: saldoIniTxt,
    saldoInicial: saldoIni !== undefined ? Number(saldoIni) : null,
    ultimoSaldoConhecido: saldoIni !== undefined ? Number(saldoIni) : null,
    ultimoGanhoSaldoAt: Date.now(),
    ultimoReparoSemPontosAt: 0,
    cssKey: null,
    baus: 0,
    ultimoTempoVideo: -1,
    ticksTravado: 0,
    falhasExec: 0,
    deslogado: false,
    loadItem: null,
    intervalCheck: null,
  };

  const url = `https://www.twitch.tv/${encodeURIComponent(canalNome)}`;
  registroCel.loadItem = agendarCargaWebview(player, url, conta.id, registroCel);

  function agendarReloadCrash(motivo) {
    registroCel.chatOk = false;
    registroCel.chatTxt = `💥 ${motivo}, recarregando...`;
    tagChat.style.borderColor = '#e91916';
    tagChat.style.color = '#fca5a5';
    tagChat.textContent = '💥 Crash';
    registroCel.falhasExec = 0;
    registroCel.ticksTravado = 0;
    agendarRenderPainelOculto();
    setTimeout(() => {
      if (!registroCel.celula.isConnected) return;
      try {
        if (player.getAttribute('src')) {
          player.reload();
        } else {
          player.loadURL(url);
        }
      } catch {}
    }, 2500);
  }

  registroCel.agendarReloadCrash = agendarReloadCrash;

  player.addEventListener('render-process-gone', () => {
    agendarReloadCrash('Crash');
  });

  player.addEventListener('dom-ready', () => {
    registroCel.falhasExec = 0;
    player.setAudioMuted(true);
    // Zoom 0.35 garante largura interna >1000px mantendo a coluna do Chat e Baú montada
    player.setZoomFactor(0.35);
    aplicarCssEcoCelula(registroCel);
    player.executeJavaScript(gerarScriptInjecao()).catch(() => {});
    if (!registroCel.chatOk) registroCel.chatTxt = '🔄 chat...';
    agendarRenderPainelOculto();
    checarStatusCelula();
  });

  async function tentarRepararDeslogado() {
    if (typeof window.twitchMod.repararSlot !== 'function') return;
    if (repararSlotEmAndamento.has(conta.id)) return;
    const agora = Date.now();
    if (agora - (lastDeslogadoReparoAt[conta.id] || 0) < 120_000) return;

    lastDeslogadoReparoAt[conta.id] = agora;
    repararSlotEmAndamento.add(conta.id);
    try {
      const res = await window.twitchMod.repararSlot(conta.id);
      if (res?.reparado && registroCel.celula.isConnected) {
        registroCel.chatTxt = '🔄 Token reaplicado...';
        registroCel.ticksTravado = 0;
        registroCel.deslogado = false;
        agendarRenderPainelOculto();
        try { player.reload(); } catch {}
      }
    } catch {} finally {
      repararSlotEmAndamento.delete(conta.id);
    }
  }

  async function checarStatusCelula() {
    if (registroCel.checando || !player.getAttribute('src') || !registroCel.celula.isConnected) return;
    registroCel.checando = true;
    try {
      player.setAudioMuted(true);
      const info = await Promise.race([
        player.executeJavaScript(`
          (function() {
            const chatContainer = document.querySelector('[data-a-target="chat-scroller"], .chat-scrollable-area__message-container, [data-test-selector="chat-room-component-layout"], [data-test-selector="community-points-summary"]');
            const loginBtn = document.querySelector('[data-a-target="login-button"]');
            const video = document.querySelector('video');
            return {
              chatAtivo: Boolean(chatContainer),
              deslogado: Boolean(loginBtn),
              alturaVideo: video ? (video.videoHeight || 0) : 0,
              tempoVideo: video ? (video.currentTime || 0) : 0,
              pausado: video ? Boolean(video.paused) : true,
              baus: Number(window.__twitchModBaus || 0)
            };
          })()
        `),
        new Promise((_, reject) => setTimeout(() => reject(new Error('exec_timeout')), 10000))
      ]);

      registroCel.falhasExec = 0;
      if (info) {
        registroCel.deslogado = Boolean(info.deslogado);
        if (info.deslogado) {
          registroCel.chatOk = false;
          registroCel.chatTxt = '⚠️ Deslogado!';
          tagChat.style.borderColor = '#e91916';
          tagChat.style.color = '#fca5a5';
          tagChat.textContent = '⚠️ Deslogado';
          tentarRepararDeslogado();
        } else if (info.chatAtivo) {
          registroCel.chatOk = true;
          registroCel.chatTxt = '💬 OK';
          tagChat.style.borderColor = '#00c853';
          tagChat.style.color = '#00c853';
          tagChat.textContent = '💬 OK';
        }
        if (info.alturaVideo > 0) {
          const baixa = info.alturaVideo <= 180;
          registroCel.resOk = baixa;
          registroCel.resTxt = `${baixa ? '🟢' : '📺'} ${info.alturaVideo}p`;
          tagRes.style.borderColor = baixa ? '#00c853' : '#29b6f6';
          tagRes.style.color = baixa ? '#00c853' : '#29b6f6';
          tagRes.textContent = registroCel.resTxt;
        }
        if (info.baus !== registroCel.baus) {
          registroCel.baus = info.baus;
          tagBau.textContent = `🎁${info.baus}`;
          atualizarTotalBausUi();
        }
        // Watchdog anti-travamento: só conta depois que começou a carregar (ignores queue wait)
        if (info.tempoVideo > 0 && Math.abs(info.tempoVideo - registroCel.ultimoTempoVideo) > 0.2) {
          registroCel.ultimoTempoVideo = info.tempoVideo;
          registroCel.ticksTravado = 0;
        } else {
          registroCel.ticksTravado++;
          if (registroCel.ticksTravado >= 9) {
            registroCel.ticksTravado = 0;
            player.reload();
          }
        }
      }
      const sAtual = saldosCache.saldosPorConta?.[conta.id]?.[canalNome];
      if (sAtual !== undefined) {
        const sNum = Number(sAtual);
        if (registroCel.saldoInicial == null) {
          registroCel.saldoInicial = sNum;
          registroCel.ultimoSaldoConhecido = sNum;
          registroCel.ultimoGanhoSaldoAt = Date.now();
        } else if (sNum !== registroCel.ultimoSaldoConhecido) {
          if (sNum > registroCel.ultimoSaldoConhecido) {
            registroCel.ultimoGanhoSaldoAt = Date.now();
          } else {
            // Resgate/gasto reduziu o saldo: atualiza referência sem falso alarme
            registroCel.saldoInicial = sNum;
            registroCel.ultimoGanhoSaldoAt = Date.now();
          }
          registroCel.ultimoSaldoConhecido = sNum;
        }
        const ganho = Math.max(0, sNum - (registroCel.saldoInicial ?? sNum));
        const ganhoStr = ganho > 0 ? ` (+${ganho})` : '';
        registroCel.saldoTxt = `💰${sNum.toLocaleString('pt-BR')}${ganhoStr}`;
        tagSaldo.textContent = registroCel.saldoTxt;

        // Watchdog anti-0-pontos: se o vídeo está rodando há >= 18 min sem creditar NENHUM ponto na Twitch, reaplica token e recarrega!
        const semGanhoMs = Date.now() - (registroCel.ultimoGanhoSaldoAt || Date.now());
        const cooldownReparoMs = Date.now() - (registroCel.ultimoReparoSemPontosAt || 0);
        if (semGanhoMs >= 18 * 60_000 && cooldownReparoMs >= 18 * 60_000 && !registroCel.deslogado) {
          registroCel.ultimoReparoSemPontosAt = Date.now();
          registroCel.ultimoGanhoSaldoAt = Date.now();
          registroCel.chatTxt = '⚠️ 0 pts/18m (reparando)';
          tagChat.style.borderColor = '#f59e0b';
          tagChat.style.color = '#fbbf24';
          tagChat.textContent = '⚠️ 0 pts (reparando)';
          tentarRepararDeslogado();
        }
      }
      agendarRenderPainelOculto();
    } catch {
      registroCel.falhasExec = (registroCel.falhasExec || 0) + 1;
      registroCel.chatOk = false;
      registroCel.chatTxt = `⚠️ Sem resp (${registroCel.falhasExec}/6)`;
      tagChat.style.borderColor = '#e91916';
      tagChat.style.color = '#fca5a5';
      tagChat.textContent = `⚠️ Travou (${registroCel.falhasExec})`;
      agendarRenderPainelOculto();
      if (registroCel.falhasExec >= 6) {
        registroCel.falhasExec = 0;
        registroCel.ticksTravado = 0;
        try { player.reload(); } catch {}
      }
    } finally {
      registroCel.checando = false;
    }
  }

  registroCel.intervalCheck = setInterval(checarStatusCelula, 35000);

  player.addEventListener('new-window', (evento) => {
    evento.preventDefault();
    window.twitchMod.abrirExterno(evento.url);
  });

  topo.append(nomeUser, tagChat, tagRes, tagBau, tagSaldo);
  celula.append(topo, player);

  return registroCel;
}

// ─── Gerenciar Card do Canal e Sincronizar as Contas nele ───────────────────

function sincronizarCelulasDoCanal(registroCanal, idxCanal = null) {
  const contasLogadas = contasAtuais.filter(c => c.logado);

  // Prioriza Conta 1 primeiro e limita conforme perfil escolhido (i3-5005U)
  const ordenadas = (contasLogadas.length > 0 ? contasLogadas : [contasAtuais[0]].filter(Boolean))
    .slice()
    .sort((a, b) => Number(a.id) - Number(b.id));

  let listaAlvo = [];
  if (modoRodizio) {
    const pos = idxCanal !== null ? idxCanal : Math.max(0, Object.keys(cards).indexOf(registroCanal.canal));
    const principal = ordenadas[0];
    const secundarias = ordenadas.slice(1);
    if (principal) listaAlvo.push(principal);
    if (pos === 0 && secundarias.length > 0) {
      listaAlvo.push(secundarias[rodizioSecIndex % secundarias.length]);
    }
  } else {
    listaAlvo = ordenadas.slice(0, maxContasAtivas);
  }
  const idsAtivos = listaAlvo.map(c => String(c.id));

  for (const [slotId, celObj] of Object.entries(registroCanal.celulas)) {
    if (!idsAtivos.includes(slotId)) {
      desligarCelula(celObj);
      celObj.celula.remove();
      delete registroCanal.celulas[slotId];
    }
  }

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
  agendarRenderPainelOculto();
}

function criarCardCanal(live, idxCanal = 0) {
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

  sincronizarCelulasDoCanal(registro, idxCanal);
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

function adicionarOuAtualizar(live, idxCanal = 0) {
  const existente = cards[live.canal];
  if (existente) {
    existente.meta.textContent = live.jogo || live.titulo || '';
    sincronizarCelulasDoCanal(existente, idxCanal);
    return;
  }

  cards[live.canal] = criarCardCanal(live, idxCanal);
  grade.appendChild(cards[live.canal].card);
}

function removerCanal(canal) {
  const registro = cards[canal];
  if (!registro) return;

  for (const celObj of Object.values(registro.celulas)) {
    desligarCelula(celObj);
  }

  registro.card.remove();
  delete cards[canal];
  renderizarPainelOculto();
}

// ─── Consulta Periódica de Lives (Top 2 Sticky = Limite real de pontos Twitch)

function escolherMelhoresLives(lives) {
  const elegiveis = lives.filter((l) => l.pontosAtivos !== false && l.temRecompensaPokeIdle !== false);
  const boasXp = elegiveis.filter((l) =>
    l.temPacote1h || (Number(l.minXpCost) > 0 && l.c1FaltaXp != null && Number(l.c1FaltaXp) <= 250),
  );
  const pool = boasXp.length >= maxLivesSimultaneas
    ? boasXp
    : (elegiveis.length > 0 ? elegiveis : lives);
  const mapaPool = new Map(pool.map((l) => [l.canal.toLowerCase(), l]));

  // Mantém as streams já abertas (sticky) APENAS se continuarem no pool bom (evita ficar preso em canal com 1h OFF/PAUSADO)
  const escolhidas = [];
  for (const canalAberto of Object.keys(cards)) {
    const live = mapaPool.get(canalAberto);
    if (live && escolhidas.length < maxLivesSimultaneas) {
      escolhidas.push(live);
    }
  }

  // Prioriza canais onde C1 está perto de completar um pacote de XP ativo, depois pacote 1h (300 pts), depois menor custo de XP
  const scoreLive = (l) => {
    let s = 0;
    if (l.temPacote1h) s += 100;
    if (Number(l.minXpCost) > 0 && l.c1FaltaXp != null && Number(l.c1FaltaXp) <= 250) {
      s += 140 - Math.min(120, Number(l.c1FaltaXp) / 2);
    }
    if (Number(l.minXpCost) > 0) s += Math.max(0, 60 - Number(l.minXpCost) / 60);
    if (/poke/i.test(l.titulo || '')) s += 15;
    s += Math.min(20, Number(l.c1Saldo || 0) / 30);
    return s;
  };

  const restantes = pool
    .filter((l) => !escolhidas.some((e) => e.canal.toLowerCase() === l.canal.toLowerCase()))
    .sort((a, b) => {
      const diff = scoreLive(b) - scoreLive(a);
      if (Math.abs(diff) > 0.5) return diff;
      return Number(b.espectadores || 0) - Number(a.espectadores || 0);
    });

  while (escolhidas.length < maxLivesSimultaneas && restantes.length > 0) {
    escolhidas.push(restantes.shift());
  }
  return escolhidas;
}

async function atualizarSaldosBg() {
  if (typeof window.twitchMod.getSaldosCanais !== 'function') return;
  try {
    const res = await window.twitchMod.getSaldosCanais();
    if (res) saldosCache = res;
  } catch {}
}

async function abrirModalSaldos() {
  const modal = document.getElementById('modal-saldos');
  const box = document.getElementById('conteudo-saldos');
  if (!modal || !box) return;
  box.innerHTML = 'Consultando todos os parceiros e saldos na Twitch GQL…';
  modal.showModal();
  await atualizarSaldosBg();

  const pMap = saldosCache.parceirosMap || {};
  const sContas = saldosCache.saldosPorConta || {};
  const contasLog = contasAtuais.filter((c) => c.logado);
  const canais = Object.keys(pMap).sort((a, b) => Number(!!pMap[b]?.aoVivo) - Number(!!pMap[a]?.aoVivo));
  if (!canais.length) {
    box.innerHTML = 'Conecte ao menos 1 conta para consultar os saldos via Twitch GQL.';
    return;
  }

  const headContas = contasLog.map((c) => `<th style="text-align:right;padding:4px 6px;">C${c.id}</th>`).join('');
  const linhas = canais.map((canal) => {
    const info = pMap[canal] || {};
    const statusTxt = info.aoVivo ? `🟢 ${info.espectadores}` : '⚫ off';
    const pokeBadge = info.temRecompensaPokeIdle
      ? (info.temPacote1h ? '✅ 1h–10h' : '🟡 só 10h')
      : '❌ sem PokéIdle';
    const colsSaldo = contasLog.map((c) => {
      const v = sContas[c.id]?.[canal] ?? 0;
      return `<td style="text-align:right;padding:4px 6px;">${Number(v).toLocaleString('pt-BR')}</td>`;
    }).join('');
    return `<tr style="border-bottom:1px solid #2d2d35;">
      <td style="padding:4px 6px;"><b>${canal}</b></td>
      <td style="padding:4px 6px;">${statusTxt}</td>
      <td style="padding:4px 6px;">${pokeBadge}</td>
      ${colsSaldo}
    </tr>`;
  }).join('');

  box.innerHTML = `<table style="width:100%;border-collapse:collapse;">
    <thead><tr style="border-bottom:1px solid #444;"><th style="text-align:left;padding:4px 6px;">Canal</th><th style="text-align:left;padding:4px 6px;">Live</th><th style="text-align:left;padding:4px 6px;">Bônus PokéIdle</th>${headContas}</tr></thead>
    <tbody>${linhas}</tbody>
  </table>`;
}

document.getElementById('btn-auditar-saldos')?.addEventListener('click', abrirModalSaldos);
document.getElementById('btn-fechar-saldos')?.addEventListener('click', () => document.getElementById('modal-saldos')?.close());
document.getElementById('btn-reaplicar-tokens')?.addEventListener('click', async () => {
  const btn = document.getElementById('btn-reaplicar-tokens');
  if (btn) btn.disabled = true;
  try {
    const res = await window.twitchMod.importarTokensArquivo();
    if (Array.isArray(res?.contas)) {
      contasAtuais = res.contas;
      renderizarBarraContas();
    }
    for (const registro of Object.values(cards)) {
      sincronizarCelulasDoCanal(registro);
      for (const cel of Object.values(registro.celulas)) {
        if (cel.deslogado || !cel.chatOk) {
          try { cel.player.reload(); } catch {}
        }
      }
    }
    status.textContent = `Tokens reaplicados: ${Number(res?.importados || 0)} slot(s) atualizado(s).`;
  } catch (err) {
    status.textContent = `Erro ao reaplicar tokens: ${err.message}`;
  } finally {
    if (btn) btn.disabled = false;
  }
});

async function atualizar() {
  if (consultando) return;
  consultando = true;

  try {
    status.textContent = 'Verificando lives…';

    const lives = await window.twitchMod.getLives();
    livesAtuais = lives.map((l) => ({ ...l, canal: l.canal.toLowerCase() }));
    const ativasFarm = escolherMelhoresLives(livesAtuais);
    const idsAtivas = ativasFarm.map((live) => live.canal.toLowerCase());

    for (let i = 0; i < ativasFarm.length; i++) {
      adicionarOuAtualizar(ativasFarm[i], i);
    }

    for (const canal of Object.keys(cards)) {
      if (!idsAtivas.includes(canal)) {
        removerCanal(canal);
      }
    }

    atualizarVazio();
    atualizarTotalBausUi();
    agendarRenderPainelOculto(true);

    const totalPlayers = Object.values(cards).reduce((s, r) => s + Object.keys(r.celulas).length, 0);
    const hora = new Date().toLocaleTimeString('pt-BR');
    const tagModo = modoRodizio ? `Rodízio (C1+sec)` : `${maxContasAtivas} contas`;
    status.textContent = `Farm: ${idsAtivas.length}/${livesAtuais.length} lives · ${totalPlayers} players (${tagModo}) — ${hora}`;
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
    if (cfg.perfilForcado) {
      aplicarPerfilFarm(cfg.perfilForcado);
    }
    if (selPerfilFarm) selPerfilFarm.value = perfilFarm;

    atualizarSaldosBg().then(() => agendarRenderPainelOculto());
    await atualizar();
    setInterval(atualizar, intervalo * 1000);
    setInterval(atualizarSaldosBg, 180 * 1000);
    // No modo rodízio leve, alterna C2 -> C3 -> C4 a cada 60 min mantendo C1 fixa 24/7
    setInterval(() => {
      if (modoRodizio) {
        rodizioSecIndex++;
        atualizar();
      }
    }, 60 * 60 * 1000);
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

if (typeof window.twitchMod.aoCrashWebview === 'function') {
  window.twitchMod.aoCrashWebview((payload) => {
    const wcIdAlvo = Number(payload?.wcId || 0);
    if (!wcIdAlvo) return;
    for (const registro of Object.values(cards)) {
      for (const cel of Object.values(registro.celulas)) {
        try {
          if (cel.player.getWebContentsId?.() === wcIdAlvo) {
            cel.agendarReloadCrash?.(payload?.reason || 'Crash');
          }
        } catch {}
      }
    }
  });
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && modoOculto) agendarRenderPainelOculto(true);
});

iniciar();