import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, it, expect, vi } from 'vitest';
import { createVault, unlock } from '../src/data/vault';
import { deleteDatabase, openDb, openVaultStore, saveHeader, readHeader } from '../src/data/db';
import {
  backupExportedAt, backupProtection, exportBackup, importBackup, loadLastBackup, normalizePassphrase, recordBackup,
  PASSPHRASE_ITERATIONS, WrongBackupPassphrase, WrongBackupPin, WrongBackupSecret,
} from '../src/data/backup';
import { fromB64, toB64 } from '../src/data/vault';
import type { Txn } from '../src/core/model';
import { defaultSettings, type FixedBill, type Settings } from '../src/core/settings';
import { upcomingBills } from '../src/core/recurring';
import { applyCycleRule, cycleRuleAt } from '../src/core/budget';

let n = 0;
const fresh = () => `gastos-test-${n++}`;
const txn = (id: string, merchant: string): Txn => ({
  id, source: 'statement', kind: 'card', at: '2026-12-01T10:00', amount: -1000, currency: 'BRL',
  merchant, budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved',
});
const rule = { id: 'rule|[{"merchant":"temu"},{"category":"Compras"}]', match: { merchant: 'temu' }, set: { category: 'Compras' }, createdAt: 'x' };

async function vaultWith(pin: string, name = fresh()) {
  const { key, header } = await createVault(pin);
  const db = await openDb(key, name);
  await saveHeader(db, header);
  return { db, key, header, name };
}

async function dumpRaw(name: string): Promise<string> {
  const raw = await openDB(name);
  const parts: string[] = [];
  for (const s of ['txns', 'rules', 'settings', 'rates', 'meta']) {
    parts.push(JSON.stringify(await raw.getAllKeys(s)), JSON.stringify(await raw.getAll(s)));
  }
  raw.close();
  return parts.join('\n');
}

describe('db: chaves opacas', () => {
  it('nem chave nem valor no IndexedDB mostram texto, ids ou dias', async () => {
    const { db, name } = await vaultWith('123456');
    await db.putMany('txns', [txn('card|ABC123', 'TEMU')]);
    await db.putMany('rules', [rule]);
    await db.putMany('rates', [{ day: '2026-12-01', clp: 160 }]);
    await db.putMany('settings', [{ salary: 1 }]);
    const dump = await dumpRaw(name);
    for (const s of ['TEMU', 'Compras', 'card|', 'ABC123', 'rule|', 'merchant', '2026-12-01', 'main']) expect(dump).not.toContain(s);
    expect(await db.get('txns', 'card|ABC123')).toMatchObject({ merchant: 'TEMU' });
    expect(await db.get('txns', 'nao-existe')).toBeUndefined();
    expect(await db.get('rates', '2026-12-01')).toEqual({ day: '2026-12-01', clp: 160 });
    expect(await db.get('settings', 'main')).toEqual({ salary: 1 });
  });

  it('trocar blobs entre registros faz a leitura falhar', async () => {
    const { db, name } = await vaultWith('123456');
    await db.putMany('txns', [txn('a', 'TEMU'), txn('b', 'UBER')]);
    const raw = await openDB(name);
    const [k1, k2] = (await raw.getAllKeys('txns')) as string[];
    const r1 = await raw.get('txns', k1);
    const r2 = await raw.get('txns', k2);
    await raw.put('txns', { id: k1, sealed: r2.sealed });
    await raw.put('txns', { id: k2, sealed: r1.sealed });
    raw.close();
    await expect(db.getAll('txns')).rejects.toThrow();
  });

  it('blob de um store não abre em outro store', async () => {
    const { db, name } = await vaultWith('123456');
    await db.putMany('txns', [txn('a', 'TEMU')]);
    const raw = await openDB(name);
    const [k] = (await raw.getAllKeys('txns')) as string[];
    const r = await raw.get('txns', k);
    await raw.put('rules', r);
    raw.close();
    await expect(db.getAll('rules')).rejects.toThrow();
  });

  it('replaceStores({}) não faz nada', async () => {
    const { db } = await vaultWith('123456');
    await db.putMany('txns', [txn('a', 'TEMU')]);
    await db.replaceStores({});
    expect(await db.getAll('txns')).toHaveLength(1);
  });

  it('atomicidade: falha no segundo store mantém os dados antigos do primeiro', async () => {
    const { db } = await vaultWith('123456');
    await db.putMany('txns', [txn('old', 'TEMU')]);
    await expect(db.replaceStores({ txns: [txn('new', 'X')], rules: [{ semId: true }] })).rejects.toThrow();
    expect((await db.getAll<Txn>('txns')).map((t) => t.id)).toEqual(['old']);
  });

  it('close() fecha a conexão', async () => {
    const { db } = await vaultWith('123456');
    db.close();
    await expect(db.getAll('txns')).rejects.toThrow();
  });
});

describe('backup', () => {
  it('exporta, limpa, importa com o PIN certo e devolve os mesmos registros', async () => {
    const { db } = await vaultWith('123456');
    await db.putMany('txns', [txn('a', 'TEMU')]);
    await db.putMany('rates', [{ day: '2026-12-01', clp: 160, usd: 0.18 }]);
    await db.putMany('meta', [{ id: 'lastBackupAt', value: 'x' }]);
    const json = await exportBackup(db);
    expect(json).not.toContain('TEMU');
    expect(json).not.toContain('2026-12-01');
    const parsed = JSON.parse(json);
    expect(parsed.app).toBe('gastos');
    expect(parsed.version).toBe(2);
    expect(parsed.protection).toBe('pin');
    expect(parsed.vault.iterations).toBe(600000);
    await db.clearAll();
    expect(await db.getAll('txns')).toEqual([]);
    await importBackup(db, json, '123456');
    expect((await db.getAll<Txn>('txns'))[0].merchant).toBe('TEMU');
    expect(await db.getAll('rates')).toEqual([{ day: '2026-12-01', clp: 160, usd: 0.18 }]);
    expect(await db.getAll('meta')).toEqual([{ id: 'lastBackupAt', value: 'x' }]);
  });

  it('ajustes com "já paga", nome de quem recebe e "pode ser maior" vão e voltam; ajustes antigos sem eles também', async () => {
    const { db } = await vaultWith('123456');
    const base = defaultSettings();
    const bill: FixedBill = { id: 'c', name: 'Cartão', amount: 4990, dueDay: 8, payKind: 'pixOut', variable: false, fromCycle: '2026-12-04', payee: 'Banco Ficticio', flexible: true };
    const settings: Settings = { ...base, bills: [...base.bills, bill], paidMarks: [{ billId: 'c', due: '2026-12-08' }] };
    await db.putMany('settings', [settings]);
    const json = await exportBackup(db);
    await db.clearAll();
    await importBackup(db, json, '123456');
    const back = await db.get<Settings>('settings', 'main');
    expect(back).toEqual(settings);
    expect(upcomingBills('2026-12-09', [], back!)).toEqual([]);
    // ajustes de antes (sem os campos novos) seguem valendo como antes
    await db.putMany('settings', [defaultSettings()]);
    const old = await db.get<Settings>('settings', 'main');
    expect(old!.paidMarks).toBeUndefined();
    expect(upcomingBills('2026-12-09', [], { ...old!, bills: [...old!.bills, { ...bill, payee: undefined, flexible: undefined }] })[0]).toMatchObject({ paid: false, overdue: true });
  });

  it('ajustes com o ciclo sempre no mesmo dia vão e voltam; os antigos (sem o campo) abrem pelo salário', async () => {
    const { db } = await vaultWith('123456');
    const settings = applyCycleRule(defaultSettings(), { mode: 'fixed', day: 1 }, '2027-01-01');
    await db.putMany('settings', [settings]);
    const json = await exportBackup(db);
    await db.clearAll();
    await importBackup(db, json, '123456');
    const back = await db.get<Settings>('settings', 'main');
    expect(back).toEqual(settings);
    expect(cycleRuleAt(back!, '2027-01')).toEqual({ mode: 'fixed', day: 1 });
    expect(cycleRuleAt(back!, '2026-12')).toEqual({ mode: 'salary', day: 10 });
    expect(cycleRuleAt(defaultSettings(), '2027-01')).toEqual({ mode: 'salary', day: 10 });
  });

  for (const pinB of ['123456', '654321']) {
    it(`restaura em cofre novo (sal novo, PIN ${pinB === '123456' ? 'igual' : 'diferente'}) e reabre pelo cabeçalho`, async () => {
      const a = await vaultWith('123456');
      await a.db.putMany('txns', [txn('a', 'TEMU')]);
      await a.db.putMany('rules', [rule]);
      const json = await exportBackup(a.db);

      const b = await vaultWith(pinB);
      await b.db.putMany('txns', [txn('velho', 'UBER')]);
      await b.db.putMany('meta', [{ id: 'm', value: 1 }]);
      await importBackup(b.db, json, '123456');
      b.db.close();

      const raw = await openDB(b.name);
      const header = (await raw.get('vault', 'header'))!;
      raw.close();
      const key = await unlock(pinB, header);
      expect(key).not.toBeNull();
      const db2 = await openDb(key!, b.name);
      expect(await readHeader(db2)).toEqual(b.header);
      expect((await db2.getAll<Txn>('txns')).map((t) => t.id)).toEqual(['a']);
      expect(await db2.getAll('rules')).toEqual([rule]);
      expect(await db2.getAll('meta')).toEqual([]); // store ausente no arquivo é esvaziado
      expect(await db2.get('txns', 'a')).toMatchObject({ merchant: 'TEMU' });
      expect(await dumpRaw(b.name)).not.toContain('TEMU');
    });
  }

  it('PIN errado: erro claro e nada é apagado', async () => {
    const a = await vaultWith('123456');
    await a.db.putMany('txns', [txn('a', 'TEMU')]);
    const json = await exportBackup(a.db);
    const b = await vaultWith('654321');
    await b.db.putMany('txns', [txn('keep', 'UBER')]);
    await expect(importBackup(b.db, json, '654321')).rejects.toThrow('PIN não confere com o deste backup');
    expect((await b.db.getAll<Txn>('txns')).map((t) => t.id)).toEqual(['keep']);
  });

  it('versões e arquivos inválidos', async () => {
    const { db } = await vaultWith('123456');
    const obj = JSON.parse(await exportBackup(db));
    const imp = (o: unknown) => importBackup(db, typeof o === 'string' ? o : JSON.stringify(o), '123456');
    await expect(imp({ ...obj, version: 3 })).rejects.toThrow('Backup de uma versão mais nova do app');
    await expect(imp({ ...obj, protection: 'outra' })).rejects.toThrow('Arquivo de backup inválido');
    await expect(imp({ ...obj, protection: undefined })).rejects.toThrow('Arquivo de backup inválido');
    await expect(imp({ ...obj, version: 1.5 })).rejects.toThrow('Arquivo de backup inválido');
    await expect(imp({ ...obj, version: '1' })).rejects.toThrow('Arquivo de backup inválido');
    await expect(imp({ ...obj, version: undefined })).rejects.toThrow('Arquivo de backup inválido');
    await expect(imp({ ...obj, version: 0 })).rejects.toThrow('Arquivo de backup inválido');
    await expect(imp({ ...obj, app: 'outro' })).rejects.toThrow(/não é um backup/);
    await expect(imp('nao json')).rejects.toThrow('Arquivo de backup inválido');
    await expect(imp({ ...obj, vault: { ...obj.vault, iterations: 1 } })).rejects.toThrow('Arquivo de backup inválido');
  });

  it('arquivo truncado/corrompido não vira erro de PIN', async () => {
    const { db } = await vaultWith('123456');
    await db.putMany('txns', [txn('a', 'TEMU')]);
    const json = await exportBackup(db);
    await expect(importBackup(db, json.slice(0, json.length - 20), '123456')).rejects.toThrow('Arquivo de backup inválido');
    const obj = JSON.parse(json);
    obj.sealed.data = obj.sealed.data.slice(0, -4) + 'AAAA';
    await expect(importBackup(db, JSON.stringify(obj), '123456')).rejects.toThrow('Arquivo de backup inválido');
    expect(await db.getAll('txns')).toHaveLength(1);
  });
});

/** Backup no formato antigo (versão 1, só PIN), como o app gerava antes da senha do backup. */
async function oldPinBackup(db: Awaited<ReturnType<typeof vaultWith>>['db']): Promise<string> {
  const content: Record<string, unknown[]> = {};
  for (const s of ['txns', 'rules', 'settings', 'rates', 'meta'] as const) content[s] = await db.getAll(s);
  return JSON.stringify({ app: 'gastos', version: 1, exportedAt: '2026-12-01T12:00:00.000Z', vault: await readHeader(db), sealed: await db.sealBlob(content) });
}

const PASS = 'cavalo bateria grampo';
const SLOW = 60_000; // cada derivação da senha do backup custa 2.000.000 iterações

describe('backup com senha (opcional, mínimo 12 caracteres)', () => {
  it('ida e volta com a senha, inclusive num cofre novo com outro PIN', async () => {
    const a = await vaultWith('123456');
    await a.db.putMany('txns', [txn('a', 'TEMU')]);
    await a.db.putMany('rules', [rule]);
    const json = await exportBackup(a.db, PASS);
    expect(backupProtection(json)).toBe('passphrase');
    const b = await vaultWith('654321');
    await b.db.putMany('txns', [txn('velho', 'UBER')]);
    await importBackup(b.db, json, PASS);
    expect((await b.db.getAll<Txn>('txns')).map((t) => t.merchant)).toEqual(['TEMU']);
    expect(await b.db.getAll('rules')).toEqual([rule]);
    expect(await readHeader(b.db)).toEqual(b.header); // o PIN do app continua o de B
  }, SLOW);

  it('o backup antigo (versão 1, só PIN) ainda abre com o PIN', async () => {
    const a = await vaultWith('123456');
    await a.db.putMany('txns', [txn('a', 'TEMU')]);
    const json = await oldPinBackup(a.db);
    expect(backupProtection(json)).toBe('pin');
    const b = await vaultWith('654321');
    await importBackup(b.db, json, '123456');
    expect((await b.db.getAll<Txn>('txns')).map((t) => t.merchant)).toEqual(['TEMU']);
    await expect(importBackup(b.db, json, '000000')).rejects.toBeInstanceOf(WrongBackupPin);
  });

  it('sem senha, o arquivo novo continua só com PIN', async () => {
    const { db } = await vaultWith('123456');
    for (const p of [undefined, '']) {
      const json = await exportBackup(db, p);
      expect(backupProtection(json)).toBe('pin');
      expect(JSON.parse(json).kdf).toBeUndefined();
    }
    expect(backupProtection('{')).toBeNull();
    expect(backupProtection(JSON.stringify({ app: 'gastos', version: 2, protection: 'outra' }))).toBeNull();
  });

  it('senha errada: "Senha do backup incorreta.", erro que conta na espera, e nada muda', async () => {
    const a = await vaultWith('123456');
    await a.db.putMany('txns', [txn('a', 'TEMU')]);
    const json = await exportBackup(a.db, PASS);
    const b = await vaultWith('654321');
    await b.db.putMany('txns', [txn('keep', 'UBER')]);
    const err = await importBackup(b.db, json, 'cavalo bateria grampa').catch((e) => e);
    expect(err).toBeInstanceOf(WrongBackupPassphrase);
    expect(err).toBeInstanceOf(WrongBackupSecret);
    expect(err.message).toBe('Senha do backup incorreta.');
    // o PIN do cofre de origem não abre um backup com senha
    await expect(importBackup(b.db, json, '123456')).rejects.toBeInstanceOf(WrongBackupPassphrase);
    expect((await b.db.getAll<Txn>('txns')).map((t) => t.id)).toEqual(['keep']);
  }, SLOW);

  it('cabeçalho: só os parâmetros da derivação, nada em claro, nem o cabeçalho do PIN', async () => {
    const { db } = await vaultWith('123456');
    await db.putMany('txns', [txn('card|ABC123', 'TEMU')]);
    await db.putMany('rules', [rule]);
    await db.putMany('rates', [{ day: '2026-12-01', clp: 160 }]);
    const json = await exportBackup(db, PASS);
    for (const s of ['TEMU', 'ABC123', 'Compras', '2026-12-01', 'merchant', PASS, 'cavalo']) expect(json).not.toContain(s);
    const f = JSON.parse(json);
    expect(Object.keys(f).sort()).toEqual(['app', 'check', 'exportedAt', 'kdf', 'protection', 'sealed', 'version']);
    expect(f).toMatchObject({ app: 'gastos', version: 2, protection: 'passphrase' });
    expect(f.vault).toBeUndefined(); // o cabeçalho do cofre permitiria testar PINs offline
    expect(Object.keys(f.kdf).sort()).toEqual(['hash', 'iterations', 'name', 'salt']);
    expect(f.kdf).toMatchObject({ name: 'PBKDF2', hash: 'SHA-256', iterations: PASSPHRASE_ITERATIONS });
    expect(PASSPHRASE_ITERATIONS).toBe(2_000_000);
    expect(fromB64(f.kdf.salt)).toHaveLength(16);
    expect(fromB64(f.check.iv)).toHaveLength(12);
    expect(fromB64(f.sealed.iv)).toHaveLength(12);
    // sal e IVs novos a cada exportação
    const g = JSON.parse(await exportBackup(db, PASS));
    expect(g.kdf.salt).not.toBe(f.kdf.salt);
    expect(g.sealed.iv).not.toBe(f.sealed.iv);
    expect(g.check.iv).not.toBe(f.check.iv);
  }, SLOW);

  it('senha com menos de 12 caracteres é recusada (exportar) e nem é tentada (importar)', async () => {
    const { db } = await vaultWith('123456');
    await expect(exportBackup(db, 'abcdefghijk')).rejects.toThrow('A senha do backup precisa ter pelo menos 12 caracteres');
    const json = await exportBackup(db, 'abcdefghijkl');
    const spy = vi.spyOn(globalThis.crypto.subtle, 'deriveKey');
    try {
      await expect(importBackup(db, json, 'abcdefghijk')).rejects.toBeInstanceOf(WrongBackupPassphrase);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  }, SLOW);

  it('arquivo com senha adulterado: iterações fora do padrão, sal curto ou dados cortados = arquivo inválido', async () => {
    const { db } = await vaultWith('123456');
    const obj = JSON.parse(await exportBackup(db, PASS));
    const imp = (o: unknown) => importBackup(db, JSON.stringify(o), PASS);
    await expect(imp({ ...obj, kdf: { ...obj.kdf, iterations: 1e12 } })).rejects.toThrow('Arquivo de backup inválido');
    await expect(imp({ ...obj, kdf: { ...obj.kdf, salt: 'AAAA' } })).rejects.toThrow('Arquivo de backup inválido');
    await expect(imp({ ...obj, check: undefined })).rejects.toThrow('Arquivo de backup inválido');
    await expect(imp({ ...obj, sealed: { ...obj.sealed, data: obj.sealed.data.slice(0, -4) + 'AAAA' } })).rejects.toThrow('Arquivo de backup inválido');
  }, SLOW);

  it('cabeçalho autenticado: outra data ou outro sal (válido) no arquivo com senha não restaura', async () => {
    const a = await vaultWith('123456');
    await a.db.putMany('txns', [txn('a', 'TEMU')]);
    const obj = JSON.parse(await exportBackup(a.db, PASS));
    const b = await vaultWith('654321');
    await b.db.putMany('txns', [txn('keep', 'UBER')]);
    const imp = (o: unknown) => importBackup(b.db, JSON.stringify(o), PASS);
    const otherSalt = toB64(globalThis.crypto.getRandomValues(new Uint8Array(16)));
    await expect(imp({ ...obj, exportedAt: '2020-01-01T00:00:00.000Z' })).rejects.toThrow();
    await expect(imp({ ...obj, kdf: { ...obj.kdf, salt: otherSalt } })).rejects.toThrow();
    await expect(imp({ ...obj, exportedAt: 123 })).rejects.toThrow('Arquivo de backup inválido');
    expect((await b.db.getAll<Txn>('txns')).map((t) => t.id)).toEqual(['keep']);
    await imp(obj); // o original continua abrindo
    expect((await b.db.getAll<Txn>('txns')).map((t) => t.id)).toEqual(['a']);
  }, SLOW);

  it('check/sealed malformados (base64, IV ≠ 12 bytes, dado < 16 bytes): arquivo inválido, sem derivar nem contar', async () => {
    const { db } = await vaultWith('123456');
    const obj = JSON.parse(await exportBackup(db, PASS));
    const pin = JSON.parse(await exportBackup(db));
    const bad = [
      { iv: '***', data: obj.sealed.data },
      { iv: toB64(new Uint8Array(16)), data: obj.sealed.data },
      { iv: obj.sealed.iv, data: toB64(new Uint8Array(15)) },
      { iv: obj.sealed.iv, data: 'não é base64' },
    ];
    const derive = vi.spyOn(globalThis.crypto.subtle, 'deriveKey');
    try {
      for (const s of bad) {
        for (const o of [{ ...obj, check: s }, { ...obj, sealed: s }, { ...pin, sealed: s }]) {
          const err = await importBackup(db, JSON.stringify(o), o.protection === 'pin' ? '123456' : PASS).catch((e) => e);
          expect(err).not.toBeInstanceOf(WrongBackupSecret);
          expect(err.message).toBe('Arquivo de backup inválido');
        }
      }
      expect(derive).not.toHaveBeenCalled();
    } finally {
      derive.mockRestore();
    }
  }, SLOW);

  it('pontuação "inteligente" do iPhone: aspas curvas e travessões valem o mesmo que os do teclado comum', async () => {
    expect(normalizePassphrase('it’s ‘a’ “b” x—y z–w')).toBe(`it's 'a' "b" x--y z-w`);
    const { db } = await vaultWith('123456');
    await db.putMany('txns', [txn('a', 'TEMU')]);
    const json = await exportBackup(db, 'it’s a “long” pass—phrase');
    await db.clearAll();
    await importBackup(db, json, `it's a "long" pass--phrase`);
    expect((await db.getAll<Txn>('txns')).map((t) => t.id)).toEqual(['a']);
  }, SLOW);

  it('senha só de espaços ou de um caractere repetido é recusada', async () => {
    const { db } = await vaultWith('123456');
    for (const p of [' '.repeat(12), ' \t'.repeat(8), 'a'.repeat(12)]) {
      await expect(exportBackup(db, p)).rejects.toThrow('Use uma senha com mais variedade');
    }
  });

  it('nada derivado da senha é gravado: banco igual depois de exportar, chave não extraível, nada no localStorage', async () => {
    const { db, name, header } = await vaultWith('123456');
    await db.putMany('txns', [txn('a', 'TEMU')]);
    const writes: string[] = [];
    const g = globalThis as { localStorage?: unknown };
    const prev = g.localStorage;
    g.localStorage = { getItem: () => null, setItem: (k: string, v: string) => void writes.push(`${k}=${v}`), removeItem: (k: string) => void writes.push(k) };
    const derive = vi.spyOn(globalThis.crypto.subtle, 'deriveKey');
    try {
      const before = await dumpRaw(name);
      const json = await exportBackup(db, PASS);
      expect(await dumpRaw(name)).toBe(before);
      await importBackup(db, json, PASS);
      expect(await dumpRaw(name)).not.toContain(PASS);
      expect(await readHeader(db)).toEqual(header);
      const keys = await Promise.all(derive.mock.results.map((r) => r.value as Promise<CryptoKey>));
      const passKeys = derive.mock.calls.flatMap((c, i) => ((c[0] as Pbkdf2Params).iterations === PASSPHRASE_ITERATIONS ? [keys[i]] : []));
      expect(passKeys).toHaveLength(2);
      for (const k of passKeys) expect(k.extractable).toBe(false);
      expect(writes).toEqual([]);
    } finally {
      derive.mockRestore();
      g.localStorage = prev;
    }
  }, SLOW);
});

describe('data do último backup, PIN errado e apagar tudo', () => {
  it('a data do backup fica no cofre (meta) e volta ao ler', async () => {
    const { db } = await vaultWith('123456');
    expect(await loadLastBackup(db)).toBeUndefined();
    await recordBackup(db, '2026-12-13');
    expect(await loadLastBackup(db)).toBe('2026-12-13');
    expect(await dumpRaw(db.name)).not.toContain('2026-12-13');
  });

  it('PIN errado do backup é um erro próprio (para contar na espera); o arquivo diz quando foi feito', async () => {
    const { db } = await vaultWith('123456');
    const json = await exportBackup(db);
    await expect(importBackup(db, json, '000000')).rejects.toBeInstanceOf(WrongBackupPin);
    await expect(importBackup(db, '{', '123456')).rejects.not.toBeInstanceOf(WrongBackupPin);
    expect(backupExportedAt(json)).toBe(JSON.parse(json).exportedAt);
    expect(backupExportedAt('{')).toBeUndefined();
  });

  it('deleteDatabase apaga o banco inteiro: cabeçalho, Face ID e dados', async () => {
    const { db, name } = await vaultWith('123456');
    await db.putMany('txns', [txn('a', 'TEMU')]);
    await db.vaultPut('faceid', { v: 1, credId: 'x', wrapped: 'y' });
    db.close();
    await deleteDatabase(name);
    const v = await openVaultStore(name);
    expect(await v.header()).toBeUndefined();
    expect(await v.vaultGet('faceid')).toBeUndefined();
    v.close();
    const raw = await openDB(name);
    expect(await raw.count('txns')).toBe(0);
    raw.close();
  });
});
