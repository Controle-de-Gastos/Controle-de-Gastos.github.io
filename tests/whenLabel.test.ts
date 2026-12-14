// Face do campo "Quando" da folha de registro: data e hora em português, 24 h, lidas da própria string (sem fuso).
import { describe, it, expect } from 'vitest';
import { dayFace, whenLabel } from '../src/ui/fmt';

describe('whenLabel', () => {
  it('"AAAA-MM-DDTHH:mm" vira "8 dez 2026 · 14:57"', () => {
    expect(whenLabel('2026-12-08T14:57')).toBe('8 dez 2026 · 14:57');
    expect(whenLabel('2027-01-31T00:05')).toBe('31 jan 2027 · 00:05');
    expect(whenLabel('2026-03-01T23:59:30')).toBe('1 mar 2026 · 23:59');
  });
  it('valor vazio ou fora do formato: texto vazio (o campo mostra "Escolher")', () => {
    expect(whenLabel('')).toBe('');
    expect(whenLabel('2026-13-01T10:00')).toBe('');
    expect(whenLabel('ontem')).toBe('');
  });
});

describe('dayFace', () => {
  it('"AAAA-MM-DD" vira "13 dez 2026"; vazio ou fora do formato, texto vazio', () => {
    expect(dayFace('2026-12-13')).toBe('13 dez 2026');
    expect(dayFace('2027-01-01')).toBe('1 jan 2027');
    expect(dayFace('')).toBe('');
    expect(dayFace('2026-13-01')).toBe('');
  });
});
