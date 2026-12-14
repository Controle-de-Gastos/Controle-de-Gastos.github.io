// O que a tela Estatísticas mostra (maquete noite-v4c.html), sem DOM: os períodos Dia/Semana/Ciclo para navegar e,
// para um período, o número grande, a pílula "Fechou R$ X abaixo/acima" (ou o ritmo, se ainda está aberto), a curva
// acumulada contra o ritmo ideal, as categorias como bolhas (área ∝ gasto), média por dia, maior dia e taxas.
import type { Txn } from '../core/model';
import { addDays, dayOf, daysBetween, weekdayMon0 } from '../core/dates';
import { formatBRL } from '../core/money';
import { normalizeMerchant } from '../core/merchant';
import { flexibleIds, type Settings } from '../core/settings';
import { cycles, plannedLeft, plannedOf, weekBadges, type Cycle } from '../core/budget';
import { statsFor } from '../core/stats';
import { brlMinor } from '../core/tolerance';
import { moneyParts } from './hojeView';
import { formatMoney } from './importView';
import { DAY_LONG, monthName, shortDay, thousands } from './fmt';
import { unclassifiedIn } from '../core/outflows';
import { unclassifiedLine } from './outflowView';

export type Mode = 'day' | 'week' | 'cycle';
export type Tone = 'ok' | 'warn' | 'over';
export interface Period { mode: Mode; from: string; to: string; cycleStart: string; budget: number; label: string }

export interface Chart {
  line: string; area: string;
  ideal: { x1: number; y1: number; x2: number; y2: number };
  end: { x: number; y: number };
  peak: { x: number; y: number } | null;
  axis: [string, string, string];
}
export interface Bubble { label: string; value: string; tone: string; x: number; y: number; r: number }
export interface StatsView {
  label: string;
  total: number;
  money: { int: string; frac: string };
  budgetLine: string;
  pill: { text: string; tone: Tone };
  /** "R$ X a menos que o ciclo anterior"; null sem período anterior com dados. */
  compare: string | null;
  /** "+ N sem classe (R$ X)": saídas que ainda não contam no total; null sem nenhuma. */
  unclassified: string | null;
  chart: Chart | null;
  bubbles: Bubble[];
  facts: { k: string; v: string }[];
  merchants: { name: string; value: string; count: number }[];
  spends: { id: string; what: string; value: string }[];
}

const BUDGET_OF: Record<Mode, string> = { cycle: 'de gastos', week: 'da semana', day: 'do dia' };

const dayNum = (day: string) => Number(day.slice(8, 10));
const mon = monthName;
export const short = shortDay;
/** "R$ 236" (reais inteiros, como na maquete); abaixo de R$ 1, com centavos. */
const wholeBRL = (minor: number) => (Math.abs(minor) >= 100 ? `R$ ${thousands(Math.round(minor / 100))}` : formatBRL(minor));
/** "10 a 13 dez" ou "30 nov a 6 dez". */
const span = (from: string, to: string) => (mon(from) === mon(to) ? `${dayNum(from)} a ${short(to)}` : `${short(from)} a ${short(to)}`);

/** Mesmos limites do ritmo da Hoje: dentro, até 10% acima, mais de 10% acima. */
export function badgeOf(spent: number, budget: number): Tone {
  if (spent <= budget) return 'ok';
  return spent * 10 <= budget * 11 ? 'warn' : 'over';
}

function cycleLabel(c: Cycle, today: string, next: Cycle | undefined): string {
  const range = `de ${short(c.start)} a ${short(c.end)}`;
  if (c.start <= today && today <= c.end) return `Ciclo atual, ${range}`;
  if (next && next.start <= today && today <= next.end) return `Ciclo anterior, ${range}`;
  return `Ciclo de ${short(c.start)} a ${short(c.end)}`;
}

function dayLabel(day: string, today: string): string {
  if (day === today) return `Hoje, ${short(day)}`;
  if (day === addDays(today, -1)) return `Ontem, ${short(day)}`;
  return `${DAY_LONG[weekdayMon0(day)]}, ${short(day)}`;
}

/** Semanas (recortadas pelo ciclo) já começadas até hoje, com o orçamento de cada uma (sobra e excesso passam adiante). */
function weekPeriods(cs: Cycle[], txns: Txn[], s: Settings, today: string): Period[] {
  const out: Period[] = [];
  for (const c of cs) {
    const ws = weekBadges(c, txns, s, today);
    ws.forEach((w, i) => {
      if (w.start > today) return;
      const to = i + 1 < ws.length ? addDays(ws[i + 1].start, -1) : c.end;
      const mine = w.start <= today && today <= to;
      out.push({ mode: 'week', from: w.start, to, cycleStart: c.start, budget: w.budget, label: `${mine ? 'Esta semana, de' : 'Semana de'} ${span(w.start, to)}` });
    });
  }
  return out;
}

/** Períodos para navegar, do mais antigo ao que contém hoje. O dia tem o orçamento da semana dividido pelos dias dela. */
export function periods(mode: Mode, today: string, txns: Txn[], s: Settings): Period[] {
  const cs = cycles(txns, s, today);
  if (mode === 'cycle') {
    return cs.map((c, i) => ({ mode, from: c.start, to: c.end, cycleStart: c.start, budget: c.budget, label: cycleLabel(c, today, cs[i + 1]) }));
  }
  const weeks = weekPeriods(cs, txns, s, today);
  if (mode === 'week') return weeks;
  const out: Period[] = [];
  for (const w of weeks) {
    const budget = Math.round(w.budget / (daysBetween(w.from, w.to) + 1));
    for (let d = w.from; d <= w.to && d <= today; d = addDays(d, 1)) {
      out.push({ mode: 'day', from: d, to: d, cycleStart: w.cycleStart, budget, label: dayLabel(d, today) });
    }
  }
  return out;
}

// ---------- bolhas ----------
const W = 300, H = 160, R_MAX = 53, R_MIN = 18, GAP = 3, MAX_BUBBLES = 6;
const PALETTE = ['violet', 'cyan', 'pink', 'green', 'amber'];
const GRAY = new Set(['Outras', 'Outros', 'Sem categoria', 'Contas fixas']);

/**
 * Círculos com área proporcional aos valores (na ordem dada), sem sobrepor, dentro de uma caixa `w`×`h`;
 * os maiores ficam perto do centro. Se não couberem, todos encolhem na mesma proporção.
 */
export function packBubbles(values: number[], w = W, h = H): { x: number; y: number; r: number }[] {
  const max = Math.max(...values, 1);
  for (let k = 1; k > 0.05; k *= 0.92) {
    const placed: { x: number; y: number; r: number }[] = [];
    for (const v of values) {
      const r = k * Math.max(R_MIN, R_MAX * Math.sqrt(Math.max(0, v) / max));
      let best: { x: number; y: number; r: number } | null = null, bestScore = Infinity;
      for (let x = r; x <= w - r; x += 2) {
        for (let y = r; y <= h - r; y += 2) {
          const score = Math.hypot((x - w / 2) * 0.6, y - h / 2);
          if (score >= bestScore) continue;
          if (placed.every((p) => Math.hypot(p.x - x, p.y - y) >= p.r + r + GAP)) { best = { x, y, r }; bestScore = score; }
        }
      }
      if (!best) break;
      placed.push(best);
    }
    if (placed.length === values.length) return placed;
  }
  return values.map(() => ({ x: w / 2, y: h / 2, r: 0 })); // não acontece com até 6 bolhas
}

/** Até 6 bolhas: as 5 maiores categorias e "Outras" com o resto. Valores negativos (só estornos) não viram bolha. */
export function categoryBubbles(byCategory: { category: string; spent: number }[]): Bubble[] {
  let list = byCategory.filter((c) => c.spent > 0).sort((a, b) => b.spent - a.spent);
  if (list.length > MAX_BUBBLES) {
    const rest = list.slice(MAX_BUBBLES - 1).reduce((a, c) => a + c.spent, 0);
    list = [...list.slice(0, MAX_BUBBLES - 1), { category: 'Outras', spent: rest }];
  }
  const circles = packBubbles(list.map((c) => c.spent));
  let color = 0;
  return list.map((c, i) => ({
    label: c.category,
    value: wholeBRL(c.spent),
    tone: GRAY.has(c.category) ? 'gray' : PALETTE[color++ % PALETTE.length],
    ...circles[i],
  }));
}

// ---------- curva ----------
const X0 = 6, X1 = 264, Y0 = 110, YT = 14;
const f = (n: number) => String(Math.round(n * 100) / 100);

const nameOf = (t: Txn) => t.merchant ?? (t.merchantRaw ? normalizeMerchant(t.merchantRaw) : undefined) ?? t.category;

function chartOf(p: Period, cumulative: number[], maxDay: { day: string; spent: number }, txns: Txn[]): Chart {
  const n = daysBetween(p.from, p.to) + 1;
  const top = Math.max(p.budget, ...cumulative, 1);
  const x = (i: number) => X0 + ((X1 - X0) * i) / n;
  const y = (v: number) => Y0 - ((Y0 - YT) * Math.max(0, v)) / top;
  const pts = [{ x: x(0), y: y(0) }, ...cumulative.map((v, i) => ({ x: x(i + 1), y: y(v) }))];
  let line = `M${f(pts[0].x)} ${f(pts[0].y)}`;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], mx = f((a.x + b.x) / 2);
    line += ` C${mx} ${f(a.y)}, ${mx} ${f(b.y)}, ${f(b.x)} ${f(b.y)}`;
  }
  const end = pts[pts.length - 1];
  let peak: Chart['peak'] = null, peakText = '';
  if (maxDay.spent > 0) {
    const i = daysBetween(p.from, maxDay.day);
    peak = pts[i + 1] ?? null;
    const biggest = txns
      .filter((t) => dayOf(t.at) === maxDay.day && t.budgetClass === 'variable' && (brlMinor(t) ?? 0) < 0)
      .sort((a, b) => (brlMinor(a) ?? 0) - (brlMinor(b) ?? 0))[0];
    const who = biggest && nameOf(biggest);
    peakText = `${short(maxDay.day)}, ${who ? `${who} ` : ''}${wholeBRL(maxDay.spent)}`;
  }
  return {
    line, area: `${line} V116 H${f(X0)} Z`,
    ideal: { x1: X0, y1: Y0, x2: X1, y2: y(p.budget) },
    end, peak, axis: [short(p.from), peakText, short(p.to)],
  };
}

function daySpends(day: string, txns: Txn[]): StatsView['spends'] {
  return txns
    .filter((t) => dayOf(t.at) === day && t.budgetClass === 'variable' && t.amount < 0)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .map((t) => {
      const brl = brlMinor(t);
      return {
        id: t.id,
        what: nameOf(t) ?? 'Gasto',
        value: brl !== undefined ? `${t.brlSource === 'estimate' ? '~' : ''}${formatBRL(-brl)}` : formatMoney(-t.amount, t.currency),
      };
    });
}

const THE: Record<Mode, [string, string]> = { day: ['o dia', 'ao dia'], week: ['a semana', 'à semana'], cycle: ['o ciclo', 'ao ciclo'] };

/** Último dia que conta: hoje, se o período ainda está aberto. */
const endOf = (p: Period, today: string) => (p.to < today ? p.to : today < p.from ? p.from : today);

/** Estatísticas do período até `endOf`, com o previsto das contas que ainda resta no início dele. */
function periodStats(p: Period, txns: Txn[], s: Settings, today: string, limit?: number) {
  const planned = plannedLeft(plannedOf(s, p.cycleStart, txns), txns, p.cycleStart, p.from, flexibleIds(s));
  return statsFor({ from: p.from, to: endOf(p, today) }, txns, p.budget, planned, s, limit);
}

/**
 * Diferença para o período anterior (mesma conta); some se ele é de antes do primeiro lançamento. Período ainda aberto
 * compara com o mesmo número de dias do começo do anterior (até hoje contra os N primeiros dias dele).
 */
function compareLine(p: Period, prev: Period | undefined, total: number, txns: Txn[], s: Settings, today: string): string | null {
  if (!prev || !txns.some((t) => dayOf(t.at) <= prev.to)) return null;
  const elapsed = daysBetween(p.from, endOf(p, today)) + 1;
  const cut = addDays(prev.from, elapsed - 1);
  const same: Period = p.to < today || cut >= prev.to ? prev : { ...prev, to: cut };
  const d = total - periodStats(same, txns, s, today).total;
  const [the, toThe] = THE[p.mode];
  if (d === 0) return `igual ${toThe} anterior`;
  return `${formatBRL(Math.abs(d))} a ${d < 0 ? 'menos' : 'mais'} que ${the} anterior`;
}

/**
 * O período até hoje (o que ainda não aconteceu não conta); um período que já acabou "fechou".
 * `prev`: o período anterior do mesmo tipo, para a comparação.
 */
export function statsView(p: Period, txns: Txn[], s: Settings, today: string, prev?: Period): StatsView {
  const closed = p.to < today;
  const end = endOf(p, today);
  const st = periodStats(p, txns, s, today, 5);
  const total = st.total;

  let pill: StatsView['pill'];
  if (closed) {
    const d = total - p.budget;
    pill = { text: d < 0 ? `Fechou ${formatBRL(-d)} abaixo` : d > 0 ? `Fechou ${formatBRL(d)} acima` : 'Fechou dentro do orçamento', tone: badgeOf(total, p.budget) };
  } else {
    const n = daysBetween(p.from, p.to) + 1;
    const expected = Math.round((p.budget * (daysBetween(p.from, end) + 1)) / n);
    const d = total - expected;
    pill = {
      text: d < 0 ? `${formatBRL(-d)} abaixo do ritmo` : d > 0 ? `${formatBRL(d)} acima do ritmo` : 'No ritmo',
      tone: total > p.budget ? 'over' : badgeOf(total, expected),
    };
  }

  const taxes = { k: 'Taxas', v: formatBRL(st.feesBrl) };
  const facts = p.mode === 'day' ? [taxes] : [
    { k: 'Média por dia', v: formatBRL(st.avgPerDay) },
    { k: 'Maior dia', v: st.maxDay.spent > 0 ? `${short(st.maxDay.day)} · ${formatBRL(st.maxDay.spent)}` : '—' },
    taxes,
  ];

  return {
    label: p.label,
    total,
    money: moneyParts(total),
    budgetLine: `de ${formatBRL(p.budget)} no orçamento ${BUDGET_OF[p.mode]}`,
    pill,
    compare: compareLine(p, prev, total, txns, s, today),
    unclassified: unclassifiedLine(unclassifiedIn(txns, p.from, end)),
    chart: p.mode === 'day' ? null : chartOf(p, st.cumulative.map((c) => c.spent), st.maxDay, txns),
    bubbles: categoryBubbles(st.byCategory),
    facts,
    merchants: st.topMerchants.map((m) => ({ name: m.merchant, value: formatBRL(m.spent), count: m.count })),
    spends: p.mode === 'day' ? daySpends(p.from, txns) : [],
  };
}
