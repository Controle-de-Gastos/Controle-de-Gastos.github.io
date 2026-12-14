import { describe, it, expect } from 'vitest';
import {
  applyCycleRule, changeFrom, cycleDayAt, cycleOf, cycleRuleAt, cycles, cycleStartOf, ruleChangeFrom, type Cycle,
} from '../src/core/budget';
import { addDays } from '../src/core/dates';
import { applyChange, billInCycle, defaultSettings, setBillAmount, settingsForCycle, type FixedBill, type Settings } from '../src/core/settings';
import type { Kind, Txn } from '../src/core/model';

let n = 0;
const txn = (kind: Kind, day: string, minor: number, over: Partial<Txn> = {}): Txn => ({
  id: `t${n++}`, source: 'statement', kind, at: `${day}T10:00`, amount: minor, currency: 'BRL', brl: minor,
  budgetClass: minor > 0 ? 'income' : 'variable', linkedIds: [], flags: [], status: 'approved', ...over,
});
const pix = (day: string, minor = 180000) => txn('incomePix', day, minor);
const spend = (day: string, minor = 1000) => txn('card', day, -minor);
const fixedFromStart = (day: number): Settings => applyCycleRule(defaultSettings(), { mode: 'fixed', day }, '0000-01-01');
const starts = (cs: Cycle[]) => cs.map((c) => c.start);
/** Sem buraco nem sobreposição: cada ciclo termina na véspera do seguinte e tem `days` coerente. */
function contiguous(cs: Cycle[]) {
  for (let i = 0; i < cs.length; i++) {
    expect(cs[i].start <= cs[i].end).toBe(true);
    if (i + 1 < cs.length) expect(addDays(cs[i].end, 1)).toBe(cs[i + 1].start);
  }
}

describe('ciclo sempre no mesmo dia do mês', () => {
  it('ajustes antigos (sem o campo) abrem pelo salário, como antes', () => {
    expect(cycleRuleAt(defaultSettings(), '2026-12')).toEqual({ mode: 'salary', day: 10 });
  });

  it('dia 1: abre no dia 1 de cada mês, ignora o salário, atravessa a virada do ano e fevereiro', () => {
    const s = fixedFromStart(1);
    expect(cycleRuleAt(s, '2027-02')).toEqual({ mode: 'fixed', day: 1 });
    const txns = [spend('2026-11-15'), pix('2026-12-08'), pix('2027-01-07'), pix('2027-02-05'), spend('2027-03-02')];
    const cs = cycles(txns, s, '2027-03-02');
    expect(starts(cs)).toEqual(['2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01']);
    expect(cs.map((c) => c.days)).toEqual([30, 31, 31, 28, 31]);
    contiguous(cs);
  });

  it('dia 28: fevereiro tem 28 dias e o ciclo fica entre 28 e 31 dias', () => {
    const s = fixedFromStart(28);
    const txns = [spend('2027-01-02'), spend('2027-04-01')];
    const cs = cycles(txns, s, '2027-04-01');
    expect(starts(cs)).toEqual(['2026-12-28', '2027-01-28', '2027-02-28', '2027-03-28']);
    expect(cs.map((c) => c.days)).toEqual([31, 31, 28, 31]);
    contiguous(cs);
  });

  it('um salário fora (ou dentro) da janela não abre ciclo; o dia padrão do salário não vale', () => {
    const s = applyChange(fixedFromStart(15), { cycleDay: 5 }, '0000-01-01');
    const cs = cycles([pix('2026-11-03'), pix('2026-11-08'), spend('2026-12-20')], s, '2026-12-20');
    expect(starts(cs)).toEqual(['2026-10-15', '2026-11-15', '2026-12-15']);
    expect(cycleDayAt(s, '2026-12')).toBe(15);
  });

  it('cycleStartOf e cycleOf usam o dia fixo', () => {
    const s = fixedFromStart(20);
    const txns = [spend('2026-11-25'), spend('2026-12-21')];
    const at = cycleStartOf(txns, s);
    expect(at('2026-12-19')).toBe('2026-11-20');
    expect(at('2026-12-20')).toBe('2026-12-20');
    expect(at('2027-01-05')).toBe('2026-12-20');
  });
});

describe('trocar como o ciclo abre: nunca muda os ciclos que já passaram', () => {
  // pelo salário: 8 out, 7 nov, 8 dez; hoje 14 dez
  const txns = [pix('2026-10-08'), spend('2026-10-20'), pix('2026-11-07'), spend('2026-11-21'), pix('2026-12-08'), spend('2026-12-12')];
  const TODAY = '2026-12-14';
  const s0 = defaultSettings();
  const before = cycles(txns, s0, TODAY);
  const current = cycleOf(TODAY, before)!;

  it('"a partir deste ciclo": o atual mantém o início e termina na véspera do dia fixo do mês seguinte', () => {
    const rule = { mode: 'fixed' as const, day: 1 };
    const from = ruleChangeFrom(s0, current.start, 'this', rule, TODAY);
    expect(from).toEqual({ from: '2027-01-01', opensFrom: '2027-01-01' });
    const s = applyCycleRule(s0, rule, from);
    const cs = cycles(txns, s, '2027-02-15');
    expect(cs.slice(0, 2)).toEqual(before.slice(0, 2)); // passados iguais (início, fim, orçamento)
    expect(cs[2]).toMatchObject({ start: '2026-12-08', end: '2026-12-31', days: 24 });
    expect(starts(cs).slice(3)).toEqual(['2027-01-01', '2027-02-01']);
    contiguous(cs);
  });

  it('"só do próximo": o próximo ainda abre pelo salário; o dia fixo vale a partir do seguinte', () => {
    const rule = { mode: 'fixed' as const, day: 20 };
    const from = ruleChangeFrom(s0, current.start, 'next', rule, TODAY);
    expect(from).toEqual({ from: '2027-02-04', opensFrom: '2027-02-20' });
    const s = applyCycleRule(s0, rule, from);
    const later = [...txns, pix('2027-01-07'), pix('2027-02-06'), spend('2027-03-25')];
    const cs = cycles(later, s, '2027-03-25');
    expect(starts(cs)).toEqual(['2026-10-08', '2026-11-07', '2026-12-08', '2027-01-07', '2027-02-20', '2027-03-20']);
    expect(cycleRuleAt(s, '2027-01')).toEqual({ mode: 'salary', day: 10 });
    contiguous(cs);
  });

  it('voltar para o salário depois de meses no dia fixo: os ciclos fixos ficam como estavam', () => {
    const fixed = applyCycleRule(s0, { mode: 'fixed', day: 1 }, '2027-01-01');
    const later = [...txns, pix('2027-01-07'), pix('2027-02-06'), pix('2027-03-09'), spend('2027-03-20')];
    const withFixed = cycles(later, fixed, '2027-03-20');
    const back = applyCycleRule(fixed, { mode: 'salary', day: 10 }, ruleChangeFrom(fixed, '2027-02-01', 'this', { mode: 'salary', day: 10 }, '2027-02-10'));
    const cs = cycles(later, back, '2027-03-20');
    expect(cs.slice(0, 4)).toEqual(withFixed.slice(0, 4));
    expect(withFixed[4]).toMatchObject({ start: '2027-02-01', end: '2027-02-28' });
    expect(cs[4]).toMatchObject({ start: '2027-02-01', end: '2027-03-08' }); // o atual só termina no salário
    expect(cs[5].start).toBe('2027-03-09');
    contiguous(cs);
  });

  it('revisão 1: a abertura nova cai depois de hoje e 20 dias depois do início; até lá o ciclo atual continua', () => {
    // dia fixo 28 desde sempre; ciclo atual de 28 dez; hoje 3 jan; trocar para o dia 1 "deste ciclo"
    const s28 = applyCycleRule(s0, { mode: 'fixed', day: 28 }, '0000-01-01');
    const tx = [spend('2026-12-29'), spend('2027-01-02')];
    const cur = cycleOf('2027-01-03', cycles(tx, s28, '2027-01-03'))!;
    expect(cur.start).toBe('2026-12-28');
    const at = ruleChangeFrom(s28, cur.start, 'this', { mode: 'fixed', day: 1 }, '2027-01-03');
    expect(at).toEqual({ from: '2027-01-01', opensFrom: '2027-02-01' });
    const cs = cycles(tx, applyCycleRule(s28, { mode: 'fixed', day: 1 }, at), '2027-03-02');
    expect(cs.map((c) => [c.start, c.end, c.days])).toEqual([
      ['2026-12-28', '2027-01-31', 35], ['2027-02-01', '2027-02-28', 28], ['2027-03-01', '2027-03-31', 31],
    ]);
    // pelo salário, a abertura mais cedo (dia 4) também conta: 28 dez → 4 jan seria curto demais
    expect(ruleChangeFrom(s28, cur.start, 'this', { mode: 'salary', day: 10 }, '2026-12-29')).toEqual({ from: '2027-01-04', opensFrom: '2027-02-04' });
    // hoje depois da abertura nova do mês seguinte: vai para o outro mês
    expect(ruleChangeFrom(s0, current.start, 'this', { mode: 'fixed', day: 1 }, '2027-01-03')).toEqual({ from: '2027-01-01', opensFrom: '2027-02-01' });
  });

  it('o dia padrão do salário fica guardado ao passar pelo dia fixo', () => {
    const a = applyCycleRule(s0, { mode: 'salary', day: 7 }, '2027-01-04');
    const b = applyCycleRule(a, { mode: 'fixed', day: 15 }, '2027-02-04');
    expect(cycleRuleAt(b, '2027-02')).toEqual({ mode: 'fixed', day: 15 });
    expect(cycleRuleAt(b, '2027-01')).toEqual({ mode: 'salary', day: 7 });
    const c = applyCycleRule(b, { mode: 'salary', day: cycleRuleAt(b, '2027-01').day }, '2027-03-04');
    expect(cycleRuleAt(c, '2027-03')).toEqual({ mode: 'salary', day: 7 });
  });
});

describe('a regra nova vale também para as mudanças já marcadas para depois', () => {
  const TODAY = '2026-12-14';
  const txns = [pix('2026-11-07'), pix('2026-12-08'), spend('2026-12-12')];

  it('uma versão futura (salário "do próximo") passa a abrir no dia fixo e continua com o salário novo', () => {
    const s1 = applyChange(defaultSettings(), { salary: 200000 }, changeFrom('2026-12-08', defaultSettings(), 'next')); // 2027-01-04
    const s = applyCycleRule(s1, { mode: 'fixed', day: 1 }, ruleChangeFrom(s1, '2026-12-08', 'this', { mode: 'fixed', day: 1 }, TODAY));
    expect(cycleRuleAt(s, '2027-01')).toEqual({ mode: 'fixed', day: 1 });
    expect(cycleRuleAt(s, '2027-06')).toEqual({ mode: 'fixed', day: 1 });
    // o ciclo de janeiro abre no dia 1 e já tem o salário novo
    expect(settingsForCycle(s, '2027-01-01', txns).salary).toBe(200000);
    expect(settingsForCycle(s, '2026-12-08', txns).salary).toBe(180000);
    expect(cycles(txns, s, '2027-01-02').map((c) => [c.start, c.budget > 0])).toEqual([['2026-11-07', true], ['2026-12-08', true], ['2027-01-01', true]]);
  });

  it('conta que começa ou termina no próximo ciclo acompanha o dia 1', () => {
    const cel: FixedBill = { id: 'cel', name: 'Celular', amount: 4990, dueDay: 15, payKind: 'pixOut', variable: false, fromCycle: '2027-01-04' };
    const gym: FixedBill = { id: 'gym', name: 'Academia', amount: 9000, dueDay: 5, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01', toCycle: '2027-01-03' };
    const s1: Settings = { ...defaultSettings(), bills: [...defaultSettings().bills, cel, gym] };
    const s = applyCycleRule(s1, { mode: 'fixed', day: 1 }, '2027-01-01');
    const c = s.bills.find((b) => b.id === 'cel')!, g = s.bills.find((b) => b.id === 'gym')!;
    expect(billInCycle(c, '2027-01-01')).toBe(true);
    expect(billInCycle(c, '2026-12-08')).toBe(false);
    expect(billInCycle(g, '2027-01-01')).toBe(false);
    expect(billInCycle(g, '2026-12-08')).toBe(true);
  });

  it('valor de conta marcado para o próximo ciclo acompanha o dia 1', () => {
    const cel: FixedBill = { id: 'cel', name: 'Celular', amount: 4990, dueDay: 15, payKind: 'pixOut', variable: false, fromCycle: '0000-01-01' };
    const s1 = setBillAmount({ ...defaultSettings(), bills: [cel] }, 'cel', 5990, '2027-01-04');
    const s = applyCycleRule(s1, { mode: 'fixed', day: 1 }, '2027-01-01');
    expect(settingsForCycle(s, '2027-01-01', txns).fixedTotal).toBe(5990);
    expect(settingsForCycle(s, '2026-12-08', txns).fixedTotal).toBe(4990);
  });

  it('nada do passado é mexido', () => {
    const s1 = applyChange(defaultSettings(), { salary: 190000 }, '2026-12-04');
    const s = applyCycleRule(s1, { mode: 'fixed', day: 1 }, '2027-01-01');
    expect(s.versions.filter((v) => v.fromCycle < '2027-01-01')).toEqual(s1.versions);
    const a = cycles(txns, s, TODAY), b = cycles(txns, s1, TODAY);
    expect(a.slice(0, -1)).toEqual(b.slice(0, -1));
    expect(a[a.length - 1]).toMatchObject({ start: b[b.length - 1].start, budget: b[b.length - 1].budget });
  });

  it('mudar o dia padrão do salário "deste ciclo" vale também para uma versão futura', () => {
    const s1 = applyChange(defaultSettings(), { salary: 200000 }, '2027-01-04');
    const s = applyCycleRule(s1, { mode: 'salary', day: 6 }, changeFrom('2026-12-08', s1, 'this', 6));
    expect(cycleRuleAt(s, '2027-01')).toEqual({ mode: 'salary', day: 6 });
    expect(settingsForCycle(s, '2027-01-06', []).salary).toBe(200000);
  });
});

describe('changeFrom no modo dia fixo', () => {
  it('dia 1: as mudanças "deste ciclo" e "do próximo" começam no dia 1', () => {
    const s = fixedFromStart(1);
    expect(changeFrom('2026-12-01', s, 'this')).toBe('2026-12-01');
    expect(changeFrom('2026-12-01', s, 'next')).toBe('2027-01-01');
  });
  it('dia 20: continuam no dia 4 do mês de abertura (antes da abertura, depois da anterior)', () => {
    const s = fixedFromStart(20);
    const from = changeFrom('2026-11-20', s, 'next');
    expect(from).toBe('2026-12-04');
    const s2 = applyChange(s, { salary: 200000 }, from);
    expect(settingsForCycle(s2, '2026-11-20', []).salary).toBe(180000);
    expect(settingsForCycle(s2, '2026-12-20', []).salary).toBe(200000);
  });
});
