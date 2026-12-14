import type { ParsedStatement, StatementRow } from './statement';
import type { Kind, BudgetClass, Txn } from './model';
import { normalizeMerchant, defaultCategory } from './merchant';

/** Entrada PIX a partir de R$ 1.500,00 pode ser salário (minor). */
export const INCOME_PIX_MIN = 150000;

function kindOf(r: StatementRow): Kind {
  const entrada = r.direcao === 'Entrada';
  switch (r.tipo) {
    case 'Compra no cartão':
      if (!entrada) return 'card';
      return /^card (reversal|refund)$/i.test(r.detalhe) ? 'cardReversal' : 'other';
    case 'Poupança':
      return entrada ? 'yield' : 'other';
    case 'Transferência':
      if (/astropay/i.test(r.detalhe)) return entrada ? 'p2pIn' : 'p2pOut';
      if (!entrada) return 'pixOut';
      return r.currency === 'BRL' && r.amount >= INCOME_PIX_MIN ? 'incomePix' : 'other';
    case 'Estorno de transferência':
      return 'pixReturn';
    case 'Pagamento de contas':
      return entrada ? 'other' : 'bill';
    case 'Câmbio':
      return 'exchange';
    default:
      return 'other';
  }
}

function budgetClassOf(kind: Kind, r: StatementRow): BudgetClass {
  switch (kind) {
    case 'card':
    case 'cardReversal':
      return 'variable';
    case 'yield':
    case 'incomePix':
      return 'income';
    case 'pixOut':
    case 'p2pOut':
    case 'bill':
      return 'unclassified';
    case 'p2pIn':
    case 'pixReturn':
    case 'exchange':
      return 'ignore';
    default:
      return r.direcao === 'Entrada' ? 'income' : 'unclassified';
  }
}

/** Linhas aprovadas/devolvidas do extrato → Txn. `Recusado` fica de fora. */
export function classifyStatement(p: ParsedStatement): Txn[] {
  return p.rows
    .filter((r) => r.status !== 'Recusado')
    .map((r): Txn => {
      const kind = kindOf(r);
      const t: Txn = {
        id: `${r.tipo}|${r.ref}`,
        source: 'statement',
        kind,
        at: r.at,
        amount: r.amount,
        currency: r.currency,
        merchantRaw: r.detalhe,
        budgetClass: budgetClassOf(kind, r),
        linkedIds: [],
        flags: [],
        status: r.status === 'Devolvido' ? 'returned' : 'approved',
      };
      if (kind === 'card') {
        t.merchant = normalizeMerchant(r.detalhe);
        t.category = defaultCategory(r.detalhe);
      }
      if (r.currency === 'BRL') {
        t.brl = r.amount;
        t.brlSource = 'exact';
      }
      return t;
    });
}
