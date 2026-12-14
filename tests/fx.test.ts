import { describe, it, expect } from 'vitest';
import { astroRateFor, estimateBrl, observedSpread, fetchMarketRate, type KnownRate } from '../src/core/fx';

const known: KnownRate[] = [{ day: '2026-12-12', currency: 'CLP', perBrl: 171.88, source: 'receipt' }];

describe('fx', () => {
  it('estimateBrl preserva sinal e arredonda', () => {
    expect(estimateBrl(-1621345, 171.88)).toBe(-9433);
    expect(estimateBrl(-1970255, 171.02)).toBe(-11521);
    expect(estimateBrl(1621345, 171.88)).toBe(9433);
  });

  it('astroRateFor segue a ordem do spec', () => {
    expect(astroRateFor('2026-12-12', 'CLP', known)).toEqual({ rate: 171.88, source: 'receipt' });
    expect(astroRateFor('2026-12-15', 'CLP', known)).toEqual({ rate: 171.88, source: 'lastKnown' });
    expect(astroRateFor('2026-12-20', 'CLP', known)).toEqual({ rate: 171.88, source: 'lastKnown' });
    expect(astroRateFor('2026-12-20', 'CLP', [])).toBeNull();
    expect(astroRateFor('2026-12-15', 'USD', known)).toBeNull();
    const withMkt: KnownRate[] = [...known, { day: '2026-12-20', currency: 'CLP', perBrl: 175.0, source: 'market' }];
    expect(astroRateFor('2026-12-20', 'CLP', withMkt)!.source).toBe('market');
    expect(astroRateFor('2026-12-20', 'CLP', withMkt)!.rate).toBeCloseTo(175 * (1 - 0.015), 2);
  });

  it('observedSpread usa dias com comprovante e mercado', () => {
    expect(observedSpread(known, 'CLP')).toBe(0.015);
    const both: KnownRate[] = [...known, { day: '2026-12-12', currency: 'CLP', perBrl: 175.0, source: 'market' }];
    expect(observedSpread(both, 'CLP')).toBeCloseTo(1 - 171.88 / 175, 6);
    const withMkt: KnownRate[] = [...both, { day: '2026-12-20', currency: 'CLP', perBrl: 180, source: 'market' }];
    expect(astroRateFor('2026-12-20', 'CLP', withMkt)!.rate).toBeCloseTo(180 * (171.88 / 175), 4);
  });

  it('fetchMarketRate: reserva, falhas e URL sem dados pessoais', async () => {
    expect(await fetchMarketRate('2026-12-20', 'CLP', async () => { throw new Error('offline'); })).toBeNull();
    expect(await fetchMarketRate('2026-12-20', 'USD', async () => new Response(JSON.stringify({ brl: { clp: 176.1, usd: 0.1842 } })))).toBe(0.1842);
    const urls: string[] = [];
    const fallback = async (u: any) => {
      urls.push(String(u));
      return urls.length === 1 ? new Response('x', { status: 500 }) : new Response(JSON.stringify({ brl: { clp: 176.1 } }));
    };
    expect(await fetchMarketRate('2026-12-20', 'CLP', fallback as any)).toBe(176.1);
    expect(urls).toEqual([
      'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@2026-12-20/v1/currencies/brl.json',
      'https://2026-12-20.currency-api.pages.dev/v1/currencies/brl.json',
    ]);
    expect(await fetchMarketRate('2026-12-20', 'CLP', async () => new Response('not json'))).toBeNull();
    expect(await fetchMarketRate('2026-12-20', 'CLP', async () => new Response(JSON.stringify({ brl: { clp: 'x' } })))).toBeNull();
  });
});

describe('spread observado (revisão final)', () => {
  it('fica entre 0% e 6%, mesmo com uma taxa de comprovante estranha', () => {
    const r = (perBrl: number): KnownRate => ({ day: '2026-12-12', currency: 'CLP', perBrl, source: 'receipt' });
    const m: KnownRate = { day: '2026-12-12', currency: 'CLP', perBrl: 175, source: 'market' };
    expect(observedSpread([r(100), m], 'CLP')).toBe(0.06); // 43% → 6%
    expect(observedSpread([r(190), m], 'CLP')).toBe(0); // negativo → 0
    expect(observedSpread([r(171.88), m], 'CLP')).toBeCloseTo(1 - 171.88 / 175, 6);
  });
});
