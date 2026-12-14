// O que a tela Histórico mostra, sem DOM: os ciclos do mais novo para o mais antigo, com o selo do resultado
// (✅ dentro, ⚠️ até 10% acima, 🔴 mais de 10% acima — os limites do ritmo da Hoje), total, receitas e rendimento.
// Um ciclo é "provisório" enquanto não terminou ou enquanto o extrato importado não cobre o ciclo inteiro.
import type { BudgetClass, Coverage, Source, Txn } from '../core/model';
import { dayOf } from '../core/dates';
import { newestFirst, txnValue, txnWhat } from './hojeView';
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

/** Um lançamento do ciclo atual na lista do Histórico. `tag`: a classe (ou "Devolvida"). */
export interface CycleEntry {
  id: string; what: string; when: string; value: string; detail: string | null; source: Source; tag: string; inflow: boolean; returned: boolean;
}

const CLASS_TAG: Record<BudgetClass, string> = {
  variable: 'Variável', fixed: 'Conta fixa', savings: 'Guardar', income: 'Renda', ignore: 'Fora do orçamento', unclassified: 'Sem classe',
};

/** Todos os lançamentos do ciclo atual até hoje (extrato, falado, comprovante, sem classe, renda, fora do orçamento,
 *  devolvidos), do mais novo para o mais antigo. */
export function cycleEntries(today: string, txns: Txn[], s: Settings): CycleEntry[] {
  const cur = cycles(txns, s, today).find((c) => c.start <= today && today <= c.end);
  if (!cur) return [];
  return newestFirst(txns.filter((t) => { const d = dayOf(t.at); return d >= cur.start && d <= today; }))
    .map((t) => {
      const inflow = t.amount > 0, returned = t.status === 'returned';
      const v = txnValue(t);
      return {
        id: t.id, what: txnWhat(t), when: `${short(dayOf(t.at))}, ${t.at.slice(11, 16)}`,
        value: inflow ? `+${v.value}` : v.value, detail: v.detail, source: t.source,
        tag: returned ? 'Devolvida' : CLASS_TAG[t.budgetClass], inflow, returned,
      };
    });
}
