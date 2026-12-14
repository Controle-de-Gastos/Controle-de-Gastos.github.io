// Contas fixas reconhecidas pelo nome de quem recebe, pagamento que pode ser maior que a conta, "já paga" sem
// lançamento e mover o começo de uma conta para o próximo ciclo (update 3).
import { describe, it, expect } from 'vitest';
import { matchFixedBills, upcomingBills } from '../src/core/recurring';
import { applyRules, type Rule } from '../src/core/rules';
import { cycleStartOf, dayStatus, plannedLeft, plannedOf, spentVariable } from '../src/core/budget';
import { statsFor } from '../src/core/stats';
import { payeeKey } from '../src/core/merchant';
import {
  amountFits, defaultSettings, flexibleIds, markBillPaid, moveBillStart, payeeHit, updateBill, type FixedBill, type Settings,
} from '../src/core/settings';
import { attachEntry } from '../src/core/reconcile';
import { buildEntry, initialForm } from '../src/ui/entryForm';
import { hojeView } from '../src/ui/hojeView';
import type { ReceiptDraft } from '../src/core/receipt';
import type { Kind, Txn } from '../src/core/model';

let n = 0;
const txn = (kind: Kind, day: string, minor: number, over: Partial<Txn> = {}): Txn => ({
  id: `t${n++}`, source: 'receipt', kind, at: `${day}T10:00`, amount: minor, currency: 'BRL', brl: minor, brlSource: 'exact',
  budgetClass: minor > 0 ? 'income' : 'variable', linkedIds: [], flags: [], status: 'approved', ...over,
});
const cartao: FixedBill = {
  id: 'cartao', name: 'Cartão', amount: 4990, dueDay: 8, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01',
  payee: 'NU PAGAMENTOS', flexible: true,
};
const celular: FixedBill = { id: 'cel', name: 'Celular', amount: 4990, dueDay: 15, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' };
const withBills = (...bills: FixedBill[]): Settings => { const s = defaultSettings(); return { ...s, bills: [...s.bills, ...bills] }; };
const nuDraft = (day: string): ReceiptDraft => ({ type: 'pixOut', at: `${day}T10:00`, amount: -38214, currency: 'BRL', counterparty: 'NU PAGAMENTOS SA', lowConfidence: [] });

/** Registra o comprovante como a folha faz (sem mexer em nada da folha). */
function saveReceipt(d: ReceiptDraft, s: Settings, prior: Txn[] = []): Txn {
  const form = initialForm(d, d.at!, []);
  const t = buildEntry(d, form, [], { bills: s.bills, cycleStart: cycleStartOf(prior, s), now: d.at }).txn!;
  return t;
}

describe('cartão: comprovante maior que o orçado', () => {
  const DAY = '2027-01-08'; // ciclo de 10 dez a 9 jan

  it('PIX de 382,14 para "NU PAGAMENTOS SA" liga à conta de 49,90, conta como paga e não tira nada do variável', () => {
    const s = withBills(cartao);
    const t = saveReceipt(nuDraft(DAY), s);
    expect(t).toMatchObject({ fixedBillId: 'cartao', budgetClass: 'fixed' });
    expect(t.flags).not.toContain('manual');
    const up = upcomingBills(DAY, [t], s).find((u) => u.bill.id === 'cartao')!;
    expect(up.paid).toBe(true);
    const planned = plannedOf(s, '2026-12-10', [t]);
    expect(spentVariable([t], '2026-12-10', DAY, planned, flexibleIds(s))).toBe(0);
    expect(dayStatus(DAY, [t], s).remaining).toBe(dayStatus(DAY, [], s).remaining);
    const v = hojeView(DAY, [t], s);
    if ('error' in v) throw new Error(v.error);
    expect(v.reminders.map((r) => r.rest).join(' ')).not.toContain('acima do previsto');
    expect(v.reminders.map((r) => r.strong).join(' ')).not.toContain('Cartão');
  });

  it('a mesma conta sem "pode ser maior": liga, mas os 332,24 a mais saem do variável (como antes)', () => {
    const strict = { ...cartao, flexible: undefined };
    const s = withBills(strict);
    const t = saveReceipt(nuDraft(DAY), s);
    expect(t).toMatchObject({ fixedBillId: 'cartao', budgetClass: 'fixed' });
    const planned = plannedOf(s, '2026-12-10', [t]);
    expect(spentVariable([t], '2026-12-10', DAY, planned, flexibleIds(s))).toBe(33224);
    expect(dayStatus(DAY, [], s).remaining - dayStatus(DAY, [t], s).remaining).toBe(33224);
    const v = hojeView(DAY, [t], s);
    if ('error' in v) throw new Error(v.error);
    expect(v.reminders).toContainEqual(expect.objectContaining({ strong: 'Cartão', rest: ': R$ 332,24 acima do previsto' }));
  });

  it('conta sem nome nem "pode ser maior": PIX de outro tipo e valor não liga; "já paga" tira o "venceu"', () => {
    const s = withBills(celular);
    const [t] = matchFixedBills([txn('p2pOut', '2026-12-15', -38214)], s.bills);
    expect(t.fixedBillId).toBeUndefined();
    const late = hojeView('2026-12-17', [t], s);
    if ('error' in late) throw new Error(late.error);
    expect(late.reminders.map((r) => r.strong)).toContain('Celular venceu terça');
    const marked = markBillPaid(s, 'cel', '2026-12-15');
    expect(upcomingBills('2026-12-17', [t], marked)).toEqual([]);
    const v = hojeView('2026-12-17', [t], marked);
    if ('error' in v) throw new Error(v.error);
    expect(v.reminders.map((r) => r.strong).join(' ')).not.toContain('Celular');
  });
});

describe('nome de quem recebe', () => {
  it('payeeKey: sem acento, caixa nem pontuação', () => {
    expect(payeeKey('  Nú Pagamentos S.A. ')).toBe('nu pagamentos');
    expect(payeeKey('NU PAGAMENTOS SA')).toBe('nu pagamentos');
    expect(payeeKey('Loja Ficticia Ltda - ME')).toBe('loja ficticia');
    expect(payeeKey('SA')).toBe('sa');
    expect(payeeKey('')).toBe('');
  });

  it('casa por palavras inteiras no nome ou no texto lido', () => {
    const b = { ...celular, payee: 'nu pagamentos' };
    expect(payeeHit(b, txn('pixOut', '2026-12-15', -100, { merchant: 'NU PAGAMENTOS S.A.' }))).toBeGreaterThan(0);
    expect(payeeHit(b, txn('pixOut', '2026-12-15', -100, { merchant: 'Outro', merchantRaw: 'Nu Pagamentos' }))).toBeGreaterThan(0);
    expect(payeeHit({ ...celular, payee: 'Operadora Sul' }, txn('pixOut', '2026-12-15', -100, { merchant: 'OPERADORA SULISTA' }))).toBe(0);
    expect(payeeHit(celular, txn('pixOut', '2026-12-15', -100, { merchant: 'NU PAGAMENTOS' }))).toBe(0);
    expect(payeeHit({ ...celular, payee: ' . ' }, txn('pixOut', '2026-12-15', -100, { merchant: 'NU' }))).toBe(0);
  });

  it('com o nome: qualquer saída de PIX/transferência/conta, sem olhar o valor, até 7 dias do vencimento', () => {
    const b = { ...celular, payee: 'Operadora Fictícia' };
    const name = { merchant: 'OPERADORA FICTICIA LTDA' };
    const [a, c, d, e, f] = matchFixedBills([
      txn('p2pOut', '2026-12-22', -99999, name),
      txn('bill', '2026-12-08', -1, name),
      txn('pixOut', '2026-12-23', -4990, name), // 8 dias
      txn('card', '2026-12-15', -4990, name),
      txn('pixOut', '2026-12-15', -4990, { merchant: 'Outra Pessoa' }), // outro nome: não é desta conta
    ], [b]);
    expect(a.fixedBillId).toBe('cel');
    expect(c.fixedBillId).toBe('cel');
    expect(d.fixedBillId).toBeUndefined();
    expect(e.fixedBillId).toBeUndefined();
    expect(f.fixedBillId).toBeUndefined();
    // conta flexível com nome: um PIX maior para outra pessoa perto do vencimento também não
    const [g] = matchFixedBills([txn('pixOut', '2026-12-14', -12000, { merchant: 'Amiga Ficticia' })], [{ ...b, flexible: true }]);
    expect(g.fixedBillId).toBeUndefined();
  });

  it('linha do extrato sem nome continua casando por tipo, valor e dia', () => {
    const [t] = matchFixedBills([txn('pixOut', '2026-12-14', -5100, { source: 'statement', budgetClass: 'unclassified' })], [{ ...celular, payee: 'Operadora' }]);
    expect(t).toMatchObject({ fixedBillId: 'cel', budgetClass: 'fixed' });
  });

  it('várias contas: vence o nome mais longo; depois, o valor mais perto', () => {
    const a = { ...celular, id: 'a', payee: 'Ficticio' };
    const b = { ...celular, id: 'b', payee: 'Banco Ficticio Cartao' };
    const [t] = matchFixedBills([txn('pixOut', '2026-12-15', -9000, { merchant: 'BANCO FICTICIO CARTAO SA' })], [a, b]);
    expect(t.fixedBillId).toBe('b');
    const c = { ...celular, id: 'c', amount: 8000, payee: 'Ficticio' };
    const [u] = matchFixedBills([txn('pixOut', '2026-12-15', -9000, { merchant: 'FICTICIO' })], [a, c]);
    expect(u.fixedBillId).toBe('c');
  });

  it('linha manual, neutra ou já ligada não muda', () => {
    const b = { ...celular, payee: 'Operadora' };
    const name = { merchant: 'Operadora' };
    const out = matchFixedBills([
      txn('pixOut', '2026-12-15', -4990, { ...name, flags: ['manual'] }),
      txn('pixOut', '2026-12-15', -4990, { ...name, budgetClass: 'ignore' }),
      txn('pixOut', '2026-12-15', -4990, { ...name, fixedBillId: 'outra', budgetClass: 'fixed' }),
    ], [b]);
    expect(out.map((t) => t.fixedBillId)).toEqual([undefined, undefined, 'outra']);
  });
});

describe('pagamento que pode ser maior', () => {
  it('"pode ser maior" não amplia o reconhecimento: sem nome, continua ±15% (rodada 2)', () => {
    const b = { ...celular, flexible: true };
    const out = matchFixedBills([
      txn('pixOut', '2026-12-15', -4300), txn('pixOut', '2026-12-15', -4200), txn('pixOut', '2026-12-15', -38214), txn('p2pOut', '2026-12-15', -38214),
    ], [b]);
    expect(out.map((t) => t.fixedBillId)).toEqual(['cel', undefined, undefined, undefined]);
    expect(amountFits(b, 4242, 4990)).toBe(true);
    expect(amountFits(b, 38214, 4990)).toBe(false);
    expect(amountFits(celular, 38214, 4990)).toBe(false);
  });

  it('regra aprendida liga o pagamento maior só a uma conta com o nome ("pode ser maior" não basta)', () => {
    const rule: Rule = { id: 'r', match: { merchant: 'Pessoa Ficticia', kind: 'pixOut' }, set: { budgetClass: 'fixed', fixedBillId: 'cel' }, createdAt: 'x' };
    const t = txn('pixOut', '2026-12-15', -38214, { merchant: 'Pessoa Ficticia' });
    expect(applyRules([t], [rule], [celular])[0].fixedBillId).toBeUndefined();
    expect(applyRules([t], [rule], [{ ...celular, flexible: true }])[0].fixedBillId).toBeUndefined();
    expect(applyRules([t], [rule], [{ ...celular, payee: 'pessoa ficticia' }])[0]).toMatchObject({ fixedBillId: 'cel', budgetClass: 'fixed' });
  });

  it('Hoje e Estatísticas contam a conta flexível igual: sem excesso no pagamento que usou o previsto; outro no ciclo conta inteiro', () => {
    const s = withBills({ ...celular, flexible: true });
    const pay = txn('pixOut', '2026-12-15', -38214, { budgetClass: 'fixed', fixedBillId: 'cel' });
    const again = txn('pixOut', '2026-12-20', -1000, { budgetClass: 'fixed', fixedBillId: 'cel' });
    const coffee = txn('card', '2026-12-16', -1500);
    const txns = [pay, coffee, again];
    const planned = plannedOf(s, '2026-12-10', txns);
    const st = statsFor({ from: '2026-12-10', to: '2026-12-31' }, txns, 66272, planned, s);
    expect(st.total).toBe(2500); // café + o segundo pagamento (o previsto já estava usado)
    expect(st.byCategory.find((c) => c.category === 'Contas fixas')?.spent).toBe(1000); // só o segundo, como excesso
    const left = plannedLeft(planned, txns, '2026-12-10', '2026-12-18', flexibleIds(s));
    expect(statsFor({ from: '2026-12-18', to: '2026-12-31' }, txns, 1000, left, s).total).toBe(1000);
    expect(dayStatus('2026-12-31', [pay, coffee], s).remaining).toBe(dayStatus('2026-12-31', [coffee], s).remaining);
    expect(dayStatus('2026-12-31', [coffee], s).remaining - dayStatus('2026-12-31', txns, s).remaining).toBe(1000);
  });
});

describe('já paga e começo da conta', () => {
  it('markBillPaid não repete a marca; marca de conta encerrada ou removida não vale', () => {
    const s = markBillPaid(markBillPaid(withBills(celular), 'cel', '2026-12-15'), 'cel', '2026-12-15');
    expect(s.paidMarks).toEqual([{ billId: 'cel', due: '2026-12-15' }]);
    const other = markBillPaid(withBills(celular), 'cel', '2026-11-15');
    expect(upcomingBills('2026-12-17', [], other).map((u) => u.bill.id)).toEqual(['cel']);
    const gone = { ...s, bills: s.bills.filter((b) => b.id !== 'cel') };
    expect(upcomingBills('2026-12-17', [], gone)).toEqual([]);
  });

  it('updateBill guarda e limpa o nome de quem recebe e o "pode ser maior"', () => {
    let s = updateBill(withBills(celular), 'cel', { payee: '  Operadora  ', flexible: true });
    expect(s.bills.find((b) => b.id === 'cel')).toMatchObject({ payee: 'Operadora', flexible: true });
    s = updateBill(s, 'cel', { payee: '', flexible: false });
    const b = s.bills.find((x) => x.id === 'cel')!;
    expect('payee' in b).toBe(false);
    expect('flexible' in b).toBe(false);
  });

  it('moveBillStart: a conta passa a começar no próximo ciclo, com os mesmos valores', () => {
    const fresh: FixedBill = { ...celular, id: 'novo', fromCycle: '2026-12-04' };
    const moved = moveBillStart(withBills(fresh), 'novo', '2027-01-04').bills.find((b) => b.id === 'novo')!;
    expect(moved).toMatchObject({ fromCycle: '2027-01-04', amount: 4990 });
    expect(moved.history).toBeUndefined();
    const hist: FixedBill = { ...fresh, amount: 6000, history: [{ fromCycle: '2026-12-04', amount: 4990 }, { fromCycle: '2027-01-04', amount: 6000 }] };
    const m2 = moveBillStart(withBills(hist), 'novo', '2027-01-04').bills.find((b) => b.id === 'novo')!;
    expect(m2).toMatchObject({ fromCycle: '2027-01-04', amount: 6000 });
    expect(m2.history).toBeUndefined();
    const hist3: FixedBill = { ...fresh, amount: 7000, history: [{ fromCycle: '2026-12-04', amount: 4990 }, { fromCycle: '2027-02-04', amount: 7000 }] };
    const m3 = moveBillStart(withBills(hist3), 'novo', '2027-01-04').bills.find((b) => b.id === 'novo')!;
    expect(m3.history).toEqual([{ fromCycle: '2027-01-04', amount: 4990 }, { fromCycle: '2027-02-04', amount: 7000 }]);
    expect(upcomingBills('2026-12-14', [], withBills(m3))).toEqual([]);
  });
});

describe('comprovante: vínculo automático na folha', () => {
  const s = withBills(cartao, celular);

  it('a escolha da folha vence o vínculo automático; "nenhuma" devolve a classe sugerida', () => {
    const d = nuDraft('2027-01-08');
    const form = initialForm(d, d.at!, []);
    const ctx = { bills: s.bills, now: d.at };
    expect(buildEntry(d, { ...form, fixedBillId: 'cel' }, [], ctx).txn).toMatchObject({ fixedBillId: 'cel', budgetClass: 'fixed', flags: ['manual'] });
    const none = buildEntry(d, { ...form, fixedBillId: null }, [], ctx).txn!;
    expect(none.fixedBillId).toBeUndefined();
    expect(none.budgetClass).toBe('variable');
    expect(none.flags).toContain('manual');
    const variable = buildEntry(d, { ...form, budgetClass: 'variable' }, [], ctx).txn!;
    expect(variable.fixedBillId).toBeUndefined();
  });

  it('o vínculo sobrevive à união com a linha do extrato do mesmo PIX', () => {
    const t = saveReceipt(nuDraft('2027-01-08'), s);
    const row = txn('pixOut', '2027-01-08', -38214, { id: 'pix|abc', source: 'statement', budgetClass: 'variable', brlSource: undefined });
    const out = attachEntry([row], t, [{ from: '2027-01-01', to: '2027-01-31' }]);
    const merged = out.txns.find((x) => x.id === 'pix|abc')!;
    expect(out.mergedInto).toBe('pix|abc');
    expect(merged).toMatchObject({ fixedBillId: 'cartao', budgetClass: 'fixed' });
  });
});
