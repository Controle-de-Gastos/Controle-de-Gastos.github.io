// O que a tela Hoje mostra, calculado sem DOM a partir do core (dayStatus, upcomingBills, plannedOf).
// Sem lançamentos, o core já devolve o ciclo atual (dia padrão, orçamento cheio). Se o cálculo falhar,
// devolve um erro explícito: a tela nunca mostra números inventados.
import type { BudgetClass, Source, Txn } from '../core/model';
import { addDays, dayOf, daysBetween, weekdayMon0 } from '../core/dates';
import { formatBRL, formatCLP, formatUSD } from '../core/money';
import { amountAt, type Settings } from '../core/settings';
import { cycleStartOf, dayStatus, plannedOf, type DayStatus } from '../core/budget';
import { upcomingBills } from '../core/recurring';
import { DAY_LONG, shortDay } from './fmt';
import { pendingOutflows } from '../core/outflows';
import { pendingText } from './outflowView';

export type Rhythm = 'green' | 'amber' | 'red';
export type DayKind = 'off' | 'ok' | 'over' | 'today' | 'fut';
export interface WeekDay { day: string; label: string; kind: DayKind; size: number; value: string; now: boolean }
export interface Strong { strong: string; rest: string }
/** `tag`: a classe quando não é gasto variável ("sem classe", "conta fixa", "guardar"); null no variável. */
export interface RecentSpend { id: string; what: string; value: string; detail: string | null; source: Source; tag: string | null }

export interface HojeView {
  empty: boolean;
  invite: string | null;
  dayLabel: string;
  cycleLabel: string;
  rhythm: Rhythm;
  chip: string;
  allowance: number;
  remaining: number;
  budget: number;
  /** 0…1, nível da bolha. */
  fraction: number;
  restLine: string;
  rhythmLine: Strong;
  week: { text: string; over: boolean; days: WeekDay[] };
  reminders: Strong[];
  /** Para cada lembrete, na mesma ordem: a conta e o vencimento (tocar abre a folha da conta); null nos outros. */
  reminderBills: (BillDue | null)[];
  /** "N saídas sem classe" (ainda fora do orçamento); null sem nenhuma. */
  unclassified: string | null;
  recent: RecentSpend[];
}
export interface HojeError { error: string }
/** A conta e o vencimento de um lembrete da Hoje. */
export interface BillDue { billId: string; due: string; overdue: boolean }

export const INVITE = 'Importe um extrato ou registre um gasto para começar.';
export const BUDGET_ERROR = 'Não deu para calcular o orçamento. Feche e abra o app de novo; se continuar, confira os ajustes.';
const DAY_SHORT = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'];
const CHIP: Record<Rhythm, string> = { green: 'Em dia', amber: 'Atenção', red: 'Acima do ritmo' };
const RECENT = 5;
const RECENT_TAG: Partial<Record<BudgetClass, string>> = { unclassified: 'sem classe', fixed: 'conta fixa', savings: 'guardar' };
const EXCESS_DAYS = 3; // "acima do previsto" fica nos lembretes por 3 dias depois do pagamento

const short = shortDay;
const noPrefix = (minor: number) => formatBRL(minor).replace('R$ ', '');
const brlOf = (t: Txn) => t.brl ?? (t.currency === 'BRL' ? t.amount : undefined);

/** "R$ 20,35" → { int: '20', frac: ',35' }, para o valor grande com centavos menores. */
export function moneyParts(minor: number): { int: string; frac: string } {
  const [int, frac] = noPrefix(minor).split(',');
  return { int, frac: `,${frac}` };
}

/** Rótulo da bolinha do dia: reais inteiros (com milhar); menos de R$ 1 vira "<1". */
function dayValue(spent: number): string {
  if (spent <= 0) return '';
  if (spent < 100) return '<1';
  return moneyParts(Math.round(spent / 100) * 100).int;
}

function whenLabel(today: string, due: string): string {
  const diff = daysBetween(today, due);
  if (diff === 0) return 'hoje';
  if (diff === 1) return 'amanhã';
  if (diff === -1) return 'ontem';
  if (Math.abs(diff) > 6) return `dia ${Number(due.slice(8, 10))}`;
  return DAY_LONG[weekdayMon0(due)];
}

function weekDays(today: string, st: DayStatus): WeekDay[] {
  const { cycle, week } = st;
  // Diária da semana em curso: o orçamento dela (com sobra/excesso que passa adiante) ÷ os dias dela no ciclo.
  const daily = week.budget / (daysBetween(week.start, week.end) + 1);
  const monday = addDays(today, -weekdayMon0(today));
  return DAY_SHORT.map((label, i) => {
    const day = addDays(monday, i);
    const now = day === today;
    const spent = st.spentByDay[day] ?? 0;
    const size = Math.max(12, Math.min(40, 12 + (daily > 0 ? (spent / daily) * 14 : 0)));
    const sized = { day, label, now, size, value: dayValue(spent) };
    if (day < cycle.start || day > cycle.end) return { ...sized, kind: 'off', size: 12, value: '' };
    if (day > today) return { ...sized, kind: 'fut', size: 6, value: '' };
    if (now && spent <= 0) return { ...sized, kind: 'today', size: 13 };
    return { ...sized, kind: spent > daily ? 'over' : 'ok' };
  });
}

/** As últimas saídas (variável, conta fixa, guardar ou ainda sem classe; nunca renda nem "fora do orçamento"),
 *  da mais recente para a mais antiga. */
function recentSpends(today: string, txns: Txn[]): RecentSpend[] {
  return newestFirst(txns.filter((t) => t.budgetClass !== 'ignore' && t.budgetClass !== 'income' && t.status === 'approved' && t.amount < 0 && dayOf(t.at) <= today))
    .slice(0, RECENT)
    .map((t) => ({ id: t.id, what: txnWhat(t), ...txnValue(t), source: t.source, tag: RECENT_TAG[t.budgetClass] ?? null }));
}

/** Do mais recente para o mais antigo; no mesmo minuto, o registrado por último (mais adiante na lista) primeiro. */
export function newestFirst(txns: Txn[]): Txn[] {
  return txns.map((t, i) => [t, i] as const)
    .sort(([a, i], [b, j]) => (a.at < b.at ? 1 : a.at > b.at ? -1 : j - i))
    .map(([t]) => t);
}

/** O nome do lançamento numa lista. */
export const txnWhat = (t: Txn): string => t.merchant ?? t.merchantRaw ?? t.category ?? 'Gasto';

/** Valor sem sinal em R$ ("~" se estimado) e, em compra estrangeira com R$, o valor original ao lado. Sem R$, o original. */
export function txnValue(t: Txn): { value: string; detail: string | null } {
  const brl = brlOf(t), amount = Math.abs(t.amount);
  const original = t.currency === 'CLP' ? formatCLP(amount) : t.currency === 'USD' ? formatUSD(amount) : null;
  const value = brl !== undefined ? `${t.brlSource === 'estimate' ? '~' : ''}${formatBRL(Math.abs(brl))}` : original ?? formatBRL(amount);
  return { value, detail: brl !== undefined && t.currency !== 'BRL' ? original : null };
}

/** Contas pagas acima do previsto neste ciclo (a diferença sai do variável), nos 3 dias depois do pagamento.
 *  Conta cujo pagamento pode ser maior nunca entra: o excesso dela não sai do variável. */
function excessReminders(today: string, txns: Txn[], s: Settings, st: DayStatus): Strong[] {
  const planned = plannedOf(s, st.cycle.start, txns);
  const out: Strong[] = [];
  for (const bill of s.bills) {
    if (bill.aggregate || bill.flexible || !(bill.id in planned)) continue;
    const pays = txns.filter((t) => {
      const d = dayOf(t.at), v = brlOf(t);
      return t.budgetClass === 'fixed' && t.fixedBillId === bill.id && v !== undefined && v < 0 && d >= st.cycle.start && d <= today;
    });
    if (!pays.length) continue;
    const last = pays.reduce((a, t) => (dayOf(t.at) > a ? dayOf(t.at) : a), '');
    if (daysBetween(last, today) > EXCESS_DAYS) continue;
    const excess = pays.reduce((a, t) => a - (brlOf(t) ?? 0), 0) - planned[bill.id];
    if (excess > 0) out.push({ strong: bill.name, rest: `: ${formatBRL(excess)} acima do previsto` });
  }
  return out;
}

export function hojeView(today: string, txns: Txn[], s: Settings): HojeView | HojeError {
  let st: DayStatus, reminders: Strong[], reminderBills: (BillDue | null)[];
  try {
    st = dayStatus(today, txns, s);
    if (!st?.cycle || today < st.cycle.start || today > st.cycle.end) return { error: BUDGET_ERROR };
    // o valor de uma conta com histórico é o do ciclo que contém o vencimento
    const startOf = cycleStartOf(txns, s);
    const due = upcomingBills(today, txns, s).filter((b) => !b.paid);
    const excess = excessReminders(today, txns, s, st);
    reminderBills = [...due.map((b) => ({ billId: b.bill.id, due: b.dueDate, overdue: !!b.overdue })), ...excess.map(() => null)];
    reminders = due
      .map((b) => ({
        strong: `${b.bill.name} ${b.overdue ? 'venceu' : 'vence'} ${whenLabel(today, b.dueDate)}`,
        rest: `, ${formatBRL(amountAt(b.bill, startOf(b.dueDate)))}`,
      }))
      .concat(excess);
  } catch {
    return { error: BUDGET_ERROR };
  }
  const { cycle } = st;
  const budget = cycle.budget;
  const remaining = st.remaining;
  const delta = st.deltaVsExpected;
  const rhythmLine: Strong =
    delta > 0 ? { strong: `${formatBRL(delta)} acima`, rest: ' do ritmo do ciclo' }
    : delta < 0 ? { strong: `${formatBRL(-delta)} abaixo`, rest: ' do ritmo do ciclo' }
    : { strong: 'No ritmo', rest: ' do ciclo' };
  const free = st.week.free;
  const empty = txns.length === 0;
  return {
    empty,
    invite: empty ? INVITE : null,
    dayLabel: `Dia ${st.dayIndex} de ${cycle.days}`,
    cycleLabel: `Ciclo de ${short(cycle.start)} a ${short(cycle.end)}`,
    rhythm: st.rhythm,
    chip: CHIP[st.rhythm],
    allowance: st.dailyAllowance,
    remaining,
    budget,
    fraction: budget > 0 ? Math.max(0, Math.min(1, remaining / budget)) : 0,
    restLine: remaining >= 0
      ? `restam ${formatBRL(remaining)} de ${noPrefix(budget)}`
      : `${formatBRL(-remaining)} acima de ${noPrefix(budget)}`,
    rhythmLine,
    week: {
      text: free >= 0 ? `${formatBRL(free)} livres até ${DAY_LONG[weekdayMon0(st.week.end)]}` : `${formatBRL(-free)} acima da semana`,
      over: free < 0,
      days: weekDays(today, st),
    },
    reminders,
    reminderBills,
    unclassified: pendingText(pendingOutflows(txns).length),
    recent: recentSpends(today, txns),
  };
}

const BACKUP_DAYS = 30;

/** Lembrete de backup na Hoje: nunca feito (com dados) ou o último há mais de 30 dias. Sem dados, nada a lembrar. */
export function backupReminder(today: string, lastBackup: string | undefined, hasData: boolean): string | null {
  if (!hasData) return null;
  if (!lastBackup) return 'Você ainda não fez backup.';
  const days = daysBetween(lastBackup, today);
  return days > BACKUP_DAYS ? `Último backup há ${days} dias. Fazer backup agora?` : null;
}
