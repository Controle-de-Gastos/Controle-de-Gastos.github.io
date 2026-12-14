// Caminho do app no site: organização própria no GitHub, app na raiz (<org>.github.io), então o padrão é '/'.
// Uma linha no workflow (GASTOS_BASE) e o padrão do vite.config.ts têm de concordar.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { UserConfig } from 'vite';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('base do app: raiz do site', () => {
  it('o workflow publica com GASTOS_BASE / (uma linha só)', () => {
    const lines = read('.github/workflows/deploy.yml').split(/\r?\n/).filter((l) => /^\s*GASTOS_BASE:/.test(l));
    expect(lines).toEqual(['  GASTOS_BASE: /']);
  });

  it('sem GASTOS_BASE, o vite.config.ts usa / (base, manifest, escopo do SW, OCR/pdf.js por BASE_URL)', async () => {
    const prev = process.env.GASTOS_BASE;
    delete process.env.GASTOS_BASE;
    try {
      const cfg = (await import('../vite.config')).default as UserConfig;
      expect(cfg.base).toBe('/');
    } finally {
      if (prev !== undefined) process.env.GASTOS_BASE = prev;
    }
  });
});
