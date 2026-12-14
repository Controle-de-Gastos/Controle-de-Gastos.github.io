// Contrato da transição do bloqueio para a tela Hoje (spec "Tela de bloqueio e transição", maquete bloqueio-v4.html).
// O Lock avisa cada marco da física da gota; o App repassa à tela Hoje, que fica montada por baixo.

/** Posição da esfera na tela (px), para a bolha real assumir o lugar dela. */
export interface OrbRect { cx: number; cy: number; r: number }

/** 'open': a esfera subiu 0,22 s, a cor muda e a tela entra em sequência; 'orb': aos 0,62 s a esfera vira a bolha;
 *  'skip': toque (ou "reduzir movimento") pula para o fim; 'done': o bloqueio pode sair. */
export type RevealStep = 'open' | 'orb' | 'skip' | 'done';

/** Estado da tela Hoje durante a transição; 'shown' = já no fim, sem animar. */
export interface Reveal { step: 'hidden' | 'open' | 'orb' | 'shown'; from?: OrbRect }
