import { describe, it, expect } from 'vitest';
import { parseVoice } from '../src/core/voice';

describe('parseVoice', () => {
  it('moeda explícita', () => {
    expect(parseVoice('gastei 18 mil pesos no Uber')).toMatchObject({ amount: 1800000, currency: 'CLP', currencyGuessed: false, merchant: 'Uber' });
    expect(parseVoice('gastei 18,50 reais no mercado')).toMatchObject({ amount: 1850, currency: 'BRL', currencyGuessed: false, merchant: 'mercado' });
    expect(parseVoice('paguei 5 lucas na farmácia')).toMatchObject({ amount: 500000, currency: 'CLP', currencyGuessed: false, merchant: 'farmácia' });
    expect(parseVoice('gastei R$ 12,30 no café')).toMatchObject({ amount: 1230, currency: 'BRL', currencyGuessed: false, merchant: 'café' });
    expect(parseVoice('gastei 3 dólares na loja')).toMatchObject({ amount: 300, currency: 'USD', currencyGuessed: false });
  });

  it('sem moeda: palpite sinalizado (Review Focus 3)', () => {
    expect(parseVoice('uber 5200')).toMatchObject({ amount: 520000, currency: 'CLP', currencyGuessed: true, merchant: 'uber' });
    expect(parseVoice('café 12')).toMatchObject({ amount: 1200, currency: 'BRL', currencyGuessed: true });
    expect(parseVoice('mil e duzentos uber')).toMatchObject({ amount: 120000, currency: 'CLP', currencyGuessed: true, merchant: 'uber' });
    expect(parseVoice('gastei 500 no mercado')).toMatchObject({ currency: 'BRL', currencyGuessed: true });
    expect(parseVoice('gastei 1.200 no mercado')).toMatchObject({ amount: 120000, currency: 'CLP', currencyGuessed: true });
  });

  it('valores por extenso', () => {
    expect(parseVoice('mil e duzentos no metrô')).toMatchObject({ amount: 120000, currency: 'CLP', merchant: 'metrô' });
    expect(parseVoice('dois mil e quinhentos pesos no mercado')).toMatchObject({ amount: 250000, currency: 'CLP', currencyGuessed: false });
    expect(parseVoice('vinte e cinco reais no lanche')).toMatchObject({ amount: 2500, currency: 'BRL' });
    expect(parseVoice('cento e vinte reais na farmácia')).toMatchObject({ amount: 12000, currency: 'BRL' });
    expect(parseVoice('18 mil e 500 pesos no mercado')).toMatchObject({ amount: 1850000, currency: 'CLP' });
  });

  it('ambíguo: "18 e 50" vira decimal sinalizado', () => {
    const d = parseVoice('18 e 50 no mercado');
    expect(d).toMatchObject({ amount: 1850, currency: 'BRL', currencyGuessed: true, ambiguous: 'decimal', merchant: 'mercado' });
    expect(parseVoice('gastei 18,50 reais no mercado')!.ambiguous).toBeUndefined();
  });

  it('pix', () => {
    expect(parseVoice('pix de 45 pra Ana')).toMatchObject({ amount: 4500, currency: 'BRL', kindHint: 'pix' });
    expect(parseVoice('transferi 45 reais pra Ana')).toMatchObject({ kindHint: 'pix', merchant: 'Ana' });
    expect(parseVoice('gastei 18 reais no mercado')!.kindHint).toBeUndefined();
  });

  it('formas de borda', () => {
    expect(parseVoice(',50 no pão')).toMatchObject({ amount: 50, currency: 'BRL', currencyGuessed: true });
    expect(parseVoice('gastei 18,50.')).toMatchObject({ amount: 1850 });
  });

  it('sem valor', () => {
    expect(parseVoice('oi tudo bem')).toBeNull();
    expect(parseVoice('')).toBeNull();
    expect(parseVoice('gastei 0 no mercado')).toBeNull();
    expect(parseVoice('comprei um café')).toBeNull();
  });
  it('decimal por extenso e moeda seguida de fração (nunca descartar)', () => {
    expect(parseVoice('dezoito e cinquenta reais no mercado')).toMatchObject({ amount: 1850, currency: 'BRL', ambiguous: 'decimal', merchant: 'mercado' });
    expect(parseVoice('dois e cinquenta')).toMatchObject({ amount: 250, ambiguous: 'decimal' });
    expect(parseVoice('cem e cinquenta reais')).toMatchObject({ amount: 15000 });
    expect(parseVoice('cem e cinquenta reais')!.ambiguous).toBeUndefined();
    expect(parseVoice('vinte e cinco reais no lanche')!.ambiguous).toBeUndefined();
    expect(parseVoice('18 reais e 50 no mercado')).toMatchObject({ amount: 1850, currency: 'BRL', currencyGuessed: false, ambiguous: 'decimal', merchant: 'mercado' });
    expect(parseVoice('dois reais e cinquenta centavos')).toMatchObject({ amount: 250, currency: 'BRL' });
    expect(parseVoice('dois reais e cinquenta centavos')!.ambiguous).toBeUndefined();
    expect(parseVoice('dois reais e cinquenta centavos')!.merchant).toBeUndefined();
    expect(parseVoice('vinte reais e 5 centavos')).toMatchObject({ amount: 2005 });
    expect(parseVoice('gastei 18 e 5 no pão')).toMatchObject({ amount: 1805, ambiguous: 'decimal' });
    expect(parseVoice('18 mil e 50 pesos')).toMatchObject({ amount: 1805000, currency: 'CLP' });
  });

  it('vários números: sinaliza em vez de escolher em silêncio', () => {
    expect(parseVoice('no 7 eleven 15 reais')).toMatchObject({ amount: 1500, currency: 'BRL', ambiguous: 'multipleNumbers' });
    expect(parseVoice('2 cafés de 2500 pesos')).toMatchObject({ amount: 250000, currency: 'CLP', ambiguous: 'multipleNumbers', merchant: 'cafés' });
    expect(parseVoice('gastei 20 e 30000 pesos')).toMatchObject({ ambiguous: 'multipleNumbers' });
  });

  it('lucas e cifrão', () => {
    expect(parseVoice('mil lucas no carro')).toMatchObject({ amount: 100000000, currency: 'CLP', ambiguous: 'lucasMil' });
    expect(parseVoice('gastei $5000 no mercado')).toMatchObject({ amount: 500000, currency: 'CLP', currencyGuessed: false });
    expect(parseVoice('gastei $500 no mercado')).toMatchObject({ currency: 'CLP', currencyGuessed: true });
  });
});
