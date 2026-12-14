import type { Txn } from './model';
import { dayOf } from './dates';

export interface FixedBill {
  id: string; name: string; amount: number; dueDay: number; payKind: 'pixOut' | 'p2pOut' | 'bill';
  variable: boolean;
  /** Valor-total provisório de várias contas (não é um pagamento): conta no fixedTotal, mas nunca vira lembrete, vínculo nem sugestão. */
  aggregate?: boolean;
  fromCycle: string; toCycle?: string;     // ciclos identificados pelo dia de início
  /** Valores ao longo do tempo (mudança "a partir deste ciclo ou do próximo"); `amount` é sempre o mais recente. */
  history?: { fromCycle: string; amount: number }[];
}
export interface SettingsVersion {
  fromCycle: string; salary: number; savings: { type: 'abs' | 'pct'; value: number }; variableOverride?: number;
  /** Dia em que o ciclo abre sem salário na janela (dia 4 a 12); sem ele, vale `Settings.defaultCycleDay`. */
  cycleDay?: number;
}
export interface Settings { versions: SettingsVersion[]; bills: FixedBill[]; defaultCycleDay: number }

export interface CycleSettings { salary: number; fixedTotal: number; savings: number; variable: number; bills: FixedBill[] }

/** Salário 1.800,00; fixas 777,28; guardar 360,00 => variável 662,72. */
export function defaultSettings(): Settings {
  return {
    versions: [{ fromCycle: '0000-01-01', salary: 180000, savings: { type: 'abs', value: 36000 } }],
    bills: [{ id: 'fixas', name: 'Contas fixas', amount: 77728, dueDay: 10, payKind: 'pixOut', variable: false, aggregate: true, fromCycle: '0000-01-01' }],
    defaultCycleDay: 10,
  };
}

/** Versão em vigor num dia (a mais recente com fromCycle <= dia; senão a mais antiga). */
export function versionAt(s: Settings, day: string): SettingsVersion {
  let found: SettingsVersion | undefined;
  for (const v of s.versions) if (v.fromCycle <= day && (!found || v.fromCycle >= found.fromCycle)) found = v;
  return found ?? s.versions.reduce((a, b) => (a.fromCycle <= b.fromCycle ? a : b));
}

const paidMinor = (t: Txn) => Math.abs(t.brl ?? (t.currency === 'BRL' ? t.amount : 0));

/** Valor da conta que vale num dia (pelo histórico); sem histórico, `amount`. */
export function amountAt(b: FixedBill, day: string): number {
  const h = b.history;
  if (!h?.length) return b.amount;
  let found = h[0];
  for (const e of h) if (e.fromCycle <= day) found = e;
  return found.amount;
}

/** Valor previsto de uma conta no ciclo; variável = média dos últimos 3 pagamentos anteriores ao ciclo. */
function billAmount(b: FixedBill, cycleStart: string, txns: Txn[]): number {
  if (!b.variable) return amountAt(b, cycleStart);
  const paid = txns
    .filter((t) => t.fixedBillId === b.id && dayOf(t.at) < cycleStart)
    .sort((a, c) => (a.at < c.at ? -1 : a.at > c.at ? 1 : 0))
    .slice(-3);
  if (paid.length === 0) return amountAt(b, cycleStart);
  return Math.round(paid.reduce((acc, t) => acc + paidMinor(t), 0) / paid.length);
}

export function settingsForCycle(s: Settings, cycleStart: string, txns: Txn[]): CycleSettings {
  const v = versionAt(s, cycleStart);
  const bills = s.bills.filter((b) => b.fromCycle <= cycleStart && (!b.toCycle || b.toCycle >= cycleStart));
  const fixedTotal = bills.reduce((acc, b) => acc + billAmount(b, cycleStart, txns), 0);
  const savings = v.savings.type === 'abs' ? v.savings.value : Math.round((v.salary * v.savings.value) / 100);
  const variable = v.variableOverride ?? v.salary - fixedTotal - savings;
  return { salary: v.salary, fixedTotal, savings, variable, bills };
}

/** Cria/substitui a versão que começa em fromCycle, herdando o resto da vigente; nunca altera as anteriores. */
export function applyChange(s: Settings, change: Partial<SettingsVersion>, fromCycle: string): Settings {
  const prev = versionAt(s, fromCycle);
  const next: SettingsVersion = { ...prev, ...change, fromCycle };
  const versions = s.versions.filter((v) => v.fromCycle !== fromCycle).concat(next)
    .sort((a, b) => (a.fromCycle < b.fromCycle ? -1 : 1));
  return { ...s, versions };
}

const editBill = (s: Settings, id: string, fn: (b: FixedBill) => FixedBill | null): Settings => ({
  ...s,
  bills: s.bills.flatMap((b) => { if (b.id !== id) return [b]; const out = fn(b); return out ? [out] : []; }),
});

/** Novo valor a partir de `from`: o passado fica com o valor antigo (histórico); mudanças de `from` em diante são trocadas. */
export function setBillAmount(s: Settings, id: string, amount: number, from: string): Settings {
  return editBill(s, id, (b) => {
    const before = (b.history ?? [{ fromCycle: b.fromCycle, amount: b.amount }]).filter((e) => e.fromCycle < from && e.fromCycle >= b.fromCycle);
    const history = [...before, { fromCycle: from > b.fromCycle ? from : b.fromCycle, amount }];
    const out: FixedBill = { ...b, amount };
    if (history.length > 1) out.history = history; else delete out.history;
    return out;
  });
}

/** Encerra a conta: `toCycle` é o último dia em que ela ainda vale para um ciclo. Se ela nem começou, sai da lista. */
export function endBill(s: Settings, id: string, toCycle: string): Settings {
  return editBill(s, id, (b) => (b.fromCycle > toCycle ? null : { ...b, toCycle }));
}

/** Nome, vencimento, forma de pagamento e "valor variável" mudam no lugar (não mexem no orçamento do passado). */
export function updateBill(s: Settings, id: string, patch: Partial<Pick<FixedBill, 'name' | 'dueDay' | 'payKind' | 'variable'>>): Settings {
  return editBill(s, id, (b) => ({ ...b, ...patch }));
}
