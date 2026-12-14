import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { readXlsx } from '../src/core/xlsx';
import { parseStatement } from '../src/core/statement';
import { classifyStatement } from '../src/core/classify';
import { detectNuances } from '../src/core/alerts';
import { estimateBrl } from '../src/core/fx';
import { spentVariable, cycles, cycleOf, dayStatus, plannedOf } from '../src/core/budget';
import { defaultSettings } from '../src/core/settings';
import { statsFor, statsParts } from '../src/core/stats';
import type { Txn } from '../src/core/model';

const SET = defaultSettings();
const RATE = 171.88;
const range = { from: '2026-11-10', to: '2026-12-09' };
const BUDGET = 66272;
const load = () => {
  const sheets = readXlsx(new Uint8Array(readFileSync(new URL('./fixtures/statement-2026-11.xlsx', import.meta.url))));
  return detectNuances(classifyStatement(parseStatement(sheets))).map((t): Txn =>
    t.currency === 'CLP' ? { ...t, brl: estimateBrl(t.amount, RATE), brlSource: 'estimate', rate: RATE } : t);
};
const txns = load();
const inRange = txns.filter((t) => t.at.slice(0, 10) >= range.from && t.at.slice(0, 10) <= range.to);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('statsFor (ciclo 10/11–09/12, fixture de novembro)', () => {
  const s = statsFor(range, txns, BUDGET, {}, SET);

  it('total bate com spentVariable e com a soma dos dias', () => {
    expect(s.total).toBe(spentVariable(txns, range.from, range.to, {}));
    expect(sum(s.byDay.map((d) => d.spent))).toBe(s.total);
    expect(s.byDay).toHaveLength(30);
    expect(s.byDay[0].day).toBe('2026-11-10');
    expect(s.byDay.at(-1)!.day).toBe('2026-12-09');
  });

  it('valores conhecidos (taxa fixa 171,88)', () => {
    expect(s.byDay.find((d) => d.day === '2026-11-27')!.spent).toBe(
      -estimateBrl(2817600, RATE) - estimateBrl(-2888040, RATE) - estimateBrl(-2510122, RATE));
    expect(s.total).toBe(sum(inRange.filter((t) => t.budgetClass === 'variable').map((t) => -t.brl!)));
  });

  it('cumulativo: acumula o gasto e o ideal termina no orçamento', () => {
    expect(s.cumulative).toHaveLength(30);
    expect(s.cumulative.at(-1)!.ideal).toBe(BUDGET);
    expect(s.cumulative.at(-1)!.spent).toBe(s.total);
    expect(s.cumulative[0].ideal).toBe(Math.round(BUDGET / 30));
    for (let i = 1; i < 30; i++) {
      expect(s.cumulative[i].ideal).toBeGreaterThanOrEqual(s.cumulative[i - 1].ideal);
      expect(s.cumulative[i].spent - s.cumulative[i - 1].spent).toBe(s.byDay[i].spent);
    }
  });

  it('byCategory em ordem decrescente e soma o total', () => {
    const v = s.byCategory.map((c) => c.spent);
    expect(v).toEqual([...v].sort((a, b) => b - a));
    expect(sum(v)).toBe(s.total);
    expect(s.byCategory[0].category).toBe('Compras online');
    expect(s.byCategory.find((c) => c.category === 'Mercado')!.spent).toBe(
      -estimateBrl(-224475, RATE) - estimateBrl(-430500, RATE));
  });

  it('estorno desconta da categoria do estabelecimento original', () => {
    expect(s.byCategory.find((c) => c.category === 'Sem categoria')!.spent).toBe(
      -estimateBrl(2817600, RATE) - estimateBrl(-2888040, RATE) + -estimateBrl(-102500, RATE));
  });

  it('topMerchants decrescente com contagem', () => {
    const top = s.topMerchants;
    expect(top.map((m) => m.spent)).toEqual([...top.map((m) => m.spent)].sort((a, b) => b - a));
    expect(top[0]).toEqual({ merchant: 'Temu', spent: -estimateBrl(-4060742, RATE), count: 1 });
    expect(top.find((m) => m.merchant === 'Santa Isabel')).toMatchObject({ count: 2 });
  });

  it('média por dia, dia de pico', () => {
    expect(s.avgPerDay).toBe(Math.round(s.total / 30));
    expect(s.maxDay).toEqual({ day: '2026-11-22', spent: -estimateBrl(-4060742, RATE) });
  });

  it('taxas (feeMinor convertidas) e renda', () => {
    const fees = inRange.filter((t) => t.kind === 'card' && t.currency === 'CLP').reduce((a, t) => a + estimateBrl(-t.feeMinor!, RATE), 0);
    expect(s.feesBrl).toBeGreaterThan(0);
    expect(Math.abs(s.feesBrl - fees)).toBeLessThanOrEqual(inRange.length);
    expect(s.income.salary).toBe(180000);
    expect(s.income.extra).toBe(0);
    expect(s.income.yield).toBe(sum(inRange.filter((t) => t.kind === 'yield').map((t) => t.brl!)));
    expect(s.income.yield).toBeGreaterThan(0);
  });
});

describe('statsFor (bordas)', () => {
  const base = { source: 'statement', currency: 'BRL', status: 'approved', linkedIds: [] as string[], flags: [] as string[] } as const;
  const card = (id: string, day: string, minor: number, category = 'Mercado'): Txn =>
    ({ ...base, id, kind: 'card', at: `${day}T12:00`, amount: -minor, brl: -minor, budgetClass: 'variable', merchant: 'Loja', category });
  const fixed = (id: string, day: string, minor: number): Txn =>
    ({ ...base, id, kind: 'pixOut', at: `${day}T12:00`, amount: -minor, brl: -minor, budgetClass: 'fixed', fixedBillId: 'luz' });

  it('excesso de conta fixa entra no gasto como "Contas fixas"; previsto não', () => {
    const r = { from: '2026-12-10', to: '2026-12-12' };
    const s = statsFor(r, [card('a', '2026-12-10', 1000), fixed('f', '2026-12-11', 15000)], 30000, { luz: 12000 }, SET);
    expect(s.total).toBe(4000);
    expect(s.byDay.map((d) => d.spent)).toEqual([1000, 3000, 0]);
    expect(s.byCategory).toEqual([{ category: 'Contas fixas', spent: 3000 }, { category: 'Mercado', spent: 1000 }]);
    expect(s.cumulative.map((d) => d.ideal)).toEqual([10000, 20000, 30000]);
  });

  it('intervalo sem gastos: zeros e sem quebrar', () => {
    const s = statsFor({ from: '2026-12-10', to: '2026-12-10' }, [], 1000, {}, SET);
    expect(s).toMatchObject({ total: 0, avgPerDay: 0, feesBrl: 0, maxDay: { day: '2026-12-10', spent: 0 }, income: { salary: 0, extra: 0, yield: 0 } });
    expect(s.byCategory).toEqual([]);
    expect(s.topMerchants).toEqual([]);
  });

  it('ignora lançamentos fora do intervalo e entradas "ignore"', () => {
    const swap: Txn = { ...base, id: 'x', kind: 'exchange', at: '2026-12-10T10:00', amount: 50000, brl: 50000, budgetClass: 'ignore' };
    const s = statsFor({ from: '2026-12-10', to: '2026-12-10' }, [swap, card('o', '2026-12-09', 999)], 1000, {}, SET);
    expect(s.total).toBe(0);
    expect(s.income).toEqual({ salary: 0, extra: 0, yield: 0 });
  });

  const pix = (id: string, day: string, minor: number): Txn =>
    ({ ...base, id, kind: 'incomePix', at: `${day}T09:00`, amount: minor, brl: minor, budgetClass: 'income' });

  it('salário é só o PIX que abriu o ciclo; o resto é receita extra', () => {
    const a = statsFor({ from: '2026-12-10', to: '2027-01-09' }, [pix('s', '2026-12-10', 180000), pix('e', '2026-12-20', 500000)], 66272, {}, SET);
    expect(a.income).toMatchObject({ salary: 180000, extra: 500000 });
    const b = statsFor({ from: '2026-03-10', to: '2026-04-20' }, [pix('x', '2026-04-09', 186452), pix('y', '2026-04-10', 180000)], 66272, {}, SET);
    expect(b.income).toMatchObject({ salary: 180000, extra: 186452 });
  });

  it('intervalo invertido devolve vazio sem lançar', () => {
    const s = statsFor({ from: '2026-12-10', to: '2026-12-01' }, [card('a', '2026-12-05', 100)], 1000, {}, SET);
    expect(s).toMatchObject({ total: 0, byDay: [], byCategory: [], topMerchants: [] });
  });

  it('topMerchants descarta saldo zero e respeita limit', () => {
    const r = { from: '2026-12-10', to: '2026-12-10' };
    const mk = (id: string, m: string, v: number): Txn => ({ ...card(id, '2026-12-10', v), merchant: m });
    const t = [mk('1', 'A', 500), mk('2', 'B', 300), mk('3', 'C', 100), { ...mk('4', 'A', -500), kind: 'card' as const }];
    expect(statsFor(r, t, 1000, {}, SET).topMerchants.map((m) => m.merchant)).toEqual(['B', 'C']);
    expect(statsFor(r, t, 1000, {}, SET, 1).topMerchants).toHaveLength(1);
  });

  it('taxas exatas: compra com taxa + estorno com taxa; pré-regime não paga taxa', () => {
    const clp = (id: string, day: string, amount: number, o: Partial<Txn>): Txn =>
      ({ ...base, id, kind: 'card', currency: 'CLP', at: `${day}T12:00`, amount, brl: amount / 100, budgetClass: 'variable', merchant: 'L', ...o });
    const buy = clp('b', '2026-12-10', -10250, { feeMinor: -250, brl: -1025 });
    const rev = clp('r', '2026-12-11', 10250, { kind: 'cardReversal', feeMinor: 250, brl: 1025, linkedIds: ['b'] });
    const r = { from: '2026-12-10', to: '2026-12-12' };
    expect(statsFor(r, [buy], 5000, {}, SET).feesBrl).toBe(25);
    expect(statsFor(r, [buy, rev], 5000, {}, SET).feesBrl).toBe(0);
    const old = clp('o', '2026-08-10', -10250, { feeMinor: 0, brl: -1025 });
    expect(statsFor({ from: '2026-08-10', to: '2026-08-10' }, [old], 5000, {}, SET).feesBrl).toBe(0);
  });

  it('statsParts no ciclo real: soma = total, por categoria = byCategory', () => {
    const cyc = cycleOf('2026-11-30', cycles(txns, SET, '2026-11-30'))!;
    const r = { from: cyc.start, to: '2026-11-30' };
    const planned = plannedOf(SET, cyc.start, txns);
    const s = statsFor(r, txns, cyc.budget, planned, SET);
    const parts = statsParts(r, txns, planned, SET);
    expect(sum(parts.map((p) => p.spent))).toBe(s.total);
    for (const c of s.byCategory) expect(sum(parts.filter((p) => p.category === c.category).map((p) => p.spent))).toBe(c.spent);
  });

  it('bate com dayStatus no ciclo real (total e byDay)', () => {
    const lastDay = '2026-11-30';
    const cyc = cycleOf(lastDay, cycles(txns, SET, lastDay))!;
    const st = dayStatus(lastDay, txns, SET);
    const s = statsFor({ from: cyc.start, to: lastDay }, txns, cyc.budget, plannedOf(SET, cyc.start, txns), SET);
    expect(s.total).toBe(cyc.budget - st.remaining);
    expect(Object.fromEntries(s.byDay.filter((d) => d.spent !== 0).map((d) => [d.day, d.spent]))).toEqual(st.spentByDay);
  });
});
