import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createVault, encrypt, decrypt } from '../src/data/vault';
import { openDb, saveHeader } from '../src/data/db';
import {
  registerFaceId, unlockWithFaceId, hasFaceId, loadFaceIdUnlock, unlockWithFaceIdUsing, prepareFaceIdRegistration,
  registerFaceIdWith, confirmFaceIdRegistration, faceIdPrfUsing, FACE_ID_RECORD, type FaceIdRecord,
} from '../src/data/passkey';

let n = 0;
const fresh = () => `gastos-passkey-${n++}`;
const prfBytes = (b: number) => new Uint8Array(32).fill(b).buffer;

function fakeAuthenticator(opts: { prf?: ArrayBuffer | null; enabled?: boolean; prfAtCreate?: boolean; failGet?: boolean } = {}) {
  const prf = opts.prf === undefined ? prfBytes(7) : opts.prf;
  const rawId = new Uint8Array([1, 2, 3, 4]).buffer;
  const create = vi.fn(async () => ({
    rawId,
    getClientExtensionResults: () => ({
      prf: { enabled: opts.enabled ?? true, ...(opts.prfAtCreate && prf ? { results: { first: prf } } : {}) },
    }),
  }));
  const get = vi.fn(async () => {
    if (opts.failGet) throw new DOMException('cancelado', 'NotAllowedError');
    return { rawId, getClientExtensionResults: () => ({ prf: prf ? { results: { first: prf } } : {} }) };
  });
  vi.stubGlobal('PublicKeyCredential', function PublicKeyCredential() {});
  vi.stubGlobal('navigator', { credentials: { create, get } });
  return { create, get };
}

async function setup() {
  const name = fresh();
  const { key, header } = await createVault('123456');
  const db = await openDb(key, name);
  await saveHeader(db, header);
  return { name, key, db };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Face ID (passkey + PRF)', () => {
  it('registra com PRF e verificação obrigatória e depois devolve a mesma chave', async () => {
    const { name, key } = await setup();
    const auth = fakeAuthenticator();
    expect(await registerFaceId(key, name)).toBe(true);
    const pk = (auth.create.mock.calls[0] as any)[0].publicKey;
    expect(pk.extensions.prf.eval.first).toBeDefined();
    expect(pk.authenticatorSelection.userVerification).toBe('required');
    expect(await hasFaceId(name)).toBe(true);

    const k2 = await unlockWithFaceId(name);
    expect(k2).not.toBeNull();
    const sealed = await encrypt(key, { loja: 'TEMU' });
    expect(await decrypt(k2!, sealed)).toEqual({ loja: 'TEMU' });
    const gpk = (auth.get.mock.calls[0] as any)[0].publicKey;
    expect(gpk.userVerification).toBe('required');
    expect(gpk.allowCredentials).toHaveLength(1);
  });

  it('usa a saída PRF do próprio registro quando o aparelho já a devolve', async () => {
    const { name, key } = await setup();
    const auth = fakeAuthenticator({ prfAtCreate: true });
    expect(await registerFaceId(key, name)).toBe(true);
    expect(auth.get).not.toHaveBeenCalled();
  });

  it('aparelho sem PRF: devolve false e não guarda nada', async () => {
    const { name, key } = await setup();
    fakeAuthenticator({ enabled: false, prf: null });
    expect(await registerFaceId(key, name)).toBe(false);
    expect(await hasFaceId(name)).toBe(false);
    expect(await unlockWithFaceId(name)).toBeNull();
  });

  it('sem WebAuthn no navegador: false', async () => {
    const { name, key } = await setup();
    vi.stubGlobal('PublicKeyCredential', undefined);
    expect(await registerFaceId(key, name)).toBe(false);
  });

  it('Face ID cancelado ou saída PRF diferente: null', async () => {
    const { name, key } = await setup();
    fakeAuthenticator();
    await registerFaceId(key, name);
    fakeAuthenticator({ failGet: true });
    expect(await unlockWithFaceId(name)).toBeNull();
    fakeAuthenticator({ prf: prfBytes(9) });
    expect(await unlockWithFaceId(name)).toBeNull();
  });

  it('chave embrulhada que não confere com o cofre atual: null', async () => {
    const { name, key, db } = await setup();
    fakeAuthenticator();
    await registerFaceId(key, name);
    const other = await createVault('654321');
    await saveHeader(db, other.header); // cofre trocado sem reembrulhar
    expect(await unlockWithFaceId(name)).toBeNull();
  });

  it('o get usa o mesmo sal PRF do create', async () => {
    const { name, key } = await setup();
    const auth = fakeAuthenticator();
    await registerFaceId(key, name);
    await unlockWithFaceId(name);
    const createSalt = (auth.create.mock.calls[0] as any)[0].publicKey.extensions.prf.eval.first;
    for (const call of auth.get.mock.calls as any[]) {
      expect(Array.from(call[0].publicKey.extensions.prf.eval.first)).toEqual(Array.from(createSalt));
    }
    expect(auth.get).toHaveBeenCalledTimes(2); // um no registro (PRF só na autenticação) e um no desbloqueio
  });

  it('PRF habilitado mas o Face ID cancelado no registro: false e nada guardado', async () => {
    const { name, key } = await setup();
    fakeAuthenticator({ failGet: true });
    expect(await registerFaceId(key, name)).toBe(false);
    expect(await hasFaceId(name)).toBe(false);
    expect(await unlockWithFaceId(name)).toBeNull();
  });

  it('user.id estável por cofre e excludeCredentials com a credencial já guardada', async () => {
    const a = await setup();
    const auth = fakeAuthenticator();
    await registerFaceId(a.key, a.name);
    await registerFaceId(a.key, a.name);
    const b = await setup();
    await registerFaceId(b.key, b.name);
    const pk = (i: number) => (auth.create.mock.calls[i] as any)[0].publicKey;
    expect(Array.from(pk(0).user.id)).toEqual(Array.from(pk(1).user.id));
    expect(Array.from(pk(0).user.id)).not.toEqual(Array.from(pk(2).user.id));
    expect(pk(0).excludeCredentials).toEqual([]);
    expect(pk(1).excludeCredentials).toHaveLength(1);
    expect(Array.from(pk(1).excludeCredentials[0].id)).toEqual([1, 2, 3, 4]);
  });
});

/** Registro de chamadas: no iPhone o Face ID só abre se a chamada WebAuthn for o primeiro passo assíncrono do toque. */
function callLog(auth: { create: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> }) {
  const log: string[] = [];
  const wrapCred = (fn: ReturnType<typeof vi.fn>, name: string) => {
    const impl = fn.getMockImplementation()!;
    fn.mockImplementation(async (...a: unknown[]) => { log.push(name); return impl(...a); });
  };
  wrapCred(auth.create, 'credentials.create');
  wrapCred(auth.get, 'credentials.get');
  const idbOpen = indexedDB.open.bind(indexedDB);
  vi.spyOn(indexedDB, 'open').mockImplementation((...a: Parameters<IDBFactory['open']>) => { log.push('indexedDB.open'); return idbOpen(...a); });
  for (const m of ['digest', 'importKey', 'deriveKey', 'unwrapKey', 'wrapKey', 'decrypt', 'encrypt', 'exportKey'] as const) {
    const orig = (crypto.subtle[m] as (...a: unknown[]) => unknown).bind(crypto.subtle);
    vi.spyOn(crypto.subtle, m).mockImplementation(((...a: unknown[]) => { log.push(`subtle.${m}`); return orig(...a); }) as never);
  }
  return log;
}

describe('Face ID dentro do toque (iPhone): a chamada WebAuthn vem antes de qualquer IndexedDB ou crypto.subtle', () => {
  it('destravar: com cabeçalho e registro já carregados, credentials.get é a primeira coisa', async () => {
    const { name, key } = await setup();
    const auth = fakeAuthenticator();
    expect(await registerFaceId(key, name)).toBe(true);
    const data = (await loadFaceIdUnlock(name))!;
    expect(data).not.toBeNull();
    const log = callLog(auth);
    const p = unlockWithFaceIdUsing(data);
    log.push('fim do trecho síncrono');
    expect(log.slice(0, 2)).toEqual(['credentials.get', 'fim do trecho síncrono']);
    const k = await p;
    expect(k).not.toBeNull();
    expect(log).toContain('subtle.unwrapKey');
    expect(await decrypt(k!, await encrypt(key, 'ok'))).toBe('ok');
  });

  it('destravar aceita um AbortSignal (um toque novo cancela a tentativa pendente)', async () => {
    const { name, key } = await setup();
    const auth = fakeAuthenticator();
    await registerFaceId(key, name);
    const data = (await loadFaceIdUnlock(name))!;
    const ctrl = new AbortController();
    await unlockWithFaceIdUsing(data, ctrl.signal);
    expect((auth.get.mock.calls.at(-1) as any)[0].signal).toBe(ctrl.signal);
  });

  it('registrar: credentials.create primeiro; só enabled no create pede um segundo toque para o get', async () => {
    const { name, key } = await setup();
    const auth = fakeAuthenticator();
    const prep = await prepareFaceIdRegistration(name);
    const log = callLog(auth);
    const p = registerFaceIdWith(prep, key);
    log.push('fim do trecho síncrono');
    expect(log.slice(0, 2)).toEqual(['credentials.create', 'fim do trecho síncrono']);
    const r = await p;
    expect(r.status).toBe('needsConfirm');
    expect(auth.get).not.toHaveBeenCalled(); // não gasta o mesmo toque com o get
    expect(await hasFaceId(name)).toBe(false);

    log.length = 0;
    const c = confirmFaceIdRegistration(prep, r as { status: 'needsConfirm'; credId: string }, key);
    log.push('fim do trecho síncrono');
    expect(log.slice(0, 2)).toEqual(['credentials.get', 'fim do trecho síncrono']);
    expect(await c).toBe(true);
    expect(await hasFaceId(name)).toBe(true);
    expect(await unlockWithFaceId(name)).not.toBeNull();
  });

  it('registrar: com a saída PRF já no create, termina num toque; sem PRF, unsupported', async () => {
    const { name, key } = await setup();
    fakeAuthenticator({ prfAtCreate: true });
    expect((await registerFaceIdWith(await prepareFaceIdRegistration(name), key)).status).toBe('ok');
    expect(await hasFaceId(name)).toBe(true);
    const other = await setup();
    fakeAuthenticator({ enabled: false, prf: null });
    expect((await registerFaceIdWith(await prepareFaceIdRegistration(other.name), other.key)).status).toBe('unsupported');
    expect(await hasFaceId(other.name)).toBe(false);
  });

  it('trocar PIN: com o registro já lido, credentials.get é o primeiro passo e devolve a saída PRF', async () => {
    const { name, key, db } = await setup();
    const auth = fakeAuthenticator();
    await registerFaceId(key, name);
    const rec = (await db.vaultGet<FaceIdRecord>(FACE_ID_RECORD))!;
    const log = callLog(auth);
    const p = faceIdPrfUsing(rec);
    log.push('fim do trecho síncrono');
    expect(log.slice(0, 2)).toEqual(['credentials.get', 'fim do trecho síncrono']);
    expect(new Uint8Array((await p)!)).toEqual(new Uint8Array(prfBytes(7)));
  });
});

describe('recadastrar Face ID (já existe um registro)', () => {
  /** O autenticador recusa criar de novo para uma credencial em excludeCredentials (InvalidStateError). */
  function strictAuthenticator(prfAtCreate = true) {
    const auth = fakeAuthenticator({ prfAtCreate });
    const impl = auth.create.getMockImplementation()!;
    auth.create.mockImplementation(async (...a: unknown[]) => {
      const pk = (a[0] as any).publicKey;
      if (pk.excludeCredentials?.length) throw new DOMException('já existe', 'InvalidStateError');
      return (impl as (...x: unknown[]) => ReturnType<typeof impl>)(...a);
    });
    return auth;
  }

  it('registrar de novo com o registro antigo: mensagem clara ("exists"), não "unsupported"', async () => {
    const { name, key } = await setup();
    strictAuthenticator();
    expect(await registerFaceId(key, name)).toBe(true);
    expect((await registerFaceIdWith(await prepareFaceIdRegistration(name), key)).status).toBe('exists');
    expect(await hasFaceId(name)).toBe(true); // o antigo continua valendo
  });

  it('recadastrar: o registro antigo não entra no excludeCredentials, create é o primeiro passo, e o novo fica', async () => {
    const { name, key } = await setup();
    const auth = strictAuthenticator();
    await registerFaceId(key, name);
    const prep = await prepareFaceIdRegistration(name);
    const log = callLog(auth);
    const p = registerFaceIdWith(prep, key, { replace: true });
    log.push('fim do trecho síncrono');
    expect(log.slice(0, 2)).toEqual(['credentials.create', 'fim do trecho síncrono']);
    expect((await p).status).toBe('ok');
    expect(await unlockWithFaceId(name)).not.toBeNull();
  });

  it('recadastrar quando o PRF só sai no segundo toque: o registro antigo sai na hora (a passkey dele foi trocada)', async () => {
    const { name, key } = await setup();
    strictAuthenticator(true);
    await registerFaceId(key, name);
    strictAuthenticator(false);
    const prep = await prepareFaceIdRegistration(name);
    const r = await registerFaceIdWith(prep, key, { replace: true });
    expect(r.status).toBe('needsConfirm');
    expect(await hasFaceId(name)).toBe(false);
    expect(await confirmFaceIdRegistration(prep, r as { status: 'needsConfirm'; credId: string }, key)).toBe(true);
    expect(await hasFaceId(name)).toBe(true);
  });
});
