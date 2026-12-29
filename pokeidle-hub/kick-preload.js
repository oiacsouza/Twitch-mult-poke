'use strict';

const { webFrame } = require('electron');

// Preload leve exclusivo para as 2 lives embutidas da Kick (persist:kick-c1 no PC Principal).
// Garante que a Kick continue contabilizando pontos de canal em 2º plano sem pausar o player.
if (location.hostname === 'kick.com' || location.hostname.endsWith('.kick.com')) {
  const kickHook = `(() => {
    if (window.__pokeidleKickHook) return;
    window.__pokeidleKickHook = true;

    // 1. Mantém a aba reportando visibilidade ativa para watch-time de pontos da Kick
    try {
      Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
      Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
      document.hasFocus = () => true;
      const stopVis = (ev) => {
        try { ev.stopImmediatePropagation(); } catch {}
      };
      document.addEventListener('visibilitychange', stopVis, true);
      window.addEventListener('visibilitychange', stopVis, true);
    } catch {}

    // 2. Prefere menor qualidade (160p) sem quebrar o player
    try {
      localStorage.setItem('playerQuality', '160p');
      localStorage.setItem('kick_player_quality', '160p');
    } catch {}

    // 3. Mantém o vídeo rodando (áudio mutado a nível Electron via webContents.setAudioMuted(true), nunca vid.muted=true)
    //    e dispensa eventuais gates de conteúdo +18 ("Start watching") que travam o player em 0s.
    const manterPlayerAtivo = () => {
      try {
        const btns = document.querySelectorAll('button');
        for (const b of btns) {
          if (b.disabled) continue;
          const txt = String(b.textContent || '').trim().toLowerCase();
          if (
            txt === 'start watching' ||
            txt === 'começar a assistir' ||
            txt === 'accept' ||
            txt === 'aceitar' ||
            txt === 'i am over 18' ||
            txt === 'tenho mais de 18 anos'
          ) {
            b.click();
            break;
          }
        }
        const vid = document.querySelector('video');
        if (vid) {
          if (vid.volume === 0) vid.volume = 0.05;
          if (vid.paused) {
            vid.muted = false;
            vid.volume = 0.05;
            const p = vid.play();
            if (p && typeof p.catch === 'function') {
              p.catch(() => {
                try {
                  vid.muted = true;
                  vid.play().catch(() => {});
                } catch {}
              });
            }
          }
        }
      } catch {}
    };

    setTimeout(manterPlayerAtivo, 3000);
    setInterval(manterPlayerAtivo, 12000);
  })();`;

  webFrame.executeJavaScript(kickHook).catch(() => {});
}
