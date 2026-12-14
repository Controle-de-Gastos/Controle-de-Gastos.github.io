import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { draftToTxn, parseVoice, type VoiceDraft } from '../src/core/voice';
import { parseReceipt, mergeReceiptDrafts, groupReceiptDrafts, cleanCounterparty, type ReceiptDraft } from '../src/core/receipt';
import type { KnownRate } from '../src/core/fx';
import type { Txn } from '../src/core/model';
import { buildEntry, initialForm, needsMarketRate, reviewFields, savedToast } from '../src/ui/entryForm';
import { nowInSaoPaulo } from '../src/ui/today';
import { createVault } from '../src/data/vault';
import { openDb } from '../src/data/db';
import { loadRates, saveEntry } from '../src/data/entries';

const read = (name: string) => readFileSync(join(__dirname, 'fixtures', 'receipts', name), 'utf8');
const receipt = (name: string) => parseReceipt(read(name))!;
const voice = (s: string) => parseVoice(s)!;
const NOW = '2026-12-13T10:00';
const known: KnownRate[] = [{ day: '2026-12-12', currency: 'CLP', perBrl: 171.88, source: 'receipt' }];
const aero = () => mergeReceiptDrafts([receipt('card-aero-main.txt'), receipt('card-aero-detail.txt')]);

describe('draftToTxn', () => {
  it('falado 18.000 CLP em 13/12 com a taxa de 12/12: estimativa com a taxa de 2,5%', () => {
    const { txn, rate } = draftToTxn(voice('gastei 18.000 CLP no uber'), NOW, known);
    expect(txn).toMatchObject({
      source: 'voice', kind: 'card', at: NOW, amount: -1800000, currency: 'CLP',
      brl: -10734, brlSource: 'estimate', rate: 171.88, rateSource: 'lastKnown', budgetClass: 'variable', status: 'approved',
      merchant: 'Uber', category: 'Transporte', linkedIds: [], flags: [],
    });
    expect(rate).toBeUndefined();
    expect(txn!.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('falado antes de 01/09/2026: sem taxa de 2,5% na estimativa (spec §9)', () => {
    const old: KnownRate[] = [{ day: '2026-08-19', currency: 'CLP', perBrl: 171.88, source: 'receipt' }];
    expect(draftToTxn(voice('18.000 CLP no uber'), '2026-08-20T10:00', old).txn).toMatchObject({ brl: -10472, brlSource: 'estimate' });
  });

  it('falado em reais e PIX: valor em BRL é o próprio valor', () => {
    const { txn } = draftToTxn(voice('gastei 18,50 reais no mercado'), NOW, []);
    expect(txn).toMatchObject({ kind: 'card', amount: -1850, currency: 'BRL', budgetClass: 'variable', merchant: 'Mercado' });
    expect(txn!.brl).toBeUndefined();
    expect(draftToTxn(voice('pix 50 reais pro joão'), NOW, []).txn).toMatchObject({ kind: 'pixOut', amount: -5000 });
  });

  it('falado em CLP sem nenhuma taxa: sem estimativa (nada inventado)', () => {
    const { txn } = draftToTxn(voice('18.000 CLP no uber'), NOW, []);
    expect(txn!.brl).toBeUndefined();
    expect(txn!.brlSource).toBeUndefined();
  });

  it('comprovante de 12/12: BRL exato e a taxa vira conhecida', () => {
    const { txn, rate } = draftToTxn(aero(), NOW, []);
    expect(txn).toMatchObject({
      source: 'receipt', kind: 'card', at: '2026-12-12T15:06', amount: -1621345, currency: 'CLP',
      brl: -9432, brlSource: 'exact', rate: 171.88, rateSource: 'receipt', budgetClass: 'variable', merchantRaw: '40647-SBX AERO INTER LLEG',
    });
    expect(rate).toEqual({ day: '2026-12-12', currency: 'CLP', perBrl: 171.88, source: 'receipt' });
  });

  it('comprovante recusado não vira gasto', () => {
    expect(draftToTxn(receipt('declined.txt'), NOW, [])).toEqual({ txn: null, notice: 'Compra recusada: não entra nos gastos.' });
  });

  it('tipos de comprovante → tipo e classe do lançamento', () => {
    expect(draftToTxn(receipt('pix-out.txt'), NOW, []).txn).toMatchObject({ kind: 'pixOut', amount: -100, currency: 'BRL', brl: -100, brlSource: 'exact', budgetClass: 'variable', merchant: 'PESSOA A' });
    expect(draftToTxn(receipt('pix-in.txt'), NOW, []).txn).toMatchObject({ kind: 'incomePix', amount: 180000, budgetClass: 'income' });
    expect(draftToTxn(receipt('pix-return.txt'), NOW, []).txn).toMatchObject({ kind: 'pixReturn', budgetClass: 'ignore' });
    expect(draftToTxn(receipt('refund-clp.txt'), NOW, known).txn).toMatchObject({ kind: 'cardReversal', amount: 449000, budgetClass: 'variable', brlSource: 'estimate' });
    expect(draftToTxn(receipt('bill.txt'), NOW, []).txn).toMatchObject({ kind: 'bill', amount: -8605, budgetClass: 'unclassified' });
    expect(draftToTxn(receipt('p2p.txt'), NOW, []).txn).toMatchObject({ kind: 'p2pOut', amount: -45670, budgetClass: 'variable' });
  });

  it('transferência AstroPay recebida: p2pIn, fora do orçamento', () => {
    const d = parseReceipt('PESSOA B\n+456,70 BRL\n8 de dezembro de 2026 às 2:39 PM\nDetalhes\nStatus Concluída\nDe PESSOA B\nTipo Transferência AstroPay')!;
    expect(d).toMatchObject({ type: 'p2pIn', amount: 45670, counterparty: 'PESSOA B' });
    expect(draftToTxn(d, NOW, []).txn).toMatchObject({ kind: 'p2pIn', amount: 45670, budgetClass: 'ignore' });
  });
});

describe('comprovantes: nome e agrupamento', () => {
  it('tira o CPF (mesmo mascarado) do começo do nome', () => {
    expect(cleanCounterparty('123.456.789-00 PESSOA A')).toBe('PESSOA A');
    expect(cleanCounterparty('***.456.789-** - PESSOA A')).toBe('PESSOA A');
    expect(cleanCounterparty('CPF ***.456.789-** PESSOA A')).toBe('PESSOA A');
    expect(cleanCounterparty('99 TAXIS')).toBe('99 TAXIS');
    const d = parseReceipt(read('pix-out.txt').replace('Enviado para PESSOA A', 'Enviado para ***.456.789-** PESSOA A'))!;
    expect(d.counterparty).toBe('PESSOA A');
  });

  it('várias telas: junta só as da mesma compra (mesmo total)', () => {
    const drafts = ['card-ubereats-detail.txt', 'card-aero-main.txt', 'pix-out.txt', 'card-ubereats-main.txt', 'card-aero-detail.txt'].map(receipt);
    const out = groupReceiptDrafts(drafts);
    expect(out).toHaveLength(3);
    expect(out.find((d) => d.merchantRaw === '40647-SBX AERO INTER LLEG')).toMatchObject({ amount: -1621345, brl: -9432, perBrl: 171.88 });
    expect(out.find((d) => d.merchantRaw?.startsWith('UBER'))).toMatchObject({ amount: -1970255, brl: -11520 });
    expect(out.find((d) => d.type === 'pixOut')).toMatchObject({ amount: -100 });
  });

  it('duas compras diferentes de mesmo valor não se juntam', () => {
    const main = receipt('card-aero-main.txt');
    expect(groupReceiptDrafts([main, { ...main, txId: 'outra-compra' }])).toHaveLength(2);
  });

  it('a mesma tela mandada duas vezes (mesmo número da transação) vira um registro só', () => {
    const out = groupReceiptDrafts(['card-aero-main.txt', 'card-aero-detail.txt', 'card-aero-main.txt'].map(receipt));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ amount: -1621345, brl: -9432, lowConfidence: [] });
  });

  it('OCR do PDF de PIX que perde a palavra "PIX" do tipo ainda é PIX enviado', () => {
    const d = parseReceipt(read('pix-pdf-1.txt').replace('Tipo de transação PIX', 'Tipo de transação'));
    expect(d).toMatchObject({ type: 'pixOut', amount: -100, currency: 'BRL' });
  });
});

describe('folha de confirmação', () => {
  it('valor ambíguo (falado) e campos de baixa confiança (comprovante) pedem conferência', () => {
    expect(reviewFields(voice('18 e 50 no mercado'))).toEqual(['value']);
    expect(reviewFields(voice('gastei 18,50 reais no mercado'))).toEqual([]);
    const bad = parseReceipt(read('card-aero-detail.txt').replace('171,88', '181,88'))!;
    expect(reviewFields(bad)).toEqual(expect.arrayContaining(['rate', 'brl']));
    expect(reviewFields(receipt('pix-pdf-3.txt'))).toContain('at');
    const noValue: ReceiptDraft = { type: 'card', lowConfidence: [] };
    expect(reviewFields(noValue)).toContain('value');
  });

  it('sem mudança: o lançamento sugerido, sem marca manual', () => {
    const d = voice('gastei 18.000 CLP no uber');
    const form = initialForm(d, NOW, known);
    expect(form).toMatchObject({ value: '18.000', currency: 'CLP', outgoing: true, name: 'Uber', at: NOW, exactBrl: '', rate: '' });
    const { txn } = buildEntry(d, form, known);
    expect(txn).toMatchObject({ amount: -1800000, brl: -10734, category: 'Transporte', budgetClass: 'variable' });
    expect(txn!.flags).not.toContain('manual');
  });

  it('categoria, classe ou valor trocados pelo usuário marcam "manual"', () => {
    const d = voice('gastei 18.000 CLP no uber');
    const form = initialForm(d, NOW, known);
    expect(buildEntry(d, { ...form, category: 'Lazer' }, known).txn).toMatchObject({ category: 'Lazer', flags: ['manual'] });
    expect(buildEntry(d, { ...form, budgetClass: 'ignore' }, known).txn).toMatchObject({ budgetClass: 'ignore', flags: ['manual'] });
    expect(buildEntry(d, { ...form, value: '20.000' }, known).txn).toMatchObject({ amount: -2000000, brl: -11927, flags: ['manual'] });
    // escolher de novo a própria sugestão não é correção
    expect(buildEntry(d, { ...form, category: 'Transporte', budgetClass: 'variable' }, known).txn!.flags).toEqual([]);
  });

  it('falado com "taxa do comprovante" e "valor exato em R$"', () => {
    const d = voice('gastei 18.000 CLP no uber');
    const form = initialForm(d, NOW, known);
    const withRate = buildEntry(d, { ...form, rate: '170' }, known);
    expect(withRate.txn).toMatchObject({ brl: -10853, brlSource: 'estimate', rate: 170, rateSource: 'receipt' });
    expect(withRate.rate).toEqual({ day: '2026-12-13', currency: 'CLP', perBrl: 170, source: 'receipt' });
    expect(buildEntry(d, { ...form, exactBrl: '107,50' }, known).txn).toMatchObject({ brl: -10750, brlSource: 'exact' });
  });

  it('comprovante: campos vêm preenchidos e a moeda troca em um toque', () => {
    const d = aero();
    const form = initialForm(d, NOW, []);
    expect(form).toMatchObject({ value: '16.213,45', currency: 'CLP', exactBrl: '94,32', rate: '171,88', at: '2026-12-12T15:06' });
    expect(buildEntry(d, form, []).txn).toMatchObject({ amount: -1621345, brl: -9432, brlSource: 'exact', flags: [] });
    const v = voice('uber 5200');
    const brl = buildEntry(v, { ...initialForm(v, NOW, known), currency: 'BRL' }, known).txn!;
    expect(brl).toMatchObject({ amount: -520000, currency: 'BRL', flags: ['manual'] });
    expect(brl.brl).toBeUndefined();
  });

  it('PDF de transferência vem como saída; virar para entrada dá p2pIn fora do orçamento', () => {
    const d = receipt('pix-pdf-2.txt');
    const form = initialForm(d, NOW, []);
    expect(form.outgoing).toBe(true);
    const { txn } = buildEntry(d, { ...form, outgoing: false }, []);
    expect(txn).toMatchObject({ kind: 'p2pIn', amount: 45670, budgetClass: 'ignore', flags: [] });
  });

  it('nome editado vira o estabelecimento', () => {
    const d = voice('gastei 18.000 CLP no uber');
    expect(buildEntry(d, { ...initialForm(d, NOW, known), name: 'Táxi' }, known).txn).toMatchObject({ merchant: 'Táxi', merchantRaw: 'uber' });
  });

  it('cotação de mercado só quando não há taxa de comprovante recente nem mercado do dia', () => {
    expect(needsMarketRate('2026-12-13', 'BRL', [])).toBe(false);
    expect(needsMarketRate('2026-12-13', 'CLP', [])).toBe(true);
    expect(needsMarketRate('2026-12-13', 'CLP', known)).toBe(false);
    expect(needsMarketRate('2026-12-25', 'CLP', known)).toBe(true);
    expect(needsMarketRate('2026-12-13', 'USD', known)).toBe(true);
    expect(needsMarketRate('2026-12-25', 'CLP', [...known, { day: '2026-12-25', currency: 'CLP', perBrl: 175, source: 'market' }])).toBe(false);
  });

  it('mensagem depois de salvar', () => {
    const t = { brl: -1850, currency: 'BRL', amount: -1850 } as Txn;
    expect(savedToast(t, { remaining: 48730, dailyAllowance: 2210 })).toBe('Registrado: R$ 18,50. Restam R$ 487,30 no ciclo, R$ 22,10 por dia.');
    expect(savedToast({ currency: 'BRL', amount: -1850 } as Txn, { remaining: 48730, dailyAllowance: 2210 })).toBe('Registrado: R$ 18,50. Restam R$ 487,30 no ciclo, R$ 22,10 por dia.');
    expect(savedToast({ currency: 'CLP', amount: -1800000 } as Txn, { remaining: -1200, dailyAllowance: 0 })).toBe('Registrado: 18.000 CLP. R$ 12,00 acima do ciclo.');
  });

  it('agora em São Paulo, no formato dos lançamentos', () => {
    expect(nowInSaoPaulo(new Date('2026-12-14T02:30:00Z'))).toBe('2026-12-13T23:30');
  });
});

describe('salvar', () => {
  let n = 0;
  async function freshDb() {
    const { key } = await createVault('123456');
    return openDb(key, `entry-test-${n++}`);
  }

  it('grava o falado; o comprovante da mesma compra une os dois e guarda a taxa', async () => {
    const db = await freshDb();
    const v = draftToTxn(voice('gastei 16.000 CLP no aeroporto'), '2026-12-12T15:10', known).txn!;
    const first = await saveEntry(db, [], v);
    expect(first.txns).toHaveLength(1);
    expect(await db.getAll<Txn>('txns')).toHaveLength(1);

    const { txn: r, rate } = draftToTxn(aero(), NOW, []);
    const second = await saveEntry(db, first.txns, r!, rate);
    expect(second.mergedInto).toBe(r!.id);
    const stored = await db.getAll<Txn>('txns');
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ id: r!.id, source: 'receipt', linkedIds: [v.id] });
    expect(await loadRates(db)).toEqual([{ day: '2026-12-12', currency: 'CLP', perBrl: 171.88, source: 'receipt' }]);

    // outra taxa do mesmo dia (USD) não apaga a de CLP; a mesma moeda e fonte é substituída
    await saveEntry(db, second.txns, draftToTxn(voice('3 dólares na loja'), NOW, []).txn!, { day: '2026-12-12', currency: 'USD', perBrl: 0.18, source: 'receipt' });
    await saveEntry(db, (await db.getAll<Txn>('txns')), draftToTxn(voice('1 dólar na loja'), NOW, []).txn!, { day: '2026-12-12', currency: 'CLP', perBrl: 172, source: 'receipt' });
    expect((await loadRates(db)).sort((a, b) => a.currency.localeCompare(b.currency))).toEqual([
      { day: '2026-12-12', currency: 'CLP', perBrl: 172, source: 'receipt' },
      { day: '2026-12-12', currency: 'USD', perBrl: 0.18, source: 'receipt' },
    ]);
    db.close();
  });
});

// tipos usados só para garantir a assinatura pública
const _sig: (d: VoiceDraft | ReceiptDraft, now: string, known: KnownRate[]) => { txn: Txn | null; rate?: KnownRate; notice?: string } = draftToTxn;
void _sig;
