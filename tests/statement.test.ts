import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { readXlsx, type Sheet } from '../src/core/xlsx';
import { parseStatement } from '../src/core/statement';

const load = (f: string) => readXlsx(new Uint8Array(readFileSync(new URL(`./fixtures/${f}`, import.meta.url))));
const nov = () => load('statement-2026-11.xlsx');
const set = () => load('statement-2026-09-es.xlsx');
const fev = () => load('statement-2026-02.xlsx');

const clone = (s: Sheet[]): Sheet[] => s.map((x) => ({ name: x.name, rows: x.rows.map((r) => [...r]) }));
const err = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e as Error & { code: string; detail: string };
  }
  throw new Error('não lançou');
};

describe('parseStatement', () => {
  it('novembro (pt)', () => {
    const p = parseStatement(nov());
    expect(p.from).toBe('2026-11-01');
    expect(p.to).toBe('2026-11-30');
    expect(p.rows).toHaveLength(56);
    expect(p.totals.BRL).toEqual({ in: 202336, out: -202123 });
    expect(p.totals.CLP).toEqual({ in: 2817600, out: -12323779 });
    expect(p.rows.find((r) => r.ref === '76266015')).toMatchObject({ amount: -2510122, currency: 'CLP', tipo: 'Compra no cartão', at: '2026-11-27T22:23' });
    expect(p.lang).toBe('pt');
    expect(p.totals.USD).toBeUndefined();
  });

  it('setembro (es) normalizado para pt', () => {
    const es = parseStatement(set());
    expect(es).toMatchObject({ lang: 'es', from: '2026-09-01', to: '2026-09-30' });
    expect(es.totals.CLP).toEqual({ in: 157500, out: -9033530 });
    expect(es.totals.USD).toEqual({ in: 0, out: -487 });
    expect(es.rows.find((r) => r.ref === '361756279')).toMatchObject({ tipo: 'Câmbio', detalhe: 'CLP → BRL', direcao: 'Entrada', amount: 843, currency: 'BRL' });
    expect(es.rows.find((r) => r.ref === '71251874')).toMatchObject({ tipo: 'Compra no cartão', detalhe: 'Patreon', amount: -487, currency: 'USD', status: 'Aprovado' });
  });

  it('fevereiro (USD + Câmbio) bate os totais', () => {
    const p = parseStatement(fev());
    expect(p.totals.USD).toBeDefined();
    expect(p.rows.some((r) => r.tipo === 'Câmbio')).toBe(true);
  });

  it('sem linha de cabeçalho -> HEADER_NOT_FOUND', () => {
    const s = clone(nov());
    s[0].rows.splice(6, 1);
    expect(() => parseStatement(s)).toThrow(expect.objectContaining({ code: 'HEADER_NOT_FOUND' }));
  });

  it('não é AstroPay -> NOT_ASTROPAY', () => {
    expect(() => parseStatement([{ name: 'Plan1', rows: [['a', 'b']] }])).toThrow(expect.objectContaining({ code: 'NOT_ASTROPAY' }));
  });

  it('um valor alterado -> TOTALS_MISMATCH com a moeda', () => {
    const s = clone(nov());
    const row = s[0].rows[8];
    row[4] = (row[4] as number) + 1;
    const e = err(() => parseStatement(s));
    expect(e.code).toBe('TOTALS_MISMATCH');
    expect(e.detail).toContain(String(row[5]));
  });

  it('sem linhas de totais -> TOTALS_MISSING', () => {
    const s = clone(nov());
    s[0].rows = s[0].rows.filter((r) => !/^Total|^Líquido/.test(String(r[2] ?? '')));
    expect(() => parseStatement(s)).toThrow(expect.objectContaining({ code: 'TOTALS_MISSING' }));
  });

  it('moeda com movimentos mas sem totais -> TOTALS_MISSING', () => {
    const s = clone(nov());
    s[0].rows = s[0].rows.filter((r) => !/ CLP$/.test(String(r[2] ?? '')));
    expect(() => parseStatement(s)).toThrow(expect.objectContaining({ code: 'TOTALS_MISSING' }));
  });

  it.each([
    ['Tipo', 1, 'Tipo inventado'],
    ['Direção', 3, 'Lateral'],
    ['Moeda', 5, 'EUR'],
    ['Status', 6, 'Pendente'],
  ])('%s desconhecido nomeia o rótulo e a linha', (_n, col, val) => {
    const s = clone(nov());
    s[0].rows[8][col] = val;
    const e = err(() => parseStatement(s));
    expect(e.code).toBe('HEADER_NOT_FOUND');
    expect(e.detail).toContain(val);
    expect(e.detail).toContain('linha 9');
  });

  it('Valor não numérico falha com linha e coluna (sem NaN)', () => {
    const s = clone(nov());
    s[0].rows[8][4] = 'abc';
    const e = err(() => parseStatement(s));
    expect(e.code).toBe('INVALID_ROW');
    expect(e.detail).toContain('Linha 9');
    expect(e.detail).toContain('Valor');
  });

  it('Valor vazio também falha', () => {
    const s = clone(nov());
    s[0].rows[8][4] = null;
    expect(() => parseStatement(s)).toThrow(expect.objectContaining({ code: 'INVALID_ROW' }));
  });

  describe('layouts alternativos (Review Focus 1)', () => {
    const base = parseStatement(nov());

    it('cabeçalho deslocado para baixo (dentro do limite) lê igual', () => {
      const s = clone(nov());
      s[0].rows.splice(5, 0, [], [], [], [], []);
      const p = parseStatement(s);
      expect(p.totals).toEqual(base.totals);
      expect(p.rows).toHaveLength(56);
    });

    it('aba renomeada ainda lê', () => {
      const s = clone(nov());
      s[0].name = 'Extrato novo';
      expect(parseStatement(s).rows).toHaveLength(56);
    });

    it('cabeçalho além do limite de busca -> HEADER_NOT_FOUND', () => {
      const s = clone(nov());
      s[0].rows.splice(5, 0, ...Array.from({ length: 10 }, () => [] as never[]));
      expect(() => parseStatement(s)).toThrow(expect.objectContaining({ code: 'HEADER_NOT_FOUND' }));
    });

    it('sem linha Período -> erro claro', () => {
      const s = clone(nov());
      s[0].rows[3] = [];
      const e = err(() => parseStatement(s));
      expect(e.code).toBe('HEADER_NOT_FOUND');
      expect(e.detail).toContain('Período');
    });

    it('Período ilegível -> erro claro', () => {
      const s = clone(nov());
      s[0].rows[3] = ['Período', 'ontem'];
      expect(() => parseStatement(s)).toThrow(expect.objectContaining({ code: 'HEADER_NOT_FOUND' }));
    });

    it('rótulo desconhecido no extrato em espanhol nomeia rótulo e linha', () => {
      const s = clone(set());
      s[0].rows[8][1] = 'Tipo raro';
      const e = err(() => parseStatement(s));
      expect(e.code).toBe('HEADER_NOT_FOUND');
      expect(e.detail).toContain('Tipo raro');
      expect(e.detail).toContain('linha 9');
    });
  });
});
