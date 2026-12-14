// Sinal "o app está no meio de algo": folha de registro aberta, importação em andamento, troca de PIN, restauração de
// backup. Só uma contagem de quem está segurando, nenhum dado. O aviso de versão nova (UpdatePrompt) espera o app
// ficar livre, para o recarregamento não cortar um registro, uma importação ou uma recifragem.
import { useEffect, useState } from 'preact/hooks';

const holds = new Set<object>();
const listeners = new Set<() => void>();
const emit = () => { for (const l of [...listeners]) l(); };

/** Segura o app ocupado até chamar a função devolvida (chamar de novo não faz nada). */
export function holdBusy(): () => void {
  const token = {};
  holds.add(token);
  if (holds.size === 1) emit();
  return () => {
    if (!holds.delete(token)) return;
    if (holds.size === 0) emit();
  };
}

export const isBusy = (): boolean => holds.size > 0;

/** Avisa a cada passagem de livre para ocupado e de volta. */
export function subscribeBusy(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Componente segura o app ocupado enquanto `on` for verdadeiro (e solta ao desmontar, ex.: ao travar). */
export function useBusy(on: boolean): void {
  useEffect(() => (on ? holdBusy() : undefined), [on]);
}

export function useIsBusy(): boolean {
  const [busy, setBusy] = useState(isBusy);
  useEffect(() => {
    setBusy(isBusy());
    return subscribeBusy(() => setBusy(isBusy()));
  }, []);
  return busy;
}

/** O aviso de versão nova aparece só com uma versão em espera e o app livre; volta quando o app fica livre. */
export const updateShown = (needRefresh: boolean, busy: boolean): boolean => needRefresh && !busy;
