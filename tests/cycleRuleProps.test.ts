// Update 6, revisão 1: propriedades da troca de regra de abertura sobre históricos e "hojes" sorteados, e o modo
// salário sem troca nenhuma igual ao de antes do Update 6 (2a15191).
import { describe, it, expect } from 'vitest';
import {
  applyCycleRule, changeFrom, cycleOf, cycles, cycleStartOf, dayStatus, ruleChangeFrom, type Cycle, type CycleRule,
} from '../src/core/budget';
import * as old from './support/budget-2a15191';
import { addDays, daysBetween } from '../src/core/dates';
import { applyChange, defaultSettings, type Settings } from '../src/core/settings';
import type { Txn } from '../src/core/model';

/** Sorteio com semente (mulberry32): o mesmo a cada execução. */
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
const pad = (k: number) => String(k).padStart(2, '0');
let n = 0;
const t = (kind: Txn['kind'], day: string, minor: number): Txn => ({
  id: `p${n++}`, source: 'statement', kind, at: `${day}T10:00`, amount: minor, currency: 'BRL', brl: minor,
  budgetClass: minor > 0 ? 'income' : 'variable', linkedIds: [], flags: [], status: 'approved',
});

/** Um histórico de 2025-03 a 2027-04: salário (às vezes fora da janela, às vezes faltando), PIX extras e gastos. */
function history(r: () => number): Txn[] {
  const out: Txn[] = [];
  for (let y = 2025, m = 3; y < 2027 || m <= 4; m === 12 ? (y++, m = 1) : m++) {
    const ym = `${y}-${pad(m)}`;
    if (r() < 0.85) out.push(t('incomePix', `${ym}-${pad(1 + Math.floor(r() * 28))}`, r() < 0.7 ? 180000 : 150000 + Math.floor(r() * 80000)));
    if (r() < 0.3) out.push(t('incomePix', `${ym}-${pad(1 + Math.floor(r() * 28))}`, 20000 + Math.floor(r() * 200000)));
    for (let k = 0; k < 3; k++) out.push(t('card', `${ym}-${pad(1 + Math.floor(r() * 28))}`, -(500 + Math.floor(r() * 9000))));
  }
  return out;
}
const randomRule = (r: () => number): CycleRule => (r() < 0.6 ? { mode: 'fixed', day: 1 + Math.floor(r() * 28) } : { mode: 'salary', day: 4 + Math.floor(r() * 9) });
const randomDay = (r: () => number) => addDays('2025-06-01', Math.floor(r() * 640));
const len = (c: Cycle) => daysBetween(c.start, c.end) + 1;

function startSettings(r: () => number): Settings {
  const s = defaultSettings();
  return r() < 0.5 ? s : applyCycleRule(s, randomRule(r), '0000-01-01');
}

describe('troca de regra "deste ciclo" / "só do próximo" (sorteio)', () => {
  it('o ciclo atual não muda de início, hoje continua nele, nenhum ciclo tem menos de 20 dias, sem buraco', () => {
    const r = rng(20261214);
    let checked = 0;
    for (let h = 0; h < 60; h++) {
      const txns = history(r);
      for (let k = 0; k < 100; k++) {
        const s = startSettings(r);
        const today = randomDay(r);
        const horizon = addDays(today, 150);
        const before = cycles(txns, s, horizon); // o mesmo horizonte dos dois lados (lançamentos depois de hoje mudam o fim previsto)
        const cur = cycleOf(today, before);
        if (!cur) continue;
        const rule = randomRule(r);
        const when = r() < 0.5 ? 'this' : 'next';
        const at = ruleChangeFrom(s, cur.start, when, rule, today);
        const s2 = applyCycleRule(s, rule, at);
        const after = cycles(txns, s2, horizon);
        const mine = cycleOf(today, after)!;
        const ctx = JSON.stringify({ h, k, today, cur, rule, when, at });
        expect(mine.start, ctx).toBe(cur.start);
        expect(mine.end >= today, ctx).toBe(true);
        if (when === 'next') expect(mine.end, ctx).toBe(cur.end);
        expect(after.filter((c) => c.start < cur.start), ctx).toEqual(before.filter((c) => c.start < cur.start));
        for (let i = 0; i < after.length; i++) {
          expect(len(after[i]) >= 20, `${ctx} ${JSON.stringify(after[i])}`).toBe(true);
          if (i + 1 < after.length) expect(addDays(after[i].end, 1), ctx).toBe(after[i + 1].start);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(5000);
  }, 60_000); // ~6.000 trocas: com a suíte toda em paralelo passa de 5 s

  it('trocas em sequência (revisão 2: inclusive dentro de um ciclo aberto "a mais"), e salário "deste ciclo" depois', () => {
    const r = rng(777);
    let checked = 0;
    for (let h = 0; h < 30; h++) {
      const txns = history(r);
      let s = startSettings(r);
      let today = randomDay(r);
      for (let k = 0; k < 8; k++) {
        today = addDays(today, Math.floor(r() * 40));
        const horizon = addDays(today, 150);
        const before = cycles(txns, s, horizon);
        const cur = cycleOf(today, before);
        if (!cur) continue;
        const rule = randomRule(r);
        const when = r() < 0.5 ? 'this' : 'next';
        const at = ruleChangeFrom(s, cur.start, when, rule, today);
        const s2 = applyCycleRule(s, rule, at);
        const after = cycles(txns, s2, horizon);
        const ctx = JSON.stringify({ h, k, today, cur, rule, when, at });
        const mine = cycleOf(today, after)!;
        expect(mine.start, ctx).toBe(cur.start);
        expect(mine.end >= today, ctx).toBe(true);
        if (when === 'next') expect(mine.end, ctx).toBe(cur.end);
        expect(after.filter((c) => c.start < cur.start), ctx).toEqual(before.filter((c) => c.start < cur.start));
        for (let i = 0; i < after.length; i++) {
          expect(len(after[i]) >= 20, `${ctx} ${JSON.stringify(after[i])}`).toBe(true);
          if (i + 1 < after.length) expect(addDays(after[i].end, 1), ctx).toBe(after[i + 1].start);
        }
        // um salário novo "deste ciclo" não mexe nos ciclos (nem no orçamento dos de antes)
        const s3 = applyChange(s2, { salary: 300000 }, changeFrom(cur.start, s2, 'this'));
        const after3 = cycles(txns, s3, horizon);
        expect(after3.map((c) => c.start), ctx).toEqual(after.map((c) => c.start));
        expect(after3.filter((c) => c.start < cur.start), ctx).toEqual(after.filter((c) => c.start < cur.start));
        s = r() < 0.5 ? s3 : s2;
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(150);
  }, 60_000);
});

describe('modo salário sem troca nenhuma: igual ao de antes do Update 6', () => {
  it('cycles, cycleStartOf, dayStatus e changeFrom batem com 2a15191', () => {
    const r = rng(4242);
    for (let h = 0; h < 80; h++) {
      const txns = history(r);
      let s = defaultSettings();
      if (r() < 0.5) s = applyChange(s, { cycleDay: 4 + Math.floor(r() * 9) }, `2026-${pad(1 + Math.floor(r() * 12))}-04`);
      if (r() < 0.5) s = applyChange(s, { salary: 150000 + Math.floor(r() * 80000) }, `2025-${pad(1 + Math.floor(r() * 12))}-04`);
      const today = randomDay(r);
      expect(cycles(txns, s, today)).toEqual(old.cycles(txns, s, today));
      const a = cycleStartOf(txns, s), b = old.cycleStartOf(txns, s);
      for (let d = 0; d < 5; d++) { const day = randomDay(r); expect(a(day)).toBe(b(day)); }
      expect(dayStatus(today, txns, s)).toEqual(old.dayStatus(today, txns, s));
      const cur = cycleOf(today, cycles(txns, s, today))!;
      for (const w of ['this', 'next'] as const) expect(changeFrom(cur.start, s, w)).toBe(old.changeFrom(cur.start, s, w));
    }
  }, 60_000);
});
