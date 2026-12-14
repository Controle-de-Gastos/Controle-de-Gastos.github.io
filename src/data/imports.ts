// Gravar o resultado de uma importação (e de cada confirmação em grupo) numa só transação; ler regras e cobertura.
import type { Db } from './db';
import type { Coverage } from '../core/model';
import type { Rule } from '../core/rules';
import type { ImportState } from '../core/importFlow';

/** Registro do store 'meta' com os intervalos cobertos por extratos importados. */
export const COVERAGE_ID = 'coverage';
interface CoverageRecord { id: typeof COVERAGE_ID; ranges: Coverage[] }

export async function loadImportState(db: Db): Promise<{ rules: Rule[]; coverage: Coverage[] }> {
  const [rules, cov] = await Promise.all([db.getAll<Rule>('rules'), db.get<Partial<CoverageRecord>>('meta', COVERAGE_ID)]);
  return { rules, coverage: Array.isArray(cov?.ranges) ? cov.ranges : [] };
}

/** O que mudou entre duas listas com id: o que gravar e o que apagar. */
function diff<T extends { id: string }>(before: T[], after: T[]): { put: T[]; remove: string[] } {
  const old = new Map(before.map((x) => [x.id, x]));
  const kept = new Set(after.map((x) => x.id));
  const put = after.filter((x) => {
    const o = old.get(x.id);
    return o !== x && JSON.stringify(o) !== JSON.stringify(x);
  });
  return { put, remove: before.filter((x) => !kept.has(x.id)).map((x) => x.id) };
}

/** Grava `after` sobre `before` (lançamentos, regras, ajustes e cobertura) com um único applyChanges. */
export async function saveImport(db: Db, before: ImportState, after: ImportState): Promise<void> {
  await db.applyChanges({
    txns: diff(before.txns, after.txns),
    rules: diff(before.rules, after.rules),
    ...(after.settings !== before.settings ? { settings: { put: [after.settings] } } : {}),
    ...(JSON.stringify(after.coverage) !== JSON.stringify(before.coverage)
      ? { meta: { put: [{ id: COVERAGE_ID, ranges: after.coverage } satisfies CoverageRecord] } }
      : {}),
  });
}
