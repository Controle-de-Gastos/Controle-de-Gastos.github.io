import { describe, it, expect } from 'vitest';
import { fitStage, orbInStage, stageToScreen, orbRectFromBox } from '../src/ui/stageFit';

describe('stageFit', () => {
  it('sem a bolha: o palco de 300 × 630 cabe e fica centralizado', () => {
    expect(fitStage(375, 812)).toEqual({ k: 1.25, x: 0, y: 12.25 });
    const f = fitStage(390, 844);
    expect(f.k).toBeCloseTo(1.3, 6);
    expect(f.x).toBeCloseTo(0, 6);
    expect(f.y).toBeCloseTo((844 - 630 * 1.3) / 2, 6);
  });

  it('com a bolha: o centro do palco (x = 150) cai sobre o centro da bolha', () => {
    for (const [w, h, cx] of [[375, 812, 187.6], [390, 844, 187.5], [430, 932, 207.5]]) {
      const f = fitStage(w, h, cx);
      expect(f.x + 150 * f.k).toBeCloseTo(cx, 6);
    }
  });

  it('caixa da bolha na tela → centro e raio do círculo (r 100 no viewBox 220)', () => {
    expect(orbRectFromBox(78.6, 60.4, 218)).toEqual({ cx: 187.6, cy: 169.4, r: (218 * 100) / 220 });
  });

  it('a bolha em unidades do palco volta para o mesmo lugar na tela (ida e volta)', () => {
    for (const [w, h] of [[375, 812], [390, 844], [430, 932]]) {
      const orb = orbRectFromBox(w / 2 - 109, 60.4, 218);
      const f = fitStage(w, h, orb.cx);
      const s = orbInStage(f, orb);
      const back = stageToScreen(f, s.cy, s.r);
      expect(back.cx).toBeCloseTo(orb.cx, 6);
      expect(back.cy).toBeCloseTo(orb.cy, 6);
      expect(back.r).toBeCloseTo(orb.r, 6);
    }
  });

  it('375 × 812: a esfera vai para cy ≈ 125,7 e r ≈ 79,3 no palco (não para 173/86,4)', () => {
    const orb = orbRectFromBox(78.6, 60.4, 218);
    const s = orbInStage(fitStage(375, 812, orb.cx), orb);
    expect(s.cy).toBeCloseTo((169.4 - 12.25) / 1.25, 6);
    expect(s.r).toBeCloseTo(99.0909 / 1.25, 3);
  });
});
