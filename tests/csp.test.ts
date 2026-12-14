import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' https://cdn.jsdelivr.net https://*.currency-api.pages.dev; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";
// As duas únicas URLs do app: a cotação e a reserva (Global Constraints), como escritas em src/core/fx.ts.
const QUOTE_URLS = [
  'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@${day}/v1/currencies/brl.json',
  'https://${day}.currency-api.pages.dev/v1/currencies/brl.json',
];
const NETLOG = 'src/core/netlog.ts';

function allFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? allFiles(p) : [p];
  });
}
const rel = (p: string) => relative(ROOT, p).replace(/\\/g, '/');

/** Tira comentários // e /* *\/ sem mexer no que está dentro de strings ('…', "…", `…`). */
export function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') { out += n ?? ''; i += 2; continue; }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; i++; continue; }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; out += ' '; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    out += c;
    i++;
  }
  return out;
}

/** Problemas de rede num arquivo (já sem comentários). `isNetlog`: o único lugar onde `fetch` pode aparecer. */
export function networkProblems(code: string, isNetlog: boolean): string[] {
  const out: string[] = [];
  if (!isNetlog && /\bfetch\b/.test(code)) out.push('fetch');
  for (const api of ['XMLHttpRequest', 'WebSocket', 'sendBeacon', 'EventSource']) if (new RegExp(`\\b${api}\\b`).test(code)) out.push(api);
  if (/\bwss?:\/\//i.test(code)) out.push('ws://');
  for (const m of code.matchAll(/(?<![:\w])\/\/[\w-]+(\.[\w-]+)+/g)) out.push(`protocol-relative ${m[0]}`);
  for (const m of code.matchAll(/https?:\/\/[^\s'"`<>)]+/g)) if (!QUOTE_URLS.includes(m[0])) out.push(m[0]);
  return out;
}

describe('bloqueio de rede', () => {
  it('index.html tem exatamente uma meta CSP, igual à das Global Constraints', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
    const metas = [...html.matchAll(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"\s*\/?>/gi)];
    expect(metas).toHaveLength(1);
    expect(metas[0][1]).toBe(CSP);
  });

  it('index.html não carrega nada de outro domínio', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8').replace(CSP, '');
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/(?<![:\w])\/\/[\w-]+\./);
  });

  it('o detector pega aliases e outras APIs de rede e ignora comentários', () => {
    const check = (s: string, netlog = false) => networkProblems(stripComments(s), netlog);
    expect(check('const f = fetch; f(u)')).toContain('fetch');
    expect(check('run(window.fetch)')).toContain('fetch');
    expect(check('new XMLHttpRequest()')).toContain('XMLHttpRequest');
    expect(check("new WebSocket('wss://x.example')")).toEqual(expect.arrayContaining(['WebSocket', 'ws://']));
    expect(check('navigator.sendBeacon(u)')).toContain('sendBeacon');
    expect(check('new EventSource(u)')).toContain('EventSource');
    expect(check("img.src = '//evil.example/x.png'")).toEqual(['protocol-relative //evil.example']);
    expect(check("const u = 'https://evil.example'")).toEqual(['https://evil.example']);
    expect(check('// fetch(x) https://a.example\n/* new WebSocket() */ const a = 1;')).toEqual([]);
    expect(check('const s = "// não é comentário: fetch"')).toEqual(['fetch']);
    expect(check('return fetch(url);', true)).toEqual([]);
    expect(check('loggedFetch(u); fetchMarketRate(d); const fetchFn = 1;')).toEqual([]);
  });

  it('nenhum arquivo em src/ acessa a rede fora de netlog.ts nem cita URL além das duas da cotação', () => {
    const offenders: string[] = [];
    const urls = new Set<string>();
    for (const p of allFiles(join(ROOT, 'src'))) {
      const code = stripComments(readFileSync(p, 'utf8'));
      for (const prob of networkProblems(code, rel(p) === NETLOG)) offenders.push(`${rel(p)}: ${prob}`);
      for (const m of code.matchAll(/https?:\/\/[^\s'"`<>)]+/g)) urls.add(m[0]);
    }
    expect(offenders).toEqual([]);
    expect([...urls].sort()).toEqual([...QUOTE_URLS].sort()); // a varredura enxerga as URLs da cotação
    expect(stripComments(readFileSync(join(ROOT, NETLOG), 'utf8'))).toMatch(/\bfetch\s*\(/);
  });
});
