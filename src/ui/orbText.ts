// Legibilidade do texto sobre a bolha da Hoje, sem DOM: onde a superfície do líquido fica na caixa da bolha e se
// uma linha de texto cai sobre a parte vazia (escura) — aí ela usa o texto claro com sombra, nunca escuro no escuro.
// Coordenadas como em orbPhysics: viewBox 220 × 220, círculo de raio 100 em (110, 110), nível em 210 − f × 200.

const VIEW = 220;
/** Margem (px) para a onda e o balanço: a linha só fica "molhada" com folga abaixo da superfície. */
const WAVE = 6;

/** Altura (px, a partir do topo da caixa de `size` px) da superfície em repouso para a fração `f` (0…1). */
export function surfacePx(f: number, size: number): number {
  const c = Math.max(0, Math.min(1, f));
  return ((210 - c * 200) * size) / VIEW;
}

/** A linha (topo em px na caixa da bolha) não está inteira dentro do líquido: texto claro. */
export function lineDry(top: number, f: number, size: number): boolean {
  return top < surfacePx(f, size) + WAVE;
}

/** "restam R$ X de Y" → ["restam R$ X", "de Y"]: dois pedaços que quebram linha se não couberem na bolha. */
export function splitRest(line: string): string[] {
  const i = line.lastIndexOf(' de ');
  return i > 0 ? [line.slice(0, i), line.slice(i + 1)] : [line];
}

/** Brilho atrás da bolha (.orb::before): topo 12 % acima da superfície, nunca abaixo de 30 %; fundo em 126 %. */
const GLOW_BOTTOM = 126, GLOW_ABOVE = 12, GLOW_FLOOR = 30;
const glowTopOf = (f: number) => Math.min((100 * surfacePx(f, VIEW)) / VIEW - GLOW_ABOVE, GLOW_FLOOR);
/** Topo (%) da caixa fixa do brilho: o mais alto, com a bolha cheia. */
export const GLOW_TOP = glowTopOf(1);
/** Escala vertical (a partir do fundo) da caixa fixa para o brilho chegar à superfície: anima por transform, sem refazer layout. */
export function glowScale(f: number): number {
  return (GLOW_BOTTOM - glowTopOf(f)) / (GLOW_BOTTOM - GLOW_TOP);
}
