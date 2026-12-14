// Última rodada do update 3: regra aprendida não liga pagamento a um ciclo em que a conta não vale, e "pode ser maior"
// só perdoa o excesso do pagamento que usou o previsto (um segundo pagamento no ciclo volta a contar).
import { describe, it, expect } from 'vitest';
import { applyRules, type Rule } from '../src/core/rules';
import { cycleStartOf, plannedLeft, plannedOf, spentVariable } from '../src/core/budget';
import { statsFor } from '../src/core/stats';
import { billInCycle, defaultSettings, endBill, flexibleIds, type FixedBill, type Settings } from '../src/core/settings';
import { billInCycle as fromRecurring } from '../src/core/recurring';
import { keyboardOnReveal } from '../src/ui/viewport';
import { normalizeMerchant } from '../src/core/merchant';
import type { Kind, Txn } from '../src/core/model';

let n = 0;
const txn = (kind: Kind, day: string, minor: number, over: Partial<Txn> = {}): Txn => ({
  id: `f${n++}`, source: 'receipt', kind, at: `${day}T10:00`, amount: minor, currency: 'BRL', brl: minor, brlSource: 'exact',
  budgetClass: minor > 0 ? 'income' : 'unclassified', linkedIds: [], flags: [], status: 'approved', merchant: 'Pessoa Ficticia', ...over,
});
const conta: FixedBill = { id: 'agua', name: 'Água', amount: 4990, dueDay: 12, payKind: 'pixOut', variable: false, fromCycle: '2026-12-10' };
const withBills = (...bills: FixedBill[]): Settings => { const s = defaultSettings(); return { ...s, bills: [...s.bills, ...bills] }; };
const rule: Rule = { id: 'r', match: { merchant: normalizeMerchant('Pessoa Ficticia'), kind: 'pixOut' }, set: { budgetClass: 'fixed', fixedBillId: 'agua' }, createdAt: 'x' };

describe('regra aprendida respeita o ciclo da conta', () => {
  it('billInCycle mora em settings (recurring reexporta)', () => {
    expect(fromRecurring).toBe(billInCycle);
  });

  it('pagamento um ciclo antes do começo da conta: não liga e não vira fixa', () => {
    const s = withBills(conta);
    const t = txn('pixOut', '2026-11-12', -4990);
    const [out] = applyRules([t], [rule], s.bills, cycleStartOf([t], s));
    expect(out.fixedBillId).toBeUndefined();
    expect(out.budgetClass).toBe('unclassified');
    // no ciclo da conta, liga
    const ok = txn('pixOut', '2026-12-12', -4990);
    expect(applyRules([ok], [rule], s.bills, cycleStartOf([ok], s))[0]).toMatchObject({ fixedBillId: 'agua', budgetClass: 'fixed' });
  });

  it('conta encerrada (toCycle): pagamento depois dela não liga', () => {
    const s = endBill(withBills(conta), 'agua', '2026-12-10');
    const t = txn('pixOut', '2027-01-12', -4990);
    const [out] = applyRules([t], [rule], s.bills, cycleStartOf([t], s));
    expect(out.fixedBillId).toBeUndefined();
    expect(out.budgetClass).not.toBe('fixed');
  });
});

describe('"pode ser maior": só o pagamento que usou o previsto fica sem excesso', () => {
  const flex = { ...conta, flexible: true, fromCycle: '0000-01-01' };
  const s = withBills(flex);
  const linked = (day: string, minor: number) => txn('pixOut', day, minor, { budgetClass: 'fixed', fixedBillId: 'agua' });

  it('primeiro pagamento maior que o previsto não tira do variável; o segundo no mesmo ciclo tira inteiro', () => {
    const first = linked('2026-12-12', -38214);
    const second = linked('2026-12-20', -80000);
    const planned = plannedOf(s, '2026-12-10', [first, second]);
    const fl = flexibleIds(s);
    expect(spentVariable([first], '2026-12-10', '2027-01-09', planned, fl)).toBe(0);
    expect(spentVariable([first, second], '2026-12-10', '2027-01-09', planned, fl)).toBe(80000);
    // no meio do ciclo, o previsto que sobra já está usado: o período conta o segundo inteiro
    const left = plannedLeft(planned, [first, second], '2026-12-10', '2026-12-15', fl);
    expect(left.agua).toBe(0);
    expect(spentVariable([first, second], '2026-12-15', '2027-01-09', left, fl)).toBe(80000);
    const st = statsFor({ from: '2026-12-15', to: '2027-01-09' }, [first, second], 100000, left, s);
    expect(st.total).toBe(80000);
  });
});

describe('teclado ao destravar', () => {
  it('abrir ou pular a entrada larga o campo do PIN; o fim esquece a sessão', () => {
    expect(keyboardOnReveal('open')).toBe('drop');
    expect(keyboardOnReveal('skip')).toBe('drop');
    expect(keyboardOnReveal('done')).toBe('reset');
    expect(keyboardOnReveal('orb')).toBeNull();
  });
});
