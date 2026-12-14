// Face ID: passkey do aparelho (WebAuthn, verificação do usuário obrigatória) com a extensão PRF.
// A saída PRF embrulha a chave do cofre; o PIN e a chave em claro nunca são gravados.
//
// iPhone: o Safari só abre o Face ID se `navigator.credentials` for chamado dentro do toque, sem nenhum
// `await` antes. Por isso as funções usadas em toques (`…Using`, `registerFaceIdWith`, `confirmFaceIdRegistration`)
// recebem tudo já carregado (registro, cabeçalho, user.id) e só fazem IndexedDB/crypto depois do WebAuthn.
import { decrypt, fromB64, toB64, unwrapKeyWith, wrapKeyWith, type VaultHeader } from './vault';
import { openLocked } from './lockedDb';
import { FACE_ID_RECORD, type FaceIdRecord, type Db } from './db';

export { FACE_ID_RECORD, type FaceIdRecord };

const PRF_SALT = new TextEncoder().encode('gastos-faceid-prf-v1');
const TIMEOUT = 60_000;
const random = (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n));

function credentials(): CredentialsContainer | null {
  const g = globalThis as { PublicKeyCredential?: unknown; navigator?: { credentials?: CredentialsContainer } };
  return typeof g.PublicKeyCredential === 'function' && g.navigator?.credentials ? g.navigator.credentials : null;
}

function toBuffer(b: BufferSource | undefined): ArrayBuffer | null {
  if (!b) return null;
  if (b instanceof ArrayBuffer) return b;
  if (ArrayBuffer.isView(b)) return new Uint8Array(b.buffer, b.byteOffset, b.byteLength).slice().buffer;
  return null;
}

/** O aparelho tem autenticador de plataforma (Face ID/Touch ID)? Não garante PRF. */
export async function faceIdAvailable(): Promise<boolean> {
  if (!credentials()) return false;
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

async function readRecord(name: string): Promise<FaceIdRecord | undefined> {
  const db = await openLocked(name);
  try {
    return await db.vaultGet<FaceIdRecord>(FACE_ID_RECORD);
  } finally {
    db.close();
  }
}

async function saveRecord(name: string, rec: FaceIdRecord): Promise<void> {
  const db = await openLocked(name);
  try {
    await db.vaultPut(FACE_ID_RECORD, rec);
  } finally {
    db.close();
  }
}

export async function hasFaceId(name = 'gastos'): Promise<boolean> {
  return !!(await readRecord(name));
}

export async function removeFaceId(name = 'gastos'): Promise<void> {
  const db = await openLocked(name);
  try {
    await db.vaultDelete(FACE_ID_RECORD);
  } finally {
    db.close();
  }
}

/** Pede o Face ID e devolve a saída PRF; null se cancelado ou sem PRF. O `cred.get` é chamado já no trecho síncrono. */
async function evaluatePrf(credId: Uint8Array<ArrayBuffer>, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  const cred = credentials();
  if (!cred) return null;
  try {
    const got = (await cred.get({
      publicKey: {
        challenge: random(32),
        allowCredentials: [{ type: 'public-key', id: credId }],
        userVerification: 'required',
        timeout: TIMEOUT,
        extensions: { prf: { eval: { first: PRF_SALT } } },
      },
      ...(signal ? { signal } : {}),
    })) as PublicKeyCredential | null;
    return toBuffer(got?.getClientExtensionResults().prf?.results?.first);
  } catch {
    return null;
  }
}

/* ---------- destravar ---------- */

/** O que o toque de destravar precisa, lido antes (na montagem da tela). null se o Face ID não está ligado. */
export interface FaceIdUnlockData { record: FaceIdRecord; header: VaultHeader }

export async function loadFaceIdUnlock(name = 'gastos'): Promise<FaceIdUnlockData | null> {
  const db = await openLocked(name);
  try {
    const record = await db.vaultGet<FaceIdRecord>(FACE_ID_RECORD);
    const header = await db.header();
    return record && header ? { record, header } : null;
  } finally {
    db.close();
  }
}

/** Para tocar: pede o Face ID (primeiro passo) e devolve a chave do cofre; null se cancelado/abortado ou se a chave não abre este cofre. */
export async function unlockWithFaceIdUsing(data: FaceIdUnlockData, signal?: AbortSignal): Promise<CryptoKey | null> {
  const prf = await evaluatePrf(fromB64(data.record.credId), signal);
  if (!prf) return null;
  try {
    const key = await unwrapKeyWith(prf, fromB64(data.record.wrapped).buffer);
    await decrypt(key, data.header.check); // a falha de autenticação do AES-GCM indica chave de outro cofre
    return key;
  } catch {
    return null;
  }
}

/** Conveniência fora de toque (carrega e destrava). */
export async function unlockWithFaceId(name = 'gastos'): Promise<CryptoKey | null> {
  const data = await loadFaceIdUnlock(name);
  return data ? unlockWithFaceIdUsing(data) : null;
}

/* ---------- trocar PIN ---------- */

/** Para tocar: saída PRF da passkey cujo registro já foi lido (reembrulha a chave ao trocar o PIN). */
export function faceIdPrfUsing(record: FaceIdRecord, signal?: AbortSignal): Promise<ArrayBuffer | null> {
  return evaluatePrf(fromB64(record.credId), signal);
}

export async function readFaceIdRecord(name = 'gastos'): Promise<FaceIdRecord | undefined> {
  return readRecord(name);
}

/* ---------- registrar ---------- */

/** O que o toque de registrar precisa, preparado antes de mostrar a oferta. */
export interface FaceIdRegistration { name: string; userId: Uint8Array<ArrayBuffer>; existing?: FaceIdRecord }
export type RegisterResult =
  | { status: 'ok' }
  | { status: 'needsConfirm'; credId: string } // o aparelho tem PRF mas só entrega a saída no `get`: precisa de outro toque
  | { status: 'unsupported' }
  | { status: 'exists' }; // já há uma passkey do app (excludeCredentials): use "Recadastrar Face ID"

/** user.id estável por cofre (registrar de novo substitui a passkey) e a credencial existente para `excludeCredentials`. */
export async function prepareFaceIdRegistration(name = 'gastos'): Promise<FaceIdRegistration> {
  const h = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`gastos-user:${name}`));
  return { name, userId: new Uint8Array(h).slice(0, 16), existing: await readRecord(name) };
}

type KeySource = CryptoKey | Db;
const wrapFor = (src: KeySource, prf: ArrayBuffer) => ('wrapWith' in src ? src.wrapWith(prf) : wrapKeyWith(prf, src));

async function store(prep: FaceIdRegistration, credId: string, prf: ArrayBuffer, src: KeySource): Promise<void> {
  await saveRecord(prep.name, { v: 1, credId, wrapped: toB64(await wrapFor(src, prf)) });
}

/**
 * Para tocar: cria a passkey (primeiro passo). Com a saída PRF já no registro, guarda e termina.
 * `replace` (Recadastrar Face ID): o registro antigo não entra no excludeCredentials (a passkey nova, com o mesmo
 * user.id, substitui a antiga no aparelho). Tirar o registro antes do toque poria um IndexedDB antes do WebAuthn e o
 * iPhone recusaria; então ele sai logo depois que a passkey nova existe (se a nova já veio com PRF, é sobrescrito).
 * Se o usuário cancelar, nada muda e o antigo continua valendo.
 */
export async function registerFaceIdWith(prep: FaceIdRegistration, src: KeySource, opts: { replace?: boolean } = {}): Promise<RegisterResult> {
  const cred = credentials();
  if (!cred) return { status: 'unsupported' };
  try {
    const created = (await cred.create({
      publicKey: {
        challenge: random(32),
        rp: { name: 'Gastos' },
        user: { id: prep.userId, name: 'Gastos', displayName: 'Gastos' },
        excludeCredentials: prep.existing && !opts.replace ? [{ type: 'public-key', id: fromB64(prep.existing.credId) }] : [],
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
        attestation: 'none',
        timeout: TIMEOUT,
        extensions: { prf: { eval: { first: PRF_SALT } } },
      },
    })) as PublicKeyCredential | null;
    if (!created) return { status: 'unsupported' };
    const ext = created.getClientExtensionResults().prf;
    const credId = toB64(new Uint8Array(created.rawId));
    const prf = toBuffer(ext?.results?.first);
    if (prf) {
      await store(prep, credId, prf, src);
      return { status: 'ok' };
    }
    if (opts.replace && prep.existing) await removeFaceId(prep.name); // a passkey dele foi trocada: o registro antigo não abre mais
    return ext?.enabled ? { status: 'needsConfirm', credId } : { status: 'unsupported' };
  } catch (e) {
    return (e as { name?: string } | null)?.name === 'InvalidStateError' ? { status: 'exists' } : { status: 'unsupported' };
  }
}

/** Para tocar (segundo toque, Safari): pede o Face ID para obter a saída PRF e guarda a chave embrulhada. */
export async function confirmFaceIdRegistration(
  prep: FaceIdRegistration, pending: { credId: string }, src: KeySource,
): Promise<boolean> {
  const prf = await evaluatePrf(fromB64(pending.credId));
  if (!prf) return false;
  try {
    await store(prep, pending.credId, prf, src);
    return true;
  } catch {
    return false;
  }
}

/** Conveniência fora de toque (testes, desktop): prepara, registra e confirma em seguida. */
export async function registerFaceId(src: KeySource, nameArg = 'gastos'): Promise<boolean> {
  const name = 'wrapWith' in src ? src.name : nameArg;
  if (!credentials()) return false;
  try {
    const prep = await prepareFaceIdRegistration(name);
    const r = await registerFaceIdWith(prep, src);
    if (r.status === 'needsConfirm') return confirmFaceIdRegistration(prep, r, src);
    return r.status === 'ok';
  } catch {
    return false;
  }
}
