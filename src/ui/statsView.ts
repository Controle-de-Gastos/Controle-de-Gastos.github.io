// O que a tela Estatísticas mostra (maquete noite-v4c.html), sem DOM: os períodos Dia/Semana/Ciclo para navegar e,
// para um período, o número grande, a pílula "Fechou R$ X abaixo/acima" (ou o ritmo, se ainda está aberto), a curva
// acumulada contra o ritmo ideal, as categorias como bolhas (área ∝ gasto), média por dia, maior dia e taxas.
import type { Txn } from '../core/model';
import { addDays, dayOf, daysBetween, weekdayMon0 } from '../core/dates';
import { formatBRL } from '../core/money';
import { normalizeMerchant } from '../core/merchant';
import { flexibleIds, type Settings } from '../core/settings';
import { cycleOf, cycles, plannedLeft, plannedOf, weekBadges, type Cycle } from '../core/budget';
import { statsFor, statsParts, type Stats, type StatsPart } from '../core/stats';
import { brlMinor } from '../core/tolerance';
import { moneyParts } from './hojeView';
import { formatMoney } from './importView';
import { DAY_LONG, DAY_SHORT, monthName, shortDay, thousands } from './fmt';
import { unclassifiedIn } from '../core/outflows';
import { unclassifiedLine } from './outflowView';

export type Mode = 'day' | 'week' | 'cycle' | 'custom';
export type Tone = 'ok' | 'warn' | 'over';
export interface Period { mode: Mode; from: string; to: string; cycleStart: string; budget: number; label: string }

/**
 * Um dia sob o cursor do gráfico: posição do ponto na curva (unidades do gráfico 270×116) e os textos do cartão.
 * `text`: tudo numa frase, para o leitor de tela (aria-valuetext).
 */
export interface CursorDay {
  day: string; x: number; y: number;
  title: string; spent: string; acc: string; ideal: string; diff: string; tone: 'under' | 'over' | 'even';
  text: string;
}
export interface Chart {
  line: string; area: string;
  ideal: { x1: number; y1: number; x2: number; y2: number };
  end: { x: number; y: number };
  peak: { x: number; y: number } | null;
  axis: [string, string, string];
  /** Os dias que já contam (até hoje), na ordem; `peakIndex`: o maior dia entre eles (null sem gasto). */
  days: CursorDay[];
  peakIndex: number | null;
}
/** Um lançamento na lista aberta de uma bolha ou de um estabelecimento; `minor` é o que ele soma (estorno negativo). */
export interface DetailItem { id: string; day: string; when: string; what: string; note?: string; value: string; minor: number }
export interface Detail { title: string; total: string; sub: string; items: DetailItem[] }
/** `cats`: as categorias que a bolha junta (só "Outras" tem mais de uma); `minor`: o valor exato. */
export interface Bubble { label: string; value: string; tone: string; x: number; y: number; r: number; minor: number; cats: string[]; detail: Detail }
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
  merchants: { name: string; value: string; count: number; minor: number; detail: Detail }[];
  spends: { id: string; what: string; value: string }[];
}

const BUDGET_OF: Record<Mode, string> = { cycle: 'de gastos', week: 'da semana', day: 'do dia', custom: 'do período' };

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
export function categoryBubbles(byCategory: { category: string; spent: number }[]): Omit<Bubble, 'detail'>[] {
  let list = byCategory.filter((c) => c.spent > 0).sort((a, b) => b.spent - a.spent).map((c) => ({ ...c, cats: [c.category] }));
  if (list.length > MAX_BUBBLES) {
    const rest = list.slice(MAX_BUBBLES - 1);
    list = [...list.slice(0, MAX_BUBBLES - 1), { category: 'Outras', spent: rest.reduce((a, c) => a + c.spent, 0), cats: rest.map((c) => c.category) }];
  }
  const circles = packBubbles(list.map((c) => c.spent));
  let color = 0;
  return list.map((c, i) => ({
    label: c.category,
    value: wholeBRL(c.spent),
    tone: GRAY.has(c.category) ? 'gray' : PALETTE[color++ % PALETTE.length],
    minor: c.spent,
    cats: c.cats,
    ...circles[i],
  }));
}

// ---------- o que está por trás de uma bolha ou de um estabelecimento ----------
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "R$ 30,00", com "~" quando o real é estimado (compra em outra moeda). */
const partValue = (t: Txn, minor: number) => `${t.brlSource === 'estimate' ? '~' : ''}${formatBRL(minor)}`;

/** "41% do período"; abaixo de 0,5%, "menos de 1%"; sem total positivo, nada. */
function shareOf(minor: number, total: number): string | null {
  if (total <= 0 || minor <= 0) return null;
  const pct = Math.round((minor * 100) / total);
  return pct === 0 ? 'menos de 1% do período' : `${pct}% do período`;
}

/**
 * A lista que abre ao tocar: as partes dadas, maiores primeiro (no empate, a mais recente). `showCategory`: cada linha
 * diz a categoria (em "Outras" e nos estabelecimentos). A soma de `minor` é o valor da bolha ou do estabelecimento.
 */
export function detailOf(title: string, parts: StatsPart[], total: number, s: Settings, showCategory: boolean): Detail {
  const items: DetailItem[] = [...parts]
    .sort((a, b) => b.spent - a.spent || (a.t.at < b.t.at ? 1 : a.t.at > b.t.at ? -1 : 0))
    .map((p) => {
      const day = dayOf(p.t.at);
      if (p.fixedExcess) {
        const bill = s.bills.find((b) => b.id === p.t.fixedBillId);
        return { id: p.t.id, day, when: short(day), what: bill?.name ?? 'Conta fixa', note: `pagou ${formatBRL(-(brlMinor(p.t) ?? 0))}`, value: formatBRL(p.spent), minor: p.spent };
      }
      const reversal = p.t.kind === 'cardReversal' || p.spent < 0;
      return {
        id: p.t.id, day, when: short(day),
        what: nameOf(p.origin) ?? nameOf(p.t) ?? 'Gasto',
        note: reversal ? 'estorno' : showCategory ? p.category : undefined,
        value: partValue(p.t, p.spent),
        minor: p.spent,
      };
    });
  const minor = parts.reduce((a, p) => a + p.spent, 0);
  const fixed = parts.filter((p) => p.fixedExcess).length;
  const buys = parts.filter((p) => !p.fixedExcess && p.spent > 0).length;
  const back = parts.filter((p) => !p.fixedExcess && p.spent < 0).length;
  const bits = [
    ...(fixed ? [plural(fixed, 'pagamento acima do previsto', 'pagamentos acima do previsto')] : []),
    ...(buys ? [plural(buys, 'compra', 'compras')] : []),
    ...(back ? [plural(back, 'estorno', 'estornos')] : []),
    ...[shareOf(minor, total)].filter((x): x is string => !!x),
  ];
  return { title, total: formatBRL(minor), sub: bits.join(' · '), items };
}

// ---------- curva ----------
const X0 = 6, X1 = 264, Y0 = 110, YT = 14;
const f = (n: number) => String(Math.round(n * 100) / 100);

const nameOf = (t: Txn) => t.merchant ?? (t.merchantRaw ? normalizeMerchant(t.merchantRaw) : undefined) ?? t.category;

/** Escala da curva: x pelo dia (0 = antes do primeiro), y pelo acumulado (abaixo de zero fica no chão). */
function scaleOf(p: Period, cumulative: number[]) {
  const n = daysBetween(p.from, p.to) + 1;
  const top = Math.max(p.budget, ...cumulative, 1);
  return {
    n,
    x: (i: number) => X0 + ((X1 - X0) * i) / n,
    y: (v: number) => Y0 - ((Y0 - YT) * Math.max(0, v)) / top,
  };
}

/**
 * Os dias do cursor: o gasto do dia e o acumulado vêm de `statsFor` (`byDay`, `cumulative`); o ritmo ideal de cada dia
 * é a reta tracejada naquele ponto (orçamento × dias até ele ÷ dias do período inteiro, a mesma conta da pílula).
 */
export function cursorDays(p: Period, byDay: { day: string; spent: number }[], cumulative: { spent: number }[]): CursorDay[] {
  const cum = cumulative.map((c) => c.spent);
  const { n, x, y } = scaleOf(p, cum);
  return byDay.map((d, i) => {
    const acc = cum[i];
    const ideal = Math.round((p.budget * (i + 1)) / n);
    const delta = acc - ideal;
    const title = `${DAY_SHORT[weekdayMon0(d.day)]}, ${short(d.day)}`;
    const spent = d.spent > 0 ? `gastou ${formatBRL(d.spent)} nesse dia` : d.spent < 0 ? `${formatBRL(-d.spent)} de volta nesse dia` : 'nada gasto nesse dia';
    const diff = delta > 0 ? `${formatBRL(delta)} acima do ritmo` : delta < 0 ? `${formatBRL(-delta)} abaixo do ritmo` : 'no ritmo';
    const c = {
      day: d.day, x: x(i + 1), y: y(acc), title, spent,
      acc: `acumulado ${formatBRL(acc)}`, ideal: `ritmo ideal ${formatBRL(ideal)}`, diff,
      tone: (delta > 0 ? 'over' : delta < 0 ? 'under' : 'even') as CursorDay['tone'],
    };
    return { ...c, text: `${title}: ${spent}; ${c.acc}; ${c.ideal}; ${diff}` };
  });
}

const SLOP = 6;
/**
 * O que um arrasto no gráfico quer: mouse e caneta escolhem o dia já; no dedo, espera passar de 6 px e só escolhe se o
 * movimento for mais horizontal que vertical (o vertical, ou o empate, é a página rolando). Toque parado ('wait' até
 * soltar) também escolhe.
 */
export function dragIntent(pointerType: string, dx: number, dy: number): 'pick' | 'wait' | 'scroll' {
  if (pointerType !== 'touch') return 'pick';
  if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP) return 'wait';
  return Math.abs(dx) > Math.abs(dy) ? 'pick' : 'scroll';
}

/** O dia cujo ponto está mais perto de `u` (unidades do gráfico, 0–270); -1 sem dias. */
export function nearestDay(days: CursorDay[], u: number): number {
  let best = -1, dist = Infinity;
  days.forEach((d, i) => { const k = Math.abs(d.x - u); if (k < dist) { dist = k; best = i; } });
  return best;
}

function chartOf(p: Period, cumulative: number[], maxDay: { day: string; spent: number }, txns: Txn[]): Omit<Chart, 'days' | 'peakIndex'> {
  const { x, y } = scaleOf(p, cumulative);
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

const THE: Record<Mode, [string, string]> = { day: ['o dia', 'ao dia'], week: ['a semana', 'à semana'], cycle: ['o ciclo', 'ao ciclo'], custom: ['o período', 'ao período'] };

/** Último dia que conta: hoje, se o período ainda está aberto. */
const endOf = (p: Period, today: string) => (p.to < today ? p.to : today < p.from ? p.from : today);

/** Estatísticas do período até `endOf`, com o previsto das contas que ainda resta no início dele. */
function plannedFor(p: Period, txns: Txn[], s: Settings) {
  return plannedLeft(plannedOf(s, p.cycleStart, txns), txns, p.cycleStart, p.from, flexibleIds(s));
}
function periodStats(p: Period, txns: Txn[], s: Settings, today: string, limit?: number): Stats {
  if (p.mode === 'custom') return customPeriodStats({ from: p.from, to: endOf(p, today) }, txns, s, today, limit, p.budget);
  return statsFor({ from: p.from, to: endOf(p, today) }, txns, p.budget, plannedFor(p, txns, s), s, limit);
}
function periodParts(p: Period, end: string, txns: Txn[], s: Settings, today: string): StatsPart[] {
  if (p.mode === 'custom') {
    return piecesOf({ from: p.from, to: end }, cycles(txns, s, today)).flatMap((x) => statsParts(x, txns, plannedIn(x, txns, s), s));
  }
  return statsParts({ from: p.from, to: end }, txns, plannedFor(p, txns, s), s);
}

// ---------- período personalizado ----------
/** Um pedaço do período dentro de um ciclo só (`cycle` ausente: dias antes do primeiro ciclo). */
interface Piece { from: string; to: string; cycle?: Cycle }

/** O intervalo cortado nas viradas de ciclo, na ordem. */
function piecesOf(range: { from: string; to: string }, cs: Cycle[]): Piece[] {
  const out: Piece[] = [];
  for (let d = range.from; d <= range.to;) {
    const cycle = cycleOf(d, cs);
    const stop = cycle ? cycle.end : cs.length ? addDays(cs[0].start, -1) : range.to;
    const to = stop < range.to ? stop : range.to;
    out.push({ from: d, to, cycle });
    d = addDays(to, 1);
  }
  return out;
}

/** Previsto das contas que resta no início do pedaço, pelo ciclo dele (cada ciclo tem o seu previsto). */
function plannedIn(x: Piece, txns: Txn[], s: Settings) {
  const start = x.cycle?.start ?? x.from;
  return plannedLeft(plannedOf(s, start, txns), txns, start, x.from, flexibleIds(s));
}

/** Orçamento do período: de cada ciclo, a parte dos dias dele (variável do ciclo × dias no período ÷ dias do ciclo). */
function piecesBudget(ps: Piece[]): number {
  return ps.reduce((a, x) => a + (x.cycle ? Math.round((x.cycle.budget * (daysBetween(x.from, x.to) + 1)) / x.cycle.days) : 0), 0);
}

/**
 * `statsFor` de um intervalo qualquer: cada pedaço dentro de um ciclo é calculado com o previsto das contas daquele
 * ciclo (o excesso de conta fixa não usa um início de ciclo só) e os pedaços são somados. Dentro de um ciclo só, é
 * exatamente o `statsFor` do Ciclo/Semana/Dia. `budget` (sem ele, o do período) só desenha o ritmo ideal.
 */
export function customPeriodStats(range: { from: string; to: string }, txns: Txn[], s: Settings, today: string, limit?: number, budget?: number): Stats {
  const ps = piecesOf(range, cycles(txns, s, range.to > today ? range.to : today));
  const b = budget ?? piecesBudget(ps);
  if (ps.length <= 1) return statsFor(range, txns, b, ps.length ? plannedIn(ps[0], txns, s) : {}, s, limit);
  const parts = ps.map((x) => statsFor(x, txns, 0, plannedIn(x, txns, s), s));
  const byDay = parts.flatMap((x) => x.byDay);
  const n = byDay.length;
  let acc = 0;
  const cumulative = byDay.map((d, i) => ({ day: d.day, spent: (acc += d.spent), ideal: Math.round((b * (i + 1)) / n) }));
  const cats = new Map<string, number>();
  const merchants = new Map<string, { spent: number; count: number }>();
  for (const x of parts) {
    for (const c of x.byCategory) cats.set(c.category, (cats.get(c.category) ?? 0) + c.spent);
    for (const m of x.topMerchants) {
      const e = merchants.get(m.merchant) ?? { spent: 0, count: 0 };
      merchants.set(m.merchant, { spent: e.spent + m.spent, count: e.count + m.count });
    }
  }
  const desc = (a: { spent: number }, c: { spent: number }) => c.spent - a.spent;
  const total = parts.reduce((a, x) => a + x.total, 0);
  return {
    total,
    byDay,
    cumulative,
    byCategory: [...cats].map(([category, spent]) => ({ category, spent })).filter((c) => c.spent !== 0).sort(desc),
    topMerchants: [...merchants].map(([merchant, v]) => ({ merchant, ...v })).filter((m) => m.spent !== 0).sort(desc).slice(0, limit),
    avgPerDay: Math.round(total / n),
    maxDay: { ...byDay.reduce((m, d) => (d.spent > m.spent ? d : m), byDay[0]) },
    feesBrl: parts.reduce((a, x) => a + x.feesBrl, 0),
    income: {
      salary: parts.reduce((a, x) => a + x.income.salary, 0),
      extra: parts.reduce((a, x) => a + x.income.extra, 0),
      yield: parts.reduce((a, x) => a + x.income.yield, 0),
    },
  };
}

const year = (day: string) => day.slice(0, 4);
const plural1 = (k: number) => (k === 1 ? '1 dia' : `${k} dias`);

/**
 * O período de `from` a `to` (já conferido por `checkRange`): orçamento pelos ciclos que ele toca, rótulo
 * "1 a 13 dez · 13 dias" (com o ano quando não é o de hoje).
 */
export function customPeriod(from: string, to: string, today: string, txns: Txn[], s: Settings): Period {
  const ps = piecesOf({ from, to }, cycles(txns, s, to > today ? to : today));
  const k = daysBetween(from, to) + 1;
  let range: string;
  if (year(from) !== year(to)) range = `${short(from)} ${year(from)} a ${short(to)} ${year(to)}`;
  else {
    const y = year(to) === year(today) ? '' : ` ${year(to)}`;
    range = from === to ? `${short(to)}${y}` : `${span(from, to)}${y}`;
  }
  return { mode: 'custom', from, to, cycleStart: ps[0]?.cycle?.start ?? from, budget: piecesBudget(ps), label: `${range} · ${plural1(k)}` };
}

/** Datas que se pode escolher: do primeiro lançamento até hoje. */
export function customBounds(txns: Txn[], today: string): { min: string; max: string } {
  const first = txns.reduce((a, t) => (dayOf(t.at) < a ? dayOf(t.at) : a), today);
  return { min: first, max: today };
}

const validDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && addDays(d, 0) === d;

/**
 * Confere "De" e "Até" (do campo de data): o intervalo, ou o erro para mostrar e o campo errado (`null`: os dois
 * juntos, "De" depois de "Até"; a tela marca o que acabou de mudar).
 */
export function checkRange(from: string, to: string, min: string, max: string): { range: { from: string; to: string } } | { error: string; field: 'from' | 'to' | 'both' | null } {
  if (!validDay(from) || !validDay(to)) return { error: 'Escolha as duas datas.', field: validDay(from) ? 'to' : validDay(to) ? 'from' : 'both' };
  if (from > to) return { error: 'A data de "De" precisa ser antes da de "Até".', field: null };
  if (to > max) return { error: `Escolha até hoje, ${short(max)}.`, field: 'to' };
  if (from < min) return { error: `Os lançamentos começam em ${short(min)} ${year(min)}: escolha dessa data em diante.`, field: 'from' };
  return { range: { from, to } };
}

export type Shortcut = '7d' | '30d' | 'lastMonth' | 'year';
export const SHORTCUTS: { key: Shortcut; label: string }[] = [
  { key: '7d', label: 'Últimos 7 dias' }, { key: '30d', label: 'Últimos 30 dias' },
  { key: 'lastMonth', label: 'Mês passado' }, { key: 'year', label: 'Este ano' },
];

/** O intervalo de um atalho, recortado pelo primeiro lançamento; null se ele fica todo antes dos lançamentos. */
export function shortcutRange(key: Shortcut, today: string, min: string): { from: string; to: string } | null {
  let from: string, to = today;
  if (key === '7d') from = addDays(today, -6);
  else if (key === '30d') from = addDays(today, -29);
  else if (key === 'year') from = `${year(today)}-01-01`;
  else {
    to = addDays(`${today.slice(0, 7)}-01`, -1);
    from = `${to.slice(0, 7)}-01`;
  }
  if (from < min) from = min;
  return from > to ? null : { from, to };
}

/** Setas: a janela anda o próprio tamanho (para trás -1, para a frente 1) sem sair de [min, max]; null se não anda. */
export function shiftRange(r: { from: string; to: string }, dir: -1 | 1, min: string, max: string): { from: string; to: string } | null {
  const k = daysBetween(r.from, r.to) + 1;
  let from: string, to: string;
  if (dir < 0) {
    from = addDays(r.from, -k);
    if (from < min) from = min;
    to = addDays(from, k - 1);
    if (to > max) to = max;
  } else {
    to = addDays(r.to, k);
    if (to > max) to = max;
    from = addDays(to, -(k - 1));
    if (from < min) from = min;
  }
  return from === r.from && to === r.to ? null : { from, to };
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
  const parts = periodParts(p, end, txns, s, today);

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
    chart: p.mode === 'day' ? null : {
      ...chartOf(p, st.cumulative.map((c) => c.spent), st.maxDay, txns),
      days: cursorDays(p, st.byDay, st.cumulative),
      peakIndex: st.maxDay.spent > 0 ? daysBetween(p.from, st.maxDay.day) : null,
    },
    bubbles: categoryBubbles(st.byCategory).map((b) => {
      const cats = new Set(b.cats);
      return { ...b, detail: detailOf(b.label, parts.filter((x) => cats.has(x.category)), total, s, b.cats.length > 1) };
    }),
    facts,
    merchants: st.topMerchants.map((m) => ({
      name: m.merchant, value: formatBRL(m.spent), count: m.count, minor: m.spent,
      detail: detailOf(m.merchant, parts.filter((x) => x.merchant === m.merchant), total, s, true),
    })),
    spends: p.mode === 'day' ? daySpends(p.from, txns) : [],
  };
}

/** Até quantos px o dedo pode andar e ainda ser um toque (não arrasto nem rolagem). */
export const TAP_SLOP = 10;
/** O gesto de `down` a `up` foi um toque (andou até `TAP_SLOP` px). */
export const isTap = (down: { x: number; y: number }, up: { x: number; y: number }): boolean =>
  Math.hypot(up.x - down.x, up.y - down.y) <= TAP_SLOP;
