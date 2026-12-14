// Movimento: "reduzir movimento" do sistema e a permissão do giroscópio (iOS), pedida uma vez por sessão.
import { useEffect, useState } from 'preact/hooks';

const REDUCE = '(prefers-reduced-motion: reduce)';

export function useReducedMotion(): boolean {
  const [r, setR] = useState(() => typeof matchMedia === 'function' && matchMedia(REDUCE).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(REDUCE);
    const on = () => setR(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return r;
}

let motionAsked = false;

/** iOS só entrega o giroscópio depois de permissão pedida num toque (click/touchend); nos outros, não faz nada.
 *  Pedida no máximo uma vez por vida da página (recarregar pede de novo), venha o toque do bloqueio ou da bolha. */
export function askMotionPermissionOnce(): void {
  if (motionAsked) return;
  motionAsked = true;
  const D = (globalThis as { DeviceOrientationEvent?: { requestPermission?: () => Promise<unknown> } }).DeviceOrientationEvent;
  if (typeof D?.requestPermission === 'function') D.requestPermission().catch(() => undefined);
}

/** Inclinação da superfície pelo giroscópio (gamma em graus): até ±0,3 em 40°, como na maquete. */
export function tiltFromGamma(gamma: number): number {
  return -Math.max(-1, Math.min(1, gamma / 40)) * 0.3;
}
