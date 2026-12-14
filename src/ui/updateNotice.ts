// "App atualizado.": uma versão nova entrou sem o toque no aviso (o service worker em espera assumiu quando o app foi
// aberto de novo). Guarda só o identificador do build que abriu por último, nenhum dado.
export const BUILD_KEY = 'gastos.build';

interface KeyValue { getItem(k: string): string | null; setItem(k: string, v: string): void }

/** A versão que abre agora é outra que a da última abertura? Guarda a atual. Primeira abertura (ou sem armazenamento): não. */
export function updatedSince(storage: KeyValue | undefined, build: string): boolean {
  if (!storage || !build) return false;
  try {
    const before = storage.getItem(BUILD_KEY);
    if (before !== build) storage.setItem(BUILD_KEY, build);
    return before !== null && before !== build;
  } catch {
    return false; // armazenamento bloqueado: sem aviso
  }
}

export function localStore(): KeyValue | undefined {
  try {
    return (globalThis as { localStorage?: KeyValue }).localStorage;
  } catch {
    return undefined;
  }
}
