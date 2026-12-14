// Armazenamento protegido: pede ao navegador (navigator.storage.persist) para não apagar os dados do app quando faltar
// espaço. Pedido uma vez por sessão, depois de criar o cofre ou destravar; Ajustes mostra o estado perto do Backup.
// Sem a API (navegador antigo), nada quebra: o estado fica "não protegido" e o aviso de backup aparece.
import { useEffect, useState } from 'preact/hooks';

export interface StorageLike { persist?(): Promise<boolean>; persisted?(): Promise<boolean> }

export const PERSIST_TEXT = {
  yes: 'Armazenamento protegido',
  no: 'O iPhone pode apagar os dados se faltar espaço — faça backup.',
} as const;

const storageApi = (): StorageLike | undefined => (globalThis as { navigator?: { storage?: StorageLike } }).navigator?.storage;

/** Uma função que pede a proteção só na primeira chamada (as outras devolvem a mesma resposta). */
export function createPersistRequester(): (storage?: StorageLike) => Promise<boolean> {
  let asked: Promise<boolean> | null = null;
  return (storage = storageApi()) => {
    asked ??= (async () => {
      try {
        return typeof storage?.persist === 'function' ? await storage.persist() : false;
      } catch {
        return false;
      }
    })();
    return asked;
  };
}

/** Pedido desta sessão (o app chama depois de criar o cofre ou destravar). */
export const requestPersistOnce = createPersistRequester();

/** Os dados estão protegidos? Sem a API, não. */
export async function persistStatus(storage = storageApi()): Promise<boolean> {
  try {
    return typeof storage?.persisted === 'function' ? await storage.persisted() : false;
  } catch {
    return false;
  }
}

/** Estado para a tela (null enquanto confere). */
export function usePersistStatus(): boolean | null {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    // depois do pedido desta sessão (já feito ao destravar): a resposta dele conta
    void requestPersistOnce().then(() => persistStatus()).then((v) => { if (alive) setOn(v); });
    return () => { alive = false; };
  }, []);
  return on;
}
