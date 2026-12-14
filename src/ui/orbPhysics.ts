// Líquido da bolha do dia (maquete noite-v4c.html), sem DOM: uma fileira de molas (colunas) com
// propagação entre vizinhas e amortecimento, um nível que desce com mola, bolhinhas que sobem e
// estouram na superfície. Coordenadas do viewBox 0 0 220 220 da bolha (círculo de raio 100 em 110,110).
// Cada `step` é um quadro de 60 Hz (as constantes da maquete são por quadro); quem anima chama em passo fixo.

export interface Liquid {
  /** "Reduzir movimento": sem balanço ambiente nem bolhinhas; toque e mudança de nível continuam. */
  reducedMotion: boolean;
  step(dtMs: number, tSec: number): void;
  /** Fração do restante, 0…1 (o nível de base vai para 210 − f × 200). */
  setLevel(fraction: number): void;
  /** Inclinação da superfície em px por px, −0,3…0,3. */
  setTilt(slope: number): void;
  /** Empurra as colunas perto de `x` (força negativa sobe, positiva desce). */
  splash(x: number, force: number, width: number): void;
  /** Bolhinhas extras no ponto do toque (nada com reduzir movimento). */
  burst(x: number): void;
  surfaceAt(x: number): number;
  /** Nada se mexe (só com reduzir movimento: o balanço ambiente nunca para): quem anima pode parar o laço. */
  resting(): boolean;
  paths(): { front: string; back: string; meniscus: string };
  bubbles(): { x: number; y: number; r: number }[];
  pops(): { x: number; y: number; r: number; life: number }[];
}

const X0 = -14, X1 = 234, CX = 110;
const STIFF = 0.028, DAMP = 0.968, PASSES = 4, SPREAD = 0.11;
const LEVEL_K = 0.018, LEVEL_DAMP = 0.93, TILT_EASE = 0.07;
const BUBBLE_EVERY_MS = 320, MAX_BUBBLES = 16, BOTTOM = 232;

const EPS = 1e-3;
const levelY = (f: number) => 210 - Math.max(0, Math.min(1, f)) * 200;

interface Bubble { x: number; y: number; r: number; vy: number; ph: number }
interface Pop { x: number; y: number; r: number; life: number }

export function createLiquid(opts: { columns?: number; level?: number } = {}): Liquid {
  const N = Math.max(3, Math.round(opts.columns ?? 46));
  const xs = Array.from({ length: N }, (_, i) => X0 + ((X1 - X0) * i) / (N - 1));
  const h = new Float64Array(N), v = new Float64Array(N), ys = new Float64Array(N), yb = new Float64Array(N);
  let level = levelY(opts.level ?? 1), levelV = 0, levelT = level;
  let tilt = 0, tiltT = 0;
  let t = 0, clockMs = 0, lastSpawn = -Infinity;
  let bubbles: Bubble[] = [];
  let pops: Pop[] = [];
  let seed = 0x2f6b9d1;
  const rand = () => { // mulberry32: determinístico
    let r = (seed = (seed + 0x6d2b79f5) | 0);
    r = Math.imul(r ^ (r >>> 15), r | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };

  const surfaceAt = (x: number) => {
    const f = ((x - X0) / (X1 - X0)) * (N - 1);
    const i = Math.max(0, Math.min(N - 2, Math.floor(f))), k = Math.max(0, Math.min(1, f - i));
    return level + h[i] * (1 - k) + h[i + 1] * k;
  };
  const splash = (x: number, force: number, width: number) => {
    for (let i = 0; i < N; i++) v[i] += force * Math.exp(-(((xs[i] - x) / width) ** 2));
  };
  const amb = () => (liquid.reducedMotion ? 0 : 1);

  const pathFrom = (y: Float64Array) => {
    let d = `M${xs[0].toFixed(1)} ${y[0].toFixed(2)}`;
    for (let i = 1; i < N; i++) {
      const xm = (xs[i - 1] + xs[i]) / 2, ym = (y[i - 1] + y[i]) / 2;
      d += ` Q${xs[i - 1].toFixed(1)} ${y[i - 1].toFixed(2)} ${xm.toFixed(1)} ${ym.toFixed(2)}`;
    }
    return `${d} L${xs[N - 1].toFixed(1)} ${y[N - 1].toFixed(2)}`;
  };

  const liquid: Liquid = {
    reducedMotion: false,
    step(dtMs, tSec) {
      t = tSec;
      clockMs += dtMs;
      const a = amb();
      tilt += (tiltT - tilt) * TILT_EASE;
      levelV += (levelT - level) * LEVEL_K;
      levelV *= LEVEL_DAMP;
      level += levelV;
      for (let i = 0; i < N; i++) {
        const target = tilt * (xs[i] - CX) + a * (Math.sin(t * 1.5 + xs[i] * 0.045) * 2.0 + Math.sin(t * 2.3 - xs[i] * 0.085) * 1.1);
        v[i] = v[i] * DAMP + (target - h[i]) * STIFF;
      }
      for (let p = 0; p < PASSES; p++) {
        for (let i = 1; i < N; i++) {
          const d = SPREAD * (h[i] - h[i - 1]);
          v[i - 1] += d;
          v[i] -= d;
        }
      }
      for (let i = 0; i < N; i++) h[i] += v[i];

      if (a && clockMs - lastSpawn > BUBBLE_EVERY_MS && bubbles.length < MAX_BUBBLES) {
        lastSpawn = clockMs;
        bubbles.push({ x: 62 + rand() * 96, y: 206, r: 0.9 + rand() * 2.4, vy: 0.25 + rand() * 0.45, ph: rand() * 6 });
      }
      bubbles = bubbles.filter((b) => {
        b.vy *= 1.006;
        b.y -= b.vy;
        b.x += Math.sin(t * 3 + b.ph) * 0.28 + tilt * -1.2;
        const sy = surfaceAt(b.x);
        if (b.y - b.r <= sy + 0.5) { // estoura: anel na superfície e uma marolinha
          pops.push({ x: b.x, y: sy, r: b.r, life: 1 });
          splash(b.x, -0.25 * b.r, 6);
          return false;
        }
        return true;
      });
      pops = pops.filter((p) => (p.life -= 0.06) > 0);
    },
    setLevel(fraction) { levelT = levelY(fraction); },
    setTilt(slope) { tiltT = Math.max(-0.3, Math.min(0.3, slope)); },
    splash,
    burst(x) {
      if (liquid.reducedMotion) return;
      for (let k = 0; k < 5; k++) {
        bubbles.push({ x: x + (rand() - 0.5) * 20, y: 150 + rand() * 40, r: 0.8 + rand() * 2, vy: 0.8 + rand(), ph: rand() * 6 });
      }
    },
    surfaceAt,
    resting() {
      if (!liquid.reducedMotion || bubbles.length || pops.length) return false;
      if (Math.abs(levelV) > EPS || Math.abs(levelT - level) > EPS || Math.abs(tiltT - tilt) > EPS / 10) return false;
      for (let i = 0; i < N; i++) {
        if (Math.abs(v[i]) > EPS) return false; // colunas paradas (a forma de repouso inclinada não é reta nas pontas)
      }
      return true;
    },
    paths() {
      const a = amb();
      for (let i = 0; i < N; i++) {
        ys[i] = level + h[i];
        yb[i] = level - 4 + h[Math.min(N - 1, i + 3)] * 0.65 + a * Math.sin(t * 1.1 + i * 0.33) * 2.2;
      }
      const s = pathFrom(ys);
      const close = ` L${X1} ${BOTTOM} L${X0} ${BOTTOM} Z`;
      return { front: s + close, back: pathFrom(yb) + close, meniscus: s };
    },
    bubbles: () => bubbles.map(({ x, y, r }) => ({ x, y, r })),
    pops: () => pops.map((p) => ({ ...p })),
  };
  return liquid;
}
