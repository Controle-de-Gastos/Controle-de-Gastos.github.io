// Gravar um registro falado/comprovante (unido ao par que já existir), as taxas de câmbio conhecidas e a
// estimativa em R$ que elas permitem.
import type { Db } from './db';
import type { Coverage, Txn } from '../core/model';
import type { KnownRate } from '../core/fx';
import { attachEntry, findDuplicateReceipt } from '../core/reconcile';
import { estimateMissing } from '../core/estimate';
import { learnRule, type Rule } from '../core/rules';

/** Registro do store 'rates' (chave `day`): as taxas conhecidas daquele dia, no máximo uma por moeda e fonte. */
export interface DayRates { day: string; known: KnownRate[] }

export async function loadRates(db: Db): Promise<KnownRate[]> {
  const days = await db.getAll<Partial<DayRates>>('rates');
  return days.flatMap((d) => (Array.isArray(d?.known) ? d.known : []));
}

/** A lista com a taxa nova no lugar da do mesmo dia, moeda e fonte. */
export function mergeRate(list: KnownRate[], r: KnownRate): KnownRate[] {
  return [...list.filter((k) => !(k.day === r.day && k.currency === r.currency && k.source === r.source)), r];
}

/** O registro do dia com a taxa nova. */
export function withRate(rec: DayRates | undefined, r: KnownRate): DayRates {
  return { day: r.day, known: mergeRate(Array.isArray(rec?.known) ? rec!.known : [], r) };
}

/** Os lançamentos que mudaram (para gravar só eles). */
export function changedTxns(before: Txn[], after: Txn[]): Txn[] {
  const old = new Map(before.map((t) => [t.id, t]));
  return after.filter((t) => old.get(t.id) !== t);
}

/** O registro do dia é lido já na vez da gravação: duas taxas do mesmo dia gravadas juntas ficam as duas. */
const rateRecord = async (db: Db, r: KnownRate) => withRate(await db.get<DayRates>('rates', r.day), r);

/** Grava uma taxa (ex.: cotação de mercado do dia) e, na mesma transação, os lançamentos reestimados com ela. */
export async function saveRate(db: Db, r: KnownRate, txns: Txn[] = []): Promise<void> {
  await db.applyChanges(async () => ({ rates: { put: [await rateRecord(db, r)] }, ...(txns.length ? { txns: { put: txns } } : {}) }));
}

/** Grava várias taxas (um lote de cotações de mercado) numa gravação só, lendo o registro de cada dia na vez dela. */
export async function saveRates(db: Db, rs: KnownRate[]): Promise<void> {
  if (!rs.length) return;
  await db.applyChanges(async () => {
    const byDay = new Map<string, DayRates>();
    for (const r of rs) byDay.set(r.day, withRate(byDay.get(r.day) ?? (await db.get<DayRates>('rates', r.day)), r));
    return { rates: { put: [...byDay.values()] } };
  });
}

export interface EntryContext {
  /** Taxas conhecidas (para reestimar o que a taxa nova do comprovante permite). */
  known?: KnownRate[];
  /** Intervalos cobertos por extratos: o registro de um dia coberto entra na linha do extrato. */
  coverage?: Coverage[];
  rules?: Rule[];
  /** Regra aprendida com a correção de categoria feita na folha. */
  rule?: Rule;
}

export interface SaveResult {
  txns: Txn[];
  rules: Rule[];
  /** O mesmo comprovante já estava registrado: nada foi gravado. */
  duplicate?: true;
  mergedInto?: string;
  saved?: Txn;
}

/**
 * Comprovante repetido não grava nada. Senão: attachEntry (linha do extrato do dia, ou falado × comprovante da mesma
 * compra) e grava numa transação só o que mudou, com a taxa do comprovante, os lançamentos que ela reestima e a
 * regra aprendida. Devolve o estado novo e o lançamento que ficou (o unido, se houve união).
 */
export async function saveEntry(db: Db, current: Txn[], entry: Txn, rate?: KnownRate, ctx: EntryContext = {}): Promise<SaveResult> {
  const rulesBefore = ctx.rules ?? [];
  if (findDuplicateReceipt(current, entry)) return { txns: current, rules: rulesBefore, duplicate: true };
  const res = attachEntry(current, entry, ctx.coverage ?? []);
  const known = rate ? mergeRate(ctx.known ?? [], rate) : ctx.known ?? [];
  const txns = rate || ctx.known ? estimateMissing(res.txns, known) : res.txns;
  const kept = new Set(txns.map((t) => t.id));
  const remove = current.filter((t) => !kept.has(t.id)).map((t) => t.id);
  const rules = ctx.rule ? learnRule(rulesBefore, ctx.rule) : rulesBefore;
  const rulesKept = new Set(rules.map((r) => r.id));
  const rulesGone = rulesBefore.filter((r) => !rulesKept.has(r.id)).map((r) => r.id);
  await db.applyChanges(async () => ({
    txns: { put: changedTxns(current, txns), remove },
    ...(ctx.rule ? { rules: { put: [ctx.rule], remove: rulesGone } } : {}),
    ...(rate ? { rates: { put: [await rateRecord(db, rate)] } } : {}),
  }));
  const saved = txns.find((t) => t.id === (res.mergedInto ?? entry.id))!;
  return { txns, rules, saved, ...(res.mergedInto ? { mergedInto: res.mergedInto } : {}) };
}

/**
 * Grava a estimativa em R$ dos lançamentos `ids`, lendo cada um na vez da gravação (applyChanges com função): só os
 * que ainda existem e ainda não têm BRL exato são reestimados. Um registro gravado antes na fila (comprovante unido à
 * linha do extrato, falado unido e apagado) nunca é desfeito. Devolve o que foi gravado.
 */
export async function saveEstimates(db: Db, ids: string[], known: KnownRate[]): Promise<Txn[]> {
  let written: Txn[] = [];
  await db.applyChanges(async () => {
    const rows = (await Promise.all(ids.map((id) => db.get<Txn>('txns', id)))).filter((t): t is Txn => !!t);
    written = changedTxns(rows, estimateMissing(rows, known));
    return { txns: { put: written } };
  });
  return written;
}
