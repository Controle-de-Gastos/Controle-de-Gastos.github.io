import { describe, it, expect } from 'vitest';
import { createVault, unlock, encrypt, decrypt, wrapKeyWith, unwrapKeyWith, type Sealed } from '../src/data/vault';

describe('vault', () => {
  it('cria cabeçalho com sal de 16 bytes, 600000 iterações e check', async () => {
    const { header } = await createVault('123456');
    expect(header.v).toBe(1);
    expect(header.iterations).toBe(600000);
    expect(atob(header.salt).length).toBe(16);
    expect(atob(header.check.iv).length).toBe(12);
    expect(JSON.stringify(header)).not.toContain('123456');
  });

  it('unlock com o PIN certo devolve chave que decifra; PIN errado devolve null', async () => {
    const { key, header } = await createVault('123456');
    const sealed = await encrypt(key, { loja: 'TEMU', valor: 1234 });
    const k2 = await unlock('123456', header);
    expect(k2).not.toBeNull();
    expect(await decrypt(k2!, sealed)).toEqual({ loja: 'TEMU', valor: 1234 });
    expect(await unlock('654321', header)).toBeNull();
  });

  it('IV novo a cada gravação e dado cifrado não contém o texto', async () => {
    const { key } = await createVault('123456');
    const a = await encrypt(key, 'TEMU');
    const b = await encrypt(key, 'TEMU');
    expect(a.iv).not.toBe(b.iv);
    expect(a.data).not.toBe(b.data);
    expect(atob(a.iv).length).toBe(12);
  });

  it('decrypt de Sealed adulterado lança erro', async () => {
    const { key } = await createVault('123456');
    const s = await encrypt(key, { x: 1 });
    const bytes = Uint8Array.from(atob(s.data), (c) => c.charCodeAt(0));
    bytes[0] ^= 1;
    const bad: Sealed = { iv: s.iv, data: btoa(String.fromCharCode(...bytes)) };
    await expect(decrypt(key, bad)).rejects.toThrow();
  });

  it('wrapKeyWith/unwrapKeyWith: a chave embrulhada pelo PRF decifra o mesmo conteúdo', async () => {
    const { key } = await createVault('123456');
    const prf = globalThis.crypto.getRandomValues(new Uint8Array(32)).buffer;
    const wrapped = await wrapKeyWith(prf, key);
    const back = await unwrapKeyWith(prf, wrapped);
    const s = await encrypt(key, { ok: true });
    expect(await decrypt(back, s)).toEqual({ ok: true });
    const otherPrf = globalThis.crypto.getRandomValues(new Uint8Array(32)).buffer;
    await expect(unwrapKeyWith(otherPrf, wrapped)).rejects.toThrow();
  });
});

describe('vault: validações', () => {
  it('rejeita PIN que não tem exatamente 6 dígitos', async () => {
    for (const bad of ['12345', '1234567', 'abcdef', '12345a', '']) await expect(createVault(bad)).rejects.toThrow(/6 dígitos/);
    const { header } = await createVault('123456');
    expect(await unlock('12345', header)).toBeNull();
  });

  it('unlock devolve null para cabeçalho com versão, iterações ou sal fora do formato', async () => {
    const { header } = await createVault('123456');
    expect(await unlock('123456', { ...header, v: 2 } as never)).toBeNull();
    expect(await unlock('123456', { ...header, iterations: 1 } as never)).toBeNull();
    expect(await unlock('123456', { ...header, salt: btoa('curto') })).toBeNull();
  });

  it('additionalData: decifrar com outro AAD falha', async () => {
    const { key } = await createVault('123456');
    const s = await encrypt(key, { a: 1 }, 'txns\u0000x');
    expect(await decrypt(key, s, 'txns\u0000x')).toEqual({ a: 1 });
    await expect(decrypt(key, s, 'rules\u0000x')).rejects.toThrow();
  });
});
