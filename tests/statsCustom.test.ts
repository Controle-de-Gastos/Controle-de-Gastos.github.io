import { describe, it, expect } from 'vitest';
import {
  checkRange, customBounds, isTap, customPeriod, customPeriodStats, periods, shiftRange, shortcutRange, SHORTCUTS, statsView,
} from '../src/ui/statsView';
import { applyCycleRule } from '../src/core/budget';
import { defaultSettings, type Settings } from '../src/core/settings';
import type { Txn } from '../src/core/model';
import { formatBRL } from '../src/core/money';

const TODAY = '2026-12-13'; // ciclos de 10 out, 10 nov e 10 dez
let n = 0;
const base = (o: Partial<Txn>): Txn => ({
  id: `c${n++}`, source: 'statement', kind: 'card', at: '2026-12-01T12:00', amount: 0, currency: 'BRL',
  budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved', ...o,
});
const salary = (day: string) => base({ kind: 'incomePix', at: `${day}T09:00`, amount: 180000, brl: 180000, budgetClass: 'income' });
const spend = (day: string, minor: number, merchant: string, category: string) =>
  base({ at: `${day}T12:00`, amount: -minor, brl: -minor, merchant, category });
// conta de R$ 450 paga com R$ 470 nos dois ciclos: R$ 20 de excesso em cada um
const pay = (day: string, minor: number) => base({ kind: 'pixOut', at: `${day}T10:00`, amount: -minor, brl: -minor, budgetClass: 'fixed', fixedBillId: 'alug' });

const S: Settings = { ...defaultSettings(), bills: [...defaultSettings().bills, { id: 'alug', name: 'Aluguel', amount: 45000, dueDay: 5, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' }] };
const TXNS: Txn[] = [
  spend('2026-10-15', 4000, 'Padaria', 'Mercado'),
  salary('2026-10-10'), salary('2026-11-10'), salary('2026-12-10'),
  spend('2026-11-12', 10000, 'Temu', 'Compras online'),
  spend('2026-11-20', 23600, 'Temu', 'Compras online'),
  spend('2026-11-25', 5000, 'Uber Eats', 'Delivery'),
  pay('2026-12-05', 47000),
  spend('2026-12-08', 2500, 'Padaria', 'Mercado'),
  pay('2026-12-11', 47000),
  spend('2026-12-12', 6000, 'Mercado X', 'Mercado'),
];

describe('período personalizado igual a um ciclo', () => {
  const cyc = periods('cycle', TODAY, TXNS, S).filter((c) => c.to < TODAY);
  it('há dois ciclos fechados para comparar', () => expect(cyc.length).toBe(2));
  for (const c of cyc) {
    it(`de ${c.from} a ${c.to}: mesmo total, orçamento, bolhas, lugares, fatos e curva que o modo Ciclo`, () => {
      const p = customPeriod(c.from, c.to, TODAY, TXNS, S);
      const a = statsView(c, TXNS, S, TODAY);
      const b = statsView(p, TXNS, S, TODAY);
      expect(p.budget).toBe(c.budget);
      expect(b.total).toBe(a.total);
      expect(b.bubbles).toEqual(a.bubbles);
      expect(b.merchants).toEqual(a.merchants);
      expect(b.facts).toEqual(a.facts);
      expect(b.pill).toEqual(a.pill);
      expect(b.chart).toEqual(a.chart);
    });
  }
});

describe('período personalizado que cruza a virada do ciclo', () => {
  it('o previsto da conta fixa volta a valer no ciclo novo: total = soma dos pedaços', () => {
    const all = customPeriodStats({ from: '2026-12-01', to: '2026-12-13' }, TXNS, S, TODAY);
    const a = customPeriodStats({ from: '2026-12-01', to: '2026-12-09' }, TXNS, S, TODAY);
    const b = customPeriodStats({ from: '2026-12-10', to: '2026-12-13' }, TXNS, S, TODAY);
    expect(a.total).toBe(2000 + 2500);
    expect(b.total).toBe(2000 + 6000); // não R$ 470 inteiros: o ciclo de 10 dez tem o previsto dele
    expect(all.total).toBe(a.total + b.total);
    expect(all.byDay.map((d) => d.day)).toEqual([...a.byDay, ...b.byDay].map((d) => d.day));
    expect(all.cumulative[all.cumulative.length - 1].spent).toBe(all.total);
    expect(all.byCategory).toEqual([{ category: 'Mercado', spent: 8500 }, { category: 'Contas fixas', spent: 4000 }]);
    expect(all.topMerchants).toEqual([{ merchant: 'Mercado X', spent: 6000, count: 1 }, { merchant: 'Padaria', spent: 2500, count: 1 }]);
    expect(all.maxDay).toEqual({ day: '2026-12-12', spent: 6000 });
    expect(all.avgPerDay).toBe(Math.round(all.total / 13));
  });

  it('bolhas e listas somam o mesmo nos dois ciclos', () => {
    const p = customPeriod('2026-12-01', '2026-12-13', TODAY, TXNS, S);
    const v = statsView(p, TXNS, S, TODAY);
    expect(v.total).toBe(12500);
    const fixed = v.bubbles.find((b) => b.label === 'Contas fixas')!;
    expect(fixed.detail.items.map((i) => i.minor)).toEqual([2000, 2000]);
    for (const b of v.bubbles) expect(b.detail.items.reduce((s, i) => s + i.minor, 0)).toBe(b.minor);
  });

  it('orçamento: a parte de cada ciclo pelos dias dela', () => {
    const p = customPeriod('2026-12-01', '2026-12-13', TODAY, TXNS, S);
    const cyc = periods('cycle', TODAY, TXNS, S);
    const nov = cyc[1], dez = cyc[2];
    expect(p.budget).toBe(Math.round((nov.budget * 9) / 30) + Math.round((dez.budget * 4) / 31));
    expect(p.label).toBe('1 a 13 dez · 13 dias');
    expect(statsView(p, TXNS, S, TODAY).budgetLine).toBe(`de ${formatBRL(p.budget)} no orçamento do período`);
    expect(customPeriod('2026-11-28', '2026-12-13', TODAY, TXNS, S).label).toBe('28 nov a 13 dez · 16 dias');
    expect(customPeriod('2026-12-13', '2026-12-13', TODAY, TXNS, S).label).toBe('13 dez · 1 dia');
    expect(customPeriod('2025-12-20', '2026-01-05', TODAY, TXNS, S).label).toBe('20 dez 2025 a 5 jan 2026 · 17 dias');
    expect(customPeriod('2025-11-01', '2025-11-30', TODAY, TXNS, S).label).toBe('1 a 30 nov 2025 · 30 dias');
  });

  it('funciona também com o ciclo sempre no dia 1', () => {
    const s = applyCycleRule(S, { mode: 'fixed', day: 1 }, '0000-01-01');
    const all = customPeriodStats({ from: '2026-11-25', to: '2026-12-13' }, TXNS, s, TODAY);
    const a = customPeriodStats({ from: '2026-11-25', to: '2026-11-30' }, TXNS, s, TODAY);
    const b = customPeriodStats({ from: '2026-12-01', to: '2026-12-13' }, TXNS, s, TODAY);
    expect(all.total).toBe(a.total + b.total);
    expect(b.total).toBe(2000 + 2500 + 47000 + 6000); // no ciclo de 1 dez, o segundo pagamento já não tem previsto
  });
});

describe('limites, atalhos, setas e erros', () => {
  const { min, max } = customBounds(TXNS, TODAY);
  it('do primeiro lançamento até hoje', () => {
    expect([min, max]).toEqual(['2026-10-10', TODAY]);
    expect(customBounds([], TODAY)).toEqual({ min: TODAY, max: TODAY });
  });

  it('atalhos, recortados pelos lançamentos', () => {
    expect(SHORTCUTS.map((x) => x.label)).toEqual(['Últimos 7 dias', 'Últimos 30 dias', 'Mês passado', 'Este ano']);
    expect(shortcutRange('7d', TODAY, min)).toEqual({ from: '2026-12-07', to: TODAY });
    expect(shortcutRange('30d', TODAY, min)).toEqual({ from: '2026-11-14', to: TODAY });
    expect(shortcutRange('lastMonth', TODAY, min)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(shortcutRange('year', TODAY, min)).toEqual({ from: min, to: TODAY });
    expect(shortcutRange('lastMonth', '2027-01-05', min)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(shortcutRange('lastMonth', TODAY, '2026-12-02')).toBeNull(); // nada no mês passado
  });

  it('erros em português e nunca NaN', () => {
    expect(checkRange('2026-12-10', '2026-12-01', min, max)).toEqual({ error: 'A data de "De" precisa ser antes da de "Até".', field: null });
    expect(checkRange('', '2026-12-01', min, max)).toEqual({ error: 'Escolha as duas datas.', field: 'from' });
    expect(checkRange('2026-12-01', '2026-02-31', min, max)).toEqual({ error: 'Escolha as duas datas.', field: 'to' });
    expect(checkRange('', '2026-02-31', min, max)).toEqual({ error: 'Escolha as duas datas.', field: 'both' }); // revisão 2: as duas marcadas
    expect(checkRange('2026-12-01', '2026-12-20', min, max)).toEqual({ error: 'Escolha até hoje, 13 dez.', field: 'to' });
    expect(checkRange('2026-09-01', '2026-12-01', min, max)).toEqual({ error: 'Os lançamentos começam em 10 out 2026: escolha dessa data em diante.', field: 'from' });
    expect(checkRange('2026-12-01', '2026-12-01', min, max)).toEqual({ range: { from: '2026-12-01', to: '2026-12-01' } });
  });

  it('setas: andam o mesmo número de dias, sem sair dos lançamentos nem passar de hoje', () => {
    expect(shiftRange({ from: '2026-12-01', to: '2026-12-10' }, -1, min, max)).toEqual({ from: '2026-11-21', to: '2026-11-30' });
    expect(shiftRange({ from: '2026-12-01', to: '2026-12-10' }, 1, min, max)).toEqual({ from: '2026-12-04', to: TODAY });
    expect(shiftRange({ from: '2026-10-15', to: '2026-10-24' }, -1, min, max)).toEqual({ from: min, to: '2026-10-19' });
    expect(shiftRange({ from: min, to: '2026-10-19' }, -1, min, max)).toBeNull();
    expect(shiftRange({ from: '2026-12-04', to: TODAY }, 1, min, max)).toBeNull();
  });

  it('sem comparação quando não há lançamentos antes', () => {
    const p = customPeriod(min, '2026-10-20', TODAY, TXNS, S);
    expect(statsView(p, TXNS, S, TODAY, customPeriod('2026-09-29', '2026-10-09', TODAY, TXNS, S)).compare).toBeNull();
  });
});

describe('toque fora do gráfico (revisão 3: pointerup para o iPhone)', () => {
  it('é toque se o dedo andou até 10 px; mais que isso é arrasto/rolagem', () => {
    expect(isTap({ x: 100, y: 200 }, { x: 100, y: 200 })).toBe(true);
    expect(isTap({ x: 100, y: 200 }, { x: 106, y: 208 })).toBe(true); // 10 px
    expect(isTap({ x: 100, y: 200 }, { x: 100, y: 211 })).toBe(false);
    expect(isTap({ x: 100, y: 200 }, { x: 89, y: 200 })).toBe(false);
  });
});
