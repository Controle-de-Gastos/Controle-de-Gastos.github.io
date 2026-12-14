// Gera tests/fixtures/*.xlsx a partir dos extratos reais em amostras-privadas/ (fora do git).
// Troca o titular por "TITULAR TESTE", zera documentos/e-mails/telefones e confere que nenhum nome real sobrou.
// Uso: npx tsx scripts/anonymize-fixtures.ts
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { readXlsx } from '../src/core/xlsx';

const SRC = 'amostras-privadas';
const OUT = 'tests/fixtures';
const JOBS: [string, string][] = [
  ['AstroPay_movimentacoes_2026-11-01_2026-11-30.xlsx', 'statement-2026-11.xlsx'],
  ['AstroPay_movimentacoes_2026-02-01_2026-02-28.xlsx', 'statement-2026-02.xlsx'],
  ['AstroPay_movimientos_2026-09-01_2026-09-30.xlsx', 'statement-2026-09-es.xlsx'],
];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Nomes reais que aparecem na célula do titular (linhas 1-6, coluna B) e seus pedaços. */
export function holderNames(bytes: Uint8Array): string[] {
  const rows = readXlsx(bytes)[0].rows.slice(0, 6);
  const names: string[] = [];
  for (const r of rows) {
    if (typeof r[0] === 'string' && /^(titular)/i.test(r[0]) && typeof r[1] === 'string') names.push(r[1]);
  }
  return names;
}

function nameVariants(names: string[]): string[] {
  const v = new Set<string>();
  for (const n of names) {
    v.add(n);
    v.add(xmlEsc(n));
    for (const tok of n.split(/\s+/)) if (tok.length >= 3) v.add(tok);
  }
  return [...v].sort((a, b) => b.length - a.length);
}

const zeros = (s: string) => s.replace(/\d/g, '0');
function scrubIds(xml: string): string {
  return xml
    .replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, zeros) // CPF
    .replace(/\b\d{1,2}\.\d{3}\.\d{3}-[\dkK]\b/g, zeros) // RUT
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, (m) => zeros(m).replace(/[A-Za-z]/g, 'x')) // e-mail
    .replace(/\+\d[\d ()-]{8,}\d/g, zeros); // telefone
}

export function anonymize(bytes: Uint8Array): Uint8Array {
  const names = nameVariants(holderNames(bytes));
  const re = names.length ? new RegExp(names.map(esc).join('|'), 'gi') : null;
  const files = unzipSync(bytes);
  const out: Record<string, Uint8Array> = {};
  for (const [path, data] of Object.entries(files)) {
    if (!/\.(xml|rels)$/.test(path)) { out[path] = data; continue; }
    let xml = strFromU8(data);
    if (re) xml = xml.replace(re, 'TITULAR TESTE');
    xml = scrubIds(xml);
    if (path === 'docProps/core.xml') {
      xml = xml.replace(/(<(?:dc:creator|cp:lastModifiedBy)>)[^<]*(<\/)/g, '$1TITULAR TESTE$2');
    }
    out[path] = strToU8(xml);
  }
  return zipSync(out);
}

/** Falha se algum nome real, ou pedaço dele, sobrar em qualquer parte XML. */
export function assertClean(original: Uint8Array, anon: Uint8Array): void {
  const names = nameVariants(holderNames(original)).filter((n) => n.length >= 3);
  if (!names.length) throw new Error('nenhum titular encontrado no original; verificação impossível');
  for (const [path, data] of Object.entries(unzipSync(anon))) {
    const text = strFromU8(data).toLowerCase();
    for (const n of names) {
      if (text.includes(n.toLowerCase())) throw new Error(`nome real sobrou em ${path}`);
    }
  }
}

if (process.argv[1]?.endsWith('anonymize-fixtures.ts')) {
  for (const [src, dst] of JOBS) {
    const p = `${SRC}/${src}`;
    if (!existsSync(p)) throw new Error(`faltando ${p}`);
    const orig = new Uint8Array(readFileSync(p));
    const anon = anonymize(orig);
    assertClean(orig, anon);
    writeFileSync(`${OUT}/${dst}`, anon);
    console.log(`ok ${dst} (${anon.length} bytes)`);
  }
}
