import { describe, it, expect } from 'vitest';
import { categoryBubbles, packBubbles, periods, statsView, type Period } from '../src/ui/statsView';
import { plannedLeft } from '../src/core/budget';
import { defaultSettings, type Settings } from '../src/core/settings';
import type { Txn } from '../src/core/model';

const TODAY = '2026-12-13'; // domingo; ciclos de 10 out, 10 nov e 10 dez
let n = 0;
const base = (o: Partial<Txn>): Txn => ({
  id: `t${n++}`, source: 'statement', kind: 'card', at: '2026-12-01T12:00', amount: 0, currency: 'BRL',
  budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved', ...o,
});
const salary = (day: string) => base({ kind: 'incomePix', at: `${day}T09:00`, amount: 180000, brl: 180000, budgetClass: 'income' });
const spend = (day: string, minor: number, merchant: string, category: string, o: Partial<Txn> = {}) =>
  base({ at: `${day}T12:00`, amount: -minor, brl: -minor, merchant, category, ...o });

const TXNS: Txn[] = [
  salary('2026-10-10'), salary('2026-11-10'), salary('2026-12-10'),
  spend('2026-11-12', 10000, 'Temu', 'Compras online'),
  spend('2026-11-20', 23600, 'Temu', 'Compras online'),
  spend('2026-11-25', 5000, 'Uber Eats', 'Delivery'),
  // 1.025 CLP com 25 CLP de taxa, R$ 6,00
  spend('2026-11-22', 600, 'Uber', 'Transporte', { amount: -102500, currency: 'CLP', feeMinor: 2500, brlSource: 'estimate' }),
  spend('2026-12-10', 3000, 'Padaria', 'Mercado'),
  spend('2026-12-12', 6000, 'Mercado X', 'Mercado'),
];
const S = defaultSettings();
const find = (ps: Period[], from: string) => ps.find((p) => p.from === from)!;

describe('periods', () => {
  it('ciclos do primeiro ao atual, com rótulos', () => {
    const ps = periods('cycle', TODAY, TXNS, S);
    expect(ps.map((p) => [p.from, p.to, p.label])).toEqual([
      ['2026-10-10', '2026-11-09', 'Ciclo de 10 out a 9 nov'],
      ['2026-11-10', '2026-12-09', 'Ciclo anterior, de 10 nov a 9 dez'],
      ['2026-12-10', '2027-01-09', 'Ciclo atual, de 10 dez a 9 jan'],
    ]);
    expect(ps.every((p) => p.budget === 66272 && p.mode === 'cycle')).toBe(true);
  });

  it('semanas recortadas pelo ciclo, com o orçamento de cada uma', () => {
    const ps = periods('week', TODAY, TXNS, S);
    const [prev, cur] = ps.slice(-2);
    expect(cur).toMatchObject({ from: '2026-12-10', to: '2026-12-13', label: 'Esta semana, de 10 a 13 dez', budget: 8551, cycleStart: '2026-12-10' });
    expect(prev).toMatchObject({ from: '2026-12-07', to: '2026-12-09', label: 'Semana de 7 a 9 dez', cycleStart: '2026-11-10' });
    expect(find(ps, '2026-11-30').label).toBe('Semana de 30 nov a 6 dez');
    expect(ps[0].from).toBe('2026-10-10');
  });

  it('dias até hoje; o orçamento do dia é o da semana dividido pelos dias dela', () => {
    const ps = periods('day', TODAY, TXNS, S);
    expect(ps.slice(-3).map((p) => p.label)).toEqual(['sexta, 11 dez', 'Ontem, 12 dez', 'Hoje, 13 dez']);
    expect(ps[ps.length - 1]).toMatchObject({ from: TODAY, to: TODAY, budget: 2138 });
    expect(ps[0].from).toBe('2026-10-10');
  });
});

describe('statsView', () => {
  const cyc = periods('cycle', TODAY, TXNS, S);

  it('ciclo fechado: total, pílula "Fechou abaixo", fatos, bolhas e lugares', () => {
    const v = statsView(find(cyc, '2026-11-10'), TXNS, S, TODAY);
    expect(v.total).toBe(39200);
    expect(v.money).toEqual({ int: '392', frac: ',00' });
    expect(v.budgetLine).toBe('de R$ 662,72 no orçamento de gastos');
    expect(v.pill).toEqual({ text: 'Fechou R$ 270,72 abaixo', tone: 'ok' });
    expect(v.facts).toEqual([
      { k: 'Média por dia', v: 'R$ 13,07' },
      { k: 'Maior dia', v: '20 nov · R$ 236,00' },
      { k: 'Taxas', v: 'R$ 0,15' },
    ]);
    expect(v.bubbles.map((b) => [b.label, b.value])).toEqual([['Compras online', 'R$ 336'], ['Delivery', 'R$ 50'], ['Transporte', 'R$ 6']]);
    const [a, b] = v.bubbles;
    expect((a.r * a.r) / (b.r * b.r)).toBeCloseTo(33600 / 5000, 1); // área ∝ gasto
    expect(v.merchants.map(({ name, value, count }) => ({ name, value, count }))).toEqual([
      { name: 'Temu', value: 'R$ 336,00', count: 2 },
      { name: 'Uber Eats', value: 'R$ 50,00', count: 1 },
      { name: 'Uber', value: 'R$ 6,00', count: 1 },
    ]);
    expect(v.chart!.axis).toEqual(['10 nov', '20 nov, Temu R$ 236', '9 dez']);
    expect(v.chart!.line.startsWith('M6 110')).toBe(true);
    expect(v.chart!.ideal).toMatchObject({ x1: 6, y1: 110, x2: 264 });
    expect(v.chart!.end.x).toBeCloseTo(264, 5);
    expect(v.spends).toEqual([]);
  });

  it('ciclo fechado acima: até 10% é atenção, mais que isso é vermelho', () => {
    const over = (minor: number) => statsView(find(cyc, '2026-10-10'), [...TXNS, spend('2026-10-15', minor, 'Loja', 'Outros')], S, TODAY).pill;
    expect(over(69000)).toEqual({ text: 'Fechou R$ 27,28 acima', tone: 'warn' });
    expect(over(80000)).toEqual({ text: 'Fechou R$ 137,28 acima', tone: 'over' });
    expect(over(66272)).toEqual({ text: 'Fechou dentro do orçamento', tone: 'ok' });
  });

  it('ciclo em andamento: pílula do ritmo e curva só até hoje', () => {
    const v = statsView(find(cyc, '2026-12-10'), TXNS, S, TODAY);
    expect(v.total).toBe(9000);
    expect(v.pill).toEqual({ text: 'R$ 4,49 acima do ritmo', tone: 'warn' });
    expect(v.chart!.end.x).toBeCloseTo(6 + (258 * 4) / 31, 5);
    expect(v.chart!.ideal.x2).toBe(264);
    expect(v.facts[0]).toEqual({ k: 'Média por dia', v: 'R$ 22,50' }); // 90,00 em 4 dias
  });

  it('dia: sem curva, com os gastos do dia', () => {
    const days = periods('day', TODAY, TXNS, S);
    const v = statsView(find(days, '2026-12-12'), TXNS, S, TODAY);
    expect(v.total).toBe(6000);
    expect(v.budgetLine).toBe('de R$ 21,38 no orçamento do dia');
    expect(v.pill).toEqual({ text: 'Fechou R$ 38,62 acima', tone: 'over' });
    expect(v.chart).toBeNull();
    expect(v.spends).toEqual([{ id: expect.any(String), what: 'Mercado X', value: 'R$ 60,00' }]);
  });

  it('semana: orçamento da semana', () => {
    const v = statsView(periods('week', TODAY, TXNS, S).at(-1)!, TXNS, S, TODAY);
    expect(v.budgetLine).toBe('de R$ 85,51 no orçamento da semana');
    expect(v.total).toBe(9000);
  });
});

describe('excesso de conta fixa num período no meio do ciclo', () => {
  const s: Settings = { ...S, bills: [...S.bills, { id: 'cel', name: 'Celular', amount: 5000, dueDay: 15, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' }] };
  const pay = (day: string, minor: number) => base({ kind: 'pixOut', at: `${day}T10:00`, amount: -minor, brl: -minor, budgetClass: 'fixed', fixedBillId: 'cel' });
  const txns = [salary('2026-12-10'), pay('2026-12-11', 3000), pay('2026-12-15', 4000)];

  it('plannedLeft (core/budget) desconta o previsto já usado antes do período', () => {
    expect(plannedLeft({ cel: 5000, fixas: 77728 }, txns, '2026-12-10', '2026-12-14')).toEqual({ cel: 2000, fixas: 77728 });
    expect(plannedLeft({ cel: 5000 }, txns, '2026-12-10', '2026-12-10')).toEqual({ cel: 5000 });
    expect(plannedLeft({ cel: 5000 }, [pay('2026-12-11', 9000)], '2026-12-10', '2026-12-14')).toEqual({ cel: 0 });
  });

  it('a semana mostra o mesmo excesso que o ciclo mostra naqueles dias', () => {
    const today = '2026-12-20';
    const week = periods('week', today, txns, s).find((p) => p.from === '2026-12-14')!;
    expect(statsView(week, txns, s, today).total).toBe(2000);
    const cycle = periods('cycle', today, txns, s).at(-1)!;
    expect(statsView(cycle, txns, s, today).total).toBe(2000);
  });
});

describe('bolhas', () => {
  it('packBubbles: dentro da caixa e sem sobrepor', () => {
    const W = 300, H = 160;
    const cs = packBubbles([100, 50, 30, 10, 5, 1], W, H);
    expect(cs).toHaveLength(6);
    for (const c of cs) {
      expect(c.x - c.r).toBeGreaterThanOrEqual(0);
      expect(c.y - c.r).toBeGreaterThanOrEqual(0);
      expect(c.x + c.r).toBeLessThanOrEqual(W);
      expect(c.y + c.r).toBeLessThanOrEqual(H);
    }
    for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
      expect(Math.hypot(cs[i].x - cs[j].x, cs[i].y - cs[j].y)).toBeGreaterThanOrEqual(cs[i].r + cs[j].r);
    }
  });

  it('mais de 6 categorias: as menores viram "Outras"; nada negativo vira bolha', () => {
    const cats = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((c, i) => ({ category: c, spent: (8 - i) * 1000 }));
    const bs = categoryBubbles([...cats, { category: 'Estorno', spent: -500 }]);
    expect(bs.map((b) => b.label)).toEqual(['A', 'B', 'C', 'D', 'E', 'Outras']);
    expect(bs[5].value).toBe('R$ 60'); // 3.000 + 2.000 + 1.000
    expect(bs[5].tone).toBe('gray');
  });
});

describe('comparação com o período anterior (revisão 1)', () => {
  it('semana em andamento contra os mesmos dias da anterior (no máximo a anterior inteira)', () => {
    const txns = [...TXNS, spend('2026-11-28', 2000, 'Loja', 'Outros'), spend('2026-12-01', 5000, 'Loja', 'Outros'), spend('2026-12-05', 7000, 'Loja', 'Outros')];
    const weeks = periods('week', '2026-12-02', txns, S);
    const w = weeks.length - 1; // 30 nov a 6 dez, hoje 2 dez: 3 dias
    expect(weeks[w].from).toBe('2026-11-30');
    // anterior (23 a 29 nov): só 23, 24 e 25 contam → 50 (o dia 28 fica de fora); esta: 50
    expect(statsView(weeks[w], txns, S, '2026-12-02', weeks[w - 1]).compare).toBe('igual à semana anterior');
  });

  it('ciclo em andamento: compara os mesmos dias do começo do anterior; fechado, o anterior inteiro', () => {
    const ps = periods('cycle', TODAY, TXNS, S);
    const i = ps.findIndex((p) => p.from === '2026-12-10');
    // dez até hoje (4 dias): 30 + 60 = 90; os 4 primeiros dias de nov (10 a 13): 100
    expect(statsView(ps[i], TXNS, S, TODAY, ps[i - 1]).compare).toBe('R$ 10,00 a menos que o ciclo anterior');
    // nov inteiro: 100 + 236 + 50 + 6 = 392 (contra out inteiro: 0)
    const j = ps.findIndex((p) => p.from === '2026-11-10');
    expect(statsView(ps[j], TXNS, S, TODAY, ps[j - 1]).compare).toBe('R$ 392,00 a mais que o ciclo anterior');
  });

  it('dia e semana: texto no gênero certo; igual também', () => {
    const days = periods('day', TODAY, TXNS, S);
    const d12 = days.findIndex((p) => p.from === '2026-12-12');
    expect(statsView(days[d12], TXNS, S, TODAY, days[d12 - 1]).compare).toBe('R$ 60,00 a mais que o dia anterior');
    const weeks = periods('week', TODAY, TXNS, S);
    const w = weeks.findIndex((p) => p.from === '2026-11-23');
    expect(statsView(weeks[w], TXNS, S, TODAY, weeks[w - 1]).compare).toBe('R$ 192,00 a menos que a semana anterior');
    const same = [...TXNS, spend('2026-12-11', 3000, 'Padaria', 'Mercado')];
    const ds = periods('day', TODAY, same, S);
    const k = ds.findIndex((p) => p.from === '2026-12-11');
    expect(statsView(ds[k], same, S, TODAY, ds[k - 1]).compare).toBe('igual ao dia anterior');
  });

  it('sem período anterior com lançamentos, não mostra', () => {
    const ps = periods('cycle', TODAY, TXNS, S);
    expect(statsView(ps[0], TXNS, S, TODAY, undefined).compare).toBeNull();
    const days = periods('day', TODAY, TXNS, S);
    const before: Period = { ...days[0], from: '2026-10-09', to: '2026-10-09' }; // antes do primeiro lançamento
    expect(statsView(days[0], TXNS, S, TODAY, before).compare).toBeNull();
    const d = days.findIndex((p) => p.from === '2026-11-14'); // 13 nov sem gasto também é comparação (R$ 0)
    expect(statsView(days[d], TXNS, S, TODAY, days[d - 1]).compare).toBe('igual ao dia anterior');
  });
});

describe('saídas sem classe ao lado do total', () => {
  it('"+ N sem classe (R$ X)" quando o período tem saídas sem classe; nada quando não tem', () => {
    const pix = base({ kind: 'pixOut', at: '2026-12-11T10:00', amount: -45610, brl: -45610, budgetClass: 'unclassified' });
    const ps = periods('cycle', TODAY, [...TXNS, pix], S);
    const cur = ps[ps.length - 1];
    expect(statsView(cur, [...TXNS, pix], S, TODAY, ps[ps.length - 2]).unclassified).toBe('+ 1 sem classe (R$ 456,10)');
    expect(statsView(ps[0], [...TXNS, pix], S, TODAY).unclassified).toBeNull();
  });
});
