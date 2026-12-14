// Textos e listas da tela Ajustes, sem DOM: contas fixas com o total do ciclo, histórico de mudanças, regras
// aprendidas, perguntas de salário/valor de conta, estabelecimentos por categoria, nome do backup e "Apagar tudo".
import type { BudgetClass, Kind, Txn } from '../core/model';
import { addDays } from '../core/dates';
import { formatBRL, parseNumberPtBr, toMinor } from '../core/money';
import { normalizeMerchant } from '../core/merchant';
import { settingsForCycle, type FixedBill, type Settings, type SettingsVersion } from '../core/settings';
import { plannedOf } from '../core/budget';
import { monthYear, thousands } from './fmt';
import type { Rule } from '../core/rules';
import type { Suggestion } from '../core/recurring';
import { REST_BILL_NAME } from '../core/importFlow';
import { short } from './statsView';

const monthOf = monthYear;
const ORIGIN = '0000-01-01';

export const PAY_LABEL: Record<FixedBill['payKind'], string> = { pixOut: 'PIX', p2pOut: 'Transferência AstroPay', bill: 'Pagamento de conta' };
const KIND_NOUN: Record<Kind, string> = {
  card: 'Compra no cartão', cardReversal: 'Estorno no cartão', yield: 'Rendimento', incomePix: 'PIX recebido', pixOut: 'PIX',
  p2pOut: 'Transferência AstroPay', p2pIn: 'Transferência AstroPay recebida', bill: 'Pagamento de conta', pixReturn: 'PIX devolvido',
  exchange: 'Ajuste de câmbio', other: 'Lançamento',
};
export const CLASS_LABEL: Record<BudgetClass, string> = {
  variable: 'Variável', fixed: 'Conta fixa', savings: 'Guardar', income: 'Receita', ignore: 'Fora do orçamento', unclassified: 'Sem classe',
};

export const billName = (b: FixedBill) => (b.aggregate ? REST_BILL_NAME : b.name);

export interface BillRow { id: string; name: string; amount: string; detail: string; aggregate: boolean }

/** Contas que valem no ciclo (as reais primeiro; o agregado como "Outras contas fixas (restante)") e o total das fixas. */
export function billRows(s: Settings, cycleStart: string, txns: Txn[]): { rows: BillRow[]; total: string } {
  const cs = settingsForCycle(s, cycleStart, txns);
  const planned = plannedOf(s, cycleStart, txns);
  const bills = [...cs.bills.filter((b) => !b.aggregate), ...cs.bills.filter((b) => b.aggregate)];
  return {
    rows: bills.map((b) => ({
      id: b.id,
      name: billName(b),
      amount: formatBRL(planned[b.id] ?? b.amount),
      detail: b.aggregate ? 'Soma das contas ainda não cadastradas'
        : `Dia ${b.dueDay} · ${PAY_LABEL[b.payKind]}${b.variable ? ' · média dos últimos 3' : ''}`,
      aggregate: !!b.aggregate,
    })),
    total: formatBRL(cs.fixedTotal),
  };
}

const savingsText = (v: SettingsVersion) => (v.savings.type === 'abs' ? formatBRL(v.savings.value) : `${String(v.savings.value).replace('.', ',')}%`);

/** "Aluguel: R$ 450,00 → R$ 480,00 em jan/2027" e afins, da mudança mais nova para a mais antiga. */
export function historyLines(s: Settings): string[] {
  const events: { key: string; text: string }[] = [];
  const vs = [...s.versions].sort((a, b) => (a.fromCycle < b.fromCycle ? -1 : 1));
  for (let i = 1; i < vs.length; i++) {
    const a = vs[i - 1], b = vs[i], when = monthOf(b.fromCycle);
    if (a.salary !== b.salary) events.push({ key: b.fromCycle, text: `Salário: ${formatBRL(a.salary)} → ${formatBRL(b.salary)} em ${when}` });
    if (savingsText(a) !== savingsText(b)) events.push({ key: b.fromCycle, text: `Guardar: ${savingsText(a)} → ${savingsText(b)} em ${when}` });
    const da = a.cycleDay ?? s.defaultCycleDay, db = b.cycleDay ?? s.defaultCycleDay;
    if (da !== db) events.push({ key: b.fromCycle, text: `Dia padrão do ciclo: ${da} → ${db} em ${when}` });
  }
  // uma conta pode estar em pedaços (o agregado se divide quando uma conta real entra): id e id@ciclo
  const lineages = new Map<string, FixedBill[]>();
  for (const b of s.bills) {
    const k = b.id.split('@')[0];
    lineages.set(k, [...(lineages.get(k) ?? []), b]);
  }
  const ordered = [...lineages.values()].sort((a, b) => Number(!!a[0].aggregate) - Number(!!b[0].aggregate));
  for (const pieces of ordered) {
    pieces.sort((a, b) => (a.fromCycle < b.fromCycle ? -1 : 1));
    const last = pieces[pieces.length - 1];
    const name = billName(last);
    const agg = !!last.aggregate;
    const timeline = pieces.flatMap((p) => p.history ?? [{ fromCycle: p.fromCycle, amount: p.amount }]);
    if (!agg && pieces[0].fromCycle !== ORIGIN) {
      events.push({ key: pieces[0].fromCycle, text: `${name}: nova conta de ${formatBRL(timeline[0].amount)} em ${monthOf(pieces[0].fromCycle)}` });
    }
    for (let i = 1; i < timeline.length; i++) {
      const a = timeline[i - 1], b = timeline[i];
      if (a.amount !== b.amount) events.push({ key: b.fromCycle, text: `${name}: ${formatBRL(a.amount)} → ${formatBRL(b.amount)} em ${monthOf(b.fromCycle)}` });
    }
    if (!agg && last.toCycle) {
      const from = addDays(last.toCycle, 1);
      events.push({ key: from, text: `${name}: encerrada a partir de ${monthOf(from)}` });
    }
  }
  return events.map((e, i) => ({ ...e, i })).sort((a, b) => (a.key > b.key ? -1 : a.key < b.key ? 1 : a.i - b.i)).map((e) => e.text);
}

const lowerKind = (k: Kind) => (k === 'pixOut' ? 'PIX' : KIND_NOUN[k].charAt(0).toLowerCase() + KIND_NOUN[k].slice(1));

/** "Uber Eats → Delivery", "PIX de cerca de R$ 450 perto do dia 16 → Conta fixa (Aluguel)". */
export function ruleLine(r: Rule, bills: FixedBill[]): string {
  const m = r.match;
  let who: string;
  if (m.merchant !== undefined) who = m.kind ? `${m.merchant} (${lowerKind(m.kind)})` : m.merchant;
  else {
    who = m.kind ? KIND_NOUN[m.kind] : 'Lançamento';
    if (m.amountAround !== undefined) who += ` de cerca de R$ ${thousands(Math.round(Math.abs(m.amountAround) / 100))}`;
    if (m.dayAround !== undefined) who += ` perto do dia ${m.dayAround}`;
  }
  const parts: string[] = [];
  if (r.set.category !== undefined) parts.push(r.set.category);
  const bill = r.set.fixedBillId !== undefined ? bills.find((b) => b.id === r.set.fixedBillId) : undefined;
  if (r.set.budgetClass === 'fixed' || r.set.fixedBillId !== undefined) parts.push(bill ? `Conta fixa (${billName(bill)})` : 'Conta fixa');
  else if (r.set.budgetClass !== undefined) parts.push(CLASS_LABEL[r.set.budgetClass]);
  return `${who} → ${parts.join(', ')}`;
}

export type ChangeSuggestion = Extract<Suggestion, { type: 'salaryChanged' | 'billAmountChanged' }>;

/** "Seu salário veio R$ 1.950,00 no ciclo de 8 jan. Atualizar?" / "Celular veio R$ 59,90 em vez de R$ 49,90. …" */
export function suggestionText(sg: ChangeSuggestion, s: Settings): string {
  if (sg.type === 'salaryChanged') return `Seu salário veio ${formatBRL(sg.amount)} no ciclo de ${short(sg.cycle)}. Atualizar?`;
  const bill = s.bills.find((b) => b.id === sg.billId);
  return `${bill ? billName(bill) : 'A conta'} veio ${formatBRL(sg.amount)}${bill ? ` em vez de ${formatBRL(bill.amount)}` : ''}. Atualizar o valor da conta?`;
}

export interface MerchantGroup { category: string; merchants: { name: string; count: number }[] }
export const NO_CATEGORY = 'Sem categoria';

/** Estabelecimentos dos gastos variáveis, agrupados pela categoria que a maioria das compras deles tem. */
export function merchantGroups(txns: Txn[]): MerchantGroup[] {
  const by = new Map<string, { count: number; cats: Map<string, number> }>();
  for (const t of txns) {
    if (t.budgetClass !== 'variable' || t.amount >= 0) continue;
    const name = normalizeMerchant(t.merchant ?? t.merchantRaw ?? '');
    if (!name) continue;
    const m = by.get(name) ?? { count: 0, cats: new Map() };
    m.count++;
    const c = t.category ?? NO_CATEGORY;
    m.cats.set(c, (m.cats.get(c) ?? 0) + 1);
    by.set(name, m);
  }
  const groups = new Map<string, MerchantGroup['merchants']>();
  for (const [name, m] of by) {
    const cat = [...m.cats].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
    groups.set(cat, [...(groups.get(cat) ?? []), { name, count: m.count }]);
  }
  return [...groups]
    .map(([category, merchants]) => ({ category, merchants: merchants.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'pt-BR')) }))
    .sort((a, b) => a.category.localeCompare(b.category, 'pt-BR'));
}

/** Nome do arquivo de backup, com o dia de São Paulo. */
export const backupFileName = (day: string) => `backup-gastos-${day}.json`;

export const WIPE_WORD = 'APAGAR';
export const canWipe = (typed: string) => typed.trim() === WIPE_WORD;

/** "1.800,00", "R$ 1.950", "49,9" → centésimos; vazio, inválido ou negativo → null. */
export function parseMoney(text: string): number | null {
  const n = parseNumberPtBr(text.replace(/^\s*R\$\s*/i, ''));
  return n === null || n < 0 ? null : toMinor(n);
}

/** Porcentagem de 0 a 100 ("12,5"). */
export function parsePercent(text: string): number | null {
  const n = parseNumberPtBr(text.replace(/%\s*$/, ''));
  return n === null || n < 0 || n > 100 ? null : n;
}

/** Valor para o campo de edição: "1.800,00". */
export const moneyInput = (minor: number) => formatBRL(minor).replace('R$ ', '');

/** Dia padrão do ciclo: só dentro da janela do salário (dias 4 a 12, spec §9). */
export const CYCLE_DAY_MIN = 4;
export const CYCLE_DAY_MAX = 12;
/** Opções do seletor: 4 a 12; um dia antigo fora da janela continua na lista (desabilitado) só para aparecer selecionado. */
export function cycleDayOptions(current: number): number[] {
  const days = Array.from({ length: CYCLE_DAY_MAX - CYCLE_DAY_MIN + 1 }, (_, i) => CYCLE_DAY_MIN + i);
  return days.includes(current) ? days : [...days, current].sort((a, b) => a - b);
}
