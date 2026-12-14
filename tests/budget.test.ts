import { describe, it, expect } from 'vitest';
import { cycles, cycleOf, spentVariable, dayStatus, weekBadges } from '../src/core/budget';
import { defaultSettings, applyChange } from '../src/core/settings';
import { addDays, weekdayMon0 } from '../src/core/dates';
import type { Txn } from '../src/core/model';

const base = { source: 'statement', currency: 'BRL', status: 'approved' } as const;
let n = 0;
const spend = (day: string, minor: number): Txn => ({
  ...base, id: `s${n++}`, kind: 'card', at: `${day}T12:00`, amount: -minor, brl: -minor, budgetClass: 'variable', linkedIds: [], flags: [],
});
const pix = (day: string, minor: number): Txn => ({
  ...base, id: `p${n++}`, kind: 'incomePix', at: `${day}T09:00`, amount: minor, brl: minor, budgetClass: 'income', linkedIds: [], flags: [],
});
const defaults = defaultSettings();
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('dayStatus (cenário da tela Hoje)', () => {
  const txns = [pix('2026-12-10', 180000), spend('2026-12-10', 610), spend('2026-12-11', 2052), spend('2026-12-12', 6618)];
  const st = dayStatus('2026-12-13', txns, defaults);

  it('ciclo, restante e disponível por dia', () => {
    expect(st.cycle).toMatchObject({ start: '2026-12-10', end: '2027-01-09', days: 31, budget: 66272 });
    expect(st.dayIndex).toBe(4);
    expect(st.remaining).toBe(56992);
    expect(st.dailyAllowance).toBe(2035);
  });
  it('ritmo', () => {
    expect(st.expected).toBe(8551);
    expect(st.rhythm).toBe('amber');
    expect(st.deltaVsExpected).toBe(729);
  });
  it('semana qui-dom com 4 dias do ciclo', () => {
    expect(st.week).toMatchObject({ start: '2026-12-10', end: '2026-12-13', budget: 8551, spent: 9280, free: -729 });
    expect(st.spentByDay).toEqual({ '2026-12-10': 610, '2026-12-11': 2052, '2026-12-12': 6618 });
  });
  it('verde e vermelho', () => {
    const g = dayStatus('2026-12-13', [pix('2026-12-10', 180000), spend('2026-12-11', 8000)], defaults);
    expect(g.rhythm).toBe('green');
    const r = dayStatus('2026-12-13', [pix('2026-12-10', 180000), spend('2026-12-11', 12000)], defaults);
    expect(r.rhythm).toBe('red');
    const neg = dayStatus('2026-12-13', [pix('2026-12-10', 180000), spend('2026-12-11', 70000)], defaults);
    expect(neg.remaining).toBeLessThan(0);
    expect(neg.rhythm).toBe('red');
  });
});

describe('abertura do ciclo', () => {
  it('(a) 1.864,52 no dia 9 e 1.800,00 no dia 10: abre dia 10', () => {
    const cs = cycles([pix('2026-04-09', 186452), pix('2026-04-10', 180000)], defaults, '2026-04-20');
    expect(cycleOf('2026-04-20', cs)?.start).toBe('2026-04-10');
    expect(cycleOf('2026-04-09', cs)?.start).toBe('2026-03-10');
  });
  it('(b) PIX de 5.000 no dia 20 não abre ciclo', () => {
    const cs = cycles([pix('2026-04-10', 180000), pix('2026-04-20', 500000)], defaults, '2026-05-05');
    expect(cs.map((c) => c.start)).toEqual(['2026-04-10']);
  });
  it('(c) sem salário exato, 1.700,00 no dia 7 abre no dia 7', () => {
    const cs = cycles([pix('2026-04-07', 170000)], defaults, '2026-04-20');
    expect(cycleOf('2026-04-20', cs)?.start).toBe('2026-04-07');
  });
  it('(d) mês sem nada abre no dia 10', () => {
    expect(cycles([spend('2026-04-12', 100)], defaults, '2026-04-20')[0].start).toBe('2026-04-10');
  });
  it('PIX fora da janela 4–12 não conta', () => {
    expect(cycleOf('2026-04-20', cycles([pix('2026-04-03', 180000), pix('2026-04-13', 180000)], defaults, '2026-04-20'))?.start).toBe('2026-04-10');
  });
  it('entrada neutra (ignore / p2pIn) não abre ciclo', () => {
    const neutral: Txn = { ...pix('2026-04-07', 180000), kind: 'p2pIn', budgetClass: 'ignore' };
    expect(cycleOf('2026-04-20', cycles([neutral], defaults, '2026-04-20'))?.start).toBe('2026-04-10');
  });
  it('salário exato usa o valor configurado para o ciclo', () => {
    const s = applyChange(defaults, { salary: 195000 }, '2027-01-01');
    const txns = [pix('2027-01-08', 180000), pix('2027-01-11', 195000)];
    expect(cycleOf('2027-01-20', cycles(txns, s, '2027-01-20'))?.start).toBe('2027-01-11');
  });
  it('janeiro sem salário e dia padrão 12: os salários seguintes abrem os ciclos', () => {
    const s = applyChange(defaults, { cycleDay: 12 }, '2026-01-01');
    const txns = [pix('2025-12-10', 180000), spend('2026-01-20', 100), pix('2026-02-10', 180000), pix('2026-03-10', 180000)];
    expect(cycles(txns, s, '2026-03-20').map((c) => c.start)).toEqual(['2025-12-10', '2026-01-12', '2026-02-10', '2026-03-10']);
  });
  it('a folga de 20 dias da receita extra não vale depois de um início pelo dia padrão (dia antigo, fora da janela)', () => {
    const s = applyChange(defaults, { cycleDay: 28 }, '2026-01-01');
    const txns = [pix('2025-12-10', 180000), spend('2026-01-20', 100), pix('2026-02-10', 180000), pix('2026-03-10', 180000)];
    expect(cycles(txns, s, '2026-03-20').map((c) => c.start)).toEqual(['2025-12-10', '2026-01-28', '2026-02-10', '2026-03-10']);
  });
  it('sem PIX ≥ 1.500: ciclo no dia 10', () => {
    expect(cycleOf('2026-04-20', cycles([pix('2026-04-08', 149999)], defaults, '2026-04-20'))?.start).toBe('2026-04-10');
  });
});

describe('bordas de ciclo e semana', () => {
  const mk = (start: string, nextStart: string) =>
    cycles([pix(start, 180000), pix(nextStart, 180000)], defaults, nextStart)[0];

  it('ciclos de 28, 30 e 31 dias: semanas somam o orçamento', () => {
    for (const [a, b, days] of [['2027-02-08', '2027-03-08', 28], ['2026-11-10', '2026-12-10', 30], ['2026-12-10', '2027-01-10', 31]] as const) {
      const c = mk(a, b);
      expect(c.days).toBe(days);
      expect(sum(weekBadges(c, [], defaults, addDays(c.start, -1)).map((w) => w.budget))).toBe(c.budget);
    }
  });
  it('salário no sábado', () => {
    const c = mk('2026-10-10', '2026-11-10'); // 10/10/2026 é sábado
    expect(weekdayMon0(c.start)).toBe(5);
    const w = weekBadges(c, [], defaults, addDays(c.start, -1));
    expect(w[0].start).toBe('2026-10-10');
    expect(sum(w.map((x) => x.budget))).toBe(c.budget);
  });
  it('1ª semana gasta 100,00: 2ª semana = round((66272-10000)*7/26)', () => {
    const c = mk('2026-07-08', '2026-08-08'); // quarta, 31 dias -> 1ª semana de 5 dias
    expect(c.days).toBe(31);
    const w = weekBadges(c, [spend('2026-07-09', 10000)], defaults, '2026-07-10');
    expect(w[1].budget).toBe(Math.round(((66272 - 10000) * 7) / 26));
  });
  it('ciclo novo começa cheio mesmo com estouro no anterior', () => {
    const txns = [pix('2026-12-10', 180000), spend('2026-12-11', 90000), pix('2027-01-10', 180000)];
    const st = dayStatus('2027-01-10', txns, defaults);
    expect(st.cycle.start).toBe('2027-01-10');
    expect(st.remaining).toBe(st.cycle.budget);
    expect(st.rhythm).toBe('green');
  });
  it('semana parcial no fim do ciclo e fim inclusivo', () => {
    const c = mk('2026-12-10', '2027-01-10');
    const w = weekBadges(c, [], defaults, addDays(c.start, -1));
    expect(w[w.length - 1].start <= c.end).toBe(true);
    expect(addDays(c.end, 1)).toBe('2027-01-10');
  });
  it('selos ok / warn / over', () => {
    const c = mk('2026-12-10', '2027-01-10'); // 1ª semana: 4 dias, 8551
    expect(weekBadges(c, [spend('2026-12-11', 8000)], defaults, '2026-12-13')[0].badge).toBe('ok');
    expect(weekBadges(c, [spend('2026-12-11', 9000)], defaults, '2026-12-13')[0].badge).toBe('warn');
    expect(weekBadges(c, [spend('2026-12-11', 10000)], defaults, '2026-12-13')[0].badge).toBe('over');
  });
});

describe('spentVariable e cycleOf', () => {
  it('usa budgetClass (não status), ignora ignore/fixed/income e soma estornos negativos', () => {
    const ignored: Txn = { ...spend('2026-12-11', 5000), budgetClass: 'ignore' };
    const fixed: Txn = { ...spend('2026-12-11', 5000), budgetClass: 'fixed' };
    const returned: Txn = { ...spend('2026-12-11', 1000), status: 'returned' };
    const refund: Txn = { ...spend('2026-12-12', 0), kind: 'cardReversal', amount: 300, brl: 300 };
    expect(spentVariable([ignored, fixed, returned, refund, spend('2026-12-13', 100)], '2026-12-10', '2026-12-12', {})).toBe(700);
  });
  it('excesso de conta fixa acima do previsto sai do variável', () => {
    const bill: Txn = { ...spend('2026-12-12', 7000), budgetClass: 'fixed', fixedBillId: 'cel' };
    expect(spentVariable([bill], '2026-12-10', '2026-12-13', { cel: 5000 })).toBe(2000);
    expect(spentVariable([bill], '2026-12-10', '2026-12-13', { cel: 8000 })).toBe(0);
  });
  it('cycleOf acha o ciclo do dia', () => {
    const cs = cycles([pix('2026-11-10', 180000), pix('2026-12-10', 180000)], defaults, '2026-12-20');
    expect(cycleOf('2026-11-30', cs)?.start).toBe('2026-11-10');
    expect(cycleOf('2026-12-10', cs)?.start).toBe('2026-12-10');
  });
});

describe('consistência entre telas e bordas (fix round 1)', () => {
  const settings = defaults;
  it('dayStatus.week coincide com weekBadges para o mesmo hoje, com gasto em várias semanas', () => {
    const txns = [pix('2026-12-10', 180000), spend('2026-12-11', 10000), spend('2026-12-15', 3000), spend('2026-12-22', 500),
      spend('2026-12-28', 700), spend('2026-12-29', 40000)];
    for (const today of ['2026-12-13', '2026-12-20', '2026-12-28', '2026-12-30', '2027-01-09']) {
      const st = dayStatus(today, txns, settings);
      const w = weekBadges(st.cycle, txns, settings, today).find((x) => x.start === st.week.start)!;
      expect(w.budget).toBe(st.week.budget);
      expect(w.spent).toBe(st.week.spent);
    }
  });
  it('week.spent e spentByDay ignoram lançamentos depois de hoje', () => {
    const txns = [pix('2026-12-10', 180000), spend('2026-12-11', 1000), spend('2026-12-12', 5000)];
    const st = dayStatus('2026-12-11', txns, settings);
    expect(st.week.spent).toBe(1000);
    expect(st.spentByDay).toEqual({ '2026-12-11': 1000 });
  });
  it('excesso de conta fixa entra em weekBadges e dayStatus igualmente', () => {
    const s = defaultSettings();
    s.bills.push({ id: 'cel', name: 'Celular', amount: 5000, dueDay: 11, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' });
    const bill: Txn = { ...spend('2026-12-11', 7000), budgetClass: 'fixed', fixedBillId: 'cel' };
    const txns = [pix('2026-12-10', 180000), bill];
    const st = dayStatus('2026-12-13', txns, s);
    expect(st.week.spent).toBe(2000);
    expect(weekBadges(st.cycle, txns, s, '2026-12-13')[0].spent).toBe(2000);
    expect(st.cycle.budget).toBe(66272 - 5000);
  });
  it('conta paga em duas parcelas usa o previsto uma vez por ciclo', () => {
    const mkBill = (day: string, m: number): Txn => ({ ...spend(day, m), budgetClass: 'fixed', fixedBillId: 'cel' });
    expect(spentVariable([mkBill('2026-12-11', 3000), mkBill('2026-12-12', 3000)], '2026-12-10', '2026-12-13', { cel: 5000 })).toBe(1000);
  });
  it('primeiro dado antes da abertura do mês: dayStatus não quebra', () => {
    const txns = [spend('2027-01-05', 1000)];
    const st = dayStatus('2027-01-07', txns, defaults);
    expect(st.cycle.start).toBe('2026-12-10');
    expect(st.cycle.end).toBe('2027-01-09');
    expect(st.week.spent).toBe(1000);
  });
  it('cycleOf nunca devolve undefined a partir do primeiro dado e não atribui dias anteriores a ciclo posterior', () => {
    const txns = [spend('2027-01-05', 1000), pix('2027-01-10', 180000)];
    const cs = cycles(txns, defaults, '2027-01-20');
    expect(cycleOf('2027-01-05', cs)?.start).toBe('2026-12-10');
    expect(cycleOf('2027-01-10', cs)?.start).toBe('2027-01-10');
    expect(cycleOf('2026-11-01', cs)).toBeUndefined();
  });
  it('janela: salário exato no dia 4 e no 12 abre; dia 3 e 13 não', () => {
    const open = (d: string) => cycleOf('2026-04-20', cycles([pix(d, 180000)], defaults, '2026-04-20'))?.start;
    expect(open('2026-04-04')).toBe('2026-04-04');
    expect(open('2026-04-12')).toBe('2026-04-12');
    expect(open('2026-04-03')).toBe('2026-04-10');
    expect(open('2026-04-13')).toBe('2026-04-10');
  });
  it('dois PIX qualificados na janela: o primeiro exato vence', () => {
    const txns = [pix('2026-04-05', 170000), pix('2026-04-08', 180000), pix('2026-04-11', 180000)];
    expect(cycleOf('2026-04-20', cycles(txns, defaults, '2026-04-20'))?.start).toBe('2026-04-08');
  });
  it('âmbar com inteiros: exatamente 10% acima ainda é âmbar', () => {
    // esperado dia 1 = round(66272/31) = 2138; gasto 2351 => 2351*10 <= 2138*11 (23518)
    expect(dayStatus('2026-12-10', [pix('2026-12-10', 180000), spend('2026-12-10', 2351)], defaults).rhythm).toBe('amber');
    expect(dayStatus('2026-12-10', [pix('2026-12-10', 180000), spend('2026-12-10', 2352)], defaults).rhythm).toBe('red');
  });
});
