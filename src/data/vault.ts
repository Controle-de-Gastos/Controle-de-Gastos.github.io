// Cofre: PIN -> chave AES-GCM 256 (PBKDF2-SHA256). O PIN, a chave e os registros em claro
// nunca são gravados nem registrados em log.
export interface Sealed { iv: string; data: string }          // base64
export interface VaultHeader { v: 1; salt: string; iterations: 600000; check: Sealed }

const ITERATIONS = 600000 as const;
const CHECK_TEXT = 'gastos-vault-ok';
const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

export function toB64(b: ArrayBuffer | Uint8Array): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

async function derive(pin: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const base = await subtle().importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    true, // extraível só para o Face ID poder embrulhá-la
    ['encrypt', 'decrypt'],
  );
}

export async function encrypt(key: CryptoKey, value: unknown, aad?: string): Promise<Sealed> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const data = await subtle().encrypt({ name: 'AES-GCM', iv, ...(aad === undefined ? {} : { additionalData: enc.encode(aad) }) }, key, enc.encode(JSON.stringify(value)));
  return { iv: toB64(iv), data: toB64(data) };
}

/** Lança erro se o dado foi adulterado ou a chave não confere (falha de autenticação do AES-GCM). */
export async function decrypt<T>(key: CryptoKey, s: Sealed, aad?: string): Promise<T> {
  const plain = await subtle().decrypt({ name: 'AES-GCM', iv: fromB64(s.iv), ...(aad === undefined ? {} : { additionalData: enc.encode(aad) }) }, key, fromB64(s.data));
  return JSON.parse(dec.decode(plain)) as T;
}

const PIN_RE = /^\d{6}$/;
export const isValidPin = (pin: string): boolean => typeof pin === 'string' && PIN_RE.test(pin);

/** Forma do cabeçalho: v 1, 600000 iterações, sal de 16 bytes e um `check` com IV de 12 bytes. */
export function isValidHeader(h: unknown): h is VaultHeader {
  const o = h as Partial<VaultHeader> | null;
  if (!o || typeof o !== 'object' || o.v !== 1 || o.iterations !== ITERATIONS) return false;
  const c = o.check;
  if (typeof o.salt !== 'string' || !c || typeof c.iv !== 'string' || typeof c.data !== 'string') return false;
  try {
    return fromB64(o.salt).length === 16 && fromB64(c.iv).length === 12;
  } catch {
    return false;
  }
}

export async function createVault(pin: string): Promise<{ key: CryptoKey; header: VaultHeader }> {
  if (!isValidPin(pin)) throw new Error('O PIN deve ter exatamente 6 dígitos');
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const key = await derive(pin, salt, ITERATIONS);
  const header: VaultHeader = { v: 1, salt: toB64(salt), iterations: ITERATIONS, check: await encrypt(key, CHECK_TEXT) };
  return { key, header };
}

/** PIN errado => null (a falha de autenticação do `check` é o único critério; nenhum hash do PIN é guardado). */
export async function unlock(pin: string, header: VaultHeader): Promise<CryptoKey | null> {
  if (!isValidPin(pin) || !isValidHeader(header)) return null;
  const key = await derive(pin, fromB64(header.salt), header.iterations);
  try {
    return (await decrypt<string>(key, header.check)) === CHECK_TEXT ? key : null;
  } catch {
    return null;
  }
}

async function wrapper(prfOutput: ArrayBuffer): Promise<CryptoKey> {
  const base = await subtle().importKey('raw', prfOutput, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode('gastos-faceid-wrap') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey'],
  );
}

/** Face ID: embrulha a chave do cofre com uma chave derivada da saída PRF. Resultado: iv(12) || dado. */
export async function wrapKeyWith(prfOutput: ArrayBuffer, key: CryptoKey): Promise<ArrayBuffer> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const w = await subtle().wrapKey('raw', key, await wrapper(prfOutput), { name: 'AES-GCM', iv });
  const out = new Uint8Array(12 + w.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(w), 12);
  return out.buffer;
}

export async function unwrapKeyWith(prfOutput: ArrayBuffer, wrapped: ArrayBuffer): Promise<CryptoKey> {
  const u = new Uint8Array(wrapped);
  return subtle().unwrapKey(
    'raw', u.slice(12), await wrapper(prfOutput), { name: 'AES-GCM', iv: u.slice(0, 12) },
    { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'],
  );
}
