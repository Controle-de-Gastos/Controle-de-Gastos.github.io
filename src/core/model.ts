export type Currency = 'BRL' | 'CLP' | 'USD';
/**
 * Tipos de lançamento. 'exchange' (Câmbio) e 'p2pIn' (transferência AstroPay
 * recebida, CLP ou BRL) são neutros: entrada de financiamento, não renda nem
 * gasto, e terão budgetClass 'ignore' (definido na classificação).
 */
export type Kind = 'card' | 'cardReversal' | 'yield' | 'incomePix' | 'pixOut' | 'p2pOut' | 'p2pIn' | 'bill' | 'pixReturn' | 'exchange' | 'other';
export type BudgetClass = 'variable' | 'fixed' | 'savings' | 'income' | 'ignore' | 'unclassified';
export type Source = 'statement' | 'voice' | 'receipt';
export type RateSource = 'receipt' | 'lastKnown' | 'market';
export interface Txn {
  id: string;                 // statement: `${tipo}|${ref}`; voice/receipt: uuid
  source: Source; kind: Kind; at: string;          // "AAAA-MM-DDTHH:mm"
  amount: number; currency: Currency;              // minor, negativo = saída
  merchantRaw?: string; merchant?: string; category?: string;
  brl?: number; brlSource?: 'exact' | 'statement' | 'estimate'; rate?: number; rateSource?: RateSource;
  feeMinor?: number;                               // parte da taxa de 2,5% (CLP/USD), na moeda da compra
  budgetClass: BudgetClass; fixedBillId?: string;
  linkedIds: string[];                             // pares (estorno, conciliação)
  suggestedLinkIds?: string[];                     // vínculo só sugerido (ex.: Câmbio ↔ estorno), nunca aplicado sozinho
  flags: string[];                                 // 'reversalWithoutFee' | 'notInStatement' | 'notRegistered' | 'duplicateCharge' | 'oddFee'
  status: 'approved' | 'returned';
  txId?: string;                                   // número da transação do comprovante: reconhece o mesmo comprovante mandado de novo
  dismissedFlags?: string[];                       // flags derivadas que o usuário dispensou: nunca são recolocadas
}
export interface Coverage { from: string; to: string }   // intervalo de dias coberto por extratos importados
