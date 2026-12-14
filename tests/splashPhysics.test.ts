import { describe, it, expect } from 'vitest';
import {
  createSplash, step, release, finish, setFill, setOrbTarget, surfaceY, isMoving, ORB, PIN_SPLASH, FACE_SPLASH, type SplashState,
} from '../src/ui/splashPhysics';

const DT = 1 / 240;

function runUntil(s: SplashState, cond: (s: SplashState) => boolean, maxS = 5): SplashState {
  for (let t = 0; t < maxS && !cond(s); t += DT) s = step(s, DT);
  return s;
}
function run(s: SplashState, seconds: number): SplashState {
  for (let t = 0; t < seconds - 1e-9; t += DT) s = step(s, DT);
  return s;
}
const tau = (s: SplashState) => s.clock - (s.imp ?? NaN);

describe('splashPhysics', () => {
  it('step é pura: não altera o estado recebido', () => {
    let s = release(createSplash(FACE_SPLASH, 7), 0.05);
    s = run(s, 0.4);
    const before = JSON.stringify(s);
    step(s, DT);
    expect(JSON.stringify(s)).toBe(before);
  });

  it('cada dígito enche um sexto da gota', () => {
    let s = createSplash(PIN_SPLASH, 1);
    expect(s.fill).toBe(0);
    s = setFill(s, 3);
    expect(s.fill).toBeCloseTo(0.5);
    expect(s.pulse).toBe(1);
    expect(setFill(s, 6).fill).toBe(1);
  });

  it('a gota dá um pulinho e cai com gravidade 2300 até tocar a água no tempo esperado', () => {
    // mar parado (sem ondas) para comparar com a conta: 296 − 150t + 1150t² + 24 = 362
    let s = release(createSplash({ ...FACE_SPLASH, calm: true }, 3), 0.05);
    s = runUntil(s, (x) => x.phase === 'fall');
    const t0 = s.clock;
    s = runUntil(s, (x) => x.imp !== null);
    const expected = (150 + Math.sqrt(150 ** 2 + 4 * 1150 * 42)) / 2300; // ≈ 0,267 s
    expect(s.imp! - t0).toBeGreaterThan(expected - 0.012);
    expect(s.imp! - t0).toBeLessThan(expected + 0.012);
    expect(s.phase).toBe('splash');
    expect(s.drop.on).toBe(false);
  });

  it('no impacto sai uma coroa de 24 gotinhas para os lados e 3 para cima', () => {
    let s = release(createSplash(FACE_SPLASH, 11), 0.05);
    s = runUntil(s, (x) => x.imp !== null);
    expect(s.parts).toHaveLength(27);
    expect(s.spawned).toBe(27);
    const up = s.parts.slice(24);
    for (const p of up) {
      expect(p.vy).toBeLessThanOrEqual(-220);
      expect(p.vy).toBeGreaterThanOrEqual(-300);
    }
    const sides = s.parts.slice(0, 24).map((p) => Math.sign(p.vx));
    expect(sides.filter((x) => x < 0)).toHaveLength(12);
    expect(sides.filter((x) => x > 0)).toHaveLength(12);
    expect(s.rings).toHaveLength(3);
  });

  it('o jato tem pescoço que se parte 0,3 s depois de surgir, soltando 2 gotículas', () => {
    let s = release(createSplash(FACE_SPLASH, 5), 0.05);
    s = runUntil(s, (x) => x.imp !== null);
    s = runUntil(s, (x) => tau(x) >= 0.2);
    expect(s.sphere).not.toBeNull();
    expect(s.neck).not.toBeNull();
    s = runUntil(s, (x) => tau(x) >= 0.36);
    expect(s.pinched).toBe(false);
    expect(s.spawned).toBe(27);
    s = runUntil(s, (x) => tau(x) >= 0.38);
    expect(s.pinched).toBe(true);
    expect(s.neck).toBeNull();
    expect(s.spawned).toBe(29);
  });

  for (const [name, opt] of [['PIN', PIN_SPLASH], ['Face ID', FACE_SPLASH]] as const) {
    for (const seed of [1, 2, 3]) {
      it(`${name} (semente ${seed}): 2 s depois do impacto a esfera assenta na bolha do dia e não sobra gotinha`, () => {
        let s = release(setFill(createSplash(opt, seed), 6), opt === PIN_SPLASH ? 0.42 : 0.05);
        s = runUntil(s, (x) => x.imp !== null);
        expect(s.imp).not.toBeNull();
        s = run(s, 2);
        expect(Math.abs(s.sphere!.y - ORB.cy)).toBeLessThan(1);
        expect(Math.abs(s.sphere!.r - ORB.r)).toBeLessThan(1);
        expect(Math.abs(s.sphere!.sq)).toBeLessThan(0.01);
        expect(s.parts).toEqual([]);
        expect(s.phase).toBe('done');
        expect(s.drained).toBe(true);
        expect(s.swapped).toBe(true);
      });
    }
  }

  for (const [name, opt] of [['PIN', PIN_SPLASH], ['Face ID', FACE_SPLASH]] as const) {
    it(`${name}: com a bolha real conhecida, a esfera sobe até o centro e o raio dela (setOrbTarget)`, () => {
      let s = setOrbTarget(release(setFill(createSplash(opt, 5), 6), 0.05), 126, 79.3);
      s = runUntil(s, (x) => x.imp !== null);
      s = run(s, 2);
      expect(Math.abs(s.sphere!.y - 126)).toBeLessThan(1);
      expect(Math.abs(s.sphere!.r - 79.3)).toBeLessThan(1);
      expect(s.phase).toBe('done');
    });
  }

  it('setOrbTarget no meio da subida redireciona a esfera; finish usa o alvo', () => {
    let s = release(createSplash(FACE_SPLASH, 6), 0.05);
    s = runUntil(s, (x) => x.sphere !== null);
    s = setOrbTarget(s, 140, 80);
    s = run(s, 2);
    expect(Math.abs(s.sphere!.y - 140)).toBeLessThan(1);
    const f = finish(setOrbTarget(createSplash(PIN_SPLASH, 1), 120, 70));
    expect(f.sphere).toMatchObject({ y: 120, r: 70 });
  });

  it('o mar escoa para baixo depois do respingo', () => {
    let s = release(createSplash(FACE_SPLASH, 9), 0.05);
    s = runUntil(s, (x) => x.imp !== null);
    s = run(s, 2);
    expect(surfaceY(s, ORB.cx)).toBeGreaterThan(700);
  });

  it('finish pula direto para o fim', () => {
    let s = release(createSplash(PIN_SPLASH, 4), 0.42);
    s = runUntil(s, (x) => x.imp !== null);
    s = finish(s);
    expect(s.phase).toBe('done');
    expect(s.parts).toEqual([]);
    expect(s.drop.on).toBe(false);
  });

  it('mesmo estado e semente dão o mesmo resultado (determinística)', () => {
    const a = run(release(createSplash(PIN_SPLASH, 42), 0.42), 1.5);
    const b = run(release(createSplash(PIN_SPLASH, 42), 0.42), 1.5);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('isMoving: parado no PIN sem toque, em movimento depois de um dígito e até a gota assentar', () => {
    let s = createSplash(PIN_SPLASH, 1);
    expect(isMoving(s)).toBe(false);
    s = setFill(s, 1);
    expect(isMoving(s)).toBe(true);
    s = run(s, 1.5);
    expect(isMoving(s)).toBe(false);
    s = release(s, 0.42);
    expect(isMoving(s)).toBe(true);
    s = runUntil(s, (x) => x.phase === 'done');
    s = run(s, 2);
    expect(isMoving(s)).toBe(false);
  });
});
