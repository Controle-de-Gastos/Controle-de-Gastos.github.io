// Correções do update 3 (rodada 1): "Pix transfer" do extrato nunca vira nome de quem recebe, nomes genéricos são
// recusados, "valor muda" e "pode ser maior" não andam juntos, pagamento de antes da conta só marca como paga, um
// vínculo por nome por conta e ciclo, desfazer "já paga" e mover conta sem perder a classe.
import { describe, it, expect } from 'vitest';
import { matchFixedBills, upcomingBills } from '../src/core/recurring';
import { cycleStartOf, plannedOf, spentVariable } from '../src/core/budget';
import {
  defaultSettings, markBillPaid, payeeHit, payeeProblem, settingsForCycle, unmarkBillPaid, type FixedBill, type Settings,
} from '../src/core/settings';
import { linkPayment, payCandidates } from '../src/ui/billPayView';
import { moveToNextCycle } from '../src/ui/ajustesView';
import type { Kind, Txn } from '../src/core/model';

let n = 0;
const txn = (kind: Kind, day: string, minor: number, over: Partial<Txn> = {}): Txn => ({
  id: `f${n++}`, source: 'receipt', kind, at: `${day}T10:00`, amount: minor, currency: 'BRL', brl: minor, brlSource: 'exact',
  budgetClass: minor > 0 ? 'income' : 'variable', linkedIds: [], flags: [], status: 'approved', ...over,
});
const stmtPix = (day: string, minor: number): Txn =>
  txn('pixOut', day, minor, { id: `pix|${n++}`, source: 'statement', merchantRaw: 'Pix transfer', budgetClass: 'unclassified' });
const cartao: FixedBill = { id: 'cartao', name: 'Cartão', amount: 4990, dueDay: 8, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' };
const withBills = (...bills: FixedBill[]): Settings => { const s = defaultSettings(); return { ...s, bills: [...s.bills, ...bills] }; };

describe('PIX do extrato: "Pix transfer" não é nome de quem recebe', () => {
  it('a linha do extrato não oferece "Reconhecer…"; ligar não guarda nome e as outras linhas do extrato ficam soltas', () => {
    const s = withBills(cartao);
    const row = stmtPix('2026-12-07', -38214);
    const other = stmtPix('2026-12-09', -100000);
    const [c] = payCandidates([row], s, cartao, '2026-12-08', '2026-12-13');
    expect(c.name).toBeNull();
    const out = linkPayment({ txns: [row, other], settings: s }, 'cartao', row.id, '2026-12-08', { remember: true, flexible: false });
    expect(out.txns[0]).toMatchObject({ fixedBillId: 'cartao' });
    expect(out.settings.bills.find((b) => b.id === 'cartao')!.payee).toBeUndefined();
    expect(out.txns[1].fixedBillId).toBeUndefined();
  });

  it('payeeHit ignora o texto do extrato, mas usa o texto lido do comprovante', () => {
    const b = { ...cartao, payee: 'Pix transfer' };
    expect(payeeHit(b, stmtPix('2026-12-08', -100))).toBe(0);
    expect(payeeHit({ ...cartao, payee: 'Banco Ficticio' }, txn('pixOut', '2026-12-08', -100, { merchantRaw: 'BANCO FICTICIO SA' }))).toBeGreaterThan(0);
  });

  it('nome genérico ou curto é recusado (e não vale se já estiver guardado)', () => {
    for (const bad of ['Pix', 'pix transfer', 'Transfer', 'mercado me', 'Banco', 'ab', '  ']) expect(payeeProblem(bad)).not.toBeNull();
    for (const ok of ['Banco Ficticio', 'Operadora', 'NU PAGAMENTOS SA']) expect(payeeProblem(ok)).toBeNull();
    expect(payeeHit({ ...cartao, payee: 'Pix' }, txn('pixOut', '2026-12-08', -100, { merchant: 'Pix' }))).toBe(0);
    const pick = txn('pixOut', '2026-12-07', -38214, { merchant: 'Pix' });
    const out = linkPayment({ txns: [pick], settings: withBills(cartao) }, 'cartao', pick.id, '2026-12-08', { remember: true, flexible: false });
    expect(out.settings.bills.find((b) => b.id === 'cartao')!.payee).toBeUndefined();
  });
});

describe('"valor muda" e "pode ser maior"', () => {
  it('conta com os dois guardados usa o valor da conta, não a média dos pagamentos grandes', () => {
    const both: FixedBill = { ...cartao, variable: true, flexible: true };
    const pays = ['2026-09-08', '2026-10-08', '2026-11-08'].map((d) => txn('pixOut', d, -38214, { budgetClass: 'fixed', fixedBillId: 'cartao' }));
    expect(plannedOf(withBills(both), '2026-12-10', pays).cartao).toBe(4990);
    expect(settingsForCycle(withBills({ ...cartao, variable: true }), '2026-12-10', pays).bills.length).toBe(2);
    expect(plannedOf(withBills({ ...cartao, variable: true }), '2026-12-10', pays).cartao).toBe(38214);
  });
});

describe('pagamento de antes da conta existir', () => {
  const fresh: FixedBill = { ...cartao, id: 'novo', dueDay: 12, fromCycle: '2026-12-04' };

  it('só marca o vencimento como pago; o pagamento e o ciclo anterior não mudam', () => {
    const s = withBills(fresh);
    const pay = txn('pixOut', '2026-12-02', -4990, { merchant: 'Banco Ficticio' });
    const list = payCandidates([pay], s, fresh, '2026-12-12', '2026-12-14');
    expect(list[0]).toMatchObject({ id: pay.id, beforeBill: true, name: null });
    const before = spentVariable([pay], '2026-11-10', '2026-12-09', plannedOf(s, '2026-11-10', [pay]));
    const out = linkPayment({ txns: [pay], settings: s }, 'novo', pay.id, '2026-12-12', { remember: true, flexible: true });
    expect(out.outside).toBe(true);
    expect(out.txns[0]).toBe(pay);
    expect(out.settings.bills.find((b) => b.id === 'novo')).toEqual(fresh);
    expect(out.settings.paidMarks).toEqual([{ billId: 'novo', due: '2026-12-12' }]);
    expect(spentVariable(out.txns, '2026-11-10', '2026-12-09', plannedOf(out.settings, '2026-11-10', out.txns))).toBe(before);
    expect(upcomingBills('2026-12-14', out.txns, out.settings)).toEqual([]);
  });
});

describe('um vínculo pelo nome por conta e ciclo', () => {
  it('dois pagamentos para o mesmo nome no ciclo: fica o mais perto do valor; empate, o primeiro', () => {
    const b = { ...cartao, payee: 'Banco Ficticio' };
    const name = { merchant: 'BANCO FICTICIO SA' };
    const big = txn('pixOut', '2026-12-05', -90000, name);
    const near = txn('pixOut', '2026-12-09', -5000, name);
    const out = matchFixedBills([big, near], [b], cycleStartOf([big, near], withBills(b)));
    expect(out.map((t) => t.fixedBillId)).toEqual([undefined, 'cartao']);
    const a1 = txn('pixOut', '2026-12-06', -5000, name), a2 = txn('pixOut', '2026-12-07', -5000, name);
    expect(matchFixedBills([a2, a1], [b], cycleStartOf([a2, a1], withBills(b))).map((t) => t.fixedBillId)).toEqual([undefined, 'cartao']);
    // ciclos diferentes: um em cada
    const nov = txn('pixOut', '2026-11-08', -5000, name);
    const both = [nov, near];
    expect(matchFixedBills(both, [b], cycleStartOf(both, withBills(b))).map((t) => t.fixedBillId)).toEqual(['cartao', 'cartao']);
  });
});

describe('desfazer "já paga" e mover sem perder a classe', () => {
  it('unmarkBillPaid tira só aquela marca', () => {
    const s = markBillPaid(markBillPaid(withBills(cartao), 'cartao', '2026-11-08'), 'cartao', '2026-12-08');
    expect(unmarkBillPaid(s, 'cartao', '2026-12-08').paidMarks).toEqual([{ billId: 'cartao', due: '2026-11-08' }]);
  });

  it('mover: pagamento que era "fixed" volta a sem classe; outra classe fica, só sai o vínculo', () => {
    const fresh: FixedBill = { ...cartao, id: 'novo', fromCycle: '2026-12-04' };
    const s = withBills(fresh);
    const fixed = txn('pixOut', '2026-12-11', -4990, { fixedBillId: 'novo', budgetClass: 'fixed', flags: ['manual'] });
    const odd = txn('pixOut', '2026-12-11', -4990, { fixedBillId: 'novo', budgetClass: 'variable', flags: ['manual'] });
    const out = moveToNextCycle({ txns: [fixed, odd], settings: s }, 'novo', '2026-12-10');
    expect(out.txns[0]).toMatchObject({ budgetClass: 'unclassified', flags: [] });
    expect(out.txns[1]).toMatchObject({ budgetClass: 'variable', flags: ['manual'] });
    expect(out.txns.every((t) => t.fixedBillId === undefined)).toBe(true);
  });
});
