import { describe, it, expect, vi } from 'vitest';
import { createLockSession, afterRekey } from '../src/ui/session';

describe('trava durante a troca de PIN', () => {
  it('se o app travou enquanto recifrava, não reabre: fica travado', async () => {
    const s = createLockSession();
    let finishRekey!: (k: string) => void;
    const rekey = new Promise<string>((r) => { finishRekey = r; });
    const reopen = vi.fn(async (_k: string) => {});
    const token = s.token; // capturado quando a troca começa
    const flow = (async () => {
      const k = await rekey;
      return afterRekey(s, token, () => reopen(k));
    })();
    s.lock(); // trava automática no meio da troca
    finishRekey('nova');
    expect(await flow).toBe('stayed-locked');
    expect(reopen).not.toHaveBeenCalled();
  });

  it('sem trava no meio, reabre com a chave nova', async () => {
    const s = createLockSession();
    const reopen = vi.fn(async () => {});
    expect(await afterRekey(s, s.token, reopen)).toBe('reopened');
    expect(reopen).toHaveBeenCalledTimes(1);
  });

  it('cada trava invalida os tokens anteriores', () => {
    const s = createLockSession();
    const t = s.token;
    expect(s.isCurrent(t)).toBe(true);
    s.lock();
    expect(s.isCurrent(t)).toBe(false);
    expect(s.isCurrent(s.token)).toBe(true);
  });
});
