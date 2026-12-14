// Saídas BRL sem classe (PIX, transferência AstroPay, conta e outras saídas que a importação não sabe classificar):
// o usuário escolhe Variável (com categoria), Conta fixa, Guardar ou Fora do orçamento. Nunca somem em silêncio: são
// listadas e contadas por período. A escolha fica 'manual' (vence as regras); só vira regra com "lembrar para {nome}".
// Funções puras: quem chama grava.
import type { BudgetClass, Txn } from './model';
import { dayOf } from './dates';
import { normalizeMerchant } from './merchant';
import { learnRule, type Rule } from './rules';
import { brlMinor } from './tolerance';

export type OutflowChoice =
  | { budgetClass: 'variable'; category: string }
  | { budgetClass: 'fixed'; fixedBillId: string }
  | { budgetClass: 'savings' }
  | { budgetClass: 'ignore' };
export type OutflowClass = OutflowChoice['budgetClass'];

/** O que a tela guarda enquanto o usuário escolhe uma linha. */
export interface OutflowDraft { cls?: OutflowClass; category?: string; billId?: string; all?: boolean; remember?: boolean }

const signed = (t: Txn) => brlMinor(t) ?? t.amount;

/** Saída aprovada ainda sem classe (não conta em nada até o usuário escolher). */
export const isPendingOutflow = (t: Txn): boolean => t.budgetClass === 'unclassified' && t.status === 'approved' && signed(t) < 0;

/** As saídas sem classe, da mais nova para a mais antiga. */
export function pendingOutflows(txns: Txn[]): Txn[] {
  return txns.filter(isPendingOutflow).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id.localeCompare(b.id)));
}

/** Quantas saídas sem classe há entre dois dias (inclusivos) e quanto somam em R$ (positivo; sem R$ ainda, não soma). */
export function unclassifiedIn(txns: Txn[], from: string, to: string): { count: number; total: number } {
  let count = 0, total = 0;
  for (const t of txns) {
    const d = dayOf(t.at);
    if (d < from || d > to || !isPendingOutflow(t)) continue;
    count++;
    total -= brlMinor(t) ?? 0;
  }
  return { count, total };
}

/** Nome de quem recebeu (vem do comprovante); o extrato só diz "Pix transfer", então ali fica vazio. */
export function counterpartyOf(t: Txn): string {
  return t.kind === 'card' || t.kind === 'cardReversal' ? '' : (t.merchant ?? '').trim();
}

/** As saídas sem classe "iguais" a `t` (mesmo nome de destinatário, não vazio, e mesmo tipo); sem nome, só ela. */
export function sameCounterparty(txns: Txn[], t: Txn): string[] {
  const name = counterpartyOf(t);
  if (!name) return [t.id];
  const key = normalizeMerchant(name);
  const ids = txns.filter((x) => isPendingOutflow(x) && x.kind === t.kind && counterpartyOf(x) && normalizeMerchant(counterpartyOf(x)) === key).map((x) => x.id);
  return ids.includes(t.id) ? ids : [t.id, ...ids];
}

/** Escolha completa a partir do rascunho; null enquanto falta categoria ou conta. */
export function draftChoice(d: OutflowDraft): OutflowChoice | null {
  switch (d.cls) {
    case 'variable': return d.category ? { budgetClass: 'variable', category: d.category } : null;
    case 'fixed': return d.billId ? { budgetClass: 'fixed', fixedBillId: d.billId } : null;
    case 'savings': return { budgetClass: 'savings' };
    case 'ignore': return { budgetClass: 'ignore' };
    default: return null;
  }
}

function apply(t: Txn, c: OutflowChoice): Txn {
  const out: Txn = { ...t, budgetClass: c.budgetClass as BudgetClass, flags: t.flags.includes('manual') ? t.flags : [...t.flags, 'manual'] };
  if (c.budgetClass === 'variable') out.category = c.category;
  if (c.budgetClass === 'fixed') out.fixedBillId = c.fixedBillId;
  else delete out.fixedBillId;
  return out;
}

/**
 * Aplica a escolha às linhas `ids` que ainda existem (as que sumiram não voltam). Com `remember` e nome de destinatário
 * na primeira linha, aprende a regra "nome + tipo" para as próximas. Devolve as mesmas referências do que não mudou.
 */
export function classifyOutflows(
  txns: Txn[], rules: Rule[], ids: string[], choice: OutflowChoice, opts: { remember?: boolean; now: string },
): { txns: Txn[]; rules: Rule[] } {
  const want = new Set(ids);
  const first = txns.find((t) => t.id === ids[0]) ?? txns.find((t) => want.has(t.id));
  const out = txns.map((t) => (want.has(t.id) ? apply(t, choice) : t));
  const name = first ? counterpartyOf(first) : '';
  if (!opts.remember || !first || !name) return { txns: out, rules };
  const match: Rule['match'] = { merchant: normalizeMerchant(name), kind: first.kind };
  const set: Rule['set'] = choice.budgetClass === 'variable' ? { budgetClass: 'variable', category: choice.category }
    : choice.budgetClass === 'fixed' ? { budgetClass: 'fixed', fixedBillId: choice.fixedBillId }
    : { budgetClass: choice.budgetClass };
  const rule: Rule = { id: `rule|${JSON.stringify([match, set])}`, match, set, createdAt: opts.now };
  return { txns: out, rules: learnRule(rules, rule) };
}
