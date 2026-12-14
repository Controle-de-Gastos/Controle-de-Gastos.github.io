import type { RateSource } from './model';
import { loggedFetch } from './netlog';

export type FxCurrency = 'CLP' | 'USD';

/** Unidades da moeda por 1 BRL. */
export interface KnownRate { day: string; currency: FxCurrency; perBrl: number; source: 'receipt' | 'market' }

const DEFAULT_SPREAD = 0.015;
const RECEIPT_WINDOW_DAYS = 7;

function dayNumber(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

const MAX_SPREAD = 0.06;

/** Spread médio (1 − comprovante/mercado) nos dias que têm as duas taxas, entre 0 e 6% (uma taxa lida errada não
 *  distorce as estimativas); padrão 0,015. */
export function observedSpread(known: KnownRate[], currency: FxCurrency): number {
  const mine = known.filter(k => k.currency === currency);
  const spreads: number[] = [];
  for (const r of mine.filter(k => k.source === 'receipt')) {
    const m = mine.find(k => k.source === 'market' && k.day === r.day);
    if (m) spreads.push(1 - r.perBrl / m.perBrl);
  }
  if (spreads.length === 0) return DEFAULT_SPREAD;
  const avg = spreads.reduce((a, b) => a + b, 0) / spreads.length;
  return Math.min(MAX_SPREAD, Math.max(0, avg));
}

/** Taxa que o AstroPay usou (ou deve ter usado) no dia, na ordem do spec §3.2. */
export function astroRateFor(
  day: string,
  currency: FxCurrency,
  known: KnownRate[],
): { rate: number; source: RateSource } | null {
  const mine = known.filter(k => k.currency === currency);
  const receipts = mine.filter(k => k.source === 'receipt');

  const same = receipts.find(k => k.day === day);
  if (same) return { rate: same.perBrl, source: 'receipt' };

  const target = dayNumber(day);
  const latestBefore = (list: KnownRate[]) =>
    list
      .filter(k => k.day < day)
      .sort((a, b) => (a.day < b.day ? 1 : -1))[0];

  const recent = latestBefore(receipts);
  if (recent && target - dayNumber(recent.day) <= RECEIPT_WINDOW_DAYS) {
    return { rate: recent.perBrl, source: 'lastKnown' };
  }

  const spread = observedSpread(known, currency);
  const market = mine.find(k => k.source === 'market' && k.day === day);
  if (market) return { rate: market.perBrl * (1 - spread), source: 'market' };

  // Sem nada melhor: a última taxa conhecida, de qualquer idade.
  const anyReceipt = latestBefore(receipts) ?? [...receipts].sort((a, b) => (a.day < b.day ? -1 : 1))[0];
  if (anyReceipt) return { rate: anyReceipt.perBrl, source: 'lastKnown' };
  const anyMarket = latestBefore(mine) ?? [...mine].sort((a, b) => (a.day < b.day ? -1 : 1))[0];
  if (anyMarket) return { rate: anyMarket.perBrl * (1 - spread), source: 'lastKnown' };
  return null;
}

/** Converte minor da moeda estrangeira em minor BRL, preservando o sinal. */
export function estimateBrl(minor: number, rate: number): number {
  const sign = minor < 0 ? -1 : 1;
  const out = sign * Math.round(Math.abs(minor) / rate);
  return out === 0 ? 0 : out;
}

function urlsFor(day: string): string[] {
  return [
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${day}/v1/currencies/brl.json`,
    `https://${day}.currency-api.pages.dev/v1/currencies/brl.json`,
  ];
}

/**
 * Cotação de mercado (unidades por 1 BRL). Tenta jsDelivr, depois pages.dev. `network`: nenhuma fonte respondeu
 * (sem rede: tentar de novo depois); `missing`: alguma respondeu, mas sem a cotação do dia.
 * A rede passa sempre por `loggedFetch` (o único fetch do app); os testes injetam um falso.
 */
export async function fetchMarketRateResult(
  day: string,
  currency: FxCurrency,
  fetchFn: (url: string) => Promise<Response> = loggedFetch,
): Promise<{ rate: number } | { error: 'network' | 'missing' }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: 'missing' };
  const key = currency.toLowerCase();
  let answered = false;
  for (const url of urlsFor(day)) {
    let res: Response;
    try {
      res = await fetchFn(url);
    } catch {
      continue; // sem resposta desta fonte: tenta a próxima
    }
    answered = true;
    try {
      if (!res.ok) continue;
      const json = await res.json();
      const v = json?.brl?.[key];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) return { rate: v };
    } catch {
      // resposta ilegível: tenta a próxima fonte
    }
  }
  return { error: answered ? 'missing' : 'network' };
}

/** Cotação de mercado (unidades por 1 BRL), ou `null` se nenhuma fonte deu. */
export async function fetchMarketRate(
  day: string,
  currency: FxCurrency,
  fetchFn: (url: string) => Promise<Response> = loggedFetch,
): Promise<number | null> {
  const r = await fetchMarketRateResult(day, currency, fetchFn);
  return 'rate' in r ? r.rate : null;
}
