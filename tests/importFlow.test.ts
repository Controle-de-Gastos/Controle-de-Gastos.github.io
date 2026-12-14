import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import { readXlsx, type Cell } from '../src/core/xlsx';
import { dayOf } from '../src/core/dates';
import { defaultSettings, settingsForCycle } from '../src/core/settings';
import type { Rule } from '../src/core/rules';
import type { Suggestion } from '../src/core/recurring';
import type { Txn } from '../src/core/model';
import {
  answerSuggestion, importCycles, importSuggestions, mergeCoverage, pendingLists, resolveNotInStatement, runImport,
  type ImportState,
} from '../src/core/importFlow';
import { createVault } from '../src/data/vault';
import { openDb } from '../src/data/db';
import { loadImportState, saveImport } from '../src/data/imports';
import { questionText, summaryLine } from '../src/ui/importView';

// ---------- arquivos ----------
const fixture = (name: string) => ({ name, bytes: new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))) });

const EPOCH = Date.UTC(1899, 11, 30);
const serial = (at: string) => {
  const [d, t] = at.split('T');
  const [y, m, dd] = d.split('-').map(Number);
  const [h, mi] = t.split(':').map(Number);
  return (Date.UTC(y, m - 1, dd, h, mi) - EPOCH) / 86_400_000;
};
const br = (day: string) => day.split('-').reverse().join('/');
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Planilha mínima (inlineStr) com uma aba. */
function xlsx(rows: Cell[][], sheet = 'Movimentações'): Uint8Array {
  const cells = rows.map((r, i) => `<row r="${i + 1}">${r.map((c, j) => {
    const ref = `${String.fromCharCode(65 + j)}${i + 1}`;
    if (c === null || c === undefined) return '';
    return typeof c === 'number' ? `<c r="${ref}"><v>${c}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${esc(c)}</t></is></c>`;
  }).join('')}</row>`).join('');
  return zipSync({
    'xl/workbook.xml': strToU8(`<workbook><sheets><sheet name="${sheet}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${cells}</sheetData></worksheet>`),
  });
}

type Line = [at: string, tipo: string, detalhe: string, direcao: string, valor: number, moeda: string, status: string, ref: string];
const line = (at: string, tipo: string, detalhe: string, valor: number, ref: string, moeda = 'BRL', status = 'Aprovado'): Line =>
  [at, tipo, detalhe, valor < 0 ? 'Saída' : 'Entrada', valor, moeda, status, ref];

/** Extrato AstroPay sintético (anonimizado) com os totais calculados; `off` desloca os totais declarados (centésimos). */
function statement(from: string, to: string, lines: (Line | Cell[])[], off: Partial<Record<string, number>> = {}): Uint8Array {
  const rows: Cell[][] = [
    ['AstroPay'], ['Extrato de movimentações'], ['Titular', 'TITULAR TESTE'], ['Período', `${br(from)} – ${br(to)}`], [], [],
    ['Data e hora', 'Tipo', 'Detalhe', 'Direção', 'Valor', 'Moeda', 'Status', 'Referência'],
  ];
  const sums: Record<string, { in: number; out: number }> = {};
  for (const l of lines) {
    const r = typeof l[0] === 'string' && l[0].includes('T') ? [serial(l[0] as string), ...l.slice(1)] : l;
    rows.push(r as Cell[]);
    if (r[6] === 'Recusado') continue;
    const s = (sums[r[5] as string] ??= { in: 0, out: 0 });
    const minor = Math.round((r[4] as number) * 100);
    if (r[3] === 'Entrada') s.in += minor; else s.out += minor;
  }
  rows.push([], ['Totais por moeda']);
  for (const [cur, s] of Object.entries(sums)) {
    rows.push([null, null, `Total de entradas ${cur}`, null, (s.in + (off[cur] ?? 0)) / 100, cur]);
    rows.push([null, null, `Total de saídas ${cur}`, null, s.out / 100, cur]);
  }
  return xlsx(rows);
}

const lastDay = (ym: string) => { const [y, m] = ym.split('-').map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; };

/** Mês sintético: salário no dia 6, PIX de ~R$ 450 no dia 16 e uma compra numa loja sem categoria padrão. */
function month(ym: string, i: number) {
  const k = ym.replace('-', '');
  return {
    name: `extrato-${ym}.xlsx`,
    bytes: statement(`${ym}-01`, lastDay(ym), [
      line(`${ym}-06T09:00`, 'Transferência', 'Pix transfer', 1800, `S${k}`),
      line(`${ym}-16T10:00`, 'Transferência', 'Pix transfer', -(450 + i * 0.5), `A${k}`),
      line(`${ym}-20T18:30`, 'Compra no cartão', 'LOJA TESTE 12', -12.3, `L${k}`),
      line(`${ym}-21T18:30`, 'Compra no cartão', 'LOJA TESTE 12', -9.9, `M${k}`, 'BRL', 'Recusado'),
    ]),
  };
}

const SYNTH = ['2026-01', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-10'];
const elevenMonths = () => [
  ...SYNTH.map((ym, i) => month(ym, i)),
  fixture('statement-2026-02.xlsx'), fixture('statement-2026-09-es.xlsx'), fixture('statement-2026-11.xlsx'),
];
const empty = (): ImportState => ({ txns: [], rules: [], settings: defaultSettings(), coverage: [] });

let seq = 0;
const voiceTxn = (o: Partial<Txn>): Txn => ({
  id: `voz-${++seq}`, source: 'voice', kind: 'card', at: '2026-11-15T12:00', amount: -100, currency: 'BRL', brl: -100, brlSource: 'exact',
  budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved', ...o,
});

// ---------- runImport ----------
describe('runImport', () => {
  const all = runImport(elevenMonths(), empty());

  it('os 11 extratos de uma vez: todos entram e a cobertura fica contínua de 01/01 a 30/11', () => {
    expect(all.reports.every((r) => r.ok)).toBe(true);
    expect(all.reports.map((r) => r.file)).toEqual(elevenMonths().map((f) => f.name));
    expect(all.state.coverage).toEqual([{ from: '2026-01-01', to: '2026-11-30' }]);
    const nov = all.reports.find((r) => r.file === 'statement-2026-11.xlsx')!;
    expect(nov).toMatchObject({ ok: true, rows: 56, from: '2026-11-01', to: '2026-11-30' });
    expect(nov.summary!.duplicatesSkipped).toBe(0);
    expect(new Set(all.state.txns.map((t) => t.id)).size).toBe(all.state.txns.length);
  });

  it('um arquivo com TOTALS_MISMATCH no meio é rejeitado com a mensagem exata; os outros entram', () => {
    const bad = { name: 'extrato-2026-12.xlsx', bytes: statement('2026-12-01', '2026-12-31', [
      line('2026-12-06T09:00', 'Transferência', 'Pix transfer', 1800, 'S202612'),
      line('2026-12-08T09:00', 'Compra no cartão', 'LOJA TESTE 12', -50, 'L202612'),
    ], { BRL: 1234 }) };
    const files = elevenMonths();
    files.splice(5, 0, bad);
    const r = runImport(files, empty());
    expect(r.reports[5]).toEqual({
      file: 'extrato-2026-12.xlsx', ok: false,
      error: 'Os totais de BRL não batem com o extrato (diferença de R$ 12,34). Nada deste arquivo foi importado.',
    });
    expect(r.reports.filter((x) => x.ok)).toHaveLength(11);
    expect(r.state.txns.some((t) => t.id.endsWith('|S202612') || t.id.endsWith('|L202612'))).toBe(false);
    expect(r.state.coverage).toEqual([{ from: '2026-01-01', to: '2026-11-30' }]);
    expect(r.state.txns).toEqual(all.state.txns);
  });

  it('suggestions (com os ciclos reais) inclui groupCategory e newFixedBill', () => {
    const cat = all.suggestions.find((s) => s.type === 'groupCategory' && s.merchant === 'Loja Teste');
    expect(cat).toMatchObject({ type: 'groupCategory', category: 'Outros' });
    expect((cat as Extract<Suggestion, { type: 'groupCategory' }>).txnIds).toHaveLength(8); // a recusada não entra
    const bill = all.suggestions.find((s) => s.type === 'newFixedBill' && s.dueDay === 16) as Extract<Suggestion, { type: 'newFixedBill' }>;
    expect(bill).toMatchObject({ kind: 'pixOut' });
    expect(Math.abs(bill.amount - 45000)).toBeLessThan(500);
    expect(bill.txnIds.length).toBeGreaterThanOrEqual(6);
    // transferências não viram "categoria em grupo": o extrato não traz o destinatário
    expect(all.suggestions.some((s) => s.type === 'groupCategory' && /transfer|payment/i.test(s.merchant))).toBe(false);
  });

  it('ciclos de verdade: abrem no PIX igual ao salário entre os dias 4 e 12', () => {
    const cs = importCycles(all.state.txns, all.state.settings);
    expect(cs.find((c) => c.start.startsWith('2026-03'))!.start).toBe('2026-03-06');
    expect(cs.find((c) => c.start.startsWith('2026-11'))!.start).toBe('2026-11-10');
  });

  it('regras já aprendidas valem para as linhas importadas', () => {
    const rule: Rule = { id: 'r1', match: { merchant: 'Loja Teste' }, set: { category: 'Lazer' }, createdAt: '2026-12-01T10:00' };
    const r = runImport(elevenMonths(), { ...empty(), rules: [rule] });
    expect(r.state.txns.filter((t) => t.merchantRaw === 'LOJA TESTE 12').every((t) => t.category === 'Lazer')).toBe(true);
    expect(r.suggestions.some((s) => s.type === 'groupCategory' && s.merchant === 'Loja Teste')).toBe(false);
  });

  it('compras em CLP/USD do extrato ganham o BRL estimado pelas taxas conhecidas (spec §3.2)', () => {
    const known = [{ day: '2026-11-01', currency: 'CLP' as const, perBrl: 170, source: 'market' as const }, { day: '2026-11-01', currency: 'USD' as const, perBrl: 0.19, source: 'market' as const }];
    const r = runImport([fixture('statement-2026-11.xlsx')], empty(), known);
    const foreign = r.state.txns.filter((t) => t.source === 'statement' && t.currency !== 'BRL');
    expect(foreign.length).toBeGreaterThan(0);
    for (const t of foreign) {
      expect(t.brlSource).toBe('estimate');
      expect(Math.sign(t.brl!)).toBe(Math.sign(t.amount));
    }
  });

  it('é puro: não altera o estado recebido', () => {
    const st = { ...empty(), txns: [voiceTxn({})] };
    const copy = structuredClone(st);
    runImport([fixture('statement-2026-11.xlsx')], st);
    expect(st).toEqual(copy);
  });
});

describe('importar duas vezes ou meses sobrepostos (Review Focus 2)', () => {
  it('o mesmo lote outra vez não acrescenta nada e o estado fica igual', () => {
    const first = runImport(elevenMonths(), empty());
    const second = runImport(elevenMonths(), first.state);
    expect(second.reports.every((r) => r.ok && r.summary!.added === 0)).toBe(true);
    second.reports.forEach((r, i) => expect(r.summary!.duplicatesSkipped).toBe(first.reports[i].summary!.added));
    expect(second.state.txns).toEqual(first.state.txns);
    expect(second.state.coverage).toEqual(first.state.coverage);
  });

  it('o mesmo arquivo duas vezes no mesmo lote entra uma vez só', () => {
    const r = runImport([fixture('statement-2026-11.xlsx'), fixture('statement-2026-11.xlsx')], empty());
    expect(r.reports[1].summary).toMatchObject({ added: 0, duplicatesSkipped: r.reports[0].summary!.added });
    expect(r.state.txns).toHaveLength(r.reports[0].summary!.added);
  });

  it('out–nov e depois nov–dez: nenhuma linha duplicada e totais de novembro iguais aos do extrato', () => {
    // linhas reais (anonimizadas) de novembro, recortadas em duas metades que se sobrepõem no meio do mês
    const sheet = readXlsx(fixture('statement-2026-11.xlsx').bytes)[0].rows;
    const novLines = sheet.slice(7).filter((r) => typeof r[0] === 'number' && typeof r[7] === 'string');
    const novDay = (r: Cell[]) => {
      const ms = EPOCH + Math.floor((r[0] as number) * 86400 + 1e-4) * 1000;
      return new Date(ms).toISOString().slice(0, 10);
    };
    const firstHalf = novLines.filter((r) => novDay(r) <= '2026-11-20');
    const secondHalf = novLines.filter((r) => novDay(r) >= '2026-11-10');
    const octNov = { name: 'out-nov.xlsx', bytes: statement('2026-10-01', '2026-11-20', [
      line('2026-10-06T09:00', 'Transferência', 'Pix transfer', 1800, 'S202610'), ...firstHalf,
    ]) };
    const novDec = { name: 'nov-dez.xlsx', bytes: statement('2026-11-10', '2026-12-31', [
      ...secondHalf, line('2026-12-07T09:00', 'Transferência', 'Pix transfer', 1800, 'S202612'),
    ]) };
    const a = runImport([octNov], empty());
    const b = runImport([novDec], a.state);
    expect(b.reports[0].ok).toBe(true);
    expect(b.reports[0].summary!.duplicatesSkipped).toBeGreaterThan(0);
    expect(new Set(b.state.txns.map((t) => t.id)).size).toBe(b.state.txns.length);
    expect(b.state.coverage).toEqual([{ from: '2026-10-01', to: '2026-12-31' }]);

    const direct = runImport([fixture('statement-2026-11.xlsx')], empty());
    const novIds = (s: ImportState) => s.txns.filter((t) => dayOf(t.at).startsWith('2026-11')).map((t) => t.id).sort();
    expect(novIds(b.state)).toEqual(novIds(direct.state));
    const sum = (cur: string) => b.state.txns.filter((t) => dayOf(t.at).startsWith('2026-11') && t.currency === cur).reduce((s, t) => s + t.amount, 0);
    expect(sum('BRL')).toBe(202336 - 202123);
    expect(sum('CLP')).toBe(2817600 - 12323779);
  });
});

describe('mensagens claras por arquivo (Review Focus 1)', () => {
  const nov = () => readXlsx(fixture('statement-2026-11.xlsx').bytes)[0].rows.map((r) => [...r]);
  const one = (bytes: Uint8Array) => runImport([{ name: 'x.xlsx', bytes }], empty());

  it('arquivo que não é .xlsx', () => {
    const r = one(strToU8('isto não é uma planilha'));
    expect(r.reports[0]).toEqual({ file: 'x.xlsx', ok: false, error: 'Este arquivo não é uma planilha .xlsx. Nada deste arquivo foi importado.' });
    expect(r.state.txns).toEqual([]);
    expect(r.state.coverage).toEqual([]);
  });

  it('planilha que não é do AstroPay', () => {
    expect(one(xlsx([['Plan1', 'b']])).reports[0].error).toBe('Este arquivo não parece um extrato do AstroPay. Nada deste arquivo foi importado.');
  });

  it('cabeçalho não encontrado diz o que faltou', () => {
    const rows = nov();
    rows.splice(6, 1);
    const e = one(xlsx(rows)).reports[0].error!;
    expect(e).toMatch(/^Não reconheci o layout do extrato: linha de cabeçalho \(Data e hora \| Tipo/);
    expect(e).toMatch(/Nada deste arquivo foi importado\.$/);
  });

  it('rótulo desconhecido nomeia o rótulo e a linha', () => {
    const rows = nov();
    rows[8][1] = 'Tipo inventado';
    expect(one(xlsx(rows)).reports[0].error).toBe('Não reconheci o tipo "Tipo inventado" na linha 9 do extrato. Nada deste arquivo foi importado.');
  });

  it('sem totais', () => {
    const rows = nov().filter((r) => !/^Total|^Líquido/.test(String(r[2] ?? '')));
    expect(one(xlsx(rows)).reports[0].error).toBe('O extrato não traz os totais por moeda para conferir. Nada deste arquivo foi importado.');
  });

  it('totais de CLP: diferença em CLP', () => {
    const rows = nov();
    rows[8][4] = (rows[8][4] as number) - 10;
    expect(one(xlsx(rows)).reports[0].error).toBe('Os totais de CLP não batem com o extrato (diferença de 10 CLP). Nada deste arquivo foi importado.');
  });
});

describe('mergeCoverage', () => {
  it('junta intervalos que se tocam ou se sobrepõem e ordena', () => {
    expect(mergeCoverage([
      { from: '2026-03-01', to: '2026-03-31' }, { from: '2026-01-01', to: '2026-01-31' },
      { from: '2026-02-01', to: '2026-02-28' }, { from: '2026-03-15', to: '2026-04-10' }, { from: '2026-06-01', to: '2026-06-30' },
    ])).toEqual([{ from: '2026-01-01', to: '2026-04-10' }, { from: '2026-06-01', to: '2026-06-30' }]);
  });
});

// ---------- falado sem par / não registrado ----------
describe('listas da conciliação', () => {
  const lost = voiceTxn({ at: '2026-11-15T12:00', amount: -77777, brl: -77777, merchant: 'Feira' });
  const r = runImport([fixture('statement-2026-11.xlsx')], { ...empty(), txns: [lost] });

  it('"Falado mas não está no extrato" e "Não registrado durante o mês"', () => {
    const lists = pendingLists(r.state, r.reports);
    expect(lists.notInStatement.map((t) => t.id)).toEqual([lost.id]);
    expect(lists.notRegistered.length).toBe(r.reports[0].summary!.notRegistered.length);
    expect(lists.notRegistered.length).toBeGreaterThan(0);
  });

  it('manter dispensa o aviso; apagar remove o registro', () => {
    const kept = resolveNotInStatement(r.state, lost.id, 'keep');
    const t = kept.txns.find((x) => x.id === lost.id)!;
    expect(t.flags).not.toContain('notInStatement');
    expect(t.dismissedFlags).toContain('notInStatement');
    expect(pendingLists(kept, r.reports).notInStatement).toEqual([]);
    const gone = resolveNotInStatement(r.state, lost.id, 'delete');
    expect(gone.txns.some((x) => x.id === lost.id)).toBe(false);
    expect(gone.txns).toHaveLength(r.state.txns.length - 1);
  });
});

// ---------- confirmações em grupo ----------
describe('answerSuggestion', () => {
  const NOW = '2026-12-13T10:00';
  const base = runImport(elevenMonths(), empty());
  const cat = base.suggestions.find((s) => s.type === 'groupCategory' && s.merchant === 'Loja Teste') as Extract<Suggestion, { type: 'groupCategory' }>;
  const bill = base.suggestions.find((s) => s.type === 'newFixedBill' && s.dueDay === 16) as Extract<Suggestion, { type: 'newFixedBill' }>;

  it('categoria em grupo vira regra; as linhas mudam e ficam "manual"', () => {
    const st = answerSuggestion(base.state, cat, { type: 'category', category: 'Lazer' }, NOW);
    expect(st.rules).toEqual([{ id: expect.any(String), match: { merchant: 'Loja Teste' }, set: { category: 'Lazer' }, createdAt: NOW }]);
    for (const id of cat.txnIds) expect(st.txns.find((t) => t.id === id)).toMatchObject({ category: 'Lazer', flags: expect.arrayContaining(['manual']) });
    // a próxima importação já sai categorizada pela regra
    const next = runImport([{ name: 'dez.xlsx', bytes: statement('2026-12-01', '2026-12-31', [line('2026-12-20T10:00', 'Compra no cartão', 'LOJA TESTE 12', -5, 'L202612')]) }], st);
    expect(next.state.txns.find((t) => t.id.endsWith('|L202612'))!.category).toBe('Lazer');
  });

  it('"Agora não" não cria regra nem muda nada', () => {
    expect(answerSuggestion(base.state, cat, { type: 'later' }, NOW)).toBe(base.state);
  });

  it('conta fixa: vira FixedBill + regra (com kind); o agregado "fixas" diminui sem mudar o passado', () => {
    const st = answerSuggestion(base.state, bill, { type: 'fixedBill', name: 'Aluguel' }, NOW);
    const real = st.settings.bills.find((b) => b.name === 'Aluguel')!;
    expect(real).toMatchObject({ amount: bill.amount, dueDay: 16, payKind: 'pixOut', variable: false });
    expect(real.aggregate).toBeFalsy();
    const rule = st.rules.find((r) => r.set.fixedBillId === real.id)!;
    expect(rule.match.kind).toBe('pixOut');
    expect(rule.set.budgetClass).toBe('fixed');
    for (const id of bill.txnIds) {
      expect(st.txns.find((t) => t.id === id)).toMatchObject({ budgetClass: 'fixed', fixedBillId: real.id, flags: expect.arrayContaining(['manual']) });
    }
    const rest = st.settings.bills.filter((b) => b.aggregate);
    expect(rest.some((b) => b.name === 'Outras contas fixas (restante)' && b.amount === 77728 - bill.amount)).toBe(true);
    // ciclos antes da conta: total de fixas igual ao de antes; a partir dela: agregado menor + conta real = mesmo total
    const cs = importCycles(st.txns, st.settings);
    for (const c of cs) {
      expect(settingsForCycle(st.settings, c.start, st.txns).fixedTotal).toBe(settingsForCycle(base.state.settings, c.start, base.state.txns).fixedTotal);
    }
    // a pergunta não volta
    const again = runImport([], st);
    expect(again.suggestions.some((s) => s.type === 'newFixedBill' && s.dueDay === 16)).toBe(false);
  });

  it('não é conta fixa: vira regra de classe com kind', () => {
    const st = answerSuggestion(base.state, bill, { type: 'class', budgetClass: 'variable' }, NOW);
    expect(st.rules[0]).toMatchObject({ match: { kind: 'pixOut', dayAround: 16 }, set: { budgetClass: 'variable' } });
    expect(st.settings).toBe(base.state.settings);
    for (const id of bill.txnIds) expect(st.txns.find((t) => t.id === id)).toMatchObject({ budgetClass: 'variable', flags: expect.arrayContaining(['manual']) });
  });
});

describe('resposta "Variável" para de perguntar a conta fixa', () => {
  it('linhas novas do mesmo padrão (sem "manual", classificadas pela regra) não trazem a pergunta de volta', () => {
    const base = runImport(elevenMonths(), empty());
    const bill = base.suggestions.find((s) => s.type === 'newFixedBill' && s.dueDay === 16) as Extract<Suggestion, { type: 'newFixedBill' }>;
    const st = answerSuggestion(base.state, bill, { type: 'class', budgetClass: 'variable' }, '2026-12-13T10:00');
    // como as linhas que chegam depois: a regra as deixou 'variable', mas não são 'manual'
    const later: ImportState = { ...st, txns: st.txns.map((t) => (bill.txnIds.includes(t.id) ? { ...t, flags: t.flags.filter((f) => f !== 'manual') } : t)) };
    expect(importSuggestions(later).some((s) => s.type === 'newFixedBill' && s.dueDay === 16)).toBe(false);
  });
});

// ---------- textos da tela ----------
describe('textos da importação', () => {
  const summary = { added: 54, matched: 2, duplicatesSkipped: 0, notInStatement: [], notRegistered: [], feesClp: 300579, reversalsWithoutFee: ['x'] };
  const rep = { file: 'a.xlsx', ok: true, rows: 56, from: '2026-11-01', to: '2026-11-30', summary };

  it('resumo por arquivo', () => {
    const rates = [{ day: '2026-11-28', currency: 'CLP' as const, perBrl: 171.56, source: 'receipt' as const }];
    expect(summaryLine(rep, rates)).toBe('56 linhas, 54 novas, 2 conciliadas, ≈ R$ 17,52 em taxas, 1 estorno sem taxa');
    expect(summaryLine(rep, [])).toBe('56 linhas, 54 novas, 2 conciliadas, 3.006 CLP em taxas, 1 estorno sem taxa');
    expect(summaryLine({ ...rep, rows: 1, summary: { ...summary, added: 0, matched: 1, duplicatesSkipped: 1, feesClp: 0, reversalsWithoutFee: [] } }, []))
      .toBe('1 linha, 0 novas, 1 já importada, 1 conciliada');
  });

  it('perguntas em grupo', () => {
    expect(questionText({ type: 'newFixedBill', kind: 'pixOut', amount: 45210, dueDay: 16, txnIds: ['a', 'b', 'c', 'd', 'e', 'f'] }))
      .toBe('Estes 6 PIX de cerca de R$ 452 todo dia 16 são uma conta fixa?');
    expect(questionText({ type: 'newFixedBill', kind: 'p2pOut', amount: 120000, dueDay: 5, txnIds: ['a', 'b', 'c'] }))
      .toBe('Estas 3 transferências AstroPay de cerca de R$ 1.200 todo dia 5 são uma conta fixa?');
    expect(questionText({ type: 'groupCategory', merchant: 'Uber Eats', category: 'Delivery', txnIds: Array.from({ length: 14 }, (_, i) => `${i}`) }))
      .toBe('Uber Eats (14 compras) é Delivery?');
    expect(questionText({ type: 'groupCategory', merchant: 'Uber Eats', category: 'Delivery', txnIds: ['a', 'b'] }, 'Transporte'))
      .toBe('Uber Eats (2 compras) é Transporte?');
  });
});

// ---------- gravação ----------
describe('saveImport', () => {
  let n = 0;
  const freshDb = async () => openDb((await createVault('123456')).key, `import-test-${n++}`);

  it('grava tudo numa vez (txns, regras, ajustes, cobertura) e apaga o falado absorvido', async () => {
    const db = await freshDb();
    const v = voiceTxn({ kind: 'card', amount: -2448900, currency: 'CLP', brl: undefined, brlSource: undefined, at: '2026-11-27T22:00', category: 'Delivery' });
    await db.applyChanges({ txns: { put: [v] } });
    const before: ImportState = { ...empty(), txns: [v] };
    const r = runImport([fixture('statement-2026-11.xlsx')], before);
    expect(r.reports[0].summary!.matched).toBe(1);
    const after = answerSuggestion(r.state, { type: 'groupCategory', merchant: 'X', category: 'Outros', txnIds: [] }, { type: 'category', category: 'Outros' }, '2026-12-13T10:00');
    await saveImport(db, before, after);
    const stored = await db.getAll<Txn>('txns');
    expect(stored.map((t) => t.id).sort()).toEqual(after.txns.map((t) => t.id).sort());
    expect(stored.some((t) => t.id === v.id)).toBe(false);
    const loaded = await loadImportState(db);
    expect(loaded.coverage).toEqual([{ from: '2026-11-01', to: '2026-11-30' }]);
    expect(loaded.rules).toEqual(after.rules);
    db.close();
  });

  it('sem nada salvo: cobertura e regras vazias', async () => {
    const db = await freshDb();
    expect(await loadImportState(db)).toEqual({ rules: [], coverage: [] });
    db.close();
  });
});
