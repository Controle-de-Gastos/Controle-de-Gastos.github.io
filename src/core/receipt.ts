// Texto de comprovante do AstroPay (OCR ou colado) → rascunho de lançamento.
import type { Currency } from './model';
import { parseNumberPtBr, toMinor } from './money';

export type ReceiptType = 'card' | 'cardRefund' | 'cardDeclined' | 'pixOut' | 'pixIn' | 'pixReturn' | 'p2pOut' | 'p2pIn' | 'bill';

export interface ReceiptDraft {
  type: ReceiptType;
  at?: string;
  merchantRaw?: string;
  amount?: number; currency?: Currency;                        // valor do topo da tela, com sinal, minor
  clpOriginal?: number; clpFee?: number; clpTotal?: number; perBrl?: number; brl?: number;   // brl com sinal
  txId?: string; counterparty?: string; declineReason?: string;
  lowConfidence: string[];
}

const MONTHS: Record<string, number> = {
  janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
  enero: 1, febrero: 2, mayo: 5, junio: 6, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
};

const CUR = '(BRL|CLP|USD)';
/** Valor do topo da tela do app: "-16.213,45 CLP", "BRL -94,32 BRL". O OCR às vezes perde o sinal. */
const TOP_AMOUNT = new RegExp(`^(?:${CUR}\\s+)?([+\\-−–])?\\s*([\\d.,]+)\\s*${CUR}$`, 'i');
const CUR_FIRST = new RegExp(`^(?:Total\\s+)?${CUR}\\s+([\\d.,]+)$`, 'i');
const VALUE_WITH_CUR = new RegExp(`([\\d.,]+)\\s*${CUR}\\b|\\b${CUR}\\s+([\\d.,]+)`, 'i');
/** Valor em R$ perto de "Valor gasto": até ~8 caracteres de lixo antes (a bandeira vira "& sr "); o sinal não vale. */
const BRL_NEAR = /^\D{0,8}?(\d[\d.,]*)\s*BRL\b/i;
const REFUND_WORDS = /reembolso|estorno|reversion|devolucao|devolucion/;

/** Rótulos dos comprovantes (sem acento, minúsculas): nunca são valor de outro rótulo, nome ou número. */
const LABELS = new Set([
  'pagador', 'recebedor', 'instituicao', 'institucion', 'agencia', 'conta', 'cuenta', 'cpf / cnpj', 'cpf/cnpj', 'cpf', 'cnpj',
  'tipo de transacao', 'tipo de transaccion', 'id da transacao', 'id de la transaccion', 'numero da transacao', 'numero de transaccion',
  'enviado por', 'enviado para', 'enviado a', 'destinatario', 'beneficiario', 'remitente', 'entidade', 'entidad', 'astrotag', 'astropay',
]);
const NOT_A_NAME = /^(pix|astropay|astrotag|instituicao|institucion|entidade|entidad|agencia|conta|cuenta)$/;
const isLabel = (folded: string) => LABELS.has(folded.replace(/\s*[:：]$/, ''));
/** A linha começa com um rótulo ("Instituição", "Id da transação E000…"): não é valor do rótulo de cima. */
const startsWithLabel = (folded: string) => [...LABELS].some((l) => folded === l || new RegExp(`^${l.replace('/', '\\/')}(\\s|:|$)`).test(folded));
const HEADER = /^(astropay|comprovante|comprobante)\b|^\d{1,2}\/\d{1,2}\/\d{2,4}\b/;

/**
 * Número de transação de verdade (PIX "E…" de 32, UUID, hex de 32): sem espaço, 8+ caracteres e algum dígito
 * ("AstroPay", "PIX" nunca são). Documento mascarado (* ou •) e número curto só de dígitos e separadores
 * (agência, conta, CPF/CNPJ) também não.
 */
export function isTxId(s: string | undefined): s is string {
  if (!s || /\s/.test(s) || s.length < 8 || !/\d/.test(s) || /[*•]/.test(s)) return false;
  return !(/^[\d.\-/]+$/.test(s) && s.length < 20);
}

const HAS_LETTERS = /\p{L}{2,}/u;
const NUMERIC = /^[\d\s.\-/]*\d[\d\s.\-/]*$/;
/** Que valor cada rótulo do PDF em colunas aceita: um par que não confere mostra que as colunas desalinharam. */
const PAIR_CHECK: Record<string, (v: string) => boolean> = {
  agencia: (v) => NUMERIC.test(v), conta: (v) => NUMERIC.test(v), cuenta: (v) => NUMERIC.test(v),
  'cpf / cnpj': (v) => !HAS_LETTERS.test(v), 'cpf/cnpj': (v) => !HAS_LETTERS.test(v), cpf: (v) => !HAS_LETTERS.test(v), cnpj: (v) => !HAS_LETTERS.test(v),
  'id da transacao': isTxId, 'id de la transaccion': isTxId,
  astrotag: (v) => /^\$\S+$/.test(v), entidade: (v) => HAS_LETTERS.test(v), entidad: (v) => HAS_LETTERS.test(v),
};
/** Rótulos de nome (pessoa, instituição, tipo): o valor tem letras e não é número. */
const NAME_LABELS = new Set(['pagador', 'recebedor', 'instituicao', 'institucion', 'tipo de transacao', 'tipo de transaccion', 'enviado por', 'enviado para', 'destinatario', 'beneficiario', 'remitente', 'entidade', 'entidad']);
function pairOk(label: string, value: string): boolean {
  const l = fold(label).replace(/\s*[:：]$/, '');
  const v = value.trim();
  if (PAIR_CHECK[l]) return PAIR_CHECK[l](v);   // (Entidade aceita "AstroPay")
  if (startsWithLabel(fold(v))) return false;
  if (NAME_LABELS.has(l)) return HAS_LETTERS.test(v) && !NUMERIC.test(v) && !/^\$/.test(v);
  return true;   // rótulo que o OCR embaralhou ("ERE CNE"): não dá para conferir
}

/** Minúsculas e sem acentos; mantém o comprimento (NFC → cada letra acentuada vira uma letra). */
function fold(s: string): string {
  return s.normalize('NFC').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, '0');
}

/** Número com vírgula decimal (pt/es) ou, nos PDFs, com ponto decimal. */
function parseNum(s: string, dotDecimal: boolean): number | null {
  if (dotDecimal) {
    const t = s.replace(/,/g, '');
    return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
  }
  return parseNumberPtBr(s);
}

function parseAt(text: string): { at: string; dateOnly: boolean } | null {
  const f = fold(text);
  let m = /(\d{1,2})\s+de\s+([a-z]+)\s+de\s+(\d{4})[^\d]{1,12}(\d{1,2}):(\d{2})\s*(am|pm)?/.exec(f);
  if (m && MONTHS[m[2]]) {
    let h = Number(m[4]);
    if (m[6] === 'pm' && h < 12) h += 12;
    if (m[6] === 'am' && h === 12) h = 0;
    return { at: `${m[3]}-${pad(MONTHS[m[2]])}-${pad(Number(m[1]))}T${pad(h)}:${m[5]}`, dateOnly: false };
  }
  m = /(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\s*-\s*(\d{1,2}):(\d{2})/.exec(f);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return { at: `${y}-${pad(Number(m[2]))}-${pad(Number(m[1]))}T${pad(Number(m[4]))}:${m[5]}`, dateOnly: false };
  }
  m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(f);
  if (m) return { at: `${m[3]}-${pad(Number(m[2]))}-${pad(Number(m[1]))}T00:00`, dateOnly: true };
  return null;
}

interface Doc { lines: string[]; folded: string[] }

/** Valor de um rótulo: o resto da linha ou, se vazio, a linha seguinte (se ela não for outro rótulo). */
function field(doc: Doc, labels: string[]): string | undefined {
  for (const label of labels) {
    const re = new RegExp(`^(?:${label})(?:\\s*[:：]\\s*|\\s+|$)(.*)$`, 'i');
    for (let i = 0; i < doc.folded.length; i++) {
      const m = re.exec(doc.folded[i]);
      if (!m) continue;
      const rest = doc.lines[i].slice(doc.lines[i].length - m[1].length).trim();
      if (rest) return rest;
      const next = doc.lines[i + 1]?.trim();
      if (next && !startsWithLabel(doc.folded[i + 1])) return next;
    }
  }
  return undefined;
}

/** Nome lido (quem recebeu, estabelecimento) que não é palavra de rótulo ("AstroPay", "Instituição", "PIX"). */
function nameOrNothing(s: string | undefined): string | undefined {
  const v = s?.trim();
  return v && /\p{L}/u.test(v) && !NOT_A_NAME.test(fold(v)) && !isLabel(fold(v)) ? v : undefined;   // nome tem letra
}

/**
 * PDF lido em colunas: o OCR devolve todos os rótulos ("Pagador", "Instituição"…), depois o cabeçalho e o valor, e
 * depois todos os valores, na mesma ordem. Volta a "rótulo valor" por linha quando as contagens batem e cada par
 * confere (pairOk). Senão (o OCR perdeu ou juntou uma linha), só o último par (o Id, que fecha as duas colunas) é seguro.
 */
function unColumn(lines: string[]): { lines: string[]; columns?: 'paired' | 'mismatch' } {
  const folded = lines.map(fold);
  const t = lines.findIndex((l) => CUR_FIRST.test(l));
  if (t < 0) return { lines };
  const head: string[] = [];
  const labels: string[] = [];
  let known = 0;
  for (let i = 0; i < t; i++) {
    if (HEADER.test(folded[i])) head.push(lines[i]);
    else {
      labels.push(lines[i]);
      if (isLabel(folded[i])) known++;
    }
  }
  if (known < 3) return { lines };
  const values = lines.slice(t + 1);
  // contagens iguais nem sempre bastam (o OCR pode perder um rótulo de um bloco e um valor de outro): cada par confere
  if (values.length === labels.length && labels.every((l, k) => pairOk(l, values[k]))) {
    return { lines: [...head, lines[t], ...labels.map((l, k) => `${l} ${values[k]}`)], columns: 'paired' };
  }
  const last = labels.length - 1;
  const idLast = last >= 0 && /^(id da transacao|id de la transaccion)$/.test(fold(labels[last])) && isTxId(values.at(-1));
  const rows = labels.map((l, k) => (k === last && idLast ? `${l} ${values.at(-1)}` : l));
  return { lines: [...head, lines[t], ...rows], columns: 'mismatch' };
}

function amountIn(value: string | undefined, dotDecimal = false): { minor: number; currency: Currency } | undefined {
  if (!value) return undefined;
  const m = VALUE_WITH_CUR.exec(value);
  if (!m) return undefined;
  const n = parseNum(m[1] ?? m[4], dotDecimal);
  if (n === null) return undefined;
  return { minor: toMinor(n), currency: (m[2] ?? m[3]).toUpperCase() as Currency };
}

function check(d: ReceiptDraft): string[] {
  const flags = new Set(d.lowConfidence);
  const { clpOriginal: o, clpFee: f, clpTotal: t } = d;
  const feeOk = o === undefined || f === undefined || Math.abs(f - Math.round(o * 0.025)) <= 1;
  const sumOk = o === undefined || f === undefined || t === undefined || Math.abs(o + f - t) <= 1;
  if (!feeOk) flags.add('clpFee');
  if (!sumOk) flags.add('clpTotal');
  const total = t ?? (d.currency && d.currency !== 'BRL' && d.amount !== undefined ? Math.abs(d.amount) : undefined);
  if (total !== undefined && d.perBrl && d.brl !== undefined) {
    const calc = total / 100 / d.perBrl;
    const real = Math.abs(d.brl) / 100;
    if (Math.abs(calc - real) > Math.max(0.02, real * 0.0001)) { flags.add('perBrl'); flags.add('brl'); }
  }
  if (t !== undefined && d.amount !== undefined && d.currency === 'CLP' && Math.abs(Math.abs(d.amount) - t) > 1) {
    flags.add('amount'); flags.add('clpTotal');
  }
  return [...flags];
}

export function parseReceipt(text: string): ReceiptDraft | null {
  const raw = text.normalize('NFC').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const { lines, columns } = unColumn(raw);
  const doc: Doc = { lines, folded: lines.map(fold) };
  const all = doc.folded.join('\n');
  const isCard = doc.folded.some((l) => /^(cartao|tarjeta)\b/.test(l) || /^(nome do comercio|nombre del comercio)\b/.test(l));
  const isDate = (i: number) => i < lines.length && parseAt(lines[i])?.dateOnly === false;

  // Valor do topo: a primeira linha "-16.213,45 CLP"; nos PDFs, "BRL 1.00" sem sinal. Na tela de compra no cartão
  // (com a data logo abaixo), o valor sem sinal também vale: o OCR às vezes perde o "-". Se o número do topo não se
  // lê ("-16.2153,45"), fica sem valor (para conferir), mas com a moeda; nunca vale uma linha de baixo no lugar.
  let top: { amount?: number; currency: Currency; idx: number; signed: boolean } | undefined;
  let pdfLike = false;
  let brlLine: number | undefined;
  for (let i = 0; i < lines.length; i++) {
    const m = TOP_AMOUNT.exec(lines[i]);
    if (!m) continue;
    const cur = m[4].toUpperCase() as Currency;
    const signed = m[2] !== undefined;
    const n = parseNumberPtBr(m[3]);
    if (!top) {
      if (!signed && !(isCard && isDate(i + 1))) continue;
      top = { currency: cur, idx: i, signed };
      if (n !== null) top.amount = (signed && /[-−–]/.test(m[2]) ? -1 : 1) * toMinor(n);
    } else if (signed && n !== null && brlLine === undefined && cur === 'BRL' && top.currency !== 'BRL') brlLine = i;
  }
  if (!top) {
    for (let i = 0; i < lines.length; i++) {
      const m = CUR_FIRST.exec(lines[i]);
      const n = m ? parseNum(m[2], true) : null;
      if (m && n !== null) { top = { amount: -toMinor(n), currency: m[1].toUpperCase() as Currency, idx: i, signed: false }; pdfLike = true; break; }
    }
  }
  const spent = doc.folded.findIndex((l) => /^valor gasto\b/.test(l));
  const refundWords = REFUND_WORDS.test(all);
  // sem sinal na tela do cartão: gasto, a não ser que a tela fale em reembolso/estorno
  let unsignedDoubt = false;
  if (top && !top.signed && !pdfLike && top.amount !== undefined) {
    if (refundWords) top.amount = Math.abs(top.amount);
    else {
      top.amount = -Math.abs(top.amount);
      unsignedDoubt = spent < 0;   // a tela de compra tem "Valor gasto"; sem ele, o sinal perdido pode ser de estorno
    }
  }

  const tipo = fold(field(doc, ['Tipo de transa[cç][aã]o', 'Tipo(?! de cambio)']) ?? '');
  const status = fold(field(doc, ['Status', 'Estado']) ?? '');
  const isDeclined = /rejeitad|rechazad/.test(status);
  const detailHints = /valor original|processamento internacional|procesamiento internacional|taxa de cambio|tipo de cambio/.test(all);
  const isBill = /pagamento de conta|pago de (servicios|cuenta)/.test(tipo) || /pagamento de servicos|pago de servicios/.test(all);
  const titleFolded = top && top.idx > 0 ? doc.folded[top.idx - 1] : '';
  const isReturn = /^(estorno|reversion|devolucao)/.test(titleFolded) || /numero de revers/.test(all);
  const amt = top?.amount ?? 0;

  let type: ReceiptType | null = null;
  if (top) {
    if (isDeclined) type = 'cardDeclined';
    else if (isBill) type = 'bill';
    else if (isReturn) type = 'pixReturn';
    else if (/pix/.test(tipo)) type = amt > 0 ? 'pixIn' : 'pixOut';
    else if (/astropay/.test(tipo) || (pdfLike && /comprovante de transferencia|comprobante de transferencia/.test(all))) type = amt < 0 ? 'p2pOut' : 'p2pIn';
    // PDF "Comprovante de pagamento" com pagador e recebedor é PIX, mesmo quando o OCR perde a palavra "PIX" do tipo
    else if (pdfLike && /comprovante de pagamento|comprobante de pago/.test(all) && /^(pagador|recebedor)\b/m.test(all)) type = 'pixOut';
    else if (isCard) type = amt > 0 || /reembolso de cartao/.test(all) || (top.amount === undefined && refundWords) ? 'cardRefund' : 'card';
  } else if (detailHints) {
    type = 'card';
  }
  if (!type) return null;

  const draft: ReceiptDraft = { type, lowConfidence: [] };
  if (top) {
    if (top.amount !== undefined) draft.amount = top.amount;
    else draft.lowConfidence.push('amount');
    draft.currency = top.currency;
  }
  if (unsignedDoubt) draft.lowConfidence.push('amount', 'direction');   // a folha pergunta: compra ou estorno?
  const when = parseAt(lines.join('\n'));
  if (when) {
    draft.at = when.at;
    if (when.dateOnly) draft.lowConfidence.push('at');
  }

  const title = top && top.idx > 0 && !pdfLike ? nameOrNothing(lines[top.idx - 1]) : undefined;
  const txId = field(doc, ['Numero da transacao', 'Numero de transaccion', 'ID de identificacao', 'ID de identificacion', 'Numero de revers[aã]o', 'Numero de reversion', 'Pagamento N[°ºo]', 'Id da transa[cç][aã]o', 'Id de la transaccion']);
  const id = txId?.replace(/^[\s\-—–|:>·.]+/, '');   // "Número da transação — 3333…": o OCR lê um traço entre rótulo e número
  if (isTxId(id)) draft.txId = id;

  if (type === 'card' || type === 'cardRefund' || type === 'cardDeclined' || type === 'bill') {
    const merchant = (type === 'bill' ? nameOrNothing(field(doc, ['Empresa'])) : undefined)
      ?? nameOrNothing(field(doc, ['Nome do com[eé]rcio', 'Nombre del comercio'])) ?? title;
    if (merchant) draft.merchantRaw = merchant;
  }
  if (type === 'cardDeclined') {
    const reason = field(doc, ['Motivo']);
    if (reason) draft.declineReason = reason;
  }
  const person = type === 'pixOut' || type === 'p2pOut' || type === 'pixIn' || type === 'p2pIn';
  if (person) {
    const labels = type === 'pixOut' || type === 'p2pOut'
      ? ['Enviado para', 'Enviado a', 'Destinat[aá]rio', 'Recebedor', 'Receptor', 'Beneficiario']
      : ['De', 'Recebido de', 'Recibido de', 'Pagador', 'Enviado por'];
    const who = nameOrNothing(cleanCounterparty(field(doc, labels) ?? title ?? ''));
    if (who) draft.counterparty = who;
    else if (columns === 'mismatch') draft.lowConfidence.push('counterparty');   // colunas desencontradas: nome a conferir
  }

  // "Valor gasto" da tela de compra: o primeiro "N BRL" nessa linha ou nas 2 seguintes; o sinal segue o valor do topo.
  let spentBrl: number | undefined;
  if (top && top.currency !== 'BRL' && !pdfLike && spent >= 0) {
    const rest = doc.lines[spent].slice('valor gasto'.length).replace(/^\s*ver o detalhamento\s*>?/i, '');
    for (const s of [rest, lines[spent + 1] ?? '', lines[spent + 2] ?? '']) {
      if (s.includes('=')) continue;   // "1 BRL = 171,88 CLP" é a taxa, não o valor
      const m = BRL_NEAR.exec(s.trim());
      const n = m ? parseNumberPtBr(m[1]) : null;
      if (n !== null) { spentBrl = (type === 'cardRefund' || amt > 0 ? 1 : -1) * toMinor(n); break; }
    }
  }

  // Detalhamento de compra em CLP.
  const orig = amountIn(field(doc, ['Valor original']));
  const fee = amountIn(field(doc, ['Processamento internacional', 'Procesamiento internacional']));
  const total = amountIn(field(doc, ['Total']));
  if (orig?.currency === 'CLP') draft.clpOriginal = orig.minor;
  if (fee?.currency === 'CLP') draft.clpFee = fee.minor;
  if (total?.currency === 'CLP') draft.clpTotal = total.minor;
  const rate = /1\s*BRL\s*=\s*([\d.,]+)\s*(?:CLP|USD)/i.exec(text);
  const perBrl = rate ? parseNumberPtBr(rate[1]) : null;
  if (perBrl !== null) draft.perBrl = perBrl;

  if (spentBrl !== undefined) draft.brl = spentBrl;
  else if (brlLine !== undefined) {
    const m = TOP_AMOUNT.exec(lines[brlLine])!;
    const n = parseNumberPtBr(m[3]);
    if (n !== null) draft.brl = (/[-−–]/.test(m[2]) ? -1 : 1) * toMinor(n);
  } else if (!top) {
    const paid = amountIn(field(doc, ['Pago', 'Pagado']));   // a tela de detalhe não tem sinal: gasto
    if (paid?.currency === 'BRL') draft.brl = -Math.abs(paid.minor);
  }

  draft.lowConfidence = check(draft);
  return draft;
}

const DOC_RE = /(\b(?:cpf|cnpj)\b\s*[:/]?\s*)?([\d*•][\d*•.\-/]*[\d*•])/giu;

/**
 * Nome de quem enviou/recebeu sem CPF/CNPJ em parte nenhuma (inteiro, parcial ou mascarado: "***.456.789-**"):
 * o documento não é guardado. Um número curto ou sem cara de documento ("99 TAXIS", "LOJA 123") fica.
 */
export function cleanCounterparty(name: string): string {
  const out = name.replace(DOC_RE, (m, label: string | undefined, tok: string) => {
    const marks = (tok.match(/[\d*•]/g) ?? []).length;
    const digits = (tok.match(/\d/g) ?? []).length;
    return marks >= 6 && (!!label || /[*•.\-/]/.test(tok) || digits >= 11) ? ' ' : m;
  });
  return out
    .replace(/[([]\s*[)\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—|,:;]+|[\s\-–—|,:;]+$/g, '');
}

const MERGE_KEYS = ['at', 'merchantRaw', 'amount', 'currency', 'clpOriginal', 'clpFee', 'clpTotal', 'perBrl', 'brl', 'txId', 'counterparty', 'declineReason'] as const;

/** Junta a tela principal e a tela "Valor gasto" da mesma compra. A tela com o valor do topo manda; conflito → lowConfidence. */
export function mergeReceiptDrafts(drafts: ReceiptDraft[]): ReceiptDraft {
  if (!drafts.length) throw new Error('mergeReceiptDrafts: nenhum rascunho');
  const sorted = [...drafts].sort((a, b) => Number(b.amount !== undefined) - Number(a.amount !== undefined));
  const out: ReceiptDraft = { ...sorted[0], lowConfidence: [...sorted[0].lowConfidence] };
  const target = out as unknown as Record<string, unknown>;
  for (const d of sorted.slice(1)) {
    for (const k of MERGE_KEYS) {
      const v = (d as unknown as Record<string, unknown>)[k];
      if (v === undefined) continue;
      const cur = target[k];
      if (cur === undefined) {
        // brl da tela de detalhe vem sem sinal: segue o sinal do valor do topo
        target[k] = k === 'brl' && out.amount !== undefined ? (out.amount >= 0 ? 1 : -1) * Math.abs(v as number) : v;
      } else {
        const same = k === 'brl' ? Math.abs(cur as number) === Math.abs(v as number) : cur === v;
        if (!same) out.lowConfidence.push(k);
      }
    }
    out.lowConfidence.push(...d.lowConfidence);
  }
  out.lowConfidence = check(out);
  return out;
}

/** Total de uma compra em moeda estrangeira: o Total da tela "Valor gasto" ou o valor do topo da tela principal. */
const totalKey = (d: ReceiptDraft) =>
  d.clpTotal ?? (d.amount !== undefined && d.currency !== undefined && d.currency !== 'BRL' ? Math.abs(d.amount) : undefined);

/**
 * Vários comprovantes de uma vez: junta cada tela principal com a tela "Valor gasto" da mesma compra (mesmo total),
 * com mergeReceiptDrafts. Duas telas principais (ou duas de detalhe) de mesmo total são compras diferentes, a não ser que
 * tenham o mesmo número da transação (a mesma tela mandada duas vezes).
 */
export function groupReceiptDrafts(drafts: ReceiptDraft[]): ReceiptDraft[] {
  const groups: ReceiptDraft[][] = [];
  // tela principal: tem o valor do topo (ou ao menos a moeda dele, quando o número não se leu); a de detalhe não
  const isMain = (d: ReceiptDraft) => d.amount !== undefined || d.currency !== undefined;
  // principal sem o número do topo: o R$ pago ainda junta com a tela de detalhe da mesma compra
  const brlKey = (d: ReceiptDraft) => (d.brl !== undefined && d.currency !== 'BRL' ? Math.abs(d.brl) : undefined);
  const noTop = (d: ReceiptDraft) => d.amount === undefined && d.currency !== undefined;
  const brlPair = (a: ReceiptDraft, b: ReceiptDraft) => isMain(a) !== isMain(b) && (noTop(a) || noTop(b)) && brlKey(a) !== undefined && brlKey(a) === brlKey(b);
  // só com um candidato de cada lado: dois de mesmo R$ não dizem qual é a mesma compra
  const partners = new Map(drafts.map((a) => [a, drafts.filter((b) => brlPair(a, b)).length]));
  const sameBrl = (a: ReceiptDraft, b: ReceiptDraft) => brlPair(a, b) && partners.get(a) === 1 && partners.get(b) === 1;
  for (const d of drafts) {
    const k = totalKey(d);
    const g = groups.find((list) =>
      (isTxId(d.txId) && list.some((m) => m.txId === d.txId)) || // a mesma tela mandada de novo
      (!list.some((m) => isMain(m) === isMain(d)) && list.some((m) => (k !== undefined && totalKey(m) === k) || sameBrl(m, d))));
    if (g) g.push(d);
    else groups.push([d]);
  }
  return groups.map((g) => (g.length > 1 ? mergeReceiptDrafts(g) : g[0]));
}
