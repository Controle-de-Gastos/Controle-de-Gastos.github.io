import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // o módulo virtual do vite-plugin-pwa não existe nos testes: um substituto controlado pelo teste
  resolve: { alias: { 'virtual:pwa-register/preact': fileURLToPath(new URL('./tests/support/pwaRegister.ts', import.meta.url)) } },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
