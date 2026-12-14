import 'fake-indexeddb/auto';
import { describe, it, expect, vi } from 'vitest';
import { createVault, unlock } from '../src/data/vault';
import { openDb, readHeader, saveHeader } from '../src/data/db';
import { changePin } from '../src/data/rekey';
import { exportBackup, importBackup } from '../src/data/backup';
import { clearNetLog, loggedFetch, netLog } from '../src/core/netlog';
import { fetchMarketRateResult } from '../src/core/fx';
import { acceptOcr, forgetOcr, ocrAccepted } from '../src/ui/ocrConsent';

let n = 0;
const txn = (id: string) => ({ id, merchant: `LOJA ${id}`, amount: -1000 });

async function seeded() {
  const name = `gastos-queue-${n++}`;
  const { key, header } = await createVault('123456');
  const db = await openDb(key, name);
  await saveHeader(db, header);
  await db.applyChanges({ txns: { put: [txn('a'), txn('b')] }, meta: { put: [{ id: 'm', v: 1 }] } });
  return { name, db };
}

describe('troca de PIN e gravações', () => {
  it('gravação pedida durante a troca é recusada; reabre com o PIN novo e tudo decifra', async () => {
    const { name, db } = await seeded();
    const rekey = changePin(db, '654321');
    const during = db.applyChanges({ txns: { put: [txn('c')] } });
    const rate = db.applyChanges(async () => ({ rates: { put: [{ day: '2026-12-12', known: [] }] } }));
    await expect(during).rejects.toThrow();
    await expect(rate).rejects.toThrow();
    const { key } = await rekey;
    await expect(db.applyChanges({ txns: { put: [txn('d')] } })).rejects.toThrow(); // depois da troca, este Db não grava mais
    await expect(db.replaceStores({ txns: [txn('e')] })).rejects.toThrow();
    db.close();

    const k = await unlock('654321', (await readHeader(await openDb(key, name)))!);
    const db2 = await openDb(k!, name);
    expect((await db2.getAll<{ id: string }>('txns')).map((t) => t.id).sort()).toEqual(['a', 'b']);
    for (const s of ['rules', 'settings', 'rates', 'meta'] as const) await expect(db2.getAll(s)).resolves.toBeDefined();
    db2.close();
  });

  it('troca que falha não deixa o Db morto', async () => {
    const { db } = await seeded();
    // força a falha: um registro que não decifra
    const { openDB } = await import('idb');
    const raw = await openDB(db.name);
    const k = ((await raw.getAllKeys('txns')) as string[])[0];
    const rec = await raw.get('txns', k);
    await raw.put('txns', { ...rec, sealed: { ...rec.sealed, data: rec.sealed.data.slice(0, -4) + 'AAAA' } });
    raw.close();
    await expect(changePin(db, '654321')).rejects.toThrow();
    await expect(db.applyChanges({ meta: { put: [{ id: 'm2', v: 2 }] } })).resolves.toBeUndefined();
    db.close();
  });

  it('gravar depois de fechar é recusado', async () => {
    const { db } = await seeded();
    db.close();
    await expect(db.applyChanges({ txns: { put: [txn('z')] } })).rejects.toThrow();
  });
});

describe('restaurar backup e gravações', () => {
  it('a gravação pedida depois da troca dos stores vem depois dela, inteira (não some no meio)', async () => {
    const { db } = await seeded();
    const restore = db.replaceStores({ txns: Array.from({ length: 150 }, (_, i) => txn(`x${i}`)) });
    const after = db.applyChanges({ txns: { put: [txn('late')] } });
    await Promise.all([restore, after]);
    const ids = (await db.getAll<{ id: string }>('txns')).map((t) => t.id);
    expect(ids).toHaveLength(151);
    expect(ids).toContain('late');
    db.close();
  });

  it('restaurar: o que foi gravado antes da troca some inteiro; o resultado é o backup e tudo decifra', async () => {
    const { db } = await seeded();
    await db.applyChanges({ txns: { put: Array.from({ length: 50 }, (_, i) => txn(`x${i}`)) } });
    const json = await exportBackup(db);
    const restore = importBackup(db, json, '123456');
    const during = db.applyChanges({ txns: { put: [txn('during')] } });
    await Promise.all([restore, during]);
    const ids = (await db.getAll<{ id: string }>('txns')).map((t) => t.id);
    expect(ids).toHaveLength(52);
    expect(ids).not.toContain('during');
    db.close();
  });
});

describe('cotação sem rede e apagar tudo', () => {
  it('distingue sem rede (para e tenta depois) de cotação inexistente (não tenta de novo)', async () => {
    expect(await fetchMarketRateResult('2026-12-20', 'CLP', async () => { throw new TypeError('Failed to fetch'); })).toEqual({ error: 'network' });
    expect(await fetchMarketRateResult('2026-12-20', 'CLP', async () => new Response('x', { status: 404 }))).toEqual({ error: 'missing' });
    expect(await fetchMarketRateResult('2026-12-20', 'CLP', async () => new Response(JSON.stringify({ brl: { clp: 176.1 } })))).toEqual({ rate: 176.1 });
    // uma fonte fora do ar e a outra sem o dia: não é falta de rede
    let i = 0;
    expect(await fetchMarketRateResult('2026-12-20', 'CLP', async () => { if (i++ === 0) throw new TypeError('x'); return new Response('x', { status: 404 }); })).toEqual({ error: 'missing' });
  });

  it('apagar tudo limpa o registro de acessos e o aceite do leitor', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}'));
    await loggedFetch('https://cdn.jsdelivr.net/x');
    vi.unstubAllGlobals();
    expect(netLog().length).toBeGreaterThan(0);
    clearNetLog();
    expect(netLog()).toEqual([]);

    const store = new Map<string, string>();
    const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    (globalThis as { localStorage?: unknown }).localStorage = ls;
    try {
      acceptOcr();
      expect(ocrAccepted()).toBe(true);
      forgetOcr();
      expect(ocrAccepted()).toBe(false);
      expect(store.size).toBe(0);
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});

describe('lote de cotações', () => {
  it('saveRates grava o lote de uma vez, sem perder a taxa que já estava no dia', async () => {
    const { saveRate, saveRates, loadRates } = await import('../src/data/entries');
    const { db } = await seeded();
    await saveRate(db, { day: '2026-12-10', currency: 'CLP', perBrl: 171, source: 'receipt' });
    await saveRates(db, [
      { day: '2026-12-10', currency: 'CLP', perBrl: 174, source: 'market' },
      { day: '2026-12-10', currency: 'USD', perBrl: 0.18, source: 'market' },
      { day: '2026-12-11', currency: 'CLP', perBrl: 175, source: 'market' },
    ]);
    expect((await loadRates(db)).map((r) => `${r.day}/${r.currency}/${r.source}`).sort()).toEqual([
      '2026-12-10/CLP/market', '2026-12-10/CLP/receipt', '2026-12-10/USD/market', '2026-12-11/CLP/market',
    ]);
    db.close();
  });
});
