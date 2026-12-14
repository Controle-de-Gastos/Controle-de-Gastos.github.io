import type { Txn } from './model';
import { addDays, dayOf, daysBetween } from './dates';
import { fixedExcessByTxn, spentVariable, cycles } from './budget';
import { flexibleIds, versionAt, type Settings } from './settings';

export interface Stats {
  total: number;
  byDay: { day: string; spent: number }[];
  cumulative: { day: string; spent: number; ideal: number }[];
  byCategory: { category: string; spent: number }[];
  topMerchants: { merchant: string; spent: number; count: number }[];
  avgPerDay: number;
  maxDay: { day: string; spent: number };
  feesBrl: number;
  income: { salary: number; extra: number; yield: number };
}

const NO_CATEGORY = 'Sem categoria';
const FIXED_EXCESS = 'Contas fixas';

const brlOf = (t: Txn) => t.brl ?? (t.currency === 'BRL' ? t.amount : 0);
const desc = (a: { spent: number }, b: { spent: number }) => b.spent - a.spent;

/**
 * Uma parte do gasto: um lançamento variável (estorno negativo) ou o que um pagamento de conta fixa passou do previsto
 * (`fixedExcess`, categoria "Contas fixas"). `origin`: a compra de origem de um estorno de cartão sem estabelecimento
 * (ou o próprio lançamento); a categoria e o estabelecimento vêm dela.
 */
export interface StatsPart { t: Txn; origin: Txn; spent: number; category: string; merchant?: string; fixedExcess?: true }

function partsOf(range: { from: string; to: string }, inRange: Txn[], txns: Txn[], planned: Record<string, number>, flexible: ReadonlySet<string>): StatsPart[] {
  const byId = new Map(txns.map((t) => [t.id, t]));
  // estorno de cartão desconta do estabelecimento/categoria da compra a que está ligado
  const origin = (t: Txn): Txn => (t.kind === 'cardReversal' && !t.merchant
    ? t.linkedIds.map((id) => byId.get(id)).find((o) => o?.kind === 'card') ?? t : t);
  const out: StatsPart[] = [];
  for (const t of inRange) {
    if (t.budgetClass !== 'variable') continue;
    const o = origin(t);
    out.push({ t, origin: o, spent: -brlOf(t), category: o.category ?? NO_CATEGORY, merchant: o.merchant });
  }
  const excess = fixedExcessByTxn(inRange, range.from, range.to, planned, flexible);
  for (const t of inRange) {
    if (excess[t.id]) out.push({ t, origin: t, spent: excess[t.id], category: FIXED_EXCESS, fixedExcess: true });
  }
  return out;
}

/**
 * O gasto de [from, to] lançamento por lançamento, pelas mesmas regras de `statsFor` (a soma é o total; por categoria,
 * o `byCategory`; por estabelecimento, o `topMerchants`).
 */
export function statsParts(range: { from: string; to: string }, txns: Txn[], planned: Record<string, number>, s: Settings): StatsPart[] {
  if (range.from > range.to) return [];
  const inRange = txns.filter((t) => { const d = dayOf(t.at); return d >= range.from && d <= range.to; });
  return partsOf(range, inRange, txns, planned, flexibleIds(s));
}

/**
 * Agregações do intervalo [from, to] (dias inclusivos, "AAAA-MM-DD"), tudo em minor BRL.
 * Gasto = variável (inclui estornos) + excesso de conta fixa acima do previsto, como em `spentVariable`.
 * `planned`: previsto por conta fixa (`plannedOf`), OBRIGATÓRIO; vale desde `from`, então o intervalo
 * deve começar no início do ciclo para o excesso bater com a tela Hoje.
 * `budget`: orçamento variável do intervalo; o gasto ideal cresce linearmente até ele.
 * `s`: configurações (OBRIGATÓRIO), para achar o PIX que abriu cada ciclo (salário) com a mesma regra de `cycles`.
 * `limit`: máximo de itens em `topMerchants`; sem ele, devolve todos (quem chama fatia).
 * Intervalo invertido (from > to) devolve resultado vazio.
 */
export function statsFor(range: { from: string; to: string }, txns: Txn[], budget: number, planned: Record<string, number>, s: Settings, limit?: number): Stats {
  if (range.from > range.to) {
    return { total: 0, byDay: [], cumulative: [], byCategory: [], topMerchants: [], avgPerDay: 0, maxDay: { day: range.from, spent: 0 }, feesBrl: 0, income: { salary: 0, extra: 0, yield: 0 } };
  }
  const n = daysBetween(range.from, range.to) + 1;
  const days = Array.from({ length: n }, (_, i) => addDays(range.from, i));
  const inRange = txns.filter((t) => { const d = dayOf(t.at); return d >= range.from && d <= range.to; });

  // O previsto de cada conta é consumido ao longo do tempo: o gasto do dia é a diferença do acumulado.
  // Conta cujo pagamento pode ser maior nunca tem excesso (como na Hoje).
  const flexible = flexibleIds(s);
  const cumulative = days.map((day, i) => ({
    day,
    spent: spentVariable(inRange, range.from, day, planned, flexible),
    ideal: Math.round((budget * (i + 1)) / n),
  }));
  const byDay = cumulative.map((c, i) => ({ day: c.day, spent: c.spent - (i ? cumulative[i - 1].spent : 0) }));
  const total = cumulative[n - 1].spent;

  // categorias e estabelecimentos somam as partes (a mesma lista que a tela abre ao tocar numa bolha)
  const cats = new Map<string, number>();
  const merchants = new Map<string, { spent: number; count: number }>();
  for (const p of partsOf(range, inRange, txns, planned, flexible)) {
    cats.set(p.category, (cats.get(p.category) ?? 0) + p.spent);
    if (p.merchant) {
      const m = merchants.get(p.merchant) ?? { spent: 0, count: 0 };
      m.spent += p.spent;
      if (p.spent > 0) m.count++; // compras: toda parte positiva (cartão ou PIX), como na lista aberta; estorno não conta
      merchants.set(p.merchant, m);
    }
  }

  // taxa de 2,5%: feeMinor está na moeda da compra; converte pela proporção brl/amount do próprio lançamento
  const fees = inRange.reduce((a, t) => {
    if (!t.feeMinor || !t.amount) return a;
    // compra paga taxa (+), estorno com taxa devolve (−)
    return a - Math.sign(t.amount) * Math.round(Math.abs((brlOf(t) * t.feeMinor) / t.amount));
  }, 0);

  const sumOf = (pred: (t: Txn) => boolean) => inRange.filter(pred).reduce((a, t) => a + brlOf(t), 0);
  // Salário: o PIX que abriu um ciclo (dia de início dentro do intervalo); os demais PIX de renda são receita extra.
  const incomes = inRange.filter((t) => t.kind === 'incomePix' && t.budgetClass === 'income');
  const opening = new Set<Txn>();
  for (const c of cycles(txns, s, range.to)) {
    if (c.start < range.from || c.start > range.to) continue;
    const sameDay = incomes.filter((t) => dayOf(t.at) === c.start).sort((a, b) => (a.at < b.at ? -1 : 1));
    const hit = sameDay.find((t) => t.amount === versionAt(s, c.start).salary) ?? sameDay[0];
    if (hit) opening.add(hit);
  }
  const maxDay = byDay.reduce((m, d) => (d.spent > m.spent ? d : m), byDay[0]);

  return {
    total,
    byDay,
    cumulative,
    byCategory: [...cats].map(([category, spent]) => ({ category, spent })).filter((c) => c.spent !== 0).sort(desc),
    topMerchants: [...merchants].map(([merchant, v]) => ({ merchant, ...v })).filter((m) => m.spent !== 0).sort(desc).slice(0, limit),
    avgPerDay: Math.round(total / n),
    maxDay: { ...maxDay },
    feesBrl: fees,
    income: {
      salary: incomes.filter((t) => opening.has(t)).reduce((a, t) => a + brlOf(t), 0),
      extra: incomes.filter((t) => !opening.has(t)).reduce((a, t) => a + brlOf(t), 0),
      yield: sumOf((t) => t.kind === 'yield' && t.budgetClass === 'income'),
    },
  };
}
