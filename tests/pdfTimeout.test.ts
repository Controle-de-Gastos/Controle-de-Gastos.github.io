import { describe, it, expect, vi, afterEach } from 'vitest';
import { withTimeout } from '../src/ocr/pdf';

afterEach(() => { vi.useRealTimers(); });

describe('withTimeout (página de PDF que não termina de desenhar)', () => {
  it('passa o resultado quando termina a tempo', async () => {
    await expect(withTimeout(Promise.resolve(7), 1000, () => {})).resolves.toBe(7);
  });

  it('rejeita depois do prazo e avisa para cancelar o desenho', async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const p = withTimeout(new Promise<never>(() => {}), 30_000, cancel);
    const caught = p.catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await caught).message).toMatch(/PDF/);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('erro do desenho passa adiante sem esperar o prazo', async () => {
    await expect(withTimeout(Promise.reject(new Error('quebrou')), 1000, () => {})).rejects.toThrow('quebrou');
  });
});
