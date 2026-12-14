// Folha da conta fixa aberta pelo lembrete da Hoje, sem DOM: os pagamentos que podem ser dela, ligar um deles (e lembrar
// quem recebe / que o pagamento pode ser maior) e "Marcar como paga". Funções puras: quem chama grava.
import type { Txn } from '../core/model';
import { addDays, dayOf } from '../core/dates';
import { formatBRL } from '../core/money';
import { cycleStartOf } from '../core/budget';
import { billInCycle, matchFixedBills } from '../core/recurring';
import { amountAt, markBillPaid, updateBill, usablePayee, type BillPatch, type FixedBill, type Settings } from '../core/settings';
import { brlMinor, withinPct } from '../core/tolerance';
import { shortDay } from './fmt';
import { newestFirst, txnWhat } from './hojeView';

export type { BillDue } from './hojeView';

/** Até quantos dias antes do vencimento um pagamento aparece para ligar. */
const LOOKBACK = 20;
/** Pagamento ligado de antes desta janela não conta em `upcomingBills`: o vencimento recebe a marca "já paga". */
const PAID_WINDOW = 15;

export interface PayCandidate {
  id: string;
  what: string;
  /** "7 dez" */
  when: string;
  value: string;
  /** Nome de quem recebeu (para "Reconhecer os próximos pagamentos para…"); null sem nome que sirva. */
  name: string | null;
  /** Mais de 15% acima do valor da conta. */
  over: boolean;
  /** De antes da conta existir (fora do período dela): escolher só marca o vencimento como pago. */
  beforeBill: boolean;
}

/** "Cartão, venceu 8 dez" / "Cartão, vence 15 dez". */
export function billSheetTitle(bill: FixedBill, due: string, overdue: boolean): string {
  return `${bill.name}, ${overdue ? 'venceu' : 'vence'} ${shortDay(due)}`;
}

/**
 * Nome de quem recebeu que serve para reconhecer os próximos pagamentos: só o nome do lançamento (no extrato, o texto
 * "Pix transfer" é o tipo, não quem recebe) e nunca um nome curto ou genérico demais.
 */
function nameOf(t: Txn): string | null {
  const name = (t.merchant ?? '').trim();
  return name && usablePayee(name) ? name : null;
}

/** Saídas de 20 dias antes do vencimento até hoje ainda sem conta (nem renda nem fora do orçamento), da mais nova. */
export function payCandidates(txns: Txn[], s: Settings, bill: FixedBill, due: string, today: string): PayCandidate[] {
  const from = addDays(due, -LOOKBACK);
  const startOf = cycleStartOf(txns, s);
  const planned = amountAt(bill, startOf(due));
  const list = txns.filter((t) => {
    const d = dayOf(t.at), v = brlMinor(t);
    return t.status === 'approved' && v !== undefined && v < 0 && !t.fixedBillId &&
      t.budgetClass !== 'income' && t.budgetClass !== 'ignore' && d >= from && d <= today;
  });
  return newestFirst(list).map((t) => {
    const paid = -(brlMinor(t) ?? 0);
    const beforeBill = !billInCycle(bill, startOf(dayOf(t.at)));
    return {
      id: t.id, what: txnWhat(t), when: shortDay(dayOf(t.at)), value: formatBRL(paid), name: beforeBill ? null : nameOf(t),
      over: !beforeBill && paid > planned && !withinPct(paid, planned), beforeBill,
    };
  });
}

/**
 * Liga a saída `txnId` à conta (conta fixa, 'manual': regras e reconhecimento não mexem mais). `remember`: guarda o
 * nome de quem recebeu na conta; `flexible`: o pagamento pode ser maior. Com a conta mudada, as outras saídas ainda
 * sem conta passam pelo reconhecimento de novo. Pagamento de antes da janela do lembrete marca o vencimento como pago.
 * Pagamento de antes da conta existir (fora do período dela) não muda: só a marca "já paga" daquele vencimento
 * (`outside`), para o ciclo dele não perder nem reservar nada a mais.
 */
export function linkPayment(
  state: { txns: Txn[]; settings: Settings }, billId: string, txnId: string, due: string, opts: { remember: boolean; flexible: boolean },
): { txns: Txn[]; settings: Settings; outside?: true } {
  const picked = state.txns.find((t) => t.id === txnId);
  const bill = state.settings.bills.find((b) => b.id === billId);
  if (!picked || !bill) return state;
  // a conta vale pelo ciclo do pagamento (como no orçamento): de antes do ciclo em que ela começa, só a marca
  if (!billInCycle(bill, cycleStartOf(state.txns, state.settings)(dayOf(picked.at)))) return { txns: state.txns, settings: markBillPaid(state.settings, billId, due), outside: true };
  let txns = state.txns.map((t) => (t.id !== txnId ? t : {
    ...t, fixedBillId: billId, budgetClass: 'fixed' as const, flags: t.flags.includes('manual') ? t.flags : [...t.flags, 'manual'],
  }));
  let settings = state.settings;
  const patch: BillPatch = {};
  const name = nameOf(picked);
  const remembered = opts.remember && !!name;
  if (remembered && name !== bill.payee) patch.payee = name!;
  // "costuma ser maior" só junto com o nome lembrado: sem nome, a conta nunca deve pegar outros pagamentos
  if (opts.flexible && remembered && !bill.flexible) patch.flexible = true;
  if (Object.keys(patch).length) {
    settings = updateBill(settings, billId, patch);
    txns = matchFixedBills(txns, settings.bills, cycleStartOf(txns, settings));
  }
  if (dayOf(picked.at) < addDays(due, -PAID_WINDOW)) settings = markBillPaid(settings, billId, due);
  return { txns, settings };
}

/** "Marcar como paga": a marca daquele vencimento, sem lançamento. */
export const markPaid = (s: Settings, billId: string, due: string): Settings => markBillPaid(s, billId, due);
