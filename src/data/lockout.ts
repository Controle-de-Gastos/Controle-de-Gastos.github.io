// Espera depois de PINs errados: 5 erros => 30 s, dobrando a cada erro seguinte, no máximo 1 h por espera.
// Guarda só o número de erros e até quando esperar (nada sensível), por cofre, para um recarregamento não zerar.
export interface LockoutState { fails: number; until: number } // until: epoch ms

export const FREE_ATTEMPTS = 5;
export const BASE_WAIT_MS = 30_000;
export const MAX_WAIT_MS = 3_600_000;

interface KeyValue { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem?(k: string): void }

/** Cópia em memória: se o armazenamento falhar, a trava continua valendo nesta sessão (falha fechada). */
const memory = new Map<string, LockoutState>();
const keyFor = (vault: string) => `gastos.lockout:${vault}`;

export const emptyLockout = (): LockoutState => ({ fails: 0, until: 0 });

/** Espera devida a `fails` erros. */
export function scheduleMs(fails: number): number {
  if (fails < FREE_ATTEMPTS) return 0;
  return Math.min(MAX_WAIT_MS, BASE_WAIT_MS * 2 ** Math.min(fails - FREE_ATTEMPTS, 30));
}

export function afterFailure(s: LockoutState, now: number): LockoutState {
  const fails = s.fails + 1;
  return { fails, until: fails < FREE_ATTEMPTS ? 0 : now + scheduleMs(fails) };
}

/** Quanto falta esperar (0 = pode tentar). Nunca mais que a espera do número de erros: relógio atrasado não estica. */
export function waitMs(s: LockoutState, now: number): number {
  return Math.max(0, Math.min(s.until - now, scheduleMs(s.fails)));
}

/** Como `waitMs`, mas sem deixar um relógio adiantado pular a espera nesta sessão: `monoLeftMs` vem de `performance.now()`. */
export function effectiveWait(s: LockoutState, now: number, monoLeftMs: number): number {
  return Math.max(0, Math.min(scheduleMs(s.fails), Math.max(waitMs(s, now), monoLeftMs)));
}

/** "30 s", "2 min", "1 h" (arredonda para cima). */
export function formatWait(ms: number): string {
  const s = Math.ceil(ms / 1000);
  if (s <= 60) return `${s} s`;
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return `${min} min`;
  return `${Math.ceil(ms / 3_600_000)} h`;
}

function local(): KeyValue | undefined {
  try {
    return (globalThis as { localStorage?: KeyValue }).localStorage;
  } catch {
    return undefined;
  }
}

function parse(raw: string | null): LockoutState | null {
  try {
    const v = JSON.parse(raw ?? 'null');
    if (Number.isInteger(v?.fails) && v.fails >= 0 && Number.isFinite(v?.until)) return { fails: v.fails, until: v.until };
  } catch {
    // corrompido
  }
  return null;
}

/** O mais restrito entre o que está gravado e a cópia em memória. */
export function loadLockout(vault = 'gastos', storage: KeyValue | undefined = local()): LockoutState {
  let stored: LockoutState | null = null;
  try {
    stored = parse(storage?.getItem(keyFor(vault)) ?? null);
  } catch {
    // armazenamento indisponível
  }
  const mem = memory.get(keyFor(vault)) ?? null;
  const pick = !stored ? mem : !mem ? stored : mem.fails > stored.fails || (mem.fails === stored.fails && mem.until > stored.until) ? mem : stored;
  return pick ? { ...pick } : emptyLockout();
}

export function saveLockout(s: LockoutState, vault = 'gastos', storage: KeyValue | undefined = local()): void {
  memory.set(keyFor(vault), { ...s });
  try {
    storage?.setItem(keyFor(vault), JSON.stringify(s));
  } catch {
    // fica só a cópia em memória
  }
}

/** Desbloqueio certo ou cofre novo: zera a contagem. */
export function clearLockout(vault = 'gastos', storage: KeyValue | undefined = local()): void {
  memory.delete(keyFor(vault));
  try {
    if (storage?.removeItem) storage.removeItem(keyFor(vault));
    else storage?.setItem(keyFor(vault), JSON.stringify(emptyLockout()));
  } catch {
    // nada a limpar
  }
}
