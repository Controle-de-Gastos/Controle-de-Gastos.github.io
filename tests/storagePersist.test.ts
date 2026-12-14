// Armazenamento protegido (navigator.storage.persist): pedido uma vez por sessão, depois de criar o cofre ou destravar;
// sem a API, nada quebra e o aviso de backup aparece.
import { describe, it, expect, vi } from 'vitest';
import { createPersistRequester, persistStatus, PERSIST_TEXT } from '../src/ui/storagePersist';

describe('armazenamento protegido', () => {
  it('pede uma vez só por sessão', async () => {
    const persist = vi.fn(async () => true);
    const ask = createPersistRequester();
    expect(await ask({ persist })).toBe(true);
    expect(await ask({ persist })).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it('sem a API (ou se ela falhar), não quebra', async () => {
    expect(await createPersistRequester()(undefined)).toBe(false);
    expect(await createPersistRequester()({})).toBe(false);
    expect(await createPersistRequester()({ persist: async () => { throw new Error('x'); } })).toBe(false);
  });

  it('estado para Ajustes: protegido ou o aviso de backup', async () => {
    expect(await persistStatus({ persisted: async () => true })).toBe(true);
    expect(await persistStatus({ persisted: async () => false })).toBe(false);
    expect(await persistStatus(undefined)).toBe(false);
    expect(PERSIST_TEXT.yes).toBe('Armazenamento protegido');
    expect(PERSIST_TEXT.no).toBe('O iPhone pode apagar os dados se faltar espaço — faça backup.');
  });
});
