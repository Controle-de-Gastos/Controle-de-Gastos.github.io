import { unzipSync, strFromU8 } from 'fflate';

export type Cell = string | number | null;
export type Sheet = { name: string; rows: Cell[][] };

const decodeEntities = (s: string) =>
  s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** Junta todos os <t> de um trecho (rich text tem vários <r><t>). */
function textOf(xml: string): string {
  let out = '';
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t\s*\/>/g)) out += decodeEntities(m[1] ?? '');
  return out;
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return m ? decodeEntities(m[1]) : undefined;
}

function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  return [...xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>|<si\s*\/>/g)].map((m) => textOf(m[1] ?? ''));
}

function parseSheet(xml: string, shared: string[]): Cell[][] {
  const rows: Cell[][] = [];
  let nextRow = 0;
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rAttr = attr(rm[1], 'r');
    const rowIdx = rAttr ? parseInt(rAttr, 10) - 1 : nextRow;
    nextRow = rowIdx + 1;
    const cells: Cell[] = [];
    let nextCol = 0;
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cm[1], 'r');
      const colLetters = ref ? /^[A-Z]+/.exec(ref)?.[0] : undefined;
      const col = colLetters ? colIndex(colLetters) : nextCol;
      nextCol = col + 1;
      const t = attr(cm[1], 't');
      const body = cm[2] ?? '';
      let value: Cell = null;
      if (t === 'inlineStr') {
        value = textOf(body);
      } else {
        const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1];
        if (v !== undefined && v !== '') {
          if (t === 's') value = shared[parseInt(v, 10)] ?? null;
          else if (t === 'str' || t === 'e') value = decodeEntities(v);
          else if (t === 'b') value = v === '1' ? 1 : 0;
          else {
            const num = Number(v);
            value = Number.isFinite(num) ? num : decodeEntities(v);
          }
        }
      }
      while (cells.length < col) cells.push(null);
      cells[col] = value;
    }
    while (rows.length < rowIdx) rows.push([]);
    rows[rowIdx] = cells;
  }
  return rows;
}

function resolveTarget(target: string): string {
  const t = target.replace(/^\//, '');
  return t.startsWith('xl/') ? t : `xl/${t}`;
}

/** Lê todas as abas de um .xlsx. Linhas/colunas 0-based; vazio = null. */
export function readXlsx(bytes: Uint8Array): Sheet[] {
  const files = unzipSync(bytes);
  const get = (path: string) => (files[path] ? strFromU8(files[path]) : undefined);

  const workbook = get('xl/workbook.xml');
  if (!workbook) throw new Error('Arquivo não é um .xlsx válido (xl/workbook.xml ausente).');
  const rels = get('xl/_rels/workbook.xml.rels') ?? '';
  const relTarget = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], 'Id');
    const target = attr(m[0], 'Target');
    if (id && target) relTarget.set(id, resolveTarget(target));
  }
  const shared = parseSharedStrings(get('xl/sharedStrings.xml'));

  const sheets: Sheet[] = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], 'name');
    const rid = attr(m[0], 'r:id');
    const path = rid ? relTarget.get(rid) : undefined;
    const xml = path ? get(path) : undefined;
    if (name === undefined || !xml) throw new Error(`Aba "${name ?? '?'}" não encontrada no arquivo.`);
    sheets.push({ name, rows: parseSheet(xml, shared) });
  }
  return sheets;
}
