// BRL estimado das compras em CLP/USD que não têm o valor exato (spec §3.2): extrato importado sem o BRL e
// registro falado/comprovante sem taxa. Puro: quem chama grava os lançamentos que mudaram.
import type { Txn } from './model';
import { astroRateFor, estimateBrl, type FxCurrency, type KnownRate } from './fx';
import { FEE_START } from './alerts';
import { dayOf, daysBetween } from './dates';

const CARD_FEE = 1.025;
const RECEIPT_WINDOW_DAYS = 7;

/** BRL já conhecido de verdade (comprovante, valor digitado ou o próprio extrato): nunca é reestimado. */
const hasExact = (t: Txn) => t.brlSource === 'exact' || t.brlSource === 'statement';
const needsEstimate = (t: Txn) => t.currency !== 'BRL' && !hasExact(t);

/**
 * Para cada lançamento em CLP/USD sem BRL exato, o BRL pela taxa AstroPay do dia (comprovante do dia > comprovante
 * de até 7 dias antes > mercado × spread observado > a última conhecida), com `brlSource: 'estimate'`.
 * O valor falado é o da maquininha: a partir de 01/09/2026 leva a taxa de 2,5%; extrato e comprovante já a trazem.
 * Sem nenhuma taxa, fica como está. O que não muda volta como o mesmo objeto.
 */
export function estimateMissing(txns: Txn[], known: KnownRate[]): Txn[] {
  return txns.map((t) => {
    if (!needsEstimate(t)) return t;
    const day = dayOf(t.at);
    const r = astroRateFor(day, t.currency as FxCurrency, known);
    if (!r) return t;
    const minor = t.source === 'voice' && day >= FEE_START ? Math.round(t.amount * CARD_FEE) : t.amount;
    const brl = estimateBrl(minor, r.rate);
    if (t.brl === brl && t.brlSource === 'estimate' && t.rate === r.rate && t.rateSource === r.source) return t;
    return { ...t, brl, brlSource: 'estimate', rate: r.rate, rateSource: r.source };
  });
}

/** Sem taxa de comprovante do dia ou de até 7 dias antes, nem cotação de mercado do mesmo dia. */
export function needsMarket(day: string, currency: FxCurrency, known: KnownRate[]): boolean {
  const mine = known.filter((k) => k.currency === currency);
  if (mine.some((k) => k.source === 'market' && k.day === day)) return false;
  return !mine.some((k) => k.source === 'receipt' && k.day <= day && daysBetween(k.day, day) <= RECEIPT_WINDOW_DAYS);
}

/** Dias (e moedas) com compra sem BRL exato que ainda pedem a cotação de mercado; os mais recentes primeiro. */
export function marketDaysNeeded(txns: Txn[], known: KnownRate[]): { day: string; currency: FxCurrency }[] {
  const seen = new Set<string>();
  const out: { day: string; currency: FxCurrency }[] = [];
  for (const t of txns) {
    if (!needsEstimate(t)) continue;
    const day = dayOf(t.at);
    const currency = t.currency as FxCurrency;
    const k = `${day}|${currency}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (needsMarket(day, currency, known)) out.push({ day, currency });
  }
  return out.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.currency.localeCompare(b.currency)));
}

/**
 * Dias com taxa de comprovante e sem a cotação de mercado do mesmo dia (e moeda): buscar a cotação uma vez mede o
 * spread (observedSpread), que melhora as estimativas pelo mercado. Os mais recentes primeiro.
 */
export function spreadDaysNeeded(known: KnownRate[]): { day: string; currency: FxCurrency }[] {
  const market = new Set(known.filter((k) => k.source === 'market').map((k) => `${k.day}|${k.currency}`));
  const seen = new Set<string>();
  const out: { day: string; currency: FxCurrency }[] = [];
  for (const k of known) {
    const key = `${k.day}|${k.currency}`;
    if (k.source !== 'receipt' || market.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ day: k.day, currency: k.currency });
  }
  return out.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.currency.localeCompare(b.currency)));
}
