// Radar de Mercado (extensão dos jogadores) — tempo para o nível. Roda na aba do jogo, no mundo isolado.
// O gancho passa o nível e o XP do treinador e do pokémon ativo (rdm:nivel) e o XP de cada abate (rdm:xpGanho).
// Aqui se mede o XP por hora dos últimos 30 minutos e se grava um resumo em chrome.storage.local.nivel; o menu
// calcula quanto falta até o próximo nível e até o nível-alvo que a pessoa escolher. Só lê; não manda nada ao jogo.
(function () {
  'use strict';
  if (globalThis.__rdmNivel) return;
  globalThis.__rdmNivel = true;

  const JANELA_MS = 30 * 60_000; // XP/h dos últimos 30 min (o do jogo é a média desde o último reset)
  const MINIMO_MS = 3 * 60_000; // menos que isso de medição: ainda não dá ritmo
  const GRAVA_CADA_MS = 10_000;

  let ganhos = []; // [{ em, tr, pk }]
  let medindoDesde = 0;
  let tr = null; // { level, xp }
  let pk = null; // { id, nome, level, xp }
  let gravadoEm = 0;

  const ler = (ev) => {
    try { return JSON.parse(ev.detail); } catch { return null; }
  };

  function ritmo(agora) {
    ganhos = ganhos.filter((g) => agora - g.em <= JANELA_MS);
    const medido = Math.min(JANELA_MS, agora - medindoDesde);
    if (!medindoDesde || medido < MINIMO_MS) return { trH: null, pkH: null };
    const horas = medido / 3_600_000;
    const soma = ganhos.reduce((a, g) => ({ tr: a.tr + g.tr, pk: a.pk + g.pk }), { tr: 0, pk: 0 });
    return { trH: soma.tr / horas, pkH: soma.pk / horas };
  }

  function gravar(forcar) {
    const agora = Date.now();
    if (!forcar && agora - gravadoEm < GRAVA_CADA_MS) return;
    gravadoEm = agora;
    const r = ritmo(agora);
    const resumo = {
      em: agora,
      tr: tr ? { ...tr, xpH: r.trH } : null,
      pk: pk ? { ...pk, xpH: r.pkH } : null,
    };
    chrome.storage.local.set({ nivel: resumo }).catch(() => {});
  }

  document.addEventListener('rdm:nivel', (ev) => {
    const n = ler(ev);
    if (!n) return;
    if (n.tr) tr = n.tr;
    if (n.pk) {
      if (pk && pk.id !== n.pk.id) {
        ganhos = ganhos.map((g) => ({ ...g, pk: 0 })); // trocou de pokémon: o ritmo dele recomeça
      }
      pk = n.pk;
    }
    gravar(false);
  });

  document.addEventListener('rdm:xpGanho', (ev) => {
    const g = ler(ev);
    if (!g) return;
    const agora = Date.now();
    if (!medindoDesde || (ganhos.length && agora - ganhos[ganhos.length - 1].em > JANELA_MS)) medindoDesde = agora; // parou de caçar: recomeça
    ganhos = [...ganhos, { em: agora, tr: Number(g.tr) || 0, pk: Number(g.pk) || 0 }];
    gravar(false);
  });

  setInterval(() => gravar(true), 60_000); // sem abates, o ritmo cai: atualiza mesmo assim
})();
