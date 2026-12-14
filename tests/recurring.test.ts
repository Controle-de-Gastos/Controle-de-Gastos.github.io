import { describe, it, expect } from 'vitest';
import { matchFixedBills, suggestions, upcomingBills } from '../src/core/recurring';
import { applyCycleRule, cycles } from '../src/core/budget';
import { defaultSettings, settingsForCycle, type FixedBill, type Settings } from '../src/core/settings';
import type { Txn, Kind } from '../src/core/model';
import type { Rule } from '../src/core/rules';

let n = 0;
const txn = (kind: Kind, day: string, minor: number, over: Partial<Txn> = {}): Txn => ({
  id: `t${n++}`, source: 'statement', kind, at: `${day}T10:00`, amount: minor, currency: 'BRL', brl: minor,
  budgetClass: minor > 0 ? 'income' : 'variable', linkedIds: [], flags: [], status: 'approved', ...over,
});
const celular: FixedBill = { id: 'cel', name: 'Celular', amount: 4990, dueDay: 15, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' };
const withBill = (): Settings => { const s = defaultSettings(); return { ...s, bills: [...s.bills, celular] }; };
const salary = (day: string, minor = 180000) => txn('incomePix', day, minor);

describe('contas fixas', () => {
  it('pixOut de 54,90 no dia 14 liga à conta e sugere novo valor', () => {
    const t = txn('pixOut', '2026-12-14', -5490);
    const [linked] = matchFixedBills([t], [celular]);
    expect(linked).toMatchObject({ fixedBillId: 'cel', budgetClass: 'fixed' });
    expect(t.fixedBillId).toBeUndefined();
    const s = suggestions([t], withBill(), []);
    expect(s).toContainEqual({ type: 'billAmountChanged', billId: 'cel', amount: 5490 });
  });

  it('pixOut de 59,90 no dia 14 não liga, mas sugere novo valor', () => {
    const t = txn('pixOut', '2026-12-14', -5990);
    const [out] = matchFixedBills([t], [celular]);
    expect(out.fixedBillId).toBeUndefined();
    expect(suggestions([t], withBill(), [])).toContainEqual({ type: 'billAmountChanged', billId: 'cel', amount: 5990 });
  });

  it('valor igual ao previsto não gera sugestão; kind, dia, manual e neutras não ligam', () => {
    const ok = txn('pixOut', '2026-12-15', -4990);
    expect(suggestions([ok], withBill(), []).filter((x) => x.type === 'billAmountChanged')).toEqual([]);
    const wrongKind = txn('p2pOut', '2026-12-15', -4990);
    const wrongDay = txn('pixOut', '2026-12-25', -4990);
    const manual = txn('pixOut', '2026-12-15', -4990, { flags: ['manual'] });
    const neutral = txn('pixOut', '2026-12-15', -4990, { budgetClass: 'ignore' });
    const out = matchFixedBills([wrongKind, wrongDay, manual, neutral], [celular]);
    expect(out.map((t) => t.fixedBillId)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('upcomingBills lista Celular dia 15 não paga; paga some do aberto', () => {
    const s = withBill();
    const cel = (today: string, t: Txn[] = []) => upcomingBills(today, t, s).filter((u) => u.bill.id === 'cel');
    expect(cel('2026-12-13')).toEqual([{ bill: celular, dueDate: '2026-12-15', paid: false }]);
    const paid = txn('pixOut', '2026-12-12', -4990, { fixedBillId: 'cel', budgetClass: 'fixed' });
    expect(cel('2026-12-13', [paid])[0].paid).toBe(true);
    expect(cel('2026-12-11')).toEqual([]); // vence em 4 dias
  });
});

describe('sugestões', () => {
  it('três ciclos com p2pOut de ~450 por volta do dia 16 viram newFixedBill', () => {
    const s = defaultSettings();
    const a = txn('p2pOut', '2026-10-15', -45000);
    const b = txn('p2pOut', '2026-11-16', -43500);
    const c = txn('p2pOut', '2026-12-17', -46000);
    const txns = [salary('2026-10-10'), salary('2026-11-10'), salary('2026-12-10'), a, b, c];
    const cs = cycles(txns, s, '2026-12-20');
    const sug = suggestions(txns, s, cs);
    expect(sug).toContainEqual({ type: 'newFixedBill', kind: 'p2pOut', amount: 45000, dueDay: 16, txnIds: [a.id, b.id, c.id] });
  });

  it('cluster já respondido com uma regra de classe ("Variável") não volta como conta fixa', () => {
    const s = defaultSettings();
    const a = txn('p2pOut', '2026-10-15', -45000);
    const b = txn('p2pOut', '2026-11-16', -43500);
    const c = txn('p2pOut', '2026-12-17', -46000);
    const txns = [salary('2026-10-10'), salary('2026-11-10'), salary('2026-12-10'), a, b, c];
    const cs = cycles(txns, s, '2026-12-20');
    const classRule: Rule = { id: 'r1', match: { kind: 'p2pOut', amountAround: 45000, dayAround: 16 }, set: { budgetClass: 'variable' }, createdAt: 'x' };
    expect(suggestions(txns, s, cs, [classRule]).filter((x) => x.type === 'newFixedBill')).toEqual([]);
    // regra de outro tipo de saída, ou só de categoria, não cobre o cluster
    const otherKind: Rule = { ...classRule, id: 'r2', match: { ...classRule.match, kind: 'pixOut' } };
    const catOnly: Rule = { id: 'r3', match: { merchant: 'X' }, set: { category: 'Lazer' }, createdAt: 'x' };
    expect(suggestions(txns, s, cs, [otherKind, catOnly]).filter((x) => x.type === 'newFixedBill')).toHaveLength(1);
  });

  it('só dois ciclos não bastam', () => {
    const s = defaultSettings();
    const txns = [salary('2026-11-10'), salary('2026-12-10'), txn('p2pOut', '2026-11-16', -45000), txn('p2pOut', '2026-12-16', -45000)];
    expect(suggestions(txns, s, cycles(txns, s, '2026-12-20')).filter((x) => x.type === 'newFixedBill')).toEqual([]);
  });

  it('PIX de 1.950 como único candidato na janela vira salaryChanged', () => {
    const s = defaultSettings();
    const txns = [salary('2026-12-10', 195000)];
    expect(suggestions(txns, s, cycles(txns, s, '2026-12-13'))).toContainEqual({ type: 'salaryChanged', amount: 195000, cycle: '2026-12-10' });
  });

  it('PIX de 1.864,52 no dia 9 com o salário exato de 1.800 no dia 10 não é mudança', () => {
    const s = defaultSettings();
    const txns = [salary('2026-04-09', 186452), salary('2026-04-10', 180000)];
    expect(suggestions(txns, s, cycles(txns, s, '2026-04-20')).filter((x) => x.type === 'salaryChanged')).toEqual([]);
  });

  it('PIX alto depois da abertura do ciclo não é mudança de salário', () => {
    const s = defaultSettings();
    const txns = [salary('2026-12-10'), salary('2026-12-20', 250000)];
    expect(suggestions(txns, s, cycles(txns, s, '2026-12-25')).filter((x) => x.type === 'salaryChanged')).toEqual([]);
  });

  it('ciclo sempre no dia 1: o salário diferente na janela ainda vira salaryChanged, no ciclo em que caiu', () => {
    const s = applyCycleRule(defaultSettings(), { mode: 'fixed', day: 1 }, '0000-01-01');
    const txns = [salary('2026-11-08'), salary('2026-12-09', 195000), salary('2026-12-20', 250000)];
    const cs = cycles(txns, s, '2026-12-25');
    expect(cs.map((c) => c.start)).toEqual(['2026-11-01', '2026-12-01']);
    expect(suggestions(txns, s, cs).filter((x) => x.type === 'salaryChanged')).toEqual([{ type: 'salaryChanged', amount: 195000, cycle: '2026-12-01' }]);
  });

  it('groupCategory agrupa sem categoria pelo estabelecimento normalizado', () => {
    const s = defaultSettings();
    const mk = (raw: string, over: Partial<Txn> = {}) => txn('card', '2026-12-05', -2000, { merchantRaw: raw, merchant: raw, budgetClass: 'variable', ...over });
    const a = mk('Padaria Sol 12'); const b = mk('PADARIA SOL 34'); const lone = mk('Loja Unica');
    const manual = mk('Padaria Sol 99', { flags: ['manual'] });
    const withCat = mk('Padaria Sol 5', { category: 'Mercado' });
    const sug = suggestions([a, b, lone, manual, withCat], s, []).filter((x) => x.type === 'groupCategory');
    expect(sug).toEqual([{ type: 'groupCategory', merchant: 'Padaria Sol', category: 'Outros', txnIds: [a.id, b.id] }]);
  });

  it('PIX de abertura nas bordas da janela (4 e 12) vale; dias 3 e 13 não', () => {
    const s = defaultSettings();
    const run = (day: string) => { const txns = [salary(day, 195000)]; return suggestions(txns, s, cycles(txns, s, '2026-12-20')).filter((x) => x.type === 'salaryChanged'); };
    expect(run('2026-12-04')).toHaveLength(1);
    expect(run('2026-12-12')).toHaveLength(1);
    expect(run('2026-12-03')).toEqual([]);
    expect(run('2026-12-13')).toEqual([]);
  });
});

describe('limites', () => {
  const amountsFor = (minor: number) => suggestions([txn('pixOut', '2026-12-15', -minor)], withBill(), []).filter((x) => x.type === 'billAmountChanged');
  it('borda de ±15% ao ligar', () => {
    const link = (m: number) => matchFixedBills([txn('pixOut', '2026-12-15', -m)], [celular])[0].fixedBillId;
    expect(link(5738)).toBe('cel');
    expect(link(5739)).toBeUndefined();
    expect(link(4242)).toBe('cel');
    expect(link(4241)).toBeUndefined();
  });
  it('limites de 0,5x e 2x para sugerir novo valor', () => {
    expect(amountsFor(2495)).toHaveLength(1);
    expect(amountsFor(2494)).toHaveLength(0);
    expect(amountsFor(9980)).toHaveLength(1);
    expect(amountsFor(9981)).toHaveLength(0);
  });
  it('conta variável não gera billAmountChanged; savings e saídas antigas não contam', () => {
    const s = defaultSettings();
    const v = { ...s, bills: [...s.bills, { ...celular, variable: true }] };
    expect(suggestions([txn('pixOut', '2026-12-15', -5990)], v, []).filter((x) => x.type === 'billAmountChanged')).toEqual([]);
    const sav = txn('pixOut', '2026-12-15', -5990, { budgetClass: 'savings' });
    expect(suggestions([sav], withBill(), []).filter((x) => x.type === 'billAmountChanged')).toEqual([]);
    const txns = [salary('2026-10-10'), salary('2026-11-10'), salary('2026-12-10'), txn('pixOut', '2026-10-15', -5990)];
    expect(suggestions(txns, withBill(), cycles(txns, defaultSettings(), '2026-12-20')).filter((x) => x.type === 'billAmountChanged')).toEqual([]);
  });
  it('toCycle encerra a conta', () => {
    const ended = { ...celular, toCycle: '2026-10-10' };
    expect(matchFixedBills([txn('pixOut', '2026-11-10', -4990)], [ended])[0].fixedBillId).toBe('cel');
    expect(matchFixedBills([txn('pixOut', '2026-11-11', -4990)], [ended])[0].fixedBillId).toBeUndefined();
  });
  it('conta não paga aparece vencida por 7 dias e some no oitavo', () => {
    const s = withBill();
    const cel = (today: string, t: Txn[] = []) => upcomingBills(today, t, s).filter((u) => u.bill.id === 'cel');
    expect(cel('2026-12-18')).toEqual([{ bill: celular, dueDate: '2026-12-15', paid: false, overdue: true }]);
    expect(cel('2026-12-22')).toHaveLength(1);
    expect(cel('2026-12-23')).toEqual([]);
    const paid = txn('pixOut', '2026-12-16', -4990, { fixedBillId: 'cel', budgetClass: 'fixed' });
    expect(cel('2026-12-18', [paid])).toEqual([]);
  });
});

describe('conta fixa agregada (placeholder)', () => {
  it('não vira lembrete, vínculo nem sugestão de valor', () => {
    const s = defaultSettings();
    expect(upcomingBills('2026-12-08', [], s)).toEqual([]);
    expect(upcomingBills('2026-12-13', [], s)).toEqual([]);
    const t = txn('pixOut', '2026-12-10', -70000);
    expect(matchFixedBills([t], s.bills)[0].fixedBillId).toBeUndefined();
    expect(suggestions([t], s, []).filter((x) => x.type === 'billAmountChanged')).toEqual([]);
  });
  it('PIX recorrente de 700 no dia 10 por 3 ciclos ainda vira newFixedBill', () => {
    const s = defaultSettings();
    const ps = [txn('pixOut', '2026-10-10', -70000), txn('pixOut', '2026-11-10', -70000), txn('pixOut', '2026-12-10', -70000)];
    const txns = [salary('2026-10-10'), salary('2026-11-10'), salary('2026-12-10'), ...ps];
    expect(suggestions(txns, s, cycles(txns, s, '2026-12-20'))).toContainEqual({ type: 'newFixedBill', kind: 'pixOut', amount: 70000, dueDay: 10, txnIds: ps.map((t) => t.id) });
  });
  it('continua somando no fixedTotal', () => {
    expect(settingsForCycle(defaultSettings(), '2026-12-10', []).fixedTotal).toBe(77728);
  });
});
