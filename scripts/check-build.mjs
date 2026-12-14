// Conferência do build (fim do npm run build; uso: node scripts/check-build.mjs [dist]).
// O precache do service worker leva o app, as fontes e os ícones; o OCR (ocr/), o worker do pdf.js (pdf/) e o pdf.js
// (assets/lazy/), ≈ 11 MB, ficam fora e entram no cache em tempo de execução. Falha se:
//   - o dist não tem sw.js, os arquivos do OCR/pdf.js ou o pedaço assets/lazy/pdfjs-*.js;
//   - o precache lista algo de ocr/, pdf/, assets/lazy/ ou um worker/idioma do OCR;
//   - o sw.js não tem a rota CacheFirst do cache gastos-ocr-… para ocr/, pdf/ e assets/lazy/.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIST = process.argv[2] ?? 'dist';
const OCR_FILES = [
  'ocr/worker.min.js', 'ocr/tesseract-core-simd-lstm.wasm.js', 'ocr/tesseract-core-lstm.wasm.js',
  'ocr/por.traineddata.gz', 'ocr/spa.traineddata.gz', 'pdf/pdf.worker.min.mjs',
];
const NOT_PRECACHED = /(^|\/)(ocr|pdf|assets\/lazy)\/|traineddata|tesseract-core|pdf\.worker/;
const problems = [];

const swPath = join(DIST, 'sw.js');
if (!existsSync(swPath)) {
  problems.push(`${swPath} não existe`);
} else {
  const sw = readFileSync(swPath, 'utf8');
  const urls = [...sw.matchAll(/\{url:"([^"]+)",revision:/g)].map((m) => m[1]);
  if (!urls.includes('index.html')) problems.push('o precache não tem index.html');
  for (const u of urls) if (NOT_PRECACHED.test(u)) problems.push(`o precache leva ${u} (deve ficar no cache em tempo de execução)`);
  const route = sw.match(/registerRoute\((\/[^\n]*?\/),new \w+\.CacheFirst\(\{cacheName:"gastos-ocr-[\w-]+"/);
  if (!route) problems.push('o sw.js não tem a rota CacheFirst do cache gastos-ocr-…');
  else for (const dir of ['ocr\\/', 'pdf\\/', 'assets\\/lazy\\/']) if (!route[1].includes(dir)) problems.push(`a rota de cache não cobre ${dir.replace(/\\/g, '')}`);
}
for (const f of OCR_FILES) if (!existsSync(join(DIST, f))) problems.push(`falta ${f}`);
const lazy = join(DIST, 'assets', 'lazy');
if (!existsSync(lazy) || !readdirSync(lazy).some((f) => /^pdfjs-[\w-]+\.js$/.test(f))) problems.push('o pdf.js não saiu em assets/lazy/pdfjs-*.js');

if (problems.length) {
  console.error(`check:build: ${problems.length} problema(s) em ${DIST}:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`check:build: ok (${DIST}: precache sem OCR/pdf.js, rota de cache e assets/lazy/ no lugar).`);
