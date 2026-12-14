import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, it, expect, vi } from 'vitest';
import { createVault } from '../src/data/vault';
import { DatabaseBusy, deleteDatabase, openDb, openVaultStore, saveHeader } from '../src/data/db';
import type { Txn } from '../src/core/model';

let n = 0;
const fresh = () => `gastos-wipe-${n++}`;
const txn = (id: string): Txn => ({
  id, source: 'statement', kind: 'card', at: '2026-12-01T10:00', amount: -1000, currency: 'BRL',
  budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved',
});

describe('apagar tudo com outras conexões abertas', () => {
  it('outra aba (com o app atual) fecha ao receber versionchange e trava; o banco é apagado', async () => {
    const name = fresh();
    const { key, header } = await createVault('123456');
    const onVersionChange = vi.fn();
    const other = await openDb(key, name, { onVersionChange });
    await saveHeader(other, header);
    await other.putMany('txns', [txn('a')]);
    const mine = await openDb(key, name);
    mine.close();
    await deleteDatabase(name, 500);
    expect(onVersionChange).toHaveBeenCalledTimes(1);
    await expect(other.putMany('txns', [txn('b')])).rejects.toThrow();
    const v = await openVaultStore(name);
    expect(await v.header()).toBeUndefined();
    v.close();
  });

  it('conexão que não fecha (aba antiga): falha com DatabaseBusy e nada é apagado', async () => {
    const name = fresh();
    const { key, header } = await createVault('123456');
    const mine = await openDb(key, name);
    await saveHeader(mine, header);
    await mine.putMany('txns', [txn('a')]);
    const stale = await openDB(name); // sem tratar versionchange
    mine.close();
    await expect(deleteDatabase(name, 50)).rejects.toBeInstanceOf(DatabaseBusy);
    stale.close(); // a outra aba fecha depois: o pedido de exclusividade termina sem mexer em nada
    const again = await mine.reopen();
    expect((await again.getAll<Txn>('txns')).map((t) => t.id)).toEqual(['a']);
    expect(await again.header()).toEqual(header);
    again.close();
  });
});
