// Sinal "app ocupado" (folha de registro, importação, troca de PIN, restauração): o aviso de versão nova espera.
import { describe, it, expect, afterEach } from 'vitest';
import { holdBusy, isBusy, subscribeBusy, updateShown } from '../src/ui/busy';

const releases: (() => void)[] = [];
const hold = () => { const r = holdBusy(); releases.push(r); return r; };
afterEach(() => { for (const r of releases.splice(0)) r(); });

describe('busy', () => {
  it('fica ocupado enquanto houver alguém segurando', () => {
    expect(isBusy()).toBe(false);
    const a = hold();
    const b = hold();
    expect(isBusy()).toBe(true);
    a();
    expect(isBusy()).toBe(true);
    b();
    expect(isBusy()).toBe(false);
  });

  it('soltar duas vezes não solta o de outro', () => {
    const a = hold();
    const b = hold();
    a();
    a();
    expect(isBusy()).toBe(true);
    b();
    expect(isBusy()).toBe(false);
  });

  it('avisa quem escuta só quando muda de livre para ocupado e de volta', () => {
    const seen: boolean[] = [];
    const off = subscribeBusy(() => seen.push(isBusy()));
    const a = hold();
    const b = hold();
    b();
    a();
    off();
    hold();
    expect(seen).toEqual([true, false]);
  });
});

describe('aviso de versão nova', () => {
  it('só aparece com versão nova e o app livre', () => {
    expect(updateShown(false, false)).toBe(false);
    expect(updateShown(true, true)).toBe(false); // registro aberto, importação, troca de PIN ou restauração
    expect(updateShown(true, false)).toBe(true); // volta quando o app fica livre
    expect(updateShown(false, true)).toBe(false);
  });
});
