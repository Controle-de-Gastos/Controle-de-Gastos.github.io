import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { draftToTxn, parseVoice } from '../src/core/voice';
import { parseReceipt, mergeReceiptDrafts, cleanCounterparty, type ReceiptDraft } from '../src/core/receipt';
import { findDuplicateReceipt } from '../src/core/reconcile';
import { learnRule, type Rule } from '../src/core/rules';
import type { KnownRate } from '../src/core/fx';
import type { Txn } from '../src/core/model';
import type { FixedBill } from '../src/core/settings';
import { buildEntry, canFlip, initialForm, isTransfer, reviewFields, reviewMessage, unreadNotice } from '../src/ui/entryForm';
import { createVault } from '../src/data/vault';
import { openDb } from '../src/data/db';
import { loadRates, saveEntry, saveRate } from '../src/data/entries';

const read = (name: string) => readFileSync(join(__dirname, 'fixtures', 'receipts', name), 'utf8');
const receipt = (name: string) => parseReceipt(read(name))!;
const voice = (s: string) => parseVoice(s)!;
const NOW = '2026-12-13T10:00';
const known: KnownRate[] = [{ day: '2026-12-12', currency: 'CLP', perBrl: 171.88, source: 'receipt' }];
const aero = () => mergeReceiptDrafts([receipt('card-aero-main.txt'), receipt('card-aero-detail.txt')]);
let n = 0;
async function freshDb() {
  const { key } = await createVault('123456');
  return openDb(key, `entry-fix-${n++}`);
}

describe('comprovante repetido (fix 2)', () => {
  it('o número da transação fica no lançamento', () => {
    expect(draftToTxn(aero(), NOW, []).txn!.txId).toBeTruthy();
  });

  it('mesmo número, ou mesmo horário + valor + moeda + tipo: é o mesmo comprovante', () => {
    const first = draftToTxn(aero(), NOW, []).txn!;
    const again = draftToTxn(aero(), NOW, []).txn!;
    expect(findDuplicateReceipt([first], again)?.id).toBe(first.id);
    const noId = { ...again, txId: undefined };
    expect(findDuplicateReceipt([{ ...first, txId: undefined }], noId)?.id).toBe(first.id);
    expect(findDuplicateReceipt([first], { ...noId, at: '2026-12-12T18:00' })).toBeUndefined();
    expect(findDuplicateReceipt([first], { ...noId, amount: noId.amount - 100 })).toBeUndefined();
    // a linha do extrato que absorveu o comprovante guarda o número
    const row: Txn = { ...first, id: 'Compra no cartão|1', source: 'statement', at: '2026-12-12T16:00', linkedIds: [first.id] };
    expect(findDuplicateReceipt([row], again)?.id).toBe(row.id);
    // falado não é comprovante repetido
    expect(findDuplicateReceipt([first], draftToTxn(voice('16.213 CLP no aeroporto'), '2026-12-12T15:06', known).txn!)).toBeUndefined();
  });

  it('salvar de novo o mesmo comprovante não grava nada', async () => {
    const db = await freshDb();
    const first = await saveEntry(db, [], draftToTxn(aero(), NOW, []).txn!);
    const again = await saveEntry(db, first.txns, draftToTxn(aero(), NOW, []).txn!);
    expect(again.duplicate).toBe(true);
    expect(again.txns).toBe(first.txns);
    expect(await db.getAll<Txn>('txns')).toHaveLength(1);
    db.close();
  });
});

describe('registro depois da importação (fix 3) e estimativa em R$ (fix 4) ao salvar', () => {
  it('com cobertura: o falado entra na linha do extrato; a taxa do comprovante reestima o que faltava', async () => {
    const db = await freshDb();
    const row: Txn = {
      id: 'Compra no cartão|77', source: 'statement', kind: 'card', at: '2026-12-12T12:00', amount: -1718800, currency: 'CLP',
      budgetClass: 'variable', linkedIds: [], flags: ['notRegistered'], status: 'approved', merchant: 'Loja',
    };
    const other: Txn = { ...row, id: 'Compra no cartão|78', amount: -343760, at: '2026-12-12T20:00', flags: [] };
    await db.applyChanges({ txns: { put: [row, other] } });
    const v = draftToTxn(voice('16.768 CLP na loja'), '2026-12-12T12:10', []).txn!;
    const coverage = [{ from: '2026-12-01', to: '2026-12-12' }];
    const res = await saveEntry(db, [row, other], v, { day: '2026-12-12', currency: 'CLP', perBrl: 171.88, source: 'receipt' }, { known: [], coverage });
    expect(res.mergedInto).toBe(row.id);
    const stored = await db.getAll<Txn>('txns');
    expect(stored).toHaveLength(2);
    expect(stored.find((t) => t.id === row.id)).toMatchObject({ linkedIds: [v.id], flags: [], brl: -10000, brlSource: 'estimate' });
    expect(stored.find((t) => t.id === other.id)).toMatchObject({ brl: -2000, brlSource: 'estimate', rateSource: 'receipt' });
    db.close();
  });
});

describe('taxas: ler e gravar sem perder nenhuma', () => {
  it('duas taxas do mesmo dia gravadas ao mesmo tempo ficam as duas', async () => {
    const db = await freshDb();
    await Promise.all([
      saveRate(db, { day: '2026-12-12', currency: 'CLP', perBrl: 170, source: 'market' }),
      saveRate(db, { day: '2026-12-12', currency: 'USD', perBrl: 0.18, source: 'market' }),
      saveEntry(db, [], draftToTxn(voice('3 dólares na loja'), NOW, []).txn!, { day: '2026-12-12', currency: 'CLP', perBrl: 171.88, source: 'receipt' }),
    ]);
    expect((await loadRates(db)).map((r) => `${r.currency}/${r.source}`).sort()).toEqual(['CLP/market', 'CLP/receipt', 'USD/market']);
    db.close();
  });
});

describe('folha: contas, conferência, valor completado e regras aprendidas', () => {
  const bills: FixedBill[] = [
    { id: 'b-das', name: 'DAS', amount: 8605, dueDay: 20, payKind: 'bill', variable: false, fromCycle: '2026-11-10' },
  ];

  it('conta paga por comprovante fica sem classe até ligar a uma conta fixa', () => {
    const d = receipt('bill.txt');
    const form = initialForm(d, NOW, []);
    expect(buildEntry(d, form, []).txn).toMatchObject({ kind: 'bill', budgetClass: 'unclassified' });
    const linked = buildEntry(d, { ...form, fixedBillId: 'b-das' }, [], { bills }).txn!;
    expect(linked).toMatchObject({ fixedBillId: 'b-das', budgetClass: 'fixed' });
    const unlinked = buildEntry(d, { ...form, fixedBillId: 'b-das' }, [], { bills: [] }).txn!;
    expect(unlinked.fixedBillId).toBeUndefined();
  });

  it('campo de baixa confiança sem lugar na folha: aviso que pede "Conferi"', () => {
    const d: ReceiptDraft = { ...receipt('pix-out.txt'), lowConfidence: ['txId'] };
    expect(reviewFields(d)).toEqual(['other']);
    const known2: ReceiptDraft = { ...receipt('pix-out.txt'), lowConfidence: ['amount', 'declineReason'] };
    expect(reviewFields(known2).sort()).toEqual(['other', 'value']);
  });

  it('completar o valor que não foi lido não é correção manual', () => {
    const d: ReceiptDraft = { type: 'card', merchantRaw: 'UBER', at: '2026-12-12T10:00', currency: 'BRL', lowConfidence: [] };
    const form = initialForm(d, NOW, []);
    expect(form.value).toBe('');
    expect(buildEntry(d, { ...form, value: '18,50' }, []).txn!.flags).not.toContain('manual');
  });

  it('valor do topo ilegível (OCR): campo vazio e destacado, R$ exato já lido; sem o valor não salva', () => {
    const d = receipt('iphone-card-aero-badgroup.txt');
    const form = initialForm(d, NOW, []);
    expect(form).toMatchObject({ value: '', currency: 'CLP', exactBrl: '94,32' });
    expect(reviewFields(d)).toContain('value');
    expect(Math.abs(buildEntry(d, form, []).txn!.amount)).toBe(0);   // a folha só libera "Salvar" com valor ≠ 0
    const typed = buildEntry(d, { ...form, value: '16.213,45' }, []).txn!;
    expect(typed).toMatchObject({ kind: 'card', amount: -1621345, currency: 'CLP', brl: -9432, brlSource: 'exact' });
    expect(typed.flags).not.toContain('manual');
  });

  it('a categoria vem das regras aprendidas; corrigir a categoria cria (ou troca) a regra', () => {
    const d = voice('gastei 18.000 CLP no uber');
    const rule: Rule = { id: 'r1', match: { merchant: 'Uber' }, set: { category: 'Viagem' }, createdAt: '2026-12-01T10:00' };
    const form = initialForm(d, NOW, known);
    const sug = buildEntry(d, form, known, { rules: [rule], now: NOW });
    expect(sug.txn).toMatchObject({ category: 'Viagem' });
    expect(sug.txn!.flags).not.toContain('manual');
    expect(sug.rule).toBeUndefined();

    const fixed = buildEntry(d, { ...form, category: 'Lazer' }, known, { rules: [rule], now: NOW });
    expect(fixed.txn).toMatchObject({ category: 'Lazer', flags: ['manual'] });
    expect(fixed.rule).toMatchObject({ match: { merchant: 'Uber' }, set: { category: 'Lazer' }, createdAt: NOW });
    // a correção de classe (só deste gasto) não vira regra
    expect(buildEntry(d, { ...form, budgetClass: 'ignore' }, known, { rules: [rule], now: NOW }).rule).toBeUndefined();
    // a regra nova substitui a antiga do mesmo estabelecimento
    const rules = learnRule([rule], fixed.rule!);
    expect(rules).toEqual([fixed.rule]);
  });

  it('salvar com correção de categoria grava a regra', async () => {
    const db = await freshDb();
    const d = voice('gastei 18.000 CLP no uber');
    const old: Rule = { id: 'r1', match: { merchant: 'Uber' }, set: { category: 'Viagem' }, createdAt: '2026-12-01T10:00' };
    await db.applyChanges({ rules: { put: [old] } });
    const b = buildEntry(d, { ...initialForm(d, NOW, known), category: 'Lazer' }, known, { rules: [old], now: NOW });
    const res = await saveEntry(db, [], b.txn!, undefined, { rules: [old], rule: b.rule });
    expect(res.rules).toEqual([b.rule]);
    expect(await db.getAll<Rule>('rules')).toEqual([b.rule]);
    db.close();
  });

  it('aviso dos arquivos não reconhecidos diz quais (pela posição), para tentar de novo', () => {
    expect(unreadNotice([1], 3)).toBe('Não li 1 de 3: o 2º.');
    expect(unreadNotice([1, 3], 5)).toBe('Não li 2 de 5: o 2º e o 4º.');
    expect(unreadNotice([4, 0, 2], 5)).toBe('Não li 3 de 5: o 1º, o 3º e o 5º.');
    expect(unreadNotice([], 3)).toBeNull();
  });

  it('CPF/CNPJ (mesmo parcial ou mascarado) sai de qualquer parte do nome', () => {
    expect(cleanCounterparty('PESSOA A - CPF ***.456.789-**')).toBe('PESSOA A');
    expect(cleanCounterparty('PESSOA A ***456789**')).toBe('PESSOA A');
    expect(cleanCounterparty('PESSOA A (123.456.789-00)')).toBe('PESSOA A');
    expect(cleanCounterparty('PESSOA •••.456.789-•• A')).toBe('PESSOA A');
    expect(cleanCounterparty('LOJA TESTE CNPJ 12.345.678/0001-90')).toBe('LOJA TESTE');
    expect(cleanCounterparty('PESSOA A 12345678900')).toBe('PESSOA A');
    expect(cleanCounterparty('99 TAXIS')).toBe('99 TAXIS');
    expect(cleanCounterparty('LOJA 123')).toBe('LOJA 123');
  });
});

describe('compra ou estorno no cartão (sinal perdido pelo OCR)', () => {
  const unsigned = () => parseReceipt(read('refund-clp.txt').replace('+4.490,00 CLP', '4.490,00 CLP'))!;

  it('o parser marca valor e direção quando o sinal sumiu e a tela não diz se é compra', () => {
    const d = unsigned();
    expect(d).toMatchObject({ type: 'card', amount: -449000 });
    expect(d.lowConfidence).toEqual(expect.arrayContaining(['amount', 'direction']));
    expect(reviewFields(d)).toEqual(['value']);
    expect(reviewMessage(d, reviewFields(d))).toMatch(/compra ou estorno/);
    // tela de compra normal: sem dúvida de direção
    expect(receipt('iphone-card-nosign.txt').lowConfidence).not.toContain('direction');
  });

  it('a folha deixa trocar compra ↔ estorno no cartão; "Para quem/De quem" só em transferências', () => {
    expect(canFlip(unsigned())).toBe(true);
    expect(canFlip(receipt('refund-clp.txt'))).toBe(true);
    expect(canFlip(receipt('bill.txt'))).toBe(false);
    expect(isTransfer(receipt('refund-clp.txt'))).toBe(false);
    expect(isTransfer(receipt('p2p.txt'))).toBe(true);
  });

  it('compra virada em estorno: valor e R$ positivos, tipo estorno, taxa do comprovante mantida', () => {
    const d: ReceiptDraft = { ...receipt('card-aero-main.txt'), perBrl: 171.88, lowConfidence: ['amount', 'direction'] };
    const form = initialForm(d, NOW, []);
    expect(form.outgoing).toBe(true);
    const out = buildEntry(d, form, []).txn!;
    expect(out).toMatchObject({ kind: 'card', amount: -1621345, brl: -9432, brlSource: 'exact', rate: 171.88, budgetClass: 'variable' });
    const back = buildEntry(d, { ...form, outgoing: false }, []).txn!;
    expect(back).toMatchObject({ kind: 'cardReversal', amount: 1621345, brl: 9432, brlSource: 'exact', rate: 171.88, budgetClass: 'variable' });
    // sem R$ exato: a estimativa segue o sinal do estorno
    const est = buildEntry(d, { ...form, outgoing: false, exactBrl: '' }, known).txn!;
    expect(est.amount).toBe(1621345);
    expect(est.brl).toBeGreaterThan(0);
  });

  it('estorno virado em compra', () => {
    const d = receipt('refund-clp.txt');
    const form = initialForm(d, NOW, known);
    expect(form.outgoing).toBe(false);
    expect(buildEntry(d, { ...form, outgoing: true }, known).txn).toMatchObject({ kind: 'card', amount: -449000 });
  });
});
