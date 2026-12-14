import { describe, it, expect, vi } from 'vitest';

// Simula o core quebrando no cálculo (ex.: sem ciclo calculável).
vi.mock('../src/core/budget', async (orig) => ({
  ...(await orig<typeof import('../src/core/budget')>()),
  dayStatus: () => { throw new TypeError("Cannot read properties of undefined (reading 'start')"); },
}));

const { hojeView, BUDGET_ERROR } = await import('../src/ui/hojeView');
const { defaultSettings } = await import('../src/core/settings');

describe('hojeView quando o core falha', () => {
  it('mostra o estado de erro, nunca números inventados', () => {
    const r = hojeView('2026-12-13', [], defaultSettings());
    expect(r).toEqual({ error: BUDGET_ERROR });
    expect(BUDGET_ERROR).toMatch(/^Não deu para calcular o orçamento\./);
  });
});
