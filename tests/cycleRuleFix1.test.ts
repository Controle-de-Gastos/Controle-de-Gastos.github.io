// Update 6, revisão 1: mudanças marcadas para depois não desfazem as de agora; o dia padrão do salário não cancela
// uma troca marcada para o dia fixo; sugestão de salário pelo ciclo; dia fixo sempre de 1 a 28.
import { describe, it, expect } from 'vitest';
import { applyCycleRule, changeFrom, cycleOf, cycleRuleAt, cycles, ruleChangeFrom } from '../src/core/budget';
import { applyChange, defaultSettings, settingsForCycle, type Settings } from '../src/core/settings';
import { suggestions } from '../src/core/recurring';
import { scheduledRule } from '../src/ui/ajustesView';
import type { Kind, Txn } from '../src/core/model';

let n = 0;
const txn = (kind: Kind, day: string, minor: number): Txn => ({
  id: `f${n++}`, source: 'statement', kind, at: `${day}T10:00`, amount: minor, currency: 'BRL', brl: minor,
  budgetClass: minor > 0 ? 'income' : 'variable', linkedIds: [], flags: [], status: 'approved',
});
const pix = (day: string, minor = 180000) => txn('incomePix', day, minor);
const spend = (day: string) => txn('card', day, -1000);

describe('applyChange: o valor novo segue nas versões de depois que só copiavam o antigo', () => {
  it('dia fixo 1 "deste ciclo" e depois salário 2.000 "deste ciclo": os ciclos de 1 jan e 1 fev ficam com 2.000', () => {
    const TODAY = '2026-12-14';
    const txns = [pix('2026-11-07'), pix('2026-12-08'), spend('2026-12-12')];
    const s0 = defaultSettings();
    const cur = cycleOf(TODAY, cycles(txns, s0, TODAY))!;
    const rule = { mode: 'fixed' as const, day: 1 };
    const s1 = applyCycleRule(s0, rule, ruleChangeFrom(s0, cur.start, 'this', rule, TODAY));
    const s2 = applyChange(s1, { salary: 200000 }, changeFrom(cur.start, s1, 'this'));
    expect(settingsForCycle(s2, cur.start, txns).salary).toBe(200000);
    expect(settingsForCycle(s2, '2027-01-01', txns).salary).toBe(200000);
    expect(settingsForCycle(s2, '2027-02-01', txns).salary).toBe(200000);
    expect(cycleRuleAt(s2, '2027-02')).toEqual({ mode: 'fixed', day: 1 });
  });

  it('um valor diferente marcado de propósito para depois fica', () => {
    const a = applyChange(defaultSettings(), { salary: 220000 }, '2027-02-04');
    const b = applyChange(a, { salary: 200000, savings: { type: 'abs', value: 50000 } }, '2026-12-04');
    expect(settingsForCycle(b, '2027-01-10', []).salary).toBe(200000);
    expect(settingsForCycle(b, '2027-02-10', []).salary).toBe(220000);
    expect(settingsForCycle(b, '2027-02-10', []).savings).toBe(50000); // o guardar era cópia: segue
  });

  it('depois de um valor diferente, uma volta ao antigo de propósito também fica', () => {
    let s = applyChange(defaultSettings(), { salary: 220000 }, '2027-02-04');
    s = applyChange(s, { salary: 180000 }, '2027-03-04');
    s = applyChange(s, { salary: 200000 }, '2026-12-04');
    expect([settingsForCycle(s, '2027-01-10', []).salary, settingsForCycle(s, '2027-02-10', []).salary, settingsForCycle(s, '2027-03-10', []).salary])
      .toEqual([200000, 220000, 180000]);
  });
});

describe('dia padrão do salário não cancela uma troca marcada para o dia fixo', () => {
  it('dia fixo 1 "do próximo" e depois dia padrão 8 "deste ciclo": fevereiro continua no dia fixo', () => {
    const TODAY = '2026-12-14';
    const txns = [pix('2026-11-07'), pix('2026-12-08'), spend('2026-12-12')];
    const s0 = defaultSettings();
    const cs = cycles(txns, s0, TODAY);
    const cur = cycleOf(TODAY, cs)!;
    const rule = { mode: 'fixed' as const, day: 1 };
    const s1 = applyCycleRule(s0, rule, ruleChangeFrom(s0, cur.start, 'next', rule, TODAY));
    expect(cycleRuleAt(s1, '2027-02')).toEqual({ mode: 'fixed', day: 1 });
    const s2 = applyChange(s1, { cycleDay: 8 }, changeFrom(cur.start, s1, 'this', 8));
    expect(cycleRuleAt(s2, '2026-12')).toEqual({ mode: 'salary', day: 8 });
    expect(cycleRuleAt(s2, '2027-01')).toEqual({ mode: 'salary', day: 8 });
    expect(cycleRuleAt(s2, '2027-02')).toEqual({ mode: 'fixed', day: 1 });
  });
});

describe('sugestão de salário no dia fixo compara com o salário do ciclo', () => {
  it('dia fixo 20, salário mudado "deste ciclo": o PIX antigo de 8 nov (ciclo de 20 out) não vira sugestão', () => {
    const s0 = applyCycleRule(defaultSettings(), { mode: 'fixed', day: 20 }, '0000-01-01');
    const s = applyChange(s0, { salary: 200000 }, changeFrom('2026-11-20', s0, 'this'));
    const txns = [pix('2026-10-08'), pix('2026-11-08'), spend('2026-11-25')];
    const cs = cycles(txns, s, '2026-11-25');
    expect(cs.map((c) => c.start)).toEqual(['2026-09-20', '2026-10-20', '2026-11-20']);
    expect(suggestions(txns, s, cs).filter((x) => x.type === 'salaryChanged')).toEqual([]);
  });
});

describe('dia fixo fora de 1 a 28 (backup mexido)', () => {
  it('fica entre 1 e 28', () => {
    const at = (fixedDay: number): Settings => ({ ...defaultSettings(), versions: [{ ...defaultSettings().versions[0], cycleMode: 'fixed', fixedDay }] });
    expect(cycleRuleAt(at(31), '2027-02')).toEqual({ mode: 'fixed', day: 28 });
    expect(cycleRuleAt(at(-3), '2027-02')).toEqual({ mode: 'fixed', day: 1 });
    expect(cycleRuleAt(at(7.6), '2027-02')).toEqual({ mode: 'fixed', day: 7 });
    expect(cycleRuleAt(at(Number.NaN), '2027-02')).toEqual({ mode: 'salary', day: 10 });
    expect(cycles([spend('2027-02-27')], at(31), '2027-02-27').map((c) => c.start)).toEqual(['2027-01-28']);
  });
});

describe('troca de regra por cima de outra marcada no mesmo mês (revisão 1, navegador)', () => {
  it('dia 1 marcado para 1 jan e depois dia 28 a partir de 4 jan: janeiro inteiro fica com a regra nova', () => {
    const a = applyCycleRule(defaultSettings(), { mode: 'fixed', day: 1 }, '2027-01-01');
    const b = applyCycleRule(a, { mode: 'fixed', day: 28 }, { from: '2027-01-04', opensFrom: '2027-01-28' });
    expect(b.versions.filter((v) => v.fromCycle.startsWith('2027-01')).every((v) => v.fixedDay === 28 && v.opensFrom === '2027-01-28')).toBe(true);
    expect(scheduledRule(b, '2026-12-10', [])).toBe('A partir de 28 jan: sempre no dia 28 (este ciclo fica com 49 dias)');
  });
});
