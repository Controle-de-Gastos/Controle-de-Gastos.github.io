// Arrumação dos caches do OCR. Os arquivos do Tesseract e do pdf.js ficam só no cache do service worker
// (gastos-ocr-<versões>, vite.config.ts); o Tesseract não guarda mais cópia própria (cacheMethod 'none' em ocr.ts).
// Na origem de um site de projeto do GitHub Pages há outros apps: só se apaga o que é comprovadamente nosso.

const OCR_PREFIX = 'gastos-ocr-';
/** Banco e tabela do idb-keyval, onde o Tesseract (cacheMethod padrão) guardava os idiomas; chaves "./<idioma>.traineddata". */
const TESS_DB = 'keyval-store';
const TESS_STORE = 'keyval';
const TESS_KEYS = ['./por.traineddata', './spa.traineddata'];

/** Apaga os caches de OCR de versões anteriores das bibliotecas (o nome do cache muda com elas). */
export async function dropOldOcrCaches(current: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k.startsWith(OCR_PREFIX) && k !== current).map((k) => caches.delete(k)));
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}

/**
 * Apaga a cópia dos idiomas por/spa que o Tesseract guardava no IndexedDB dele. Só as chaves dele: o banco é o padrão
 * do idb-keyval, que outro app da mesma origem pode usar. Sem o banco, não abre nada (abrir criaria um vazio).
 */
export async function dropTesseractCopy(): Promise<void> {
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return;
  if (!(await indexedDB.databases()).some((d) => d.name === TESS_DB)) return;
  const db = await req(indexedDB.open(TESS_DB));
  try {
    if (!db.objectStoreNames.contains(TESS_STORE)) return;
    const tx = db.transaction(TESS_STORE, 'readwrite');
    for (const k of TESS_KEYS) tx.objectStore(TESS_STORE).delete(k);
    await new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
  } finally {
    db.close();
  }
}
