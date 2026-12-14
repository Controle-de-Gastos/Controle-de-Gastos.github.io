// Importar extratos: lê cada .xlsx (só em memória), confere, concilia com o que já existe e aplica as regras.
// Um arquivo recusado não entra em nada (nem cobertura). Depois, as respostas às confirmações em grupo viram regras.
// Funções puras: quem chama grava o estado novo de uma vez.
import type { BudgetClass, Coverage, Currency, Txn } from './model';
import { readXlsx } from './xlsx';
import { parseStatement, StatementError, type ParsedStatement } from './statement';
import { classifyStatement } from './classify';
import { importStatement, type ReconcileResult } from './reconcile';
import { applyRules, type Rule } from './rules';
import { matchFixedBills, suggestions as detectSuggestions, type Suggestion } from './recurring';
import { cycleOf, cycles, cycleStartOf, type Cycle } from './budget';
import { amountAt, type FixedBill, type Settings } from './settings';
import { addDays, dayOf } from './dates';
import type { KnownRate } from './fx';
import { estimateMissing } from './estimate';
import { formatBRL, formatCLP, formatUSD } from './money';
import { classifyOutflows, draftChoice, pendingOutflows, sameCounterparty, type OutflowDraft } from './outflows';

export interface ImportState { txns: Txn[]; rules: Rule[]; settings: Settings; coverage: Coverage[] }
export interface FileReport {
  file: string; ok: boolean; error?: string; summary?: ReconcileResult['summary'];
  rows?: number; from?: string; to?: string;   // linhas lidas (inclui recusadas) e período do extrato
}
export interface ImportResult { state: ImportState; reports: FileReport[]; suggestions: Suggestion[] }

export type GroupQuestion = Extract<Suggestion, { type: 'groupCategory' | 'newFixedBill' }>;
export type Answer =
  | { type: 'later' }
  | { type: 'category'; category: string }
  | { type: 'fixedBill'; name: string }
  | { type: 'class'; budgetClass: Extract<BudgetClass, 'variable' | 'savings' | 'ignore'> };

export const REST_BILL_NAME = 'Outras contas fixas (restante)';
const NOTHING = ' Nada deste arquivo foi importado.';
const LABELS: Record<string, string> = { Tipo: 'o tipo', Direção: 'a direção', Status: 'o status', Moeda: 'a moeda' };

const money = (c: Currency, minor: number) => (c === 'BRL' ? formatBRL(minor) : c === 'CLP' ? formatCLP(minor) : formatUSD(minor));
const lcFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Mensagem pt-BR para um arquivo recusado: diz o que não foi reconhecido e que nada dele entrou. */
function parseErrorMessage(e: unknown): string {
  if (!(e instanceof StatementError)) return `Não deu para ler este arquivo.${NOTHING}`;
  switch (e.code) {
    case 'NOT_ASTROPAY':
      return `Este arquivo não parece um extrato do AstroPay.${NOTHING}`;
    case 'TOTALS_MISMATCH': {
      const m = e.mismatch;
      return m
        ? `Os totais de ${m.currency} não batem com o extrato (diferença de ${money(m.currency, m.diff)}).${NOTHING}`
        : `Os totais não batem com o extrato.${NOTHING}`;
    }
    case 'TOTALS_MISSING':
      return `O extrato não traz os totais por moeda para conferir.${NOTHING}`;
    case 'INVALID_ROW':
      return `Uma linha do extrato está ilegível: ${lcFirst(e.detail)}${NOTHING}`;
    case 'HEADER_NOT_FOUND': {
      const label = /^(Tipo|Direção|Status|Moeda) não reconhecid[oa] "(.*)" na linha (\d+)\.$/.exec(e.detail);
      if (label) return `Não reconheci ${LABELS[label[1]]} "${label[2]}" na linha ${label[3]} do extrato.${NOTHING}`;
      return `Não reconheci o layout do extrato: ${lcFirst(e.detail)}${NOTHING}`;
    }
  }
}

function parseFile(bytes: Uint8Array): { p: ParsedStatement } | { error: string } {
  let sheets;
  try {
    sheets = readXlsx(bytes);
  } catch {
    return { error: `Este arquivo não é uma planilha .xlsx.${NOTHING}` };
  }
  try {
    return { p: parseStatement(sheets) };
  } catch (e) {
    return { error: parseErrorMessage(e) };
  }
}

/** Junta intervalos que se sobrepõem ou se tocam (dia seguinte), em ordem. */
export function mergeCoverage(list: Coverage[]): Coverage[] {
  const out: Coverage[] = [];
  for (const c of [...list].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))) {
    const last = out[out.length - 1];
    if (last && c.from <= addDays(last.to, 1)) {
      if (c.to > last.to) out[out.length - 1] = { from: last.from, to: c.to };
    } else out.push({ ...c });
  }
  return out;
}

/** Ciclos reais (salário, dia 10, receita extra: spec §9) do primeiro ao último lançamento. */
export function importCycles(txns: Txn[], settings: Settings): Cycle[] {
  if (!txns.length) return [];
  const until = txns.reduce((a, t) => (dayOf(t.at) > a ? dayOf(t.at) : a), dayOf(txns[0].at));
  return cycles(txns, settings, until);
}

/** Sugestões sobre o estado todo. Categoria em grupo só para compras no cartão: transferências não trazem o destinatário. */
export function importSuggestions(state: ImportState): Suggestion[] {
  const kind = new Map(state.txns.map((t) => [t.id, t.kind]));
  return detectSuggestions(state.txns, state.settings, importCycles(state.txns, state.settings), state.rules)
    .filter((s) => s.type !== 'groupCategory' || s.txnIds.every((id) => kind.get(id) === 'card'));
}

/** Só as perguntas da confirmação em grupo (salário e valor de conta ficam para Ajustes). */
export const groupQuestions = (list: Suggestion[]): GroupQuestion[] =>
  list.filter((s): s is GroupQuestion => s.type === 'groupCategory' || s.type === 'newFixedBill');

/**
 * Importa vários extratos de uma vez (em ordem de período). Cada arquivo é conferido inteiro antes de entrar:
 * recusado, não muda nada. Linhas já existentes (Tipo|Ref) são ignoradas; regras e contas fixas valem para tudo.
 * Compras em CLP/USD sem BRL exato ganham o BRL estimado pelas taxas conhecidas (`known`, spec §3.2).
 */
export function runImport(files: { name: string; bytes: Uint8Array }[], state: ImportState, known: KnownRate[] = []): ImportResult {
  const parsed = files.map((f) => parseFile(f.bytes));
  const reports: FileReport[] = files.map((f, i) => {
    const r = parsed[i];
    return 'error' in r ? { file: f.name, ok: false, error: r.error } : { file: f.name, ok: true };
  });
  const order = parsed
    .map((r, i) => ({ r, i }))
    .filter((x): x is { r: { p: ParsedStatement }; i: number } => 'p' in x.r)
    .sort((a, b) => (a.r.p.from < b.r.p.from ? -1 : a.r.p.from > b.r.p.from ? 1 : a.i - b.i));

  let txns = state.txns;
  let coverage = state.coverage;
  for (const { r: { p }, i } of order) {
    const res = importStatement(txns, classifyStatement(p), { from: p.from, to: p.to });
    txns = res.txns;
    coverage = mergeCoverage([...coverage, { from: p.from, to: p.to }]);
    reports[i] = { file: files[i].name, ok: true, rows: p.rows.length, from: p.from, to: p.to, summary: res.summary };
  }
  txns = estimateMissing(txns, known);
  const startOf = cycleStartOf(txns, state.settings); // valor de conta com histórico: o do ciclo de cada linha
  txns = matchFixedBills(applyRules(txns, state.rules, state.settings.bills, startOf), state.settings.bills, startOf);
  const next: ImportState = { ...state, txns, coverage };
  return { state: next, reports, suggestions: importSuggestions(next) };
}

/** "Falado mas não está no extrato" e "Não registrado durante o mês" desta importação, como estão no estado. */
export function pendingLists(state: ImportState, reports: FileReport[]): { notInStatement: Txn[]; notRegistered: Txn[] } {
  const ids = (k: 'notInStatement' | 'notRegistered') => new Set(reports.flatMap((r) => r.summary?.[k] ?? []));
  const pick = (k: 'notInStatement' | 'notRegistered') => {
    const want = ids(k);
    return state.txns.filter((t) => want.has(t.id) && t.flags.includes(k)).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  };
  return { notInStatement: pick('notInStatement'), notRegistered: pick('notRegistered') };
}

/** Saídas sem classe que a importação trouxe (não estavam em `before`), da mais nova para a mais antiga. */
export function newPendingOutflows(before: Txn[], state: ImportState): Txn[] {
  const old = new Set(before.map((t) => t.id));
  return pendingOutflows(state.txns).filter((t) => !old.has(t.id));
}

/**
 * Escolhas da lista "Saídas sem classe", aplicadas na hora de gravar. Rascunho incompleto fica sem classe (aparece
 * depois na Hoje). "Aplicar a todas iguais" só vale com nome do destinatário (mesmo tipo); "lembrar" vira regra.
 */
export function applyOutflowChoices(state: ImportState, drafts: Record<string, OutflowDraft>, now: string): ImportState {
  let { txns, rules } = state;
  for (const [id, d] of Object.entries(drafts)) {
    const choice = draftChoice(d);
    const t = txns.find((x) => x.id === id);
    if (!choice || !t || t.budgetClass !== 'unclassified') continue;
    const ids = d.all ? sameCounterparty(txns, t) : [id];
    ({ txns, rules } = classifyOutflows(txns, rules, ids, choice, { remember: d.remember, now }));
  }
  return txns === state.txns && rules === state.rules ? state : { ...state, txns, rules };
}

/** Falado sem par: manter (foi em dinheiro/outro meio; o aviso não volta) ou apagar. */
export function resolveNotInStatement(state: ImportState, id: string, choice: 'keep' | 'delete'): ImportState {
  if (choice === 'delete') return { ...state, txns: state.txns.filter((t) => t.id !== id) };
  return {
    ...state,
    txns: state.txns.map((t) => (t.id !== id ? t : {
      ...t,
      flags: t.flags.filter((f) => f !== 'notInStatement'),
      dismissedFlags: [...new Set([...(t.dismissedFlags ?? []), 'notInStatement'])],
    })),
  };
}

const ruleOf = (match: Rule['match'], set: Rule['set'], now: string): Rule => ({ id: `rule|${JSON.stringify([match, set])}`, match, set, createdAt: now });
const withRule = (rules: Rule[], r: Rule) => [...rules.filter((x) => x.id !== r.id), r];
const withManual = (flags: string[]) => (flags.includes('manual') ? flags : [...flags, 'manual']);

/** Muda as linhas do grupo; a que mudou de classe/categoria fica 'manual' (a resposta do usuário vence as regras). */
function editRows(txns: Txn[], ids: string[], change: Partial<Pick<Txn, 'category' | 'budgetClass' | 'fixedBillId'>>): Txn[] {
  const want = new Set(ids);
  return txns.map((t) => {
    if (!want.has(t.id)) return t;
    const changed = (Object.keys(change) as (keyof typeof change)[]).some((k) => t[k] !== change[k]);
    return changed ? { ...t, ...change, flags: withManual(t.flags) } : t;
  });
}

/**
 * Conta fixa real a partir de `bill.fromCycle`: o agregado provisório ('fixas') diminui do mesmo valor dali em diante
 * e passa a se chamar "Outras contas fixas (restante)". Os ciclos anteriores ficam como estavam (spec §5.4b).
 */
export function addFixedBill(s: Settings, bill: FixedBill, cs: Cycle[]): Settings {
  const from = bill.fromCycle;
  const prev = cs.filter((c) => c.start < from).pop()?.start;
  const bills: FixedBill[] = [];
  for (const b of s.bills) {
    if (!b.aggregate || (b.toCycle && b.toCycle < from)) { bills.push(b); continue; }
    const rest: FixedBill = { ...b, name: REST_BILL_NAME, amount: Math.max(0, amountAt(b, from) - bill.amount) };
    delete rest.history; // o restante começa com um valor só; o histórico fica com o pedaço antigo
    if (b.fromCycle >= from || prev === undefined || prev < b.fromCycle) bills.push(rest);
    else bills.push({ ...b, toCycle: prev }, { ...rest, id: `${b.id}@${from}`, fromCycle: from });
  }
  return { ...s, bills: [...bills, bill] };
}

/** A resposta a uma confirmação em grupo vira regra (e conta fixa, se for o caso). "Agora não" não muda nada. */
export function answerSuggestion(state: ImportState, q: GroupQuestion, a: Answer, now: string): ImportState {
  if (a.type === 'later') return state;
  let { txns, rules, settings } = state;
  if (q.type === 'groupCategory') {
    if (a.type !== 'category') return state;
    rules = withRule(rules, ruleOf({ merchant: q.merchant }, { category: a.category }, now));
    txns = editRows(txns, q.txnIds, { category: a.category });
  } else {
    if (a.type !== 'fixedBill' && a.type !== 'class') return state;
    if (q.kind !== 'pixOut' && q.kind !== 'p2pOut' && q.kind !== 'bill') return state;
    const match: Rule['match'] = { kind: q.kind, amountAround: q.amount, dayAround: q.dueDay };
    if (a.type === 'fixedBill') {
      const cs = importCycles(txns, settings);
      const firstDay = txns.filter((t) => q.txnIds.includes(t.id)).map((t) => dayOf(t.at)).sort()[0] ?? dayOf(now);
      const bill: FixedBill = {
        id: `bill|${q.kind}|${q.dueDay}|${q.amount}`, name: a.name.trim() || 'Conta fixa', amount: q.amount, dueDay: q.dueDay,
        payKind: q.kind, variable: false, fromCycle: cycleOf(firstDay, cs)?.start ?? firstDay,
      };
      settings = addFixedBill(settings, bill, cs);
      rules = withRule(rules, ruleOf(match, { budgetClass: 'fixed', fixedBillId: bill.id }, now));
      txns = editRows(txns, q.txnIds, { budgetClass: 'fixed', fixedBillId: bill.id });
    } else {
      rules = withRule(rules, ruleOf(match, { budgetClass: a.budgetClass }, now));
      txns = editRows(txns, q.txnIds, { budgetClass: a.budgetClass });
    }
  }
  return { ...state, txns: applyRules(txns, rules, settings.bills, cycleStartOf(txns, settings)), rules, settings };
}
