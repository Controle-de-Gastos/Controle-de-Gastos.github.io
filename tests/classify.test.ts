import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { readXlsx } from '../src/core/xlsx';
import { parseStatement, type ParsedStatement, type StatementRow } from '../src/core/statement';
import { classifyStatement } from '../src/core/classify';
import { detectNuances, declinedRepeats } from '../src/core/alerts';
import type { Txn } from '../src/core/model';

const load = (f: string) => readXlsx(new Uint8Array(readFileSync(new URL(`./fixtures/${f}`, import.meta.url))));
const nov = () => load('statement-2026-11.xlsx');
const fev = () => load('statement-2026-02.xlsx');
const set = () => load('statement-2026-09-es.xlsx');

const row = (o: Partial<StatementRow>): StatementRow => ({
  at: '2026-10-01T10:00', tipo: 'Compra no cartão', detalhe: 'Loja', direcao: 'Saída', amount: -102500, currency: 'CLP', status: 'Aprovado', ref: '1', ...o,
});
const synth = (rows: StatementRow[]): ParsedStatement => ({ from: '2026-01-01', to: '2026-12-31', lang: 'pt', rows, totals: {} });
const run = (rows: StatementRow[]) => detectNuances(classifyStatement(synth(rows)));
const mk = (o: Partial<Txn>): Txn => ({
  id: 'x', source: 'statement', kind: 'card', at: '2026-10-01T10:00', amount: -102500, currency: 'CLP', budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved', ...o,
});

describe('novembro', () => {
  const t = detectNuances(classifyStatement(parseStatement(nov())));
  const byRef = (r: string) => t.find((x) => x.id.endsWith('|' + r))!;

  it('classificação básica', () => {
    expect(t.filter((x) => x.id.includes('74184250'))).toHaveLength(0); // recusado
    expect(byRef('122133454')).toMatchObject({ kind: 'yield', budgetClass: 'income' });
    expect(byRef('369626309')).toMatchObject({ kind: 'incomePix', budgetClass: 'income' });
    expect(byRef('371390281')).toMatchObject({ kind: 'p2pOut', budgetClass: 'unclassified' });
    expect(byRef('2181896')).toMatchObject({ kind: 'bill', budgetClass: 'unclassified' });
    expect(byRef('76266015')).toMatchObject({ kind: 'card', budgetClass: 'variable', feeMinor: -61222 });
    expect(byRef('76266015').flags).not.toContain('oddFee');
    expect(byRef('76266015')).toMatchObject({ merchant: 'Uber Eats', category: 'Delivery' });
  });

  it('PIX devolvido: ida e volta ligadas e fora do orçamento (inclusive o atraso de 3h42)', () => {
    expect(byRef('369807209')).toMatchObject({ budgetClass: 'ignore' });
    expect(byRef('369807209').linkedIds).toContain('Estorno de transferência|578678');
    expect(byRef('578678')).toMatchObject({ kind: 'pixReturn', budgetClass: 'ignore', status: 'returned' });
    expect(byRef('578678').linkedIds).toContain('Transferência|369807209');
    expect(byRef('369781052').linkedIds).toContain('Estorno de transferência|578675');
    expect(byRef('369774198').linkedIds).toContain('Estorno de transferência|578587');
  });

  it('estorno de cartão sem taxa', () => {
    expect(byRef('76264450').flags).toContain('reversalWithoutFee'); // 28.880,40 → estorno 28.176
    expect(byRef('76264450').linkedIds).toContain('Compra no cartão|76265026');
    expect(byRef('76265026')).toMatchObject({ kind: 'cardReversal', budgetClass: 'variable' });
  });

  it('recusa duplicada com espaços diferentes', () => {
    expect(declinedRepeats(parseStatement(nov()))).toEqual([{ merchant: 'Uber', at: '2026-11-02T17:15', count: 2 }]);
  });
});

describe('fevereiro', () => {
  const f = detectNuances(classifyStatement(parseStatement(fev())));
  const byRef = (r: string) => f.find((x) => x.id.endsWith('|' + r))!;

  it('Câmbio é neutro e só sugere o estorno', () => {
    expect(byRef('303611496')).toMatchObject({ kind: 'exchange', budgetClass: 'ignore' });
    expect(byRef('303611496').suggestedLinkIds).toContain('Compra no cartão|45461784');
    expect(byRef('303611496').linkedIds).not.toContain('Compra no cartão|45461784');
    expect(byRef('45461784').linkedIds).toContain('Compra no cartão|45461783');
    expect(byRef('302876018').suggestedLinkIds).toBeUndefined();
    expect(byRef('306577247').suggestedLinkIds).toBeUndefined();
  });

  it('USD antes de setembro: valor do extrato é o real, sem taxa', () => {
    expect(byRef('45531523')).toMatchObject({ kind: 'card', currency: 'USD', amount: -463, budgetClass: 'variable', feeMinor: 0 });
    expect(byRef('45531523').flags).toEqual([]);
  });

  it('cartão em BRL: variável, exato, sem taxa', () => {
    expect(byRef('46302870')).toMatchObject({ kind: 'card', currency: 'BRL', budgetClass: 'variable', feeMinor: 0, brl: -4133, brlSource: 'exact' });
  });

  it('estorno sem compra pareada vira alerta, mas segue como variável', () => {
    expect(byRef('45113145')).toMatchObject({ kind: 'cardReversal', budgetClass: 'variable' });
    expect(byRef('45113145').flags).toContain('unmatchedReversal');
  });

  it('PIX de entrada pequeno não é salário; o de 1.800 é', () => {
    expect(byRef('306580904')).toMatchObject({ kind: 'other', budgetClass: 'income' });
    expect(byRef('294858861')).toMatchObject({ kind: 'incomePix' });
  });
});

describe('setembro (es)', () => {
  const s = detectNuances(classifyStatement(parseStatement(set())));
  it('USD de setembro tem taxa embutida; Câmbio sem estorno nas 24 h não sugere nada', () => {
    const patreon = s.find((x) => x.id.endsWith('|71251874'))!;
    expect(patreon).toMatchObject({ kind: 'card', currency: 'USD', feeMinor: -12 }); // -487 − (−475)
    expect(patreon.flags).not.toContain('oddFee'); // só CLP
    expect(s.find((x) => x.id.endsWith('|361756279'))).toMatchObject({ kind: 'exchange', budgetClass: 'ignore' });
    expect(s.find((x) => x.id.endsWith('|361756279'))!.suggestedLinkIds).toBeUndefined(); // estorno 5 dias antes: fora das 24 h
  });
});

describe('regimes de taxa (sintético)', () => {
  it('CLP antes de setembro: sem taxa, sem oddFee', () => {
    const [t] = run([row({ at: '2026-08-15T12:00', amount: -1850000, ref: 'a' })]);
    expect(t).toMatchObject({ feeMinor: 0, budgetClass: 'variable' });
    expect(t.flags).toEqual([]);
  });

  it('estorno integral antes de setembro não é "sem taxa"; depois, sim', () => {
    const before = run([row({ at: '2026-08-01T10:00', amount: -1848000, ref: 'p' }), row({ at: '2026-08-05T10:00', detalhe: 'Card reversal', direcao: 'Entrada', amount: 1848000, ref: 'r' })]);
    expect(before.find((x) => x.id.endsWith('|p'))!.flags).toEqual([]);
    expect(before.find((x) => x.id.endsWith('|p'))!.linkedIds).toEqual(['Compra no cartão|r']);
    const after = run([row({ at: '2026-10-01T10:00', amount: -992200, ref: 'p' }), row({ at: '2026-10-03T10:00', detalhe: 'Card refund', direcao: 'Entrada', amount: 968000, ref: 'r' })]);
    expect(after.find((x) => x.id.endsWith('|p'))!.flags).toContain('reversalWithoutFee');
  });

  it('oddFee quando a base não é inteira; não quando há comprovante vinculado', () => {
    const [odd] = detectNuances([mk({ amount: -1000000 })]); // 10.000 / 1,025 = 9.756,09…
    expect(odd.flags).toContain('oddFee');
    const [ok] = detectNuances([mk({ amount: -1025000 })]);
    expect(ok.flags).not.toContain('oddFee');
    const [withReceipt] = detectNuances([mk({ id: 'a', amount: -1000000, linkedIds: ['rec'] }), mk({ id: 'rec', source: 'receipt', kind: 'card', amount: -975609, linkedIds: ['a'] })]);
    expect(withReceipt.flags).not.toContain('oddFee');
  });

  it('duplicateCharge: mesmo estabelecimento e valor em até 10 min', () => {
    const d = detectNuances([mk({ id: 'a', merchant: 'Temu' }), mk({ id: 'b', merchant: 'Temu', at: '2026-10-01T10:08' }), mk({ id: 'c', merchant: 'Temu', at: '2026-10-01T10:30' })]);
    expect(d[0].flags).toContain('duplicateCharge');
    expect(d[1].flags).toContain('duplicateCharge');
    expect(d[2].flags).not.toContain('duplicateCharge');
  });

  it('não altera a entrada', () => {
    const input = [mk({ id: 'a', merchant: 'Temu' }), mk({ id: 'b', merchant: 'Temu' })];
    detectNuances(input);
    expect(input[0].flags).toEqual([]);
  });
});

describe('transferência AstroPay de entrada', () => {
  it('é p2pIn neutro em CLP e em BRL', () => {
    const t = run([
      row({ tipo: 'Transferência', detalhe: 'AstroPay transfer', direcao: 'Entrada', amount: 1239000, currency: 'CLP', ref: 'c' }),
      row({ tipo: 'Transferência', detalhe: 'AstroPay transfer', direcao: 'Entrada', amount: 8628, currency: 'BRL', ref: 'b' }),
    ]);
    expect(t.every((x) => x.kind === 'p2pIn' && x.budgetClass === 'ignore')).toBe(true);
  });
});

describe('só o extrato recebe taxa e duplicidade', () => {
  it('comprovante e voz não ganham feeMinor, oddFee nem duplicateCharge', () => {
    const t = detectNuances([
      mk({ id: 'rec', source: 'receipt', amount: -975609, merchant: 'Temu' }),
      mk({ id: 'voz', source: 'voice', currency: 'BRL', amount: -5000, merchant: 'Temu' }),
      mk({ id: 'ext', currency: 'BRL', amount: -5000, merchant: 'Temu', at: '2026-10-01T10:03' }),
    ]);
    expect(t[0].feeMinor).toBeUndefined();
    expect(t[0].flags).toEqual([]);
    expect(t[1].flags).toEqual([]);
    expect(t[2].flags).toEqual([]);
  });
  it('dois lançamentos já ligados nunca são duplicidade', () => {
    const t = detectNuances([mk({ id: 'a', merchant: 'Temu', linkedIds: ['b'] }), mk({ id: 'b', merchant: 'Temu', linkedIds: ['a'] })]);
    expect(t[0].flags).not.toContain('duplicateCharge');
  });
});

describe('pareamento um-para-um e janelas', () => {
  it('dois estornos iguais casam com duas compras distintas', () => {
    const t = run([
      row({ at: '2026-08-01T10:00', amount: -100000, ref: 'p1' }),
      row({ at: '2026-08-02T10:00', amount: -100000, ref: 'p2' }),
      row({ at: '2026-08-03T10:00', detalhe: 'Card reversal', direcao: 'Entrada', amount: 100000, ref: 'r1' }),
      row({ at: '2026-08-04T10:00', detalhe: 'Card reversal', direcao: 'Entrada', amount: 100000, ref: 'r2' }),
    ]);
    const l = (r: string) => t.find((x) => x.id.endsWith('|' + r))!.linkedIds;
    expect(l('r1')).toEqual(['Compra no cartão|p2']);
    expect(l('r2')).toEqual(['Compra no cartão|p1']);
  });
  const pix = (at: string, ref: string, amount: number) => row({ at, tipo: 'Transferência', detalhe: 'Pix transfer', currency: 'BRL', ref, amount });
  const ret = (at: string) => row({ at, tipo: 'Estorno de transferência', detalhe: 'Pix transfer', direcao: 'Entrada', currency: 'BRL', status: 'Devolvido', ref: 'ret', amount: 5000 });
  it('uma devolução só consome uma saída de mesmo valor', () => {
    const t = run([pix('2026-11-12T09:00', 'o1', -5000), pix('2026-11-12T09:30', 'o2', -5000), ret('2026-11-12T10:00')]);
    expect(t.find((x) => x.id.endsWith('|o2'))!.budgetClass).toBe('ignore');
    expect(t.find((x) => x.id.endsWith('|o1'))!.budgetClass).toBe('unclassified');
  });
  it('janela de 4 h: no limite casa; acima ou antes da saída não casa', () => {
    expect(run([pix('2026-11-12T09:00', 'o', -5000), ret('2026-11-12T13:00')])[0].budgetClass).toBe('ignore');
    const late = run([pix('2026-11-12T09:00', 'o', -5000), ret('2026-11-12T13:01')]);
    expect(late.find((x) => x.id.endsWith('|o'))!.budgetClass).toBe('unclassified');
    const before = run([pix('2026-11-12T09:00', 'o', -5000), ret('2026-11-12T08:59')]);
    expect(before.find((x) => x.id.endsWith('|o'))!.budgetClass).toBe('unclassified');
  });
  it('data malformada nunca pareia', () => {
    const t = run([pix('2026-11-12T09:00', 'o', -5000), ret('lixo')]);
    expect(t.find((x) => x.id.endsWith('|o'))!.linkedIds).toEqual([]);
  });
});
