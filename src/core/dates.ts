// Aritmética de datas em UTC sobre strings, independente do fuso da máquina.

const DAY_MS = 86_400_000;
// 1899-12-30 00:00 UTC = serial 0 do Excel (já compensa o bug do ano 1900).
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** Serial do Excel -> "AAAA-MM-DDTHH:mm" (segundos truncados). */
export function excelSerialToLocal(serial: number): string {
  // Trabalha em segundos inteiros; o epsilon absorve ruído de ponto flutuante
  // (ex.: 19:53:00 guardado como 19:52:59.9999999) sem arredondar segundos reais.
  const totalSec = Math.floor(serial * 86_400 + 1e-4);
  const d = new Date(EXCEL_EPOCH_MS + totalSec * 1000);
  return (
    `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
  );
}

export function dayOf(local: string): string {
  return local.slice(0, 10);
}

function dayToMs(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export function addDays(day: string, n: number): string {
  const d = new Date(dayToMs(day) + n * DAY_MS);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** b − a, em dias. */
export function daysBetween(a: string, b: string): number {
  return Math.round((dayToMs(b) - dayToMs(a)) / DAY_MS);
}

/** Segunda = 0 … domingo = 6. */
export function weekdayMon0(day: string): number {
  return (new Date(dayToMs(day)).getUTCDay() + 6) % 7;
}
