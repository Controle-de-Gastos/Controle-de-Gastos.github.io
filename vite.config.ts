import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import { VitePWA } from 'vite-plugin-pwa';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
const ROOT = fileURLToPath(new URL('.', import.meta.url));
const require = createRequire(import.meta.url);
const pkgDir = (name: string) => dirname(require.resolve(`${name}/package.json`));

/**
 * Caminho onde o app é publicado. Padrão '/' (raiz do site: organização própria no GitHub, https://<org>.github.io/,
 * ou domínio próprio); '/gastos/' para um site de projeto (https://<usuário>.github.io/gastos/). Vem de GASTOS_BASE
 * (no deploy, uma linha em .github/workflows/deploy.yml) e vale para tudo: base do Vite (BASE_URL, que o OCR e o pdf.js
 * usam), start_url/scope do manifest e escopo do service worker.
 */
const BASE = process.env.GASTOS_BASE || '/';
if (!/^\/([\w.-]+\/)*$/.test(BASE)) throw new Error(`GASTOS_BASE deve começar e terminar com "/" (ex.: /gastos/ ou /): ${BASE}`);

/** OCR e PDF: de node_modules para public/ocr e public/pdf (fora do git). */
const OCR_FILES: [string, string][] = [
  [join(pkgDir('tesseract.js'), 'dist/worker.min.js'), 'ocr/worker.min.js'],
  [join(pkgDir('tesseract.js-core'), 'tesseract-core-simd-lstm.wasm.js'), 'ocr/tesseract-core-simd-lstm.wasm.js'],
  [join(pkgDir('tesseract.js-core'), 'tesseract-core-lstm.wasm.js'), 'ocr/tesseract-core-lstm.wasm.js'],
  [join(pkgDir('@tesseract.js-data/por'), '4.0.0_best_int/por.traineddata.gz'), 'ocr/por.traineddata.gz'],
  [join(pkgDir('@tesseract.js-data/spa'), '4.0.0_best_int/spa.traineddata.gz'), 'ocr/spa.traineddata.gz'],
  [join(pkgDir('pdfjs-dist'), 'legacy/build/pdf.worker.min.mjs'), 'pdf/pdf.worker.min.mjs'],
];

/**
 * Nome do cache dos arquivos de OCR/PDF (guardados no aparelho só depois do primeiro uso): muda junto com as versões
 * do Tesseract e do pdf.js, para um app novo nunca usar o worker velho do cache (os nomes dos arquivos não mudam).
 */
const OCR_CACHE = `gastos-ocr-${createHash('sha256')
  .update(['tesseract.js', 'tesseract.js-core', '@tesseract.js-data/por', '@tesseract.js-data/spa', 'pdfjs-dist']
    .map((n) => `${n}@${(require(`${n}/package.json`) as { version: string }).version}`).join(' '))
  .digest('hex').slice(0, 10)}`;

/**
 * OCR e PDF servidos pelo próprio app (a CSP bloquearia CDN): copia o worker e o núcleo do Tesseract, os idiomas
 * por/spa e o worker do pdf.js de node_modules para public/ocr e public/pdf (fora do git) antes de servir/compilar.
 */
function ocrAssets(): Plugin {
  return {
    name: 'gastos-ocr-assets',
    buildStart() {
      for (const [from, rel] of OCR_FILES) {
        const to = join(ROOT, 'public', rel);
        if (existsSync(to) && statSync(to).size === statSync(from).size) continue;
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to);
      }
    },
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * pdf.js (carregado sob demanda) sai num pedaço com nome e pasta nossos, assets/lazy/pdfjs-<hash>.js, para o precache
 * o deixar de fora e a rota de cache em tempo de execução o pegar sem depender do nome que o Rollup daria.
 * scripts/check-build.mjs confere isso no fim do build.
 */
const LAZY_DIR = 'assets/lazy/';
const isPdfjs = (id: string) => /[\\/]node_modules[\\/]pdfjs-dist[\\/]/.test(id);

export default defineConfig({
  base: BASE,
  build: {
    rollupOptions: {
      output: {
        manualChunks: (id) => (isPdfjs(id) ? 'pdfjs' : undefined),
        chunkFileNames: (c) => (c.name === 'pdfjs' ? `${LAZY_DIR}[name]-[hash].js` : 'assets/[name]-[hash].js'),
      },
    },
  },
  plugins: [
    preact(),
    ocrAssets(),
    VitePWA({
      registerType: 'prompt', // a versão nova espera o toque no aviso (src/ui/UpdatePrompt.tsx)
      injectRegister: false, // registrado pelo app (virtual:pwa-register): nada de script inline, que a CSP bloqueia
      scope: BASE,
      includeManifestIcons: false, // os ícones já entram pelo globPatterns
      manifest: {
        id: BASE,
        name: 'Gastos',
        short_name: 'Gastos',
        description: 'Gastos do ciclo, no aparelho.',
        lang: 'pt-BR',
        start_url: BASE,
        scope: BASE,
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#090D22',
        theme_color: '#090D22',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Precache: o app (html, js, css), as fontes e os ícones (o manifest entra pelo plugin). OCR, o worker do
        // pdf.js e o próprio pdf.js (assets/lazy/, carregado sob demanda), ≈ 11 MB, ficam fora.
        globPatterns: ['**/*.{html,js,css,woff2,png,svg}'],
        globIgnores: ['ocr/**', 'pdf/**', `${LAZY_DIR}**`],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
        // OCR e pdf.js: guardados na primeira leitura de comprovante, só do próprio site. Workbox só aplica uma
        // RegExp a outro domínio se ela casar no começo da URL; esta começa no caminho, então nunca casa com outro
        // domínio (a cotação passa direto pela rede e não é guardada pelo service worker).
        runtimeCaching: [
          {
            urlPattern: new RegExp(`${escapeRe(BASE)}(?:ocr/|pdf/|${escapeRe(LAZY_DIR)})[^/?#]+$`),
            handler: 'CacheFirst',
            options: {
              cacheName: OCR_CACHE,
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 12 }, // 6 arquivos fixos + versões do pedaço do pdf.js
            },
          },
        ],
      },
    }),
  ],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
    __OCR_CACHE__: JSON.stringify(OCR_CACHE),
  },
});
