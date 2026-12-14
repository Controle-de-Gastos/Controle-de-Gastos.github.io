// Folha "Registrar": falado (campo de texto com o ditado do teclado) ou comprovante (OCR de imagem/PDF, ou texto
// colado) → confirmação, com os campos a conferir destacados → salvar. Arquivos nunca são guardados: só o texto
// lido passa adiante, e o leitor é liberado quando a folha fecha (inclusive quando o app trava).
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BudgetClass, Currency, Txn } from '../../core/model';
import { draftToTxn, parseVoice, type VoiceDraft } from '../../core/voice';
import { groupReceiptDrafts, parseReceipt, type ReceiptDraft } from '../../core/receipt';
import type { FxCurrency, KnownRate } from '../../core/fx';
import { CATEGORIES } from '../../core/merchant';
import { dayOf } from '../../core/dates';
import { formatBRL } from '../../core/money';
import type { Rule } from '../../core/rules';
import type { FixedBill } from '../../core/settings';
import { buildEntry, canFlip, initialForm, isReceipt, needsMarketRate, reviewFields, unreadNotice, type Draft, type EntryForm, type ReviewField } from '../entryForm';
import { nowInSaoPaulo } from '../today';
import { recognize, releaseOcr } from '../../ocr/ocr';
import { pdfToImages } from '../../ocr/pdf';
import './ConfirmEntry.css';

export const OCR_CONSENT = 'Para ler comprovantes, o app baixa o leitor uma vez (cerca de 10 MB). Continuar?';

/** 'duplicate': o mesmo comprovante já estava registrado e nada foi gravado. */
export type SaveOutcome = 'saved' | 'duplicate';

export type EntryStart = { mode: 'voice' } | { mode: 'receipt'; files?: File[] };

interface Props {
  start: EntryStart;
  today: string;
  rates: KnownRate[];
  /** Ainda não aceitou o download do leitor (aviso de ~10 MB). */
  needsConsent: boolean;
  /** Abre o seletor de arquivos (e registra o aceite do download). */
  onPickFiles(): void;
  /** Regras aprendidas (sugerem a categoria) e contas fixas (para ligar uma conta paga). */
  rules: Rule[];
  bills: FixedBill[];
  /** Início do ciclo que contém um dia (`cycleStartOf`): o valor de uma conta com histórico é o daquele ciclo. */
  cycleStart?(day: string): string;
  /** Grava (attachEntry + banco), com a regra aprendida na correção de categoria; rejeita se não deu. */
  onSave(txn: Txn, rate?: KnownRate, rule?: Rule): Promise<SaveOutcome>;
  onNeedRate(day: string, currency: FxCurrency): void;
  onNotice(text: string): void;
  onClose(): void;
}

type Phase =
  | { k: 'speak' }
  | { k: 'choose'; error?: string }
  | { k: 'reading'; done: number; total: number; p: number }
  | { k: 'confirm'; queue: Draft[]; i: number };

const NOT_READ = 'Não reconheci um comprovante do AstroPay. Tente outra imagem ou cole o texto.';

export function ConfirmEntry(props: Props) {
  const { start, onClose } = props;
  const [phase, setPhase] = useState<Phase>(start.mode === 'voice' ? { k: 'speak' } : { k: 'choose' });
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; void releaseOcr(); }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onClose]);

  /** Rascunhos lidos → recusadas viram aviso; o resto vai para a confirmação, um por vez. Nada lido → mensagem. */
  const toConfirm = (drafts: Draft[]): string | null => {
    if (!drafts.length) return NOT_READ;
    const ok: Draft[] = [];
    for (const d of drafts) {
      const notice = draftToTxn(d, nowInSaoPaulo(new Date()), props.rates).notice;
      if (notice) props.onNotice(notice);
      else ok.push(d);
    }
    if (ok.length) setPhase({ k: 'confirm', queue: ok, i: 0 });
    else onClose(); // só compras recusadas: o aviso basta
    return null;
  };

  // Arquivos escolhidos: PDF → páginas → OCR; imagem → OCR; telas da mesma compra se juntam.
  const files = start.mode === 'receipt' ? start.files : undefined;
  useEffect(() => {
    if (!files?.length) return;
    let live = true;
    const ok = () => live && alive.current;
    (async () => {
      setPhase({ k: 'reading', done: 0, total: files.length, p: 0 });
      const images: Blob[] = [];
      const fileOf: number[] = []; // de que arquivo veio cada imagem (um PDF vira várias)
      for (let fi = 0; fi < files.length; fi++) {
        const f = files[fi];
        const pages = f.type === 'application/pdf' || /\.pdf$/i.test(f.name) ? await pdfToImages(f) : [f];
        for (const img of pages) { images.push(img); fileOf.push(fi); }
        if (!ok()) return;
      }
      const drafts: ReceiptDraft[] = [];
      const readFiles = new Set<number>();
      for (let i = 0; i < images.length; i++) {
        setPhase({ k: 'reading', done: i, total: images.length, p: 0 });
        const text = await recognize(images[i], (p) => { if (ok()) setPhase({ k: 'reading', done: i, total: images.length, p }); });
        if (!ok()) return;
        const d = parseReceipt(text);
        if (d) { drafts.push(d); readFiles.add(fileOf[i]); }
      }
      images.length = 0;
      const error = toConfirm(groupReceiptDrafts(drafts));
      if (error) setPhase({ k: 'choose', error });
      else {
        const notice = unreadNotice(files.length - readFiles.size, files.length);
        if (notice) props.onNotice(notice); // os que não viraram comprovante não somem calados
      }
    })().catch(() => {
      if (ok()) setPhase({ k: 'choose', error: 'Não deu para ler o arquivo. Tente de novo ou cole o texto do comprovante.' });
    });
    return () => { live = false; };
  }, [files]); // eslint-disable-line react-hooks/exhaustive-deps

  let title = 'Falar gasto';
  let body;
  if (phase.k === 'speak') {
    body = <Speak onDraft={(d) => setPhase({ k: 'confirm', queue: [d], i: 0 })} />;
  } else if (phase.k === 'choose') {
    title = 'Comprovante';
    body = (
      <Choose
        error={phase.error}
        needsConsent={props.needsConsent}
        onPick={props.onPickFiles}
        onText={(text) => {
          const d = parseReceipt(text);
          return toConfirm(d ? [d] : []);
        }}
      />
    );
  } else if (phase.k === 'reading') {
    title = 'Lendo comprovante';
    const pct = Math.round(((phase.done + phase.p) / Math.max(1, phase.total)) * 100);
    body = (
      <div class="ce-reading">
        <p>{phase.total > 1 ? `Lendo ${phase.done + 1} de ${phase.total}…` : 'Lendo…'} {phase.p === 0 && phase.done === 0 && 'Na primeira vez, o leitor é baixado.'}</p>
        <div class="ce-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: `${pct}%` }} /></div>
        <p class="note">A leitura acontece neste aparelho. A imagem não é guardada.</p>
      </div>
    );
  } else {
    const { queue, i } = phase;
    title = queue.length > 1 ? `Confere? ${i + 1} de ${queue.length}` : 'Confere?';
    const next = () => (i + 1 < queue.length ? setPhase({ k: 'confirm', queue, i: i + 1 }) : onClose());
    body = (
      <EntryCard
        key={i}
        draft={queue[i]}
        rates={props.rates}
        rules={props.rules}
        bills={props.bills}
        cycleStart={props.cycleStart}
        today={props.today}
        many={queue.length > 1}
        onNeedRate={props.onNeedRate}
        onSave={async (t, r, rule) => {
          const out = await props.onSave(t, r, rule);
          if (out === 'saved' && alive.current) next();
          return out;
        }}
        onSkip={next}
      />
    );
  }

  return (
    <div class="ce-back">
      <div class="ce-sheet" role="dialog" aria-modal="true" aria-labelledby="ce-title">
        <div class="ce-hd">
          <h2 id="ce-title">{title}</h2>
          <button type="button" class="ce-x" aria-label="Fechar" onClick={onClose}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        {body}
      </div>
    </div>
  );
}

function Speak({ onDraft }: { onDraft(d: VoiceDraft): void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const go = () => {
    const d = parseVoice(text);
    if (d) onDraft(d);
    else setError('Não achei um valor. Fale, por exemplo: "18 mil pesos no Uber".');
  };
  return (
    <div class="ce-body">
      <label class="ce-lbl" for="ce-say">Toque no microfone do teclado e fale o gasto</label>
      <textarea
        id="ce-say" ref={ref} class="ce-say" rows={3} placeholder="18 mil pesos no Uber" enterkeyhint="done" value={text}
        onInput={(e) => { setText(e.currentTarget.value); setError(''); }}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (text.trim()) go(); } }}
      />
      {error && <p class="ce-err" role="alert">{error}</p>}
      <div class="ce-ft"><button type="button" class="btn-primary" disabled={!text.trim()} onClick={go}>Continuar</button></div>
    </div>
  );
}

function Choose({ error, needsConsent, onPick, onText }: { error?: string; needsConsent: boolean; onPick(): void; onText(text: string): string | null }) {
  const [tab, setTab] = useState<'file' | 'paste'>('file');
  const [text, setText] = useState('');
  const [err, setErr] = useState(error ?? '');
  useEffect(() => setErr(error ?? ''), [error]);
  return (
    <div class="ce-body">
      <div class="ce-seg" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'file'} class={tab === 'file' ? 'on' : ''} onClick={() => setTab('file')}>Imagem ou PDF</button>
        <button type="button" role="tab" aria-selected={tab === 'paste'} class={tab === 'paste' ? 'on' : ''} onClick={() => setTab('paste')}>Colar texto</button>
      </div>
      {tab === 'file' ? (
        <>
          <p class="ce-p">{needsConsent ? OCR_CONSENT : 'Escolha as capturas de tela ou o PDF do comprovante. Pode mandar as duas telas da compra juntas.'}</p>
          {err && <p class="ce-err" role="alert">{err}</p>}
          <div class="ce-ft"><button type="button" class="btn-primary" onClick={onPick}>{needsConsent ? 'Continuar' : 'Escolher comprovantes'}</button></div>
        </>
      ) : (
        <>
          <label class="ce-lbl" for="ce-paste">Cole o texto copiado do comprovante (Texto ao Vivo)</label>
          <textarea id="ce-paste" class="ce-say" rows={6} value={text} onInput={(e) => { setText(e.currentTarget.value); setErr(''); }} />
          {err && <p class="ce-err" role="alert">{err}</p>}
          <div class="ce-ft"><button type="button" class="btn-primary" disabled={!text.trim()} onClick={() => setErr(onText(text) ?? '')}>Ler texto</button></div>
        </>
      )}
    </div>
  );
}

const CURRENCIES: Currency[] = ['BRL', 'CLP', 'USD'];
const CLASS_LABEL: Record<BudgetClass, string> = {
  variable: 'Variável', fixed: 'Conta fixa', savings: 'Guardar', income: 'Renda', ignore: 'Fora do orçamento', unclassified: 'Sem classe',
};
const AMBIGUOUS: Record<NonNullable<VoiceDraft['ambiguous']>, string> = {
  decimal: 'Entendi como valor com centavos. Confira o valor.',
  multipleNumbers: 'A frase tinha mais de um número. Confira o valor.',
  lucasMil: '"Mil lucas" virou um milhão de pesos. Confira o valor.',
};
const rateText = (r: number) => String(r).replace('.', ',');

interface CardProps {
  draft: Draft;
  rates: KnownRate[];
  rules: Rule[];
  bills: FixedBill[];
  cycleStart?(day: string): string;
  today: string;
  many: boolean;
  onNeedRate(day: string, currency: FxCurrency): void;
  onSave(txn: Txn, rate?: KnownRate, rule?: Rule): Promise<SaveOutcome>;
  onSkip(): void;
}

const DUPLICATE = 'Esse comprovante já foi registrado.';
const NO_RATE = 'Sem cotação ainda: o valor em R$ entra quando houver cotação ou extrato.';
const REVIEW_OTHER = 'Parte do comprovante foi lida com dúvida. Confira a imagem e toque em "Conferi".';

function EntryCard({ draft, rates, rules, bills, cycleStart, today, many, onNeedRate, onSave, onSkip }: CardProps) {
  const [now] = useState(() => nowInSaoPaulo(new Date()));
  const [form, setForm] = useState<EntryForm>(() => initialForm(draft, now, rates));
  const need = useMemo(() => reviewFields(draft), [draft]);
  const [seen, setSeen] = useState<ReadonlySet<ReviewField>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [duplicate, setDuplicate] = useState(false);
  const built = useMemo(() => buildEntry(draft, form, rates, { rules, bills, now, cycleStart }), [draft, form, rates, rules, bills, now, cycleStart]);
  const t = built.txn;
  const pending = need.filter((f) => !seen.has(f));
  const set = (patch: Partial<EntryForm>) => setForm((f) => ({ ...f, ...patch }));
  const mark = (f: ReviewField) => () => { if (need.includes(f)) setSeen((s) => (s.has(f) ? s : new Set([...s, f]))); };
  const hl = (f: ReviewField) => (pending.includes(f) ? ' ce-check' : '');
  const receipt = isReceipt(draft);
  const foreign = form.currency !== 'BRL';

  // Sem taxa de comprovante recente: busca a cotação de mercado do dia (só a cotação sai do aparelho).
  const day = dayOf(form.at);
  useEffect(() => {
    if (!t || !foreign || t.brlSource === 'exact' || t.rateSource === 'receipt' || day > today) return;
    if (needsMarketRate(day, form.currency, rates)) onNeedRate(day, form.currency as FxCurrency);
  }, [form.currency, day, rates]); // eslint-disable-line react-hooks/exhaustive-deps

  const canSave = !saving && !duplicate && pending.length === 0 && !!t && t.amount !== 0;
  const save = async () => {
    if (!canSave || !t) return;
    setSaving(true);
    setErr('');
    try {
      if ((await onSave(t, built.rate, built.rule)) === 'duplicate') {
        setDuplicate(true);
        setSaving(false);
      }
    } catch {
      setErr('Não deu para salvar. Tente de novo.');
      setSaving(false);
    }
  };

  const outgoing = form.outgoing;
  const classes: BudgetClass[] = outgoing ? ['variable', 'fixed', 'savings', 'ignore'] : ['income', 'variable', 'ignore'];
  if (t && !classes.includes(t.budgetClass)) classes.push(t.budgetClass);
  const person = receipt && canFlip(draft);
  const review = !receipt && draft.ambiguous
    ? AMBIGUOUS[draft.ambiguous]
    : pending.every((f) => f === 'other') ? REVIEW_OTHER : 'Alguns campos podem ter sido lidos errado. Confira os destacados.';
  const billOptions = bills.filter((b) => !b.aggregate);
  const showBills = outgoing && billOptions.length > 0 && !!t && (t.kind === 'bill' || t.budgetClass === 'fixed' || t.budgetClass === 'unclassified');

  let estimate = null;
  if (t && foreign && t.amount !== 0) {
    estimate = t.brl === undefined
      ? <p class="ce-est none">{NO_RATE} Se souber, informe o valor em R$ abaixo.</p>
      : t.brlSource === 'exact'
        ? <p class="ce-est"><b class="tab-num">{formatBRL(Math.abs(t.brl))}</b><i class="tag exact">exato</i></p>
        : <p class="ce-est"><b class="tab-num">≈ {formatBRL(Math.abs(t.brl))}</b><i class="tag">estimado</i>{t.rate !== undefined && <span>1 BRL = {rateText(Math.round(t.rate * 100) / 100)} {form.currency}</span>}</p>;
  }

  return (
    <div class="ce-body">
      {pending.length > 0 && (
        <div class="ce-review" role="status">
          <span>{review}</span>
          <button type="button" class="btn-quiet glass" onClick={() => setSeen(new Set(need))}>Conferi</button>
        </div>
      )}

      <div class={`ce-amount${hl('value')}`}>
        <input
          id="ce-val" class="num" inputMode="decimal" autocomplete="off" aria-label="Valor" placeholder="0"
          value={form.value} onFocus={mark('value')} onInput={(e) => set({ value: e.currentTarget.value })}
        />
        <button
          type="button" class="ce-cur glass" aria-label={`Moeda: ${form.currency}. Toque para trocar.`}
          onClick={() => set({ currency: CURRENCIES[(CURRENCIES.indexOf(form.currency) + 1) % CURRENCIES.length] })}
        >{form.currency}</button>
      </div>
      {!receipt && draft.currencyGuessed && form.currency === draft.currency && (
        <p class="note ce-guess">Moeda não dita: pelo valor, {form.currency}. Toque nela para trocar.</p>
      )}
      {estimate}

      {person && (
        <div class="ce-seg" role="radiogroup" aria-label="Direção">
          <button type="button" role="radio" aria-checked={outgoing} class={outgoing ? 'on' : ''} onClick={() => set({ outgoing: true })}>Saída</button>
          <button type="button" role="radio" aria-checked={!outgoing} class={!outgoing ? 'on' : ''} onClick={() => set({ outgoing: false })}>Entrada</button>
        </div>
      )}

      <label class={`ce-field${hl('name')}`}>
        <span>{person ? (outgoing ? 'Para quem' : 'De quem') : 'Onde'}</span>
        <input value={form.name} autocomplete="off" onFocus={mark('name')} onInput={(e) => set({ name: e.currentTarget.value })} />
      </label>

      <div class="ce-row">
        <label class="ce-field">
          <span>Categoria</span>
          <select value={t?.category ?? ''} onChange={(e) => set({ category: e.currentTarget.value || null })}>
            <option value="">Sem categoria</option>
            {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label class={`ce-field${hl('at')}`}>
          <span>Quando</span>
          <input type="datetime-local" value={form.at} onFocus={mark('at')} onInput={(e) => { const v = e.currentTarget.value; if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) set({ at: v }); }} />
        </label>
      </div>

      <div class="ce-chips" role="radiogroup" aria-label="Orçamento">
        {classes.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={t?.budgetClass === c} class={t?.budgetClass === c ? 'on' : ''} onClick={() => set(c !== 'fixed' && form.fixedBillId ? { budgetClass: c, fixedBillId: null } : { budgetClass: c })}>
            {CLASS_LABEL[c]}
          </button>
        ))}
      </div>

      {showBills && (
        <label class="ce-field">
          <span>Conta fixa</span>
          <select
            value={t?.fixedBillId ?? ''}
            onChange={(e) => { const v = e.currentTarget.value; set(v ? { fixedBillId: v, budgetClass: 'fixed' } : { fixedBillId: null }); }}
          >
            <option value="">Nenhuma</option>
            {billOptions.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}

      {foreign && (
        <div class="ce-row">
          <label class={`ce-field${hl('brl')}`}>
            <span>Valor exato em R$</span>
            <input inputMode="decimal" autocomplete="off" placeholder="opcional" value={form.exactBrl} onFocus={mark('brl')} onInput={(e) => set({ exactBrl: e.currentTarget.value })} />
          </label>
          <label class={`ce-field${hl('rate')}`}>
            <span>Taxa do comprovante</span>
            <input inputMode="decimal" autocomplete="off" placeholder={`1 BRL = ? ${form.currency}`} value={form.rate} onFocus={mark('rate')} onInput={(e) => set({ rate: e.currentTarget.value })} />
          </label>
        </div>
      )}

      {duplicate && <p class="ce-err" role="alert">{DUPLICATE}</p>}
      {err && <p class="ce-err" role="alert">{err}</p>}
      <div class="ce-ft two">
        <button type="button" class="btn-quiet glass" onClick={onSkip}>{many ? 'Pular' : 'Descartar'}</button>
        <button type="button" class="btn-primary" disabled={!canSave} onClick={save}>{saving ? 'Salvando…' : 'Salvar'}</button>
      </div>
      {!canSave && !saving && !duplicate && (
        <p class="note ce-why">{pending.length ? 'Confira o que está destacado para salvar.' : 'Informe o valor para salvar.'}</p>
      )}
    </div>
  );
}
