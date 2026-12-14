// Mapa de rótulos do extrato AstroPay (português e espanhol) -> rótulos canônicos em português.
// Valores marcados "(inferido)" não apareceram nas amostras de 2026: foram deduzidos do espanhol de setembro.

export type Lang = 'pt' | 'es';

export const SHEET_NAMES: Record<Lang, { movements: string; summary: string }> = {
  pt: { movements: 'Movimentações', summary: 'Resumo' },
  es: { movements: 'Movimientos', summary: 'Resumen' },
};

export const COLUMNS: Record<Lang, string[]> = {
  pt: ['Data e hora', 'Tipo', 'Detalhe', 'Direção', 'Valor', 'Moeda', 'Status', 'Referência'],
  es: ['Fecha y hora', 'Tipo', 'Detalle', 'Dirección', 'Monto', 'Moneda', 'Estado', 'Referencia'],
};

export type CanonType =
  | 'Compra no cartão'
  | 'Poupança'
  | 'Transferência'
  | 'Estorno de transferência'
  | 'Pagamento de contas'
  | 'Câmbio';
export type CanonDirection = 'Entrada' | 'Saída';
export type CanonStatus = 'Aprovado' | 'Recusado' | 'Devolvido';

export const TYPE_MAP: Record<string, CanonType> = {
  'Compra no cartão': 'Compra no cartão',
  'Compra con tarjeta': 'Compra no cartão',
  Poupança: 'Poupança',
  Ahorro: 'Poupança',
  Transferência: 'Transferência',
  Transferencia: 'Transferência',
  'Estorno de transferência': 'Estorno de transferência',
  'Reversión de transferencia': 'Estorno de transferência', // (inferido)
  'Devolución de transferencia': 'Estorno de transferência', // (inferido)
  'Pagamento de contas': 'Pagamento de contas',
  'Pago de servicios': 'Pagamento de contas',
  Câmbio: 'Câmbio',
  'Cambio de moneda': 'Câmbio',
};

export const DIRECTION_MAP: Record<string, CanonDirection> = {
  Entrada: 'Entrada',
  Ingreso: 'Entrada',
  Saída: 'Saída',
  Egreso: 'Saída',
};

export const STATUS_MAP: Record<string, CanonStatus> = {
  Aprovado: 'Aprovado',
  Aprobado: 'Aprovado',
  Recusado: 'Recusado',
  Rechazado: 'Recusado',
  Devolvido: 'Devolvido',
  Devuelto: 'Devolvido', // (inferido)
};

/** Rótulos de totais no fim da aba: "Total de entradas BRL" / "Total ingresos BRL" etc. */
export const TOTAL_LABELS: { kind: 'in' | 'out' | 'net'; re: RegExp }[] = [
  { kind: 'in', re: /^Total de entradas ([A-Z]{3})$/ },
  { kind: 'in', re: /^Total ingresos ([A-Z]{3})$/ },
  { kind: 'out', re: /^Total de saídas ([A-Z]{3})$/ },
  { kind: 'out', re: /^Total egresos ([A-Z]{3})$/ },
  { kind: 'net', re: /^Líquido ([A-Z]{3})$/ },
  { kind: 'net', re: /^Neto ([A-Z]{3})$/ },
];

export const TOTALS_HEADING = ['Totais por moeda', 'Totales por moneda'];

export function detectLang(headerRow: readonly unknown[]): Lang | null {
  for (const lang of ['pt', 'es'] as const) {
    if (COLUMNS[lang].every((c, i) => headerRow[i] === c)) return lang;
  }
  return null;
}
