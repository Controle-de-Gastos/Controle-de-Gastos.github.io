import { describe, it, expect } from 'vitest';
import { badgeOf, covers, cycleEntries, historicoView } from '../src/ui/historicoView';
import { defaultSettings } from '../src/core/settings';
import type { Txn } from '../src/core/model';

const TODAY = '2026-12-13';
let n = 0;
const base = (o: Partial<Txn>): Txn => ({
  id: `h${n++}`, source: 'statement', kind: 'card', at: '2026-12-01T12:00', amount: 0, currency: 'BRL',
  budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved', ...o,
});
const income = (day: string, minor: number, kind: Txn['kind'] = 'incomePix') => base({ kind, at: `${day}T09:00`, amount: minor, brl: minor, budgetClass: 'income' });
const spend = (day: string, minor: number) => base({ at: `${day}T12:00`, amount: -minor, brl: -minor, merchant: 'Loja', category: 'Outros' });

const TXNS = [
  income('2026-10-10', 180000), income('2026-11-10', 180000), income('2026-12-10', 180000),
  income('2026-10-25', 50000), income('2026-10-20', 150, 'yield'),
  spend('2026-10-15', 70000),
  spend('2026-11-15', 20000),
  spend('2026-12-11', 1000),
];

describe('badgeOf (mesmos limites do ritmo da Hoje)', () => {
  it('dentro, até 10% acima, mais de 10% acima', () => {
    expect(badgeOf(100, 100)).toBe('ok');
    expect(badgeOf(110, 100)).toBe('warn');
    expect(badgeOf(111, 100)).toBe('over');
    expect(badgeOf(0, 0)).toBe('ok');
    expect(badgeOf(1, 0)).toBe('over');
  });
});

describe('covers', () => {
  it('o extrato cobre o ciclo inteiro só se um intervalo (já juntado) vai do início ao fim', () => {
    expect(covers([{ from: '2026-10-01', to: '2026-10-31' }, { from: '2026-11-01', to: '2026-11-30' }], '2026-10-10', '2026-11-09')).toBe(true);
    expect(covers([{ from: '2026-10-11', to: '2026-11-30' }], '2026-10-10', '2026-11-09')).toBe(false);
    expect(covers([], '2026-10-10', '2026-11-09')).toBe(false);
  });
});

describe('historicoView', () => {
  const rows = historicoView(TODAY, TXNS, defaultSettings(), [{ from: '2026-10-01', to: '2026-11-30' }]);

  it('do mais novo para o mais antigo; atual e sem extrato completo são provisórios', () => {
    expect(rows.map((r) => [r.start, r.label, r.current, r.badge])).toEqual([
      ['2026-12-10', '10 dez a 9 jan', true, 'provisional'],
      ['2026-11-10', '10 nov a 9 dez', false, 'provisional'],
      ['2026-10-10', '10 out a 9 nov', false, 'warn'],
    ]);
    expect(rows[0].badgeText).toBe('Provisório');
    expect(rows[2].badgeText).toBe('⚠️');
  });

  it('total, orçamento, receitas (salário + extra) e rendimento', () => {
    const oct = rows[2];
    expect(oct.total).toBe('R$ 700,00');
    expect(oct.budget).toBe('de R$ 662,72');
    expect(oct.income).toBe('R$ 2.300,00');
    expect(oct.yieldText).toBe('R$ 1,50');
    expect(oct.year).toBe('2026');
    expect(rows[0].total).toBe('R$ 10,00'); // atual: até hoje
  });

  it('extrato cobrindo tudo: o selo vem do resultado', () => {
    const r = historicoView(TODAY, TXNS, defaultSettings(), [{ from: '2026-10-01', to: '2026-12-31' }]);
    expect(r[1]).toMatchObject({ start: '2026-11-10', badge: 'ok', badgeText: '✅' });
    expect(r[0].badge).toBe('provisional'); // o ciclo atual ainda não acabou
  });
});

describe('saídas sem classe no histórico', () => {
  it('o ciclo com saídas sem classe mostra "+ N sem classe (R$ X)" ao lado do total', () => {
    const pix = base({ kind: 'pixOut', at: '2026-11-16T10:00', amount: -45610, brl: -45610, budgetClass: 'unclassified' });
    const rows = historicoView(TODAY, [...TXNS, pix], defaultSettings(), []);
    expect(rows.find((r) => r.start === '2026-11-10')!.unclassified).toBe('+ 1 sem classe (R$ 456,10)');
    expect(rows.find((r) => r.start === '2026-12-10')!.unclassified).toBeNull();
  });
});

describe('cycleEntries: todos os lançamentos do ciclo atual', () => {
  it('extrato, falado, comprovante, sem classe, renda e fora do orçamento; do mais novo para o mais antigo', () => {
    const txns: Txn[] = [
      income('2026-12-10', 180000),
      spend('2026-11-20', 500), // ciclo anterior: fora
      base({ id: 'st', at: '2026-12-11T08:00', amount: -1000, brl: -1000, merchant: 'Padaria' }),
      base({ id: 'vo', source: 'voice', at: '2026-12-12T19:30', amount: -520000, currency: 'CLP', brl: -3090, brlSource: 'estimate', merchant: 'Uber' }),
      base({ id: 'rc', source: 'receipt', kind: 'pixOut', at: '2026-12-12T10:00', amount: -45610, brl: -45610, merchantRaw: 'PIX PESSOA', budgetClass: 'unclassified' }),
      base({ id: 'ig', kind: 'exchange', at: '2026-12-11T09:00', amount: -10000, brl: -10000, merchantRaw: 'Câmbio', budgetClass: 'ignore' }),
      base({ id: 'fx', kind: 'bill', at: '2026-12-11T07:00', amount: -9990, brl: -9990, merchant: 'Internet', budgetClass: 'fixed' }),
      base({ id: 'rt', at: '2026-12-12T09:00', amount: -800, brl: -800, merchant: 'Loja', status: 'returned' }),
      base({ id: 'fu', at: '2026-12-14T09:00', amount: -800, brl: -800, merchant: 'Amanhã' }), // depois de hoje: fora
    ];
    const e = cycleEntries(TODAY, txns, defaultSettings());
    expect(e.map((x) => x.id)).toEqual(['vo', 'rc', 'rt', 'ig', 'st', 'fx', txns[0].id]);
    expect(e[0]).toEqual({ id: 'vo', what: 'Uber', when: '12 dez, 19:30', value: '~R$ 30,90', detail: '5.200 CLP', source: 'voice', tag: 'Variável', inflow: false, returned: false });
    expect(e[1]).toMatchObject({ what: 'PIX PESSOA', value: 'R$ 456,10', tag: 'Sem classe', source: 'receipt' });
    expect(e[2]).toMatchObject({ id: 'rt', returned: true, tag: 'Devolvida' });
    expect(e[3]).toMatchObject({ id: 'ig', tag: 'Fora do orçamento' });
    expect(e[5]).toMatchObject({ id: 'fx', tag: 'Conta fixa' });
    expect(e[6]).toMatchObject({ value: '+R$ 1.800,00', tag: 'Renda', inflow: true });
  });
  it('no mesmo minuto, o registrado por último vem primeiro', () => {
    const t = [base({ id: 'x1', at: '2026-12-12T10:00', amount: -100 }), base({ id: 'x2', at: '2026-12-12T10:00', amount: -200 })];
    expect(cycleEntries(TODAY, t, defaultSettings()).map((e) => e.id)).toEqual(['x2', 'x1']);
  });
  it('sem lançamentos: lista vazia', () => {
    expect(cycleEntries(TODAY, [], defaultSettings())).toEqual([]);
  });
});
