// Entrada do PIN e espera depois de erros, usadas pelo bloqueio e pelo "Trocar PIN".
// O 6º dígito trava a entrada até a conferência terminar: nada de envio duplo nem de envio com 5 dígitos.
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { afterFailure, clearLockout, effectiveWait, loadLockout, saveLockout, scheduleMs } from '../data/lockout';

export const PIN_LENGTH = 6;
const SUBMIT_DELAY_MS = 260; // deixa o último ponto acender antes de conferir

export interface PinBuffer { readonly digits: string; readonly busy: boolean }
export const emptyPin: PinBuffer = { digits: '', busy: false };

/** Acrescenta um dígito; no 6º devolve `complete` (uma única vez) e fica ocupado até `finishPin`. */
export function pressDigit(b: PinBuffer, d: string): { next: PinBuffer; complete: string | null } {
  if (b.busy || !/^[0-9]$/.test(d) || b.digits.length >= PIN_LENGTH) return { next: b, complete: null };
  const digits = b.digits + d;
  if (digits.length < PIN_LENGTH) return { next: { digits, busy: false }, complete: null };
  return { next: { digits, busy: true }, complete: digits };
}

export function pressDelete(b: PinBuffer): PinBuffer {
  return b.busy || !b.digits ? b : { digits: b.digits.slice(0, -1), busy: false };
}

export const finishPin = (_b: PinBuffer): PinBuffer => emptyPin;

interface PinEntryOptions {
  /** Confere o PIN completo; a entrada fica travada até a promessa terminar (com sucesso ou erro). */
  onComplete(pin: string): Promise<void> | void;
  /** A cada dígito digitado ou apagado pelo usuário. */
  onChange?(count: number): void;
  /** Entrada recusada (espera de erros, outra etapa…). */
  blocked: boolean;
}

/** Os callbacks são lidos de refs, então nunca valem os de uma renderização velha. */
export function usePinEntry({ onComplete, onChange, blocked }: PinEntryOptions) {
  const buf = useRef<PinBuffer>(emptyPin);
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const latest = useRef({ onComplete, onChange, blocked });
  latest.current = { onComplete, onChange, blocked };

  const digit = useCallback((d: string) => {
    if (latest.current.blocked) return;
    const { next, complete } = pressDigit(buf.current, d);
    if (next === buf.current) return;
    buf.current = next;
    setCount(next.digits.length);
    latest.current.onChange?.(next.digits.length);
    if (complete === null) return;
    setBusy(true);
    setTimeout(async () => {
      try {
        await latest.current.onComplete(complete);
      } catch {
        // quem confere mostra o próprio erro; aqui só destrava a entrada
      } finally {
        buf.current = finishPin(buf.current);
        setCount(0);
        setBusy(false);
      }
    }, SUBMIT_DELAY_MS);
  }, []);

  const del = useCallback(() => {
    if (latest.current.blocked) return;
    const next = pressDelete(buf.current);
    if (next === buf.current) return;
    buf.current = next;
    setCount(next.digits.length);
    latest.current.onChange?.(next.digits.length);
  }, []);

  return { count, busy, digit, del };
}

/** Espera que falta agora, lida do armazenamento (vale o que outra aba gravou); `monoUntil`: performance.now() até quando
 *  esperar nesta sessão. */
export function currentWait(vault: string, monoUntil: number, storage?: Parameters<typeof loadLockout>[1]): number {
  const s = storage === undefined ? loadLockout(vault) : loadLockout(vault, storage);
  return effectiveWait(s, Date.now(), monoUntil - performance.now());
}

/** Espera depois de PINs errados, por cofre, com contagem regressiva. */
export function useLockout(vault: string) {
  const mono = useRef(0); // performance.now() até quando esperar nesta sessão
  const compute = () => currentWait(vault, mono.current);
  const [wait, setWait] = useState(compute);

  useEffect(() => {
    if (wait <= 0) return;
    const id = setInterval(() => setWait(compute()), 1000);
    return () => clearInterval(id);
  }, [wait > 0, vault]); // eslint-disable-line react-hooks/exhaustive-deps

  const fail = useCallback(() => {
    const s = afterFailure(loadLockout(vault), Date.now());
    saveLockout(s, vault);
    mono.current = performance.now() + scheduleMs(s.fails);
    setWait(effectiveWait(s, Date.now(), scheduleMs(s.fails)));
  }, [vault]);

  const reset = useCallback(() => {
    clearLockout(vault);
    mono.current = 0;
    setWait(0);
  }, [vault]);

  /** Relê a espera na hora (outra aba pode ter errado) e atualiza a tela; devolve o que falta. */
  const refresh = useCallback(() => {
    const w = compute();
    setWait(w);
    return w;
  }, [vault]); // eslint-disable-line react-hooks/exhaustive-deps

  return { waitMs: wait, fail, reset, refresh };
}
