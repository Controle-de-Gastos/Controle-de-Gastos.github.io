// O que a tela Histórico mostra, sem DOM: os ciclos do mais novo para o mais antigo, com o selo do resultado
// (✅ dentro, ⚠️ até 10% acima, 🔴 mais de 10% acima — os limites do ritmo da Hoje), total, receitas e rendimento.
// Um ciclo é "provisório" enquanto não terminou ou enquanto o extrato importado não cobre o ciclo inteiro.
import type { Coverage, Txn } from '../core/model';
import { formatBRL } from '../core/money';
import type { Settings } from '../core/settings';
import { cycles, plannedOf } from '../core/budget';
import { statsFor } from '../core/stats';
import { mergeCoverage } from '../core/importFlow';
import { badgeOf, short } from './statsView';
import { unclassifiedIn } from '../core/outflows';
import { unclassifiedLine } from './outflowView';

export { badgeOf };
export type Badge = 'ok' | 'warn' | 'over' | 'provisional';
export interface CycleRow {
  start: string; end: string; label: string; year: string; current: boolean;
  total: string; budget: string; badge: Badge; badgeText: string; badgeLabel: string;
  income: string; yieldText: string;
  /** "+ N sem classe (R$ X)": saídas do ciclo que ainda não contam no total; null sem nenhuma. */
  unclassified: string | null;
}

const BADGE_TEXT: Record<Badge, string> = { ok: '✅', warn: '⚠️', over: '🔴', provisional: 'Provisório' };
const BADGE_LABEL: Record<Exclude<Badge, 'provisional'>, string> = { ok: 'Dentro do orçamento', warn: 'Até 10% acima', over: 'Mais de 10% acima' };

/** Algum intervalo coberto por extratos (juntando os que se tocam) vai de `from` a `to`. */
export function covers(coverage: Coverage[], from: string, to: string): boolean {
  return mergeCoverage(coverage).some((c) => c.from <= from && c.to >= to);
}

export function historicoView(today: string, txns: Txn[], s: Settings, coverage: Coverage[]): CycleRow[] {
  return cycles(txns, s, today).reverse().map((c) => {
    const current = c.start <= today && today <= c.end;
    const to = current ? today : c.end;
    const st = statsFor({ from: c.start, to }, txns, c.budget, plannedOf(s, c.start, txns), s);
    const badge: Badge = current || !covers(coverage, c.start, c.end) ? 'provisional' : badgeOf(st.total, c.budget);
    return {
      start: c.start, end: c.end, label: `${short(c.start)} a ${short(c.end)}`, year: c.start.slice(0, 4), current,
      total: formatBRL(st.total), budget: `de ${formatBRL(c.budget)}`,
      badge, badgeText: BADGE_TEXT[badge],
      badgeLabel: badge === 'provisional' ? (current ? 'Ciclo em andamento' : 'O extrato ainda não cobre o ciclo inteiro') : BADGE_LABEL[badge],
      income: formatBRL(st.income.salary + st.income.extra), yieldText: formatBRL(st.income.yield),
      unclassified: unclassifiedLine(unclassifiedIn(txns, c.start, to)),
    };
  });
}
