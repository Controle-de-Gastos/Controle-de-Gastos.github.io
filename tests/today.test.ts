import { describe, it, expect } from 'vitest';
import { dayInSaoPaulo, msToNextDayInSaoPaulo } from '../src/ui/today';

describe('hoje no fuso de São Paulo', () => {
  it('o dia é o de São Paulo (UTC−3), não o do aparelho', () => {
    expect(dayInSaoPaulo(new Date('2026-12-14T02:30:00Z'))).toBe('2026-12-13');
    expect(dayInSaoPaulo(new Date('2026-12-14T03:00:00Z'))).toBe('2026-12-14');
    expect(dayInSaoPaulo(new Date('2027-01-01T02:59:59Z'))).toBe('2026-12-31');
  });

  it('tempo até a próxima meia-noite de São Paulo (com meio segundo de folga)', () => {
    expect(msToNextDayInSaoPaulo(new Date('2026-12-14T02:30:00Z'))).toBe(30 * 60 * 1000 + 500);
    expect(msToNextDayInSaoPaulo(new Date('2026-12-14T03:00:00.250Z'))).toBe(24 * 3600 * 1000 - 250 + 500);
  });
});
