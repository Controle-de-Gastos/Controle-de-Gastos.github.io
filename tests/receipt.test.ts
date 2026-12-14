import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReceipt, mergeReceiptDrafts, groupReceiptDrafts, isTxId } from '../src/core/receipt';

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

describe('comprovantes reais do iPhone (update 1)', () => {
  it('tela do cartão sem o sinal de menos: é gasto, com o R$ da linha "Valor gasto"', () => {
    expect(p('iphone-card-nosign.txt')).toMatchObject({ type: 'card', amount: -1437972, currency: 'CLP', brl: -8427, at: '2026-12-08T14:57', merchantRaw: 'UBER *EATS HELP.UBER.COM' });
    expect(p('iphone-card-refeel.txt')).toMatchObject({ type: 'card', amount: -153750, currency: 'CLP', brl: -900, at: '2026-12-08T15:44' });
    expect(p('iphone-card-pagoya.txt')).toMatchObject({ type: 'card', amount: -512500, currency: 'CLP', brl: -2981 });
  });

  it('R$ sem sinal segue o valor do topo', () => {
    expect(p('iphone-card-ubereats-unsigned-brl.txt')).toMatchObject({ type: 'card', amount: -1970255, currency: 'CLP', brl: -11520 });
  });

  it('valor do topo ilegível: rascunho sem valor, marcado para conferir, com o R$ lido', () => {
    const d = p('iphone-card-aero-badgroup.txt');
    expect(d).toMatchObject({ type: 'card', currency: 'CLP', brl: -9432, merchantRaw: '40647-SBX AERO INTER LLEG' });
    expect(d.amount).toBeUndefined();
    expect(d.lowConfidence).toContain('amount');
  });

  it('valor sem sinal fora da tela de compra (sem "Valor gasto" nem estorno): gasto, mas marcado', () => {
    const d = parseReceipt(read('refund-clp.txt').replace('+4.490,00 CLP', '4.490,00 CLP'))!;
    expect(d).toMatchObject({ type: 'card', amount: -449000 });
    expect(d.lowConfidence).toContain('amount');
    const est = parseReceipt(read('refund-clp.txt').replace('+4.490,00 CLP', '4.490,00 CLP').replace('Detalhes gerais', 'Detalhes gerais\nTipo Reembolso de compra'))!;
    expect(est).toMatchObject({ type: 'cardRefund', amount: 449000 });
  });

  it('PDF de PIX lido em colunas (rótulos e depois valores)', () => {
    expect(p('pix-pdf-columns-a.txt')).toMatchObject({ type: 'pixOut', amount: -17873, currency: 'BRL', at: '2026-12-08T14:35', counterparty: 'FACULDADE EXEMPLO LTDA', txId: 'E00000000000000000000000aaaaaaaa' });
    expect(p('pix-pdf-columns-b.txt')).toMatchObject({ type: 'pixOut', amount: -38214, currency: 'BRL', at: '2026-12-08T14:38', counterparty: 'BANCO DIGITAL SA', txId: 'E00000000000000000000000bbbbbbbb' });
  });

  it('PDF de transferência AstroPay lido em colunas', () => {
    const d = p('p2p-pdf-columns.txt');
    expect(d).toMatchObject({ type: 'p2pOut', amount: -45670, currency: 'BRL', at: '2026-12-08T17:39', counterparty: 'PESSOA B', txId: '0000000a0a0000c0000hbf000a00aa0fa' });
  });

  it('colunas desencontradas (o OCR perdeu uma linha): sem nome inventado, marcado', () => {
    const text = read('pix-pdf-columns-a.txt').replace('BANCO EXEMPLO (BRASIL) S.A.\n', '');
    const d = parseReceipt(text)!;
    expect(d).toMatchObject({ type: 'pixOut', amount: -17873, txId: 'E00000000000000000000000aaaaaaaa' });
    expect(d.counterparty).toBeUndefined();
    expect(d.lowConfidence).toContain('counterparty');
  });

  it('PDF de pagamento de conta em espanhol', () => {
    const d = p('bill-pdf-es.txt');
    expect(d).toMatchObject({ type: 'bill', amount: -20987, currency: 'BRL', merchantRaw: 'BANCO EXEMPLO S.A', at: '2026-12-09T00:00', txId: '00000000-0000-4e10-85f4-000000000000' });
    expect(d.lowConfidence).toContain('at');
  });

  it('rótulo nunca vira número da transação, nome ou estabelecimento', () => {
    expect(parseReceipt('Comprovante de pagamento\n08/12/26 - 14:35 hs\nBRL 1.00\nPagador\nRecebedor\nInstituição\nTipo de transação PIX\nId da transação\nAstroPay')).toMatchObject({ type: 'pixOut' });
    const d = parseReceipt('Comprovante de pagamento\n08/12/26 - 14:35 hs\nBRL 1.00\nPagador\nRecebedor\nInstituição\nTipo de transação PIX\nId da transação\nAstroPay')!;
    expect(d.txId).toBeUndefined();
    expect(d.counterparty).toBeUndefined();
    const short = parseReceipt(read('pix-out.txt').replace(/ID de identificação .*/, 'ID de identificação 1234'))!;
    expect(short.txId).toBeUndefined();
    const words = parseReceipt(read('pix-out.txt').replace(/ID de identificação .*/, 'ID de identificação Concluída'))!;
    expect(words.txId).toBeUndefined();
  });
});

describe('groupReceiptDrafts com os arquivos do iPhone', () => {
  it('quatro PDFs diferentes viram quatro registros', () => {
    const out = groupReceiptDrafts(['pix-pdf-columns-a.txt', 'pix-pdf-columns-b.txt', 'p2p-pdf-columns.txt', 'bill-pdf-es.txt'].map(p));
    expect(out).toHaveLength(4);
    expect(out.map((d) => d.amount).sort()).toEqual([-45670, -38214, -20987, -17873].sort());
  });

  it('cinco telas de compra + uma repetida viram cinco registros', () => {
    const names = ['iphone-card-nosign.txt', 'iphone-card-refeel.txt', 'iphone-card-ubereats-unsigned-brl.txt', 'iphone-card-pagoya.txt', 'iphone-card-aero-badgroup.txt', 'iphone-card-ubereats-unsigned-brl.txt'];
    const out = groupReceiptDrafts(names.map(p));
    expect(out).toHaveLength(5);
    expect(out.find((d) => d.amount === -1970255)?.lowConfidence).toEqual([]);
  });

  it('número da transação que não parece número não junta comprovantes', () => {
    const a = p('pix-pdf-columns-a.txt');
    const b = p('pix-pdf-columns-b.txt');
    expect(groupReceiptDrafts([{ ...a, txId: 'AstroPay' }, { ...b, txId: 'AstroPay' }])).toHaveLength(2);
  });
});

describe('tela com o valor do topo ilegível + tela "Valor gasto"', () => {
  it('juntam pelo R$ pago; o Total da tela de detalhe entra, ainda marcado para conferir', () => {
    const out = groupReceiptDrafts([p('iphone-card-aero-badgroup.txt'), p('card-aero-detail.txt')]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'card', currency: 'CLP', clpTotal: 1621345, brl: -9432, merchantRaw: '40647-SBX AERO INTER LLEG' });
    expect(out[0].lowConfidence).toContain('amount');
  });

  it('o R$ não junta duas telas principais lidas, nem tela de detalhe de outro total', () => {
    const main = p('card-aero-main.txt');
    const other = { ...p('card-ubereats-detail.txt'), brl: main.brl };
    expect(groupReceiptDrafts([main, other])).toHaveLength(2);
  });
});

describe('número da transação com separador lido pelo OCR', () => {
  it('"Número da transação — 3333…" ainda dá o número (e junta a tela repetida)', () => {
    const dash = parseReceipt(read('iphone-card-ubereats-unsigned-brl.txt').replace(/(transação)\s+/, '$1 — '))!;
    expect(dash.txId).toBe('33333333-3333-4661-b572-21a...');
    expect(groupReceiptDrafts([dash, p('iphone-card-ubereats-unsigned-brl.txt')])).toHaveLength(1);
  });
});

describe('colunas com contagem igual, mas desalinhadas (fix round 1)', () => {
  const colA = () => read('pix-pdf-columns-a.txt').replace(/\r/g, '');
  /** Tira a n-ésima ocorrência (1…) de uma linha inteira. */
  const drop = (text: string, line: string, nth = 1) => {
    const ls = text.split('\n');
    let seen = 0;
    return ls.filter((l) => !(l.trim() === line && ++seen === nth)).join('\n');
  };

  it('par inteiro perdido (rótulo e valor): continua alinhado e certo', () => {
    const t = drop(drop(colA(), 'Agência', 1), '0001', 1);
    const d = parseReceipt(t)!;
    expect(d).toMatchObject({ type: 'pixOut', counterparty: 'FACULDADE EXEMPLO LTDA', txId: 'E00000000000000000000000aaaaaaaa' });
    expect(d.lowConfidence).not.toContain('counterparty');
  });

  it('rótulo de um bloco e valor de outro perdidos: o par que não confere desfaz o pareamento; nome marcado', () => {
    // perde o rótulo "Instituição" do pagador e o valor da agência do recebedor: as contagens batem
    const a = parseReceipt(drop(drop(colA(), 'Instituição', 1), '0000', 1))!;
    expect(a.counterparty).toBeUndefined();
    expect(a.lowConfidence).toContain('counterparty');
    expect(a).toMatchObject({ type: 'pixOut', amount: -17873, txId: 'E00000000000000000000000aaaaaaaa' });
    // perde o rótulo "Conta" do recebedor e o documento mascarado do pagador: "Recebedor" cairia no banco
    const b = parseReceipt(drop(drop(colA(), 'Conta', 2), '--0000000--', 1))!;
    expect(b.counterparty).toBeUndefined();
    expect(b.lowConfidence).toContain('counterparty');
  });

  it('transferência: rótulo e valor desencontrados também desfazem', () => {
    const t = drop(drop(read('p2p-pdf-columns.txt').replace(/\r/g, ''), 'Entidade', 1), '$pessoab00');
    const d = parseReceipt(t)!;
    expect(d.counterparty).toBeUndefined();
    expect(d.lowConfidence).toContain('counterparty');
  });
});

describe('isTxId', () => {
  it('aceita ids reais e recusa documento mascarado, agência, conta e palavras', () => {
    for (const ok of ['E00000000000000000000000aaaaaaaa', '00000000-0000-4e10-85f4-000000000000', '0000000a0a0000c0000hbf000a00aa0fa', '10000000-0000-0000-0000-000...'])
      expect(isTxId(ok), ok).toBe(true);
    for (const bad of ['AstroPay', '***.456.789-**', '•••.456.789-••', '000000000000', '--0000000000--', '12.345.678/0001-90', '0001', 'PIX', '1234 5678 9012'])
      expect(isTxId(bad), bad).toBe(false);
  });
});

describe('ajustes menores (fix round 1)', () => {
  it('R$ junta a tela sem número com a de detalhe só quando há um candidato só', () => {
    const bad = p('iphone-card-aero-badgroup.txt');
    const det = p('card-aero-detail.txt');
    const other = { ...det, clpTotal: 999900, clpOriginal: undefined, clpFee: undefined };   // outra compra, mesmo R$
    expect(groupReceiptDrafts([bad, det, other])).toHaveLength(3);
    expect(groupReceiptDrafts([bad, det])).toHaveLength(1);
  });

  it('R$ do "Valor gasto": linha com "=" (taxa) não vale; lixo antes do número não tem dígito', () => {
    const base = read('iphone-card-nosign.txt');
    const rate = parseReceipt(base.replace('& sr -84,27 BRL', '1 BRL = 84,27 CLP'))!;
    expect(rate.brl).toBeUndefined();
    const eq = parseReceipt(base.replace('& sr -84,27 BRL', '= 84,27 BRL'))!;
    expect(eq.brl).toBeUndefined();
    const digits = parseReceipt(base.replace('& sr -84,27 BRL', '12 sr 84,27 BRL'))!;
    expect(digits.brl).toBeUndefined();
  });
});
