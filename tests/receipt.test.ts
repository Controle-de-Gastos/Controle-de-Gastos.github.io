import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReceipt, mergeReceiptDrafts } from '../src/core/receipt';

const read = (name: string) => readFileSync(join(__dirname, 'fixtures', 'receipts', name), 'utf8');
const p = (name: string) => parseReceipt(read(name))!;

describe('parseReceipt', () => {
  it('compra no cartão: tela principal + tela "Valor gasto"', () => {
    const aero = mergeReceiptDrafts([p('card-aero-main.txt'), p('card-aero-detail.txt')]);
    expect(aero).toMatchObject({ type: 'card', merchantRaw: '40647-SBX AERO INTER LLEG', at: '2026-12-12T15:06', amount: -1621345, currency: 'CLP',
      clpOriginal: 1581800, clpFee: 39545, clpTotal: 1621345, perBrl: 171.88, brl: -9432 });
    expect(aero.lowConfidence).toEqual([]);   // "Para pagar" 16.213,44 não é erro: vale o Total
    const temu = mergeReceiptDrafts([p('card-temu-main.txt'), p('card-temu-detail.txt')]);
    expect(temu).toMatchObject({ brl: -24928, perBrl: 162.89 });
    expect(temu.lowConfidence).toEqual([]);   // 40.607,42/162,89 = 249,29 ≈ 249,28
    const uber = mergeReceiptDrafts([p('card-ubereats-detail.txt'), p('card-ubereats-main.txt')]);   // ordem não importa
    expect(uber).toMatchObject({ merchantRaw: 'UBER *EATS HELP.UBER.COM', at: '2026-12-10T21:09', amount: -1970255, clpOriginal: 1922200, clpFee: 48055, perBrl: 171.02, brl: -11520 });
    expect(uber.lowConfidence).toEqual([]);
  });

  it('dígito trocado pelo OCR: marcado, nada inventado', () => {
    const bad = parseReceipt(read('card-aero-detail.txt').replace('Total 16.213,45', 'Total 16.218,45'))!;
    expect(bad.lowConfidence).toContain('clpTotal');
    expect(bad.clpTotal).toBe(1621845);
    const badRate = parseReceipt(read('card-aero-detail.txt').replace('171,88', '181,88'))!;
    expect(badRate.lowConfidence).toContain('perBrl');
    const badFee = parseReceipt(read('card-aero-detail.txt').replace('395,45', '595,45'))!;
    expect(badFee.lowConfidence).toContain('clpFee');
  });

  it('conflito entre telas vira lowConfidence', () => {
    const detail = parseReceipt(read('card-aero-detail.txt').replace(/16\.213,45/g, '16.218,45').replace('395,45', '400,45'))!;
    const m = mergeReceiptDrafts([p('card-aero-main.txt'), detail]);
    expect(m.lowConfidence).toContain('clpTotal');
    expect(m.lowConfidence).toContain('amount');
    expect(m.amount).toBe(-1621345);   // a tela principal manda
  });

  it('estorno de cartão, recusa e PIX', () => {
    expect(parseReceipt(read('refund-usd.txt'))).toMatchObject({ type: 'cardRefund', amount: 3, currency: 'USD', at: '2026-10-28T09:18' });
    expect(p('refund-clp.txt')).toMatchObject({ type: 'cardRefund', amount: 449000, currency: 'CLP', at: '2026-10-28T09:03', merchantRaw: 'WEBPAY EPARIS MARKETPLACE' });
    expect(p('declined.txt')).toMatchObject({ type: 'cardDeclined', amount: -10393, currency: 'BRL', declineReason: 'Transação local não permitida', merchantRaw: 'DL*UberRides', at: '2026-11-02T17:15' });
    expect(p('pix-in.txt')).toMatchObject({ type: 'pixIn', amount: 180000, at: '2026-11-10T19:53', counterparty: 'PESSOA A' });
    expect(p('pix-out.txt')).toMatchObject({ type: 'pixOut', amount: -100, at: '2026-12-12T20:39', counterparty: 'PESSOA A' });
    expect(p('pix-return.txt')).toMatchObject({ type: 'pixReturn', amount: 1796, at: '2026-11-12T14:10' });
    expect(p('p2p.txt')).toMatchObject({ type: 'p2pOut', amount: -45670, counterparty: 'PESSOA B', at: '2026-12-08T14:39' });
    expect(p('bill.txt')).toMatchObject({ type: 'bill', amount: -8605, merchantRaw: 'DAS - SIMPLES NACIONAL' });
  });

  it('PDFs de comprovante (data dd/mm/aa, valor com ponto decimal)', () => {
    expect(p('pix-pdf-1.txt')).toMatchObject({ type: 'pixOut', amount: -100, currency: 'BRL', at: '2026-12-12T20:39', counterparty: 'TITULAR TESTE' });
    expect(p('pix-pdf-2.txt')).toMatchObject({ type: 'p2pOut', amount: -45670, currency: 'BRL', at: '2026-12-08T17:39', counterparty: 'PESSOA B' });
    const bill = p('pix-pdf-3.txt');
    expect(bill).toMatchObject({ type: 'bill', amount: -8605, currency: 'BRL', merchantRaw: 'DAS - SIMPLES NACIONA' });
    expect(bill.at).toBe('2026-12-08T00:00');
    expect(bill.lowConfidence).toContain('at');   // o PDF não traz hora
  });

  it('espanhol e meses em es', () => {
    const es = parseReceipt('TEMU.COM\n-40.607,42 CLP\n22 de noviembre de 2026 a las 8:28 PM\nEstado Completada\nTarjeta **** 0000\nNombre del comercio TEMU.COM')!;
    expect(es).toMatchObject({ type: 'card', at: '2026-11-22T20:28', merchantRaw: 'TEMU.COM' });
    const rej = parseReceipt('UBER\n-1.000,00 CLP\n2 de enero de 2026 a las 12:05 AM\nEstado Rechazada\nMotivo Fondos insuficientes')!;
    expect(rej).toMatchObject({ type: 'cardDeclined', at: '2026-01-02T00:05', declineReason: 'Fondos insuficientes' });
    const det = parseReceipt('Valor original 15.818,00 CLP\nProcesamiento internacional 395,45 CLP\nTotal 16.213,45 CLP\nTipo de cambio 1 BRL = 171,88 CLP\nPagado 94,32 BRL')!;
    expect(det).toMatchObject({ clpOriginal: 1581800, clpFee: 39545, clpTotal: 1621345, perBrl: 171.88, brl: -9432 });
  });

  it('texto sem relação devolve null', () => {
    expect(parseReceipt('lorem ipsum')).toBeNull();
    expect(parseReceipt('')).toBeNull();
  });
});
