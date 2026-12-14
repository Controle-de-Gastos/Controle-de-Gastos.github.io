// Estatísticas que respondem ao toque (update 5): o cursor do gráfico, dia a dia, e o que compõe cada bolha e cada
// estabelecimento. A soma da lista sempre bate com o número mostrado.
import { describe, it, expect } from 'vitest';
import { cursorDays, dragIntent, nearestDay, periods, statsView, type Period } from '../src/ui/statsView';
import { fixedExcessByTxn, plannedOf } from '../src/core/budget';
import { statsFor, statsParts } from '../src/core/stats';
import { defaultSettings, flexibleIds, type Settings } from '../src/core/settings';
import type { Txn } from '../src/core/model';

const TODAY = '2026-12-13'; // domingo
let n = 0;
const base = (o: Partial<Txn>): Txn => ({
  id: `t${n++}`, source: 'statement', kind: 'card', at: '2026-12-01T12:00', amount: 0, currency: 'BRL',
  budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved', ...o,
});
const salary = (day: string) => base({ kind: 'incomePix', at: `${day}T09:00`, amount: 180000, brl: 180000, budgetClass: 'income' });
const spend = (day: string, minor: number, merchant: string, category: string, o: Partial<Txn> = {}) =>
  base({ at: `${day}T12:00`, amount: -minor, brl: -minor, merchant, category, ...o });
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const S = defaultSettings();

const TXNS: Txn[] = [
  salary('2026-10-10'), salary('2026-11-10'), salary('2026-12-10'),
  spend('2026-11-12', 10000, 'Temu', 'Compras online'),
  spend('2026-11-20', 23600, 'Temu', 'Compras online'),
  spend('2026-11-25', 5000, 'Uber Eats', 'Delivery'),
  spend('2026-11-22', 600, 'Uber', 'Transporte', { amount: -102500, currency: 'CLP', feeMinor: 2500, brlSource: 'estimate' }),
  spend('2026-12-10', 3000, 'Padaria', 'Mercado'),
  spend('2026-12-12', 6000, 'Mercado X', 'Mercado'),
];

describe('cursor do gráfico: um ponto por dia', () => {
  const cyc = periods('cycle', TODAY, TXNS, S);
  const nov = cyc.find((p) => p.from === '2026-11-10')!;

  it('ciclo fechado: primeiro e último dia, dia sem gasto e o dia do pico, com os números de statsFor', () => {
    const v = statsView(nov, TXNS, S, TODAY);
    const ds = v.chart!.days;
    expect(ds).toHaveLength(30);
    expect(ds[0]).toMatchObject({
      day: '2026-11-10', title: 'ter, 10 nov', spent: 'nada gasto nesse dia', acc: 'acumulado R$ 0,00',
      ideal: 'ritmo ideal R$ 22,09', diff: 'R$ 22,09 abaixo do ritmo', tone: 'under',
    });
    expect(ds[0].x).toBeCloseTo(6 + 258 / 30, 5);
    expect(ds[0].y).toBe(110);
    const peak = ds[v.chart!.peakIndex!];
    expect(peak).toMatchObject({
      day: '2026-11-20', title: 'sex, 20 nov', spent: 'gastou R$ 236,00 nesse dia', acc: 'acumulado R$ 336,00',
      ideal: 'ritmo ideal R$ 243,00', diff: 'R$ 93,00 acima do ritmo', tone: 'over',
    });
    expect(peak.x).toBeCloseTo(v.chart!.peak!.x, 5);
    expect(peak.y).toBeCloseTo(v.chart!.peak!.y, 5);
    expect(peak.text).toBe('sex, 20 nov: gastou R$ 236,00 nesse dia; acumulado R$ 336,00; ritmo ideal R$ 243,00; R$ 93,00 acima do ritmo');
    const last = ds[29];
    expect(last).toMatchObject({ day: '2026-12-09', acc: 'acumulado R$ 392,00', ideal: 'ritmo ideal R$ 662,72' });
    expect(last.x).toBeCloseTo(v.chart!.end.x, 5);
    expect(last.y).toBeCloseTo(v.chart!.end.y, 5);
  });

  it('período aberto: só até hoje; o ritmo do último dia é o mesmo da pílula', () => {
    const v = statsView(cyc.at(-1)!, TXNS, S, TODAY);
    const ds = v.chart!.days;
    expect(ds.map((d) => d.day)).toEqual(['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
    expect(ds[3].diff).toBe('R$ 4,49 acima do ritmo');
    expect(v.pill.text).toBe('R$ 4,49 acima do ritmo');
  });

  it('período de 1 dia e dia com estorno (gasto negativo)', () => {
    const p: Period = { mode: 'week', from: '2026-12-07', to: '2026-12-07', cycleStart: '2026-11-10', budget: 1000, label: '' };
    const [d] = cursorDays(p, [{ day: '2026-12-07', spent: -500 }], [{ spent: -500 }]);
    expect(d).toMatchObject({ title: 'seg, 7 dez', spent: 'R$ 5,00 de volta nesse dia', acc: 'acumulado -R$ 5,00', ideal: 'ritmo ideal R$ 10,00', diff: 'R$ 15,00 abaixo do ritmo' });
    expect(d.x).toBe(264);
    expect(d.y).toBe(110); // abaixo de zero fica no chão do gráfico
    const even = cursorDays(p, [{ day: '2026-12-07', spent: 1000 }], [{ spent: 1000 }])[0];
    expect(even).toMatchObject({ diff: 'no ritmo', tone: 'even' });
  });

  it('nearestDay: o dia mais perto do dedo (em unidades do gráfico 0–270)', () => {
    const ds = statsView(nov, TXNS, S, TODAY).chart!.days;
    expect(nearestDay(ds, 0)).toBe(0);
    expect(nearestDay(ds, 270)).toBe(29);
    expect(nearestDay(ds, ds[5].x + 1)).toBe(5);
    expect(nearestDay([], 100)).toBe(-1);
  });

  it('dragIntent: mouse e caneta escolhem já; no dedo, só o movimento horizontal (o vertical é rolagem)', () => {
    expect(dragIntent('mouse', 0, 0)).toBe('pick');
    expect(dragIntent('pen', 0, 30)).toBe('pick');
    expect(dragIntent('touch', 0, 0)).toBe('wait');
    expect(dragIntent('touch', 3, -4)).toBe('wait');
    expect(dragIntent('touch', 12, 4)).toBe('pick');
    expect(dragIntent('touch', -12, 4)).toBe('pick');
    expect(dragIntent('touch', 4, 12)).toBe('scroll');
    expect(dragIntent('touch', 8, -8)).toBe('scroll'); // empate fica com a rolagem
  });

  it('modo Dia não tem gráfico', () => {
    const d = periods('day', TODAY, TXNS, S).at(-1)!;
    expect(statsView(d, TXNS, S, TODAY).chart).toBeNull();
  });
});

describe('o que compõe cada bolha e cada estabelecimento', () => {
  // contas: celular (fixa, sem folga) e internet ("pode ser maior")
  const s: Settings = {
    ...S,
    bills: [...S.bills,
      { id: 'cel', name: 'Celular', amount: 5000, dueDay: 15, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' },
      { id: 'net', name: 'Internet', amount: 10000, dueDay: 20, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01', flexible: true }],
  };
  const pay = (day: string, minor: number, bill: string) =>
    base({ kind: 'pixOut', at: `${day}T10:00`, amount: -minor, brl: -minor, budgetClass: 'fixed', fixedBillId: bill });
  const buy = spend('2026-12-11', 8000, 'Loja A', 'Roupas', { id: 'buyA' });
  const txns: Txn[] = [
    salary('2026-11-10'), salary('2026-12-10'),
    buy,
    // estorno sem estabelecimento: desconta da compra de origem (Roupas, Loja A)
    base({ id: 'revA', kind: 'cardReversal', at: '2026-12-12T09:00', amount: 3000, brl: 3000, linkedIds: ['buyA'] }),
    spend('2026-12-11', 4000, 'Padaria', 'Mercado'),
    spend('2026-12-12', 6000, 'Mercado X', 'Mercado'),
    spend('2026-12-12', 900, 'Bar', 'Lazer'),
    spend('2026-12-12', 700, 'Farmácia', 'Saúde'),
    spend('2026-12-12', 600, 'Uber', 'Transporte'),
    spend('2026-12-12', 500, 'Livraria', 'Livros'),
    spend('2026-12-12', 400, 'Pet', 'Pet'),
    base({ at: '2026-12-11T13:00', amount: -1200, brl: -1200, category: undefined, merchant: undefined }),
    pay('2026-12-11', 7000, 'cel'),   // 2.000 acima do previsto
    pay('2026-12-12', 15000, 'net'),  // pode ser maior: nada passa
    pay('2026-12-13', 3000, 'net'),   // previsto já usado: conta inteiro
  ];
  const cycle = periods('cycle', TODAY, txns, s).at(-1)!;
  const v = statsView(cycle, txns, s, TODAY);

  it('core: excesso por pagamento soma o que statsFor chama de "Contas fixas"', () => {
    const planned = plannedOf(s, cycle.cycleStart, txns);
    const ex = fixedExcessByTxn(txns, cycle.from, TODAY, planned, flexibleIds(s));
    expect(Object.values(ex).sort()).toEqual([2000, 3000]);
    const st = statsFor({ from: cycle.from, to: TODAY }, txns, cycle.budget, planned, s);
    expect(st.byCategory.find((c) => c.category === 'Contas fixas')!.spent).toBe(5000);
    const parts = statsParts({ from: cycle.from, to: TODAY }, txns, planned, s);
    expect(sum(parts.map((p) => p.spent))).toBe(st.total);
    for (const c of st.byCategory) expect(sum(parts.filter((p) => p.category === c.category).map((p) => p.spent))).toBe(c.spent);
  });

  it('cada bolha: a soma da lista é o valor da bolha', () => {
    expect(v.bubbles.map((b) => b.label)).toEqual(['Mercado', 'Roupas', 'Contas fixas', 'Sem categoria', 'Lazer', 'Outras']);
    for (const b of v.bubbles) {
      expect(sum(b.detail.items.map((i) => i.minor))).toBe(b.minor);
      expect(b.detail.total).toBe(`R$ ${(b.minor / 100).toFixed(2).replace('.', ',')}`);
    }
    expect(sum(v.bubbles.map((b) => b.minor))).toBe(v.total);
  });

  it('estorno entra na categoria da compra de origem, com valor negativo', () => {
    const roupas = v.bubbles.find((b) => b.label === 'Roupas')!;
    expect(roupas.minor).toBe(5000);
    expect(roupas.detail.items.map((i) => [i.what, i.note, i.value, i.when])).toEqual([
      ['Loja A', undefined, 'R$ 80,00', '11 dez'],
      ['Loja A', 'estorno', '-R$ 30,00', '12 dez'],
    ]);
    expect(roupas.detail.sub).toBe('1 compra · 1 estorno · 21% do período');
  });

  it('"Contas fixas": as contas que passaram do previsto e quanto passou', () => {
    const fx = v.bubbles.find((b) => b.label === 'Contas fixas')!;
    expect(fx.detail.items.map((i) => [i.what, i.note, i.value])).toEqual([
      ['Internet', 'pagou R$ 30,00', 'R$ 30,00'],
      ['Celular', 'pagou R$ 70,00', 'R$ 20,00'],
    ]);
    expect(fx.detail.sub).toBe('2 pagamentos acima do previsto · 21% do período');
  });

  it('"Outras" junta as categorias menores e mostra a de cada compra', () => {
    const o = v.bubbles.find((b) => b.label === 'Outras')!;
    expect(o.cats).toEqual(['Saúde', 'Transporte', 'Livros', 'Pet']);
    expect(o.detail.items.map((i) => [i.what, i.note])).toEqual([['Farmácia', 'Saúde'], ['Uber', 'Transporte'], ['Livraria', 'Livros'], ['Pet', 'Pet']]);
    const sc = v.bubbles.find((b) => b.label === 'Sem categoria')!;
    expect(sc.detail.items[0].what).toBe('Gasto');
  });

  it('maiores primeiro; no empate, o mais recente', () => {
    const m = v.bubbles.find((b) => b.label === 'Mercado')!;
    expect(m.detail.items.map((i) => i.what)).toEqual(['Mercado X', 'Padaria']);
    expect(m.detail.sub).toBe('2 compras · 41% do período');
  });

  it('estabelecimento: as compras dele, com o estorno ligado', () => {
    const a = v.merchants.find((x) => x.name === 'Loja A')!;
    expect(a.value).toBe('R$ 50,00');
    expect(sum(a.detail.items.map((i) => i.minor))).toBe(5000);
    expect(a.detail.items.map((i) => i.note)).toEqual(['Roupas', 'estorno']);
    for (const m of v.merchants) expect(sum(m.detail.items.map((i) => i.minor))).toBe(m.minor);
  });

  it('estabelecimento com 1 compra no cartão + 1 PIX variável: a linha e o painel contam as mesmas 2 compras', () => {
    const pix = base({ kind: 'pixOut', at: '2026-12-12T15:00', amount: -2500, brl: -2500, merchant: 'Loja A', category: 'Roupas' });
    const tx = [...txns, pix];
    const vv = statsView(periods('cycle', TODAY, tx, s).at(-1)!, tx, s, TODAY);
    const a = vv.merchants.find((x) => x.name === 'Loja A')!;
    expect(a.count).toBe(2); // estorno não conta como compra
    expect(a.detail.sub).toMatch(/^2 compras · 1 estorno · /);
    expect(sum(a.detail.items.map((i) => i.minor))).toBe(a.minor);
  });

  it('compra em outra moeda: valor estimado com "~"', () => {
    const nov = periods('cycle', TODAY, TXNS, S).find((p) => p.from === '2026-11-10')!;
    const t = statsView(nov, TXNS, S, TODAY).bubbles.find((b) => b.label === 'Transporte')!;
    expect(t.detail.items[0].value).toBe('~R$ 6,00');
    expect(t.detail.sub).toBe('1 compra · 2% do período');
  });
});
