// Radar de Mercado (extensão dos jogadores) — bloco "Reabastecer" do menu. A pessoa escolhe o item da loja do jogo,
// abaixo de quanto ele dispara e até quanto compra, e quantas coins nunca gastar. As regras ficam em
// chrome.storage.local.reabastecer; quem compra é o reabastecer.js, na aba do jogo. Não depende do popup.js.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const n0 = (v) => (v == null ? '—' : Math.round(v).toLocaleString('pt-BR'));
  const MAX_REGRAS = 15;

  let config = { ligado: false, reservaCoins: 0, regras: [] };
  let catalogo = [];
  let estado = null;

  const salvar = (mudanca) => {
    config = { ...config, ...mudanca };
    return chrome.storage.local.set({ reabastecer: config });
  };
  const numero = (el) => (el.value.trim() === '' ? null : Number(el.value));

  function preencherItens() {
    const sel = $('rbItem');
    const antes = sel.value;
    sel.textContent = '';
    if (!catalogo.length) {
      const o = document.createElement('option');
      o.value = '';
      o.textContent = 'abra o jogo para carregar a loja';
      sel.append(o);
      return;
    }
    const grupos = [['ball', 'Bolas'], ['item', 'Poções, revives e outros']];
    for (const [kind, rotulo] of grupos) {
      const g = document.createElement('optgroup');
      g.label = rotulo;
      for (const c of catalogo.filter((x) => x.kind === kind).sort((a, b) => a.preco - b.preco)) {
        const o = document.createElement('option');
        o.value = `${c.kind}:${c.id}`;
        o.textContent = `${c.nome} · ${n0(c.preco)} coins`;
        g.append(o);
      }
      if (g.children.length) sel.append(g);
    }
    if (antes) sel.value = antes;
  }

  function temAgora(r) {
    const lista = estado && Array.isArray(estado.estoque) ? estado.estoque : [];
    return lista.find((x) => x.kind === r.kind && x.id === r.id) || null;
  }

  function mostrarLista() {
    const lista = $('rbLista');
    lista.textContent = '';
    for (const [i, r] of config.regras.entries()) {
      const linha = document.createElement('div');
      const e = temAgora(r);
      const tem = e && e.tem != null ? ` · tem ${n0(e.tem)}` : '';
      const parada = e && e.parada ? ' · parada (a compra não confirmou; salve de novo)' : '';
      linha.textContent = `${r.nome}: abaixo de ${n0(r.minimo)}, compra até ${n0(r.alvo)}${tem}${parada} `;
      const x = document.createElement('a');
      x.href = '#';
      x.textContent = 'tirar';
      x.addEventListener('click', (ev) => {
        ev.preventDefault();
        salvar({ regras: config.regras.filter((_, j) => j !== i) }).then(mostrar);
      });
      linha.append(x);
      lista.append(linha);
    }
    const agora = $('rbAgora');
    if (!estado || !estado.em) {
      agora.textContent = '';
      return;
    }
    const ultima = Array.isArray(estado.compras) && estado.compras[0];
    const partes = [`Coins: ${n0(estado.coins)}`];
    if (ultima) partes.push(`última compra: ${n0(ultima.qtd)}× ${ultima.nome} às ${new Date(ultima.em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`);
    if (estado.pausaAte > Date.now()) partes.push('pausado por 1 min (o jogo recusou uma compra)');
    agora.textContent = partes.join(' · ');
  }

  function mostrar() {
    $('rbLigado').checked = config.ligado;
    $('rbReserva').value = config.reservaCoins ? String(config.reservaCoins) : '';
    preencherItens();
    mostrarLista();
  }

  $('rbLigado').addEventListener('change', () => salvar({ ligado: $('rbLigado').checked }));
  $('rbReserva').addEventListener('change', () => salvar({ reservaCoins: Math.max(0, numero($('rbReserva')) || 0) }));
  $('rbAdd').addEventListener('click', () => {
    const [kind, idTexto] = String($('rbItem').value || '').split(':');
    const item = catalogo.find((c) => c.kind === kind && c.id === Number(idTexto));
    const minimo = numero($('rbMinimo'));
    const alvo = numero($('rbAlvo'));
    if (!item) return;
    if (minimo == null || alvo == null || minimo < 0 || !(alvo > minimo)) {
      $('rbAgora').textContent = 'O "compra até ter" precisa ser maior que o "abaixo de".';
      return;
    }
    const outras = config.regras.filter((r) => !(r.kind === item.kind && r.id === item.id)); // o mesmo item: troca a regra
    if (outras.length >= MAX_REGRAS) return;
    salvar({ regras: [...outras, { kind: item.kind, id: item.id, nome: item.nome, minimo: Math.floor(minimo), alvo: Math.floor(alvo) }] }).then(mostrar);
  });

  chrome.storage.local.get(['reabastecer', 'lojaCatalogo', 'reabastecerEstado'], (s) => {
    const r = s.reabastecer;
    if (r) config = { ligado: !!r.ligado, reservaCoins: r.reservaCoins || 0, regras: Array.isArray(r.regras) ? r.regras : [] };
    catalogo = Array.isArray(s.lojaCatalogo) ? s.lojaCatalogo : [];
    estado = s.reabastecerEstado || null;
    mostrar();
  });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local') return;
    if (ch.lojaCatalogo) {
      catalogo = ch.lojaCatalogo.newValue || [];
      preencherItens();
    }
    if (ch.reabastecerEstado) {
      estado = ch.reabastecerEstado.newValue || null;
      mostrarLista();
    }
  });
})();
