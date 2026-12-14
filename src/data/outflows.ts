// Gravar a classe escolhida para saídas sem classe (Hoje › "N saídas sem classe"): as linhas e as regras são lidas na
// vez da gravação (applyChanges com função), então nada do que outra gravação acabou de fazer se perde e uma linha
// apagada ou unida nesse meio-tempo não volta.
import type { Db } from './db';
import type { Txn } from '../core/model';
import type { Rule } from '../core/rules';
import { classifyOutflows, type OutflowChoice } from '../core/outflows';
import { changedTxns } from './entries';

export async function saveOutflowClasses(db: Db, ids: string[], choice: OutflowChoice, opts: { remember?: boolean; now: string }): Promise<void> {
  await db.applyChanges(async () => {
    const rows = (await Promise.all(ids.map((id) => db.get<Txn>('txns', id)))).filter((t): t is Txn => !!t);
    const rulesBefore = opts.remember ? await db.getAll<Rule>('rules') : [];
    const res = classifyOutflows(rows, rulesBefore, ids, choice, opts);
    const kept = new Set(res.rules.map((r) => r.id));
    const gone = rulesBefore.filter((r) => !kept.has(r.id)).map((r) => r.id);
    const newRules = res.rules.filter((r) => !rulesBefore.includes(r));
    return {
      txns: { put: changedTxns(rows, res.txns) },
      ...(newRules.length || gone.length ? { rules: { put: newRules, remove: gone } } : {}),
    };
  });
}
