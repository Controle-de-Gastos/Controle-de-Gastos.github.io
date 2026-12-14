// Folha de confirmação sem DOM: rascunho → formulário → lançamento, campos que pedem conferência,
// quando buscar a cotação de mercado e a mensagem de ritmo depois de salvar.
import type { BudgetClass, Currency, Txn } from '../core/model';
import { draftToTxn, type VoiceDraft } from '../core/voice';
import type { ReceiptDraft, ReceiptType } from '../core/receipt';
import type { FxCurrency, KnownRate } from '../core/fx';
import { formatBRL, formatCLP, formatUSD, parseNumberPtBr, toMinor } from '../core/money';
import { dayOf } from '../core/dates';
import { applyRules, ruleFromCorrection, type Rule } from '../core/rules';
import type { FixedBill } from '../core/settings';
import { needsMarket } from '../core/estimate';

export type Draft = VoiceDraft | ReceiptDraft;
/** Campos da folha que podem pedir conferência (destacados; "Salvar" só depois de vistos). 'other': algo lido com
 *  dúvida que não tem campo na folha (ex.: número da transação); só o "Conferi" do aviso libera. */
export type ReviewField = 'value' | 'name' | 'at' | 'brl' | 'rate' | 'other';

/** O que a folha mostra, como texto dos campos. `category`/`budgetClass` indefinidos seguem a sugestão. */
export interface EntryForm {
  value: string;
  currency: Currency;
  outgoing: boolean;
  name: string;
  at: string;
  exactBrl: string;
  rate: string;
  category?: string | null;   // null: sem categoria
  budgetClass?: BudgetClass;
  fixedBillId?: string | null; // conta fixa escolhida (vira 'fixed'); null: nenhuma
}

/** O que a folha usa além do rascunho: regras aprendidas, contas fixas e o "agora" (data da regra nova). */
/** `cycleStart`: início do ciclo que contém um dia (`cycleStartOf`), para o valor de conta com histórico. */
export interface EntryContext { rules?: Rule[]; bills?: FixedBill[]; now?: string; cycleStart?: (day: string) => string }

const INBOUND: ReadonlySet<ReceiptType> = new Set<ReceiptType>(['cardRefund', 'pixIn', 'pixReturn', 'p2pIn']);
const FLIP: Partial<Record<ReceiptType, ReceiptType>> = {
  p2pOut: 'p2pIn', p2pIn: 'p2pOut', pixOut: 'pixIn', pixIn: 'pixOut', card: 'cardRefund', cardRefund: 'card',
};
const TRANSFERS: ReadonlySet<ReceiptType> = new Set<ReceiptType>(['p2pOut', 'p2pIn', 'pixOut', 'pixIn']);
const LOW_TO_FIELD: Record<string, ReviewField> = {
  amount: 'value', currency: 'value', clpTotal: 'value', clpOriginal: 'value', clpFee: 'value',
  brl: 'brl', perBrl: 'rate', at: 'at', merchantRaw: 'name', counterparty: 'name',
};

export const isReceipt = (d: Draft): d is ReceiptDraft => 'type' in d;
/** Transferência (PIX ou AstroPay): a folha deixa trocar entre saída e entrada (o PDF não diz a direção). */
export const canFlip = (d: Draft) => isReceipt(d) && TRANSFERS.has(d.type);

/** minor → texto do campo: "18.000", "18,50", "16.213,45". */
export function minorToInput(minor: number): string {
  const s = formatBRL(Math.abs(minor)).replace('R$ ', '');
  return s.endsWith(',00') ? s.slice(0, -3) : s;
}

/** Texto do campo → minor positivo; vazio, zero ou inválido → null. */
export function inputToMinor(s: string): number | null {
  const n = parseNumberPtBr(s.replace(/\s/g, ''));
  return n !== null && n > 0 ? toMinor(n) : null;
}

function inputToRate(s: string): number | null {
  const n = parseNumberPtBr(s.replace(/\s/g, ''));
  return n !== null && n > 0 ? n : null;
}

export function initialForm(d: Draft, now: string, known: KnownRate[]): EntryForm {
  const t = draftToTxn(d, now, known).txn;
  const foreign = !!t && t.currency !== 'BRL';
  return {
    value: t?.amount ? minorToInput(t.amount) : '',
    currency: t?.currency ?? 'BRL',
    outgoing: isReceipt(d) ? !INBOUND.has(d.type) : true,
    name: t?.merchant ?? '',
    at: t?.at ?? now,
    exactBrl: isReceipt(d) && foreign && t!.brlSource === 'exact' && t!.brl !== undefined ? minorToInput(t!.brl) : '',
    rate: isReceipt(d) && foreign && d.perBrl !== undefined ? String(d.perBrl).replace('.', ',') : '',
  };
}

/**
 * Lançamento a partir do formulário, pela mesma regra de draftToTxn, com a categoria das regras aprendidas.
 * Categoria, classe, conta fixa, valor ou moeda diferentes da sugestão marcam 'manual' (regras e conciliação não
 * mexem mais neles); completar o valor que não foi lido não conta. Trocar a categoria devolve a regra aprendida.
 */
export function buildEntry(d: Draft, form: EntryForm, known: KnownRate[], ctx: EntryContext = {}): { txn: Txn | null; rate?: KnownRate; notice?: string; rule?: Rule } {
  const value = inputToMinor(form.value) ?? 0;
  const foreign = form.currency !== 'BRL';
  const rateN = foreign ? inputToRate(form.rate) : null;
  const exact = foreign ? inputToMinor(form.exactBrl) : null;
  const suggestion = draftToTxn(d, form.at, known).txn;

  let res: { txn: Txn | null; rate?: KnownRate; notice?: string };
  if (!isReceipt(d)) {
    const day = dayOf(form.at);
    // "taxa do comprovante" digitada vale como taxa AstroPay do dia (spec §3.2, fonte 1)
    const typed: KnownRate | undefined = rateN !== null ? { day, currency: form.currency as FxCurrency, perBrl: rateN, source: 'receipt' } : undefined;
    const k2 = typed ? [...known.filter((k) => !(k.day === day && k.currency === typed.currency && k.source === 'receipt')), typed] : known;
    res = draftToTxn({ ...d, amount: value, currency: form.currency }, form.at, k2);
    if (res.txn && exact !== null) res.txn = { ...res.txn, brl: -exact, brlSource: 'exact' };
    if (typed) res.rate = typed;
  } else {
    const flipped = form.outgoing === INBOUND.has(d.type) ? FLIP[d.type] : undefined;
    const sign = form.outgoing ? -1 : 1;
    res = draftToTxn({
      ...d, type: flipped ?? d.type, at: form.at, amount: sign * value, currency: form.currency,
      brl: exact !== null ? sign * exact : undefined, perBrl: rateN ?? undefined, lowConfidence: [],
    }, form.at, known);
  }
  if (!res.txn) return res;
  const bills = ctx.bills ?? [];
  const t = applyRules([res.txn], ctx.rules ?? [], bills, ctx.cycleStart)[0];

  const out: Txn = { ...t };
  const name = form.name.trim();
  if (name !== (t.merchant ?? '')) {
    if (name) out.merchant = name;
    else delete out.merchant;
  }
  const category = form.category === undefined ? t.category : form.category ?? undefined;
  if (category) out.category = category;
  else delete out.category;
  out.budgetClass = form.budgetClass ?? t.budgetClass;
  const bill = form.fixedBillId ? bills.find((b) => b.id === form.fixedBillId && !b.aggregate) : undefined;
  if (bill) {
    out.fixedBillId = bill.id;
    out.budgetClass = 'fixed';
  } else if (form.fixedBillId !== undefined) delete out.fixedBillId;
  const categoryChanged = form.category !== undefined && category !== t.category;
  const manual =
    categoryChanged ||
    out.budgetClass !== t.budgetClass ||
    out.fixedBillId !== t.fixedBillId ||
    (!!suggestion && ((suggestion.amount !== 0 && value !== Math.abs(suggestion.amount)) || form.currency !== suggestion.currency));
  if (manual) out.flags = [...t.flags, 'manual'];
  // só a categoria vira regra: classe e conta escolhidas valem para este gasto
  const before: Txn = { ...t, merchant: out.merchant, merchantRaw: out.merchantRaw };
  const rule = categoryChanged ? ruleFromCorrection(before, { ...before, category: out.category }, ctx.now ?? form.at) : null;
  return rule ? { ...res, txn: out, rule } : { ...res, txn: out };
}

/** Campos a conferir: valor falado ambíguo; no comprovante, os de baixa confiança e o valor que não foi lido. */
export function reviewFields(d: Draft): ReviewField[] {
  if (!isReceipt(d)) return d.ambiguous ? ['value'] : [];
  const out = new Set<ReviewField>();
  for (const k of d.lowConfidence) out.add(LOW_TO_FIELD[k] ?? 'other');
  const unread = d.amount === undefined && d.clpTotal === undefined && !(d.brl !== undefined && (d.currency ?? 'BRL') === 'BRL');
  if (unread) out.add('value');
  return [...out];
}

/** Buscar a cotação de mercado do dia só quando não há taxa de comprovante de até 7 dias nem mercado do mesmo dia. */
export function needsMarketRate(day: string, currency: Currency, known: KnownRate[]): boolean {
  return currency !== 'BRL' && needsMarket(day, currency, known);
}

/** "1 de 3 arquivos não foi reconhecido." quando parte das imagens/PDFs escolhidos não virou comprovante. */
export function unreadNotice(unread: number, total: number): string | null {
  if (unread <= 0) return null;
  return unread === 1 ? `1 de ${total} arquivos não foi reconhecido.` : `${unread} de ${total} arquivos não foram reconhecidos.`;
}

/** "Registrado: R$ 18,50. Restam R$ 487,30 no ciclo, R$ 22,10 por dia." com os números de dayStatus depois de salvar. */
export function savedToast(t: Txn, st: { remaining: number; dailyAllowance: number }): string {
  const brl = t.brl ?? (t.currency === 'BRL' ? t.amount : undefined);
  const abs = Math.abs(t.amount);
  const value = brl !== undefined ? formatBRL(Math.abs(brl)) : t.currency === 'USD' ? formatUSD(abs) : formatCLP(abs);
  const rest = st.remaining >= 0
    ? `Restam ${formatBRL(st.remaining)} no ciclo, ${formatBRL(st.dailyAllowance)} por dia.`
    : `${formatBRL(-st.remaining)} acima do ciclo.`;
  return `Registrado: ${value}. ${rest}`;
}
