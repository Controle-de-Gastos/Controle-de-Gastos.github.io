// Conta do palco da gota (300 × 630, escalado para a tela) contra a bolha real da tela Hoje.
// O palco escala para caber; se a posição da bolha é conhecida, o centro do palco (x = 150) fica sobre ela
// e a esfera sobe até o centro e o raio dela, convertidos pela mesma escala: a troca acontece no mesmo lugar.
import type { OrbRect } from './reveal';

export const STAGE_W = 300;
export const STAGE_H = 630;

/** Posição e escala do palco na tela: tela = (x + palco·k, y + palco·k). */
export interface Fit { k: number; x: number; y: number }

/** Cabe na tela de `w` × `h`; centralizado, ou com o centro horizontal sobre `orbCx` (px na tela). */
export function fitStage(w: number, h: number, orbCx?: number): Fit {
  const k = Math.min(w / STAGE_W, h / STAGE_H);
  const x = orbCx === undefined ? (w - STAGE_W * k) / 2 : orbCx - (STAGE_W / 2) * k;
  return { k, x, y: (h - STAGE_H * k) / 2 };
}

/** Caixa (px) do SVG 220 × 220 da bolha → centro e raio do círculo de raio 100. */
export function orbRectFromBox(left: number, top: number, size: number): OrbRect {
  return { cx: left + size / 2, cy: top + size / 2, r: (size * 100) / 220 };
}

/** A bolha (px na tela) em unidades do palco: para onde a esfera sobe e quanto cresce. */
export function orbInStage(f: Fit, orb: OrbRect): { cy: number; r: number } {
  return { cy: (orb.cy - f.y) / f.k, r: orb.r / f.k };
}

/** Esfera no palco (sempre em x = 150) → px na tela. */
export function stageToScreen(f: Fit, cy: number, r: number): OrbRect {
  return { cx: f.x + (STAGE_W / 2) * f.k, cy: f.y + cy * f.k, r: r * f.k };
}
