// Cópia congelada de src/core/budget.ts em 2a15191 (antes do Update 6), só para o teste de regressão do modo salário.
import type { Txn } from '../../src/core/model';
import { addDays, dayOf, daysBetween, weekdayMon0 } from '../../src/core/dates';
import { flexibleIds, settingsForCycle, versionAt, type Settings } from '../../src/core/settings';

export interface Cycle { start: string; end: string; days: number; budget: number }   // end inclusivo
export interface Week { start: string; end: string; budget: number; spent: number }
export interface DayStatus {
  cycle: Cycle; dayIndex: number; remaining: number; dailyAllowance: number;
  expected: number; rhythm: 'green' | 'amber' | 'red'; deltaVsExpected: number;
  week: { start: string; end: string; budget: number; spent: number; free: number }; spentByDay: Record<string, number>;
}

const MIN_INCOME = 150000;
const WINDOW_FROM = 4;
const WINDOW_TO = 12;
const MIN_CYCLE_GAP = 20;
const pad = (n: number) => String(n).padStart(2, '0');

function nextMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
}

function prevMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
}

/**
 * Dia de abertura do ciclo do mês `ym` (spec §9) e se foi uma entrada (salário) que abriu.
 * `prevSalaryStart`: início anterior, só se ele foi aberto por salário. A folga de 20 dias da "receita extra" vale só
 * em relação a ele: depois de um início pelo dia padrão (mês sem salário), o salário seguinte sempre abre o ciclo.
 */
function opening(ym: string, incomes: Txn[], s: Settings, prevSalaryStart: string | undefined): { day: string; bySalary: boolean } {
  const inWindow = incomes
    .filter((t) => {
      const d = dayOf(t.at);
      const dom = Number(d.slice(8, 10));
      return d.startsWith(ym) && dom >= WINDOW_FROM && dom <= WINDOW_TO &&
        (prevSalaryStart === undefined || daysBetween(prevSalaryStart, d) >= MIN_CYCLE_GAP);
    })
    .sort((a, b) => (a.at < b.at ? -1 : 1));
  const exact = inWindow.find((t) => t.amount === versionAt(s, dayOf(t.at)).salary);
  const hit = exact ?? inWindow.find((t) => t.amount >= MIN_INCOME);
  return hit ? { day: dayOf(hit.at), bySalary: true } : { day: `${ym}-${pad(cycleDayAt(s, ym))}`, bySalary: false };
}

/**
 * Dia padrão do ciclo do mês `ym` (versionado como o salário: mudar "deste ciclo" ou "do próximo" nunca mexe nos
 * ciclos que já passaram). A versão vale para o mês em que começa: o ciclo abre no máximo no dia 28.
 */
export function cycleDayAt(s: Settings, ym: string): number {
  return versionAt(s, `${ym}-28`).cycleDay ?? s.defaultCycleDay;
}

/**
 * Ciclos do primeiro mês com lançamentos até o ciclo que contém `until`.
 * O último termina no dia anterior à próxima abertura prevista (dia 10 se o salário ainda não chegou).
 */
export function cycles(txns: Txn[], s: Settings, until: string): Cycle[] {
  const known = txns.filter((t) => dayOf(t.at) <= until);
  const firstDay = known.length ? known.reduce((a, t) => (dayOf(t.at) < a ? dayOf(t.at) : a), until) : until;
  const incomes = known.filter((t) => t.kind === 'incomePix' && t.budgetClass !== 'ignore' && t.amount > 0);
  const lastYm = until.slice(0, 7);
  const starts: string[] = [];
  // Dado anterior à abertura do próprio mês pertence ao ciclo aberto no mês anterior.
  let firstYm = firstDay.slice(0, 7);
  if (firstDay < opening(firstYm, incomes, s, undefined).day) firstYm = prevMonth(firstYm);
  let salaryStart: string | undefined;
  for (let ym = firstYm, guard = 0; guard < 600; ym = nextMonth(ym), guard++) {
    const o = opening(ym, incomes, s, salaryStart);
    starts.push(o.day);
    salaryStart = o.bySalary ? o.day : undefined;
    if (ym > lastYm) break;
  }
  const out: Cycle[] = [];
  for (let i = 0; i + 1 < starts.length; i++) {
    if (starts[i] > until) break;
    const start = starts[i];
    const end = addDays(starts[i + 1], -1);
    out.push({ start, end, days: daysBetween(start, end) + 1, budget: settingsForCycle(s, start, txns).variable });
  }
  return out;
}

/** Ciclo que contém o dia; undefined se o dia é anterior ao primeiro ciclo (nunca é atribuído a um ciclo posterior). */
export function cycleOf(day: string, cs: Cycle[]): Cycle | undefined {
  let found: Cycle | undefined;
  for (const c of cs) if (c.start <= day) found = c;
  return found;
}

/**
 * Para valores de conta com histórico: o início do ciclo que contém cada dia (o valor muda por ciclo, não pelo dia do
 * calendário). Dia anterior ao primeiro ciclo fica com ele mesmo; dia depois dos lançamentos cai no último ciclo aberto.
 */
export function cycleStartOf(txns: Txn[], s: Settings): (day: string) => string {
  const last = txns.reduce((a, t) => (dayOf(t.at) > a ? dayOf(t.at) : a), '');
  let upTo = '';
  let cs: Cycle[] = [];
  return (day) => {
    if (day > upTo) { upTo = day > last ? day : last; cs = cycles(txns, s, upTo); }
    return cycleOf(day, cs)?.start ?? day;
  };
}

/**
 * Gasto por dia que sai do variável: lançamentos variáveis + excesso de conta fixa acima do previsto
 * (spec §5.4b). O previsto de cada conta vale uma vez por ciclo: parcelas consomem o mesmo saldo.
 * `flexible`: contas cujo pagamento pode ser maior (o resto já está em outras contas): nunca há excesso.
 */
function spentByDayIn(txns: Txn[], from: string, to: string, planned: Record<string, number>, flexible: ReadonlySet<string> = NONE): Record<string, number> {
  return consume(txns, from, to, planned, flexible).byDay;
}

const NONE: ReadonlySet<string> = new Set();

/** O gasto por dia, o previsto que sobra de cada conta depois de [from, to] e o excesso de cada pagamento (id → valor). */
function consume(txns: Txn[], from: string, to: string, planned: Record<string, number>, flexible: ReadonlySet<string> = NONE): { byDay: Record<string, number>; left: Record<string, number>; excess: Record<string, number> } {
  const out: Record<string, number> = {};
  const excess: Record<string, number> = {};
  const allowance = { ...planned };
  const add = (d: string, v: number) => { if (v !== 0) out[d] = (out[d] ?? 0) + v; };
  const sorted = txns.filter((t) => { const d = dayOf(t.at); return d >= from && d <= to; })
    .sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0));
  for (const t of sorted) {
    const d = dayOf(t.at);
    const minor = t.brl ?? (t.currency === 'BRL' ? t.amount : 0);
    if (t.budgetClass === 'variable') add(d, -minor);
    else if (t.budgetClass === 'fixed' && t.fixedBillId && t.fixedBillId in allowance && minor < 0) {
      const used = Math.min(-minor, allowance[t.fixedBillId]);
      allowance[t.fixedBillId] -= used;
      // "pode ser maior": o resto do pagamento que usou o previsto já está em outras contas; um pagamento a mais no
      // ciclo (previsto já usado) conta inteiro
      if (!flexible.has(t.fixedBillId) || used === 0) {
        add(d, -minor - used);
        if (-minor - used !== 0) excess[t.id] = (excess[t.id] ?? 0) - minor - used;
      }
    }
  }
  for (const d of Object.keys(out)) if (out[d] === 0) delete out[d];
  return { byDay: out, left: allowance, excess };
}

/**
 * Quanto cada pagamento de conta fixa em [from, to] passou do previsto e saiu do variável (id → valor > 0), pela mesma
 * conta de `spentVariable`: a soma é o que as Estatísticas chamam de "Contas fixas".
 */
export function fixedExcessByTxn(txns: Txn[], from: string, to: string, planned: Record<string, number>, flexible: ReadonlySet<string> = NONE): Record<string, number> {
  return consume(txns, from, to, planned, flexible).excess;
}

/**
 * Previsto de cada conta que ainda resta no início de `from` (o que já foi pago no ciclo antes dele consome o previsto,
 * pela mesma conta de `spentVariable`): um período no meio do ciclo mostra o mesmo excesso que o ciclo mostra.
 */
export function plannedLeft(planned: Record<string, number>, txns: Txn[], cycleStart: string, from: string, flexible: ReadonlySet<string> = NONE): Record<string, number> {
  return from > cycleStart ? consume(txns, cycleStart, addDays(from, -1), planned, flexible).left : { ...planned };
}

const total = (r: Record<string, number>, from: string, to: string) =>
  Object.entries(r).reduce((a, [d, v]) => (d >= from && d <= to ? a + v : a), 0);

/**
 * Gasto variável (positivo, minor BRL) entre dois dias inclusivos. `planned`: previsto por conta fixa.
 * `flexible`: contas sem excesso (`flexibleIds`).
 */
export function spentVariable(txns: Txn[], from: string, to: string, planned: Record<string, number>, flexible: ReadonlySet<string> = NONE): number {
  return total(spentByDayIn(txns, from, to, planned, flexible), from, to);
}

/** Previsto por conta fixa vigente no ciclo (usa a média das últimas 3 para contas variáveis). */
export function plannedOf(s: Settings, cycleStart: string, txns: Txn[]): Record<string, number> {
  const bills = settingsForCycle(s, cycleStart, txns).bills;
  const out: Record<string, number> = {};
  for (const b of bills) out[b.id] = settingsForCycle({ ...s, bills: [b] }, cycleStart, txns).fixedTotal;
  return out;
}

/**
 * Semanas (segunda a domingo, recortadas pelo ciclo). Sobra e excesso passam adiante: o restante
 * no início de cada semana desconta o gasto real das semanas já iniciadas (start <= asOf) e o
 * orçamento planejado das que ainda não começaram; a última recebe o resto, e a soma fecha.
 */
function weeksOf(cycle: Cycle, byDay: Record<string, number>, asOf: string): Week[] {
  const weeks: Week[] = [];
  let start = cycle.start;
  let used = 0;
  while (start <= cycle.end) {
    const end = [addDays(start, 6 - weekdayMon0(start)), cycle.end].sort()[0];
    const daysInWeek = daysBetween(start, end) + 1;
    const daysLeft = daysBetween(start, cycle.end) + 1;
    const remaining = cycle.budget - used;
    const budget = end === cycle.end ? remaining : Math.round((remaining * daysInWeek) / daysLeft);
    const spent = total(byDay, start, end);
    weeks.push({ start, end, budget, spent });
    used += start <= asOf ? spent : budget;
    start = addDays(end, 1);
  }
  return weeks;
}

function rhythmOf(spent: number, expected: number): 'green' | 'amber' | 'red' {
  if (spent <= expected) return 'green';
  return spent * 10 <= expected * 11 ? 'amber' : 'red';
}

export function dayStatus(today: string, txns: Txn[], s: Settings): DayStatus {
  const cs = cycles(txns, s, today);
  const cycle = cycleOf(today, cs) ?? cs[0];
  const planned = plannedOf(s, cycle.start, txns);
  const byDay = spentByDayIn(txns, cycle.start, today, planned, flexibleIds(s));
  const spent = total(byDay, cycle.start, today);
  const dayIndex = daysBetween(cycle.start, today) + 1;
  const remaining = cycle.budget - spent;
  const daysLeft = Math.max(1, cycle.days - dayIndex + 1);
  const expected = Math.round((cycle.budget * dayIndex) / cycle.days);
  const rhythm = remaining < 0 ? 'red' : rhythmOf(spent, expected);
  const weeks = weeksOf(cycle, byDay, today);
  const w = weeks.find((x) => x.start <= today && today <= x.end) ?? weeks[0];
  return {
    cycle, dayIndex, remaining, dailyAllowance: Math.max(0, Math.round(remaining / daysLeft)),
    expected, rhythm, deltaVsExpected: spent - expected,
    week: { start: w.start, end: w.end, budget: w.budget, spent: w.spent, free: w.budget - w.spent },
    spentByDay: byDay,
  };
}

/** Selos por semana, calculados como em dayStatus para o mesmo `asOf` (hoje): só conta gasto até asOf. */
export function weekBadges(cycle: Cycle, txns: Txn[], s: Settings, asOf: string): { start: string; budget: number; spent: number; badge: 'ok' | 'warn' | 'over' }[] {
  const byDay = spentByDayIn(txns, cycle.start, asOf < cycle.end ? asOf : cycle.end, plannedOf(s, cycle.start, txns), flexibleIds(s));
  return weeksOf(cycle, byDay, asOf).map((w) => ({
    start: w.start, budget: w.budget, spent: w.spent,
    badge: w.spent <= w.budget ? 'ok' : w.spent * 10 <= w.budget * 11 ? 'warn' : 'over',
  }));
}

/**
 * Primeiro dia a partir do qual uma mudança vale para o ciclo que começa em `cycleStart` ('this') ou para o seguinte
 * ('next'). O ciclo do mês abre entre os dias 4 e 12 (ou no dia padrão), então a mudança passa a valer no dia 4 daquele
 * mês (ou no dia padrão, se for antes): continua certa mesmo se o salário chegar antes ou depois do previsto.
 * `newCycleDay`: ao mudar o próprio dia padrão para antes do dia 4, a mudança começa nele.
 */
export function changeFrom(cycleStart: string, s: Settings, when: 'this' | 'next', newCycleDay?: number): string {
  const ym = when === 'this' ? cycleStart.slice(0, 7) : nextMonth(cycleStart.slice(0, 7));
  return `${ym}-${pad(Math.min(WINDOW_FROM, cycleDayAt(s, ym), newCycleDay ?? WINDOW_FROM))}`;
}

/** Último dia (`toCycle`) para encerrar algo antes do ciclo de `cycleStart` ('this') ou depois dele ('next'). */
export function changeUntil(cycleStart: string, s: Settings, when: 'this' | 'next'): string {
  return addDays(changeFrom(cycleStart, s, when), -1);
}
