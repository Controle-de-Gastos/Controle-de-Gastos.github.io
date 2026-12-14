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
import { matchFixedBills } from '../core/recurring';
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
/** `txns`: lançamentos já gravados, para o reconhecimento não ligar um segundo pagamento pelo nome à conta no mesmo ciclo. */
export interface EntryContext { rules?: Rule[]; bills?: FixedBill[]; now?: string; cycleStart?: (day: string) => string; txns?: Txn[] }

const INBOUND: ReadonlySet<ReceiptType> = new Set<ReceiptType>(['cardRefund', 'pixIn', 'pixReturn', 'p2pIn']);
const FLIP: Partial<Record<ReceiptType, ReceiptType>> = {
  p2pOut: 'p2pIn', p2pIn: 'p2pOut', pixOut: 'pixIn', pixIn: 'pixOut', card: 'cardRefund', cardRefund: 'card',
};
const TRANSFERS: ReadonlySet<ReceiptType> = new Set<ReceiptType>(['p2pOut', 'p2pIn', 'pixOut', 'pixIn']);
const LOW_TO_FIELD: Record<string, ReviewField> = {
  amount: 'value', currency: 'value', clpTotal: 'value', clpOriginal: 'value', clpFee: 'value', direction: 'value',
  brl: 'brl', perBrl: 'rate', at: 'at', merchantRaw: 'name', counterparty: 'name',
};
const CARD: ReadonlySet<ReceiptType> = new Set<ReceiptType>(['card', 'cardRefund']);

export const isReceipt = (d: Draft): d is ReceiptDraft => 'type' in d;
/** Transferência (PIX ou AstroPay): o nome é de uma pessoa ("Para quem"/"De quem"). */
export const isTransfer = (d: Draft) => isReceipt(d) && TRANSFERS.has(d.type);
/**
 * A folha deixa trocar a direção: transferência (saída ↔ entrada; o PDF não diz a direção) e cartão (compra ↔
 * estorno; o OCR às vezes perde o sinal do valor).
 */
export const canFlip = (d: Draft) => isReceipt(d) && (TRANSFERS.has(d.type) || CARD.has(d.type));
/** Comprovante de cartão: a troca de direção é compra ↔ estorno. */
export const isCardReceipt = (d: Draft) => isReceipt(d) && CARD.has(d.type);

const REVIEW_OTHER = 'Parte do comprovante foi lida com dúvida. Confira a imagem e toque em "Conferi".';
const REVIEW_FIELDS = 'Alguns campos podem ter sido lidos errado. Confira os destacados.';
const REVIEW_DIRECTION = 'O sinal do valor não saiu na leitura. Confira o valor e se foi compra ou estorno.';

/** Texto do aviso de conferência de um comprovante (o falado ambíguo tem os seus, na folha). */
export function reviewMessage(d: Draft, pending: ReviewField[]): string {
  if (isReceipt(d) && d.lowConfidence.includes('direction') && pending.includes('value')) return REVIEW_DIRECTION;
  return pending.every((f) => f === 'other') ? REVIEW_OTHER : REVIEW_FIELDS;
}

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
 * Depois das regras, o lançamento é reconhecido como conta fixa como na importação (nome de quem recebe, valor e dia);
 * a conta escolhida na folha vence, e "nenhuma" volta à classe de antes do reconhecimento. Fora de 'fixed', sem conta.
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
  const ruled = applyRules([res.txn], ctx.rules ?? [], bills, ctx.cycleStart)[0];
  const t = matchFixedBills([ruled], bills, ctx.cycleStart, ctx.txns)[0];

  const out: Txn = { ...t };
  const name = form.name.trim();
  if (name !== (t.merchant ?? '')) {
    if (name) out.merchant = name;
    else delete out.merchant;
  }
  const category = form.category === undefined ? t.category : form.category ?? undefined;
  if (category) out.category = category;
  else delete out.category;
  const autoLinked = !!t.fixedBillId && !ruled.fixedBillId;
  out.budgetClass = form.budgetClass ?? (form.fixedBillId === null && autoLinked ? ruled.budgetClass : t.budgetClass);
  const bill = form.fixedBillId ? bills.find((b) => b.id === form.fixedBillId && !b.aggregate) : undefined;
  if (bill) {
    out.fixedBillId = bill.id;
    out.budgetClass = 'fixed';
  } else if (form.fixedBillId !== undefined) delete out.fixedBillId;
  if (out.budgetClass !== 'fixed') delete out.fixedBillId;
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

/**
 * "Não li 2 de 5: o 2º e o 4º." quando parte das imagens/PDFs escolhidos não virou comprovante. `unread`: posições
 * (a partir de 0, na ordem em que foram escolhidos) dos arquivos não lidos, para o dono saber quais mandar de novo.
 */
export function unreadNotice(unread: number[], total: number): string | null {
  if (!unread.length) return null;
  const pos = [...new Set(unread)].sort((a, b) => a - b).map((i) => `o ${i + 1}º`);
  const list = pos.length === 1 ? pos[0] : `${pos.slice(0, -1).join(', ')} e ${pos.at(-1)}`;
  return `Não li ${pos.length} de ${total}: ${list}.`;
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
