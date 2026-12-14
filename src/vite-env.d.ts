/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/preact" />

/** Versão do package.json e data do build, injetadas pelo vite.config.ts (mostradas em Privacidade). */
declare const __APP_VERSION__: string;
declare const __BUILD_DATE__: string;
/** Nome do cache de OCR/pdf.js do service worker (muda com as versões das bibliotecas; vite.config.ts). */
declare const __OCR_CACHE__: string;
