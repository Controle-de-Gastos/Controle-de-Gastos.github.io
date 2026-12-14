import { describe, it, expect } from 'vitest';
import { createLiquid, type Liquid } from '../src/ui/orbPhysics';

const FRAME = 1000 / 60;
const N = 46, X0 = -14, X1 = 234;
const columnXs = Array.from({ length: N }, (_, i) => X0 + ((X1 - X0) * i) / (N - 1));

/** Roda `n` passos de 60 Hz a partir de `from` passos já dados. */
function run(l: Liquid, n: number, from = 0): number {
  for (let k = 0; k < n; k++) l.step(FRAME, ((from + k) * FRAME) / 1000);
  return from + n;
}
const calm = (opts?: Parameters<typeof createLiquid>[0]) => {
  const l = createLiquid(opts);
  l.reducedMotion = true;
  return l;
};

describe('orbPhysics', () => {
  it('sem ambiente e sem estímulo, depois de 600 passos todas as colunas ficam a < 0,01 do nível', () => {
    const l = calm();
    l.setLevel(0.5);
    run(l, 600);
    const level = 210 - 0.5 * 200;
    for (const x of columnXs) expect(Math.abs(l.surfaceAt(x) - level)).toBeLessThan(0.01);
  });

  it('depois de um toque, a superfície volta a ficar plana em 600 passos', () => {
    const l = calm({ level: 0.5 });
    l.splash(110, -7, 16);
    let t = run(l, 20);
    expect(Math.abs(l.surfaceAt(110) - 110)).toBeGreaterThan(1);
    t = run(l, 580, t);
    for (const x of columnXs) expect(Math.abs(l.surfaceAt(x) - 110)).toBeLessThan(0.01);
  });

  it('setLevel(0,80) leva o nível de base a 210 − 0,80 × 200 em até 300 passos', () => {
    const l = calm({ level: 0.2 });
    expect(l.surfaceAt(110)).toBeCloseTo(210 - 0.2 * 200, 6);
    l.setLevel(0.8);
    run(l, 300);
    expect(Math.abs(l.surfaceAt(110) - (210 - 0.8 * 200))).toBeLessThan(0.01);
  });

  it('setLevel limita a fração a 0…1', () => {
    const l = calm({ level: 0.5 });
    l.setLevel(1.7);
    run(l, 300);
    expect(l.surfaceAt(110)).toBeCloseTo(10, 1);
    l.setLevel(-3);
    run(l, 300, 300);
    expect(l.surfaceAt(110)).toBeCloseTo(210, 1);
  });

  it('splash no centro move as colunas vizinhas antes das das bordas', () => {
    const l = calm({ level: 0.5 });
    l.splash(110, -7, 16);
    run(l, 3);
    const near = Math.abs(l.surfaceAt(100) - 110);
    const edgeL = Math.abs(l.surfaceAt(X0) - 110);
    const edgeR = Math.abs(l.surfaceAt(X1) - 110);
    expect(near).toBeGreaterThan(0.1);
    expect(edgeL).toBeLessThan(1e-3);
    expect(edgeR).toBeLessThan(1e-3);
  });

  it('setTilt(0,2) deixa a coluna da esquerda acima (y menor) da da direita depois de estabilizar', () => {
    const l = calm({ level: 0.5 });
    l.setTilt(0.2);
    run(l, 600);
    const left = l.surfaceAt(X0), right = l.surfaceAt(X1);
    expect(left).toBeLessThan(right);
    expect(right - left).toBeGreaterThan(20); // inclinação visível (as vizinhas puxam um pouco as pontas)
    // estabilizou: mais passos não mudam nada
    const before = [left, right];
    run(l, 60, 600);
    expect(l.surfaceAt(X0)).toBeCloseTo(before[0], 2);
    expect(l.surfaceAt(X1)).toBeCloseTo(before[1], 2);
  });

  it('setTilt limita a inclinação a ±0,3', () => {
    const a = calm({ level: 0.5 }), b = calm({ level: 0.5 });
    a.setTilt(0.3);
    b.setTilt(5);
    run(a, 600);
    run(b, 600);
    expect(b.surfaceAt(X0)).toBeCloseTo(a.surfaceAt(X0), 6);
  });

  it('bolhinhas sobem e estouram na superfície; com reduzir movimento não aparecem', () => {
    const l = createLiquid({ level: 0.5 });
    run(l, 60);
    expect(l.bubbles().length).toBeGreaterThan(0);
    expect(l.bubbles().length).toBeLessThanOrEqual(16);
    run(l, 900, 60);
    expect(l.bubbles().length).toBeLessThanOrEqual(16);
    l.burst(110);
    expect(l.bubbles().length).toBeGreaterThan(0);

    const q = calm({ level: 0.5 });
    run(q, 300);
    q.burst(110);
    expect(q.bubbles()).toEqual([]);
    expect(q.pops()).toEqual([]);
  });

  it('as bolhinhas estouram (viram anel) ao chegar à superfície', () => {
    const l = createLiquid({ level: 0.5 });
    let popped = false;
    for (let k = 0; k < 1200 && !popped; k++) {
      l.step(FRAME, (k * FRAME) / 1000);
      popped = l.pops().length > 0;
    }
    expect(popped).toBe(true);
    const p = l.pops()[0];
    expect(p.life).toBeGreaterThan(0);
    expect(p.life).toBeLessThanOrEqual(1);
    expect(Math.abs(p.y - l.surfaceAt(p.x))).toBeLessThan(15);
  });

  it('paths(): frente e fundo fechados, menisco aberto, todos a partir da coluna da esquerda', () => {
    const l = calm({ level: 0.5 });
    run(l, 10);
    const p = l.paths();
    expect(p.front.startsWith(`M${X0.toFixed(1)} `)).toBe(true);
    expect(p.front.endsWith('Z')).toBe(true);
    expect(p.back.endsWith('Z')).toBe(true);
    expect(p.meniscus.startsWith('M')).toBe(true);
    expect(p.meniscus.includes('Z')).toBe(false);
    expect(p.front).not.toMatch(/NaN|Infinity/);
  });

  it('resting(): parado só com reduzir movimento e nada se mexendo; toque, nível e inclinação acordam', () => {
    const l = calm({ level: 0.5 });
    expect(l.resting()).toBe(true);
    l.splash(110, -7, 16);
    expect(l.resting()).toBe(false);
    let t = run(l, 600);
    expect(l.resting()).toBe(true);
    l.setLevel(0.3);
    expect(l.resting()).toBe(false);
    t = run(l, 600, t);
    expect(l.resting()).toBe(true);
    l.setTilt(0.1);
    expect(l.resting()).toBe(false);
    run(l, 900, t);
    expect(l.resting()).toBe(true);

    const amb = createLiquid({ level: 0.5 }); // balanço ambiente nunca para
    run(amb, 600);
    expect(amb.resting()).toBe(false);
  });

  it('aceita outro número de colunas', () => {
    const l = calm({ columns: 12, level: 0.5 });
    l.splash(110, -7, 16);
    run(l, 600);
    expect(Math.abs(l.surfaceAt(50) - 110)).toBeLessThan(0.01);
  });
});
