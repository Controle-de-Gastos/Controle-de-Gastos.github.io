// UpdatePrompt (componente): o aviso de versão nova some enquanto o app está ocupado e volta quando ele fica livre;
// depois de uma versão nova entrar (abrindo o app de novo), "App atualizado." aparece uma vez.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { container } from './support/miniDom';
import { pwa } from './support/pwaRegister';
import { holdBusy } from '../src/ui/busy';
import { UpdatePrompt } from '../src/ui/UpdatePrompt';
import { updatedSince, BUILD_KEY } from '../src/ui/updateNotice';

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

let root: ReturnType<typeof container>;
beforeEach(() => { root = container(); pwa.needRefresh = false; });
afterEach(() => { act(() => render(null, root)); });

describe('aviso de versão nova (componente)', () => {
  it('escondido enquanto o app está ocupado; aparece quando fica livre', () => {
    pwa.needRefresh = true;
    const release = holdBusy();
    act(() => render(h(UpdatePrompt, { storage: mem(), build: 'b1' }), root));
    expect(root.textContent).not.toContain('Nova versão disponível');
    act(() => release());
    expect(root.textContent).toContain('Nova versão disponível. Toque para atualizar.');
    let again = () => {};
    act(() => { again = holdBusy(); }); // outra coisa começou (ex.: folha de registro aberta)
    expect(root.textContent).not.toContain('Nova versão disponível');
    act(() => again());
    expect(root.textContent).toContain('Nova versão disponível');
  });

  it('sem versão nova, nada aparece', () => {
    act(() => render(h(UpdatePrompt, { storage: mem(), build: 'b1' }), root));
    expect(root.textContent).toBe('');
  });

  it('"App atualizado." uma vez, quando a versão que abriu é outra (sem pedir para recarregar)', () => {
    const storage = mem();
    storage.setItem(BUILD_KEY, 'b1');
    act(() => render(h(UpdatePrompt, { storage, build: 'b2' }), root));
    expect(root.textContent).toContain('App atualizado.');
    expect(root.textContent).not.toContain('Toque para atualizar');
    act(() => render(null, root));
    act(() => render(h(UpdatePrompt, { storage, build: 'b2' }), root));
    expect(root.textContent).not.toContain('App atualizado.');
  });
});

describe('updatedSince', () => {
  it('primeira abertura não avisa; versão diferente avisa uma vez', () => {
    const s = mem();
    expect(updatedSince(s, 'b1')).toBe(false);
    expect(updatedSince(s, 'b1')).toBe(false);
    expect(updatedSince(s, 'b2')).toBe(true);
    expect(updatedSince(s, 'b2')).toBe(false);
    expect(updatedSince(undefined, 'b2')).toBe(false);
  });
});
