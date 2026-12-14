// Conciliação: junta o extrato importado ao que já existe e casa os registros
// falados/comprovantes com as linhas do extrato. Funções puras, sem estado.
import type { Coverage, Kind, Txn } from './model';
import { addDays, dayOf, daysBetween } from './dates';
import { detectNuances, FEE_START } from './alerts';

export interface ReconcileResult {
  txns: Txn[];   // estado novo completo
  summary: {
    added: number; matched: number; duplicatesSkipped: number;
    notInStatement: string[]; notRegistered: string[]; feesClp: number; reversalsWithoutFee: string[];
  };
}

const CARD_FEE = 1.025;
const RECEIPT_WINDOW_MIN = 190;   // 3 h 10: telefone (Chile) 0–1 h, PDF até ~3 h de diferença do extrato
const VOICE_VALUE_TOL = 0.02;
const VOICE_CONVERTED_TOL = 0.05;
const VOICE_BRL_TOL = 5;          // R$ 0,05
const BRL_OUT: ReadonlySet<Kind> = new Set<Kind>(['pixOut', 'p2pOut', 'bill']);
const INBOUND: ReadonlySet<Kind> = new Set<Kind>(['incomePix', 'p2pIn', 'other']);
const SPEND: ReadonlySet<Kind> = new Set<Kind>(['card', 'pixOut', 'p2pOut', 'bill']);

const minutes = (at: string) => Date.parse(`${at}:00Z`) / 60000;
const dt = (a: string, b: string) => Math.abs(minutes(a) - minutes(b));
const dayGap = (a: string, b: string) => Math.abs(daysBetween(dayOf(a), dayOf(b)));
const isEntry = (t: Txn) => t.source !== 'statement';
const isPixVoice = (t: Txn) => BRL_OUT.has(t.kind);
const feeFactor = (row: Txn) => (row.currency !== 'BRL' && dayOf(row.at) >= FEE_START ? CARD_FEE : 1);
const family = (k: Kind): string => (INBOUND.has(k) ? 'inbound' : k);

function similarity(a: Txn, b: Txn): number {
  const x = (a.merchant ?? a.merchantRaw ?? '').toLowerCase().trim();
  const y = (b.merchant ?? b.merchantRaw ?? '').toLowerCase().trim();
  if (!x || !y) return 0;
  if (x === y) return 2;
  return x.includes(y) || y.includes(x) ? 1 : 0;
}

/** Pontuação do par (menor é melhor) ou null se não casa. */
type Scorer = (entry: Txn, row: Txn) => number[] | null;

/** Comprovante ↔ linha: mesmo tipo e moeda, valor do extrato (BRL exato; CLP/USD ±1 centésimo), horário ±3 h 10. */
const receiptScore: Scorer = (e, r) => {
  if (family(e.kind) !== family(r.kind) || e.currency !== r.currency) return null;
  const diff = Math.abs(e.amount - r.amount);
  if (diff > (e.currency === 'BRL' ? 0 : 1)) return null;
  const gap = dt(e.at, r.at);
  if (!(gap <= RECEIPT_WINDOW_MIN)) return null;
  return [gap, diff, -similarity(e, r)];
};

/** Falado ↔ linha na mesma moeda (CLP/USD com taxa ±2%; BRL ±R$ 0,05; PIX só com saídas BRL). Data ±1 dia. */
const voiceDirectScore: Scorer = (v, r) => {
  if (Math.sign(v.amount) !== Math.sign(r.amount) || dayGap(v.at, r.at) > 1) return null;
  let rel: number;
  if (v.currency === 'BRL') {
    if (r.currency !== 'BRL') return null;
    if (isPixVoice(v) ? !BRL_OUT.has(r.kind) : !(BRL_OUT.has(r.kind) || r.kind === 'card')) return null;
    const diff = Math.abs(v.amount - r.amount);
    if (diff > VOICE_BRL_TOL) return null;
    rel = diff / Math.abs(r.amount);
  } else {
    if (r.currency !== v.currency || r.kind !== v.kind) return null;
    const diff = Math.abs(Math.abs(r.amount) - Math.abs(v.amount) * feeFactor(r));
    if (diff > Math.abs(r.amount) * VOICE_VALUE_TOL) return null;
    rel = diff / Math.abs(r.amount);
  }
  return [rel, dt(v.at, r.at), -similarity(v, r)];
};

/** Falado em BRL ↔ compra em CLP/USD convertida pela taxa do registro (±5%). */
const voiceConvertedScore: Scorer = (v, r) => {
  if (v.currency !== 'BRL' || isPixVoice(v) || !v.rate || r.kind !== 'card' || r.currency === 'BRL') return null;
  if (Math.sign(v.amount) !== Math.sign(r.amount) || dayGap(v.at, r.at) > 1) return null;
  const est = Math.round(Math.abs(r.amount) / v.rate);
  const diff = Math.abs(est - Math.abs(v.amount));
  if (diff > Math.abs(v.amount) * VOICE_CONVERTED_TOL) return null;
  return [diff / Math.abs(v.amount), dt(v.at, r.at), -similarity(v, r)];
};

const cmp = (a: number[], b: number[]) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
};

/** Atribuição gulosa pelos melhores pares; cada registro e cada linha entram em no máximo um par. */
function assign(entries: Txn[], rows: Txn[], score: Scorer, takenRows: Set<string>, matched: Map<string, string>) {
  const pairs: { e: Txn; r: Txn; s: number[] }[] = [];
  for (const e of entries) {
    if (matched.has(e.id)) continue;
    for (const r of rows) {
      if (takenRows.has(r.id)) continue;
      const s = score(e, r);
      if (s) pairs.push({ e, r, s });
    }
  }
  pairs.sort((a, b) => cmp(a.s, b.s) || a.e.id.localeCompare(b.e.id) || a.r.id.localeCompare(b.r.id));
  for (const p of pairs) {
    if (matched.has(p.e.id) || takenRows.has(p.r.id)) continue;
    matched.set(p.e.id, p.r.id);
    takenRows.add(p.r.id);
  }
}

const addUnique = (list: string[], v: string) => (list.includes(v) ? list : [...list, v]);

/**
 * A linha do extrato vence: herda categoria, BRL exato e conta fixa; o registro vira um id em linkedIds.
 * O que o usuário escolheu no registro vale: registro 'manual' leva classe, categoria e a marca 'manual' (se a linha
 * não foi editada); linha ainda sem classe (PIX, conta) fica com a classe confirmada no registro.
 */
function absorb(row: Txn, e: Txn): Txn {
  const out: Txn = { ...row, linkedIds: addUnique(row.linkedIds, e.id), flags: row.flags.filter((f) => f !== 'notRegistered') };
  if (!isManual(row) && isManual(e)) {
    out.budgetClass = e.budgetClass;
    if (e.category) out.category = e.category; else delete out.category;
    out.flags = addUnique(out.flags, 'manual');
  } else {
    if (e.category && !isManual(row)) out.category = e.category;
    if (!isManual(row) && row.budgetClass === 'unclassified' && e.budgetClass !== 'unclassified') out.budgetClass = e.budgetClass;
  }
  if (!out.merchant && e.merchant) out.merchant = e.merchant;
  if (e.fixedBillId) {
    out.fixedBillId = e.fixedBillId;
    // o registro reconhecido como conta fixa leva a classe junto (a linha do extrato não editada à mão não fica 'variable' ligada a uma conta)
    if (!isManual(row)) out.budgetClass = 'fixed';
  }
  if (e.txId && !out.txId) out.txId = e.txId;
  const exact = e.brl !== undefined && (e.brlSource === 'exact' || e.source === 'receipt');
  if (exact && row.currency !== 'BRL') {
    out.brl = e.brl;
    out.brlSource = 'exact';
    if (e.rate !== undefined && e.rateSource === 'receipt') { out.rate = e.rate; out.rateSource = 'receipt'; }
  }
  return out;
}

/**
 * Contrato dos ids: linhas do extrato são `${tipo}|${ref}` (sempre com '|'); falado/comprovante são uuid (sem '|').
 * Assim, em `linkedIds` de uma linha do extrato, ids sem '|' são vínculos de conciliação e ids com '|' são
 * pares de estorno/PIX devolvido, derivados por detectNuances.
 */
const isStatementId = (id: string) => id.includes('|');
const hasOldLink = (r: Txn) => r.linkedIds.some((id) => !isStatementId(id));
const DERIVED_FLAGS = ['reversalWithoutFee', 'unmatchedReversal', 'duplicateCharge', 'oddFee'];
const dismissed = (t: Txn, f: string) => !!t.dismissedFlags?.includes(f);
const isManual = (t: Txn) => t.flags.includes('manual');

/** Limpa o que detectNuances deriva (pares, sugestões, flags) para recalcular do zero; vínculos com registros ficam. */
function clearDerived(t: Txn): Txn {
  const pixPaired = t.kind === 'pixOut' && t.linkedIds.some(isStatementId);
  const out: Txn = { ...t, linkedIds: t.linkedIds.filter((id) => !isStatementId(id)), flags: t.flags.filter((f) => !DERIVED_FLAGS.includes(f)) };
  delete out.suggestedLinkIds;
  if (pixPaired && !isManual(t) && t.budgetClass === 'ignore') out.budgetClass = 'unclassified';
  return out;
}

/**
 * Soma o extrato ao estado: ignora ids já existentes (Tipo|Ref), casa registros falados/comprovantes
 * com linhas do extrato e recalcula as nuances (taxa, estornos) sobre o conjunto todo.
 */
export function importStatement(current: Txn[], incoming: Txn[], coverage: Coverage): ReconcileResult {
  const seen = new Set(current.map((t) => t.id));
  const before = new Map(current.map((t) => [t.id, t]));
  const added: Txn[] = [];
  let duplicatesSkipped = 0;
  for (const t of incoming) {
    if (seen.has(t.id)) { duplicatesSkipped++; continue; }
    seen.add(t.id);
    added.push(t);
  }
  const newIds = new Set(added.map((t) => t.id));
  let all = [...current, ...added];

  const rows = all.filter((t) => t.source === 'statement' && !hasOldLink(t));
  const takenRows = new Set<string>();
  const matched = new Map<string, string>();   // id do registro → id da linha
  const entries = all.filter(isEntry);
  assign(entries.filter((e) => e.source === 'receipt'), rows, receiptScore, takenRows, matched);
  const voices = entries.filter((e) => e.source === 'voice');
  assign(voices, rows, voiceDirectScore, takenRows, matched);
  assign(voices, rows, voiceConvertedScore, takenRows, matched);

  const byId = new Map(all.map((t) => [t.id, t]));
  const absorbed = new Map<string, Txn>();
  for (const [eid, rid] of matched) absorbed.set(rid, absorb(absorbed.get(rid) ?? byId.get(rid)!, byId.get(eid)!));
  all = all.filter((t) => !matched.has(t.id)).map((t) => absorbed.get(t.id) ?? t);

  // nuances são dado derivado: limpa o derivado das linhas do extrato e recalcula uma vez sobre o conjunto
  const stmtRows = all.filter((t) => t.source === 'statement').map(clearDerived);
  const manual = new Map(stmtRows.filter(isManual).map((t) => [t.id, { budgetClass: t.budgetClass, category: t.category }]));
  const nuanced = new Map(detectNuances(stmtRows).map((t) => [t.id, t]));
  all = all.map((t) => {
    const n = nuanced.get(t.id);
    if (!n) return t;
    const m = manual.get(t.id);
    // PIX devolvido com o par: o dinheiro voltou, então o par (fora do orçamento) vence a classe escolhida à mão
    const returnedPair = (n.kind === 'pixOut' || n.kind === 'pixReturn') && n.budgetClass === 'ignore' && n.linkedIds.some(isStatementId);
    if (m && !returnedPair) {
      n.budgetClass = m.budgetClass;
      if (m.category === undefined) delete n.category; else n.category = m.category;
    }
    // BRL exato (comprovante) prova a taxa: o aviso de taxa fora do padrão não se aplica
    if (n.currency !== 'BRL' && n.brlSource === 'exact') n.flags = n.flags.filter((f) => f !== 'oddFee');
    n.flags = n.flags.filter((f) => !dismissed(n, f));
    return n;
  });

  const from = addDays(coverage.from, -1);
  const to = addDays(coverage.to, 1);
  const notInStatement: string[] = [];
  all = all.map((t) => {
    if (!isEntry(t)) return t;
    const day = dayOf(t.at);
    if (day < from || day > to) return t;   // fora do intervalo novo: a marca que já existia fica como está
    const flags = t.flags.filter((f) => f !== 'notInStatement');
    if (!dismissed(t, 'notInStatement')) { notInStatement.push(t.id); flags.push('notInStatement'); }
    return { ...t, flags };
  });

  const notRegistered: string[] = [];
  all = all.map((t) => {
    if (!newIds.has(t.id) || t.source !== 'statement' || !SPEND.has(t.kind) || t.status !== 'approved' || absorbed.has(t.id) || dismissed(t, 'notRegistered')) return t;
    notRegistered.push(t.id);
    return { ...t, flags: addUnique(t.flags, 'notRegistered') };
  });

  // ordem estável das flags: reimportar produz exatamente o mesmo estado
  all = all.map((t) => (t.source === 'statement' && t.flags.length > 1 ? { ...t, flags: [...t.flags].sort() } : t));

  const statementRows = all.filter((t) => t.source === 'statement');
  const feesClp = statementRows.filter((t) => newIds.has(t.id) && t.currency === 'CLP' && t.kind === 'card').reduce((s, t) => s + Math.abs(t.feeMinor ?? 0), 0);
  const reversalsWithoutFee = statementRows
    .filter((t) => t.flags.includes('reversalWithoutFee') && !before.get(t.id)?.flags.includes('reversalWithoutFee'))
    .map((t) => t.id);

  return { txns: all, summary: { added: added.length, matched: matched.size, duplicatesSkipped, notInStatement, notRegistered, feesClp, reversalsWithoutFee } };
}

/** O mesmo comprovante já registrado: mesmo número da transação, ou mesmo horário, valor, moeda e tipo. */
export function findDuplicateReceipt(current: Txn[], entry: Txn): Txn | undefined {
  if (entry.source !== 'receipt') return undefined;
  if (entry.txId) {
    const same = current.find((t) => t.txId === entry.txId);
    if (same) return same;
  }
  return current.find((t) => t.source === 'receipt' && t.at === entry.at && t.amount === entry.amount && t.currency === entry.currency && t.kind === entry.kind);
}

const inCoverage = (day: string, coverage: Coverage[]) => coverage.some((c) => day >= addDays(c.from, -1) && day <= addDays(c.to, 1));

/**
 * Registro feito depois de importar o extrato do dia: a linha do extrato que casa (pelas mesmas regras da importação)
 * o absorve. Como na importação, só linhas sem vínculo com outro registro (o segundo café de mesmo valor é outra
 * compra); a exceção é o comprovante com o mesmo número da transação que a linha já guarda.
 */
function statementMatch(current: Txn[], entry: Txn): Txn | undefined {
  const scorers = entry.source === 'receipt' ? [receiptScore] : [voiceDirectScore, voiceConvertedScore];
  for (const score of scorers) {
    let best: { t: Txn; s: number[] } | undefined;
    for (const r of current) {
      if (r.source !== 'statement') continue;
      if (hasOldLink(r) && !(entry.txId && r.txId === entry.txId)) continue;
      const s = score(entry, r);
      if (!s) continue;
      if (!best || cmp(s, best.s) < 0 || (cmp(s, best.s) === 0 && r.id < best.t.id)) best = { t: r, s };
    }
    if (best) return best.t;
  }
  return undefined;
}

/** Falado × comprovante (mesmo critério de valor/dia do falado): o comprovante vence, herda categoria e o falado vira linkedId. */
const entryPairScore = (voice: Txn, receipt: Txn): number[] | null => {
  if (voice.currency === 'BRL' && receipt.currency !== 'BRL') {
    if (isPixVoice(voice) || receipt.kind !== 'card' || receipt.brl === undefined || dayGap(voice.at, receipt.at) > 1) return null;
    const diff = Math.abs(Math.abs(receipt.brl) - Math.abs(voice.amount));
    return diff <= Math.abs(receipt.brl) * VOICE_CONVERTED_TOL ? [diff / Math.abs(receipt.brl), dt(voice.at, receipt.at)] : null;
  }
  const s = voiceDirectScore(voice, receipt);
  return s && (voice.currency === 'BRL' ? family(voice.kind) === family(receipt.kind) || (!isPixVoice(voice) && receipt.kind === 'card') : true) ? s : null;
};

/**
 * Junta um registro novo ao que já existe. Dentro do período coberto por extratos, casa com a linha do extrato
 * (que vence e o absorve); senão, falado × comprovante da mesma compra viram um só (o comprovante vence).
 */
export function attachEntry(current: Txn[], entry: Txn, coverage: Coverage[] = []): { txns: Txn[]; mergedInto?: string } {
  if (current.some((t) => t.id === entry.id)) return { txns: current };
  if (entry.source === 'statement') return { txns: [...current, entry] };
  const row = inCoverage(dayOf(entry.at), coverage) ? statementMatch(current, entry) : undefined;
  if (row) {
    const merged = absorb(row, entry);
    // BRL exato (comprovante) prova a taxa: o aviso de taxa fora do padrão não se aplica
    if (merged.currency !== 'BRL' && merged.brlSource === 'exact') merged.flags = merged.flags.filter((f) => f !== 'oddFee');
    return { txns: current.map((t) => (t.id === row.id ? merged : t)), mergedInto: row.id };
  }
  const wantSource = entry.source === 'receipt' ? 'voice' : 'receipt';
  let best: { t: Txn; s: number[] } | undefined;
  for (const t of current) {
    if (t.source !== wantSource) continue;
    const s = entry.source === 'receipt' ? entryPairScore(t, entry) : entryPairScore(entry, t);
    if (s && (!best || cmp(s, best.s) < 0)) best = { t, s };
  }
  if (!best) return { txns: [...current, entry] };
  const voice = entry.source === 'voice' ? entry : best.t;
  const receipt = entry.source === 'receipt' ? entry : best.t;
  const merged: Txn = { ...receipt, linkedIds: addUnique(receipt.linkedIds, voice.id) };
  if (voice.category) merged.category = voice.category;
  if (!merged.merchant && voice.merchant) merged.merchant = voice.merchant;
  if (voice.fixedBillId && !merged.fixedBillId) merged.fixedBillId = voice.fixedBillId;
  const txns = current.filter((t) => t.id !== best!.t.id && t.id !== entry.id);
  return { txns: [...txns, merged], mergedInto: merged.id };
}
