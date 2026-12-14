// Estimativa em R$ gravada depois de um registro: a gravação relê as linhas na vez dela. Um comprovante unido à linha
// do extrato (BRL exato) não volta a ser estimado, e um falado que foi unido (e apagado) não ressuscita.
import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import type { Txn } from '../src/core/model';
import type { KnownRate } from '../src/core/fx';
import { estimateMissing } from '../src/core/estimate';
import { changedTxns, saveEntry, saveEstimates } from '../src/data/entries';
import { createVault } from '../src/data/vault';
import { openDb } from '../src/data/db';

let n = 0;
const known: KnownRate[] = [{ day: '2026-12-01', currency: 'CLP', perBrl: 170, source: 'market' }];
const row = (o: Partial<Txn>): Txn => ({
  id: `Compra no cartão|${n++}`, source: 'statement', kind: 'card', at: '2026-12-12T15:00', amount: -1621345, currency: 'CLP',
  budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved', ...o,
});

async function freshDb() {
  const { key } = await createVault('123456');
  return openDb(key, `gastos-estimate-${n++}`);
}

describe('estimativa gravada ao mesmo tempo que um registro', () => {
  it('não apaga o BRL exato do comprovante unido à linha do extrato', async () => {
    const db = await freshDb();
    const stmt = row({});
    await db.putMany('txns', [stmt]);
    const snapshot = [stmt];
    const changed = changedTxns(snapshot, estimateMissing(snapshot, known)); // calculado sobre o estado antigo
    expect(changed).toHaveLength(1);

    const receipt: Txn = {
      id: 'r-1', source: 'receipt', kind: 'card', at: '2026-12-12T15:06', amount: -1621345, currency: 'CLP',
      brl: -9432, brlSource: 'exact', rate: 171.88, rateSource: 'receipt', budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved',
    };
    const coverage = [{ from: '2026-12-01', to: '2026-12-31' }];
    const save = saveEntry(db, snapshot, receipt, undefined, { coverage });
    const est = saveEstimates(db, changed.map((t) => t.id), known); // na fila, depois do registro
    const [res, written] = await Promise.all([save, est]);
    expect(res.mergedInto).toBe(stmt.id);
    expect(written).toEqual([]); // a linha já tem o BRL exato: nada a estimar
    const got = (await db.get<Txn>('txns', stmt.id))!;
    expect(got).toMatchObject({ brl: -9432, brlSource: 'exact' });
    db.close();
  });

  it('não ressuscita o falado que foi unido ao comprovante', async () => {
    const db = await freshDb();
    const voice: Txn = {
      id: 'v-1', source: 'voice', kind: 'card', at: '2026-12-12T15:00', amount: -1581800, currency: 'CLP',
      budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved',
    };
    await db.putMany('txns', [voice]);
    const snapshot = [voice];
    const changed = changedTxns(snapshot, estimateMissing(snapshot, known));
    const receipt: Txn = {
      id: 'r-2', source: 'receipt', kind: 'card', at: '2026-12-12T15:06', amount: -1621345, currency: 'CLP',
      brl: -9432, brlSource: 'exact', budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved',
    };
    const save = saveEntry(db, snapshot, receipt);
    const est = saveEstimates(db, changed.map((t) => t.id), known);
    const [res] = await Promise.all([save, est]);
    expect(res.mergedInto).toBe('r-2');
    expect((await db.getAll<Txn>('txns')).map((t) => t.id)).toEqual(['r-2']);
    db.close();
  });

  it('o que ainda precisa de estimativa é gravado com a versão atual da linha', async () => {
    const db = await freshDb();
    const stmt = row({});
    await db.putMany('txns', [stmt]);
    await db.applyChanges({ txns: { put: [{ ...stmt, category: 'Viagem' }] } }); // mudou depois do retrato
    const written = await saveEstimates(db, [stmt.id], known);
    expect(written).toHaveLength(1);
    expect((await db.get<Txn>('txns', stmt.id))!).toMatchObject({ category: 'Viagem', brlSource: 'estimate', brl: -9683 });
    db.close();
  });
});
