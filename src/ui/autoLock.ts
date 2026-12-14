import { useEffect, useRef } from 'preact/hooks';

/** O app trava ao voltar depois de 5 min em segundo plano (spec §3.3b). */
export const LOCK_AFTER_MS = 5 * 60 * 1000;

export function shouldLockAfter(hiddenAt: number | null, now: number): boolean {
  return hiddenAt !== null && now - hiddenAt >= LOCK_AFTER_MS;
}

/** Enquanto `active`: ao esconder, um cronômetro de 5 min trava (onde o JS continua rodando); ao voltar,
 *  confere de novo pelo relógio (onde o JS ficou parado). */
export function useAutoLock(active: boolean, onLock: () => void): void {
  const lockRef = useRef(onLock);
  lockRef.current = onLock;
  useEffect(() => {
    if (!active) return;
    let hiddenAt: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        clearTimeout(timer);
        timer = setTimeout(() => lockRef.current(), LOCK_AFTER_MS);
        return;
      }
      clearTimeout(timer);
      if (shouldLockAfter(hiddenAt, Date.now())) lockRef.current();
      hiddenAt = null;
    };
    document.addEventListener('visibilitychange', onChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onChange);
    };
  }, [active]);
}
