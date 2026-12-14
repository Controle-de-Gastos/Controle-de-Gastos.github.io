import type { ParsedStatement } from './statement';
import type { Txn } from './model';
import { normalizeMerchant } from './merchant';

/** A taxa de 2,5% só está embutida nas compras em CLP/USD a partir desta data (decisão do usuário). */
export const FEE_START = '2026-09-01';
const CARD_FEE = 1.025;
const REVERSAL_WINDOW_MIN = 60 * 24 * 60;
const PIX_RETURN_WINDOW_MIN = 4 * 60;
const EXCHANGE_WINDOW_MIN = 24 * 60;
const DUPLICATE_WINDOW_MIN = 10;

const minutes = (at: string) => Date.parse(`${at}:00Z`) / 60000; // NaN se malformada; comparações abaixo nunca pareiam NaN
const addUnique = (list: string[], v: string) => {
  if (!list.includes(v)) list.push(v);
};
const link = (a: Txn, b: Txn) => {
  addUnique(a.linkedIds, b.id);
  addUnique(b.linkedIds, a.id);
};

const hasFeeRegime = (t: Txn) => t.source === 'statement' && t.kind === 'card' && t.currency !== 'BRL' && t.at.slice(0, 10) >= FEE_START;
const baseOf = (abs: number) => Math.round(abs / CARD_FEE);

/** Vincula estornos de cartão à compra anterior de mesma moeda; sinaliza estorno sem taxa. */
function pairCardReversals(txns: Txn[]) {
  const used = new Set<string>();
  const reversals = txns.filter((t) => t.kind === 'cardReversal').sort((a, b) => a.at.localeCompare(b.at));
  for (const rev of reversals) {
    const tol = rev.currency === 'CLP' ? 100 : 1;
    let best: { t: Txn; net: boolean } | undefined;
    for (const p of txns) {
      if (p.kind !== 'card' || p.status !== 'approved' || p.currency !== rev.currency || used.has(p.id)) continue;
      const dt = minutes(rev.at) - minutes(p.at);
      if (!(dt >= 0 && dt <= REVERSAL_WINDOW_MIN)) continue; // também rejeita NaN
      const abs = Math.abs(p.amount);
      const full = Math.abs(abs - rev.amount) <= tol;
      const net = !full && hasFeeRegime(p) && Math.abs(baseOf(abs) - rev.amount) <= tol;
      if (!full && !net) continue;
      if (!best || p.at > best.t.at) best = { t: p, net };
    }
    if (!best) {
      addUnique(rev.flags, 'unmatchedReversal');
      continue;
    }
    used.add(best.t.id);
    link(rev, best.t);
    if (best.net) addUnique(best.t.flags, 'reversalWithoutFee');
  }
}

/** PIX devolvido: a saída de mesmo valor até 4 h antes e a devolução ficam fora do orçamento. */
function pairPixReturns(txns: Txn[]) {
  const used = new Set<string>();
  const returns = txns.filter((t) => t.kind === 'pixReturn').sort((a, b) => a.at.localeCompare(b.at));
  for (const ret of returns) {
    let best: Txn | undefined;
    for (const o of txns) {
      if (o.kind !== 'pixOut' || used.has(o.id) || o.amount !== -ret.amount) continue;
      const dt = minutes(ret.at) - minutes(o.at);
      if (!(dt >= 0 && dt <= PIX_RETURN_WINDOW_MIN)) continue;
      if (!best || o.at > best.at) best = o;
    }
    if (!best) continue;
    used.add(best.id);
    link(ret, best);
    best.budgetClass = 'ignore';
    ret.budgetClass = 'ignore';
  }
}

/** Câmbio nunca é vinculado sozinho: só sugere o estorno na moeda de origem nas 24 h anteriores. */
function suggestExchangeLinks(txns: Txn[]) {
  for (const ex of txns.filter((t) => t.kind === 'exchange')) {
    const src = /^([A-Z]{3})\s*→/.exec(ex.merchantRaw ?? '')?.[1];
    if (!src || src === 'BRL') continue;
    const ids = txns
      .filter((r) => r.kind === 'cardReversal' && r.currency === src && minutes(ex.at) - minutes(r.at) >= 0 && minutes(ex.at) - minutes(r.at) <= EXCHANGE_WINDOW_MIN)
      .sort((a, b) => b.at.localeCompare(a.at))
      .map((r) => r.id);
    if (ids.length) ex.suggestedLinkIds = ids;
  }
}

function markDuplicates(txns: Txn[]) {
  const cards = txns.filter((t) => t.source === 'statement' && t.kind === 'card' && t.status === 'approved' && t.merchant);
  for (let i = 0; i < cards.length; i++) {
    for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i];
      const b = cards[j];
      if (!a.linkedIds.includes(b.id) && a.merchant === b.merchant && a.amount === b.amount && a.currency === b.currency && Math.abs(minutes(a.at) - minutes(b.at)) <= DUPLICATE_WINDOW_MIN) {
        addUnique(a.flags, 'duplicateCharge');
        addUnique(b.flags, 'duplicateCharge');
      }
    }
  }
}

/** Preenche feeMinor, flags e vínculos. Devolve cópias; não altera a entrada. */
export function detectNuances(input: Txn[]): Txn[] {
  const txns = input.map((t) => ({ ...t, linkedIds: [...t.linkedIds], flags: [...t.flags] }));
  const receiptIds = new Set(txns.filter((t) => t.source === 'receipt').map((t) => t.id));

  for (const t of txns) {
    if (t.source !== 'statement' || t.kind !== 'card') continue;
    const abs = Math.abs(t.amount);
    if (!hasFeeRegime(t)) {
      t.feeMinor = 0;
      continue;
    }
    t.feeMinor = Math.sign(t.amount) * (abs - baseOf(abs));
    if (t.currency === 'CLP' && !t.linkedIds.some((id) => receiptIds.has(id))) {
      // a base é um número inteiro de pesos (±0,01); caso contrário a taxa não segue o padrão
      const r = abs / CARD_FEE;
      if (Math.abs(r - Math.round(r / 100) * 100) > 1) addUnique(t.flags, 'oddFee');
    }
  }
  pairCardReversals(txns);
  pairPixReturns(txns);
  suggestExchangeLinks(txns);
  markDuplicates(txns);
  return txns;
}

/** Recusas do mesmo estabelecimento (espaços normalizados) no mesmo minuto. */
export function declinedRepeats(p: ParsedStatement): { merchant: string; at: string; count: number }[] {
  const groups = new Map<string, { merchant: string; at: string; count: number }>();
  for (const r of p.rows) {
    if (r.status !== 'Recusado' || r.tipo !== 'Compra no cartão') continue;
    const merchant = normalizeMerchant(r.detalhe);
    const key = `${merchant}|${r.at}`;
    const g = groups.get(key);
    if (g) g.count++;
    else groups.set(key, { merchant, at: r.at, count: 1 });
  }
  return [...groups.values()].filter((g) => g.count >= 2);
}
