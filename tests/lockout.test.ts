import { describe, it, expect } from 'vitest';
import {
  emptyLockout, afterFailure, waitMs, scheduleMs, effectiveWait, formatWait, loadLockout, saveLockout, clearLockout, MAX_WAIT_MS,
} from '../src/data/lockout';
import { shouldLockAfter, LOCK_AFTER_MS } from '../src/ui/autoLock';

const T0 = Date.UTC(2026, 11, 13, 12, 0, 0);
let n = 0;
const vault = () => `gastos-lock-${n++}`;

function fakeStorage(opts: { failWrites?: boolean } = {}) {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { if (opts.failWrites) throw new Error('QuotaExceeded'); m.set(k, v); },
    removeItem: (k: string) => void m.delete(k),
    raw: m,
  };
}
const fail = (times: number, now = T0) => {
  let s = emptyLockout();
  for (let i = 0; i < times; i++) s = afterFailure(s, now);
  return s;
};

describe('lockout do PIN', () => {
  it('4 erros não travam; o 5º trava 30 s', () => {
    expect(waitMs(fail(4), T0)).toBe(0);
    const s = fail(5);
    expect(waitMs(s, T0)).toBe(30_000);
    expect(waitMs(s, T0 + 10_000)).toBe(20_000);
    expect(waitMs(s, T0 + 30_000)).toBe(0);
  });

  it('cada erro depois do 5º dobra a espera, até no máximo 1 h', () => {
    expect([5, 6, 7, 8].map(scheduleMs)).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(scheduleMs(12)).toBe(MAX_WAIT_MS);
    expect(scheduleMs(40)).toBe(3_600_000);
    expect(scheduleMs(4)).toBe(0);
    let s = fail(5);
    const t1 = T0 + 30_000;
    s = afterFailure(s, t1);
    expect(waitMs(s, t1)).toBe(60_000);
    expect(s.fails).toBe(6);
  });

  it('relógio atrasado não estica a espera; o limite é a espera do número de erros', () => {
    const s = fail(5);
    expect(waitMs(s, T0 - 3_600_000)).toBe(30_000);
  });

  it('relógio adiantado na mesma sessão não pula a espera (relógio monotônico)', () => {
    const s = fail(5);
    expect(effectiveWait(s, T0 + 3_600_000, 25_000)).toBe(25_000);
    expect(effectiveWait(s, T0 + 3_600_000, 0)).toBe(0);
    expect(effectiveWait(s, T0, 99_999_999)).toBe(30_000);
  });

  it('persiste por cofre, para um recarregamento não zerar', () => {
    const st = fakeStorage();
    const a = vault(), b = vault();
    const s = fail(5);
    saveLockout(s, a, st);
    expect(loadLockout(a, st)).toEqual(s);
    expect(loadLockout(b, st)).toEqual(emptyLockout());
    expect(waitMs(loadLockout(a, st), T0 + 1000)).toBe(29_000);
    expect([...st.raw.keys()].every((k) => k.includes(a))).toBe(true);
    expect([...st.raw.values()].join()).not.toMatch(/pin/i);
  });

  it('sem armazenamento ou com escrita falhando, a trava continua valendo na memória (falha fechada)', () => {
    const a = vault();
    saveLockout(fail(5), a, fakeStorage({ failWrites: true }));
    expect(loadLockout(a, fakeStorage()).fails).toBe(5);
    const b = vault();
    saveLockout(fail(6), b, undefined);
    expect(loadLockout(b, undefined).fails).toBe(6);
  });

  it('clearLockout zera (novo cofre ou desbloqueio)', () => {
    const st = fakeStorage();
    const a = vault();
    saveLockout(fail(7), a, st);
    clearLockout(a, st);
    expect(loadLockout(a, st)).toEqual(emptyLockout());
  });

  it('armazenamento vazio ou corrompido começa do zero', () => {
    const st = fakeStorage();
    const a = vault();
    expect(loadLockout(a, st)).toEqual(emptyLockout());
    st.setItem(`gastos.lockout:${a}`, 'x{');
    expect(loadLockout(a, st)).toEqual(emptyLockout());
    st.setItem(`gastos.lockout:${a}`, JSON.stringify({ fails: 'a', until: null }));
    expect(loadLockout(a, st)).toEqual(emptyLockout());
  });

  it('formata a espera em s, min ou h', () => {
    expect(formatWait(30_000)).toBe('30 s');
    expect(formatWait(1_200)).toBe('2 s');
    expect(formatWait(60_000)).toBe('60 s');
    expect(formatWait(61_000)).toBe('2 min');
    expect(formatWait(120_000)).toBe('2 min');
    expect(formatWait(3_540_000)).toBe('59 min');
    expect(formatWait(3_541_000)).toBe('1 h');
    expect(formatWait(3_600_000)).toBe('1 h');
  });
});

describe('trava em segundo plano', () => {
  it('trava só depois de 5 min escondido', () => {
    expect(LOCK_AFTER_MS).toBe(5 * 60 * 1000);
    expect(shouldLockAfter(null, T0)).toBe(false);
    expect(shouldLockAfter(T0, T0 + LOCK_AFTER_MS - 1)).toBe(false);
    expect(shouldLockAfter(T0, T0 + LOCK_AFTER_MS)).toBe(true);
  });
});
