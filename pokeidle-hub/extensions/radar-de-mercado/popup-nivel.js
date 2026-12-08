// Radar de Mercado (extensão dos jogadores) — bloco "Tempo para o nível" do menu. Lê o resumo que o nivel.js grava
// (nível, XP e XP por hora do treinador e do pokémon ativo) e calcula quanto falta até o próximo nível e até o
// nível-alvo, com a curva de XP do jogo. O alvo fica em chrome.storage.local.nivelAlvo. Não depende do popup.js.
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const n0 = (v) => Math.round(v).toLocaleString('pt-BR');
  const VELHO_MS = 5 * 60_000;

  /** XP total para estar no nível L (a mesma curva do jogo) */
  const xpTotal = (L) => (L <= 1 ? 0 : Math.round((50 / 3) * (L ** 3 - 6 * L ** 2 + 17 * L - 12)));

  let resumo = null;
  let alvos = { tr: null, pk: null };

  function duracao(ms) {
    const min = Math.round(ms / 60_000);
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60);
    if (h < 48) return `${h} h ${String(min % 60).padStart(2, '0')} min`;
    const d = Math.floor(h / 24);
    return `${d} dias e ${h % 24} h`;
  }
  const quando = (ms) => new Date(Date.now() + ms).toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  function linhas(titulo, x, alvo) {
    if (!x || typeof x.level !== 'number') return [`${titulo}: abra o jogo e cace um pouco.`];
    const r = [`${titulo}: nível ${n0(x.level)}`];
    if (typeof x.xp !== 'number') return r;
    const falta = Math.max(0, xpTotal(x.level + 1) - x.xp);
    r.push(`Faltam ${n0(falta)} XP para o nível ${n0(x.level + 1)}`);
    if (!(x.xpH > 0)) {
      r.push('Ritmo: medindo (uns 3 min caçando)…');
      return r;
    }
    r.push(`Ritmo: ${n0(x.xpH)} XP/h · próximo nível em ${duracao((falta / x.xpH) * 3_600_000)}`);
    if (alvo > x.level + 1) {
      const ms = (Math.max(0, xpTotal(alvo) - x.xp) / x.xpH) * 3_600_000;
      r.push(`Nível ${n0(alvo)} em ${duracao(ms)} (${quando(ms)})`);
    }
    return r;
  }

  function mostrarBloco(el, textos) {
    el.textContent = '';
    for (const t of textos) {
      const d = document.createElement('div');
      d.textContent = t;
      el.append(d);
    }
  }

  function mostrar() {
    const velho = !resumo || Date.now() - resumo.em > VELHO_MS;
    const pk = resumo && resumo.pk;
    mostrarBloco($('nvTreinador'), linhas('Treinador', resumo && resumo.tr, alvos.tr));
    mostrarBloco($('nvPokemon'), linhas(pk && pk.nome ? pk.nome : 'Pokémon ativo', pk, alvos.pk));
    if (velho && resumo) $('nvTreinador').prepend(Object.assign(document.createElement('div'), { textContent: 'Sem dados novos do jogo há alguns minutos.' }));
    $('nvAlvoTr').value = alvos.tr || '';
    $('nvAlvoPk').value = alvos.pk || '';
  }

  const alvoDe = (el) => {
    const v = Math.floor(Number(el.value));
    return v >= 2 && v <= 10000 ? v : null;
  };
  const salvarAlvos = () => {
    alvos = { tr: alvoDe($('nvAlvoTr')), pk: alvoDe($('nvAlvoPk')) };
    chrome.storage.local.set({ nivelAlvo: alvos }).then(mostrar);
  };
  $('nvAlvoTr').addEventListener('change', salvarAlvos);
  $('nvAlvoPk').addEventListener('change', salvarAlvos);

  chrome.storage.local.get(['nivel', 'nivelAlvo'], (s) => {
    resumo = s.nivel || null;
    if (s.nivelAlvo) alvos = { tr: s.nivelAlvo.tr || null, pk: s.nivelAlvo.pk || null };
    mostrar();
  });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.nivel) {
      resumo = ch.nivel.newValue || null;
      mostrar();
    }
  });
})();
