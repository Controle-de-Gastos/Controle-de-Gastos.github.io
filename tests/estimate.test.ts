import { describe, it, expect } from 'vitest';
import { estimateMissing, marketDaysNeeded } from '../src/core/estimate';
import type { KnownRate } from '../src/core/fx';
import type { Txn } from '../src/core/model';

let n = 0;
const txn = (o: Partial<Txn>): Txn => ({
  id: `t${++n}`, source: 'statement', kind: 'card', at: '2026-12-12T10:00', amount: -1718800, currency: 'CLP',
  budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved', ...o,
});
const rate = (day: string, perBrl: number, source: KnownRate['source'] = 'receipt', currency: KnownRate['currency'] = 'CLP'): KnownRate =>
  ({ day, currency, perBrl, source });

describe('estimateMissing', () => {
  it('taxa de comprovante do mesmo dia', () => {
    const [t] = estimateMissing([txn({})], [rate('2026-12-12', 171.88), rate('2026-12-10', 160)]);
    expect(t).toMatchObject({ brl: -10000, brlSource: 'estimate', rate: 171.88, rateSource: 'receipt' });
  });

  it('sem taxa do dia: a do comprovante mais próximo (até 7 dias antes)', () => {
    const [t] = estimateMissing([txn({})], [rate('2026-12-09', 171.88), rate('2026-12-01', 150)]);
    expect(t).toMatchObject({ brl: -10000, rate: 171.88, rateSource: 'lastKnown' });
  });

  it('sem comprovante recente: mercado do dia × spread observado (padrão 1,5%)', () => {
    const [t] = estimateMissing([txn({ currency: 'USD', amount: -1000 })], [rate('2026-12-12', 0.2, 'market', 'USD')]);
    expect(t.rate).toBeCloseTo(0.197, 6);
    expect(t).toMatchObject({ brl: -5076, brlSource: 'estimate', rateSource: 'market' });
  });

  it('falado em CLP: taxa de 2,5% só a partir de 01/09/2026; extrato e comprovante já trazem a taxa', () => {
    const known = [rate('2026-08-20', 171.88), rate('2026-12-12', 171.88)];
    const [before, after, stmt] = estimateMissing([
      txn({ source: 'voice', at: '2026-08-20T10:00' }),
      txn({ source: 'voice', at: '2026-12-12T10:00' }),
      txn({ source: 'receipt', at: '2026-12-12T10:00' }),
    ], known);
    expect(before.brl).toBe(-10000);
    expect(after.brl).toBe(-10250);
    expect(stmt.brl).toBe(-10000);
  });

  it('BRL exato nunca é sobrescrito; estimativa antiga melhora com taxa nova; sem taxa nenhuma fica como está', () => {
    const exact = txn({ brl: -9432, brlSource: 'exact' });
    const brl = txn({ currency: 'BRL', amount: -500, brl: -500, brlSource: 'exact' });
    const old = txn({ brl: -9000, brlSource: 'estimate', rate: 190, rateSource: 'lastKnown' });
    const out = estimateMissing([exact, brl, old], [rate('2026-12-12', 171.88)]);
    expect(out[0]).toBe(exact);
    expect(out[1]).toBe(brl);
    expect(out[2]).toMatchObject({ brl: -10000, rateSource: 'receipt' });
    const none = txn({});
    expect(estimateMissing([none], [])[0]).toBe(none);
    // nada a mudar: o mesmo objeto (nada a gravar)
    const done = out[2];
    expect(estimateMissing([done], [rate('2026-12-12', 171.88)])[0]).toBe(done);
  });
});

describe('marketDaysNeeded', () => {
  it('dias distintos (mais recentes primeiro) sem comprovante de até 7 dias nem mercado do dia', () => {
    const txns = [
      txn({ at: '2026-12-12T10:00' }), txn({ at: '2026-12-12T18:00' }),
      txn({ at: '2026-11-02T10:00' }),
      txn({ at: '2026-11-20T10:00' }),                           // coberto pelo comprovante de 18/11
      txn({ at: '2026-11-25T10:00', currency: 'USD' }),           // mercado do dia já conhecido
      txn({ at: '2026-11-03T10:00', brl: -100, brlSource: 'exact' }),
      txn({ at: '2026-11-04T10:00', currency: 'BRL', amount: -100 }),
    ];
    const known = [rate('2026-11-18', 170), rate('2026-11-25', 0.2, 'market', 'USD')];
    expect(marketDaysNeeded(txns, known)).toEqual([
      { day: '2026-12-12', currency: 'CLP' },
      { day: '2026-11-02', currency: 'CLP' },
    ]);
  });
});

describe('cotação de mercado do dia de um comprovante (para medir o spread)', () => {
  it('dia com taxa de comprovante e sem cotação de mercado: pede a cotação uma vez', async () => {
    const { spreadDaysNeeded } = await import('../src/core/estimate');
    const known = [
      { day: '2026-12-12', currency: 'CLP' as const, perBrl: 171.88, source: 'receipt' as const },
      { day: '2026-12-10', currency: 'CLP' as const, perBrl: 171.02, source: 'receipt' as const },
      { day: '2026-12-10', currency: 'CLP' as const, perBrl: 174.5, source: 'market' as const },
      { day: '2026-11-22', currency: 'USD' as const, perBrl: 0.18, source: 'receipt' as const },
    ];
    expect(spreadDaysNeeded(known)).toEqual([{ day: '2026-12-12', currency: 'CLP' }, { day: '2026-11-22', currency: 'USD' }]);
  });
});
