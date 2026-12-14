import { describe, it, expect } from 'vitest';
import { applyRules, ruleFromCorrection } from '../src/core/rules';
import type { Txn } from '../src/core/model';
import type { FixedBill } from '../src/core/settings';

const NOW = '2026-12-13T10:00';

let n = 0;
const card = (merchant: string, category: string | undefined, over: Partial<Txn> = {}): Txn => ({
  id: `c${n++}`, source: 'statement', kind: 'card', at: '2026-11-05T12:00', amount: -3000, currency: 'BRL', brl: -3000,
  merchantRaw: merchant.toUpperCase(), merchant, category, budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved', ...over,
});

describe('regras aprendidas', () => {
  it('correção de Uber Eats reclassifica as passadas, menos a editada à mão', () => {
    const before = card('Uber Eats', 'Delivery');
    const after = { ...before, category: 'Comida fora', flags: ['manual'] };
    const rule = ruleFromCorrection(before, after, NOW)!;
    expect(rule.createdAt).toBe(NOW);
    expect(rule.match).toEqual({ merchant: 'Uber Eats' });
    expect(rule.set).toEqual({ category: 'Comida fora' });

    const a = card('Uber Eats', 'Delivery');
    const b = card('Uber Eats', 'Delivery', { at: '2026-10-05T12:00' });
    const kept = card('Uber Eats', 'Delivery', { flags: ['manual'] });
    const other = card('Uber', 'Transporte');
    const out = applyRules([a, b, kept, other], [rule]);
    expect(out.map((t) => t.category)).toEqual(['Comida fora', 'Comida fora', 'Delivery', 'Transporte']);
    expect(a.category).toBe('Delivery'); // entrada não é mutada
  });

  it('regra que muda budgetClass não toca linhas neutras', () => {
    const rule = ruleFromCorrection(card('Loja X', undefined), { ...card('Loja X', undefined), budgetClass: 'savings' }, NOW)!;
    expect(rule.match).toEqual({ merchant: 'Loja X', kind: 'card' });
    expect(rule.set).toEqual({ budgetClass: 'savings' });
    const neutral = card('Loja X', undefined, { budgetClass: 'ignore' });
    const normal = card('Loja X', undefined);
    const out = applyRules([neutral, normal], [rule]);
    expect(out.map((t) => t.budgetClass)).toEqual(['ignore', 'savings']);
  });

  it('kind, valor e dia restringem a regra', () => {
    const rule = { id: 'r', match: { kind: 'pixOut' as const, amountAround: 5000, dayAround: 15 }, set: { category: 'Outros' }, createdAt: '2026-12-01T00:00' };
    const hit = card('', undefined, { kind: 'pixOut', amount: -5200, brl: -5200, at: '2026-11-16T10:00' });
    const wrongDay = card('', undefined, { kind: 'pixOut', amount: -5200, brl: -5200, at: '2026-11-28T10:00' });
    const wrongAmount = card('', undefined, { kind: 'pixOut', amount: -9000, brl: -9000, at: '2026-11-15T10:00' });
    const wrongKind = card('', undefined, { kind: 'card', amount: -5000, brl: -5000, at: '2026-11-15T10:00' });
    const out = applyRules([hit, wrongDay, wrongAmount, wrongKind], [rule]);
    expect(out.map((t) => t.category)).toEqual(['Outros', undefined, undefined, undefined]);
  });

  it('regra com budgetClass exige o mesmo kind e não toca renda nem estorno do mesmo estabelecimento', () => {
    const rule = ruleFromCorrection(card('Loja X', undefined), { ...card('Loja X', undefined), budgetClass: 'savings' }, NOW)!;
    const reversal = card('Loja X', undefined, { kind: 'cardReversal', amount: 3000, brl: 3000, budgetClass: 'variable' });
    const income = card('Loja X', undefined, { kind: 'card', amount: 3000, brl: 3000, budgetClass: 'income' });
    const out = applyRules([reversal, income], [rule]);
    expect(out.map((t) => t.budgetClass)).toEqual(['variable', 'income']);
  });

  it('regra com fixedBillId respeita ±15% do valor da conta', () => {
    const bill: FixedBill = { id: 'b', name: 'Conta', amount: 10000, dueDay: 10, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' };
    const before = card('Padaria Sol', undefined, { kind: 'pixOut', amount: -10000, brl: -10000 });
    const rule = ruleFromCorrection(before, { ...before, fixedBillId: 'b', budgetClass: 'fixed' }, NOW)!;
    expect(rule.match.kind).toBe('pixOut');
    const near = card('Padaria Sol', undefined, { kind: 'pixOut', amount: -11500, brl: -11500 });
    const far = card('Padaria Sol', undefined, { kind: 'pixOut', amount: -11501, brl: -11501 });
    const out = applyRules([near, far], [rule], [bill]);
    expect(out.map((t) => t.fixedBillId)).toEqual(['b', undefined]);
    expect(applyRules([near], [rule])[0].fixedBillId).toBeUndefined(); // conta desconhecida
  });

  it('correção sem estabelecimento ou sem mudança não gera regra', () => {
    const nameless = card('', undefined, { kind: 'pixOut', merchantRaw: undefined, merchant: undefined });
    expect(ruleFromCorrection(nameless, { ...nameless, category: 'Outros' }, NOW)).toBeNull();
    const t = card('Loja X', 'Outros');
    expect(ruleFromCorrection(t, { ...t }, NOW)).toBeNull();
  });
});

describe('regras escritas à mão', () => {
  const bill: FixedBill = { id: 'b', name: 'Conta', amount: 10000, dueDay: 10, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' };
  it('regra com budgetClass e sem kind não casa com nada', () => {
    const rule = { id: 'r', match: { merchant: 'Loja X' }, set: { budgetClass: 'savings' as const }, createdAt: NOW };
    expect(applyRules([card('Loja X', undefined)], [rule])[0].budgetClass).toBe('variable');
  });
  it('vínculo que falha não muda budgetClass, mas a categoria vale', () => {
    const rule = { id: 'r', match: { merchant: 'Loja X', kind: 'pixOut' as const }, set: { category: 'Outros', budgetClass: 'fixed' as const, fixedBillId: 'b' }, createdAt: NOW };
    const far = card('Loja X', undefined, { kind: 'pixOut', amount: -20000, brl: -20000 });
    const ok = card('Loja X', undefined, { kind: 'pixOut', amount: -10000, brl: -10000 });
    const [a, b] = applyRules([far, ok, ok], [rule], [bill]);
    expect(a).toMatchObject({ budgetClass: 'variable', category: 'Outros' });
    expect(a.fixedBillId).toBeUndefined();
    expect(b).toMatchObject({ budgetClass: 'fixed', fixedBillId: 'b' });
    expect(applyRules([ok], [rule], [{ ...bill, aggregate: true }])[0].budgetClass).toBe('variable');
  });
});
