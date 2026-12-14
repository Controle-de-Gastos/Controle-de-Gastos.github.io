import type { Txn } from './model';
import { dayOf } from './dates';
import { payeeKey } from './merchant';
import { withinPct } from './tolerance';

export interface FixedBill {
  id: string; name: string; amount: number; dueDay: number; payKind: 'pixOut' | 'p2pOut' | 'bill';
  variable: boolean;
  /** Valor-total provisório de várias contas (não é um pagamento): conta no fixedTotal, mas nunca vira lembrete, vínculo nem sugestão. */
  aggregate?: boolean;
  fromCycle: string; toCycle?: string;     // ciclos identificados pelo dia de início
  /** Valores ao longo do tempo (mudança "a partir deste ciclo ou do próximo"); `amount` é sempre o mais recente. */
  history?: { fromCycle: string; amount: number }[];
  /** "Reconhecer pagamentos para": nome de quem recebe (como no comprovante); casa sem olhar o valor. */
  payee?: string;
  /** O pagamento pode ser maior que a conta (o resto já está em outras contas): o excesso nunca sai do variável. */
  flexible?: boolean;
}
/** "Já paga" marcada à mão para um vencimento ("AAAA-MM-DD"), sem lançamento. */
export interface PaidMark { billId: string; due: string }
export interface SettingsVersion {
  fromCycle: string; salary: number; savings: { type: 'abs' | 'pct'; value: number }; variableOverride?: number;
  /** Dia em que o ciclo abre sem salário na janela (dia 4 a 12); sem ele, vale `Settings.defaultCycleDay`. */
  cycleDay?: number;
  /**
   * Como o ciclo abre: 'salary' (sem o campo, como nos ajustes antigos) pelo PIX do salário entre os dias 4 e 12;
   * 'fixed' sempre no dia `fixedDay` (1 a 28) de cada mês, sem olhar o salário.
   */
  cycleMode?: 'salary' | 'fixed';
  fixedDay?: number;
  /**
   * Primeira abertura pela regra desta versão ("AAAA-MM-DD"), gravada na troca de regra: nos meses antes dela nenhum
   * ciclo abre (o ciclo de antes vai até a véspera dela), para nenhum ciclo ter menos de 20 dias nem terminar antes de hoje.
   */
  opensFrom?: string;
  /**
   * Troca de regra que abre ainda no mês antes desta versão (dia fixo depois da abertura de antes): o dia dessa abertura
   * a mais. Só vale na versão que manda no mês seguinte a ele.
   */
  opensEarly?: string;
}
export interface Settings { versions: SettingsVersion[]; bills: FixedBill[]; defaultCycleDay: number; paidMarks?: PaidMark[] }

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
/**
 * A conta vale para o pagamento pelo ciclo dele (como em `settingsForCycle`): `fromCycle` até `toCycle`, comparados com o
 * início do ciclo do dia. Um pagamento de antes do ciclo em que a conta começa não tem previsto para consumir.
 */
export function billInCycle(b: FixedBill, cycleStart: string): boolean {
  return b.fromCycle <= cycleStart && (!b.toCycle || b.toCycle >= cycleStart);
}

export function amountAt(b: FixedBill, day: string): number {
  const h = b.history;
  if (!h?.length) return b.amount;
  let found = h[0];
  for (const e of h) if (e.fromCycle <= day) found = e;
  return found.amount;
}

/**
 * Valor previsto de uma conta no ciclo; variável = média dos últimos 3 pagamentos anteriores ao ciclo. Conta cujo
 * pagamento pode ser maior usa sempre o valor dela (a média dos pagamentos grandes inflaria as fixas).
 */
function billAmount(b: FixedBill, cycleStart: string, txns: Txn[]): number {
  if (!b.variable || b.flexible) return amountAt(b, cycleStart);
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

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Cria/substitui a versão que começa em fromCycle, herdando o resto da vigente; nunca altera as anteriores. Nas versões
 * de depois (marcadas para ciclos seguintes), cada campo mudado segue enquanto elas só carregavam a cópia do valor de
 * antes; a primeira com um valor diferente (escolhido de propósito) fica, e as seguintes também. O dia padrão do salário
 * não entra numa versão com o ciclo sempre no mesmo dia (nem nas depois dela).
 */
export function applyChange(s: Settings, change: Partial<SettingsVersion>, fromCycle: string): Settings {
  const prev = versionAt(s, fromCycle);
  const next: SettingsVersion = { ...prev, ...change, fromCycle };
  const keys = (Object.keys(change) as (keyof SettingsVersion)[]).filter((k) => k !== 'fromCycle');
  const carrying = new Set(keys);
  const later = s.versions.filter((v) => v.fromCycle > fromCycle).sort((a, b) => (a.fromCycle < b.fromCycle ? -1 : 1)).map((v) => {
    const out: SettingsVersion = { ...v };
    for (const k of keys) {
      if (!carrying.has(k)) continue;
      if ((k === 'cycleDay' && v.cycleMode === 'fixed') || !sameValue(v[k], prev[k])) { carrying.delete(k); continue; }
      (out as unknown as Record<string, unknown>)[k] = change[k];
      if (out[k] === undefined) delete out[k];
    }
    return out;
  });
  const versions = s.versions.filter((v) => v.fromCycle < fromCycle).concat(next, later)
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

export type BillPatch = Partial<Pick<FixedBill, 'name' | 'dueDay' | 'payKind' | 'variable' | 'payee' | 'flexible'>>;

/**
 * Nome, vencimento, forma de pagamento, "valor variável", quem recebe e "pode ser maior" mudam no lugar (não mexem no
 * orçamento do passado). Quem recebe vazio e "pode ser maior" desligado saem da conta.
 */
export function updateBill(s: Settings, id: string, patch: BillPatch): Settings {
  return editBill(s, id, (b) => {
    const out: FixedBill = { ...b, ...patch };
    const payee = out.payee?.trim();
    if (payee) out.payee = payee; else delete out.payee;
    if (!out.flexible) delete out.flexible;
    return out;
  });
}

/**
 * A conta passa a começar em `fromCycle` (ex.: cadastrada "a partir deste ciclo" quando era do próximo). Os valores
 * ficam: o que valia no novo começo vira o primeiro do histórico; mudanças depois dele continuam.
 */
export function moveBillStart(s: Settings, id: string, fromCycle: string): Settings {
  return editBill(s, id, (b) => {
    const out: FixedBill = { ...b, fromCycle };
    const h = b.history ?? [{ fromCycle: b.fromCycle, amount: b.amount }];
    const before = h.filter((e) => e.fromCycle <= fromCycle);
    const first = before.length ? before[before.length - 1] : h[0];
    const history = [{ fromCycle, amount: first.amount }, ...h.filter((e) => e.fromCycle > fromCycle)];
    if (history.length > 1) out.history = history; else delete out.history;
    return out;
  });
}

/** Marca a conta como paga naquele vencimento (sem lançamento); a mesma marca não se repete. */
export function markBillPaid(s: Settings, billId: string, due: string): Settings {
  const marks = s.paidMarks ?? [];
  if (marks.some((m) => m.billId === billId && m.due === due)) return s;
  return { ...s, paidMarks: [...marks, { billId, due }] };
}

/** Tira a marca "já paga" daquele vencimento (desfazer). */
export function unmarkBillPaid(s: Settings, billId: string, due: string): Settings {
  const marks = (s.paidMarks ?? []).filter((m) => !(m.billId === billId && m.due === due));
  return marks.length === (s.paidMarks ?? []).length ? s : { ...s, paidMarks: marks };
}

/** Há marca "já paga" para a conta naquele vencimento. */
export const isMarkedPaid = (s: Settings, billId: string, due: string): boolean =>
  !!s.paidMarks?.some((m) => m.billId === billId && m.due === due);

/** Ids das contas cujo pagamento pode ser maior: o excesso delas nunca sai do variável. */
export function flexibleIds(s: Settings): ReadonlySet<string> {
  return new Set(s.bills.filter((b) => b.flexible).map((b) => b.id));
}

/** Palavras que sozinhas não dizem quem recebe (tipo de pagamento, do extrato, ou nome comum demais). */
export const GENERIC_PAYEE_WORDS: readonly string[] = [
  // tipo de pagamento ou texto do extrato
  'pix', 'transfer', 'transferencia', 'transf', 'ted', 'doc', 'pagamento', 'pagamentos', 'pgto', 'boleto', 'conta', 'contas',
  'compra', 'debito', 'credito', 'cartao', 'fatura', 'enviado', 'enviada', 'recebido', 'para', 'de', 'do', 'da',
  // tipo de lugar, comum demais para dizer quem recebe
  'banco', 'mercado', 'mercadinho', 'supermercado', 'loja', 'farmacia', 'drogaria', 'restaurante', 'lanchonete', 'padaria',
  'posto', 'shopping', 'cafe', 'hotel', 'bar', 'servico', 'servicos', 'empresa', 'comercio',
];
const GENERIC = new Set(GENERIC_PAYEE_WORDS);

/**
 * Por que o nome não serve para reconhecer pagamentos (texto para a tela), ou null se serve. Precisa de pelo menos 4
 * letras; uma palavra só, de 6 ou mais; e não pode ser só tipo de pagamento ("Pix", "Pix transfer", "Mercado ME").
 */
export function payeeProblem(raw: string): string | null {
  const words = payeeKey(raw).split(' ').filter(Boolean);
  if (!words.length) return 'Escreva o nome de quem recebe.';
  const key = words.join(' ');
  if (key.length < 4 || (words.length === 1 && words[0].length < 6) || words.every((w) => GENERIC.has(w))) {
    return 'Nome muito curto ou comum. Use o nome que aparece no comprovante, como "Operadora Exemplo".';
  }
  return null;
}

/** O nome guardado serve para reconhecer pagamentos (um nome genérico guardado antes não vale). */
export const usablePayee = (raw: string | undefined): boolean => !!raw && payeeProblem(raw) === null;

/**
 * Quanto do nome de quem recebe a conta aparece na saída (por palavras inteiras, no nome ou no texto lido); 0 se não
 * aparece ou a conta não tem nome que sirva. Serve para desempatar: o nome mais longo vence. Na linha do extrato, o
 * texto ("Pix transfer") é o tipo do lançamento, não quem recebe: só o nome conta.
 */
export function payeeHit(b: FixedBill, t: Txn): number {
  if (!usablePayee(b.payee)) return 0;
  const want = payeeKey(b.payee!);
  const names = t.source === 'statement' ? [t.merchant] : [t.merchant, t.merchantRaw];
  const found = names.some((x) => !!x && ` ${payeeKey(x)} `.includes(` ${want} `));
  return found ? want.length : 0;
}

/**
 * Valor pago (positivo) aceito para a conta sem o nome: ±15% do previsto. "Pode ser maior" não amplia o reconhecimento
 * (só a conta do excesso): sem o nome, um PIX do extrato bem maior perto do vencimento não é da conta.
 */
export function amountFits(_b: FixedBill, paid: number, planned: number): boolean {
  return withinPct(paid, planned);
}
