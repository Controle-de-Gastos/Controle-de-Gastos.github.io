// Update 6, revisão 2: Ajustes sem lançamentos não quebra; `opensFrom` mexido é ignorado; a regra nova pode abrir ainda
// no mês do ciclo atual (transição mais curta); aviso de ciclo longo; e a limitação
// conhecida (conta mensal paga duas vezes num ciclo longo de transição) documentada.
import { describe, it, expect } from 'vitest';
import {
  applyCycleRule, changeFrom, cycleOf, cycleRuleOf, cycles, dayStatus, ruleChangeFrom, type CycleRule,
} from '../src/core/budget';
import { applyChange, defaultSettings, settingsForCycle, type FixedBill, type Settings } from '../src/core/settings';
import { ruleChoice, scheduledRule, LONG_CYCLE_WARNING_DAY } from '../src/ui/ajustesView';
import type { Kind, Txn } from '../src/core/model';

let n = 0;
const txn = (kind: Kind, day: string, minor: number, extra: Partial<Txn> = {}): Txn => ({
  id: `g${n++}`, source: 'statement', kind, at: `${day}T10:00`, amount: minor, currency: 'BRL', brl: minor,
  budgetClass: minor > 0 ? 'income' : 'variable', linkedIds: [], flags: [], status: 'approved', ...extra,
});
const pix = (day: string, minor = 180000) => txn('incomePix', day, minor);
const spend = (day: string) => txn('card', day, -1000);
const fixedSettings = (day: number): Settings => {
  const s = defaultSettings();
  return { ...s, versions: s.versions.map((v) => ({ ...v, cycleMode: 'fixed' as const, fixedDay: day })) };
};
const starts = (txns: Txn[], s: Settings, until: string) => cycles(txns, s, until).map((c) => `${c.start}..${c.end}`);

const RULES: CycleRule[] = [
  ...Array.from({ length: 28 }, (_, i) => ({ mode: 'fixed' as const, day: i + 1 })),
  ...Array.from({ length: 9 }, (_, i) => ({ mode: 'salary' as const, day: i + 4 })),
];

describe('Ajustes sem lançamentos (ou com poucos) não quebra (revisão 2)', () => {
  const TODAY = '2026-12-14';
  const histories: [string, Txn[]][] = [
    ['sem lançamentos', []],
    ['um lançamento', [spend('2026-12-12')]],
    ['só no passado', [pix('2026-09-08'), spend('2026-09-20'), pix('2026-10-08')]],
  ];
  for (const [name, txns] of histories) {
    it(`${name}: todas as regras, "deste ciclo" e "do próximo"`, () => {
      const s = defaultSettings();
      const cs = cycles(txns, s, TODAY);
      const current = cycleOf(TODAY, cs) ?? cs[cs.length - 1];
      for (const rule of RULES) for (const when of ['this', 'next'] as const) {
        const { text } = ruleChoice(txns, s, TODAY, current, rule, when);
        expect(text).toMatch(when === 'this' ? new RegExp(`^Este ciclo vai de ${current.start === '2026-12-10' ? '10 dez' : ''}`) : /^Este ciclo fica como está\. O próximo vai de /);
      }
    });
  }

  it('"do próximo" mostra o próximo ciclo de verdade (10 jan a 31 jan), não um depois dele', () => {
    const s = defaultSettings();
    const current = cycleOf(TODAY, cycles([], s, TODAY))!;
    expect(current.start).toBe('2026-12-10');
    expect(ruleChoice([], s, TODAY, current, { mode: 'fixed', day: 1 }, 'next').text)
      .toBe('Este ciclo fica como está. O próximo vai de 10 jan a 31 jan (previsto, 22 dias: ciclo mais curto que o normal; o orçamento do mês é o mesmo). Depois, o ciclo abre sempre no dia 1.');
  });
});

describe('opensFrom mexido (backup) é ignorado (revisão 2)', () => {
  for (const bad of ['amanhã', '2027-13-01', '2027-1-28', '9999-01-01', '2031-01-01']) {
    it(`"${bad}"`, () => {
      const s0 = fixedSettings(1);
      const s = { ...s0, versions: s0.versions.map((v) => ({ ...v, opensFrom: bad })) };
      expect(starts([spend('2026-12-05')], s, '2027-02-10')).toEqual(starts([spend('2026-12-05')], s0, '2027-02-10'));
    });
  }
});

describe('a regra nova pode abrir ainda no mês do ciclo atual (revisão 2)', () => {
  const txns = [spend('2026-11-10'), spend('2026-12-05')];
  const rule28: CycleRule = { mode: 'fixed', day: 28 };

  it('começo 1 dez, hoje 15 dez, dia 28 "deste ciclo": abre em 28 dez (27 dias), não 28 jan', () => {
    const s = fixedSettings(1);
    const at = ruleChangeFrom(s, '2026-12-01', 'this', rule28, '2026-12-15');
    expect(at).toEqual({ from: '2027-01-04', opensFrom: '2026-12-28', early: '2026-12-28' });
    const s2 = applyCycleRule(s, rule28, at);
    expect(starts(txns, s2, '2027-02-10')).toEqual([
      '2026-11-01..2026-11-30', '2026-12-01..2026-12-27', '2026-12-28..2027-01-27', '2027-01-28..2027-02-27',
    ]);
    expect(cycleRuleOf(s2, '2026-12-01')).toEqual({ mode: 'fixed', day: 1 });
    expect(cycleRuleOf(s2, '2026-12-28')).toEqual(rule28);
    // mudanças "deste ciclo" no ciclo de 28 dez não mexem no de 1 dez; "do próximo" no de 1 dez vale do de 28 dez
    expect(changeFrom('2026-12-28', s2, 'this')).toBe('2026-12-28');
    expect(changeFrom('2026-12-01', s2, 'next')).toBe('2026-12-28');
    const s3 = applyChange(s2, { salary: 200000 }, changeFrom('2026-12-28', s2, 'this'));
    expect(settingsForCycle(s3, '2026-12-01', txns).salary).toBe(180000);
    expect(settingsForCycle(s3, '2026-12-28', txns).salary).toBe(200000);
    expect(settingsForCycle(s3, '2027-01-28', txns).salary).toBe(200000);
    expect(starts(txns, s3, '2027-02-10')).toEqual(starts(txns, s2, '2027-02-10'));
  });

  it('só quando é depois de hoje e com 20 dias ou mais', () => {
    const s = fixedSettings(1);
    expect(ruleChangeFrom(s, '2026-12-01', 'this', rule28, '2026-12-28').opensFrom).toBe('2027-01-28');
    expect(ruleChangeFrom(s, '2026-12-01', 'this', { mode: 'fixed', day: 20 }, '2026-12-07').opensFrom).toBe('2027-01-20');
    expect(ruleChangeFrom(s, '2026-12-01', 'this', { mode: 'fixed', day: 21 }, '2026-12-07').opensFrom).toBe('2026-12-21');
    expect(ruleChangeFrom(s, '2026-12-01', 'this', { mode: 'salary', day: 10 }, '2026-12-07').opensFrom).toBe('2027-01-04');
  });

  it('pelo salário em 8 dez, hoje 10 dez, dia 28: abre em 28 dez (20 dias)', () => {
    const t = [pix('2026-11-09'), pix('2026-12-08'), spend('2026-12-09')];
    const s = defaultSettings();
    const at = ruleChangeFrom(s, '2026-12-08', 'this', rule28, '2026-12-10');
    expect(at.opensFrom).toBe('2026-12-28');
    expect(starts(t, applyCycleRule(s, rule28, at), '2027-01-30').slice(-3)).toEqual([
      '2026-12-08..2026-12-27', '2026-12-28..2027-01-27', '2027-01-28..2027-02-27',
    ]);
  });

  it('"do próximo": dia 1 para 28 a partir de 1 dez abre em 28 jan; o ciclo atual fica igual', () => {
    const s = fixedSettings(1);
    const at = ruleChangeFrom(s, '2026-12-01', 'next', rule28, '2026-12-15');
    expect(at).toEqual({ from: '2027-02-04', opensFrom: '2027-01-28', early: '2027-01-28' });
    expect(starts(txns, applyCycleRule(s, rule28, at), '2027-02-10').slice(1)).toEqual([
      '2026-12-01..2026-12-31', '2027-01-01..2027-01-27', '2027-01-28..2027-02-27',
    ]);
  });
});

describe('prévia: aviso quando o ciclo de transição passa de 31 dias, nas duas opções (revisão 2)', () => {
  const TODAY = '2026-12-14';
  it('dia 28 a partir de 10 dez (49 dias) e "do próximo" (passa de 31 também)', () => {
    const s = defaultSettings();
    const current = cycleOf(TODAY, cycles([], s, TODAY))!;
    const a = ruleChoice([], s, TODAY, current, { mode: 'fixed', day: 28 }, 'this').text;
    expect(a).toBe(`Este ciclo vai de 10 dez a 27 jan (49 dias: ciclo mais longo que o normal; o orçamento do mês é o mesmo). Depois, o ciclo abre sempre no dia 28. ${LONG_CYCLE_WARNING_DAY}`);
    const b = ruleChoice([], s, TODAY, current, { mode: 'fixed', day: 15 }, 'next').text;
    expect(b).toContain('36 dias');
    expect(b.endsWith(LONG_CYCLE_WARNING_DAY)).toBe(true);
    expect(ruleChoice([], s, TODAY, current, { mode: 'fixed', day: 9 }, 'next').text).not.toContain('Contas fixas');
  });

  it('a linha "A partir de …" diz quantos dias tem o ciclo de transição', () => {
    const s = defaultSettings();
    const current = cycleOf(TODAY, cycles([], s, TODAY))!;
    const c = ruleChoice([], s, TODAY, current, { mode: 'fixed', day: 28 }, 'this');
    expect(scheduledRule(c.settings, current.start, [])).toBe('A partir de 28 jan: sempre no dia 28 (este ciclo fica com 49 dias)');
    const d = ruleChoice([], s, TODAY, current, { mode: 'fixed', day: 15 }, 'next');
    expect(scheduledRule(d.settings, current.start, [])).toBe('A partir de 15 fev: sempre no dia 15 (o próximo ciclo fica com 36 dias)');
  });
});

describe('limitação conhecida (avisada na prévia): conta mensal paga duas vezes num ciclo de transição longo', () => {
  it('o segundo pagamento da conta no mesmo ciclo conta como gasto do dia a dia', () => {
    const bill: FixedBill = { id: 'aluguel', name: 'Aluguel', amount: 100000, dueDay: 5, payKind: 'pixOut', variable: false, fromCycle: '2026-01-01' };
    const s0: Settings = { ...fixedSettings(1), bills: [bill] };
    const rule: CycleRule = { mode: 'fixed', day: 28 };
    const s = applyCycleRule(s0, rule, ruleChangeFrom(s0, '2026-12-01', 'this', rule, '2026-12-30')); // ciclo de 1 dez a 27 jan (58 dias)
    const paid = (day: string) => txn('pixOut', day, -100000, { budgetClass: 'fixed', fixedBillId: 'aluguel' });
    const txns = [paid('2026-12-05'), paid('2027-01-05')];
    const st = dayStatus('2027-01-06', txns, s);
    expect(st.cycle.start).toBe('2026-12-01');
    expect(st.cycle.days).toBe(58);
    expect(st.spentByDay['2027-01-05']).toBe(100000); // o segundo aluguel virou gasto variável
    expect(st.spentByDay['2026-12-05'] ?? 0).toBe(0);
  });
});
