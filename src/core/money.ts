// Dinheiro sempre em inteiros de centésimos (minor), em BRL, CLP e USD.

/** Converte um valor decimal em centésimos, arredondando meio para longe de zero. */
export function toMinor(n: number): number {
  const scaled = +(Math.abs(n) * 100).toPrecision(12); // absorve ruído binário (1.005 * 100)
  const r = Math.round(scaled);
  return n < 0 ? (r === 0 ? 0 : -r) : r;
}

function groupThousands(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function formatWith(minor: number, prefix: string, decimals: boolean): string {
  const neg = minor < 0;
  const abs = Math.abs(Math.trunc(minor));
  const whole = decimals ? Math.floor(abs / 100) : Math.round(abs / 100);
  const body = groupThousands(String(whole)) + (decimals ? ',' + String(abs % 100).padStart(2, '0') : '');
  return (neg ? '-' : '') + prefix + body;
}

export function formatBRL(minor: number): string {
  return formatWith(minor, 'R$ ', true);
}

export function formatUSD(minor: number): string {
  return formatWith(minor, 'US$ ', true);
}

/** CLP sem casas na exibição (o minor continua em centésimos). */
export function formatCLP(minor: number): string {
  return formatWith(minor, '', false) + ' CLP';
}

/** Com vírgula, ela é o decimal e os pontos são milhar; sem vírgula, ponto + exatamente 3 dígitos é milhar. */
export function parseNumberPtBr(s: string): number | null {
  const t = s.trim();
  if (!t) return null;
  let norm: string;
  if (t.includes(',')) {
    if (!/^\d{1,3}(\.\d{3})*,\d+$|^\d+,\d+$/.test(t)) return null;
    norm = t.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(t)) {
    norm = t.replace(/\./g, '');
  } else if (/^\d+(\.\d+)?$/.test(t)) {
    norm = t;
  } else return null;
  const n = Number(norm);
  return Number.isFinite(n) ? n : null;
}
