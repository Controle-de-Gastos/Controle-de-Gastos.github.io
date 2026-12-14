// Análise dos extratos AstroPay de 2026. Uso: npx tsx scripts/analyze-statements.ts <arquivos.xlsx...>
// Escreve docs/analise-extratos-2026.md. Não imprime nomes de pessoas: só tipo, valor, dia e referência.
// A seção "## Ajustes de regra" é escrita à mão e preservada entre execuções.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { basename } from 'node:path';
import { readXlsx } from '../src/core/xlsx';
import { excelSerialToLocal, dayOf, daysBetween } from '../src/core/dates';
import {
  DIRECTION_MAP, STATUS_MAP, TYPE_MAP, TOTAL_LABELS, detectLang, type CanonType, type CanonStatus,
} from '../src/core/statementLabels';

type Row = {
  file: string; month: string; local: string; day: string; type: CanonType; detail: string;
  dir: 'Entrada' | 'Saída'; value: number; cur: string; status: CanonStatus; ref: string; ms: number;
};

const files = process.argv.slice(2).filter((f) => f.endsWith('.xlsx')).sort();
if (!files.length) throw new Error('uso: analyze-statements.ts <arquivos.xlsx...>');

const rows: Row[] = [];
const totalsCheck: string[] = [];
for (const f of files) {
  const sheets = readXlsx(new Uint8Array(readFileSync(f)));
  const sh = sheets[0];
  const lang = detectLang(sh.rows[6] ?? []);
  if (!lang) throw new Error(`${basename(f)}: cabeçalho não reconhecido na linha 7`);
  const own: Row[] = [];
  const declared: Record<string, { in?: number; out?: number }> = {};
  for (const r of sh.rows.slice(7)) {
    if (typeof r[0] === 'number') {
      const type = TYPE_MAP[String(r[1])];
      const dir = DIRECTION_MAP[String(r[3])];
      const status = STATUS_MAP[String(r[6])];
      if (!type || !dir || !status) throw new Error(`${basename(f)}: rótulo desconhecido (${r[1]}/${r[3]}/${r[6]})`);
      const local = excelSerialToLocal(r[0]);
      own.push({
        file: basename(f), month: local.slice(0, 7), local, day: dayOf(local), type, detail: String(r[2] ?? '').replace(/\s+/g, ' ').trim(),
        dir, value: r[4] as number, cur: String(r[5]), status, ref: String(r[7]), ms: Date.parse(local + ':00Z'),
      });
    } else if (typeof r[2] === 'string') {
      for (const t of TOTAL_LABELS) {
        const m = t.re.exec(r[2]);
        if (m && t.kind !== 'net') (declared[m[1]] ??= {})[t.kind] = r[4] as number;
      }
    }
  }
  for (const [cur, d] of Object.entries(declared)) {
    const calc = (dir: string) => own.filter((x) => x.cur === cur && x.dir === dir && x.status !== 'Recusado' && !(x.status === 'Devolvido' && false))
      .reduce((s, x) => s + Math.round(x.value * 100), 0) / 100;
    totalsCheck.push(`${basename(f)} ${cur}: entradas ${calc('Entrada').toFixed(2)} vs ${d.in?.toFixed(2)}; saídas ${calc('Saída').toFixed(2)} vs ${d.out?.toFixed(2)}`
      + (Math.abs(calc('Entrada') - (d.in ?? 0)) < 0.005 && Math.abs(calc('Saída') - (d.out ?? 0)) < 0.005 ? ' OK' : ' DIVERGE'));
  }
  rows.push(...own);
}
rows.sort((a, b) => a.ms - b.ms);

const fmt = (n: number, d = 2) => n.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const money = (r: { value: number; cur: string }) => `${fmt(r.value)} ${r.cur}`;
const table = (head: string[], body: (string | number)[][]) =>
  [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...body.map((b) => `| ${b.join(' | ')} |`)].join('\n');
const isCard = (r: Row) => r.type === 'Compra no cartão';
const isRefund = (r: Row) => isCard(r) && r.dir === 'Entrada';
const isPurchase = (r: Row) => isCard(r) && r.dir === 'Saída';
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const dec = (cur: string) => (cur === 'CLP' ? 0 : 2);

const out: string[] = [];
const h = (t: string) => out.push('', t, '');
out.push('# Análise dos extratos AstroPay de 2026', '',
  `Gerado por \`scripts/analyze-statements.ts\` a partir de ${files.length} extratos (${rows[0].day} a ${rows[rows.length - 1].day}, ${rows.length} linhas).`,
  'Não há nomes de pessoas neste relatório: só tipo, valor, dia e referência. Rótulos em espanhol já normalizados para português.');

h('## 1. Conferência com os totais do extrato');
out.push('Soma das linhas não recusadas por moeda contra a linha "Total de entradas/saídas" do próprio arquivo.', '', ...totalsCheck.map((l) => `- ${l}`));

h('## 2. Tipo × Detalhe × Status');
{
  const m = new Map<string, number>();
  for (const r of rows) {
    const det = isCard(r) && !/^Card (reversal|refund)$/.test(r.detail) ? '(estabelecimento)' : r.detail;
    const k = [r.type, det, r.dir, r.status].join('|');
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  out.push(table(['Tipo', 'Detalhe', 'Direção', 'Status', 'Linhas'], [...m].sort().map(([k, v]) => [...k.split('|'), v])));
}

h('## 3. Compras no cartão: valor ÷ 1,025');
{
  // Só o CLP (0 casas) permite testar a taxa: base inteira × 1,025 com centavos truncados ou arredondados.
  // Em BRL/USD (2 casas) quase qualquer valor "cabe", então o teste não informa nada.
  const fits = (r: Row) => {
    const b = Math.round(-r.value / 1.025);
    const c = b * 1.025;
    return Math.abs(Math.floor(c * 100 + 1e-6) / 100 - -r.value) < 0.001 || Math.abs(Math.round(c * 100) / 100 - -r.value) < 0.001;
  };
  const purchases = rows.filter((r) => isPurchase(r) && r.status !== 'Recusado');
  const clp = purchases.filter((r) => r.cur === 'CLP');
  const byMonth = new Map<string, { fit: number; no: number }>();
  for (const r of clp) { const e = byMonth.get(r.month) ?? { fit: 0, no: 0 }; if (fits(r)) e.fit++; else e.no++; byMonth.set(r.month, e); }
  out.push(`Compras aprovadas: ${purchases.length} (CLP ${clp.length}, USD ${purchases.filter((r) => r.cur === 'USD').length}, BRL ${purchases.filter((r) => r.cur === 'BRL').length}).`, '');
  out.push('**CLP, por mês: valor = base inteira × 1,025 (taxa embutida) ou não**', '',
    table(['Mês', 'Com taxa embutida', 'Sem taxa embutida'], [...byMonth].sort().map(([k, v]) => [k, v.fit, v.no])), '');
  const lastNo = [...clp].reverse().find((r) => !fits(r));
  const firstFit = clp.find((r) => fits(r));
  out.push(`Última compra CLP **sem** taxa embutida: ${lastNo?.local ?? '-'} (ref ${lastNo?.ref ?? '-'}). Primeira **com** taxa embutida: ${firstFit?.local ?? '-'} (ref ${firstFit?.ref ?? '-'}).`, '');
  out.push(table(['Dia', 'Moeda', 'Valor extrato', 'Valor÷1,025', 'Taxa embutida?', 'Detalhe', 'Ref'],
    clp.map((r) => [r.day, r.cur, fmt(-r.value), fmt(-r.value / 1.025, 4), fits(r) ? 'sim' : '**NÃO**', r.detail, r.ref])));
  out.push('', '**USD:** (teste de divisibilidade não é informativo)', '',
    table(['Dia', 'Valor extrato', 'Detalhe', 'Ref'], purchases.filter((r) => r.cur === 'USD').map((r) => [r.day, fmt(-r.value, 2), r.detail, r.ref])));
  const brl = purchases.filter((r) => r.cur === 'BRL');
  out.push('', `**BRL** (compras de cartão em reais): ${brl.length} linhas em ${[...new Set(brl.map((r) => r.month))].join(', ') || '-'}.`, '',
    table(['Dia', 'Valor extrato (R$)', 'Detalhe', 'Ref'], brl.map((r) => [r.day, fmt(-r.value, 2), r.detail, r.ref])));
}

h('## 4. Estornos de compra e par provável');
{
  const refunds = rows.filter((r) => isRefund(r) && r.status !== 'Recusado');
  const body: (string | number)[][] = [];
  for (const rf of refunds) {
    const cands = rows.filter((p) => isPurchase(p) && p.cur === rf.cur && p.ms <= rf.ms && rf.ms - p.ms < 60 * 86400000);
    let best: Row | undefined; let bestScore = Infinity;
    for (const p of cands) {
      const pv = -p.value;
      const s = Math.min(Math.abs(rf.value - pv), Math.abs(rf.value - pv / 1.025));
      if (s < bestScore) { bestScore = s; best = p; }
    }
    let cls = 'sem par';
    let ratio = '';
    if (best) {
      const pv = -best.value; const rr = rf.value / pv; ratio = rr.toFixed(4);
      cls = Math.abs(rf.value - pv) < 0.011 ? 'integral (com taxa)'
        : Math.abs(rf.value - pv / 1.025) < Math.max(0.011, 0.0005 * pv) ? 'SEM TAXA (valor base)'
        : rf.value < pv ? 'parcial' : 'maior que a compra';
    }
    body.push([rf.local, rf.detail, money(rf), best ? `${best.day} ${fmt(-best.value)} ${best.cur} (${best.detail})` : '-', ratio, cls, rf.ref]);
  }
  out.push(table(['Estorno em', 'Detalhe', 'Valor', 'Compra provável', 'Razão', 'Classe', 'Ref'], body));
  out.push('', '**Estornos de transferência (status Devolvido) e a saída que anulam:**', '');
  const dv = rows.filter((r) => r.status === 'Devolvido' || r.type === 'Estorno de transferência');
  out.push(table(['Quando', 'Tipo', 'Valor', 'Saída de mesmo valor antes', 'Ref'], dv.map((r) => {
    const o = rows.filter((x) => x.dir === 'Saída' && x.cur === r.cur && Math.abs(x.value + r.value) < 0.005 && x.ms <= r.ms && x !== r).pop();
    return [r.local, r.type, money(r), o ? `${o.local} (${o.type}, ${o.status}, ref ${o.ref}, ${Math.round((r.ms - o.ms) / 60000)} min antes)` : '-', r.ref];
  })));
}

h('## 5. Recusas duplicadas no mesmo minuto');
{
  const m = new Map<string, Row[]>();
  for (const r of rows.filter((x) => x.status === 'Recusado')) {
    const k = `${r.local}|${r.cur}|${r.value}`; (m.get(k) ?? m.set(k, []).get(k)!).push(r);
  }
  const dups = [...m.values()].filter((g) => g.length > 1);
  const byMin = new Map<string, Row[]>();
  for (const r of rows.filter((x) => x.status === 'Recusado' && isCard(x))) (byMin.get(`${r.local}|${r.cur}`) ?? byMin.set(`${r.local}|${r.cur}`, []).get(`${r.local}|${r.cur}`)!).push(r);
  out.push(`Recusadas no total: ${rows.filter((r) => r.status === 'Recusado').length}. Grupos com mesmo minuto, moeda e valor: ${dups.length}.`, '');
  out.push(table(['Minuto', 'Valor', 'Linhas', 'Detalhes (normalizados)', 'Refs'],
    [...byMin.values()].filter((g) => g.length > 1).map((g) => [g[0].local, money(g[0]), g.length, g.map((x) => x.detail).join(' / '), g.map((x) => x.ref).join(', ')])));
  out.push('', 'Todas as recusas:', '', table(['Quando', 'Tipo', 'Detalhe', 'Valor', 'Ref'],
    rows.filter((r) => r.status === 'Recusado').map((r) => [r.local, r.type, isCard(r) ? r.detail : '', money(r), r.ref])));
}

h('## 6. Entradas ≥ R$ 1.500,00 (candidatas a salário)');
{
  const big = rows.filter((r) => r.dir === 'Entrada' && r.cur === 'BRL' && r.value >= 1500 && r.status !== 'Recusado');
  out.push(table(['Data', 'Tipo', 'Detalhe', 'Valor', 'Ref'], big.map((r) => [r.local, r.type, r.detail, fmt(r.value), r.ref])));
  out.push('', 'Todas as entradas por transferência (qualquer moeda; tipo, dia, valor):', '');
  out.push(table(['Data', 'Detalhe', 'Valor', 'Moeda', 'Ref'], rows.filter((r) => r.type === 'Transferência' && r.dir === 'Entrada' && r.status !== 'Recusado').map((r) => [r.local, r.detail, fmt(r.value), r.cur, r.ref])));
}

h('## 7. Saídas em BRL que se repetem (≥ 3 meses)');
{
  const outs = rows.filter((r) => r.cur === 'BRL' && r.dir === 'Saída' && r.status === 'Aprovado' && (r.type === 'Transferência' || r.type === 'Pagamento de contas'))
    .sort((a, b) => -a.value - -b.value);
  const clusters: { anchor: Row; items: Row[] }[] = [];
  for (const r of outs) {
    const c = clusters.find((k) => k.anchor.type === r.type && k.anchor.detail === r.detail
      && Math.abs(r.value / k.anchor.value - 1) <= 0.15 && Math.abs(Number(r.day.slice(8)) - Number(k.anchor.day.slice(8))) <= 5);
    if (c) c.items.push(r); else clusters.push({ anchor: r, items: [r] });
  }
  const rec = clusters.map((c) => ({ c, months: new Set(c.items.map((i) => i.month)).size })).filter((x) => x.months >= 3).sort((a, b) => b.months - a.months);
  out.push(table(['Tipo', 'Detalhe', 'Valor mediano (R$)', 'Faixa (R$)', 'Dia do mês (mediano)', 'Meses', 'Linhas', 'Refs'],
    rec.map(({ c, months }) => [c.anchor.type, c.anchor.detail, fmt(-median(c.items.map((i) => i.value))),
      `${fmt(-Math.max(...c.items.map((i) => i.value)))} a ${fmt(-Math.min(...c.items.map((i) => i.value)))}`,
      median(c.items.map((i) => Number(i.day.slice(8)))), months, c.items.length, c.items.map((i) => i.ref).join(', ')])));
}

h('## 8. Os 40 estabelecimentos mais frequentes');
{
  const m = new Map<string, { n: number; tot: Record<string, number> }>();
  for (const r of rows.filter((x) => isPurchase(x) && x.status === 'Aprovado')) {
    const e = m.get(r.detail) ?? { n: 0, tot: {} }; e.n++; e.tot[r.cur] = (e.tot[r.cur] ?? 0) + -r.value; m.set(r.detail, e);
  }
  out.push(table(['#', 'Detalhe', 'Compras', 'Total'], [...m].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, 40)
    .map(([k, v], i) => [i + 1, k, v.n, Object.entries(v.tot).map(([c, t]) => `${fmt(t)} ${c}`).join(' + ')])));
}

h('## 9. Câmbio × estornos em USD/CLP (hipótese do spec §3.1)');
{
  const cambios = rows.filter((r) => r.type === 'Câmbio');
  const foreign = rows.filter((r) => r.cur !== 'BRL' && r.status !== 'Recusado');
  const body: (string | number)[][] = [];
  for (const c of cambios) {
    const src = /^([A-Z]{3})/.exec(c.detail)?.[1] ?? '?';
    const prev = foreign.filter((x) => x.cur === src && x.ms <= c.ms).slice(-3);
    const lastRefund = [...prev].reverse().find(isRefund);
    const last = prev[prev.length - 1];
    const refDesc = lastRefund ? `${lastRefund.local} ${fmt(lastRefund.value)} ${src} (${Math.round((c.ms - lastRefund.ms) / 60000)} min antes)` : '-';
    const impliedRate = lastRefund ? (src === 'USD' ? `${(c.value / lastRefund.value).toFixed(4)} BRL/USD` : `${(lastRefund.value / c.value).toFixed(2)} CLP/BRL`) : '-';
    const anyOther = last ? `${last.local} ${last.type} ${last.dir} ${fmt(last.value)} ${src}` : '-';
    body.push([c.local, c.detail, fmt(c.value) + ' BRL', refDesc, impliedRate, anyOther, c.ref]);
  }
  out.push(table(['Câmbio em', 'Detalhe', 'Entrada', 'Estorno mais próximo antes', 'Taxa implícita', 'Última linha na moeda de origem antes', 'Ref'], body));
  out.push('', 'Movimentos em até 36 h de cada Câmbio (exceto Poupança), para ver o que mais acontece perto dele:', '');
  out.push(table(['Câmbio', 'Movimento', 'Tipo', 'Detalhe', 'Direção', 'Valor', 'Ref'], cambios.flatMap((c) =>
    rows.filter((x) => x !== c && x.type !== 'Poupança' && x.status !== 'Recusado' && Math.abs(x.ms - c.ms) < 36 * 3600000)
      .map((x) => [c.local, x.local, x.type, isCard(x) ? x.detail : x.detail.replace(/\s.*/, ''), x.dir, money(x), x.ref]))));
  out.push('', 'Cada estorno em USD/CLP e se houve Câmbio depois (mesma moeda, até 7 dias):', '');
  out.push(table(['Estorno em', 'Valor', 'Câmbio depois (BRL)', 'Atraso (min)', 'Taxa implícita'], foreign.filter(isRefund).map((r) => {
    const c = cambios.find((x) => x.detail.startsWith(r.cur) && x.ms >= r.ms && x.ms - r.ms < 7 * 86400000);
    return [r.local, money(r), c ? fmt(c.value) : 'nenhum', c ? Math.round((c.ms - r.ms) / 60000) : '-',
      c ? (r.cur === 'USD' ? `${(c.value / r.value).toFixed(4)} BRL/USD` : `${(r.value / c.value).toFixed(2)} CLP/BRL`) : '-'];
  })));
  out.push('', 'Saldo líquido por mês e moeda estrangeira (entradas + saídas não recusadas) para ver se o Câmbio zera o saldo:', '');
  const nm = new Map<string, number>();
  for (const r of foreign) { const k = `${r.month}|${r.cur}`; nm.set(k, (nm.get(k) ?? 0) + Math.round(r.value * 100)); }
  out.push(table(['Mês', 'Moeda', 'Líquido', 'Câmbios no mês'], [...nm].sort().map(([k, v]) => {
    const [mo, cur] = k.split('|'); return [mo, cur, fmt(v / 100), cambios.filter((c) => c.month === mo && c.detail.startsWith(cur)).map((c) => fmt(c.value)).join(', ') || '-'];
  })));
}

h('## 10. Compras em USD e taxa de 2,5%');
{
  const usd = rows.filter((r) => r.cur === 'USD' && isPurchase(r) && r.status === 'Aprovado');
  out.push(table(['Dia', 'Detalhe', 'Valor extrato (USD)', '÷1,025', 'Cents inteiros?', 'Ref'], usd.map((r) => {
    const b = -r.value / 1.025; return [r.day, r.detail, fmt(-r.value), fmt(b, 4), Math.abs(b * 100 - Math.round(b * 100)) < 0.01 ? 'sim' : 'não', r.ref];
  })));
  out.push('', 'Em USD (2 casas) a divisibilidade não prova taxa embutida; só um comprovante em USD permitiria confirmar. Não há comprovante em USD nas amostras.');
}

h('## 11. Card reversal × Card refund');
{
  const m = (d: string) => rows.filter((r) => isRefund(r) && r.detail === d && r.status !== 'Recusado');
  for (const d of ['Card reversal', 'Card refund']) {
    const g = m(d);
    out.push(`- **${d}**: ${g.length} linhas; moedas ${[...new Set(g.map((x) => x.cur))].join(', ') || '-'}; refs ${g.map((x) => x.ref).join(', ') || '-'}.`);
  }
  const ratio = (d: string) => m(d).map((rf) => {
    const p = rows.filter((x) => isPurchase(x) && x.cur === rf.cur && x.ms <= rf.ms).reduce<Row | undefined>((b, x) => {
      const s = Math.min(Math.abs(rf.value + x.value), Math.abs(rf.value + x.value / 1.025));
      return !b || s < Math.min(Math.abs(rf.value + b.value), Math.abs(rf.value + b.value / 1.025)) ? x : b; }, undefined);
    return p ? { lag: daysBetween(p.day, rf.day), r: rf.value / -p.value } : null;
  }).filter(Boolean) as { lag: number; r: number }[];
  for (const d of ['Card reversal', 'Card refund']) {
    const x = ratio(d);
    out.push(`- ${d}: atraso até a compra provável (dias) ${x.map((y) => y.lag).join(', ') || '-'}; razão estorno/compra ${x.map((y) => y.r.toFixed(4)).join(', ') || '-'}.`);
  }
}

h('## 12. Referências duplicadas entre arquivos');
{
  const m = new Map<string, Row[]>();
  for (const r of rows) (m.get(`${r.type}|${r.ref}`) ?? m.set(`${r.type}|${r.ref}`, []).get(`${r.type}|${r.ref}`)!).push(r);
  const d = [...m].filter(([, g]) => g.length > 1);
  out.push(d.length ? table(['Tipo|Ref', 'Linhas', 'Arquivos'], d.map(([k, g]) => [k, g.length, g.map((x) => x.file).join(', ')])) : 'Nenhuma: (tipo, referência) é único em todas as linhas.');
  const refOnly = new Map<string, Set<string>>();
  for (const r of rows) (refOnly.get(r.ref) ?? refOnly.set(r.ref, new Set()).get(r.ref)!).add(r.type);
  out.push('', `Mesma referência usada por tipos diferentes: ${[...refOnly].filter(([, s]) => s.size > 1).length} casos.`);
}

const path = 'docs/analise-extratos-2026.md';
let manual = '';
if (existsSync(path)) {
  const prev = readFileSync(path, 'utf8');
  const i = prev.indexOf('\n## Ajustes de regra');
  if (i >= 0) manual = prev.slice(i);
}
writeFileSync(path, out.join('\n') + '\n' + manual);
console.log(`escrito ${path}: ${rows.length} linhas de ${files.length} arquivos`);
