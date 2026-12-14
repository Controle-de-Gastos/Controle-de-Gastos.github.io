import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { readXlsx } from '../src/core/xlsx';
import { parseStatement } from '../src/core/statement';
import { classifyStatement } from '../src/core/classify';
import { detectNuances } from '../src/core/alerts';
import { parseReceipt, mergeReceiptDrafts } from '../src/core/receipt';
import { importStatement, attachEntry } from '../src/core/reconcile';
import type { Txn, Coverage, Currency } from '../src/core/model';

const load = (f: string) => readXlsx(new Uint8Array(readFileSync(new URL(`./fixtures/${f}`, import.meta.url))));
const novStatement = parseStatement(load('statement-2026-11.xlsx'));
const novTxns = detectNuances(classifyStatement(novStatement));
const nov: Coverage = { from: '2026-11-01', to: '2026-11-30' };
const dec: Coverage = { from: '2026-12-01', to: '2026-12-31' };
const jul: Coverage = { from: '2026-07-01', to: '2026-07-31' };

let seq = 0;
const base = (o: Partial<Txn>): Txn => ({
  id: `u${++seq}`, source: 'voice', kind: 'card', at: '2026-11-01T10:00', amount: -100, currency: 'BRL',
  budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved', ...o,
});
const voice = (amount: number, currency: Currency, at: string, category?: string, hint?: 'pix', extra: Partial<Txn> = {}): Txn =>
  base({ source: 'voice', kind: hint ? 'pixOut' : 'card', amount, currency, at, category, brl: currency === 'BRL' ? amount : undefined, brlSource: 'estimate', ...extra });
const receiptTxn = (o: { clpTotal: number; brl: number; at: string; kind?: Txn['kind'] }): Txn =>
  base({ source: 'receipt', kind: o.kind ?? 'card', amount: o.clpTotal, currency: 'CLP', at: o.at, brl: o.brl, brlSource: 'exact', rate: 171.88, rateSource: 'receipt' });
let ref = 9000;
const stmt = (o: Partial<Txn>): Txn => {
  const tipo = o.kind === 'pixOut' || o.kind === 'p2pOut' ? 'Transferência' : 'Compra no cartão';
  return base({ id: `${tipo}|${++ref}`, source: 'statement', ...o });
};
const card = (amount: number, at: string, currency: Currency = 'CLP', extra: Partial<Txn> = {}) => stmt({ kind: 'card', amount, currency, at, ...extra });
const pixOut = (amount: number, at: string) => stmt({ kind: 'pixOut', amount, currency: 'BRL', at, brl: amount, brlSource: 'exact', budgetClass: 'unclassified' });
const p2pOut = (amount: number, at: string) => stmt({ kind: 'p2pOut', amount, currency: 'BRL', at, brl: amount, brlSource: 'exact', budgetClass: 'unclassified' });

describe('casamento do registro falado', () => {
  it('falado 24.489 CLP casa com a compra de 25.101,22 do extrato (a linha do extrato vence)', () => {
    const r = importStatement([voice(-2448900, 'CLP', '2026-11-27T22:00', 'Delivery')], novTxns, nov);
    const m = r.txns.find((t) => t.id === 'Compra no cartão|76266015')!;
    expect(m.category).toBe('Delivery');
    expect(m.linkedIds.length).toBe(1);
    expect(r.txns.filter((t) => t.source === 'voice')).toHaveLength(0);
    expect(r.summary.matched).toBe(1);
  });

  it('falado em BRL contra PIX de mesmo valor', () => {
    expect(importStatement([voice(-4500, 'BRL', '2026-11-16T10:00', undefined, 'pix')], [pixOut(-4500, '2026-11-16T10:26')], nov).summary.matched).toBe(1);
  });

  it('falado PIX não casa com compra no cartão em BRL; falado comum casa com ela', () => {
    const c = card(-4500, '2026-11-16T10:20', 'BRL', { brl: -4500, brlSource: 'exact' });
    expect(importStatement([voice(-4500, 'BRL', '2026-11-16T10:00', undefined, 'pix')], [c], nov).summary.matched).toBe(0);
    expect(importStatement([voice(-4500, 'BRL', '2026-11-16T10:00')], [c], nov).summary.matched).toBe(1);
  });

  it('falado BRL sem saída BRL equivalente casa com compra em CLP pela taxa do registro (±5%)', () => {
    const c = card(-1621345, '2026-12-12T15:09');   // 16.213,45 CLP / 171,88 = R$ 94,33
    const ok = voice(-9300, 'BRL', '2026-12-12T15:00', 'Viagem', undefined, { rate: 171.88, rateSource: 'lastKnown' });
    const r = importStatement([ok], [c], dec);
    expect(r.summary.matched).toBe(1);
    expect(r.txns.find((t) => t.id === c.id)!.category).toBe('Viagem');
    const far = voice(-7000, 'BRL', '2026-12-12T15:00', undefined, undefined, { rate: 171.88 });
    expect(importStatement([far], [c], dec).summary.matched).toBe(0);
  });

  it('valor fora de ±2% ou dia fora de ±1 não casa', () => {
    const c = card(-2510122, '2026-11-27T20:00');
    expect(importStatement([voice(-2300000, 'CLP', '2026-11-27T22:00')], [c], nov).summary.matched).toBe(0);
    expect(importStatement([voice(-2448900, 'CLP', '2026-11-25T22:00')], [c], nov).summary.matched).toBe(0);
    expect(importStatement([voice(-2448900, 'CLP', '2026-11-26T23:50')], [c], nov).summary.matched).toBe(1);
  });

  it('desempate: valor mais próximo, depois horário', () => {
    const near = card(-2510000, '2026-11-27T10:00');
    const far = card(-2550000, '2026-11-27T22:00');
    const r = importStatement([voice(-2448900, 'CLP', '2026-11-27T22:00', 'Mercado')], [far, near], nov);
    expect(r.txns.find((t) => t.id === near.id)!.category).toBe('Mercado');
    expect(r.txns.find((t) => t.id === far.id)!.category).toBeUndefined();
  });
});

describe('casamento do comprovante', () => {
  it('casa por total com taxa e ±10 min, e grava o BRL exato', () => {
    const rc = importStatement([receiptTxn({ clpTotal: -1621345, brl: -9432, at: '2026-12-12T15:06' })], [card(-1621345, '2026-12-12T15:09')], dec);
    expect(rc.txns).toHaveLength(1);
    expect(rc.txns[0]).toMatchObject({ source: 'statement', brl: -9432, brlSource: 'exact', rate: 171.88, rateSource: 'receipt' });
  });

  it('comprovante real da Temu casa com a linha 75857742 do extrato de novembro', () => {
    const rt = importStatement([receiptTxn({ clpTotal: -4060742, brl: -24928, at: '2026-11-22T20:28' })], novTxns, nov);
    expect(rt.txns.find((t) => t.id === 'Compra no cartão|75857742')).toMatchObject({ brl: -24928, brlSource: 'exact' });
    expect(rt.summary.matched).toBe(1);
  });

  it('Temu a partir do texto das duas telas (fixtures)', () => {
    const read = (n: string) => parseReceipt(readFileSync(new URL(`./fixtures/receipts/${n}`, import.meta.url), 'utf8'))!;
    const d = mergeReceiptDrafts([read('card-temu-main.txt'), read('card-temu-detail.txt')]);
    const entry = base({ source: 'receipt', kind: 'card', at: d.at!, amount: d.clpTotal! * -1, currency: 'CLP', brl: d.brl, brlSource: 'exact', rate: d.perBrl });
    const r = importStatement([entry], novTxns, nov);
    expect(r.txns.find((t) => t.id === 'Compra no cartão|75857742')).toMatchObject({ brl: -24928, brlSource: 'exact' });
  });

  it('hora do Chile no inverno: 1 h de diferença ainda casa', () => {
    expect(importStatement([receiptTxn({ clpTotal: -500000, brl: -2900, at: '2026-07-10T12:05' })], [card(-500000, '2026-07-10T13:06')], jul).summary.matched).toBe(1);
  });

  it('PDF com ~3 h de diferença casa (mesmo tipo e valor); 3 h 20 não', () => {
    const e = (at: string) => base({ source: 'receipt', kind: 'p2pOut', amount: -45670, currency: 'BRL', at, brl: -45670, brlSource: 'exact' });
    expect(importStatement([e('2026-12-08T17:39')], [p2pOut(-45670, '2026-12-08T14:39')], dec).summary.matched).toBe(1);
    expect(importStatement([e('2026-12-08T18:00')], [p2pOut(-45670, '2026-12-08T14:39')], dec).summary.matched).toBe(0);
    expect(importStatement([e('2026-12-08T00:05')], [p2pOut(-45670, '2026-12-07T21:10')], dec).summary.matched).toBe(1);   // cruza a meia-noite
  });

  it('mesmo valor, outro tipo (PIX × AstroPay) não casa', () => {
    const e = base({ source: 'receipt', kind: 'pixOut', amount: -100, currency: 'BRL', at: '2026-12-12T20:39', brl: -100, brlSource: 'exact' });
    expect(importStatement([e], [p2pOut(-100, '2026-12-12T20:39')], dec).summary.matched).toBe(0);
    expect(importStatement([e], [pixOut(-100, '2026-12-12T20:39')], dec).summary.matched).toBe(1);
  });

  it('vários candidatos: o mais próximo no horário; uma linha nunca casa com dois registros', () => {
    const a = card(-500000, '2026-12-10T10:00');
    const b = card(-500000, '2026-12-10T11:30');
    const rec = (at: string) => receiptTxn({ clpTotal: -500000, brl: -2900, at });
    const r1 = importStatement([rec('2026-12-10T11:25')], [a, b], dec);
    expect(r1.txns.find((t) => t.id === b.id)!.brlSource).toBe('exact');
    expect(r1.txns.find((t) => t.id === a.id)!.brlSource).toBeUndefined();
    const only = card(-500000, '2026-12-10T10:00');
    const r2 = importStatement([rec('2026-12-10T10:01'), rec('2026-12-10T10:02')], [only], dec);
    expect(r2.summary.matched).toBe(1);
    expect(r2.txns.filter((t) => t.source === 'receipt')).toHaveLength(1);
    expect(r2.summary.notInStatement).toHaveLength(1);
  });

  it('só linhas do extrato são candidatas (registro × registro não casa)', () => {
    const cur = [voice(-500000, 'CLP', '2026-12-10T10:00')];
    const r = importStatement(cur, [receiptTxn({ clpTotal: -500000, brl: -2900, at: '2026-12-10T10:00' })], dec);
    expect(r.summary.matched).toBe(0);
  });
});

describe('pendências e resumo', () => {
  it('falado fora do intervalo coberto não vira pendência; dentro vira', () => {
    expect(importStatement([voice(-1000, 'BRL', '2026-12-05T12:00')], novTxns, nov).summary.notInStatement).toEqual([]);
    const inside = voice(-1000, 'BRL', '2026-11-05T12:00');
    const r = importStatement([inside], novTxns, nov);
    expect(r.summary.notInStatement).toEqual([inside.id]);
    expect(r.txns.find((t) => t.id === inside.id)!.flags).toContain('notInStatement');
  });

  it('folga de 1 dia nas bordas do intervalo', () => {
    const edge = voice(-1000, 'BRL', '2026-12-01T12:00');
    expect(importStatement([edge], novTxns, nov).summary.notInStatement).toEqual([edge.id]);
  });

  it('linhas de gasto novas sem registro são "não registradas"; as casadas não', () => {
    const a = card(-500000, '2026-11-10T10:00');
    const b = card(-300000, '2026-11-11T10:00');
    const r = importStatement([voice(-487800, 'CLP', '2026-11-10T11:00')], [a, b], nov);
    expect(r.summary.notRegistered).toEqual([b.id]);
    expect(r.txns.find((t) => t.id === b.id)!.flags).toContain('notRegistered');
    expect(r.txns.find((t) => t.id === a.id)!.flags).not.toContain('notRegistered');
  });

  it('taxas em CLP e estorno sem taxa (novembro)', () => {
    const r = importStatement([], novTxns, nov);
    const fees = novTxns.filter((t) => t.currency === 'CLP' && t.kind === 'card').reduce((s, t) => s + Math.abs(t.feeMinor ?? 0), 0);
    expect(r.summary.feesClp).toBe(fees);
    expect(r.summary.feesClp).toBeGreaterThan(0);
    expect(r.summary.reversalsWithoutFee).toEqual(novTxns.filter((t) => t.flags.includes('reversalWithoutFee')).map((t) => t.id));
    expect(r.summary.reversalsWithoutFee.length).toBeGreaterThan(0);
  });
});

describe('Review Focus 2: reimportar e sobrepor', () => {
  const sums = (txns: Txn[]) => {
    const out: Record<string, { in: number; out: number }> = {};
    for (const t of txns.filter((x) => x.source === 'statement')) {
      const s = (out[t.currency] ??= { in: 0, out: 0 });
      if (t.amount >= 0) s.in += t.amount; else s.out += t.amount;
    }
    return out;
  };

  it('importar o mesmo extrato duas vezes não duplica nada', () => {
    const once = importStatement([], novTxns, nov).txns;
    const twice = importStatement(once, novTxns, nov);
    expect(twice.summary).toMatchObject({ added: 0, duplicatesSkipped: novTxns.length });
    expect(twice.txns).toHaveLength(once.length);
    expect(new Set(twice.txns.map((t) => t.id)).size).toBe(twice.txns.length);
    expect(sums(twice.txns)).toEqual(sums(once));
  });

  it('o primeiro import soma exatamente os totais do extrato', () => {
    const r = importStatement([], novTxns, nov);
    expect(r.summary.added).toBe(novTxns.length);
    const s = sums(r.txns);
    for (const cur of ['BRL', 'CLP'] as const) {
      expect(s[cur].in).toBe(novStatement.totals[cur]!.in);
      expect(s[cur].out).toBe(-Math.abs(novStatement.totals[cur]!.out));
    }
  });

  it('meses sobrepostos (out–nov, depois nov–dez): sem duplicata e totais iguais ao conjunto', () => {
    const mk = (id: number, at: string, amount: number) => card(amount, at, 'CLP', { id: `Compra no cartão|ov${id}` });
    const rows = [mk(1, '2026-10-05T10:00', -100000), mk(2, '2026-10-28T10:00', -200000), mk(3, '2026-11-03T10:00', -300000),
      mk(4, '2026-11-20T10:00', -400000), mk(5, '2026-12-02T10:00', -500000)];
    const first = importStatement([], rows.slice(0, 4), { from: '2026-10-01', to: '2026-11-30' });
    const second = importStatement(first.txns, rows.slice(2), { from: '2026-11-01', to: '2026-12-31' });
    expect(second.summary).toMatchObject({ added: 1, duplicatesSkipped: 2 });
    expect(second.txns).toHaveLength(5);
    expect(sums(second.txns).CLP.out).toBe(-1500000);
    expect(sums(second.txns)).toEqual(sums(importStatement([], rows, { from: '2026-10-01', to: '2026-12-31' }).txns));
  });

  it('o mesmo id repetido dentro do mesmo extrato conta uma vez', () => {
    const c = card(-1000, '2026-11-02T10:00');
    const r = importStatement([], [c, { ...c }], nov);
    expect(r.summary).toMatchObject({ added: 1, duplicatesSkipped: 1 });
  });
});

describe('attachEntry (falado + comprovante)', () => {
  it('une o comprovante ao falado: o comprovante sobrevive e herda a categoria', () => {
    const v = voice(-1560000, 'CLP', '2026-12-12T15:30', 'Viagem');
    const rc = receiptTxn({ clpTotal: -1621345, brl: -9432, at: '2026-12-12T15:06' });
    const r = attachEntry([v], rc);
    expect(r.mergedInto).toBe(rc.id);
    expect(r.txns).toHaveLength(1);
    expect(r.txns[0]).toMatchObject({ id: rc.id, category: 'Viagem', brl: -9432, brlSource: 'exact' });
    expect(r.txns[0].linkedIds).toEqual([v.id]);
  });

  it('o falado que chega depois do comprovante também é absorvido', () => {
    const rc = receiptTxn({ clpTotal: -1621345, brl: -9432, at: '2026-12-12T15:06' });
    const v = voice(-1560000, 'CLP', '2026-12-12T15:30', 'Viagem');
    const r = attachEntry([rc], v);
    expect(r.mergedInto).toBe(rc.id);
    expect(r.txns).toHaveLength(1);
    expect(r.txns[0]).toMatchObject({ id: rc.id, source: 'receipt', category: 'Viagem' });
  });

  it('sem par: só acrescenta', () => {
    const v = voice(-1000, 'BRL', '2026-12-12T15:30');
    const r = attachEntry([v], voice(-9000, 'BRL', '2026-12-12T15:30'));
    expect(r.mergedInto).toBeUndefined();
    expect(r.txns).toHaveLength(2);
    const r2 = attachEntry([v], voice(-1000, 'BRL', '2026-12-12T16:00'));   // falado × falado não une
    expect(r2.txns).toHaveLength(2);
  });
});

describe('dado derivado, edições do usuário e flags dispensadas', () => {
  const rev = (amount: number, at: string) => stmt({ kind: 'cardReversal', amount, currency: 'CLP', at });
  const byId = (txns: Txn[], id: string) => txns.find((t) => t.id === id)!;
  const sorted = (txns: Txn[]) => [...txns].sort((a, b) => a.id.localeCompare(b.id));
  const cov = { from: '2026-11-01', to: '2026-12-31' };

  it('a pendência "falado mas não está no extrato" de novembro sobrevive à importação de dezembro', () => {
    const v = voice(-1000, 'BRL', '2026-11-05T12:00');
    const r1 = importStatement([v], novTxns, nov);
    expect(r1.txns.find((t) => t.id === v.id)!.flags).toContain('notInStatement');
    const r2 = importStatement(r1.txns, [card(-100000, '2026-12-03T10:00')], dec);
    expect(r2.txns.find((t) => t.id === v.id)!.flags).toContain('notInStatement');
    expect(r2.summary.notInStatement).toEqual([]);
  });

  it('dezembro antes de novembro: o estorno acaba ligado à compra, sem unmatchedReversal', () => {
    const p = card(-100000, '2026-11-20T10:00');
    const r = rev(100000, '2026-12-02T10:00');
    const first = importStatement([], [r], dec);
    expect(byId(first.txns, r.id).flags).toContain('unmatchedReversal');
    const second = importStatement(first.txns, [p], nov);
    expect(byId(second.txns, r.id).linkedIds).toEqual([p.id]);
    expect(byId(second.txns, r.id).flags).not.toContain('unmatchedReversal');
    expect(byId(second.txns, p.id).linkedIds).toEqual([r.id]);
  });

  it('estorno sem taxa é sinalizado e a flag some se o par deixa de existir como tal', () => {
    const p = card(-102500, '2026-11-20T10:00');
    const r = rev(100000, '2026-11-25T10:00');
    const res = importStatement([], [p, r], nov);
    expect(res.summary.reversalsWithoutFee).toEqual([p.id]);
    expect(byId(res.txns, p.id).flags).toContain('reversalWithoutFee');
  });

  it('reimportar os mesmos arquivos (em qualquer ordem) dá exatamente o mesmo estado', () => {
    const once = importStatement([], novTxns, nov).txns;
    const twice = importStatement(once, novTxns, nov).txns;
    expect(twice).toEqual(once);
    const p = card(-102500, '2026-11-20T10:00');
    const r = rev(100000, '2026-12-02T10:00');
    const a = importStatement(importStatement([], [p], nov).txns, [r], dec).txns;
    const b = importStatement(importStatement([], [r], dec).txns, [p], nov).txns;
    expect(sorted(a)).toEqual(sorted(b));
    expect(importStatement(a, [p, r], cov).txns).toEqual(a);
  });

  it('uma compra igual entre a original e o estorno não duplica o vínculo', () => {
    const p1 = card(-500000, '2026-11-10T10:00');
    const p2 = card(-500000, '2026-11-12T10:00');
    const r = rev(500000, '2026-11-14T10:00');
    let s = importStatement([], [p1, p2, r], nov).txns;
    for (let i = 0; i < 2; i++) s = importStatement(s, [p1, p2, r, card(-1000, '2026-11-15T10:00')], nov).txns;
    expect(byId(s, r.id).linkedIds).toHaveLength(1);
    const linked = s.filter((t) => t.linkedIds.includes(r.id));
    expect(linked).toHaveLength(1);
  });

  it('linha editada pelo usuário (manual) mantém classe e categoria e sobrevive à reimportação', () => {
    const edited = card(-102500, '2026-11-10T10:00', 'CLP', { flags: ['manual'], category: 'Lazer', budgetClass: 'ignore' });
    const first = importStatement([], [edited], nov).txns;
    const second = importStatement(first, [edited, card(-3000, '2026-11-11T10:00')], nov).txns;
    expect(byId(second, edited.id)).toMatchObject({ category: 'Lazer', budgetClass: 'ignore' });
    expect(byId(second, edited.id)).toEqual(byId(first, edited.id));
  });

  it('PIX devolvido (com o par) fica fora do orçamento mesmo se a saída foi classificada à mão; o falado não casa com ela', () => {
    const out = stmt({ kind: 'pixOut', amount: -5000, currency: 'BRL', at: '2026-11-10T10:00', budgetClass: 'fixed', brl: -5000, brlSource: 'exact', flags: ['manual'] });
    const back = stmt({ id: 'Estorno de transferência|b1', kind: 'pixReturn', amount: 5000, currency: 'BRL', at: '2026-11-10T11:00', budgetClass: 'ignore' });
    const res = importStatement([voice(-5000, 'BRL', '2026-11-10T10:05', 'Mercado', 'pix')], [out, back], nov);
    expect(byId(res.txns, out.id)).toMatchObject({ budgetClass: 'ignore' }); // o dinheiro voltou: o par vence a classe manual
    expect(byId(res.txns, back.id)).toMatchObject({ budgetClass: 'ignore' });
    expect(byId(res.txns, out.id).category).toBeUndefined();
    // reimportar não muda nada
    expect(importStatement(res.txns, [out, back], nov).txns).toEqual(res.txns);
    expect(byId(res.txns, out.id).linkedIds).toContain(back.id);
  });

  it('PIX devolvido sem a devolução volta a ser classificável quando o vínculo é recalculado', () => {
    const out = pixOut(-5000, '2026-11-10T10:00');
    const back = stmt({ id: 'Estorno de transferência|b2', kind: 'pixReturn', amount: 5000, currency: 'BRL', at: '2026-11-10T11:00', budgetClass: 'ignore' });
    const res = importStatement([], [out, back], nov);
    expect(byId(res.txns, out.id).budgetClass).toBe('ignore');
    expect(importStatement(res.txns, [], nov).txns).toEqual(res.txns);
  });

  it('flag dispensada nunca volta nem aparece como nova no resumo', () => {
    const p = card(-102500, '2026-11-20T10:00', 'CLP', { dismissedFlags: ['reversalWithoutFee'] });
    const r = rev(100000, '2026-11-25T10:00');
    const res = importStatement([], [p, r], nov);
    expect(byId(res.txns, p.id).flags).not.toContain('reversalWithoutFee');
    expect(res.summary.reversalsWithoutFee).toEqual([]);
    const again = importStatement(res.txns, [], nov);
    expect(byId(again.txns, p.id).flags).not.toContain('reversalWithoutFee');
    const nr = card(-3000, '2026-11-12T10:00', 'CLP', { dismissedFlags: ['notRegistered'] });
    expect(importStatement([], [nr], nov).summary.notRegistered).toEqual([]);
    const v = voice(-1000, 'BRL', '2026-11-05T12:00', undefined, undefined, { dismissedFlags: ['notInStatement'] });
    expect(importStatement([v], [], nov).summary.notInStatement).toEqual([]);
  });
});

describe('bordas do casamento', () => {
  it('exatamente 3 h 10 min casa; 3 h 11 não', () => {
    const e = (at: string) => base({ source: 'receipt', kind: 'p2pOut', amount: -100, currency: 'BRL', at, brl: -100, brlSource: 'exact' });
    expect(importStatement([e('2026-12-08T17:10')], [p2pOut(-100, '2026-12-08T14:00')], dec).summary.matched).toBe(1);
    expect(importStatement([e('2026-12-08T17:11')], [p2pOut(-100, '2026-12-08T14:00')], dec).summary.matched).toBe(0);
  });

  it('dois falados disputando a mesma linha: só um casa, o outro fica pendente', () => {
    const row = card(-2510122, '2026-11-27T20:00');
    const exact = voice(-2448900, 'CLP', '2026-11-27T21:00', 'A');
    const looser = voice(-2400000, 'CLP', '2026-11-27T20:00', 'B');
    const r = importStatement([looser, exact], [row], nov);
    expect(r.summary.matched).toBe(1);
    expect(r.txns.find((t) => t.id === row.id)!.category).toBe('A');
    expect(r.summary.notInStatement).toEqual([looser.id]);
  });
});

describe('escolhas do registro sobrevivem à importação (fix 1)', () => {
  const byId = (txns: Txn[], id: string) => txns.find((t) => t.id === id)!;

  it('PIX falado confirmado como Variável continua variável depois de importar o extrato', () => {
    const v = voice(-5000, 'BRL', '2026-11-10T10:05', 'Mercado', 'pix');
    const out = pixOut(-5000, '2026-11-10T10:00');
    const res = importStatement([v], [out], nov);
    expect(byId(res.txns, out.id)).toMatchObject({ budgetClass: 'variable', category: 'Mercado', linkedIds: [v.id] });
    expect(byId(res.txns, out.id).flags).not.toContain('manual');
  });

  it('compra no cartão marcada "Fora do orçamento" (manual) continua fora, com a categoria escolhida', () => {
    const v = voice(-1000, 'BRL', '2026-11-12T10:05', undefined, undefined, { budgetClass: 'ignore', flags: ['manual'] });
    const row = card(-1000, '2026-11-12T10:00', 'BRL', { brl: -1000, brlSource: 'exact', category: 'Mercado' });
    const res = importStatement([v], [row], nov);
    const got = byId(res.txns, row.id);
    expect(got).toMatchObject({ budgetClass: 'ignore', linkedIds: [v.id] });
    expect(got.flags).toContain('manual');
    expect(got.category).toBeUndefined();   // a escolha "sem categoria" também é do usuário
    // reimportar não desfaz
    expect(byId(importStatement(res.txns, [row], nov).txns, row.id)).toMatchObject({ budgetClass: 'ignore' });
  });

  it('linha já classificada (não "unclassified") não herda a classe de um registro não manual', () => {
    const v = voice(-1000, 'BRL', '2026-11-12T10:05', 'Lazer', undefined, { budgetClass: 'savings' });
    const row = card(-1000, '2026-11-12T10:00', 'BRL', { brl: -1000, brlSource: 'exact' });
    expect(byId(importStatement([v], [row], nov).txns, row.id).budgetClass).toBe('variable');
  });
});

describe('attachEntry com linha do extrato já importada (fix 3)', () => {
  const cov: Coverage[] = [{ from: '2026-11-01', to: '2026-11-30' }];

  it('falado registrado depois da importação une com a linha do extrato (não conta duas vezes)', () => {
    const row = card(-2510122, '2026-11-27T22:10', 'CLP', { merchant: 'Rappi' });
    const v = voice(-2448900, 'CLP', '2026-11-27T22:00', 'Delivery', undefined, { budgetClass: 'ignore', flags: ['manual'] });
    const r = attachEntry([row], v, cov);
    expect(r.mergedInto).toBe(row.id);
    expect(r.txns).toHaveLength(1);
    expect(r.txns[0]).toMatchObject({ id: row.id, source: 'statement', category: 'Delivery', budgetClass: 'ignore', linkedIds: [v.id] });
  });

  it('comprovante depois da importação: a linha ganha o BRL exato e tira o "não registrado"', () => {
    const row = card(-1621345, '2026-11-12T16:00', 'CLP', { flags: ['notRegistered', 'oddFee'] });
    const rc = receiptTxn({ clpTotal: -1621345, brl: -9432, at: '2026-11-12T15:06' });
    const r = attachEntry([row], rc, cov);
    expect(r.mergedInto).toBe(row.id);
    expect(r.txns[0]).toMatchObject({ brl: -9432, brlSource: 'exact', rate: 171.88, rateSource: 'receipt', flags: [] });
  });

  it('fora da cobertura dos extratos, ou sem cobertura, não procura no extrato', () => {
    const row = card(-1000, '2026-12-05T10:00', 'BRL', { brl: -1000, brlSource: 'exact' });
    const v = voice(-1000, 'BRL', '2026-12-05T10:05');
    expect(attachEntry([row], v, cov).txns).toHaveLength(2);
    expect(attachEntry([row], v).txns).toHaveLength(2);
  });
});

describe('attachEntry: linha do extrato já ligada a outro registro (fix round 2)', () => {
  const cov: Coverage[] = [{ from: '2026-11-01', to: '2026-11-30' }];

  it('segundo café de mesmo valor não some dentro da linha do primeiro', () => {
    const first = voice(-800, 'BRL', '2026-11-12T09:00', 'Café');
    const row = card(-800, '2026-11-12T09:05', 'BRL', { brl: -800, brlSource: 'exact' });
    const merged = attachEntry([row], first, cov).txns;
    expect(merged).toHaveLength(1);
    const second = voice(-800, 'BRL', '2026-11-12T16:00', 'Café');
    const r = attachEntry(merged, second, cov);
    expect(r.mergedInto).toBeUndefined();
    expect(r.txns).toHaveLength(2);
  });

  it('linha ligada só aceita o comprovante com o mesmo número da transação', () => {
    const row = card(-1621345, '2026-11-12T16:00', 'CLP', { linkedIds: ['outro'], txId: 'T-1' });
    const other = { ...receiptTxn({ clpTotal: -1621345, brl: -9432, at: '2026-11-12T15:06' }), txId: 'T-2' };
    expect(attachEntry([row], other, cov).mergedInto).toBeUndefined();
    const same = { ...receiptTxn({ clpTotal: -1621345, brl: -9432, at: '2026-11-12T15:06' }), txId: 'T-1' };
    expect(attachEntry([row], same, cov).mergedInto).toBe(row.id);
  });
});
