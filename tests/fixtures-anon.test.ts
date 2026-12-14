import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';
import { readXlsx } from '../src/core/xlsx';
import { detectLang } from '../src/core/statementLabels';

const dir = new URL('./fixtures/', import.meta.url);
const fixtures = readdirSync(dir).filter((f) => f.endsWith('.xlsx'));

describe('fixtures anonimizadas', () => {
  it('existem as três fixtures', () => {
    expect(fixtures.sort()).toEqual(['statement-2026-02.xlsx', 'statement-2026-09-es.xlsx', 'statement-2026-11.xlsx']);
  });
  it.each(fixtures)('%s: titular trocado em todas as partes XML', (f) => {
    const bytes = new Uint8Array(readFileSync(new URL(f, dir)));
    const sheets = readXlsx(bytes);
    expect(sheets[0].rows[2]).toEqual(['Titular', 'TITULAR TESTE']);
    expect(detectLang(sheets[0].rows[6])).not.toBeNull();
    for (const [path, data] of Object.entries(unzipSync(bytes))) {
      if (!/\.(xml|rels)$/.test(path)) continue;
      expect(strFromU8(data), path).not.toMatch(/@/); // nenhum e-mail
    }
  });
  it('setembro está em espanhol', () => {
    const s = readXlsx(new Uint8Array(readFileSync(new URL('statement-2026-09-es.xlsx', dir))));
    expect(s.map((x) => x.name)).toEqual(['Movimientos', 'Resumen']);
    expect(detectLang(s[0].rows[6])).toBe('es');
  });
});
