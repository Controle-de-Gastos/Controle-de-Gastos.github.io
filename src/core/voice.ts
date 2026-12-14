// Frase falada (pt-BR) → rascunho de gasto para o usuário confirmar; rascunho (falado ou comprovante) → lançamento.
// Funções puras.
import type { BudgetClass, Currency, Kind, Txn } from './model';
import { parseNumberPtBr, toMinor } from './money';
import { dayOf } from './dates';
import { astroRateFor, estimateBrl, type FxCurrency, type KnownRate } from './fx';
import { FEE_START } from './alerts';
import { defaultCategory, normalizeMerchant } from './merchant';
import { INCOME_PIX_MIN } from './classify';
import type { ReceiptDraft, ReceiptType } from './receipt';

export interface VoiceDraft {
  amount: number; // minor, positivo
  currency: Currency;
  currencyGuessed: boolean; // moeda não foi dita (ou "$" abaixo de 1000): palpite
  merchant?: string;
  kindHint?: 'pix';
  /**
   * Interpretação que o usuário precisa conferir:
   * - 'decimal': "18 e 50" / "dezoito e cinquenta" / "18 reais e 50" lidos como 18,50;
   * - 'multipleNumbers': sobrou outro número na frase (ex.: "no 7 eleven 15 reais");
   * - 'lucasMil': "mil lucas" (1 luca = 1.000 pesos).
   * Havendo mais de um motivo, vale o primeiro desta lista: multipleNumbers, lucasMil, decimal.
   */
  ambiguous?: 'decimal' | 'multipleNumbers' | 'lucasMil';
}

const UNITS: Record<string, number> = {
  um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9,
  dez: 10, onze: 11, doze: 12, treze: 13, catorze: 14, quatorze: 14, quinze: 15, dezesseis: 16,
  dezessete: 17, dezoito: 18, dezenove: 19, vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50,
  sessenta: 60, setenta: 70, oitenta: 80, noventa: 90, cem: 100, cento: 100, duzentos: 200,
  trezentos: 300, quatrocentos: 400, quinhentos: 500, seiscentos: 600, setecentos: 700,
  oitocentos: 800, novecentos: 900,
};

const CURRENCY_WORDS: Record<string, Currency> = {
  peso: 'CLP', pesos: 'CLP', clp: 'CLP', luca: 'CLP', lucas: 'CLP', $: 'CLP',
  real: 'BRL', reais: 'BRL', 'r$': 'BRL', brl: 'BRL',
  dolar: 'USD', dolares: 'USD', usd: 'USD', 'us$': 'USD',
};

const PREPOSITIONS = new Set(['no', 'na', 'em', 'pra', 'para', 'com']);
const FILLER = new Set(['gastei', 'gasto', 'paguei', 'pago', 'comprei', 'foi', 'deu', 'custou', 'pix', 'transferi', 'transferencia', 'de', 'um', 'uma', 'o', 'a', 'os', 'as', 'e', 'hoje', 'ontem']);

const norm = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[.,!?;:]+$/, '');
const stripPunct = (t: string) => t.replace(/[.,!?;:]+$/, '');

/** Valor numérico de um token de dígitos ("18", "18,50", "1.200", ",50", "r$18,50"); null se não for número. */
function digitValue(raw: string): number | null {
  let t = stripPunct(raw).replace(/^(r\$|us\$|\$)/i, '').replace(/^-/, '');
  if (t.startsWith(',')) t = '0' + t;
  if (!/^\d/.test(t)) return null;
  return parseNumberPtBr(t);
}

interface Span { start: number; end: number; value: number; decimal: boolean; hasMil: boolean } // end exclusivo

/** Número por extenso a partir de `start` ("mil e duzentos"). "e" entre partes que não compõem número ("dezoito e cinquenta") vira decimal. */
function wordSpan(words: string[], start: number): Span | null {
  const isNum = (w: string | undefined) => w !== undefined && (w === 'mil' || w in UNITS);
  if (!isNum(words[start])) return null;
  let i = start;
  let total = 0;
  let cur = 0;
  let big = false;
  let hasMil = false;
  while (i < words.length) {
    const w = words[i];
    if (w === 'e' && isNum(words[i + 1])) {
      const u = words[i + 1] === 'mil' ? undefined : UNITS[words[i + 1]];
      let valid: boolean;
      if (u === undefined) valid = true;
      else if (cur === 0) valid = total > 0; // "mil e duzentos"
      else if (cur % 100 === 0) valid = true; // "cento e vinte"
      else if (cur % 100 >= 20 && cur % 10 === 0) valid = u < 10; // "vinte e cinco"
      else valid = false; // "dezoito e cinquenta"
      if (!valid) {
        let j = i + 1;
        let frac = 0;
        while (j < words.length && (words[j] in UNITS || (words[j] === 'e' && words[j + 1] in UNITS))) {
          if (words[j] !== 'e') frac += UNITS[words[j]];
          j++;
        }
        return { start, end: j, value: total + cur + frac / 100, decimal: true, hasMil };
      }
      i++;
      continue;
    }
    if (!isNum(w)) break;
    if (w === 'mil') { total += (cur || 1) * 1000; cur = 0; big = true; hasMil = true; }
    else { cur += UNITS[w]; if (UNITS[w] >= 100) big = true; }
    i++;
  }
  if (!big && cur === 1) return null; // "um"/"uma" sozinho é artigo
  return { start, end: i, value: total + cur, decimal: false, hasMil };
}

/** Número em dígitos a partir de `i`: "18", "18 mil", "18 mil e 500", "18 e 50" (decimal). */
function digitSpan(raw: string[], words: string[], i: number): Span | null {
  const v = digitValue(raw[i]);
  if (v === null) return null;
  if (words[i + 1] === 'mil') {
    let val = v * 1000;
    let end = i + 2;
    if (words[end] === 'e' && /^\d{1,3}$/.test(words[end + 1] ?? '')) { val += Number(words[end + 1]); end += 2; }
    return { start: i, end, value: val, decimal: false, hasMil: true };
  }
  if (/^\d+$/.test(words[i]) && words[i + 1] === 'e' && /^\d{1,2}$/.test(words[i + 2] ?? '')) {
    return { start: i, end: i + 3, value: v + Number(words[i + 2]) / 100, decimal: true, hasMil: false };
  }
  return { start: i, end: i + 1, value: v, decimal: false, hasMil: false };
}

export function parseVoice(text: string): VoiceDraft | null {
  const raw = text.trim().split(/\s+/).filter(Boolean);
  const words = raw.map(norm);

  // todos os números da frase (dígitos ou por extenso)
  const spans: Span[] = [];
  for (let i = 0; i < raw.length; ) {
    const s = digitSpan(raw, words, i) ?? wordSpan(words, i);
    if (s) { spans.push(s); i = s.end; } else i++;
  }
  if (!spans.length) return null;

  // o valor é o número colado a uma moeda; sem moeda, o primeiro
  const attached = (s: Span) => /^(r\$|us\$|\$)\d/i.exec(raw[s.start])?.[1].toLowerCase();
  const adjacent = (s: Span) => !!attached(s) || words[s.start - 1] in CURRENCY_WORDS || words[s.end] in CURRENCY_WORDS;
  const main = spans.find(adjacent) ?? spans[0];
  const used = new Set<number>();
  for (let k = main.start; k < main.end; k++) used.add(k);

  let value = main.value;
  const reasons = new Set<string>();
  if (main.decimal) reasons.add('decimal');

  // moeda: a colada ao valor; senão a primeira dita
  let currency: Currency | undefined;
  let dollarSign = false;
  let curIdx = [main.start - 1, main.end].find((k) => words[k] in CURRENCY_WORDS);
  if (curIdx === undefined) {
    const pre = attached(main);
    if (pre) { currency = pre === 'r$' ? 'BRL' : pre === 'us$' ? 'USD' : 'CLP'; dollarSign = pre === '$'; }
    else curIdx = words.findIndex((w) => w in CURRENCY_WORDS);
  }
  if (curIdx !== undefined && curIdx >= 0) {
    currency = CURRENCY_WORDS[words[curIdx]];
    dollarSign = words[curIdx] === '$';
    used.add(curIdx);
    if (words[curIdx] === 'luca' || words[curIdx] === 'lucas') {
      value *= 1000;
      if (main.hasMil) reasons.add('lucasMil');
    }
  }

  // fração depois da moeda: "18 reais e 50 [centavos]" (BRL/USD)
  const consumed = new Set<Span>([main]);
  if (curIdx === main.end && (currency === 'BRL' || currency === 'USD') && words[curIdx + 1] === 'e') {
    const frac = spans.find((s) => s.start === curIdx + 2);
    if (frac && !frac.decimal && Number.isInteger(frac.value) && frac.value < 100) {
      value += frac.value / 100;
      consumed.add(frac);
      used.add(curIdx + 1);
      for (let k = frac.start; k < frac.end; k++) used.add(k);
      if (words[frac.end] === 'centavo' || words[frac.end] === 'centavos') used.add(frac.end);
      else reasons.add('decimal');
    }
  }

  // outros números que sobraram: nunca descartar em silêncio
  const leftover = new Set<number>();
  for (const s of spans) {
    if (consumed.has(s)) continue;
    reasons.add('multipleNumbers');
    for (let k = s.start; k < s.end; k++) leftover.add(k);
  }

  if (!(value > 0)) return null;
  const guessed = !currency || (dollarSign && value < 1000);
  if (!currency) currency = value < 1000 ? 'BRL' : 'CLP';
  const amount = toMinor(value);
  if (amount <= 0) return null;

  // estabelecimento: depois de no/na/em/pra/para/com; senão o que sobra
  const keep = (i: number) => !used.has(i) && !leftover.has(i) && !(words[i] in CURRENCY_WORDS) && words[i] !== 'centavo' && words[i] !== 'centavos';
  const prep = words.findIndex((w, i) => !used.has(i) && PREPOSITIONS.has(w));
  const parts = prep >= 0
    ? raw.slice(prep + 1).filter((_, k) => keep(prep + 1 + k))
    : raw.filter((_, i) => keep(i) && !FILLER.has(words[i]));
  while (parts.length && ['o', 'a', 'os', 'as'].includes(norm(parts[0]))) parts.shift();
  const merchant = stripPunct(parts.join(' ')).trim() || undefined;

  const draft: VoiceDraft = { amount, currency, currencyGuessed: guessed };
  if (merchant) draft.merchant = merchant;
  if (words.some((w) => w === 'pix' || w === 'transferi' || w === 'transferencia')) draft.kindHint = 'pix';
  const amb = (['multipleNumbers', 'lucasMil', 'decimal'] as const).find((r) => reasons.has(r));
  if (amb) draft.ambiguous = amb;
  return draft;
}

const CARD_FEE = 1.025;
const DECLINED = 'Compra recusada: não entra nos gastos.';

const RECEIPT_KIND: Record<Exclude<ReceiptType, 'cardDeclined'>, Kind> = {
  card: 'card', cardRefund: 'cardReversal', pixOut: 'pixOut', pixIn: 'incomePix', pixReturn: 'pixReturn',
  p2pOut: 'p2pOut', p2pIn: 'p2pIn', bill: 'bill',
};

/** Classe sugerida para um registro (o usuário confirma ou troca na folha): saídas são gasto variável; conta paga fica sem classe até ser ligada a uma conta fixa. */
function suggestedClass(kind: Kind): BudgetClass {
  switch (kind) {
    case 'incomePix': case 'other': return 'income';
    case 'p2pIn': case 'pixReturn': return 'ignore';
    case 'bill': return 'unclassified';
    default: return 'variable';
  }
}

/** BRL estimado de um valor em CLP/USD pela taxa AstroPay do dia (spec §3.2); `fee`: o valor ainda não tem a taxa de 2,5%. */
function estimate(minor: number, currency: FxCurrency, day: string, known: KnownRate[], fee: boolean): Pick<Txn, 'brl' | 'brlSource' | 'rate' | 'rateSource'> {
  const r = astroRateFor(day, currency, known);
  if (!r) return {};
  const withFee = fee && day >= FEE_START ? Math.round(minor * CARD_FEE) : minor;
  return { brl: estimateBrl(withFee, r.rate), brlSource: 'estimate', rate: r.rate, rateSource: r.source };
}

function base(source: Txn['source'], kind: Kind, at: string, amount: number, currency: Currency): Txn {
  return { id: crypto.randomUUID(), source, kind, at, amount, currency, budgetClass: suggestedClass(kind), linkedIds: [], flags: [], status: 'approved' };
}

function withMerchant(t: Txn, raw: string | undefined, normalize: boolean): Txn {
  if (!raw) return t;
  const merchant = normalize ? normalizeMerchant(raw) : raw;
  const category = normalize ? defaultCategory(raw) : undefined;
  return { ...t, merchantRaw: raw, merchant, ...(category ? { category } : {}) };
}

function voiceToTxn(d: VoiceDraft, now: string, known: KnownRate[]): Txn {
  const kind: Kind = d.kindHint === 'pix' && d.currency === 'BRL' ? 'pixOut' : 'card';
  let t = base('voice', kind, now, d.amount ? -d.amount : 0, d.currency);
  // falado em CLP/USD é o valor da maquininha, sem a taxa de 2,5% (spec §5.3); em BRL o próprio valor já é o gasto
  if (d.currency !== 'BRL') t = { ...t, ...estimate(t.amount, d.currency, dayOf(now), known, true) };
  return withMerchant(t, d.merchant, true);
}

function receiptToTxn(d: ReceiptDraft, now: string, known: KnownRate[]): { txn: Txn | null; rate?: KnownRate; notice?: string } {
  if (d.type === 'cardDeclined') return { txn: null, notice: DECLINED };
  const kind: Kind = d.type === 'pixIn' && (d.amount ?? 0) < INCOME_PIX_MIN ? 'other' : RECEIPT_KIND[d.type];
  const at = d.at ?? now;
  const inbound = d.type === 'cardRefund' || d.type === 'pixIn' || d.type === 'pixReturn' || d.type === 'p2pIn';
  const sign = inbound ? 1 : -1;
  const currency: Currency = d.currency ?? (d.clpTotal !== undefined ? 'CLP' : 'BRL');
  // sem o valor do topo: o Total da tela de detalhe, ou o BRL pago; nada lido → 0, para o usuário completar
  const amount = d.amount ?? (d.clpTotal !== undefined ? sign * d.clpTotal : d.brl !== undefined && currency === 'BRL' ? sign * Math.abs(d.brl) : 0);
  let t = base('receipt', kind, at, amount, currency);
  if (d.txId) t.txId = d.txId;
  let rate: KnownRate | undefined;
  if (currency === 'BRL') {
    t = { ...t, brl: amount, brlSource: 'exact' };
  } else {
    if (d.perBrl !== undefined) rate = { day: dayOf(at), currency, perBrl: d.perBrl, source: 'receipt' };
    if (d.brl !== undefined) {
      t = { ...t, brl: Math.sign(amount || sign) * Math.abs(d.brl), brlSource: 'exact' };
      if (rate) t = { ...t, rate: rate.perBrl, rateSource: 'receipt' };
    } else {
      // o valor do comprovante já traz a taxa de 2,5%
      t = { ...t, ...estimate(amount, currency, dayOf(at), rate ? [...known, rate] : known, false) };
    }
  }
  const person = d.type === 'pixOut' || d.type === 'pixIn' || d.type === 'p2pOut' || d.type === 'p2pIn';
  t = withMerchant(t, person ? d.counterparty : d.merchantRaw, !person);
  return rate ? { txn: t, rate } : { txn: t };
}

/**
 * Rascunho (falado ou comprovante) → lançamento para a folha de confirmação. Sem efeitos além do id (uuid).
 * Comprovante com taxa de câmbio devolve também a taxa AstroPay do dia (`rate`), que passa a ser conhecida.
 */
export function draftToTxn(d: VoiceDraft | ReceiptDraft, now: string, known: KnownRate[]): { txn: Txn | null; rate?: KnownRate; notice?: string } {
  return 'type' in d ? receiptToTxn(d, now, known) : { txn: voiceToTxn(d, now, known) };
}
