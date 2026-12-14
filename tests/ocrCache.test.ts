// Limpeza dos caches de OCR: a cópia dos idiomas que o Tesseract guardava no IndexedDB dele (idb-keyval) sai,
// sem tocar em nada que não seja dele (no github.io de projeto, outros apps dividem a mesma origem).
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { dropTesseractCopy } from '../src/ocr/ocrCache';

const DB = 'keyval-store';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function openKeyval(): Promise<IDBDatabase> {
  const r = indexedDB.open(DB);
  r.onupgradeneeded = () => r.result.createObjectStore('keyval');
  return req(r);
}
async function seed(entries: Record<string, string>) {
  const db = await openKeyval();
  const tx = db.transaction('keyval', 'readwrite');
  for (const [k, v] of Object.entries(entries)) tx.objectStore('keyval').put(v, k);
  await new Promise((res) => { tx.oncomplete = res; });
  db.close();
}
async function keys(): Promise<IDBValidKey[]> {
  const db = await openKeyval();
  const ks = await req(db.transaction('keyval').objectStore('keyval').getAllKeys());
  db.close();
  return ks;
}
const names = async () => (await indexedDB.databases()).map((d) => d.name);

beforeEach(async () => {
  for (const n of await names()) await req(indexedDB.deleteDatabase(n!) as unknown as IDBRequest<unknown>);
});

describe('dropTesseractCopy', () => {
  it('apaga só os idiomas do Tesseract e mantém o resto do banco', async () => {
    await seed({ './por.traineddata': 'x', './spa.traineddata': 'y', 'outro-app': 'z' });
    await dropTesseractCopy();
    expect(await keys()).toEqual(['outro-app']);
  });

  it('sem o banco, não cria nenhum', async () => {
    await dropTesseractCopy();
    expect(await names()).not.toContain(DB);
  });

  it('banco de outro formato (sem a tabela keyval) fica como está', async () => {
    const r = indexedDB.open(DB);
    r.onupgradeneeded = () => r.result.createObjectStore('outra');
    (await req(r)).close();
    await expect(dropTesseractCopy()).resolves.toBeUndefined();
    expect(await names()).toContain(DB);
  });
});
