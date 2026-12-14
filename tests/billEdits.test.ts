import { describe, it, expect } from 'vitest';
import {
  amountAt, applyChange, defaultSettings, endBill, setBillAmount, settingsForCycle, updateBill, type FixedBill, type Settings,
} from '../src/core/settings';
import { changeFrom, changeUntil, cycleDayAt, cycleStartOf, cycles } from '../src/core/budget';
import { matchFixedBills, suggestions } from '../src/core/recurring';
import { applyRules, recategorizeMerchant, type Rule } from '../src/core/rules';
import { addFixedBill, REST_BILL_NAME } from '../src/core/importFlow';
import type { Kind, Txn } from '../src/core/model';

let n = 0;
const txn = (kind: Kind, day: string, minor: number, over: Partial<Txn> = {}): Txn => ({
  id: `t${n++}`, source: 'statement', kind, at: `${day}T10:00`, amount: minor, currency: 'BRL', brl: minor,
  budgetClass: minor > 0 ? 'income' : 'variable', linkedIds: [], flags: [], status: 'approved', ...over,
});
const cel: FixedBill = { id: 'cel', name: 'Celular', amount: 4990, dueDay: 15, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' };
const withCel = (): Settings => { const s = defaultSettings(); return { ...s, bills: [...s.bills, cel] }; };
const bill = (s: Settings, id = 'cel') => s.bills.find((b) => b.id === id)!;

describe('a partir de qual ciclo vale uma mudança', () => {
  it('"deste ciclo" e "só do próximo" pelo mês de abertura (o ciclo abre entre os dias 4 e 12)', () => {
    const s = defaultSettings();
    expect(changeFrom('2026-12-10', s, 'this')).toBe('2026-12-04');
    expect(changeFrom('2026-12-10', s, 'next')).toBe('2027-01-04');
    expect(changeFrom('2026-12-08', s, 'next')).toBe('2027-01-04');
    expect(changeUntil('2026-12-10', s, 'this')).toBe('2026-12-03');
    expect(changeUntil('2026-12-10', s, 'next')).toBe('2027-01-03');
  });

  it('dia padrão antes do dia 4 puxa o início para ele', () => {
    expect(changeFrom('2026-12-02', { ...defaultSettings(), defaultCycleDay: 2 }, 'this')).toBe('2026-12-02');
  });

  it('o próximo ciclo começa depois do limite mesmo se o salário vier cedo', () => {
    const s = defaultSettings();
    const txns = [txn('incomePix', '2026-12-10', 180000), txn('incomePix', '2027-01-05', 180000)];
    const cs = cycles(txns, s, '2027-01-06');
    expect(cs.map((c) => c.start)).toEqual(['2026-12-10', '2027-01-05']);
    expect(changeFrom('2026-12-10', s, 'next') <= cs[1].start).toBe(true);
    expect(changeUntil('2026-12-10', s, 'next') >= cs[0].start).toBe(true);
    expect(changeUntil('2026-12-10', s, 'next') < cs[1].start).toBe(true);
  });
});

describe('valor de uma conta com histórico', () => {
  it('"só do próximo": o ciclo atual e o passado ficam com o valor antigo', () => {
    const s = setBillAmount(withCel(), 'cel', 5990, '2027-01-04');
    const b = bill(s);
    expect(b.amount).toBe(5990);
    expect(amountAt(b, '2026-12-10')).toBe(4990);
    expect(amountAt(b, '2027-01-08')).toBe(5990);
    expect(settingsForCycle(s, '2026-12-10', []).fixedTotal).toBe(77728 + 4990);
    expect(settingsForCycle(s, '2027-01-08', []).fixedTotal).toBe(77728 + 5990);
  });

  it('uma mudança mais antiga substitui as que vinham depois dela', () => {
    const s = setBillAmount(setBillAmount(withCel(), 'cel', 5990, '2027-01-04'), 'cel', 5500, '2026-12-04');
    const b = bill(s);
    expect(b.history).toEqual([{ fromCycle: '0000-01-01', amount: 4990 }, { fromCycle: '2026-12-04', amount: 5500 }]);
    expect(amountAt(b, '2027-01-08')).toBe(5500);
    expect(amountAt(b, '2026-11-10')).toBe(4990);
  });

  it('mudança no ciclo em que a conta começou não cria histórico', () => {
    const s0 = { ...defaultSettings(), bills: [{ ...cel, fromCycle: '2026-12-04' }] };
    const b = bill(setBillAmount(s0, 'cel', 5990, '2026-12-04'));
    expect(b.amount).toBe(5990);
    expect(b.history).toBeUndefined();
  });

  it('sem histórico, amountAt é o valor da conta', () => {
    expect(amountAt(cel, '2026-12-10')).toBe(4990);
  });

  it('o pagamento de um ciclo antigo liga pelo valor daquela época', () => {
    const s = setBillAmount(withCel(), 'cel', 5990, '2027-01-04');
    const [old] = matchFixedBills([txn('pixOut', '2026-12-15', -4990)], s.bills);
    expect(old.fixedBillId).toBe('cel');
    const [now] = matchFixedBills([txn('pixOut', '2027-01-15', -5990)], s.bills);
    expect(now.fixedBillId).toBe('cel');
  });

  it('regra de vínculo também confere pelo valor daquela época', () => {
    const s = setBillAmount(withCel(), 'cel', 5990, '2027-01-04');
    const rule: Rule = { id: 'r', match: { kind: 'pixOut', amountAround: 4990, dayAround: 15 }, set: { budgetClass: 'fixed', fixedBillId: 'cel' }, createdAt: 'x' };
    const [t] = applyRules([txn('pixOut', '2026-12-15', -4990)], [rule], s.bills);
    expect(t).toMatchObject({ budgetClass: 'fixed', fixedBillId: 'cel' });
  });
});

describe('encerrar e editar conta', () => {
  it('encerrada depois deste ciclo: conta neste, some no próximo', () => {
    const s = endBill(withCel(), 'cel', '2027-01-03');
    expect(bill(s).toCycle).toBe('2027-01-03');
    expect(settingsForCycle(s, '2026-12-10', []).fixedTotal).toBe(77728 + 4990);
    expect(settingsForCycle(s, '2027-01-08', []).fixedTotal).toBe(77728);
  });

  it('encerrar antes de a conta começar a tira da lista', () => {
    const s0 = { ...defaultSettings(), bills: [...defaultSettings().bills, { ...cel, fromCycle: '2027-01-04' }] };
    expect(endBill(s0, 'cel', '2026-12-03').bills.some((b) => b.id === 'cel')).toBe(false);
  });

  it('nome, vencimento, forma de pagamento e "variável" mudam no lugar', () => {
    const s = updateBill(withCel(), 'cel', { name: 'Telefone', dueDay: 20, payKind: 'bill', variable: true });
    expect(bill(s)).toMatchObject({ name: 'Telefone', dueDay: 20, payKind: 'bill', variable: true, amount: 4990 });
  });
});

describe('addFixedBill com histórico no agregado', () => {
  it('o restante parte do valor do agregado naquele ciclo e não herda o histórico', () => {
    const base = defaultSettings();
    const agg = { ...base.bills[0], amount: 80000, history: [{ fromCycle: '0000-01-01', amount: 77728 }, { fromCycle: '2026-11-04', amount: 80000 }] };
    const s: Settings = { ...base, bills: [agg] };
    const txns = [txn('incomePix', '2026-11-10', 180000), txn('incomePix', '2026-12-10', 180000)];
    const cs = cycles(txns, s, '2026-12-13');
    const aluguel: FixedBill = { id: 'alu', name: 'Aluguel', amount: 30000, dueDay: 16, payKind: 'pixOut', variable: false, fromCycle: '2026-12-04' };
    const out = addFixedBill(s, aluguel, cs);
    const rest = out.bills.find((b) => b.aggregate && b.fromCycle === '2026-12-04')!;
    expect(rest).toMatchObject({ name: REST_BILL_NAME, amount: 50000 });
    expect(rest.history).toBeUndefined();
    expect(settingsForCycle(out, '2026-11-10', txns).fixedTotal).toBe(80000);
    expect(settingsForCycle(out, '2026-12-10', txns).fixedTotal).toBe(80000);
  });
});

describe('recategorizeMerchant', () => {
  it('as linhas do estabelecimento mudam e ficam "manual"; a regra é aprendida; as outras ficam iguais', () => {
    const a = txn('card', '2026-12-11', -1000, { merchant: 'Temu', category: 'Compras online' });
    const b = txn('card', '2026-12-12', -2000, { merchantRaw: 'TEMU.COM' });
    const c = txn('card', '2026-12-12', -500, { merchant: 'Uber', category: 'Transporte' });
    const old: Rule = { id: 'old', match: { merchant: 'Temu' }, set: { category: 'Compras online' }, createdAt: 'x' };
    const out = recategorizeMerchant([a, b, c], [old], 'Temu', 'Lazer', '2026-12-13T10:00');
    expect(out.txns[0]).toMatchObject({ category: 'Lazer', flags: ['manual'] });
    expect(out.txns[1]).toMatchObject({ category: 'Lazer', flags: ['manual'] });
    expect(out.txns[2]).toBe(c);
    expect(out.rules).toEqual([{ id: expect.any(String), match: { merchant: 'Temu' }, set: { category: 'Lazer' }, createdAt: '2026-12-13T10:00' }]);
  });

  it('não mexe em receita nem em neutras', () => {
    const inc = txn('incomePix', '2026-12-10', 1000, { merchant: 'Temu' });
    const out = recategorizeMerchant([inc], [], 'Temu', 'Lazer', 'now');
    expect(out.txns[0]).toBe(inc);
  });
});

describe('mudança "só do próximo" e o ciclo de cada pagamento (revisão 1)', () => {
  // ciclos abrem no dia 10 (salário); Celular vence dia 15
  const salaries = ['2026-10-10', '2026-11-10', '2026-12-10'].map((d) => txn('incomePix', d, 180000));
  const paid = (day: string, minor: number) => txn('pixOut', day, -minor, { budgetClass: 'fixed', fixedBillId: 'cel' });

  it('depois de "só do próximo", o pagamento deste ciclo no valor antigo não vira pergunta de novo valor', () => {
    const txns = [...salaries, paid('2026-10-15', 4990), paid('2026-11-15', 4990), paid('2026-12-15', 4990)];
    const s0 = withCel();
    const cs = cycles(txns, s0, '2026-12-16');
    const s = setBillAmount(s0, 'cel', 5990, changeFrom(cs[cs.length - 1].start, s0, 'next'));
    expect(suggestions(txns, s, cycles(txns, s, '2026-12-16')).filter((x) => x.type === 'billAmountChanged')).toEqual([]);
  });

  it('um pagamento diferente do valor daquele ciclo ainda vira pergunta', () => {
    const txns = [...salaries, txn('incomePix', '2027-01-10', 180000), paid('2026-12-15', 4990), paid('2027-01-15', 6990)];
    const s = setBillAmount(withCel(), 'cel', 5990, '2027-01-04');
    expect(suggestions(txns, s, cycles(txns, s, '2027-01-16')).filter((x) => x.type === 'billAmountChanged'))
      .toEqual([{ type: 'billAmountChanged', billId: 'cel', amount: 6990 }]);
  });

  // mudança de +20% a partir de jan; o ciclo de jan só abre no dia 10, então dia 6 ainda é o ciclo de dez
  const early: FixedBill = { ...cel, dueDay: 6 };
  const withEarly = (): Settings => setBillAmount({ ...defaultSettings(), bills: [...defaultSettings().bills, early] }, 'cel', 5990, '2027-01-04');
  const janTxns = [...salaries, txn('incomePix', '2027-01-10', 180000)];

  it('vínculo automático usa o valor do ciclo que contém o dia, não o do calendário', () => {
    const s = withEarly();
    const all = [...janTxns, txn('pixOut', '2027-01-06', -4990)];
    const [t] = matchFixedBills([all[all.length - 1]], s.bills, cycleStartOf(all, s));
    expect(t.fixedBillId).toBe('cel');
  });

  it('regra de vínculo também usa o valor do ciclo que contém o dia', () => {
    const s = withEarly();
    const all = [...janTxns, txn('pixOut', '2027-01-06', -4990)];
    const rule: Rule = { id: 'r', match: { kind: 'pixOut', amountAround: 4990, dayAround: 6 }, set: { budgetClass: 'fixed', fixedBillId: 'cel' }, createdAt: 'x' };
    const [t] = applyRules([all[all.length - 1]], [rule], s.bills, cycleStartOf(all, s));
    expect(t).toMatchObject({ budgetClass: 'fixed', fixedBillId: 'cel' });
  });

  it('cycleStartOf: dia antes do primeiro ciclo fica com ele mesmo; dia depois dos lançamentos usa o ciclo aberto', () => {
    const at = cycleStartOf(janTxns, defaultSettings());
    expect(at('2027-01-06')).toBe('2026-12-10');
    expect(at('2027-01-10')).toBe('2027-01-10');
    expect(at('2027-02-02')).toBe('2027-01-10');
  });
});

describe('dia padrão do ciclo por versão (revisão 1)', () => {
  it('"só do próximo" muda o dia só do próximo ciclo; os passados nunca mudam', () => {
    const s0 = defaultSettings(); // dia 10, sem salário: ciclos abrem no dia 10
    const txns = [txn('card', '2026-11-12', -1000)];
    expect(cycleDayAt(s0, '2026-12')).toBe(10);
    const cs0 = cycles(txns, s0, '2026-12-20');
    const s = applyChange(s0, { cycleDay: 5 }, changeFrom(cs0[cs0.length - 1].start, s0, 'next'));
    expect(cycleDayAt(s, '2026-12')).toBe(10);
    expect(cycleDayAt(s, '2027-01')).toBe(5);
    expect(cycles(txns, s, '2027-01-20').map((c) => c.start)).toEqual(['2026-11-10', '2026-12-10', '2027-01-05']);
    expect(cycles(txns, s, '2027-01-20')[1].end).toBe('2027-01-04');
  });

  it('"deste ciclo" muda o ciclo atual (sem salário) mas não os anteriores', () => {
    const s0 = defaultSettings();
    const txns = [txn('card', '2026-11-12', -1000)];
    const s = applyChange(s0, { cycleDay: 7 }, changeFrom('2026-12-10', s0, 'this'));
    expect(cycles(txns, s, '2026-12-20').map((c) => c.start)).toEqual(['2026-11-10', '2026-12-07']);
  });
});
