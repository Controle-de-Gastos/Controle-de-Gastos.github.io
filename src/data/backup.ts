import { STORES, readHeader, type Db, type StoreName } from './db';
import { decrypt, encrypt, fromB64, toB64, unlock, isValidHeader, type Sealed, type VaultHeader } from './vault';

// Arquivo de backup. Versão 2: `protection` diz o que abre o arquivo.
//   - 'pin': o cabeçalho do cofre que o gerou (como na versão 1); abre com o PIN daquele cofre.
//   - 'passphrase': senha longa do backup (opcional, mínimo 12 caracteres) -> PBKDF2-SHA256 com 2.000.000 iterações,
//     sal novo de 16 bytes, AES-GCM 256 com IVs novos. O arquivo não leva o cabeçalho do cofre (que deixaria testar
//     PINs offline): só os parâmetros da derivação, um `check` e o conteúdo cifrado. O cabeçalho (app, versão, data,
//     proteção e derivação) entra como dado autenticado (AAD) do `check` e do conteúdo: mudar qualquer campo faz o
//     arquivo não abrir. A senha e a chave derivada dela nunca são gravadas; não há recuperação.
// Versão 1 (só PIN, sem `protection`) continua abrindo.
interface Kdf { name: 'PBKDF2'; hash: 'SHA-256'; iterations: typeof PASSPHRASE_ITERATIONS; salt: string }
interface BackupBase { app: 'gastos'; exportedAt: string; sealed: Sealed }
export type BackupFile =
  | BackupBase & { version: 1; vault: VaultHeader }
  | BackupBase & { version: 2; protection: 'pin'; vault: VaultHeader }
  | BackupBase & { version: 2; protection: 'passphrase'; kdf: Kdf; check: Sealed };
export type BackupProtection = 'pin' | 'passphrase';
type Content = Partial<Record<StoreName, unknown[]>>;

export const BACKUP_VERSION = 2;
export const PASSPHRASE_MIN = 12;
/** ≈ 3× o custo do PIN (600.000) por tentativa; medido ≈ 1,3 s no computador de desenvolvimento. */
export const PASSPHRASE_ITERATIONS = 2_000_000 as const;
const CHECK_TEXT = 'gastos-backup-ok';
const INVALID = 'Arquivo de backup inválido';
const enc = new TextEncoder();

/** O segredo (PIN ou senha) não abre o backup: o único erro que conta para a espera depois de tentativas erradas. */
export class WrongBackupSecret extends Error {}
export class WrongBackupPin extends WrongBackupSecret {
  constructor() { super('PIN não confere com o deste backup'); this.name = 'WrongBackupPin'; }
}
export class WrongBackupPassphrase extends WrongBackupSecret {
  constructor() { super('Senha do backup incorreta.'); this.name = 'WrongBackupPassphrase'; }
}

/**
 * Mesma senha digitada em aparelhos diferentes vira os mesmos bytes: a pontuação "inteligente" do iPhone (aspas curvas,
 * travessões) vira a do teclado comum e os acentos, compostos ou não, viram NFC.
 */
export const normalizePassphrase = (p: string): string =>
  p.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u2014/g, '--').replace(/\u2013/g, '-').normalize('NFC');

/** O que falta na senha (sem ponto final), ou null se serve: pelo menos 12 caracteres (não bytes), não só espaços nem um
 *  caractere repetido. */
export function passphraseProblem(p: string): string | null {
  const chars = [...normalizePassphrase(p)];
  if (chars.length < PASSPHRASE_MIN) return `A senha do backup precisa ter pelo menos ${PASSPHRASE_MIN} caracteres`;
  if (chars.join('').trim() === '' || new Set(chars).size === 1) return 'Use uma senha com mais variedade';
  return null;
}
export const isValidPassphrase = (p: unknown): p is string => typeof p === 'string' && passphraseProblem(p) === null;

async function passphraseKey(passphrase: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const subtle = globalThis.crypto.subtle;
  const base = await subtle.importKey('raw', enc.encode(normalizePassphrase(passphrase)), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PASSPHRASE_ITERATIONS },
    base,
    { name: 'AES-GCM', length: 256 },
    false, // nunca sai da memória
    ['encrypt', 'decrypt'],
  );
}

function isValidKdf(k: unknown): k is Kdf {
  const o = k as Partial<Kdf> | null;
  if (!o || typeof o !== 'object' || o.name !== 'PBKDF2' || o.hash !== 'SHA-256' || o.iterations !== PASSPHRASE_ITERATIONS || typeof o.salt !== 'string') return false;
  try { return fromB64(o.salt).length === 16; } catch { return false; }
}
/** Base64 válido, IV de 12 bytes e dado com pelo menos a etiqueta de 16 bytes do AES-GCM. */
function isSealed(s: unknown): s is Sealed {
  const o = s as Partial<Sealed> | null;
  if (!o || typeof o !== 'object' || typeof o.iv !== 'string' || typeof o.data !== 'string') return false;
  try { return fromB64(o.iv).length === 12 && fromB64(o.data).length >= 16; } catch { return false; }
}

/** Dado autenticado do arquivo com senha: o cabeçalho em ordem fixa, montado campo a campo (nada além dele entra). */
function headerAad(h: { app: unknown; version: unknown; exportedAt: unknown; protection: unknown; kdf: Kdf }): string {
  const { name, hash, iterations, salt } = h.kdf;
  return JSON.stringify({ app: h.app, version: h.version, exportedAt: h.exportedAt, protection: h.protection, kdf: { name, hash, iterations, salt } });
}

/**
 * Conteúdo inteiro cifrado; o arquivo não traz texto de registro nem chave. Sem senha (ou vazia): cifrado com a chave
 * atual (abre com o PIN). Com senha: cifrado com a chave derivada dela (custo alto: chamar com a tela avisando).
 */
export async function exportBackup(db: Db, passphrase?: string): Promise<string> {
  const usePass = passphrase !== undefined && passphrase !== '';
  const problem = usePass ? passphraseProblem(passphrase) : null;
  if (problem) throw new Error(problem);
  const vault = await readHeader(db);
  if (!vault) throw new Error('Cofre sem cabeçalho');
  const content: Content = {};
  for (const s of STORES) content[s] = await db.getAll(s);
  const base = { app: 'gastos', version: BACKUP_VERSION, exportedAt: new Date().toISOString() } as const;
  let file: BackupFile;
  if (usePass) {
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const key = await passphraseKey(passphrase, salt);
    const kdf: Kdf = { name: 'PBKDF2', hash: 'SHA-256', iterations: PASSPHRASE_ITERATIONS, salt: toB64(salt) };
    const aad = headerAad({ ...base, protection: 'passphrase', kdf });
    file = { ...base, protection: 'passphrase', kdf, check: await encrypt(key, CHECK_TEXT, aad), sealed: await encrypt(key, content, aad) };
  } else {
    file = { ...base, protection: 'pin', vault, sealed: await db.sealBlob(content) };
  }
  return JSON.stringify(file);
}

/** O que abre o arquivo, lido só do cabeçalho (para a tela pedir o PIN ou a senha); null se não dá para saber. */
export function backupProtection(json: string): BackupProtection | null {
  try {
    const f = JSON.parse(json) as { app?: unknown; version?: unknown; protection?: unknown } | null;
    if (!f || typeof f !== 'object' || f.app !== 'gastos') return null;
    if (f.version === 1) return 'pin';
    return f.version === 2 && (f.protection === 'pin' || f.protection === 'passphrase') ? f.protection : null;
  } catch {
    return null;
  }
}

/** Abre o backup: com o PIN do cofre que o gerou (arquivo 'pin' ou versão 1) ou com a senha do backup ('passphrase'). */
async function openBackup(f: Record<string, unknown>, secret: string): Promise<{ key: CryptoKey; sealed: Sealed; aad?: string }> {
  const protection = f.version === 1 ? 'pin' : f.protection;
  const sealed = f.sealed;
  if (!isSealed(sealed)) throw new Error(INVALID);
  if (protection === 'pin') {
    if (!isValidHeader(f.vault)) throw new Error(INVALID);
    const key = await unlock(secret, f.vault); // PIN errado = falha de autenticação do check do cabeçalho
    if (!key) throw new WrongBackupPin();
    return { key, sealed };
  }
  if (protection !== 'passphrase' || typeof f.exportedAt !== 'string' || !isValidKdf(f.kdf) || !isSealed(f.check)) throw new Error(INVALID);
  if (!isValidPassphrase(secret)) throw new WrongBackupPassphrase(); // nem deriva
  const key = await passphraseKey(secret, fromB64(f.kdf.salt));
  const aad = headerAad({ app: f.app, version: f.version, exportedAt: f.exportedAt, protection, kdf: f.kdf });
  let ok = false;
  // senha errada ou cabeçalho alterado: não dá para distinguir, e conta como tentativa errada
  try { ok = (await decrypt<string>(key, f.check, aad)) === CHECK_TEXT; } catch { /* não abriu */ }
  if (!ok) throw new WrongBackupPassphrase();
  return { key, sealed, aad };
}

/** Restaura num cofre qualquer (outro aparelho, PIN ou sal novos): abre o backup com o PIN do cofre que o gerou ou com
 *  a senha do backup e recifra tudo com a chave atual do `db`, trocando todos os stores numa transação. */
export async function importBackup(db: Db, json: string, secret: string): Promise<void> {
  let f: Record<string, unknown> | null;
  try { f = JSON.parse(json); } catch { throw new Error(INVALID); }
  if (!f || typeof f !== 'object') throw new Error(INVALID);
  if (f.app !== 'gastos') throw new Error('Arquivo não é um backup do app de gastos');
  if (typeof f.version !== 'number' || !Number.isInteger(f.version) || f.version < 1) throw new Error(INVALID);
  if (f.version > BACKUP_VERSION) throw new Error('Backup de uma versão mais nova do app');

  const { key, sealed, aad } = await openBackup(f, secret);
  let content: Content;
  try { content = await decrypt<Content>(key, sealed, aad); } catch { throw new Error(INVALID); }
  if (!content || typeof content !== 'object') throw new Error(INVALID);
  const all: Content = {};
  for (const st of STORES) {
    const items = content[st];
    if (items !== undefined && !Array.isArray(items)) throw new Error(INVALID);
    all[st] = items ?? []; // store ausente no arquivo é esvaziado
  }
  await db.replaceStores(all);
}

/** Quando o arquivo foi gerado (ISO), ou undefined se não dá para ler. */
export function backupExportedAt(json: string): string | undefined {
  try {
    const at = (JSON.parse(json) as Partial<BackupFile> | null)?.exportedAt;
    return typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? at : undefined;
  } catch {
    return undefined;
  }
}

/** Registro do store 'meta' (cifrado) com o dia, em São Paulo, do último backup exportado ou restaurado. */
export const BACKUP_META_ID = 'backup';
interface BackupMeta { id: typeof BACKUP_META_ID; lastDay: string }

export async function recordBackup(db: Db, day: string): Promise<void> {
  await db.applyChanges({ meta: { put: [{ id: BACKUP_META_ID, lastDay: day } satisfies BackupMeta] } });
}

export async function loadLastBackup(db: Db): Promise<string | undefined> {
  const r = await db.get<Partial<BackupMeta>>('meta', BACKUP_META_ID);
  return typeof r?.lastDay === 'string' ? r.lastDay : undefined;
}
