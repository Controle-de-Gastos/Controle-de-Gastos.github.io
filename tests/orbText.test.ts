import { describe, it, expect } from 'vitest';
import { GLOW_TOP, glowScale, lineDry, splitRest, surfacePx } from '../src/ui/orbText';

describe('surfacePx: altura da superfície do líquido na caixa da bolha', () => {
  it('cheia no topo do círculo, vazia no fundo (viewBox 220, círculo de raio 100)', () => {
    expect(surfacePx(1, 220)).toBeCloseTo(10, 6);
    expect(surfacePx(0, 220)).toBeCloseTo(210, 6);
    expect(surfacePx(0.5, 218)).toBeCloseTo((110 * 218) / 220, 6);
    expect(surfacePx(2, 220)).toBeCloseTo(10, 6); // fora de 0…1 fica no limite
  });
});

describe('lineDry: a linha de texto está sobre a parte vazia (escura) da bolha', () => {
  it('líquido baixo (o caso do iPhone: 6% do ciclo): todas as linhas ficam claras', () => {
    const f = 4090 / 66272;
    expect(lineDry(58, f, 218)).toBe(true);
    expect(lineDry(79, f, 218)).toBe(true);
    expect(lineDry(142, f, 218)).toBe(true);
  });
  it('líquido cheio: todas as linhas sobre o líquido mantêm a tinta da paleta', () => {
    expect(lineDry(58, 1, 218)).toBe(false);
    expect(lineDry(142, 1, 218)).toBe(false);
  });
  it('a superfície cortando a linha (ou logo acima, com a onda): conta como seca', () => {
    const f = 0.6; // superfície em ~89 px
    expect(lineDry(58, f, 218)).toBe(true);
    expect(lineDry(79, f, 218)).toBe(true);
    expect(lineDry(92, f, 218)).toBe(true); // só 3 px abaixo: a onda passa por cima
    expect(lineDry(142, f, 218)).toBe(false);
  });
});

describe('splitRest: "restam R$ X de Y" em dois pedaços que podem quebrar linha', () => {
  it('quebra no último " de "', () => {
    expect(splitRest('restam R$ 1.234,56 de 1.800,00')).toEqual(['restam R$ 1.234,56', 'de 1.800,00']);
    expect(splitRest('R$ 10,00 acima de 662,72')).toEqual(['R$ 10,00 acima', 'de 662,72']);
  });
  it('sem " de ": um pedaço só', () => {
    expect(splitRest('sem orçamento')).toEqual(['sem orçamento']);
  });
});

describe('glowScale: brilho atrás da bolha, da superfície até embaixo, animado só por transform', () => {
  // caixa fixa do brilho: topo em GLOW_TOP % (o mais alto, bolha cheia) e fundo em 126 % da bolha
  const topOf = (f: number) => 126 - glowScale(f) * (126 - GLOW_TOP);
  it('cheia: a caixa inteira (topo 12 % acima da superfície)', () => {
    expect(glowScale(1)).toBeCloseTo(1, 6);
    expect(topOf(1)).toBeCloseTo(100 * surfacePx(1, 220) / 220 - 12, 6);
  });
  it('pela metade: o topo acompanha a superfície', () => {
    expect(topOf(0.8)).toBeCloseTo(100 * surfacePx(0.8, 220) / 220 - 12, 6);
  });
  it('quase vazia: o topo para em 30 % (o brilho nunca vira uma faixa fina embaixo)', () => {
    expect(topOf(0)).toBeCloseTo(30, 6);
    expect(topOf(0.2)).toBeCloseTo(30, 6);
    expect(glowScale(-1)).toBeCloseTo(glowScale(0), 6);
    expect(glowScale(5)).toBeCloseTo(1, 6);
  });
});
