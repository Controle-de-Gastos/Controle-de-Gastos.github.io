import { describe, it, expect, vi } from 'vitest';
import 'fake-indexeddb/auto';
import {
  backupCounts, backupFile, backupFileError, INVALID_FILE, passphraseError, restoreWithSecret, shareBackup, type RestoreIo,
} from '../src/ui/backupRestore';
import { exportBackup, importBackup, WrongBackupPin } from '../src/data/backup';
import { afterFailure, clearLockout, effectiveWait, FREE_ATTEMPTS, loadLockout, saveLockout } from '../src/data/lockout';
import { createVault } from '../src/data/vault';
import { openDb, saveHeader } from '../src/data/db';
import type { Txn } from '../src/core/model';

const PASS = 'cavalo bateria grampo';
let n = 0;
async function vaultWith(pin: string) {
  const { key, header } = await createVault(pin);
  const db = await openDb(key, `gastos-restore-test-${n++}`);
  await saveHeader(db, header);
  return { db };
}
const txn = (id: string): Txn => ({
  id, source: 'statement', kind: 'card', at: '2026-12-01T10:00', amount: -1000, currency: 'BRL',
  merchant: 'LOJA TESTE', budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved',
});

/** Espera de PIN como a tela usa (useLockout), sobre um armazenamento em memória e um relógio fixo. */
let k = 0;
function memoryIo(restore: (pin: string) => Promise<void>): RestoreIo & { calls: string[] } {
  const vault = `v${k++}:backup`; // a espera também tem uma cópia em memória por cofre
  const mem = new Map<string, string>();
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  const now = 1_000_000;
  const calls: string[] = [];
  return {
    calls,
    waitMs: () => effectiveWait(loadLockout(vault, storage), now, 0),
    fail: () => saveLockout(afterFailure(loadLockout(vault, storage), now), vault, storage),
    reset: () => clearLockout(vault, storage),
    restore: (pin) => { calls.push(pin); return restore(pin); },
  };
}

describe('restaurar backup: PIN e espera', () => {
  it('PIN errado conta na espera; esperando, o PIN nem é conferido', async () => {
    const io = memoryIo(async (pin) => { if (pin !== '123456') throw new WrongBackupPin(); });
    for (let i = 0; i < FREE_ATTEMPTS; i++) expect(await restoreWithSecret('000000', io)).toEqual({ k: 'wrong' });
    expect(io.waitMs()).toBeGreaterThan(0);
    expect(await restoreWithSecret('123456', io)).toEqual({ k: 'locked' });
    expect(io.calls).toHaveLength(FREE_ATTEMPTS); // o certo, durante a espera, nem chegou a ser tentado
  });

  it('PIN certo zera a espera; outro erro não conta e não altera nada', async () => {
    const io = memoryIo(async (pin) => { if (pin === '999999') throw new Error('Backup corrompido'); if (pin !== '123456') throw new WrongBackupPin(); });
    expect(await restoreWithSecret('000000', io)).toEqual({ k: 'wrong' });
    expect(await restoreWithSecret('999999', io)).toEqual({ k: 'error', message: 'Backup corrompido. Nada foi alterado.' });
    expect(await restoreWithSecret('123456', io)).toEqual({ k: 'ok' });
    expect(io.waitMs()).toBe(0);
  });

  it('senha do backup errada conta na mesma espera dos PINs errados (por cofre); esperando, nem é conferida', async () => {
    const a = await vaultWith('123456');
    await a.db.putMany('txns', [txn('a')]);
    const json = await exportBackup(a.db, PASS);
    expect(backupFileError(json)).toBeNull();
    const b = await vaultWith('654321');
    const io = memoryIo((secret) => importBackup(b.db, json, secret));
    for (let i = 0; i < FREE_ATTEMPTS - 1; i++) io.fail(); // PINs errados de antes, no mesmo cofre
    expect(io.waitMs()).toBe(0);
    expect(await restoreWithSecret('cavalo bateria grampa', io)).toEqual({ k: 'wrong' });
    expect(io.waitMs()).toBeGreaterThan(0);
    expect(await restoreWithSecret(PASS, io)).toEqual({ k: 'locked' });
    expect(io.calls).toEqual(['cavalo bateria grampa']);
    expect(await b.db.getAll('txns')).toEqual([]);
  }, 60_000);

  it('arquivo com senha malformado: "Arquivo de backup inválido" e não conta', async () => {
    const io = memoryIo(async () => { throw new Error(INVALID_FILE); });
    expect(await restoreWithSecret(PASS, io)).toEqual({ k: 'error', message: 'Arquivo de backup inválido. Nada foi alterado.' });
    expect(io.waitMs()).toBe(0);
  });

  it('senha do backup ao exportar: opcional, mínimo 12 caracteres, confirmada', () => {
    expect(passphraseError('', '')).toBeNull();
    expect(passphraseError('abcdefghijk', 'abcdefghijk')).toBe('A senha do backup precisa ter pelo menos 12 caracteres.');
    expect(passphraseError(PASS, 'cavalo bateria')).toBe('As duas senhas não são iguais.');
    expect(passphraseError('', 'x')).toBe('As duas senhas não são iguais.');
    expect(passphraseError(PASS, PASS)).toBeNull();
    expect(passphraseError('ação'.repeat(3), 'ação'.repeat(3))).toBeNull(); // 12 caracteres, não bytes
    expect(passphraseError(' '.repeat(12), ' '.repeat(12))).toBe('Use uma senha com mais variedade.');
    expect(passphraseError('x'.repeat(14), 'x'.repeat(14))).toBe('Use uma senha com mais variedade.');
    // a confirmação compara as formas normalizadas (aspas curvas = retas; acento composto = decomposto)
    expect(passphraseError('it’s a long one', "it's a long one")).toBeNull();
    expect(passphraseError('ação ação ação', 'ação ação ação')).toBeNull();
  });

  it('arquivo ilegível ou cortado: "Arquivo de backup inválido"', () => {
    expect(backupFileError('{"v":1,"exportedAt":"2026-12-13T10:00:00Z","data":')).toBe('Arquivo de backup inválido');
    expect(backupFileError('não é json')).toBe('Arquivo de backup inválido');
    expect(backupFileError('{"foo":1}')).toBe('Arquivo de backup inválido');
  });
});

describe('exportar backup: preparar e, noutro toque, compartilhar', () => {
  const abort = () => Object.assign(new Error('cancelado'), { name: 'AbortError' });
  const file = () => backupFile('{}', 'backup-gastos-2026-12-13.json');

  it('o arquivo é preparado antes (com o nome do backup)', () => {
    expect(file().name).toBe('backup-gastos-2026-12-13.json');
    expect(file().type).toBe('application/json');
  });

  it('a folha de compartilhar é a primeira coisa do toque; cancelar não conta', async () => {
    const log: string[] = [];
    const dl = vi.fn();
    const nav = { canShare: () => true, share: async (d: { files: File[] }) => { log.push(`share ${d.files[0].name}`); } };
    const p = shareBackup(file(), nav, true, dl);
    log.push('fim do trecho síncrono');
    expect(log).toEqual(['share backup-gastos-2026-12-13.json', 'fim do trecho síncrono']);
    expect(await p).toBe('shared');
    expect(await shareBackup(file(), { canShare: () => true, share: async () => { throw abort(); } }, false, dl)).toBe('cancelled');
    expect(dl).not.toHaveBeenCalled();
  });

  it('no navegador (fora da tela de início), sem folha ou se ela recusar, baixa', async () => {
    const dl = vi.fn();
    expect(await shareBackup(file(), undefined, false, dl)).toBe('downloaded');
    expect(await shareBackup(file(), { canShare: () => false, share: async () => {} }, false, dl)).toBe('downloaded');
    expect(await shareBackup(file(), { canShare: () => true, share: async () => { throw new Error('NotAllowed'); } }, false, dl)).toBe('downloaded');
    expect(dl).toHaveBeenCalledTimes(3);
  });

  it('app na tela de início: o download não funciona, então não finge (não conta como backup)', async () => {
    const dl = vi.fn();
    expect(await shareBackup(file(), undefined, true, dl)).toBe('unsupported');
    expect(await shareBackup(file(), { canShare: () => false, share: async () => {} }, true, dl)).toBe('unsupported');
    expect(await shareBackup(file(), { canShare: () => true, share: async () => { throw new Error('NotAllowed'); } }, true, dl)).toBe('failed');
    expect(dl).not.toHaveBeenCalled();
    expect((['shared', 'downloaded', 'cancelled', 'unsupported', 'failed'] as const).map(backupCounts)).toEqual([true, true, false, false, false]);
  });
});
