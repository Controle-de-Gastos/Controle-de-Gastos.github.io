import type { Cell, Sheet } from './xlsx';
import type { Currency } from './model';
import { excelSerialToLocal } from './dates';
import { toMinor } from './money';
import { COLUMNS, DIRECTION_MAP, STATUS_MAP, TOTAL_LABELS, TYPE_MAP, detectLang, type Lang } from './statementLabels';

export interface StatementRow {
  at: string;
  tipo: string; // já em pt
  detalhe: string;
  direcao: 'Entrada' | 'Saída';
  amount: number; // minor, negativo = saída
  currency: Currency;
  status: 'Aprovado' | 'Recusado' | 'Devolvido';
  ref: string;
}
export interface ParsedStatement {
  from: string;
  to: string;
  lang: Lang;
  rows: StatementRow[];
  totals: Partial<Record<Currency, { in: number; out: number }>>; // só as moedas que o extrato lista
}

export type StatementErrorCode = 'NOT_ASTROPAY' | 'HEADER_NOT_FOUND' | 'TOTALS_MISMATCH' | 'TOTALS_MISSING' | 'INVALID_ROW';

export class StatementError extends Error {
  code: StatementErrorCode;
  detail: string;
  /** Só em TOTALS_MISMATCH: a moeda e a diferença (centésimos, |Δentradas| + |Δsaídas|) entre o arquivo e as linhas. */
  mismatch?: { currency: Currency; diff: number };
  constructor(code: StatementErrorCode, detail: string, mismatch?: { currency: Currency; diff: number }) {
    super(`${MESSAGES[code]} ${detail}`);
    this.name = 'StatementError';
    this.code = code;
    this.detail = detail;
    if (mismatch) this.mismatch = mismatch;
  }
}

const MESSAGES: Record<StatementErrorCode, string> = {
  NOT_ASTROPAY: 'O arquivo não parece um extrato do AstroPay.',
  HEADER_NOT_FOUND: 'Não reconheci o layout do extrato.',
  TOTALS_MISMATCH: 'Os totais do arquivo não batem com as linhas lidas.',
  TOTALS_MISSING: 'O extrato não traz as linhas de totais para conferir.',
  INVALID_ROW: 'Linha inválida no extrato.',
};

const CURRENCIES: readonly string[] = ['BRL', 'CLP', 'USD'];
const HEADER_SCAN_ROWS = 15;

const isEmpty = (r: Cell[]) => r.every((c) => c === null || c === '');
const text = (c: Cell | undefined) => (c === null || c === undefined ? '' : String(c).trim());

function parseDate(s: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

function findMovements(sheets: Sheet[]): { sheet: Sheet; headerIdx: number; lang: Lang } {
  if (!sheets.some((s) => s.rows.slice(0, HEADER_SCAN_ROWS).some((r) => text(r[0]) === 'AstroPay'))) {
    throw new StatementError('NOT_ASTROPAY', `Abas: ${sheets.map((s) => `"${s.name}"`).join(', ') || '(nenhuma)'}.`);
  }
  for (const sheet of sheets) {
    const limit = Math.min(HEADER_SCAN_ROWS, sheet.rows.length);
    for (let i = 0; i < limit; i++) {
      const lang = detectLang(sheet.rows[i]);
      if (lang) return { sheet, headerIdx: i, lang };
    }
  }
  throw new StatementError(
    'HEADER_NOT_FOUND',
    `Linha de cabeçalho (${COLUMNS.pt.join(' | ')}) não encontrada nas ${HEADER_SCAN_ROWS} primeiras linhas.`,
  );
}

export function parseStatement(sheets: Sheet[]): ParsedStatement {
  const { sheet, headerIdx, lang } = findMovements(sheets);
  const all = sheet.rows;

  // Período
  let from = '';
  let to = '';
  for (const r of all.slice(0, headerIdx)) {
    if (text(r[0]) === 'Período') {
      const m = /^(\d{2}\/\d{2}\/\d{4})\s*[–-]\s*(\d{2}\/\d{2}\/\d{4})$/.exec(text(r[1]));
      if (m) {
        from = parseDate(m[1]) ?? '';
        to = parseDate(m[2]) ?? '';
      }
    }
  }
  if (!from || !to) throw new StatementError('HEADER_NOT_FOUND', 'Linha "Período" (DD/MM/AAAA – DD/MM/AAAA) não encontrada ou ilegível.');

  // Linhas
  const rows: StatementRow[] = [];
  let i = headerIdx + 1;
  for (; i < all.length && !isEmpty(all[i]); i++) {
    const r = all[i];
    const n = i + 1; // linha na planilha (1-based)
    const [dt, tipoRaw, detalhe, dirRaw, valor, moeda, statusRaw, ref] = r;
    if (typeof dt !== 'number' || !Number.isFinite(dt)) {
      throw new StatementError('INVALID_ROW', `Linha ${n}, coluna "${COLUMNS[lang][0]}": data inválida (${JSON.stringify(dt)}).`);
    }
    if (typeof valor !== 'number' || !Number.isFinite(valor)) {
      throw new StatementError('INVALID_ROW', `Linha ${n}, coluna "${COLUMNS[lang][4]}": valor não numérico (${JSON.stringify(valor)}).`);
    }
    const tipo = TYPE_MAP[text(tipoRaw)];
    if (!tipo) throw new StatementError('HEADER_NOT_FOUND', `Tipo não reconhecido "${text(tipoRaw)}" na linha ${n}.`);
    const direcao = DIRECTION_MAP[text(dirRaw)];
    if (!direcao) throw new StatementError('HEADER_NOT_FOUND', `Direção não reconhecida "${text(dirRaw)}" na linha ${n}.`);
    const status = STATUS_MAP[text(statusRaw)];
    if (!status) throw new StatementError('HEADER_NOT_FOUND', `Status não reconhecido "${text(statusRaw)}" na linha ${n}.`);
    const currency = text(moeda);
    if (!CURRENCIES.includes(currency)) {
      throw new StatementError('HEADER_NOT_FOUND', `Moeda não reconhecida "${currency}" na linha ${n}.`);
    }
    rows.push({
      at: excelSerialToLocal(dt),
      tipo,
      detalhe: text(detalhe),
      direcao,
      amount: toMinor(valor),
      currency: currency as Currency,
      status,
      ref: text(ref),
    });
  }

  // Totais declarados no arquivo
  const totals: ParsedStatement['totals'] = {};
  for (const r of all.slice(i)) {
    const label = text(r[2]);
    if (!label) continue;
    for (const { kind, re } of TOTAL_LABELS) {
      const m = re.exec(label);
      if (!m || kind === 'net') continue;
      const cur = m[1] as Currency;
      if (!CURRENCIES.includes(cur)) throw new StatementError('HEADER_NOT_FOUND', `Moeda não reconhecida "${cur}" na linha de totais "${label}".`);
      const v = r[4];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new StatementError('INVALID_ROW', `Linha de totais "${label}": valor não numérico (${JSON.stringify(v)}).`);
      }
      (totals[cur] ??= { in: 0, out: 0 })[kind] = toMinor(v);
    }
  }
  if (Object.keys(totals).length === 0) {
    throw new StatementError('TOTALS_MISSING', 'Nenhuma linha "Total de entradas/saídas" encontrada.');
  }

  // Recalcula (ignorando Recusado) e compara ao centavo
  const calc: Record<string, { in: number; out: number }> = {};
  for (const r of rows) {
    if (r.status === 'Recusado') continue;
    const c = (calc[r.currency] ??= { in: 0, out: 0 });
    if (r.direcao === 'Entrada') c.in += r.amount;
    else c.out += r.amount;
  }
  for (const cur of Object.keys(calc)) {
    if (!totals[cur as Currency]) {
      throw new StatementError('TOTALS_MISSING', `Há movimentações em ${cur}, mas o arquivo não traz totais dessa moeda.`);
    }
  }
  for (const cur of Object.keys(totals) as Currency[]) {
    const want = totals[cur]!;
    const got = calc[cur] ?? { in: 0, out: 0 };
    if (want.in !== got.in || want.out !== got.out) {
      throw new StatementError(
        'TOTALS_MISMATCH',
        `${cur}: arquivo diz entradas ${want.in} / saídas ${want.out} (centésimos); linhas somam entradas ${got.in} / saídas ${got.out}.`,
        { currency: cur, diff: Math.abs(want.in - got.in) + Math.abs(want.out - got.out) },
      );
    }
  }

  return { from, to, lang, rows, totals };
}
