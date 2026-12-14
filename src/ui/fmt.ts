// Formatos de data e número das telas (um lugar só): "13 dez", "dez/2026", "13/12/2026", "1.234".
export const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
export const DAY_LONG = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'];

/** "dez" do dia "2026-12-13". */
export const monthName = (day: string) => MONTHS[Number(day.slice(5, 7)) - 1];
/** "13 dez". */
export const shortDay = (day: string) => `${Number(day.slice(8, 10))} ${monthName(day)}`;
/** "dez/2026". */
export const monthYear = (day: string) => `${monthName(day)}/${day.slice(0, 4)}`;
/** "13/12/2026". */
export const brDate = (day: string) => day.split('-').reverse().join('/');
/** 1234567 → "1.234.567". */
export const thousands = (v: number) => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
