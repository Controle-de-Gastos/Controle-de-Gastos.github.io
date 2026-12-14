// Formatos de data e número das telas (um lugar só): "13 dez", "dez/2026", "13/12/2026", "1.234".
export const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
export const DAY_LONG = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'];
export const DAY_SHORT = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'];

/** "dez" do dia "2026-12-13". */
export const monthName = (day: string) => MONTHS[Number(day.slice(5, 7)) - 1];
/** "13 dez". */
export const shortDay = (day: string) => `${Number(day.slice(8, 10))} ${monthName(day)}`;
/** "dez/2026". */
export const monthYear = (day: string) => `${monthName(day)}/${day.slice(0, 4)}`;
/** "13/12/2026". */
export const brDate = (day: string) => day.split('-').reverse().join('/');
/**
 * "8 dez 2026 · 14:57" de "2026-12-08T14:57" (hora local do app, lida da própria string: sem Date nem fuso). Fora do
 * formato, texto vazio.
 */
export function whenLabel(at: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(at);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  if (!m || !month) return '';
  return `${Number(m[3])} ${month} ${m[1]} · ${m[4]}:${m[5]}`;
}
/** "13 dez 2026" de "2026-12-13" (face dos campos de data); fora do formato, texto vazio. */
export function dayFace(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
  return m && month ? `${Number(m[3])} ${month} ${m[1]}` : '';
}
/** 1234567 → "1.234.567". */
export const thousands = (v: number) => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
