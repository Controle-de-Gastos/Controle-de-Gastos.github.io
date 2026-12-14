import { describe, it, expect } from 'vitest';
import { toMinor, formatBRL, formatCLP, formatUSD, parseNumberPtBr } from '../src/core/money';

describe('money', () => {
  it('formatBRL', () => {
    expect(formatBRL(9432)).toBe('R$ 94,32');
    expect(formatBRL(-66272)).toBe('-R$ 662,72');
    expect(formatBRL(123456)).toBe('R$ 1.234,56');
    expect(formatBRL(5)).toBe('R$ 0,05');
    expect(formatBRL(0)).toBe('R$ 0,00');
  });
  it('formatCLP e formatUSD', () => {
    expect(formatCLP(1621345)).toBe('16.213 CLP');
    expect(formatCLP(-1621345)).toBe('-16.213 CLP');
    expect(formatUSD(463)).toBe('US$ 4,63');
    expect(formatUSD(-463)).toBe('-US$ 4,63');
  });
  it('parseNumberPtBr', () => {
    expect(parseNumberPtBr('16.213,45')).toBe(16213.45);
    expect(parseNumberPtBr('94,32')).toBe(94.32);
    expect(parseNumberPtBr('18.000')).toBe(18000);
    expect(parseNumberPtBr('18000')).toBe(18000);
    expect(parseNumberPtBr('18,5')).toBe(18.5);
    expect(parseNumberPtBr('18.5')).toBe(18.5);
    expect(parseNumberPtBr('1.234.567')).toBe(1234567);
    expect(parseNumberPtBr('abc')).toBeNull();
    expect(parseNumberPtBr('')).toBeNull();
  });
  it('toMinor arredonda meio para longe de zero', () => {
    expect(toMinor(-25101.22)).toBe(-2510122);
    expect(toMinor(4.63)).toBe(463);
    expect(toMinor(0.005)).toBe(1);
    expect(toMinor(-0.005)).toBe(-1);
    expect(toMinor(1.005)).toBe(101);
  });
});
