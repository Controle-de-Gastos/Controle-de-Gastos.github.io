// Textos e opções das saídas sem classe (Hoje, Importar, Histórico, Estatísticas), sem DOM.
import type { Txn } from '../core/model';
import { dayOf } from '../core/dates';
import { formatBRL } from '../core/money';
import { settingsForCycle, type Settings } from '../core/settings';
import { REST_BILL_NAME } from '../core/importFlow';
import type { BillOption } from './OutflowPicker';

/** "1 saída sem classe" / "3 saídas sem classe"; null sem nenhuma. */
export const pendingText = (count: number): string | null =>
  count <= 0 ? null : count === 1 ? '1 saída sem classe' : `${count} saídas sem classe`;

/** Ao lado dos totais: "+ 2 sem classe (R$ 912,80)"; null sem nenhuma (o total do período está completo). */
export const unclassifiedLine = (u: { count: number; total: number }): string | null =>
  u.count <= 0 ? null : `+ ${u.count} sem classe (${formatBRL(u.total)})`;

/** Contas fixas que valem no ciclo da saída. `cycleStart`: início do ciclo que contém um dia (cycleStartOf). */
export function billOptions(t: Txn, s: Settings, txns: Txn[], cycleStart: (day: string) => string): BillOption[] {
  return settingsForCycle(s, cycleStart(dayOf(t.at)), txns).bills.map((b) => ({ id: b.id, name: b.aggregate ? REST_BILL_NAME : b.name }));
}
