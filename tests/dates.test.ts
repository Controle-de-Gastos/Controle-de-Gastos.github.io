import { describe, it, expect } from 'vitest';
import { excelSerialToLocal, dayOf, addDays, daysBetween, weekdayMon0 } from '../src/core/dates';

describe('dates', () => {
  it('converte serial Excel em texto local, truncando segundos', () => {
    expect(excelSerialToLocal(46336.82886574074)).toBe('2026-11-10T19:53');
    expect(excelSerialToLocal(46327.44332175926)).toBe('2026-11-01T10:38');
  });
  it('trunca (não arredonda) os segundos', () => {
    // 10:38:59.9 deve virar 10:38
    expect(excelSerialToLocal(46327 + (10 * 3600 + 38 * 60 + 59.9) / 86400)).toBe('2026-11-01T10:38');
  });
  it('dayOf pega a parte da data', () => {
    expect(dayOf('2026-11-10T19:53')).toBe('2026-11-10');
  });
  it('addDays cruza mês, ano e bissexto', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('daysBetween', () => {
    expect(daysBetween('2026-12-10', '2027-01-09')).toBe(30);
    expect(daysBetween('2027-01-09', '2026-12-10')).toBe(-30);
  });
  it('weekdayMon0', () => {
    expect(weekdayMon0('2026-12-13')).toBe(6); // domingo
    expect(weekdayMon0('2026-12-14')).toBe(0); // segunda
  });
});
