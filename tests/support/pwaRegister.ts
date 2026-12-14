// Substitui 'virtual:pwa-register/preact' nos testes (vitest.config.ts): a versão nova em espera é controlada pelo teste.
export const pwa = { needRefresh: false, updated: 0 };

export function useRegisterSW(_opts?: unknown) {
  return {
    needRefresh: [pwa.needRefresh, () => undefined] as [boolean, (v: boolean) => void],
    offlineReady: [false, () => undefined] as [boolean, (v: boolean) => void],
    updateServiceWorker: async () => { pwa.updated++; },
  };
}
