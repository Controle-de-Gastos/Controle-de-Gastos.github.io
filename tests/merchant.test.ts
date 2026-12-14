import { describe, it, expect } from 'vitest';
import { normalizeMerchant, defaultCategory, CATEGORIES } from '../src/core/merchant';

describe('normalizeMerchant', () => {
  it.each([
    ['UBER *EATS HELP.UBER.COM', 'Uber Eats'],
    ['DL          *UberRides', 'Uber'],
    ['DL*UberRides', 'Uber'],
    ['MERPAGO*GRDSGRDSLAFLORIDA', 'Grdsgrdslaflorida'],
    ['40681- AEROPUERTO 107-69', 'Aeropuerto'],
    ['MP *REFEELWATERSPA', 'Refeelwaterspa'],
    ['MERPAGO*REFEELWATERSPA', 'Refeelwaterspa'],
    ['TEMU.COM', 'Temu'],
    ['DL RAPPI CHILE RAPPI', 'Rappi'],
    ['PedidosYa*La Piccola It', 'PedidosYa'],
    ['WWW.ASIANHOPE.ORG', 'Asianhope'],
    ['STA ISABEL TRINIDAD', 'Santa Isabel'],
    ['SUBERBA TIENDA', 'Suberba Tienda'],
    ['SOUBER SHOP', 'Souber Shop'],
    ['TRAPPIST BAR', 'Trappist Bar'],
  ])('%s -> %s', (raw, out) => expect(normalizeMerchant(raw)).toBe(out));
});

describe('defaultCategory', () => {
  it('categorias conhecidas', () => {
    expect(defaultCategory('Uber Eats')).toBe('Delivery');
    expect(defaultCategory('Temu.com')).toBe('Compras online');
    expect(defaultCategory('MERPAGO*CRUZVERDEPAGODEOR')).toBe('Saúde');
    expect(defaultCategory('Uber')).toBe('Transporte');
    expect(defaultCategory('Lugar Qualquer')).toBeUndefined();
  });
  it('só devolve categorias da lista', () => {
    for (const n of ['Uber Eats', 'Temu', 'Jumbo', "McDonald's", 'Epic Games', 'Aeropuerto']) expect(CATEGORIES).toContain(defaultCategory(n));
  });
});
