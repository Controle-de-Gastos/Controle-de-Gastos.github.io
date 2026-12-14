import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, it, expect } from 'vitest';
import { createVault, unlock, unwrapKeyWith, wrapKeyWith, fromB64, toB64 } from '../src/data/vault';
import { openDb, saveHeader, readHeader } from '../src/data/db';
import { changePin } from '../src/data/rekey';
import { FACE_ID_RECORD, type FaceIdRecord } from '../src/data/passkey';

let n = 0;
const fresh = () => `gastos-rekey-${n++}`;
const prf = new Uint8Array(32).fill(3).buffer;
const txn = (id: string, merchant: string) => ({ id, merchant, amount: -1000 });

async function seeded() {
  const name = fresh();
  const { key, header } = await createVault('123456');
  const db = await openDb(key, name);
  await saveHeader(db, header);
  await db.putMany('txns', [txn('a', 'TEMU'), txn('b', 'UBER')]);
  await db.putMany('settings', [{ salary: 180000 }]);
  await db.putMany('rates', [{ day: '2026-12-01', clp: 160 }]);
  await db.putMany('meta', [{ id: 'm', value: 1 }]);
  return { name, key, db };
}
const exportRaw = async (k: CryptoKey) => toB64(await crypto.subtle.exportKey('raw', k));

describe('trocar PIN', () => {
  it('recifra tudo com a chave nova; o PIN antigo deixa de abrir', async () => {
    const { name, db } = await seeded();
    const { key: newKey } = await changePin(db, '654321');
    const header = (await readHeader(db))!;
    expect(await unlock('123456', header)).toBeNull();
    const k = await unlock('654321', header);
    expect(k).not.toBeNull();
    expect(await exportRaw(k!)).toBe(await exportRaw(newKey));

    const db2 = await openDb(newKey, name);
    expect((await db2.getAll<{ id: string }>('txns')).map((t) => t.id).sort()).toEqual(['a', 'b']);
    expect(await db2.getAll('settings')).toEqual([{ salary: 180000 }]);
    expect(await db2.getAll('rates')).toEqual([{ day: '2026-12-01', clp: 160 }]);
    expect(await db2.getAll('meta')).toEqual([{ id: 'm', value: 1 }]);
    expect(await db2.rawRecord('txns', 'a')).not.toContain('TEMU');
    expect(await db2.get('txns', 'a')).toMatchObject({ merchant: 'TEMU' });
    expect(await db.get('txns', 'a')).toBeUndefined(); // chave de índice antiga não encontra nada
    await expect(db.getAll('txns')).rejects.toThrow(); // a chave antiga não abre mais
  });

  it('reembrulha a chave do Face ID quando recebe a saída PRF', async () => {
    const { db, key } = await seeded();
    const rec: FaceIdRecord = { v: 1, credId: 'AQID', wrapped: toB64(await wrapKeyWith(prf, key)) };
    await db.vaultPut(FACE_ID_RECORD, rec);
    const { key: newKey } = await changePin(db, '654321', prf);
    const after = (await db.vaultGet<FaceIdRecord>(FACE_ID_RECORD))!;
    expect(after.credId).toBe('AQID');
    const unwrapped = await unwrapKeyWith(prf, fromB64(after.wrapped).buffer);
    expect(await exportRaw(unwrapped)).toBe(await exportRaw(newKey));
  });

  it('sem a saída PRF, o registro do Face ID é apagado (não guarda chave velha)', async () => {
    const { db, key } = await seeded();
    await db.vaultPut(FACE_ID_RECORD, { v: 1, credId: 'AQID', wrapped: toB64(await wrapKeyWith(prf, key)) });
    await changePin(db, '654321');
    expect(await db.vaultGet(FACE_ID_RECORD)).toBeUndefined();
  });

  it('se algum registro não decifra, nada muda', async () => {
    const { db, name } = await seeded();
    const raw = await openDB(name);
    const k = ((await raw.getAllKeys('txns')) as string[])[0];
    const rec = await raw.get('txns', k);
    await raw.put('txns', { ...rec, sealed: { ...rec.sealed, data: rec.sealed.data.slice(0, -4) + 'AAAA' } });
    raw.close();
    await expect(changePin(db, '654321')).rejects.toThrow();
    const header = (await readHeader(db))!;
    expect(await unlock('123456', header)).not.toBeNull();
    expect(await unlock('654321', header)).toBeNull();
    expect((await db.getAll<{ id: string }>('meta')).length).toBe(1);
  });
});
