// Update 6, revisão 3: o que estava marcado "do próximo" antes de uma troca que abre ainda neste mês vale do ciclo novo
// (o de 28 dez), na mesma ordem ou na outra; dia padrão do salário na linha "A partir de …"; aviso de ciclo longo.
import { describe, it, expect } from 'vitest';
import { applyCycleRule, changeFrom, changeUntil, cycleOf, cycles, ruleChangeFrom, type CycleRule } from '../src/core/budget';
import { addDays } from '../src/core/dates';
import { applyChange, defaultSettings, settingsForCycle, type FixedBill, type Settings } from '../src/core/settings';
import type { Txn } from '../src/core/model';
import { ruleChoice, scheduledRule } from '../src/ui/ajustesView';

let n = 0;
const spend = (day: string): Txn => ({
  id: `h${n++}`, source: 'statement', kind: 'card', at: `${day}T10:00`, amount: -1000, currency: 'BRL', brl: -1000,
  budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved',
});
const rent: FixedBill = { id: 'aluguel', name: 'Aluguel', amount: 100000, dueDay: 5, payKind: 'pixOut', variable: false, fromCycle: '2026-01-01' };
const fixedSettings = (day: number): Settings => {
  const s = defaultSettings();
  return { ...s, bills: [rent], versions: s.versions.map((v) => ({ ...v, cycleMode: 'fixed' as const, fixedDay: day })) };
};
/** Salário "do próximo" (2.500) e fim do aluguel "do próximo", a partir do ciclo que começa em `start`. */
const scheduleNext = (s: Settings, start: string): Settings => {
  const a = applyChange(s, { salary: 250000 }, changeFrom(start, s, 'next'));
  const until = changeUntil(start, a, 'next');
  return { ...a, bills: a.bills.map((b) => (b.id === 'aluguel' ? { ...b, toCycle: until } : b)) };
};
const view = (s: Settings, txns: Txn[], until: string) => cycles(txns, s, until).map((c) => {
  const cs = settingsForCycle(s, c.start, txns);
  return `${c.start}..${c.end} ${cs.salary} [${cs.bills.map((b) => b.id).join(',')}]`;
});

describe('marcado "do próximo" antes da troca que abre ainda neste mês (revisão 3)', () => {
  const TODAY = '2026-12-15';
  const txns = [spend('2026-11-10'), spend('2026-12-05')];
  const rule: CycleRule = { mode: 'fixed', day: 28 };

  it('dia 1, ciclo de 1 dez, salário 2.500 e fim do aluguel "do próximo", depois dia 28 "deste ciclo": valem de 28 dez', () => {
    const s0 = fixedSettings(1);
    const s1 = scheduleNext(s0, '2026-12-01');
    const s2 = applyCycleRule(s1, rule, ruleChangeFrom(s1, '2026-12-01', 'this', rule, TODAY));
    expect(view(s2, txns, '2027-02-10')).toEqual([
      '2026-11-01..2026-11-30 180000 [aluguel]',
      '2026-12-01..2026-12-27 180000 [aluguel]',
      '2026-12-28..2027-01-27 250000 []',
      '2027-01-28..2027-02-27 250000 []',
    ]);
    // na ordem contrária, o mesmo
    const r1 = applyCycleRule(s0, rule, ruleChangeFrom(s0, '2026-12-01', 'this', rule, TODAY));
    expect(view(scheduleNext(r1, '2026-12-01'), txns, '2027-02-10')).toEqual(view(s2, txns, '2027-02-10'));
  });
});

/** Sorteio com semente (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('valor e troca de regra em qualquer ordem dão os mesmos ciclos para cada valor (sorteio, revisão 3)', () => {
  it('salário e fim de conta "deste ciclo"/"do próximo" antes ou depois da troca', () => {
    const r = rng(31337);
    let checked = 0;
    for (let k = 0; k < 1500; k++) {
      const pix: Txn[] = [];
      for (let m = 1; m <= 12; m++) {
        const ym = `2026-${String(m).padStart(2, '0')}`;
        if (r() < 0.8) pix.push({ ...spend(`${ym}-${String(4 + Math.floor(r() * 9)).padStart(2, '0')}`), kind: 'incomePix', amount: 180000, brl: 180000, budgetClass: 'income' });
        pix.push(spend(`${ym}-${String(1 + Math.floor(r() * 28)).padStart(2, '0')}`));
      }
      const s0: Settings = r() < 0.5 ? { ...defaultSettings(), bills: [rent] } : fixedSettings(1 + Math.floor(r() * 28));
      const today = addDays('2026-10-01', Math.floor(r() * 90));
      const cur = cycleOf(today, cycles(pix, s0, today));
      if (!cur) continue;
      const rule: CycleRule = r() < 0.75 ? { mode: 'fixed', day: 1 + Math.floor(r() * 28) } : { mode: 'salary', day: 4 + Math.floor(r() * 9) };
      const ruleWhen = r() < 0.5 ? 'this' : 'next';
      const valueWhen = r() < 0.5 ? 'this' : 'next';
      const value = (s: Settings): Settings => {
        const a = applyChange(s, { salary: 250000 }, changeFrom(cur.start, s, valueWhen));
        const until = changeUntil(cur.start, a, valueWhen);
        return { ...a, bills: a.bills.map((b) => ({ ...b, toCycle: until })) };
      };
      const ruled = (s: Settings) => applyCycleRule(s, rule, ruleChangeFrom(s, cur.start, ruleWhen, rule, today));
      const horizon = addDays(today, 200);
      const a = view(ruled(value(s0)), pix, horizon);
      const b = view(value(ruled(s0)), pix, horizon);
      expect(a, JSON.stringify({ k, today, cur, rule, ruleWhen, valueWhen, s0: s0.versions })).toEqual(b);
      checked++;
    }
    expect(checked).toBeGreaterThan(1000);
  }, 60_000);
});

describe('aviso de ciclo longo, conforme a outra opção (revisão 3)', () => {
  const W = 'Contas fixas que vencem duas vezes nesse ciclo vão contar a segunda vez como gasto do dia a dia.';
  const s = defaultSettings();
  const current = { start: '2026-12-10' };

  it('"Só do próximo" nunca sugere a si mesma', () => {
    const t = ruleChoice([], s, '2026-12-14', current, { mode: 'fixed', day: 28 }, 'next').text;
    expect(t.endsWith(`${W} Se preferir, escolha um dia mais próximo do atual.`)).toBe(true);
  });

  it('"Deste ciclo" sugere "Só do próximo" só quando ela fica com até 31 dias', () => {
    // dia 1 em 2 jan: este vai até 31 jan (53 dias); o próximo, 10 a 31 jan (22): sugere
    expect(ruleChoice([], s, '2027-01-02', current, { mode: 'fixed', day: 1 }, 'this').text
      .endsWith(`${W} Se preferir, escolha 'Só do próximo' ou um dia mais próximo do atual.`)).toBe(true);
    // dia 28 em 14 dez: os dois passam de 31 dias: não sugere
    expect(ruleChoice([], s, '2026-12-14', current, { mode: 'fixed', day: 28 }, 'this').text
      .endsWith(`${W} Se preferir, escolha um dia mais próximo do atual.`)).toBe(true);
  });
});

describe('linha da troca marcada quando só muda o dia padrão do salário (revisão 3)', () => {
  it('"Dia padrão do ciclo: 10 → 6 a partir de jan/2027"', () => {
    const s = applyChange(defaultSettings(), { cycleDay: 6 }, '2027-01-04');
    expect(scheduledRule(s, '2026-12-10', [])).toBe('Dia padrão do ciclo: 10 → 6 a partir de jan/2027');
  });
});
