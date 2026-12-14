import type { Txn } from './model';
import { addDays, dayOf, daysBetween, weekdayMon0 } from './dates';
import { flexibleIds, settingsForCycle, versionAt, type FixedBill, type Settings, type SettingsVersion } from './settings';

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
function opening(ym: string, incomes: Txn[], s: Settings, prevSalaryStart: string | undefined): { day: string; bySalary: boolean } | null {
  if (skipped(s, ym)) return null;
  const rule = cycleRuleAt(s, ym);
  if (rule.mode === 'fixed') return { day: `${ym}-${pad(rule.day)}`, bySalary: false };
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
  return cycleRuleAt(s, ym).day;
}

/**
 * Como o ciclo do mês `ym` abre: pelo salário (`day` = dia padrão, se o salário não chegar entre os dias 4 e 12) ou
 * sempre no mesmo dia (`day` = o dia fixo, 1 a 28). Versionado como o dia padrão; ajustes sem o campo: pelo salário.
 */
export interface CycleRule { mode: 'salary' | 'fixed'; day: number }
export function cycleRuleAt(s: Settings, ym: string): CycleRule {
  const v = versionAt(s, `${ym}-28`);
  const fixed = Math.trunc(v.fixedDay ?? Number.NaN);
  // um dia fora de 1 a 28 (backup mexido) fica no limite; sem dia que preste, pelo salário
  return v.cycleMode === 'fixed' && Number.isFinite(fixed)
    ? { mode: 'fixed', day: Math.min(28, Math.max(1, fixed)) }
    : { mode: 'salary', day: v.cycleDay ?? s.defaultCycleDay };
}

const monthIndex = (ym: string) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7));
/** Até quantos meses depois da versão uma abertura gravada nela ainda vale (mais que isso: backup mexido). */
const OPENS_MAX_AHEAD = 48;
/**
 * `opensFrom` / `opensEarly` de uma versão, se for um dia de verdade ("AAAA-MM-DD") e não absurdamente longe; senão
 * (backup mexido) é como se não existisse.
 */
export function openingField(v: SettingsVersion, key: 'opensFrom' | 'opensEarly'): string | undefined {
  const d = v[key];
  if (typeof d !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(d) || addDays(d, 0) !== d) return undefined;
  return monthIndex(d) - monthIndex(v.fromCycle) <= OPENS_MAX_AHEAD ? d : undefined;
}

/** Na troca de regra, nenhum ciclo abre nos meses antes de `opensFrom` (o ciclo de antes vai mais longe). */
function skipped(s: Settings, ym: string): boolean {
  const o = openingField(versionAt(s, `${ym}-28`), 'opensFrom');
  return !!o && ym < o.slice(0, 7);
}

/**
 * Abertura a mais no mês `ym`: a regra nova (a do mês seguinte) abre ainda neste mês, depois da abertura dele
 * (`opensEarly` na versão do mês seguinte). Só ela muda o mês de quem manda no ciclo (`ruleMonthOf`).
 */
function earlyOpening(s: Settings, ym: string): string | undefined {
  const e = openingField(versionAt(s, `${nextMonth(ym)}-28`), 'opensEarly');
  return e && e.slice(0, 7) === ym ? e : undefined;
}

/** Mês cuja regra vale para o ciclo que começa em `start` (o seguinte, se ele é a abertura a mais do mês). */
export function ruleMonthOf(s: Settings, start: string): string {
  const ym = start.slice(0, 7);
  const e = earlyOpening(s, ym);
  return e && start >= e ? nextMonth(ym) : ym;
}

/** Como abre o ciclo que começa em `start`. */
export const cycleRuleOf = (s: Settings, start: string): CycleRule => cycleRuleAt(s, ruleMonthOf(s, start));

/** A primeira abertura possível no mês pela regra: o dia fixo; pelo salário, o dia 4 (ou o padrão, se antes). */
const earliestOpen = (r: CycleRule) => (r.mode === 'fixed' ? r.day : Math.min(WINDOW_FROM, r.day));
/** A última abertura possível no mês pela regra: o dia fixo; pelo salário, o dia 12 (ou o padrão, se depois). */
const latestOpen = (r: CycleRule) => (r.mode === 'fixed' ? r.day : Math.max(WINDOW_TO, r.day));

/**
 * Onde uma troca de regra começa (`from`, a versão nova), o dia da primeira abertura pela regra nova e, se houver, a
 * abertura a mais no mês antes do de `from` (`early`: a nova, ou a que já abriu o ciclo de referência e fica).
 */
export interface RuleStart { from: string; opensFrom: string; early?: string }

/**
 * Quando uma regra nova de abertura passa a valer. 'this': depois do ciclo atual (que começou em `cycleStart`); 'next':
 * depois do próximo (a abertura dele pela regra de agora, no dia mais tarde possível). A primeira abertura pela regra nova
 * é a primeira, num mês depois do início de referência, que cai depois de hoje e pelo menos 20 dias depois dele; até lá
 * nenhum ciclo abre (o ciclo de referência vai até a véspera dela). Assim o ciclo atual nunca muda de início nem termina
 * antes de hoje, e nenhum ciclo fica com menos de 20 dias. A versão (`from`) começa no mês seguinte ao do início de
 * referência, no dia 4 ou na abertura nova, se antes (como `changeFrom`).
 */
export function ruleChangeFrom(s: Settings, cycleStart: string, when: 'this' | 'next', rule: CycleRule, today: string): RuleStart {
  let base = cycleStart;
  const startEarly = earlyOpening(s, cycleStart.slice(0, 7));
  let keepEarly = startEarly && cycleStart === startEarly ? startEarly : undefined; // o ciclo atual abriu "a mais": fica
  if (when === 'next') {
    if (startEarly && cycleStart < startEarly) base = keepEarly = startEarly; // o próximo já é a abertura a mais: fica
    else {
      keepEarly = undefined; // a versão nova começa dois meses depois: não mexe na do mês seguinte
      let ym = nextMonth(cycleStart.slice(0, 7));
      for (let g = 0; g < 24 && skipped(s, ym); g++) ym = nextMonth(ym);
      base = `${ym}-${pad(latestOpen(cycleRuleAt(s, ym)))}`;
    }
  }
  const first = nextMonth(base.slice(0, 7));
  // pode abrir ainda no mês da referência (dia fixo depois dela), senão nos seguintes
  let ym = base.slice(0, 7);
  for (let g = 0; g < 25; g++, ym = nextMonth(ym)) {
    const open = `${ym}-${pad(earliestOpen(rule))}`;
    if (open > today && open > base && daysBetween(base, open) >= MIN_CYCLE_GAP) break;
  }
  const opensFrom = `${ym}-${pad(earliestOpen(rule))}`;
  const early = ym < first ? opensFrom : keepEarly;
  const out: RuleStart = { from: `${first}-${pad(Math.min(WINDOW_FROM, rule.day))}`, opensFrom };
  if (early) out.early = early;
  return out;
}

const RULE_KEYS = ['cycleMode', 'fixedDay', 'cycleDay', 'opensFrom', 'opensEarly'] as const;

/**
 * Grava a regra de abertura a partir de `from` (uma versão nova, como `applyChange`) e também nas versões que já estavam
 * marcadas para depois dele: a regra vale "daqui em diante". O que estava marcado para começar num ciclo depois de
 * `from` (versões, contas, valores, fim de conta, gravados pelo dia 4 do mês de abertura) passa para o dia em que o
 * ciclo abre pela regra nova, se ela abre antes do dia 4 (dia fixo 1 a 3). Nada antes de `from` muda.
 */
export function applyCycleRule(s: Settings, rule: CycleRule, at: string | RuleStart): Settings {
  const from = typeof at === 'string' ? at : at.from;
  const opensFrom = typeof at === 'string' ? undefined : at.opensFrom;
  const opensEarly = typeof at === 'string' ? undefined : at.early;
  const fields: Partial<SettingsVersion> = rule.mode === 'fixed'
    ? { cycleMode: 'fixed', fixedDay: rule.day, opensFrom, opensEarly }
    : { cycleMode: 'salary', cycleDay: rule.day, opensFrom, opensEarly };
  const keep = (v: SettingsVersion): SettingsVersion => {
    const out: SettingsVersion = { ...v, ...fields }; // o outro dia (padrão do salário ou fixo) fica guardado
    for (const k of RULE_KEYS) if (out[k] === undefined) delete out[k];
    return out;
  };
  const open = rule.mode === 'fixed' ? rule.day : WINDOW_FROM;
  const month = from.slice(0, 7);
  // abertura a mais ainda no mês antes do de `from` (nova: ainda não estava nos ajustes): o que estava marcado para o
  // ciclo seguinte (de depois dela até `from`) passa a valer dela
  const early = opensEarly && opensEarly.slice(0, 7) < month && earlyOpening(s, opensEarly.slice(0, 7)) !== opensEarly ? opensEarly : undefined;
  /**
   * Um dia de começo (mês >= o de `from`, depois de `from`) entre a abertura nova e o dia 4 passa para a abertura nova;
   * um de depois da abertura a mais até `from` passa para ela.
   */
  const startAt = (d: string): string => {
    if (early && d > early && d <= from) return early;
    const dom = Number(d.slice(8, 10));
    return d > from && d.slice(0, 7) >= month && dom > open && dom <= WINDOW_FROM ? `${d.slice(0, 7)}-${pad(open)}` : d;
  };
  const endAt = (d: string): string => {
    const next = addDays(d, 1);
    const moved = startAt(next);
    return moved === next ? d : addDays(moved, -1);
  };

  const base = versionAt(s, from);
  const byDay = new Map<string, SettingsVersion>();
  // a regra vale pelo mês (`cycleRuleAt` lê o dia 28): uma versão do mesmo mês antes de `from` também fica com ela
  for (const v of s.versions) if (v.fromCycle < from && !(early && v.fromCycle > early)) byDay.set(v.fromCycle, v.fromCycle.slice(0, 7) === month ? keep(v) : v);
  if (early) {
    // as marcadas para depois da abertura a mais (até `from`) passam para ela, com a regra do mês dela (o ciclo de antes
    // continua abrindo como abria); na ordem, a mais nova vence
    const monthRule = versionAt(s, `${early.slice(0, 7)}-28`);
    for (const v of [...s.versions].filter((x) => x.fromCycle > early && x.fromCycle <= from).sort((a, b) => (a.fromCycle < b.fromCycle ? -1 : 1))) {
      const out: SettingsVersion = { ...v, fromCycle: early };
      for (const k of RULE_KEYS) { if (monthRule[k] === undefined) delete out[k]; else (out as unknown as Record<string, unknown>)[k] = monthRule[k]; }
      byDay.set(early, out);
    }
  }
  byDay.set(from, keep({ ...base, fromCycle: from }));
  // as de depois, na ordem: uma que cai no mesmo dia de outra (mais antiga) a substitui
  for (const v of [...s.versions].filter((x) => x.fromCycle >= from).sort((a, b) => (a.fromCycle < b.fromCycle ? -1 : 1))) {
    if (v.fromCycle === from) { byDay.set(from, keep({ ...v, fromCycle: from })); continue; }
    const day = startAt(v.fromCycle);
    byDay.set(day, keep({ ...v, fromCycle: day }));
  }
  const versions = [...byDay.values()].sort((a, b) => (a.fromCycle < b.fromCycle ? -1 : 1));

  const bills = s.bills.map((b): FixedBill => {
    const out: FixedBill = { ...b, fromCycle: startAt(b.fromCycle) };
    if (b.toCycle) out.toCycle = endAt(b.toCycle);
    if (b.history) {
      const h = new Map<string, number>();
      for (const e of b.history) h.set(startAt(e.fromCycle), e.amount); // na ordem: o mais novo no mesmo dia vence
      out.history = [...h].map(([fromCycle, amount]) => ({ fromCycle, amount })).sort((a, c) => (a.fromCycle < c.fromCycle ? -1 : 1));
    }
    return out;
  });
  return { ...s, versions, bills };
}

/**
 * Ciclos do primeiro mês com lançamentos até o ciclo que contém `until`.
 * O último termina no dia anterior à próxima abertura prevista (dia 10 se o salário ainda não chegou).
 */
export function cycles(txns: Txn[], s: Settings, until: string, since?: string): Cycle[] {
  const known = txns.filter((t) => dayOf(t.at) <= until);
  const fromData = known.length ? known.reduce((a, t) => (dayOf(t.at) < a ? dayOf(t.at) : a), until) : until;
  // `since`: começa pelo menos no ciclo desse dia (prévia de uma troca, mesmo sem lançamentos)
  const firstDay = since && since < fromData ? since : fromData;
  const incomes = known.filter((t) => t.kind === 'incomePix' && t.budgetClass !== 'ignore' && t.amount > 0);
  const lastYm = until.slice(0, 7);
  const starts: string[] = [];
  // Dado anterior à abertura do próprio mês pertence ao ciclo aberto no mês anterior.
  // (um mês sem abertura, na troca de regra, também pertence ao anterior)
  let firstYm = firstDay.slice(0, 7);
  for (let g = 0; g < 24; g++) {
    const o = opening(firstYm, incomes, s, undefined);
    if (o && o.day <= firstDay) break;
    firstYm = prevMonth(firstYm);
  }
  let salaryStart: string | undefined;
  for (let ym = firstYm, guard = 0; guard < 600; ym = nextMonth(ym), guard++) {
    const o = opening(ym, incomes, s, salaryStart);
    if (o) {
      starts.push(o.day);
      salaryStart = o.bySalary ? o.day : undefined;
    }
    // a regra nova abre ainda neste mês (sempre 20 dias ou mais depois da abertura de antes)
    const e = earlyOpening(s, ym);
    const last = starts[starts.length - 1];
    if (e && (!last || daysBetween(last, e) >= MIN_CYCLE_GAP)) {
      starts.push(e);
      salaryStart = undefined;
    }
    if (!o && !e) continue;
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
  // com a abertura a mais no mês (troca de regra), o ciclo dela começa nela: "deste ciclo" vale dela; "do próximo",
  // a partir do ciclo de antes, também
  const e = earlyOpening(s, cycleStart.slice(0, 7));
  if (e && when === 'this' && cycleStart >= e) return cycleStart;
  if (e && when === 'next' && cycleStart < e) return e;
  const ym = when === 'this' ? cycleStart.slice(0, 7) : nextMonth(cycleStart.slice(0, 7));
  return `${ym}-${pad(Math.min(WINDOW_FROM, cycleDayAt(s, ym), newCycleDay ?? WINDOW_FROM))}`;
}

/** Último dia (`toCycle`) para encerrar algo antes do ciclo de `cycleStart` ('this') ou depois dele ('next'). */
export function changeUntil(cycleStart: string, s: Settings, when: 'this' | 'next'): string {
  return addDays(changeFrom(cycleStart, s, when), -1);
}
