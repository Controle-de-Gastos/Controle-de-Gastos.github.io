// Física da tela de bloqueio (maquete bloqueio-v4.html): a gota cai na água, respinga em coroa e
// um jato sobe e vira a esfera da bolha do dia. Funções puras: `step` devolve um estado novo e o
// sorteio usa uma semente guardada no próprio estado, então tudo é determinístico e testável.
// Coordenadas de desenho: um palco de 300 × 630 (o da maquete), escalado pela tela.

export const DESIGN_W = 300;
export const DESIGN_H = 630;
const CX = DESIGN_W / 2;
/** Posição e raio padrão da bolha do dia no palco (a maquete); a tela real informa o seu com setOrbTarget. */
export const ORB = { cx: CX, cy: 173, r: (100 * 190) / 220 };

export const GRAVITY = 2300; // px/s², a gota
export const DROPLET_GRAVITY = 1500; // px/s², as gotinhas
const HOP_VY = -150; // o pulinho antes de cair
const DROP_R = 24; // raio da parte redonda da gota (no path DROP)
export const CROWN = 24; // gotinhas da coroa, para os lados
export const CROWN_UP = 3; // e para cima
const JET_DELAY = 0.07; // o jato surge 70 ms depois do impacto
export const NECK_PINCH = 0.3; // o pescoço do jato se parte em 0,3 s
export const SPHERE_POS = { k: 95, c: 15 };
export const SPHERE_RADIUS = { k: 260, c: 14 };
export const SQUASH = { k: 420, c: 11 };
const SEA = { k: 28, c: 9.5 };
const SEA_GONE = 760; // o mar escoa para baixo da tela
const T_OPEN = 0.22, T_DRAIN = 0.32, T_SWAP = 0.62, T_FADE = 0.9, T_DONE = 1.6;

/** Contorno da gota, com a parte redonda centrada na origem. */
export const DROP_PATH = 'M0 -52C0 -52 -24 -20 -24 0a24 24 0 0 0 48 0C24 -20 0 -52 0 -52z';

export interface SplashOptions {
  full: boolean; // gota já cheia (Face ID)
  dropY: number;
  dropScale: number;
  seaStart: number; // nível inicial do mar
  seaRise: number; // nível do mar quando a gota é liberada
  bubbles: boolean;
  calm?: boolean; // "reduzir movimento": sem ondas, sem balanço e sem bolhinhas
}
export const PIN_SPLASH: SplashOptions = { full: false, dropY: 150, dropScale: 1.15, seaStart: SEA_GONE, seaRise: 452, bubbles: false };
export const FACE_SPLASH: SplashOptions = { full: true, dropY: 296, dropScale: 1, seaStart: 362, seaRise: 362, bubbles: true };

export interface Particle { x: number; y: number; vx: number; vy: number; r: number }
export interface Ring { t0: number; sp: number; a: number }
export interface Bubble { x: number; y: number; r: number; vy: number; wob: number }
export interface Pop { x: number; y: number; life: number; r: number }
export interface Sphere { y0: number; y: number; vy: number; r: number; vr: number; sq: number; vsq: number }
export interface Neck { base: number; top: number; wb: number; wt: number; wm: number }
export type Phase = 'idle' | 'wait' | 'fall' | 'splash' | 'done';

export interface SplashState {
  opt: SplashOptions;
  seed: number;
  clock: number;
  phase: Phase;
  waitUntil: number;
  imp: number | null; // instante do impacto
  fill: number; // 0..1, um sexto por dígito
  fillShow: number;
  pulse: number;
  shake: number;
  sea: { L: number; T: number; v: number; amp: number; tilt: number; tiltT: number };
  drop: { x: number; y: number; vy: number; scale: number; on: boolean };
  parts: Particle[];
  rings: Ring[];
  bubbles: Bubble[];
  pops: Pop[];
  sphere: Sphere | null;
  /** Para onde a esfera sobe e quanto cresce (centro em x = 150). */
  target: { cy: number; r: number };
  neck: Neck | null;
  spawned: number; // gotinhas soltas desde o impacto
  pinched: boolean;
  opened: boolean; // hora de trocar a cor para a do ritmo
  drained: boolean; // o mar começou a escoar
  swapped: boolean; // a esfera vira a bolha do dia
  faded: boolean; // o mar some
  lastBub: number;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const gs = (v: number) => Math.exp(-v * v);

/** mulberry32: devolve [valor em 0..1, semente seguinte]. */
function rand(s: SplashState, a: number, b: number): number {
  let t = (s.seed = (s.seed + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return a + u * (b - a);
}

function clone(s: SplashState): SplashState {
  return {
    ...s,
    sea: { ...s.sea },
    target: { ...s.target },
    drop: { ...s.drop },
    parts: s.parts.map((p) => ({ ...p })),
    rings: s.rings.slice(),
    bubbles: s.bubbles.map((b) => ({ ...b })),
    pops: s.pops.map((p) => ({ ...p })),
    sphere: s.sphere && { ...s.sphere },
    neck: s.neck && { ...s.neck },
  };
}

export function createSplash(opt: SplashOptions, seed = 1): SplashState {
  const f = opt.full ? 1 : 0;
  return {
    opt, seed, clock: 0, phase: 'idle', waitUntil: 0, imp: null,
    fill: f, fillShow: f, pulse: 0, shake: 0,
    sea: { L: opt.seaStart, T: opt.seaStart, v: 0, amp: opt.calm ? 0 : 5, tilt: 0, tiltT: 0 },
    drop: { x: CX, y: opt.dropY, vy: 0, scale: opt.dropScale, on: true },
    parts: [], rings: [], bubbles: [], pops: [], sphere: null, target: { cy: ORB.cy, r: ORB.r }, neck: null,
    spawned: 0, pinched: false, opened: false, drained: false, swapped: false, faded: false, lastBub: 0,
  };
}

/** Altura da superfície da água em x: ondas de base + inclinação + o que o impacto causou. */
export function surfaceY(s: SplashState, x: number, k = 1): number {
  const a = s.sea, t = s.clock;
  let y = a.L + a.tilt * (x - CX) + (Math.sin(x / 26 + t * 1.6 + k) * a.amp + Math.sin(x / 11 - t * 2.3 + k) * a.amp * 0.35);
  if (s.imp != null) {
    const tau = s.clock - s.imp, dx = Math.abs(x - CX);
    y += 18 * Math.exp(-tau * 8) * gs(dx / 20); // cratera do impacto
    y -= 12 * Math.max(0, Math.sin(clamp((tau - 0.05) * 5.2, 0, Math.PI))) * gs(dx / 16); // a água sobe com o jato
    for (const [d0, sp, am] of [[0, 150, 7], [0.12, 120, 4.5]]) { // duas frentes de onda
      const tt = tau - d0;
      if (tt <= 0) continue;
      const r = sp * tt;
      y += -am * Math.exp(-tt * 1.4) * Math.sin((dx - r) * 0.12) * gs((dx - r) / 34);
    }
  }
  return y;
}

/** Dígitos digitados (0..6): a gota enche um sexto por dígito, com uma pulsada. */
export function setFill(prev: SplashState, digits: number): SplashState {
  const s = clone(prev);
  s.fill = clamp(digits, 0, 6) / 6;
  s.pulse = 1;
  return s;
}

/** PIN errado: a gota treme e esvazia. */
export function wrongPin(prev: SplashState): SplashState {
  const s = clone(prev);
  s.fill = 0;
  s.shake = 1;
  return s;
}

/** Inclinação do mar (giroscópio), em px de altura por px de largura. */
export function setTilt(prev: SplashState, tilt: number): SplashState {
  const s = clone(prev);
  s.sea.tiltT = clamp(tilt, -0.2, 0.2);
  return s;
}

/** Centro (y) e raio da bolha real no palco: a esfera sobe até ali e vira a bolha no mesmo lugar. */
export function setOrbTarget(prev: SplashState, cy: number, r: number): SplashState {
  const s = clone(prev);
  s.target = { cy, r };
  return s;
}

/** Destravou: o mar sobe e, depois de `delay` s, a gota dá um pulinho e cai. */
export function release(prev: SplashState, delay: number): SplashState {
  if (prev.phase !== 'idle') return prev;
  const s = clone(prev);
  s.phase = 'wait';
  s.sea.T = s.opt.seaRise;
  s.waitUntil = s.clock + delay;
  return s;
}

/** Pula para o fim (toque durante a transição). */
export function finish(prev: SplashState): SplashState {
  const s = clone(prev);
  s.phase = 'done';
  s.drop.on = false;
  s.parts = []; s.rings = []; s.pops = []; s.bubbles = [];
  s.neck = null;
  s.sphere = { y0: s.target.cy, y: s.target.cy, vy: 0, r: s.target.r, vr: 0, sq: 0, vsq: 0 };
  s.opened = s.drained = s.swapped = s.faded = s.pinched = true;
  s.sea.L = s.sea.T = SEA_GONE;
  s.sea.v = 0;
  return s;
}

function impact(s: SplashState): void {
  s.phase = 'splash';
  s.imp = s.clock;
  s.drop.on = false;
  const y0 = surfaceY(s, CX);
  for (let k = 0; k < CROWN; k++) { // coroa: gotinhas para os lados e para cima
    const side = k % 2 ? 1 : -1, th = (rand(s, 24, 76) * Math.PI) / 180, sp = rand(s, 160, 460);
    s.parts.push({ x: CX + side * rand(s, 4, 16), y: y0 - 2, vx: side * Math.cos(th) * sp, vy: -Math.sin(th) * sp, r: rand(s, 1.8, 4.4) });
  }
  for (let k = 0; k < CROWN_UP; k++) {
    s.parts.push({ x: CX + rand(s, -6, 6), y: y0 - 4, vx: rand(s, -30, 30), vy: rand(s, -300, -220), r: rand(s, 2.2, 3.6) });
  }
  s.spawned += CROWN + CROWN_UP;
  s.rings.push({ t0: s.clock, sp: 150, a: 0.9 }, { t0: s.clock + 0.1, sp: 115, a: 0.6 }, { t0: s.clock + 0.22, sp: 90, a: 0.4 });
}

export function sphereRadii(sp: Sphere): { rx: number; ry: number } {
  return { rx: sp.r * (1 - sp.sq * 0.55), ry: sp.r * (1 + sp.sq) };
}

export function step(prev: SplashState, dt: number): SplashState {
  const s = clone(prev);
  const o = s.opt, a = s.sea, d = s.drop;
  s.clock += dt;
  const t = s.clock;
  a.v += ((a.T - a.L) * SEA.k - a.v * SEA.c) * dt; // nível do mar: mola suave
  a.L += a.v * dt;
  a.tilt += (a.tiltT - a.tilt) * Math.min(1, dt * 3);

  s.fillShow += (s.fill - s.fillShow) * Math.min(1, dt * 9);
  s.pulse *= Math.exp(-dt * 9);
  s.shake *= Math.exp(-dt * 5);
  if (s.phase === 'idle' || (s.phase === 'wait' && s.clock < s.waitUntil)) {
    d.y = o.dropY + (o.calm ? 0 : Math.sin(t * 2) * 4);
  } else if (s.phase === 'wait') {
    s.phase = 'fall';
    d.vy = HOP_VY;
  }
  if (s.phase === 'fall') {
    d.vy += GRAVITY * dt;
    d.y += d.vy * dt;
    if (d.y + DROP_R * d.scale >= surfaceY(s, CX)) impact(s);
  }

  if (s.imp != null) { // respingo, jato e esfera
    const tau = s.clock - s.imp;
    if (!s.sphere && tau > JET_DELAY) {
      const y0 = surfaceY(s, CX) + 16;
      s.sphere = { y0, y: y0, vy: -900, r: 8, vr: 0, sq: 0, vsq: 0 };
    }
    const sp = s.sphere;
    if (sp) {
      sp.vy += ((s.target.cy - sp.y) * SPHERE_POS.k - sp.vy * SPHERE_POS.c) * dt;
      sp.y += sp.vy * dt;
      const prog = clamp((sp.y0 - sp.y) / (sp.y0 - s.target.cy), 0, 1.2);
      const rT = 9 + (s.target.r - 9) * Math.pow(Math.min(prog, 1), 1.6); // cresce com o progresso da subida
      sp.vr += ((rT - sp.r) * SPHERE_RADIUS.k - sp.vr * SPHERE_RADIUS.c) * dt;
      sp.r += sp.vr * dt;
      const sqT = clamp(-sp.vy / 3400, -0.1, 0.17);
      sp.vsq += ((sqT - sp.sq) * SQUASH.k - sp.vsq * SQUASH.c) * dt;
      sp.sq += sp.vsq * dt;
      const { rx, ry } = sphereRadii(sp);
      const pk = (tau - JET_DELAY) / NECK_PINCH; // pescoço do jato até se partir
      if (pk < 1) {
        const base = surfaceY(s, CX) + 6, top = sp.y + ry * 0.6;
        if (top < base) {
          const wb = 26 * (1 - pk) + 5, wt = Math.min(rx * 0.55, 34) * Math.pow(1 - pk, 1.4);
          s.neck = { base, top, wb, wt, wm: Math.max(0.5, Math.min(wb, wt) * 0.35 * (1 - pk)) };
        } else s.neck = null;
      } else if (!s.pinched) {
        s.pinched = true;
        s.neck = null;
        const yb = sp.y + ry + 18;
        s.parts.push({ x: CX, y: yb, vx: rand(s, -10, 10), vy: -90, r: 2.6 }, { x: CX, y: yb + 14, vx: rand(s, -10, 10), vy: -30, r: 1.8 });
        s.spawned += 2;
      }
    }
    if (tau > T_OPEN) s.opened = true;
    if (tau > T_DRAIN && !s.drained) { s.drained = true; a.T = SEA_GONE; } // o mar escoa para baixo
    if (tau > T_SWAP) s.swapped = true;
    if (tau > T_FADE) s.faded = true;
    if (tau > T_DONE) s.phase = 'done';
  }

  const pops = s.pops;
  s.parts = s.parts.filter((p) => { // gotinhas
    p.vy += DROPLET_GRAVITY * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    const sy = surfaceY(s, p.x);
    if (p.vy > 0 && p.y > sy) { pops.push({ x: p.x, y: sy, life: 1, r: p.r }); return false; }
    return p.y < 700;
  });
  if (o.bubbles && !o.calm && s.phase === 'idle' && t - s.lastBub > 0.26 && s.bubbles.length < 16) { // bolhinhas no mar
    s.bubbles.push({ x: rand(s, 20, 280), y: a.L + rand(s, 150, 250), r: rand(s, 1.2, 3.4), vy: rand(s, 28, 60), wob: rand(s, 0, 6) });
    s.lastBub = t;
  }
  s.bubbles = s.bubbles.filter((b) => {
    b.y -= b.vy * dt;
    b.x += Math.sin(t * 2 + b.wob) * 0.3;
    const sy = surfaceY(s, b.x);
    if (b.y - b.r <= sy) { pops.push({ x: b.x, y: sy, life: 1, r: b.r }); return false; }
    return true;
  });
  s.pops = pops.filter((p) => (p.life -= dt * 2.4) > 0);
  s.rings = s.rings.filter((r) => s.clock - r.t0 < 1.6);
  return s;
}

/* ---------- geometria para desenhar (também pura) ---------- */

const f1 = (v: number) => v.toFixed(1);
const X0 = -160, X1 = DESIGN_W + 160; // passa das bordas para telas mais largas que o palco

/** Camada do mar: `off` desloca, `k` defasa as ondas e `scale` as suaviza. */
export function wavePath(s: SplashState, off: number, k: number, scale: number): string {
  let d = `M ${X0} 2000 L ${X0} ${f1(surfaceY(s, X0, k) + off)}`;
  for (let x = X0; x <= X1; x += 5) d += ` L ${x} ${f1(s.sea.L + off + (surfaceY(s, x, k) - s.sea.L) * scale)}`;
  return `${d} L ${X1} 2000 Z`;
}

export function meniscusPath(s: SplashState): string {
  let d = '';
  for (let x = X0; x <= X1; x += 5) d += `${x === X0 ? 'M' : ' L'} ${x} ${f1(surfaceY(s, x))}`;
  return d;
}

/** `transform` da gota: estica com a velocidade, pulsa a cada dígito e treme no PIN errado. */
export function dropTransform(s: SplashState): string {
  const d = s.drop;
  const st = 1 + clamp(d.vy / 2600, -0.08, 0.32) + s.pulse * 0.08, sx = 1 / Math.sqrt(st) + s.pulse * 0.06;
  const x = d.x + Math.sin(s.clock * 70) * s.shake * 6;
  return `translate(${f1(x)} ${f1(d.y)}) scale(${(d.scale * sx).toFixed(3)} ${(d.scale * st).toFixed(3)})`;
}

/** Líquido dentro da gota (recortado pelo contorno). */
export function dropLiquidPath(s: SplashState): string {
  const lv = 24 - s.fillShow * 80;
  const wavy = s.fillShow < 0.99 && !s.opt.calm ? 1 : 0;
  let p = `M -30 30 L -30 ${f1(lv)}`;
  for (let x = -30; x <= 30; x += 4) p += ` L ${x} ${f1(lv + Math.sin(x / 7 + s.clock * 3) * (1 + s.pulse * 3) * wavy)}`;
  return `${p} L 30 30 Z`;
}

export function neckPath(n: Neck): string {
  const { base, top, wb, wt, wm } = n, mid = (base + top) / 2;
  return `M ${CX - wb} ${base} C ${CX - wb * 0.4} ${base - 6}, ${CX - wm} ${mid + 10}, ${CX - wm} ${mid} C ${CX - wm} ${mid - 10}, ${CX - wt} ${top + 8}, ${CX - wt} ${top} L ${CX + wt} ${top} C ${CX + wt} ${top + 8}, ${CX + wm} ${mid - 10}, ${CX + wm} ${mid} C ${CX + wm} ${mid + 10}, ${CX + wb * 0.4} ${base - 6}, ${CX + wb} ${base} Z`;
}

/** Luz que se move dentro do mar (cáusticas). */
export function causticAt(s: SplashState, k: number): { cx: number; cy: number } {
  return { cx: CX + Math.sin(s.clock * 0.35 + k * 2.1) * 110, cy: s.sea.L + 40 + k * 55 + Math.sin(s.clock * 0.5 + k) * 12 };
}

/** Há algo se mexendo além do balanço ambiente? Se não, o laço de animação pode parar até o próximo toque. */
export function isMoving(s: SplashState): boolean {
  const a = s.sea;
  return (
    s.phase === 'wait' || s.phase === 'fall' || s.phase === 'splash' ||
    (s.sphere !== null && s.phase !== 'done') ||
    (s.phase === 'done' && s.sphere !== null && (Math.abs(s.sphere.vy) > 0.05 || Math.abs(s.sphere.vr) > 0.05)) ||
    Math.abs(s.fill - s.fillShow) > 1e-3 || s.pulse > 1e-3 || s.shake > 1e-3 ||
    s.parts.length > 0 || s.pops.length > 0 || s.bubbles.length > 0 ||
    Math.abs(a.T - a.L) > 0.5 || Math.abs(a.v) > 0.5 || Math.abs(a.tilt - a.tiltT) > 1e-3
  );
}
