// scripts/check-build.mjs (roda no fim do npm run build): o precache do service worker não pode levar o OCR nem o
// pdf.js (≈ 11 MB; ficam no cache em tempo de execução), e o pdf.js tem de sair em assets/lazy/, onde a rota o pega.
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/check-build.mjs', import.meta.url));
const dirs: string[] = [];
const OCR = ['ocr/worker.min.js', 'ocr/tesseract-core-simd-lstm.wasm.js', 'ocr/tesseract-core-lstm.wasm.js', 'ocr/por.traineddata.gz', 'ocr/spa.traineddata.gz', 'pdf/pdf.worker.min.mjs'];

function sw(precache: string[], route = true, base = '\\/gastos\\/') {
  const entries = precache.map((u) => `{url:"${u}",revision:null}`).join(',');
  return `define(["./workbox-1"],function(e){e.precacheAndRoute([${entries}],{}),e.cleanupOutdatedCaches()`
    + (route ? `,e.registerRoute(/${base}(?:ocr\\/|pdf\\/|assets\\/lazy\\/)[^/?#]+$/,new e.CacheFirst({cacheName:"gastos-ocr-abc"}),"GET")` : '')
    + '});';
}

function dist(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'gastos-dist-'));
  dirs.push(dir);
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  return dir;
}
const good = (over: Record<string, string> = {}) => ({
  'index.html': '<!DOCTYPE html>',
  'assets/index-abc.js': '',
  'assets/lazy/pdfjs-abc.js': '',
  ...Object.fromEntries(OCR.map((f) => [f, ''])),
  'sw.js': sw(['index.html', 'assets/index-abc.js', 'assets/sora-latin.woff2', 'icons/icon-192.png']),
  ...over,
});
function check(dir: string) {
  const r = spawnSync(process.execPath, [SCRIPT, dir], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('check-build', () => {
  it('passa com o build esperado', () => {
    const r = check(dist(good()));
    expect(r.out).toContain('ok');
    expect(r.code).toBe(0);
  });

  it('passa com o app na raiz do site (base /)', () => {
    const r = check(dist(good({ 'sw.js': sw(['index.html', 'assets/index-abc.js'], true, '\\/') })));
    expect(r.out).toContain('ok');
    expect(r.code).toBe(0);
  });

  it.each(['ocr/por.traineddata.gz', 'pdf/pdf.worker.min.mjs', 'assets/lazy/pdfjs-abc.js'])('falha se o precache levar %s', (u) => {
    const r = check(dist(good({ 'sw.js': sw(['index.html', u]) })));
    expect(r.code).toBe(1);
    expect(r.out).toContain(u);
  });

  it('falha se o pdf.js não saiu em assets/lazy/', () => {
    const files = good();
    delete (files as Record<string, string>)['assets/lazy/pdfjs-abc.js'];
    expect(check(dist(files)).code).toBe(1);
  });

  it('falha sem a rota de cache do OCR ou sem os arquivos do OCR', () => {
    expect(check(dist(good({ 'sw.js': sw(['index.html'], false) }))).code).toBe(1);
    const files = good();
    delete (files as Record<string, string>)['ocr/spa.traineddata.gz'];
    expect(check(dist(files)).code).toBe(1);
  });

  it('falha sem service worker', () => {
    const files = good();
    delete (files as Record<string, string>)['sw.js'];
    expect(check(dist(files)).code).toBe(1);
  });
});
