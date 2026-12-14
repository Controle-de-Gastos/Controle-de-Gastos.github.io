import type { Txn } from './model';

/** Valor em BRL (minor, com sinal); undefined se ainda não há valor em reais. */
export function brlMinor(t: Txn): number | undefined {
  return t.brl ?? (t.currency === 'BRL' ? t.amount : undefined);
}

/** `value` dentro de ±pct (padrão 15%) de `ref`; a borda conta. */
export function withinPct(value: number, ref: number, pct = 0.15): boolean {
  return Math.abs(value - ref) <= Math.abs(ref) * pct;
}

/** Distância entre dois dias do mês, circular (30 dias), para vencimentos perto da virada do mês. */
export function dayDistance(a: number, b: number): number {
  const d = Math.abs(a - b);
  return Math.min(d, 30 - d);
}
