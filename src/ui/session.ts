/** Contador de travas: cada trava invalida as aberturas que estavam em andamento. */
export interface LockSession {
  readonly token: number;
  lock(): void;
  isCurrent(token: number): boolean;
}

export function createLockSession(): LockSession {
  let n = 0;
  return {
    get token() { return n; },
    lock() { n++; },
    isCurrent: (t) => t === n,
  };
}

/** Depois de recifrar (trocar PIN): só reabre se o app não travou desde `token`, capturado quando a troca começou. */
export async function afterRekey(
  session: LockSession, token: number, reopen: () => Promise<void>,
): Promise<'reopened' | 'stayed-locked'> {
  if (!session.isCurrent(token)) return 'stayed-locked';
  await reopen();
  return 'reopened';
}
