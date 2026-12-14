import { deleteDB, openDB, type IDBPDatabase } from 'idb';
import { encrypt, decrypt, toB64, type Sealed, type VaultHeader, createVault, wrapKeyWith } from './vault';

export type StoreName = 'txns' | 'rules' | 'settings' | 'rates' | 'meta';
export const STORES: StoreName[] = ['txns', 'rules', 'settings', 'rates', 'meta'];

/** Chaves fixas do store 'vault' (sem cifra): cabeçalho do cofre e registro do Face ID. */
export const HEADER_KEY = 'header';
export const FACE_ID_RECORD = 'faceid';
/** Guardado sem cifra no store 'vault': o id da credencial e a chave do cofre embrulhada pela saída PRF. */
export interface FaceIdRecord { v: 1; credId: string; wrapped: string }

export type Changes = Partial<Record<StoreName, { put?: unknown[]; remove?: string[] }>>;
interface Row { id: string; sealed: Sealed }   // id = chave opaca (HMAC); o id real só existe dentro de `sealed`
const enc = new TextEncoder();

/** Acesso ao store 'vault' (único sem cifra), sem precisar de chave. */
export interface VaultStore {
  header(): Promise<VaultHeader | undefined>;
  saveHeader(h: VaultHeader): Promise<void>;
  vaultGet<T>(key: string): Promise<T | undefined>;
  vaultPut(key: string, value: unknown): Promise<void>;
  vaultDelete(key: string): Promise<void>;
  close(): void;
}

export interface Db extends VaultStore {
  readonly name: string;
  getAll<T>(store: StoreName): Promise<T[]>;
  /** Busca pelo id lógico (calcula a chave opaca); undefined se não existir. */
  get<T>(store: StoreName, id: string): Promise<T | undefined>;
  putMany(store: StoreName, items: unknown[]): Promise<void>;
  /** Troca o conteúdo do store numa única transação. */
  replaceAll(store: StoreName, items: unknown[]): Promise<void>;
  /** Troca o conteúdo dos stores dados atomicamente; `{}` não faz nada. */
  replaceStores(data: Partial<Record<StoreName, unknown[]>>): Promise<void>;
  /**
   * Grava e apaga (pelo id lógico) registros de vários stores numa única transação; `{}` não faz nada.
   * As gravações deste Db acontecem uma de cada vez: passando uma função, ela lê o que precisa e monta as mudanças
   * já na vez dela (ler-alterar-gravar sem perder o que outra gravação acabou de fazer).
   */
  applyChanges(changes: Changes | (() => Promise<Changes>)): Promise<void>;
  clearAll(): Promise<void>;
  /** Registro como gravado (cifrado, chave opaca), em JSON; para verificação. */
  rawRecord(store: StoreName, id: string): Promise<string | undefined>;
  /** Embrulha a chave do cofre com a saída PRF do Face ID, sem expor a chave. */
  wrapWith(prfOutput: ArrayBuffer): Promise<ArrayBuffer>;
  /** Cifra um valor avulso com a chave do cofre (usado pelo backup). */
  sealBlob(value: unknown): Promise<Sealed>;
  /** Abre de novo o mesmo banco com a mesma chave (depois de um "Apagar tudo" que não pôde apagar). */
  reopen(): Promise<Db>;
  /** Trocar PIN: recifra tudo (chaves opacas incluídas), cabeçalho e Face ID numa só transação. Depois disso este Db não abre mais; reabra com a chave devolvida. */
  rekey(newPin: string, faceIdPrf?: ArrayBuffer): Promise<{ key: CryptoKey; header: VaultHeader }>;
}

/** Id lógico: settings -> 'main'; rates -> day; demais -> id. */
function logicalId(store: StoreName, item: unknown): string {
  if (store === 'settings') return 'main';
  const o = item as { id?: unknown; day?: unknown } | null;
  const k = store === 'rates' ? o?.day : o?.id;
  if (typeof k !== 'string' || !k) throw new Error(`Registro sem chave em ${store}`);
  return k;
}

const b64url = (b: ArrayBuffer) => toB64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Chave de índice (HMAC) derivada por HKDF da chave do cofre: some com ids e dias do IndexedDB. */
async function makeCodec(key: CryptoKey) {
  const subtle = globalThis.crypto.subtle;
  const ikm = await subtle.importKey('raw', await subtle.exportKey('raw', key), 'HKDF', false, ['deriveKey']);
  const indexKey = await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode('gastos-index-v1') },
    ikm, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const opaque = async (store: StoreName, id: string) =>
    b64url(await subtle.sign('HMAC', indexKey, enc.encode(`${store}\u0000${id}`)));
  const aad = (store: StoreName, opaqueKey: string) => `${store}\u0000${opaqueKey}`;
  return {
    opaque,
    async seal(store: StoreName, item: unknown): Promise<Row> {
      const id = await opaque(store, logicalId(store, item));
      return { id, sealed: await encrypt(key, item, aad(store, id)) };
    },
    open: <T>(store: StoreName, r: Row) => decrypt<T>(key, r.sealed, aad(store, r.id)),
  };
}

const DB_VERSION = 1;

/**
 * Abre o banco. Outra aba (ou "Apagar tudo") pedindo o banco só para si dispara `versionchange`: a conexão fecha na hora
 * e `onVersionChange` avisa, para que nada segure o pedido.
 */
async function openRaw(name: string, onVersionChange?: () => void): Promise<IDBPDatabase> {
  let raw: IDBPDatabase | undefined;
  raw = await openDB(name, DB_VERSION, {
    upgrade(d) {
      d.createObjectStore('vault');
      for (const s of STORES) d.createObjectStore(s, { keyPath: 'id' });
    },
    blocking() {
      raw?.close();
      onVersionChange?.();
    },
  });
  return raw;
}

function vaultStore(raw: IDBPDatabase): VaultStore {
  return {
    header: async () => (await raw.get('vault', HEADER_KEY)) as VaultHeader | undefined,
    saveHeader: async (h) => { await raw.put('vault', h, HEADER_KEY); },
    vaultGet: async <T,>(k: string) => (await raw.get('vault', k)) as T | undefined,
    vaultPut: async (k, v) => { await raw.put('vault', v, k); },
    vaultDelete: async (k) => { await raw.delete('vault', k); },
    close: () => raw.close(),
  };
}

/** O banco antes de destravar: só o store 'vault'; não precisa de chave. */
export async function openVaultStore(name = 'gastos'): Promise<VaultStore> {
  return vaultStore(await openRaw(name));
}

export interface OpenOptions {
  /** Outra aba pediu o banco só para si ("Apagar tudo"): este Db já fechou e não grava mais; travar o app. */
  onVersionChange?(): void;
}

export async function openDb(key: CryptoKey, name = 'gastos', opts: OpenOptions = {}): Promise<Db> {
  let dead: string | null = null;
  const raw = await openRaw(name, () => {
    dead = 'fechado por outra aba';
    opts.onVersionChange?.();
  });
  const codec = await makeCodec(key);
  const sealAll = (store: StoreName, items: unknown[]) => Promise.all(items.map((it) => codec.seal(store, it)));
  // A transação do IndexedDB não espera a cifra (WebCrypto): toda gravação (inclusive restaurar e trocar PIN) passa
  // por uma fila, uma de cada vez, e ler-alterar-gravar não se cruza. Desde o começo de uma troca de PIN (e depois de
  // fechar), o Db não grava mais: o que estava na fila e o que chegar é recusado inteiro, sem gravar parte.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T,>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };
  const guarded = <T,>(fn: () => Promise<T>): Promise<T> =>
    serial(async () => {
      if (dead) throw new Error(`Gravação recusada: banco ${dead}`);
      return fn();
    });

  const write = async (data: Partial<Record<StoreName, unknown[]>>) => {
    const sealed: [StoreName, Row[]][] = [];
    for (const s of STORES) if (data[s]) sealed.push([s, await sealAll(s, data[s]!)]); // cifra antes de abrir a transação
    if (!sealed.length) return;
    const tx = raw.transaction(sealed.map(([s]) => s), 'readwrite');
    const ops: Promise<unknown>[] = [];
    for (const [s, recs] of sealed) {
      ops.push(tx.objectStore(s).clear());
      for (const r of recs) ops.push(tx.objectStore(s).put(r));
    }
    await Promise.all([...ops, tx.done]);
  };

  const db: Db = {
    ...vaultStore(raw),
    close: () => { dead = 'fechado'; raw.close(); },
    name: raw.name,
    async getAll<T>(store: StoreName) {
      const recs = (await raw.getAll(store)) as Row[];
      return Promise.all(recs.map((r) => codec.open<T>(store, r)));
    },
    async get<T>(store: StoreName, id: string) {
      const r = (await raw.get(store, await codec.opaque(store, id))) as Row | undefined;
      return r ? codec.open<T>(store, r) : undefined;
    },
    putMany: (store, items) => guarded(async () => {
      const recs = await sealAll(store, items);
      const tx = raw.transaction(store, 'readwrite');
      await Promise.all([...recs.map((r) => tx.store.put(r)), tx.done]);
    }),
    replaceAll: (store, items) => guarded(() => write({ [store]: items })),
    replaceStores: (data) => guarded(() => write(data)),
    applyChanges: (arg) => guarded(async () => {
      const changes = typeof arg === 'function' ? await arg() : arg;
      const plan: [StoreName, Row[], string[]][] = [];
      for (const s of STORES) {
        const c = changes[s];
        if (!c || (!c.put?.length && !c.remove?.length)) continue;
        // cifra e calcula as chaves opacas antes de abrir a transação
        plan.push([s, await sealAll(s, c.put ?? []), await Promise.all((c.remove ?? []).map((id) => codec.opaque(s, id)))]);
      }
      if (!plan.length) return;
      const tx = raw.transaction(plan.map(([s]) => s), 'readwrite');
      const ops: Promise<unknown>[] = [];
      for (const [s, recs, gone] of plan) {
        for (const k of gone) ops.push(tx.objectStore(s).delete(k));
        for (const r of recs) ops.push(tx.objectStore(s).put(r));
      }
      await Promise.all([...ops, tx.done]);
    }),
    clearAll: () => guarded(async () => {
      const tx = raw.transaction(STORES, 'readwrite');
      await Promise.all([...STORES.map((s) => tx.objectStore(s).clear()), tx.done]);
    }),
    async rawRecord(store, id) {
      const r = await raw.get(store, await codec.opaque(store, id));
      return r ? JSON.stringify(r) : undefined;
    },
    wrapWith: (prf) => wrapKeyWith(prf, key),
    reopen: () => openDb(key, name, opts),
    sealBlob: (value) => encrypt(key, value),
    rekey(newPin, faceIdPrf) {
      if (dead) return Promise.reject(new Error(`Troca de PIN recusada: banco ${dead}`));
      dead = 'em troca de PIN'; // já: nada mais entra na fila com a chave velha
      return serial(async () => {
        try {
          const out = await rekeyNow(newPin, faceIdPrf);
          dead = 'recifrado com outra chave';
          return out;
        } catch (e) {
          dead = null; // nada mudou (uma transação só): este Db continua valendo
          throw e;
        }
      });
    },
  };

  async function rekeyNow(newPin: string, faceIdPrf?: ArrayBuffer): Promise<{ key: CryptoKey; header: VaultHeader }> {
    const { key: newKey, header } = await createVault(newPin);
    const next = await makeCodec(newKey);
    const rows: [StoreName, Row[]][] = [];
    for (const s of STORES) {
      const old = (await raw.getAll(s)) as Row[];
      const items = await Promise.all(old.map((r) => codec.open<unknown>(s, r)));
      rows.push([s, await Promise.all(items.map((it) => next.seal(s, it)))]);
    }
    const face = (await raw.get('vault', FACE_ID_RECORD)) as FaceIdRecord | undefined;
    const newFace: FaceIdRecord | undefined =
      face && faceIdPrf ? { ...face, wrapped: toB64(await wrapKeyWith(faceIdPrf, newKey)) } : undefined;

    const tx = raw.transaction(['vault', ...STORES], 'readwrite');
    const ops: Promise<unknown>[] = [];
    for (const [s, recs] of rows) {
      ops.push(tx.objectStore(s).clear());
      for (const r of recs) ops.push(tx.objectStore(s).put(r));
    }
    const v = tx.objectStore('vault');
    ops.push(v.put(header, HEADER_KEY));
    ops.push(newFace ? v.put(newFace, FACE_ID_RECORD) : v.delete(FACE_ID_RECORD)); // sem PRF o registro guardaria a chave velha
    await Promise.all([...ops, tx.done]);
    return { key: newKey, header };
  }
  return db;
}

export const saveHeader = (db: VaultStore, header: VaultHeader) => db.saveHeader(header);
export const readHeader = (db: VaultStore) => db.header();

/** "Apagar tudo" recusado: outra aba (de uma versão antiga do app) segura o banco e não fechou. Nada foi apagado. */
export class DatabaseBusy extends Error {
  constructor() { super('O app está aberto em outra aba'); this.name = 'DatabaseBusy'; }
}

/**
 * Pede o banco só para si (abre uma versão acima, o que manda `versionchange` às outras conexões, que fecham) e desiste
 * sem mudar nada: a atualização é sempre abortada. Se alguma conexão não fechar em `waitMs`, falha com DatabaseBusy; o
 * pedido fica na fila até ela fechar e então também é abortado, sem efeito.
 */
function claimExclusive(name: string, waitMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let gaveUp = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const req = indexedDB.open(name, DB_VERSION + 1);
    req.onupgradeneeded = () => req.transaction?.abort(); // ninguém mais abriu: não muda versão nem dados
    req.onblocked = () => {
      timer ??= setTimeout(() => { gaveUp = true; reject(new DatabaseBusy()); }, waitMs);
    };
    const done = () => { clearTimeout(timer); if (!gaveUp) resolve(); };
    req.onerror = (e) => { e.preventDefault(); done(); }; // AbortError: o esperado
    req.onsuccess = () => { req.result.close(); done(); };
  });
}

/**
 * "Apagar tudo": apaga o banco inteiro (cabeçalho do cofre, Face ID e todos os dados). Feche antes o Db aberto.
 * As outras abas com o app fecham as conexões ao receber `versionchange` (e travam). Se alguma não fechar em
 * `waitMs`, falha com DatabaseBusy e nada é apagado.
 */
export async function deleteDatabase(name = 'gastos', waitMs = 3000): Promise<void> {
  await claimExclusive(name, waitMs);
  await deleteDB(name); // conexão aberta depois da conferência recebe versionchange e fecha também
}
