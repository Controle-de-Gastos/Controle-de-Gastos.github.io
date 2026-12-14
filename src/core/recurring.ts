import type { Kind, Txn } from './model';
import { addDays, dayOf } from './dates';
import { cycleOf, cycleRuleOf, type Cycle } from './budget';
import { amountAt, amountFits, billInCycle, isMarkedPaid, payeeHit, settingsForCycle, usablePayee, versionAt, type FixedBill, type Settings } from './settings';
import { ruleMatches, type Rule } from './rules';

export { billInCycle } from './settings';
import { defaultCategory, normalizeMerchant } from './merchant';
import { brlMinor, dayDistance, withinPct } from './tolerance';

export type Suggestion =
  | { type: 'salaryChanged'; amount: number; cycle: string }
  | { type: 'billAmountChanged'; billId: string; amount: number }
  | { type: 'newFixedBill'; kind: Kind; amount: number; dueDay: number; txnIds: string[] }
  | { type: 'groupCategory'; merchant: string; category: string; txnIds: string[] };

const DAY_TOLERANCE = 5;         // ±5 dias do vencimento
const PAYEE_DAY_TOLERANCE = 7;   // com o nome de quem recebe: ±7 dias
const PAYEE_KINDS: ReadonlySet<Kind> = new Set<Kind>(['pixOut', 'p2pOut', 'bill']);
const FAR_RANGE: [number, number] = [0.5, 2];  // limite para sugerir novo valor de uma conta
const SALARY_MIN = 150000;
const WINDOW: [number, number] = [4, 12];
const MIN_REPEATS = 3;

const dom = (day: string) => Number(day.slice(8, 10));

const isManual = (t: Txn) => t.flags.includes('manual');
const outflow = (t: Txn): number | undefined => { const m = brlMinor(t); return m !== undefined && m < 0 ? -m : undefined; };

/** Linha que pode virar conta fixa: saída em reais, nem neutra nem guardar. */
function billCandidate(t: Txn): number | undefined {
  return t.budgetClass === 'ignore' || t.budgetClass === 'savings' ? undefined : outflow(t);
}

/** `toCycle` é o início do último ciclo da conta: vale até o ciclo seguinte começar (≤ ~31 dias). */
export function activeAt(b: FixedBill, day: string): boolean {
  return b.fromCycle <= day && (!b.toCycle || day <= addDays(b.toCycle, 31));
}

function nearDue(b: FixedBill, day: string): boolean {
  return dayDistance(dom(day), b.dueDay) <= DAY_TOLERANCE;
}

/**
 * Liga saídas às contas fixas. Com o nome de quem recebe (`payee`) na saída: PIX, transferência ou conta, ±7 dias do
 * vencimento, qualquer valor. Sem ele: mesmo payKind, ±5 dias e ±15% do valor ("pode ser maior" não muda isso: só a
 * conta do excesso); saída com outro nome não é de conta que tem nome. A conta precisa valer no ciclo do pagamento.
 * Pelo nome, no máximo um pagamento por conta e ciclo, contando os já ligados (em `txns` e em `others`): fica o de
 * valor mais perto do previsto (empate, o primeiro) e quem perde passa para a próxima conta que casar. Várias contas:
 * vence o nome mais longo, depois o valor mais perto. Não altera linhas manuais, neutras nem já ligadas.
 * `cycleStartFn`: início do ciclo que contém um dia (`cycleStartOf`): o valor de uma conta com histórico é o daquele ciclo.
 * `others`: lançamentos já gravados que não estão em `txns` (ex.: o registro novo da folha), só para a vaga do ciclo.
 */
export function matchFixedBills(txns: Txn[], bills: FixedBill[], cycleStartFn?: (day: string) => string, others: Txn[] = []): Txn[] {
  // sem os ciclos (chamadas antigas/testes), cada dia vale por si e a conta vale pelo dia (`activeAt`)
  const cycleStart = cycleStartFn ?? ((d: string) => d);
  const slot = (billId: string, day: string) => `${billId}|${cycleStart(day)}`;
  const taken = new Set<string>();
  for (const t of [...others, ...txns]) if (t.fixedBillId) taken.add(slot(t.fixedBillId, dayOf(t.at)));
  // contas que casam com cada saída ainda sem conta, da melhor para a pior
  const options = txns.map((t) => {
    if (isManual(t) || t.fixedBillId) return [];
    const v = billCandidate(t);
    if (v === undefined) return [];
    const day = dayOf(t.at), start = cycleStart(day);
    return bills.flatMap((b) => {
      if (b.aggregate || !activeAt(b, day) || (cycleStartFn && !billInCycle(b, start))) return [];
      const planned = amountAt(b, start);
      const name = payeeHit(b, t);
      // conta com nome: saída com outro nome não é dela; sem nome (PIX do extrato), a regra de sempre
      if (name === 0 && usablePayee(b.payee) && t.merchant) return [];
      const ok = name > 0
        ? PAYEE_KINDS.has(t.kind) && dayDistance(dom(day), b.dueDay) <= PAYEE_DAY_TOLERANCE
        : b.payKind === t.kind && nearDue(b, day) && amountFits(b, v, planned);
      return ok ? [{ b, name, gap: Math.abs(v - planned) }] : [];
    }).sort((x, y) => y.name - x.name || x.gap - y.gap);
  });
  const chosen = new Map<number, string>();
  // rodadas: cada saída propõe a melhor conta ainda possível; pelo nome, a vaga do ciclo fica com a melhor proposta
  for (let progress = true; progress;) {
    progress = false;
    const bids = new Map<string, { i: number; gap: number; at: string; billId: string }>();
    txns.forEach((t, i) => {
      if (chosen.has(i)) return;
      const hit = options[i].find((h) => h.name === 0 || !taken.has(slot(h.b.id, dayOf(t.at))));
      if (!hit) return;
      if (hit.name === 0) { chosen.set(i, hit.b.id); progress = true; return; }
      const k = slot(hit.b.id, dayOf(t.at)), cur = bids.get(k);
      if (!cur || hit.gap < cur.gap || (hit.gap === cur.gap && t.at < cur.at)) bids.set(k, { i, gap: hit.gap, at: t.at, billId: hit.b.id });
    });
    for (const [k, w] of bids) { chosen.set(w.i, w.billId); taken.add(k); progress = true; }
  }
  return txns.map((t, i) => {
    const id = chosen.get(i);
    return id ? { ...t, fixedBillId: id, budgetClass: 'fixed' as const } : t;
  });
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

/**
 * Pelo salário: o PIX que abriu o ciclo e não tem o valor do salário. Com o ciclo sempre no mesmo dia, o salário não abre
 * ciclo: vale o primeiro PIX alto entre os dias 4 e 12 que caiu dentro do ciclo.
 */
function salaryChanges(txns: Txn[], s: Settings, cycles: Cycle[]): Suggestion[] {
  const out: Suggestion[] = [];
  for (const c of cycles) {
    const fixed = cycleRuleOf(s, c.start).mode === 'fixed';
    const inWindow = txns
      .filter((t) => {
        const d = dayOf(t.at);
        return t.kind === 'incomePix' && t.budgetClass !== 'ignore' && t.amount > 0 &&
          (fixed ? d >= c.start && d <= c.end : d.startsWith(c.start.slice(0, 7))) &&
          dom(d) >= WINDOW[0] && dom(d) <= WINDOW[1];
      })
      .sort((a, b) => (a.at < b.at ? -1 : 1));
    // no dia fixo, o salário do ciclo (o PIX pode cair antes de uma mudança "deste ciclo" que vale para o ciclo dele)
    const expected = (t: Txn) => (fixed ? settingsForCycle(s, c.start, txns).salary : versionAt(s, dayOf(t.at)).salary);
    if (inWindow.some((t) => t.amount === expected(t))) continue;
    const opener = inWindow.find((t) => t.amount >= SALARY_MIN);
    if (opener && (fixed || dayOf(opener.at) === c.start)) out.push({ type: 'salaryChanged', amount: opener.amount, cycle: c.start });
  }
  return out;
}

/**
 * Só saídas dos 2 últimos ciclos (sem ciclos informados, sem limite). Cada pagamento é comparado com o valor da conta
 * no ciclo dele: depois de "só do próximo", o pagamento deste ciclo no valor antigo não é uma mudança.
 */
function billChanges(txns: Txn[], s: Settings, cycles: Cycle[]): Suggestion[] {
  const out: Suggestion[] = [];
  const since = cycles.length ? cycles[Math.max(0, cycles.length - 2)].start : undefined;
  const expected = (b: FixedBill, day: string) => amountAt(b, cycleOf(day, cycles)?.start ?? day);
  for (const b of s.bills) {
    if (b.variable || b.aggregate) continue;
    const latest = txns
      .filter((t) => {
        if (isManual(t) || t.kind !== b.payKind || (t.fixedBillId && t.fixedBillId !== b.id)) return false;
        const v = billCandidate(t);
        const day = dayOf(t.at);
        return v !== undefined && (since === undefined || day >= since) && activeAt(b, day) && nearDue(b, day) &&
          v >= expected(b, day) * FAR_RANGE[0] && v <= expected(b, day) * FAR_RANGE[1];
      })
      .sort((a, c) => (a.at < c.at ? 1 : -1))[0];
    const v = latest && billCandidate(latest);
    // conta que pode ser maior: pagar mais que ela não é mudança de valor
    const exp = latest ? expected(b, dayOf(latest.at)) : 0;
    if (latest && v !== undefined && v !== exp && !(b.flexible && v > exp)) out.push({ type: 'billAmountChanged', billId: b.id, amount: v });
  }
  return out;
}

/** Saídas já respondidas com uma regra de classe ("Variável", "Guardar"…): a pergunta da conta fixa não volta. */
const coveredByClassRule = (items: Txn[], rules: Rule[]) =>
  items.every((t) => rules.some((r) => r.set.budgetClass !== undefined && ruleMatches(r, t)));

function newBills(txns: Txn[], s: Settings, cycles: Cycle[], rules: Rule[]): Suggestion[] {
  const out: Suggestion[] = [];
  const idx = (t: Txn) => { const c = cycleOf(dayOf(t.at), cycles); return c ? cycles.indexOf(c) : -1; };
  const cands = txns
    .filter((t) => !t.fixedBillId && !isManual(t) && billCandidate(t) !== undefined && idx(t) >= 0 &&
      (t.kind === 'pixOut' || t.kind === 'p2pOut' || t.kind === 'bill'))
    .sort((a, b) => (a.at < b.at ? -1 : 1));
  const clusters: { kind: Kind; amount: number; day: number; items: Txn[] }[] = [];
  for (const t of cands) {
    const v = billCandidate(t)!;
    const d = dom(dayOf(t.at));
    const hit = clusters.find((c) => c.kind === t.kind && withinPct(v, c.amount) && dayDistance(d, c.day) <= DAY_TOLERANCE);
    if (hit) hit.items.push(t); else clusters.push({ kind: t.kind, amount: v, day: d, items: [t] });
  }
  for (const c of clusters) {
    const byCycle = new Map<number, Txn>();
    for (const t of c.items) if (!byCycle.has(idx(t))) byCycle.set(idx(t), t);
    const order = [...byCycle.keys()].sort((a, b) => a - b);
    // maior sequência de ciclos consecutivos
    let best: number[] = [], run: number[] = [];
    for (const i of order) { run = run.length && i === run[run.length - 1] + 1 ? [...run, i] : [i]; if (run.length > best.length) best = run; }
    if (best.length < MIN_REPEATS) continue;
    const used = best.map((i) => byCycle.get(i)!);
    if (coveredByClassRule(used, rules)) continue;
    const amount = median(used.map((t) => billCandidate(t)!));
    const dueDay = median(used.map((t) => dom(dayOf(t.at))));
    const known = s.bills.some((b) => !b.aggregate && b.payKind === c.kind && dayDistance(dueDay, b.dueDay) <= DAY_TOLERANCE &&
      amount >= b.amount * FAR_RANGE[0] && amount <= b.amount * FAR_RANGE[1]);
    if (!known) out.push({ type: 'newFixedBill', kind: c.kind, amount, dueDay, txnIds: used.map((t) => t.id) });
  }
  return out;
}

function groupCategories(txns: Txn[]): Suggestion[] {
  const groups = new Map<string, Txn[]>();
  for (const t of txns) {
    const raw = t.merchant ?? t.merchantRaw;
    if (!raw || t.category || isManual(t) || t.budgetClass === 'ignore' || t.amount >= 0) continue;
    const m = normalizeMerchant(raw);
    if (m) groups.set(m, [...(groups.get(m) ?? []), t]);
  }
  return [...groups].filter(([, g]) => g.length >= 2)
    .map(([merchant, g]) => ({ type: 'groupCategory' as const, merchant, category: defaultCategory(merchant) ?? 'Outros', txnIds: g.map((t) => t.id) }));
}

/** `rules`: as regras aprendidas; um grupo de saídas já respondido com uma regra de classe não vira pergunta de conta fixa. */
export function suggestions(txns: Txn[], s: Settings, cycles: Cycle[], rules: Rule[] = []): Suggestion[] {
  return [...salaryChanges(txns, s, cycles), ...billChanges(txns, s, cycles), ...newBills(txns, s, cycles, rules), ...groupCategories(txns)];
}

const pad = (n: number) => String(n).padStart(2, '0');
const lastDayOf = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

const dueIn = (y: number, m: number, dueDay: number) => `${y}-${pad(m)}-${pad(Math.min(dueDay, lastDayOf(y, m)))}`;

/** Próxima data (a partir de `today`, inclusive) com o dia de vencimento; dia 31 vira o último do mês. */
function nextDue(today: string, dueDay: number): string {
  let [y, m] = today.split('-').map(Number);
  for (let i = 0; i < 2; i++) {
    const d = dueIn(y, m, dueDay);
    if (d >= today) return d;
    if (m === 12) { y++; m = 1; } else m++;
  }
  return today;
}

/** Último vencimento antes de `today`. */
function prevDue(today: string, dueDay: number): string {
  let [y, m] = today.split('-').map(Number);
  for (let i = 0; i < 2; i++) {
    const d = dueIn(y, m, dueDay);
    if (d < today) return d;
    if (m === 1) { y--; m = 12; } else m--;
  }
  return today;
}

export interface UpcomingBill { bill: FixedBill; dueDate: string; paid: boolean; overdue?: boolean }

/**
 * Contas que vencem em até 3 dias, mais as não pagas vencidas há até 7 dias (`overdue: true`).
 * Paga = há saída ligada à conta entre 15 dias antes do vencimento e hoje, ou a marca "já paga" daquele vencimento.
 */
export function upcomingBills(today: string, txns: Txn[], s: Settings): UpcomingBill[] {
  const out: UpcomingBill[] = [];
  const isPaid = (bill: FixedBill, dueDate: string) => {
    if (isMarkedPaid(s, bill.id, dueDate)) return true;
    const from = addDays(dueDate, -15);
    return txns.some((t) => t.fixedBillId === bill.id && (brlMinor(t) ?? 0) < 0 && dayOf(t.at) >= from && dayOf(t.at) <= today);
  };
  for (const bill of s.bills) {
    if (bill.aggregate || !activeAt(bill, today)) continue;
    const dueDate = nextDue(today, bill.dueDay);
    if (dueDate <= addDays(today, 3)) { out.push({ bill, dueDate, paid: isPaid(bill, dueDate) }); continue; }
    const late = prevDue(today, bill.dueDay);
    if (late >= addDays(today, -7) && !isPaid(bill, late)) out.push({ bill, dueDate: late, paid: false, overdue: true });
  }
  return out.sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1));
}
