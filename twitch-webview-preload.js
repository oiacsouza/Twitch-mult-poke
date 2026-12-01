'use strict';

// Executado em document_start dentro de cada <webview> da Twitch antes dos scripts da página
try {
  localStorage.setItem('video-quality', '{"default":"160p30"}');
  localStorage.setItem('lowLatencyModeEnabled', 'false');
  localStorage.setItem('twilight.theme', '1');
  localStorage.setItem('mature', 'true');
} catch {}

try {
  Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
  Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
  document.hasFocus = () => true;
} catch {}
