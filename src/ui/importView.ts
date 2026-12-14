// Textos da tela Importar: resumo por arquivo e as perguntas da confirmação em grupo.
import type { Currency, Txn } from '../core/model';
import type { FileReport, GroupQuestion } from '../core/importFlow';
import { astroRateFor, estimateBrl, type KnownRate } from '../core/fx';
import { formatBRL, formatCLP, formatUSD } from '../core/money';
import { thousands } from './fmt';

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const formatMoney = (minor: number, c: Currency) => (c === 'BRL' ? formatBRL(minor) : c === 'CLP' ? formatCLP(minor) : formatUSD(minor));

/** "56 linhas, 54 novas, 2 conciliadas, ≈ R$ 17,52 em taxas, 1 estorno sem taxa" (taxas em R$ se há cotação). */
export function summaryLine(r: FileReport, rates: KnownRate[]): string {
  const s = r.summary;
  if (!s) return '';
  const parts = [n(r.rows ?? 0, 'linha', 'linhas'), n(s.added, 'nova', 'novas')];
  if (s.duplicatesSkipped) parts.push(n(s.duplicatesSkipped, 'já importada', 'já importadas'));
  parts.push(n(s.matched, 'conciliada', 'conciliadas'));
  if (s.feesClp > 0) {
    const rate = astroRateFor(r.to ?? '', 'CLP', rates);
    parts.push(`${rate ? `≈ ${formatBRL(estimateBrl(s.feesClp, rate.rate))}` : formatCLP(s.feesClp)} em taxas`);
  }
  if (s.reversalsWithoutFee.length) parts.push(n(s.reversalsWithoutFee.length, 'estorno sem taxa', 'estornos sem taxa'));
  return parts.join(', ');
}

const GROUP: Record<'pixOut' | 'p2pOut' | 'bill', [string, string]> = {
  pixOut: ['Estes', 'PIX'],
  p2pOut: ['Estas', 'transferências AstroPay'],
  bill: ['Estes', 'pagamentos de conta'],
};

/** "Estes 6 PIX de cerca de R$ 450 todo dia 16 são uma conta fixa?" / "Uber Eats (14 compras) é Delivery?" */
export function questionText(q: GroupQuestion, category = q.type === 'groupCategory' ? q.category : ''): string {
  if (q.type === 'groupCategory') return `${q.merchant} (${n(q.txnIds.length, 'compra', 'compras')}) é ${category}?`;
  const [these, noun] = GROUP[q.kind as keyof typeof GROUP] ?? ['Estes', 'pagamentos'];
  return `${these} ${q.txnIds.length} ${noun} de cerca de R$ ${thousands(Math.round(q.amount / 100))} todo dia ${q.dueDay} são uma conta fixa?`;
}

/** Uma linha das listas: "R$ 12,30 · Feira · 15/11". */
export function txnLine(t: Txn): string {
  const name = t.merchant ?? t.merchantRaw ?? (t.kind === 'card' ? 'Compra' : 'Transferência');
  const [, m, d] = t.at.slice(0, 10).split('-');
  return `${formatMoney(Math.abs(t.amount), t.currency)} · ${name} · ${d}/${m}`;
}
