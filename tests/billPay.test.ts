// Folha da conta na Hoje (tocar no lembrete): ligar a um pagamento já registrado ou marcar como paga. Ajustes: os
// campos novos da conta, as sugestões de nome e "Mover para o próximo ciclo".
import { describe, it, expect } from 'vitest';
import { billSheetTitle, linkPayment, markPaid, payCandidates } from '../src/ui/billPayView';
import { billRows, canMoveToNext, moveToNextCycle, payeeSuggestions } from '../src/ui/ajustesView';
import { hojeView } from '../src/ui/hojeView';
import { upcomingBills } from '../src/core/recurring';
import { cycleStartOf } from '../src/core/budget';
import { defaultSettings, type FixedBill, type Settings } from '../src/core/settings';
import type { Kind, Txn } from '../src/core/model';

let n = 0;
const txn = (kind: Kind, day: string, minor: number, over: Partial<Txn> = {}): Txn => ({
  id: `p${n++}`, source: 'receipt', kind, at: `${day}T10:00`, amount: minor, currency: 'BRL', brl: minor, brlSource: 'exact',
  budgetClass: minor > 0 ? 'income' : 'variable', linkedIds: [], flags: [], status: 'approved', ...over,
});
const cartao: FixedBill = { id: 'cartao', name: 'Cartão', amount: 4990, dueDay: 8, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' };
const withBills = (...bills: FixedBill[]): Settings => { const s = defaultSettings(); return { ...s, bills: [...s.bills, ...bills] }; };

describe('folha da conta na Hoje', () => {
  const TODAY = '2026-12-13';
  const DUE = '2026-12-08';

  it('lembrete de conta leva a conta e o vencimento; o de "acima do previsto", não', () => {
    const v = hojeView(TODAY, [], withBills(cartao));
    if ('error' in v) throw new Error(v.error);
    expect(v.reminders).toEqual([{ strong: 'Cartão venceu terça', rest: ', R$ 49,90' }]);
    expect(v.reminderBills).toEqual([{ billId: 'cartao', due: DUE, overdue: true }]);
    expect(billSheetTitle(cartao, DUE, true)).toBe('Cartão, venceu 8 dez');
    expect(billSheetTitle(cartao, '2026-12-15', false)).toBe('Cartão, vence 15 dez');
  });

  it('pagamentos para ligar: saídas de 20 dias antes do vencimento até hoje, ainda sem conta, nem renda nem neutras', () => {
    const s = withBills(cartao);
    const ok = txn('pixOut', '2026-12-07', -38214, { merchant: 'BANCO FICTICIO SA' });
    const old = txn('pixOut', '2026-11-17', -1000);
    const early = txn('card', '2026-11-18', -2000, { merchant: 'Padaria' });
    const linked = txn('pixOut', '2026-12-07', -4990, { fixedBillId: 'outra', budgetClass: 'fixed' });
    const income = txn('incomePix', '2026-12-07', 5000);
    const neutral = txn('pixOut', '2026-12-07', -100, { budgetClass: 'ignore' });
    const future = txn('pixOut', '2026-12-14', -100);
    const list = payCandidates([ok, old, early, linked, income, neutral, future], s, cartao, DUE, TODAY);
    expect(list.map((c) => c.id)).toEqual([ok.id, early.id]);
    expect(list[0]).toMatchObject({ what: 'BANCO FICTICIO SA', when: '7 dez', value: 'R$ 382,14', name: 'BANCO FICTICIO SA', over: true });
    expect(list[1]).toMatchObject({ what: 'Padaria', over: false });
  });

  it('ligar: a saída vira a conta (manual); lembra o nome e o "pode ser maior" e reconhece as outras', () => {
    const s = withBills(cartao);
    const pay = txn('pixOut', '2026-12-07', -38214, { merchant: 'BANCO FICTICIO SA' });
    const before = txn('pixOut', '2026-11-08', -35000, { merchant: 'Banco Ficticio S.A.' });
    const other = txn('pixOut', '2026-11-08', -100, { merchant: 'Outra Pessoa' });
    const out = linkPayment({ txns: [before, other, pay], settings: s }, 'cartao', pay.id, DUE, { remember: true, flexible: true });
    expect(out.txns.find((t) => t.id === pay.id)).toMatchObject({ fixedBillId: 'cartao', budgetClass: 'fixed', flags: ['manual'] });
    expect(out.settings.bills.find((b) => b.id === 'cartao')).toMatchObject({ payee: 'BANCO FICTICIO SA', flexible: true });
    expect(out.txns.find((t) => t.id === before.id)).toMatchObject({ fixedBillId: 'cartao', budgetClass: 'fixed' });
    expect(out.txns.find((t) => t.id === other.id)!.fixedBillId).toBeUndefined();
    expect(upcomingBills(TODAY, out.txns, out.settings)).toEqual([]);
    // sem lembrar: só a saída escolhida muda, a conta fica igual
    const plain = linkPayment({ txns: [before, pay], settings: s }, 'cartao', pay.id, DUE, { remember: false, flexible: false });
    expect(plain.settings).toBe(s);
    expect(plain.txns[0]).toBe(before);
  });

  it('ligar um pagamento de mais de 15 dias antes do vencimento também tira o "venceu"', () => {
    const s = withBills(cartao);
    const pay = txn('pixOut', '2026-11-20', -4990);
    const out = linkPayment({ txns: [pay], settings: s }, 'cartao', pay.id, DUE, { remember: false, flexible: false });
    expect(upcomingBills(TODAY, out.txns, out.settings)).toEqual([]);
  });

  it('marcar como paga: só a marca daquele vencimento, sem lançamento', () => {
    const s = withBills(cartao);
    const out = markPaid(s, 'cartao', DUE);
    expect(out.paidMarks).toEqual([{ billId: 'cartao', due: DUE }]);
    expect(upcomingBills(TODAY, [], out)).toEqual([]);
  });
});

describe('Ajustes: conta fixa', () => {
  it('a linha da conta mostra o nome de quem recebe e o "pode ser maior"', () => {
    const s = withBills({ ...cartao, payee: 'Banco Ficticio', flexible: true });
    const row = billRows(s, '2026-12-10', []).rows.find((r) => r.id === 'cartao')!;
    expect(row.detail).toBe('Dia 8 · PIX · para Banco Ficticio · pode ser maior');
  });

  it('sugestões de nome: até 6 nomes diferentes de comprovantes de saída, do mais novo', () => {
    const txns = [
      ...['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((x, i) => txn('pixOut', `2026-12-0${i + 1}`, -100, { merchant: `Pessoa ${x}` })),
      txn('pixOut', '2026-12-09', -100, { merchant: 'Pessoa G' }),
      txn('pixOut', '2026-12-09', -100, { merchant: 'Extrato', source: 'statement' }),
      txn('incomePix', '2026-12-09', 100, { merchant: 'Quem Pagou' }),
    ];
    expect(payeeSuggestions(txns)).toEqual(['Pessoa G', 'Pessoa F', 'Pessoa E', 'Pessoa D', 'Pessoa C', 'Pessoa B']);
  });

  it('mover para o próximo ciclo: só conta que começa neste ciclo; pagamentos dela neste ciclo voltam a "sem classe"', () => {
    const fresh: FixedBill = { ...cartao, id: 'novo', fromCycle: '2026-12-04' };
    const s = withBills(fresh, cartao);
    const start = '2026-12-10';
    expect(canMoveToNext(fresh, s, start)).toBe(true);
    expect(canMoveToNext(cartao, s, start)).toBe(false);
    const paid = txn('pixOut', '2026-12-11', -4990, { fixedBillId: 'novo', budgetClass: 'fixed' });
    const out = moveToNextCycle({ txns: [paid], settings: s }, 'novo', start);
    expect(out.settings.bills.find((b) => b.id === 'novo')!.fromCycle).toBe('2027-01-04');
    expect(out.txns[0].fixedBillId).toBeUndefined();
    expect(out.txns[0].budgetClass).toBe('unclassified');
    expect(cycleStartOf(out.txns, out.settings)('2026-12-11')).toBe(start);
  });
});
