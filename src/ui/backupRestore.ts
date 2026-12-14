// Restaurar um backup (Ajustes › Backup), sem DOM: confere o arquivo antes de pedir o PIN (ou a senha do backup) e
// confere o segredo com a mesma espera depois de erros do bloqueio (contada à parte). PIN ou senha errados contam na
// mesma espera; durante a espera o segredo nem é tentado.
import { backupExportedAt, normalizePassphrase, passphraseProblem, WrongBackupSecret } from '../data/backup';

export const INVALID_FILE = 'Arquivo de backup inválido';

/** Arquivo ilegível, cortado ou que não é backup do app: a mensagem; null se dá para seguir. */
export function backupFileError(json: string): string | null {
  try {
    const f = JSON.parse(json) as { app?: unknown } | null;
    if (!f || typeof f !== 'object' || f.app !== 'gastos' || !backupExportedAt(json)) return INVALID_FILE;
    return null;
  } catch {
    return INVALID_FILE;
  }
}

export interface RestoreIo {
  /** Espera que falta (ms) por PINs errados deste backup. */
  waitMs(): number;
  fail(): void;
  reset(): void;
  /** Troca os dados pelos do arquivo com o PIN ou a senha; segredo errado = WrongBackupSecret. */
  restore(secret: string): Promise<void>;
}

export type RestoreResult = { k: 'ok' } | { k: 'wrong' } | { k: 'locked' } | { k: 'error'; message: string };

export async function restoreWithSecret(secret: string, io: RestoreIo): Promise<RestoreResult> {
  if (io.waitMs() > 0) return { k: 'locked' };
  try {
    await io.restore(secret);
  } catch (e) {
    if (e instanceof WrongBackupSecret) { io.fail(); return { k: 'wrong' }; }
    return { k: 'error', message: `${e instanceof Error ? e.message : 'Não deu para restaurar'}. Nada foi alterado.` };
  }
  io.reset();
  return { k: 'ok' };
}

/** Senha opcional do backup ao exportar: vazia = só PIN; senão, mínimo 12 caracteres, com variedade, e igual à
 *  confirmação (comparadas já normalizadas, como a derivação as usa). */
export function passphraseError(passphrase: string, confirm: string): string | null {
  if (passphrase === '' && confirm === '') return null;
  const problem = passphrase === '' ? null : passphraseProblem(passphrase);
  if (problem) return `${problem}.`;
  return normalizePassphrase(passphrase) === normalizePassphrase(confirm) ? null : 'As duas senhas não são iguais.';
}

/** O que existe de `navigator` para compartilhar um arquivo (folha do iOS: Salvar em Arquivos, AirDrop…). */
export interface ShareNav {
  canShare?(data: { files: File[] }): boolean;
  share?(data: { files: File[] }): Promise<void>;
}

/** O arquivo do backup, preparado antes do toque em "Compartilhar backup". */
export function backupFile(text: string, name: string): File {
  return new File([text], name, { type: 'application/json' });
}

export type ShareOutcome = 'shared' | 'downloaded' | 'cancelled' | 'unsupported' | 'failed';

/** O backup conta como feito (data guardada) só se foi compartilhado ou baixado de um jeito que funciona. */
export const backupCounts = (o: ShareOutcome): boolean => o === 'shared' || o === 'downloaded';

/**
 * Entrega o arquivo já pronto. Chamar direto no toque: `share` é a primeira coisa (sem nenhum await antes), senão o
 * iPhone perde o gesto e recusa a folha. Cancelar a folha devolve 'cancelled'. No navegador comum, sem folha (ou se ela
 * recusar), baixa. Com o app na tela de início (`standalone`) o download não funciona: devolve 'unsupported' (sem folha)
 * ou 'failed' (a folha recusou), e nada conta como backup.
 */
export async function shareBackup(file: File, nav: ShareNav | undefined, standalone: boolean, download: (file: File) => void): Promise<ShareOutcome> {
  if (nav?.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file] });
      return 'shared';
    } catch (e) {
      if ((e as { name?: string } | null)?.name === 'AbortError') return 'cancelled';
      if (standalone) return 'failed';
    }
  }
  if (standalone) return 'unsupported';
  download(file);
  return 'downloaded';
}

/** App aberto pela tela de início (PWA instalado). */
export function isStandalone(): boolean {
  const g = globalThis as { matchMedia?: (q: string) => { matches: boolean }; navigator?: { standalone?: boolean } };
  return g.navigator?.standalone === true || !!g.matchMedia?.('(display-mode: standalone)').matches;
}
