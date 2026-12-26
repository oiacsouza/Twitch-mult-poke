/**
 * ============================================================================
 * Automação de Resgate de Bônus Twitch (PokéIdle) - Multi-Contas
 * ============================================================================
 * Requisitos atendidos:
 * 1. Lê até 4 contas do arquivo `tokens-contas.json` na mesma pasta.
 * 2. Valida cada token e consulta em lote (1 POST GraphQL na Twitch) o saldo
 *    nos 21 canais oficiais parceiros do PokéIdle.
 * 3. Filtra apenas canais com saldo >= 300 pontos.
 * 4. Abre o popout chat (`https://www.twitch.tv/popout/[canal]/chat?popout=`)
 *    no Chromium via Playwright injetando o cookie `auth-token`.
 * 5. Abre a Loja de Pontos do Canal ("Power-ups e recompensas") e resgata
 *    priorizando:
 *      - +15% XP (3h por 900 pts se houver saldo, ou 1h por 300 pts)
 *      - +15% Capture Boost (3h por 1500 pts se houver saldo, ou 1h por 500 pts)
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

// ─── Configurações Gerais ───────────────────────────────────────────────────

const ARQUIVO_TOKENS = path.join(__dirname, 'tokens-contas.json');

// Client-ID público oficial do player web da Twitch (usado no GraphQL)
const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
const TWITCH_GQL_URL = 'https://gql.twitch.tv/gql';

// Defina `false` caso queira assistir o navegador clicando nas recompensas
const MODO_HEADLESS = false;

// Lista oficial verificada de parceiros do PokéIdle (sem canais inativos como surskity11/luccatv)
const CANAIS_PARCEIROS = [
  'clovaobengala',
  'rodil',
  'patopapao',
  'tftoddy',
  'kennzy',
  'faturetosl',
  'denissnidertv',
  'cogu',
  'matta',
  'dersin2k',
  'mecmeno',
  'daniels',
  'axtlol',
  'biscoitao',
  'techzz',
  'guaxilol1',
  'yetz',
  'revolta',
  'ookina',
  'minerva',
  'moulazz',
  '1drakonz',
  'velhovamp'
];

const RE_OUTRO_JOGO = /\bxm\s*idle\b|\blol\b|lol\s*idle|lolidle|league\s*of\s*legends|tibia|valorant|minecraft|ragnarok|mu\s*online|dofus|runescape|habbo|roblox|fortnite|cs2|csgo|dota|\btft\b/i;
const RE_POKEIDLE = /poke\s*idle|pok[eé]/i;
const ehOutroJogo = (texto) => RE_OUTRO_JOGO.test(texto) && !RE_POKEIDLE.test(texto);

// Custo mínimo para entrar em um canal (Bônus +15% XP de 1h = 300 pontos)
const SALDO_MINIMO = 300;

/**
 * Recompensa especial obrigatória na Conta 1 (pelo menos 1 resgate garantido):
 * "Bônus de +15% Secret Lure" (1h por 1.000 pontos)
 */
const RECOMPENSA_SECRET_LURE_1H = {
  id: 'secret_lure_1h',
  nomeCurto: 'Secret Lure (1h)',
  custo: 1000,
  // Casa com "Bônus de +15% Secret Lure" de 1.000 pontos (sem "(3h)", "(5h)", "(10h)")
  correspondeTitulo: (texto, custoCard) =>
    /secret\s*lure/i.test(texto) &&
    !/\(\s*\d+\s*h/i.test(texto) &&
    (custoCard === 1000 || !custoCard)
};

/**
 * Catálogo de recompensas por ordem de prioridade:
 * 1º: +15% XP (prioriza pacote de 3h por 900 pts se tiver saldo; senão 1h por 300 pts)
 * 2º: +15% Capture Boost (prioriza pacote de 3h por 1500 pts se tiver saldo; senão 1h por 500 pts)
 */
const RECOMPENSAS_PRIORITARIAS = [
  {
    id: 'xp_3h',
    nomeCurto: 'XP (3h)',
    custo: 900,
    // Casa com "Bônus +15% XP PokeIdle (3h)" (bloqueando XM Idle / outros jogos)
    correspondeTitulo: (texto) =>
      !ehOutroJogo(texto) && /xp/i.test(texto) && /\(\s*3\s*h\s*\)/i.test(texto)
  },
  {
    id: 'xp_1h',
    nomeCurto: 'XP (1h)',
    custo: 300,
    // Casa com "Bônus +15% XP PokeIdle" (sem "(3h)", "(5h)", "(10h)" e bloqueando XM Idle)
    correspondeTitulo: (texto) =>
      !ehOutroJogo(texto) && /xp/i.test(texto) && !/\(\s*\d+\s*h\s*\)/i.test(texto)
  },
  {
    id: 'capture_3h',
    nomeCurto: 'Capture Boost (3h)',
    custo: 1500,
    // Casa com "Bônus de +15% Capture Boost (3h)" (mesmo se truncado no card)
    correspondeTitulo: (texto, custoCard) =>
      !ehOutroJogo(texto) &&
      /capture\s*boost/i.test(texto) &&
      (/\(\s*3\s*h/i.test(texto) || custoCard === 1500)
  },
  {
    id: 'capture_1h',
    nomeCurto: 'Capture Boost (1h)',
    custo: 500,
    // Casa com "Bônus de +15% Capture Boost" de 500 pontos
    correspondeTitulo: (texto, custoCard) =>
      !ehOutroJogo(texto) &&
      /capture\s*boost/i.test(texto) &&
      !/\(\s*\d+\s*h/i.test(texto) &&
      (custoCard === 500 || !custoCard)
  }
];

// ─── Funções Utilitárias ────────────────────────────────────────────────────

const aguardar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Lê e valida o arquivo `tokens-contas.json`.
 */
function lerTokensContas() {
  if (!fs.existsSync(ARQUIVO_TOKENS)) {
    const exemplo = {
      '1': 'COLE_AQUI_O_AUTH_TOKEN_DA_CONTA_1',
      '2': 'COLE_AQUI_O_AUTH_TOKEN_DA_CONTA_2',
      '3': 'COLE_AQUI_O_AUTH_TOKEN_DA_CONTA_3',
      '4': 'COLE_AQUI_O_AUTH_TOKEN_DA_CONTA_4'
    };
    fs.writeFileSync(ARQUIVO_TOKENS, JSON.stringify(exemplo, null, 2), 'utf8');
    throw new Error(
      `Arquivo "tokens-contas.json" não existia e foi criado automaticamente em:\n` +
      `${ARQUIVO_TOKENS}\n` +
      `Preencha seus tokens de autenticação (cookie auth-token) e execute novamente.`
    );
  }

  const conteudo = fs.readFileSync(ARQUIVO_TOKENS, 'utf8');
  const json = JSON.parse(conteudo);

  const contas = [];
  for (const [idConta, valorBruto] of Object.entries(json)) {
    const tokenLimpo = String(valorBruto || '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .replace(/^oauth:\s*/i, '');

    // Ignora tokens vazios ou placeholders de exemplo
    if (
      !tokenLimpo ||
      tokenLimpo.length < 15 ||
      tokenLimpo.startsWith('token') ||
      tokenLimpo.startsWith('COLE_AQUI')
    ) {
      console.log(`⚠️  Conta ${idConta}: token vazio ou não configurado. Pulando...`);
      continue;
    }

    contas.push({ idConta, token: tokenLimpo });
  }

  return contas;
}

// ─── 2. Consulta de Saldo em Lote via GraphQL da Twitch ─────────────────────

/**
 * Valida o token da conta e consulta em uma única requisição POST GraphQL
 * o saldo de Pontos do Canal nos 21 canais parceiros.
 *
 * Observação técnica: usamos `users(logins: $logins)` em vez de 21 aliases na raiz,
 * pois a API GraphQL da Twitch limita a no máximo 15 aliases por query.
 */
async function consultarSaldosEmLoteGql(token) {
  const query = `
    query ConsultarSaldosPokeIdle($logins: [String!]) {
      currentUser {
        id
        login
        displayName
      }
      users(logins: $logins) {
        id
        login
        stream {
          id
        }
        channel {
          id
          self {
            communityPoints {
              balance
            }
          }
          communityPointsSettings {
            isEnabled
          }
        }
      }
    }
  `;

  const resposta = await fetch(TWITCH_GQL_URL, {
    method: 'POST',
    headers: {
      'Client-Id': TWITCH_CLIENT_ID,
      'Authorization': `OAuth ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      query,
      variables: { logins: CANAIS_PARCEIROS }
    })
  });

  if (!resposta.ok) {
    throw new Error(`Erro HTTP ${resposta.status} ao consultar GraphQL da Twitch.`);
  }

  const payload = await resposta.json();

  if (payload.errors && payload.errors.length > 0) {
    throw new Error(`Erro GQL: ${payload.errors.map((e) => e.message).join('; ')}`);
  }

  const usuarioAtual = payload?.data?.currentUser;
  if (!usuarioAtual || !usuarioAtual.login) {
    return { valido: false, usuario: null, canaisComSaldo: [] };
  }

  const listaUsuarios = payload?.data?.users || [];
  const canaisComSaldo = [];

  for (const canalObj of listaUsuarios) {
    if (!canalObj || !canalObj.login) continue;

    const nomeCanal = canalObj.login.toLowerCase();
    const saldo = canalObj?.channel?.self?.communityPoints?.balance ?? 0;
    const lojaAtiva = canalObj?.channel?.communityPointsSettings?.isEnabled ?? false;
    const aoVivo = Boolean(canalObj.stream?.id);

    if (saldo >= SALDO_MINIMO && lojaAtiva) {
      canaisComSaldo.push({
        canal: nomeCanal,
        saldo,
        aoVivo
      });
    }
  }

  // Ordena priorizando os canais com maior saldo primeiro
  canaisComSaldo.sort((a, b) => b.saldo - a.saldo);

  return {
    valido: true,
    usuario: {
      id: usuarioAtual.id,
      login: usuarioAtual.login.toLowerCase(),
      displayName: usuarioAtual.displayName || usuarioAtual.login
    },
    canaisComSaldo
  };
}

// ─── 3. Processo de Resgate Automático no Navegador (Playwright) ────────────

/**
 * Abre a Loja de Pontos do Canal no popout do chat e dispensa a tela inicial
 * ("Comece agora mesmo!" / "Get Started!") caso seja a primeira vez no contexto.
 */
async function abrirLojaDePontos(page, idConta, canal) {
  // Fecha eventuais banners de cookie ou classificação indicativa que bloqueiem o clique
  const seletoresBanners = [
    '[data-a-target="consent-banner-accept"]',
    'button[data-a-target="player-overlay-mature-accept"]',
    '[data-a-target="content-classification-gate-overlay-start-watching-button"]'
  ];
  for (const seletor of seletoresBanners) {
    const bannerBtn = page.locator(seletor).first();
    if (await bannerBtn.isVisible().catch(() => false)) {
      await bannerBtn.click({ timeout: 2000 }).catch(() => {});
    }
  }

  // Se a lista de recompensas já estiver visível, não precisa clicar no ícone do baú/pontos
  const listaVisivel = await page
    .locator('[class*="rewardListItem"], .rewards-list')
    .first()
    .isVisible()
    .catch(() => false);

  if (listaVisivel) return true;

  // Se estiver na tela interna de uma recompensa anterior, clica em "Voltar"
  const btnVoltar = page
    .locator('button[aria-label="Voltar"], button[aria-label="Back"]')
    .first();
  if (await btnVoltar.isVisible().catch(() => false)) {
    await btnVoltar.click().catch(() => {});
    await aguardar(600);
    return true;
  }

  // Localiza o botão de Pontos do Canal no rodapé do chat
  const seletorBotaoPontos = [
    '[data-test-selector="community-points-summary"] button',
    'button[aria-label*="Saldos de Pontos" i]',
    'button[aria-label*="Points and Bits" i]',
    'button[aria-label*="Pontos do Canal" i]',
    'button[aria-label*="Channel Points" i]'
  ].join(', ');

  const botaoLoja = page.locator(seletorBotaoPontos).first();

  try {
    await botaoLoja.waitFor({ state: 'visible', timeout: 10000 });
    await botaoLoja.click();
  } catch {
    console.log(
      `⚠️  Conta ${idConta}: botão da Loja de Pontos não encontrado em #${canal} (canal offline ou loja desativada).`
    );
    return false;
  }

  await aguardar(1000);

  // Em um contexto novo do Playwright, a Twitch exibe um botão de boas-vindas
  // ("Comece agora mesmo!" / "Get Started!") na primeira abertura da loja.
  const btnComecar = page
    .locator('button')
    .filter({ hasText: /comece agora|get started/i })
    .first();

  if (await btnComecar.isVisible().catch(() => false)) {
    await btnComecar.click().catch(() => {});
    await aguardar(800);
  }

  // Aguarda os cards de recompensa aparecerem
  try {
    await page
      .locator('[class*="rewardListItem"]')
      .first()
      .waitFor({ state: 'visible', timeout: 8000 });
    return true;
  } catch {
    console.log(
      `⚠️  Conta ${idConta}: lista de recompensas ("Power-ups e recompensas") não carregou em #${canal}.`
    );
    return false;
  }
}

/**
 * Procura um card específico de recompensa na loja aberta, clica nele e
 * confirma no botão roxo "Resgatar".
 */
async function tentarResgatarRecompensa(page, recompensa) {
  const cards = page.locator('[class*="rewardListItem"]');
  const totalCards = await cards.count();

  for (let i = 0; i < totalCards; i++) {
    const card = cards.nth(i);
    const textoCard = (await card.innerText().catch(() => ''))
      .replace(/\s+/g, ' ')
      .trim();

    // Também verifica o atributo alt da imagem do ícone dentro do botão (que contém o título completo sem truncar)
    const altImg =
      (await card
        .locator('img[alt]')
        .first()
        .getAttribute('alt')
        .catch(() => '')) || '';

    const textoCompleto = `${textoCard} ${altImg}`;

    // Extrai o custo numérico exibido no botão do card (ex: "1.500" -> 1500)
    const textoBotao = (
      await card.locator('button').first().innerText().catch(() => '')
    ).trim();
    const custoExtraido = Number(textoBotao.replace(/\D/g, '')) || 0;

    if (!recompensa.correspondeTitulo(textoCompleto, custoExtraido)) {
      continue;
    }

    const botaoCard = card.locator('button').first();
    const estaDesabilitado = await botaoCard.isDisabled().catch(() => true);
    if (estaDesabilitado) {
      continue;
    }

    // 1. Clica no card da recompensa
    await botaoCard.scrollIntoViewIfNeeded().catch(() => {});
    await botaoCard.click();
    await aguardar(700);

    // 2. Localiza o botão roxo de confirmação ("Resgatar" / "Redeem")
    const seletorConfirmar = [
      'button:has([data-test-selector="RewardText"])',
      '#channel-points-reward-center-body button:has-text("Resgatar")',
      '#channel-points-reward-center-body button:has-text("Redeem")',
      'button:has-text("Resgatar")',
      'button:has-text("Redeem")'
    ].join(', ');

    const botaoConfirmar = page.locator(seletorConfirmar).first();

    try {
      await botaoConfirmar.waitFor({ state: 'visible', timeout: 5000 });

      // Verifica se o botão roxo está habilitado (pode estar bloqueado por cooldown ou falta de saldo)
      if (await botaoConfirmar.isDisabled()) {
        // Volta para a lista de recompensas para tentar outra opção
        const btnVoltar = page
          .locator('button[aria-label="Voltar"], button[aria-label="Back"]')
          .first();
        if (await btnVoltar.isVisible().catch(() => false)) {
          await btnVoltar.click().catch(() => {});
          await aguardar(500);
        }
        return false;
      }

      // 3. Clica no botão roxo para confirmar o resgate
      await botaoConfirmar.click();
      await aguardar(1200);
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Executa o fluxo de resgate em um canal específico para uma conta.
 */
async function processarCanalNoPlaywright(context, conta, infoCanal) {
  const { idConta, usuario } = conta;
  const { canal } = infoCanal;
  let saldoRestante = infoCanal.saldo;

  const page = await context.newPage();
  const urlPopout = `https://www.twitch.tv/popout/${canal}/chat?popout=`;

  try {
    await page.goto(urlPopout, {
      waitUntil: 'domcontentloaded',
      timeout: 25000
    });

    // Aguarda o container do chat carregar
    await page
      .locator('[data-test-selector="chat-room-component-layout"], .chat-room')
      .first()
      .waitFor({ state: 'visible', timeout: 15000 })
      .catch(() => {});

    await aguardar(1500);

    const lojaAberta = await abrirLojaDePontos(page, idConta, canal);
    if (!lojaAberta) {
      return;
    }

    let resgatouAlgum = false;

    // ── Prioridade Especial (Conta 1): garantir pelo menos 1x +15% Secret Lure (1.000 pts) ──
    if (
      String(idConta) === '1' &&
      (conta.secretLureResgatado || 0) < 1 &&
      saldoRestante >= RECOMPENSA_SECRET_LURE_1H.custo
    ) {
      await abrirLojaDePontos(page, idConta, canal);
      const sucessoLure = await tentarResgatarRecompensa(
        page,
        RECOMPENSA_SECRET_LURE_1H
      );
      if (sucessoLure) {
        saldoRestante -= RECOMPENSA_SECRET_LURE_1H.custo;
        conta.secretLureResgatado = (conta.secretLureResgatado || 0) + 1;
        resgatouAlgum = true;
        console.log(
          `👤 Conta ${idConta} (${usuario.login}): resgatado ${RECOMPENSA_SECRET_LURE_1H.nomeCurto} [-${RECOMPENSA_SECRET_LURE_1H.custo} pts | saldo ~${saldoRestante}] em #${canal}`
        );
      }
    }

    // ── Prioridade 1: +15% XP (3h por 900 pts ou 1h por 300 pts) ──
    const opcoesXp = RECOMPENSAS_PRIORITARIAS.filter((r) =>
      r.id.startsWith('xp_')
    );
    for (const recompensaXp of opcoesXp) {
      if (saldoRestante >= recompensaXp.custo) {
        await abrirLojaDePontos(page, idConta, canal);
        const sucesso = await tentarResgatarRecompensa(page, recompensaXp);
        if (sucesso) {
          saldoRestante -= recompensaXp.custo;
          resgatouAlgum = true;
          console.log(
            `👤 Conta ${idConta} (${usuario.login}): resgatado ${recompensaXp.nomeCurto} [-${recompensaXp.custo} pts | saldo ~${saldoRestante}] em #${canal}`
          );
          break; // Após resgatar o melhor pacote de XP, passa para o Capture Boost (ou próximo canal)
        }
      }
    }

    // ── Prioridade 2: +15% Capture Boost (3h por 1500 pts ou 1h por 500 pts) ──
    const opcoesCapture = RECOMPENSAS_PRIORITARIAS.filter((r) =>
      r.id.startsWith('capture_')
    );
    for (const recompensaCap of opcoesCapture) {
      if (saldoRestante >= recompensaCap.custo) {
        const reabriu = await abrirLojaDePontos(page, idConta, canal);
        if (!reabriu) break;

        const sucesso = await tentarResgatarRecompensa(page, recompensaCap);
        if (sucesso) {
          saldoRestante -= recompensaCap.custo;
          resgatouAlgum = true;
          console.log(
            `👤 Conta ${idConta} (${usuario.login}): resgatado ${recompensaCap.nomeCurto} [-${recompensaCap.custo} pts | saldo ~${saldoRestante}] em #${canal}`
          );
          break;
        }
      }
    }

    if (!resgatouAlgum) {
      console.log(
        `ℹ️  Conta ${idConta} (${usuario.login}): nenhuma recompensa de XP/Capture disponível para o saldo (${infoCanal.saldo} pts) em #${canal}.`
      );
    }
  } catch (erro) {
    console.error(
      `❌ Conta ${idConta} (${usuario.login}): erro ao processar #${canal}: ${erro.message}`
    );
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Inicia o navegador priorizando o Google Chrome ou Microsoft Edge instalados no Windows.
 * Isso evita o erro `spawn UNKNOWN` causado pelo Windows Defender/SmartScreen bloqueando
 * o binário não-assinado do Chromium em `AppData\Local\ms-playwright`, além de reduzir
 * detecções de bot na Twitch.
 */
async function iniciarNavegador() {
  const canaisTentativa = ['chrome', 'msedge', undefined];

  for (const canalNavegador of canaisTentativa) {
    try {
      const opcoes = {
        headless: MODO_HEADLESS,
        args: ['--disable-blink-features=AutomationControlled']
      };
      if (canalNavegador) {
        opcoes.channel = canalNavegador;
      }

      const navegador = await chromium.launch(opcoes);
      console.log(
        `🌐 Navegador iniciado com sucesso (${canalNavegador || 'chromium-playwright'}).`
      );
      return navegador;
    } catch (erro) {
      // Tenta o próximo navegador da lista
    }
  }

  throw new Error(
    'Não foi possível iniciar nenhum navegador (Chrome, Edge ou Chromium).'
  );
}

// ─── 4. Fluxo Principal ─────────────────────────────────────────────────────

async function main() {
  console.log('============================================================');
  console.log('🚀 INICIANDO AUTOMAÇÃO DE RESGATE POKÉIDLE (TWITCH)');
  console.log('============================================================\n');

  let contas;
  try {
    contas = lerTokensContas();
  } catch (erro) {
    console.error(`❌ ${erro.message}`);
    process.exit(1);
  }

  if (contas.length === 0) {
    console.log('⚠️  Nenhuma conta com token válido encontrada em tokens-contas.json.');
    return;
  }

  let browser = null;

  try {
    for (const conta of contas) {
      const { idConta, token } = conta;
      console.log(`\n────────────────────────────────────────────────────────────`);
      console.log(`🔍 Consultando saldo em lote via GQL para a Conta ${idConta}...`);

      let resultadoGql;
      try {
        resultadoGql = await consultarSaldosEmLoteGql(token);
      } catch (erro) {
        console.error(`❌ Conta ${idConta}: falha na consulta GraphQL: ${erro.message}`);
        continue;
      }

      if (!resultadoGql.valido) {
        console.error(`❌ Conta ${idConta}: auth-token inválido ou expirado!`);
        continue;
      }

      const { usuario, canaisComSaldo } = resultadoGql;
      conta.usuario = usuario;

      console.log(
        `✅ Conta ${idConta} autenticada como "${usuario.displayName}" (@${usuario.login})`
      );

      if (canaisComSaldo.length === 0) {
        console.log(
          `📭 Conta ${idConta} (@${usuario.login}): nenhum canal parceiro com saldo >= ${SALDO_MINIMO} pontos.`
        );
        continue;
      }

      console.log(
        `💰 Conta ${idConta} (@${usuario.login}): ${canaisComSaldo.length} canal(is) com saldo >= ${SALDO_MINIMO} pontos:`
      );
      for (const item of canaisComSaldo) {
        console.log(
          `   • #${item.canal.padEnd(15)} -> ${String(item.saldo).padStart(6)} pts ${item.aoVivo ? '🟢 [AO VIVO]' : '⚪ [OFFLINE]'}`
        );
      }

      // Inicializa o navegador (priorizando Chrome/Edge do Windows) apenas quando houver canais para resgatar
      if (!browser) {
        browser = await iniciarNavegador();
      }

      // Cria um contexto isolado para a conta atual e injeta os cookies de sessão da Twitch
      const context = await browser.newContext({
        viewport: { width: 460, height: 760 },
        locale: 'pt-BR',
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      });

      const expiraUmAno = Math.floor(Date.now() / 1000) + 365 * 24 * 60 * 60;
      const twilightPayload = encodeURIComponent(
        JSON.stringify({
          authToken: token,
          displayName: usuario.displayName,
          id: String(usuario.id),
          login: usuario.login,
          roles: { isStaff: false },
          version: 2
        })
      );

      await context.addCookies([
        {
          name: 'auth-token',
          value: token,
          domain: '.twitch.tv',
          path: '/',
          secure: true,
          httpOnly: false,
          sameSite: 'None',
          expires: expiraUmAno
        },
        {
          name: 'twilight-user',
          value: twilightPayload,
          domain: '.twitch.tv',
          path: '/',
          secure: true,
          httpOnly: false,
          sameSite: 'None',
          expires: expiraUmAno
        },
        {
          name: 'login',
          value: usuario.login,
          domain: '.twitch.tv',
          path: '/',
          secure: true,
          httpOnly: false,
          sameSite: 'None',
          expires: expiraUmAno
        }
      ]);

      // Percorre cada canal filtrado e realiza o resgate
      for (const infoCanal of canaisComSaldo) {
        await processarCanalNoPlaywright(context, conta, infoCanal);
      }

      await context.close().catch(() => {});
    }
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }

  console.log('\n============================================================');
  console.log('🏁 PROCESSO DE RESGATE FINALIZADO COM SUCESSO!');
  console.log('============================================================');
}

main().catch((erroFatal) => {
  console.error('❌ Erro fatal na execução:', erroFatal);
  process.exit(1);
});
