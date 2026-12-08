// Radar de Mercado (extensão dos jogadores) — reabastecer: mantém bolas, poções e revives comprando na LOJA do jogo
// (em coins), pelas regras que a pessoa monta no menu. Desligado de fábrica. Roda na aba do jogo, no mundo isolado.
// O gancho passa o que a loja vende (rdm:loja) e o que a pessoa tem (rdm:estoque: balls, items, gold) e manda a compra
// (rdm:lojaComprar → { t: 'shop.buy', kind, id, qty }, o mesmo do botão "comprar" da loja).
// Regra: abaixo do MÍNIMO, compra até o ALVO. Nunca gasta as coins da RESERVA. Uma compra por vez; a próxima só depois
// de o estoque confirmar a anterior. Compra que não confirma em 8 s para a regra até a pessoa salvar de novo.
(function () {
  'use strict';
  if (globalThis.__rdmReabastecer) return;
  globalThis.__rdmReabastecer = true;

  const MAX_POR_COMPRA = 9999; // limite do jogo por compra
  const ESPERA_CONFIRMAR_MS = 8000;
  const PAUSA_ENTRE_MS = 2000;
  const PAUSA_ERRO_MS = 60_000;
  const PAUSA_LIMITE_MS = 30_000;
  const MAX_COMPRAS_POR_MIN = 6; // trava contra laço
  const COMPRAS_GUARDADAS = 10;

  let config = { ligado: false, reservaCoins: 0, regras: [] };
  let catalogo = []; // [{ kind, id, nome, preco }]
  let balls = null;
  let items = null;
  let gold = null;
  let pendente = null; // { chave, antes, goldAntes, em }
  let erros = new Map(); // chave -> recusas seguidas do jogo
  const ERROS_PARA_PARAR = 3;
  let pausaAte = 0;
  let feitas = [];
  let repondo = new Set();
  let paradas = new Set();
  let compras = [];
  let timer = null;
  let ref = 0;
  let travado = false; // o botão 'Travar todas as compras' do menu também para o reabastecer

  const chave = (r) => `${r.kind}:${r.id}`;
  const emitir = (nome, dados) => document.dispatchEvent(new CustomEvent(nome, { detail: JSON.stringify(dados) }));
  const ler = (ev) => {
    try { return JSON.parse(ev.detail); } catch { return null; }
  };

  function quantidade(r) {
    const tabela = r.kind === 'ball' ? balls : items;
    return tabela ? Number(tabela[r.id]) || 0 : null;
  }

  function precoDe(r) {
    const c = catalogo.find((x) => x.kind === r.kind && x.id === r.id);
    return c ? c.preco : null;
  }

  /** quantas unidades comprar agora (0 = nada), já limitado pelas coins acima da reserva */
  function quantoComprar(r, tem) {
    const k = chave(r);
    if (tem >= r.alvo) {
      repondo = new Set([...repondo].filter((x) => x !== k));
      return 0;
    }
    if (tem < r.minimo) repondo = new Set([...repondo, k]); // entra em reposição e segue até o alvo
    if (!repondo.has(k)) return 0;
    const preco = precoDe(r);
    if (!(preco > 0) || gold == null) return 0; // sem preço ou sem saldo conhecido, não arrisca
    const livre = Math.max(0, gold - (Number(config.reservaCoins) || 0));
    return Math.max(0, Math.min(MAX_POR_COMPRA, r.alvo - tem, Math.floor(livre / preco)));
  }

  let publicadoEm = 0;
  function publicar(forcar) {
    if (!forcar && Date.now() - publicadoEm < 5000) return; // as coins mudam a cada abate: grava no máximo a cada 5 s
    publicadoEm = Date.now();
    const estoque = (config.regras || []).map((r) => ({ kind: r.kind, id: r.id, nome: r.nome, tem: quantidade(r), parada: paradas.has(chave(r)) }));
    chrome.storage.local.set({ reabastecerEstado: { em: Date.now(), coins: gold, estoque, compras, pausaAte } }).catch(() => {});
  }

  function agendar() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      decidir();
    }, PAUSA_ENTRE_MS);
  }

  function decidir() {
    if (!config.ligado || travado) return;
    const agora = Date.now();
    if (pendente) {
      if (agora - pendente.em < ESPERA_CONFIRMAR_MS) return agendar();
      paradas = new Set([...paradas, pendente.chave]); // não confirmou: não insiste (evita gastar coins em laço)
      pendente = null;
      publicar(true);
    }
    if (agora < pausaAte) return agendar();
    feitas = feitas.filter((t) => agora - t < 60_000);
    if (feitas.length >= MAX_COMPRAS_POR_MIN) {
      pausaAte = agora + PAUSA_LIMITE_MS;
      return agendar();
    }
    for (const r of config.regras || []) {
      const tem = quantidade(r);
      if (tem == null || paradas.has(chave(r))) continue;
      const qtd = quantoComprar(r, tem);
      if (qtd < 1) continue;
      const meu = ++ref;
      const resposta = (ev) => {
        const p = ler(ev);
        if (!p || p.ref !== meu) return;
        document.removeEventListener('rdm:lojaPedido', resposta);
        if (p.motivo === 'invalido') {
          paradas = new Set([...paradas, chave(r)]); // o gancho nunca vai aceitar: não trava as outras regras
          publicar(true);
          return agendar();
        }
        if (!p.ok) return agendar(); // conexão ocupada, freio, compra do Mercado: tenta de novo depois
        pendente = { chave: chave(r), antes: tem, goldAntes: gold, em: Date.now() };
        feitas = [...feitas, Date.now()];
        compras = [{ nome: r.nome, qtd, tinha: tem, em: Date.now() }, ...compras].slice(0, COMPRAS_GUARDADAS);
        publicar(true);
        agendar();
      };
      document.addEventListener('rdm:lojaPedido', resposta);
      emitir('rdm:lojaComprar', { ref: meu, kind: r.kind, id: r.id, qty: qtd });
      return; // uma por vez
    }
  }

  function regrasValidas(lista) {
    return (Array.isArray(lista) ? lista : [])
      .filter((r) => r && (r.kind === 'ball' || r.kind === 'item') && Number.isInteger(r.id) && r.id >= 1 && r.id <= 1e9 && r.minimo >= 0 && r.alvo > r.minimo)
      .map((r) => ({ kind: r.kind, id: r.id, nome: String(r.nome || r.id), minimo: Math.floor(r.minimo), alvo: Math.min(Math.floor(r.alvo), 1e7) }));
  }

  function aplicar(c) {
    const novo = c && typeof c === 'object' ? c : {};
    config = { ligado: novo.ligado === true, reservaCoins: Math.max(0, Number(novo.reservaCoins) || 0), regras: regrasValidas(novo.regras) };
    paradas = new Set(); // salvar de novo libera as regras paradas
    erros = new Map();
    publicar(true);
    agendar();
  }

  document.addEventListener('rdm:loja', (ev) => {
    const lista = ler(ev);
    if (!Array.isArray(lista) || !lista.length) return;
    catalogo = lista;
    chrome.storage.local.set({ lojaCatalogo: lista }).catch(() => {});
  });

  document.addEventListener('rdm:estoque', (ev) => {
    const e = ler(ev);
    if (!e) return;
    if (e.cheio) {
      balls = null;
      items = null;
    }
    // junta com o que já se sabia: um estado parcial não pode fazer um item sumido valer 0 e disparar compra
    if (e.balls) balls = e.cheio || !balls ? e.balls : { ...balls, ...e.balls };
    if (e.items) items = e.cheio || !items ? e.items : { ...items, ...e.items };
    if (typeof e.gold === 'number') gold = e.gold;
    if (pendente) {
      const [kind, id] = pendente.chave.split(':');
      const tem = quantidade({ kind, id: Number(id) });
      const subiu = tem != null && tem > pendente.antes;
      const pagou = pendente.goldAntes != null && gold != null && gold < pendente.goldAntes;
      if (subiu || pagou) {
        erros = new Map([...erros].filter(([k]) => k !== pendente.chave));
        pendente = null; // compra confirmada (bola gasta na caçada baixa o estoque e não conta)
      }
    }
    publicar();
    agendar();
  });

  document.addEventListener('rdm:lojaErro', () => {
    if (!pendente) return;
    const k = pendente.chave;
    const n = (erros.get(k) || 0) + 1;
    erros = new Map([...erros, [k, n]]);
    if (n >= ERROS_PARA_PARAR) paradas = new Set([...paradas, k]); // recusa que se repete (sem coins, cheio): para
    pendente = null;
    pausaAte = Date.now() + PAUSA_ERRO_MS;
    publicar(true);
  });

  chrome.storage.local.get(['reabastecer', 'lojaCatalogo', 'regras'], (s) => {
    travado = !!(s.regras && s.regras.travado);
    if (Array.isArray(s.lojaCatalogo) && !catalogo.length) catalogo = s.lojaCatalogo;
    aplicar(s.reabastecer);
  });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.regras) {
      travado = !!(ch.regras.newValue && ch.regras.newValue.travado);
      agendar();
    }
    if (ch.reabastecer) aplicar(ch.reabastecer.newValue);
  });
})();
