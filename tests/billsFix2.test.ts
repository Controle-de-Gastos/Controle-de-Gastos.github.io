// Correções do update 3 (rodada 2): "pode ser maior" só muda a conta do excesso (nunca amplia o reconhecimento), a conta
// vale pelo ciclo do pagamento, um vínculo pelo nome por conta e ciclo também entre execuções, nomes genéricos.
import { describe, it, expect } from 'vitest';
import { matchFixedBills } from '../src/core/recurring';
import { cycleStartOf, plannedOf, spentVariable } from '../src/core/budget';
import { defaultSettings, flexibleIds, payeeProblem, type FixedBill, type Settings } from '../src/core/settings';
import { linkPayment, payCandidates } from '../src/ui/billPayView';
import { billRows, flexibleNeedsPayee } from '../src/ui/ajustesView';
import { buildEntry, initialForm } from '../src/ui/entryForm';
import type { ReceiptDraft } from '../src/core/receipt';
import type { Kind, Txn } from '../src/core/model';

let n = 0;
const txn = (kind: Kind, day: string, minor: number, over: Partial<Txn> = {}): Txn => ({
  id: `g${n++}`, source: 'receipt', kind, at: `${day}T10:00`, amount: minor, currency: 'BRL', brl: minor, brlSource: 'exact',
  budgetClass: minor > 0 ? 'income' : 'variable', linkedIds: [], flags: [], status: 'approved', ...over,
});
const stmtPix = (day: string, minor: number): Txn =>
  txn('pixOut', day, minor, { id: `pix|${n++}`, source: 'statement', merchantRaw: 'Pix transfer', budgetClass: 'unclassified' });
const cartao: FixedBill = { id: 'cartao', name: 'Cartão', amount: 4990, dueDay: 8, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' };
const withBills = (...bills: FixedBill[]): Settings => { const s = defaultSettings(); return { ...s, bills: [...s.bills, ...bills] }; };
const name = { merchant: 'BANCO FICTICIO SA' };

describe('"pode ser maior" não amplia o reconhecimento', () => {
  it('cenário do revisor: conta flexível sem nome não pega os PIX do extrato de 382,14 e 1.000,00', () => {
    const s = withBills({ ...cartao, flexible: true });
    const rows = [stmtPix('2026-12-07', -38214), stmtPix('2026-12-09', -100000)];
    expect(matchFixedBills(rows, s.bills, cycleStartOf(rows, s)).map((t) => t.fixedBillId)).toEqual([undefined, undefined]);
  });

  it('ligar uma linha do extrato pela Hoje nunca liga "pode ser maior"; o pagamento ligado à mão não tira excesso de conta flexível', () => {
    const s = withBills(cartao);
    const [row, other] = [stmtPix('2026-12-07', -38214), stmtPix('2026-12-09', -100000)];
    const out = linkPayment({ txns: [row, other], settings: s }, 'cartao', row.id, '2026-12-08', { remember: true, flexible: true });
    expect(out.settings.bills.find((b) => b.id === 'cartao')!.flexible).toBeUndefined();
    expect(out.txns[1].fixedBillId).toBeUndefined();
    const flex = withBills({ ...cartao, flexible: true });
    const linked = out.txns[0];
    expect(linked.flags).toContain('manual');
    expect(spentVariable([linked], '2026-11-10', '2026-12-09', plannedOf(flex, '2026-11-10', [linked]), flexibleIds(flex))).toBe(0);
  });

  it('"costuma ser maior" só vale junto com o nome lembrado', () => {
    const s = withBills(cartao);
    const pay = txn('pixOut', '2026-12-07', -38214, name);
    const noName = linkPayment({ txns: [pay], settings: s }, 'cartao', pay.id, '2026-12-08', { remember: false, flexible: true });
    expect(noName.settings.bills.find((b) => b.id === 'cartao')!.flexible).toBeUndefined();
    const both = linkPayment({ txns: [pay], settings: s }, 'cartao', pay.id, '2026-12-08', { remember: true, flexible: true });
    expect(both.settings.bills.find((b) => b.id === 'cartao')).toMatchObject({ payee: 'BANCO FICTICIO SA', flexible: true });
  });

  it('Ajustes: "pode ser maior" sem nome que sirva pede para ligar pela Hoje', () => {
    expect(flexibleNeedsPayee('', true)).toBe(true);
    expect(flexibleNeedsPayee('Pix', true)).toBe(true);
    expect(flexibleNeedsPayee('Banco Ficticio', true)).toBe(false);
    expect(flexibleNeedsPayee('', false)).toBe(false);
  });
});

describe('a conta vale pelo ciclo do pagamento', () => {
  const fresh: FixedBill = { ...cartao, id: 'novo', dueDay: 12, fromCycle: '2026-12-04', payee: 'Banco Ficticio' };

  it('pagamento de 6 dez (ciclo aberto em 10 nov) é de antes da conta: só marca como paga', () => {
    const s = withBills(fresh);
    const pay = txn('pixOut', '2026-12-06', -4990, name);
    expect(payCandidates([pay], s, fresh, '2026-12-12', '2026-12-14')[0]).toMatchObject({ beforeBill: true, name: null });
    const before = spentVariable([pay], '2026-11-10', '2026-12-09', plannedOf(s, '2026-11-10', [pay]));
    const out = linkPayment({ txns: [pay], settings: s }, 'novo', pay.id, '2026-12-12', { remember: true, flexible: true });
    expect(out.outside).toBe(true);
    expect(out.txns[0]).toBe(pay);
    expect(spentVariable(out.txns, '2026-11-10', '2026-12-09', plannedOf(out.settings, '2026-11-10', out.txns))).toBe(before);
  });

  it('reconhecimento também não liga pagamento de um ciclo em que a conta ainda não vale', () => {
    const s = withBills(fresh);
    const early = txn('pixOut', '2026-12-06', -4990, name);
    const ok = txn('pixOut', '2026-12-12', -4990, name);
    const all = [early, ok];
    expect(matchFixedBills(all, s.bills, cycleStartOf(all, s)).map((t) => t.fixedBillId)).toEqual([undefined, 'novo']);
  });
});

describe('um vínculo pelo nome por conta e ciclo, também entre execuções', () => {
  const b = { ...cartao, payee: 'Banco Ficticio' };
  const s = withBills(b);

  it('rodar de novo sobre o próprio resultado não liga um segundo pagamento', () => {
    const first = [txn('pixOut', '2026-12-05', -90000, name)];
    const once = matchFixedBills(first, s.bills, cycleStartOf(first, s));
    expect(once[0].fixedBillId).toBe('cartao');
    const more = [...once, txn('pixOut', '2026-12-09', -5000, name)];
    const twice = matchFixedBills(more, s.bills, cycleStartOf(more, s));
    expect(twice.map((t) => t.fixedBillId)).toEqual(['cartao', undefined]);
    expect(matchFixedBills(twice, s.bills, cycleStartOf(twice, s))).toEqual(twice);
  });

  it('quem perde a vaga passa para a próxima conta com o mesmo nome', () => {
    const a = { ...b, id: 'a', amount: 5000 };
    const c = { ...b, id: 'c', amount: 9000 };
    const sc = withBills(a, c);
    const rows = [txn('pixOut', '2026-12-08', -5100, name), txn('pixOut', '2026-12-07', -5000, name)];
    expect(matchFixedBills(rows, sc.bills, cycleStartOf(rows, sc)).map((t) => t.fixedBillId)).toEqual(['c', 'a']);
  });

  it('comprovante novo na folha não liga se a conta já tem pagamento no ciclo', () => {
    const prior = [txn('pixOut', '2026-12-05', -90000, { ...name, budgetClass: 'fixed', fixedBillId: 'cartao' })];
    const d: ReceiptDraft = { type: 'pixOut', at: '2026-12-09T10:00', amount: -5000, currency: 'BRL', counterparty: 'BANCO FICTICIO SA', lowConfidence: [] };
    const ctx = { bills: s.bills, cycleStart: cycleStartOf(prior, s), now: d.at, txns: prior };
    const t = buildEntry(d, initialForm(d, d.at!, []), [], ctx).txn!;
    expect(t.fixedBillId).toBeUndefined();
    const fresh = buildEntry(d, initialForm(d, d.at!, []), [], { ...ctx, txns: [] }).txn!;
    expect(fresh.fixedBillId).toBe('cartao');
  });
});

describe('miúdos', () => {
  it('nomes comuns de uma palavra são recusados', () => {
    for (const bad of ['Farmácia', 'Supermercado', 'Restaurante', 'Padaria', 'Shopping', 'Serviços', 'Lanchonete', 'Posto']) {
      expect(payeeProblem(bad)).not.toBeNull();
    }
    expect(payeeProblem('Padaria Ficticia')).toBeNull();
  });

  it('linha da conta com "valor muda" e "pode ser maior" guardados mostra só "pode ser maior"', () => {
    const row = billRows(withBills({ ...cartao, variable: true, flexible: true }), '2026-12-10', []).rows.find((r) => r.id === 'cartao')!;
    expect(row.detail).toBe('Dia 8 · PIX · pode ser maior');
  });
});
