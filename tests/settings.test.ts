import { describe, it, expect } from 'vitest';
import { defaultSettings, settingsForCycle, applyChange } from '../src/core/settings';
import type { Txn } from '../src/core/model';

const pay = (id: string, at: string, minor: number, billId: string): Txn => ({
  id, source: 'statement', kind: 'bill', at, amount: -minor, currency: 'BRL', brl: -minor,
  budgetClass: 'fixed', fixedBillId: billId, linkedIds: [], flags: [], status: 'approved',
});

describe('settingsForCycle', () => {
  it('padrão: 1800 - 777,28 - 360 = 662,72', () => {
    expect(settingsForCycle(defaultSettings(), '2026-12-10', [])).toMatchObject({
      salary: 180000, fixedTotal: 77728, savings: 36000, variable: 66272,
    });
  });

  it('mudança vale a partir do ciclo e não altera o passado', () => {
    const s = applyChange(defaultSettings(), { salary: 195000 }, '2027-01-10');
    expect(settingsForCycle(s, '2027-01-10', []).variable).toBe(195000 - 77728 - 36000);
    expect(settingsForCycle(s, '2026-12-10', []).variable).toBe(66272);
    expect(settingsForCycle(s, '2027-02-10', []).salary).toBe(195000);
  });

  it('applyChange não muta o original e substitui versão do mesmo ciclo', () => {
    const base = defaultSettings();
    const a = applyChange(base, { salary: 195000 }, '2027-01-10');
    const b = applyChange(a, { savings: { type: 'abs', value: 10000 } }, '2027-01-10');
    expect(base.versions).toHaveLength(1);
    expect(b.versions.filter((v) => v.fromCycle === '2027-01-10')).toHaveLength(1);
    expect(settingsForCycle(b, '2027-01-10', [])).toMatchObject({ salary: 195000, savings: 10000 });
  });

  it('guardar em percentual do salário', () => {
    const s = applyChange(defaultSettings(), { savings: { type: 'pct', value: 10 } }, '2027-01-10');
    expect(settingsForCycle(s, '2027-01-10', []).savings).toBe(18000);
  });

  it('variableOverride fixa o variável', () => {
    const s = applyChange(defaultSettings(), { variableOverride: 50000 }, '2027-01-10');
    expect(settingsForCycle(s, '2027-01-10', []).variable).toBe(50000);
  });

  it('contas respeitam vigência', () => {
    const s = defaultSettings();
    s.bills.push({ id: 'cel', name: 'Celular', amount: 5000, dueDay: 15, payKind: 'pixOut', variable: false, fromCycle: '2027-01-10', toCycle: '2027-02-10' });
    expect(settingsForCycle(s, '2026-12-10', []).fixedTotal).toBe(77728);
    expect(settingsForCycle(s, '2027-01-10', []).fixedTotal).toBe(82728);
    expect(settingsForCycle(s, '2027-02-10', []).fixedTotal).toBe(82728);
    expect(settingsForCycle(s, '2027-03-10', []).fixedTotal).toBe(77728);
  });

  it('conta variável usa a média dos últimos 3 pagamentos ligados a ela', () => {
    const s = defaultSettings();
    s.bills.push({ id: 'luz', name: 'Luz', amount: 9999, dueDay: 20, payKind: 'bill', variable: true, fromCycle: '2026-01-10' });
    const txns = [
      pay('a', '2026-08-20T10:00', 10000, 'luz'),   // fora dos 3 últimos
      pay('b', '2026-09-20T10:00', 12000, 'luz'),
      pay('c', '2026-10-20T10:00', 15000, 'luz'),
      pay('d', '2026-11-20T10:00', 9000, 'luz'),
      pay('x', '2026-11-21T10:00', 99999, 'outra'),
    ];
    // (12000 + 15000 + 9000) / 3 = 12000
    expect(settingsForCycle(s, '2026-12-10', txns).fixedTotal).toBe(77728 + 12000);
    // sem histórico: usa o valor cadastrado
    expect(settingsForCycle(s, '2026-12-10', []).fixedTotal).toBe(77728 + 9999);
  });
});
