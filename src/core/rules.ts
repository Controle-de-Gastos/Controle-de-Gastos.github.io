import type { BudgetClass, Kind, Txn } from './model';
import { dayOf } from './dates';
import { normalizeMerchant } from './merchant';
import { amountAt, amountFits, billInCycle, payeeHit, type FixedBill } from './settings';
import { brlMinor, dayDistance, withinPct } from './tolerance';

export interface Rule {
  id: string;
  match: { merchant?: string; kind?: Kind; amountAround?: number; dayAround?: number };
  set: { category?: string; budgetClass?: BudgetClass; fixedBillId?: string };
  createdAt: string;
}

const merchantOf = (t: Txn) => normalizeMerchant(t.merchant ?? t.merchantRaw ?? '');

/** A regra vale para a linha (sem olhar se ela é 'manual', de renda ou neutra). */
export function ruleMatches(r: Rule, t: Txn): boolean {
  const m = r.match;
  if ((r.set.budgetClass !== undefined || r.set.fixedBillId !== undefined) && m.kind === undefined) return false;
  if (m.merchant !== undefined && merchantOf(t) !== m.merchant) return false;
  if (m.kind !== undefined && t.kind !== m.kind) return false;
  if (m.amountAround !== undefined) {
    const v = brlMinor(t);
    if (v === undefined || !withinPct(Math.abs(v), m.amountAround)) return false;
  }
  if (m.dayAround !== undefined && dayDistance(Number(dayOf(t.at).slice(8, 10)), m.dayAround) > 5) return false;
  return true;
}

/**
 * Aplica as regras na ordem. Nunca altera linha 'manual', nem de renda ('income') ou neutra ('ignore').
 * Uma regra com `fixedBillId` só liga se a conta existir em `bills` e o valor estiver a ±15% do previsto (qualquer
 * valor se a saída traz o nome de quem recebe a conta).
 * `cycleStartFn`: início do ciclo que contém um dia (`cycleStartOf`): o valor de uma conta com histórico é o daquele
 * ciclo, e a conta precisa valer nele (`billInCycle`): sem previsto no ciclo, o pagamento não seria contado em lugar
 * nenhum. Sem ela (testes antigos), cada dia vale por si e não há essa verificação.
 */
export function applyRules(txns: Txn[], rules: Rule[], bills: FixedBill[] = [], cycleStartFn?: (day: string) => string): Txn[] {
  const cycleStart = cycleStartFn ?? ((d: string) => d);
  return txns.map((t) => {
    if (t.flags.includes('manual') || t.budgetClass === 'income' || t.budgetClass === 'ignore') return t;
    let out = t;
    for (const r of rules) {
      if (!ruleMatches(r, t)) continue;
      const { category, budgetClass, fixedBillId } = r.set;
      const bill = fixedBillId !== undefined ? bills.find((b) => b.id === fixedBillId && !b.aggregate) : undefined;
      const v = brlMinor(t);
      const start = cycleStart(dayOf(t.at));
      // a conta vale no ciclo do pagamento; com o nome de quem recebe, qualquer valor; sem ele, ±15%
      const linkOk = bill !== undefined && v !== undefined && (!cycleStartFn || billInCycle(bill, start)) &&
        (payeeHit(bill, t) > 0 || amountFits(bill, Math.abs(v), amountAt(bill, start)));
      // vínculo que falhou não deixa a linha virar 'fixed'
      const classOk = budgetClass !== undefined && !(fixedBillId !== undefined && !linkOk && budgetClass === 'fixed');
      out = {
        ...out,
        ...(category !== undefined ? { category } : {}),
        ...(classOk ? { budgetClass } : {}),
        ...(linkOk ? { fixedBillId } : {}),
      };
    }
    return out;
  });
}

/**
 * Regra a partir de uma correção, ou null quando não há o que generalizar: linha sem estabelecimento
 * (a correção vale só para ela; contas fixas vêm da detecção recorrente) ou nada mudou.
 * Casa pelo estabelecimento; se muda budgetClass/fixedBillId, exige também o mesmo `kind`. `now` é injetado.
 */
export function ruleFromCorrection(before: Txn, after: Txn, now: string): Rule | null {
  const merchant = merchantOf(before);
  if (!merchant) return null;
  const set: Rule['set'] = {};
  if (after.category !== undefined && after.category !== before.category) set.category = after.category;
  if (after.budgetClass !== before.budgetClass) set.budgetClass = after.budgetClass;
  if (after.fixedBillId !== undefined && after.fixedBillId !== before.fixedBillId) set.fixedBillId = after.fixedBillId;
  if (Object.keys(set).length === 0) return null;
  const match: Rule['match'] = { merchant };
  if (set.budgetClass !== undefined || set.fixedBillId !== undefined) match.kind = before.kind;
  return { id: `rule|${JSON.stringify([match, set])}`, match, set, createdAt: now };
}

const sameMatch = (a: Rule, b: Rule) => JSON.stringify(a.match) === JSON.stringify(b.match);
const setKeys = (r: Rule) => Object.keys(r.set).sort().join(',');

/** Guarda a regra aprendida no fim da lista; uma regra antiga com o mesmo critério e o mesmo tipo de ajuste sai. */
export function learnRule(rules: Rule[], rule: Rule): Rule[] {
  return [...rules.filter((r) => r.id !== rule.id && !(sameMatch(r, rule) && setKeys(r) === setKeys(rule))), rule];
}

/**
 * O usuário trocou a categoria de um estabelecimento (Ajustes › Categorias): aprende a regra e muda as linhas dele,
 * que ficam 'manual' (a escolha vence as regras). Receita e neutras não mudam. Devolve as mesmas referências do que não mudou.
 */
export function recategorizeMerchant(txns: Txn[], rules: Rule[], merchant: string, category: string, now: string): { txns: Txn[]; rules: Rule[] } {
  const match: Rule['match'] = { merchant };
  const set: Rule['set'] = { category };
  const rule: Rule = { id: `rule|${JSON.stringify([match, set])}`, match, set, createdAt: now };
  const out = txns.map((t) => {
    if (t.budgetClass === 'income' || t.budgetClass === 'ignore' || merchantOf(t) !== merchant) return t;
    if (t.category === category && t.flags.includes('manual')) return t;
    return { ...t, category, flags: t.flags.includes('manual') ? t.flags : [...t.flags, 'manual'] };
  });
  return { txns: out, rules: learnRule(rules, rule) };
}
