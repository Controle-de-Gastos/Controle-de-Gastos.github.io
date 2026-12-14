// Ajustes › Salário e contas (spec §5.4b): o orçamento do ciclo (salário − fixas − guardar), as perguntas de salário e
// de valor de conta que a importação detectou, a lista de contas com o total (adicionar, editar, encerrar), guardar
// (valor ou %) e o histórico de mudanças. Toda mudança de valor pergunta "Aplicar a partir deste ciclo ou só do próximo?".
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { ImportState } from '../../core/importFlow';
import { addFixedBill } from '../../core/importFlow';
import { applyChange, endBill, setBillAmount, settingsForCycle, updateBill, versionAt, type FixedBill, type Settings } from '../../core/settings';
import { changeFrom, changeUntil, cycleOf, cycles, cycleStartOf } from '../../core/budget';
import { matchFixedBills, suggestions } from '../../core/recurring';
import { formatBRL } from '../../core/money';
import type { Txn } from '../../core/model';
import {
  billName, billRows, historyLines, moneyInput, PAY_LABEL, parseMoney, parsePercent, suggestionText, type ChangeSuggestion,
} from '../ajustesView';
import { monthYear } from '../fmt';
import '../sheets/ConfirmEntry.css';

export type When = 'this' | 'next';
type Sheet = { k: 'salary' } | { k: 'savings' } | { k: 'bill'; id?: string };

interface Props {
  state: ImportState;
  today: string;
  onCommit(before: ImportState, after: ImportState): Promise<void>;
  /** Perguntas respondidas com "Agora não" nesta sessão (até travar o app): não voltam ao sair e entrar na tela. */
  dismissed: readonly string[];
  onDismiss(key: string): void;
}

export const SCOPE_QUESTION = 'Aplicar a partir deste ciclo ou só do próximo?';
const SAVE_ERROR = 'Não deu para salvar. Tente de novo.';

function Sheet({ title, onClose, children }: { title: string; onClose(): void; children: ComponentChildren }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div class="ce-back" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="ce-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div class="ce-hd">
          <h2>{title}</h2>
          <button type="button" class="ce-x" aria-label="Fechar" onClick={onClose}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div class="ce-body">{children}</div>
      </div>
    </div>
  );
}

/** A pergunta do escopo como os dois botões finais: a resposta é a confirmação. */
export function ScopeAsk({ busy, disabled, question = SCOPE_QUESTION, onPick }: { busy: boolean; disabled?: boolean; question?: string; onPick(w: When): void }) {
  return (
    <>
      <p class="ce-p aj-ask">{question}</p>
      <div class="ce-ft two aj-scope">
        <button type="button" class="btn-quiet glass" disabled={busy || disabled} onClick={() => onPick('next')}>Só do próximo</button>
        <button type="button" class="btn-primary" disabled={busy || disabled} onClick={() => onPick('this')}>{busy ? 'Salvando…' : 'A partir deste ciclo'}</button>
      </div>
    </>
  );
}

const newId = () => `bill|${globalThis.crypto.randomUUID()}`;

export function AjustesContas({ state, today, onCommit, dismissed, onDismiss }: Props) {
  const s = state.settings, txns = state.txns;
  const cs = useMemo(() => cycles(txns, s, today), [txns, s, today]);
  const current = cycleOf(today, cs) ?? cs[cs.length - 1];
  const sum = settingsForCycle(s, current.start, txns);
  const bills = billRows(s, current.start, txns);
  const upcoming = s.bills.filter((b) => !b.aggregate && b.fromCycle > current.start);
  const history = historyLines(s);
  const asks = useMemo(
    () => suggestions(txns, s, cs, state.rules).filter((x): x is ChangeSuggestion => x.type === 'salaryChanged' || x.type === 'billAmountChanged'),
    [txns, s, cs, state.rules],
  ).filter((x) => !dismissed.includes(JSON.stringify(x)));
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const save = async (settings: Settings, nextTxns: Txn[] = txns): Promise<boolean> => {
    setBusy(true);
    setErr('');
    try {
      await onCommit(state, { ...state, settings, txns: nextTxns });
      return true;
    } catch {
      setErr(SAVE_ERROR);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const close = () => { setSheet(null); setErr(''); };
  const done = async (settings: Settings, nextTxns?: Txn[]) => { if (await save(settings, nextTxns)) close(); };

  const answer = async (sg: ChangeSuggestion, when: When) => {
    const next = sg.type === 'salaryChanged'
      ? applyChange(s, { salary: sg.amount }, changeFrom(sg.cycle, s, when))
      : setBillAmount(s, sg.billId, sg.amount, changeFrom(current.start, s, when));
    await save(next);
  };

  const v = versionAt(s, current.start);
  return (
    <>
      {asks.map((sg) => (
        <div key={JSON.stringify(sg)} class="card aj-sug" role="group" aria-label="Mudança detectada">
          <p>{suggestionText(sg, s)}</p>
          <p class="note">{SCOPE_QUESTION}</p>
          <div class="aj-sug-ft">
            <button type="button" class="btn-quiet" disabled={busy} onClick={() => onDismiss(JSON.stringify(sg))}>Agora não</button>
            <button type="button" class="btn-quiet glass" disabled={busy} onClick={() => answer(sg, 'next')}>Só do próximo</button>
            <button type="button" class="btn-quiet glass on" disabled={busy} onClick={() => answer(sg, 'this')}>Deste ciclo</button>
          </div>
        </div>
      ))}
      {err && !sheet && <p class="alert" role="alert">{err}</p>}

      <h2>Este ciclo</h2>
      <div class="card aj-sum tab-num">
        <button type="button" class="aj-line" onClick={() => setSheet({ k: 'salary' })}><span>Salário</span><b>{formatBRL(sum.salary)}</b><i aria-hidden="true">›</i></button>
        <div class="aj-line"><span>Contas fixas</span><b>− {formatBRL(sum.fixedTotal)}</b><i /></div>
        <button type="button" class="aj-line" onClick={() => setSheet({ k: 'savings' })}>
          <span>Guardar{v.savings.type === 'pct' ? ` (${String(v.savings.value).replace('.', ',')}%)` : ''}</span><b>− {formatBRL(sum.savings)}</b><i aria-hidden="true">›</i>
        </button>
        <div class="aj-line total"><span>Variável do ciclo</span><b>{formatBRL(sum.variable)}</b><i /></div>
        {sum.variable < 0 && <p class="alert">A conta não fecha: as fixas e o guardar passam do salário.</p>}
      </div>

      <h2>Contas fixas</h2>
      <ul class="list card aj-bills">
        {bills.rows.map((r) => (
          <li key={r.id}>
            <button type="button" class="aj-bill" onClick={() => setSheet({ k: 'bill', id: r.id })}>
              <span><b>{r.name}</b><small>{r.detail}</small></span><em class="tab-num">{r.amount}</em>
            </button>
          </li>
        ))}
        {upcoming.map((b) => (
          <li key={b.id}>
            <button type="button" class="aj-bill" onClick={() => setSheet({ k: 'bill', id: b.id })}>
              <span><b>{b.name}</b><small>Começa em {monthYear(b.fromCycle)}</small></span><em class="tab-num">{formatBRL(b.amount)}</em>
            </button>
          </li>
        ))}
        <li class="aj-bills-total tab-num"><span>Total</span><b>{bills.total}</b></li>
      </ul>
      <button type="button" class="btn-quiet glass aj-add" onClick={() => setSheet({ k: 'bill' })}>Adicionar conta</button>

      {history.length > 0 && (
        <>
          <h2>Histórico de mudanças</h2>
          <ul class="list card tab-num">{history.map((h) => <li key={h}>{h}</li>)}</ul>
        </>
      )}

      {sheet?.k === 'salary' && (
        <MoneySheet title="Salário" label="Salário por mês" initial={sum.salary} busy={busy} err={err} onClose={close}
          onPick={(amount, when) => done(applyChange(s, { salary: amount }, changeFrom(current.start, s, when)))} />
      )}
      {sheet?.k === 'savings' && (
        <SavingsSheet s={s} cycleStart={current.start} busy={busy} err={err} onClose={close}
          onPick={(savings, when) => done(applyChange(s, { savings }, changeFrom(current.start, s, when)))} />
      )}
      {sheet?.k === 'bill' && (
        <BillSheet bill={sheet.id ? s.bills.find((b) => b.id === sheet.id) : undefined}
          busy={busy} err={err} onClose={close}
          onAdd={(b, when) => {
            const next = addFixedBill(s, { ...b, id: newId(), fromCycle: changeFrom(current.start, s, when) }, cs);
            return done(next, matchFixedBills(txns, next.bills, cycleStartOf(txns, next))); // os pagamentos dela já registrados passam a contar como a conta
          }}
          onEdit={(id, patch, amount, when) => {
            let next = updateBill(s, id, patch);
            if (amount !== undefined && when) next = setBillAmount(next, id, amount, changeFrom(current.start, s, when));
            return done(next);
          }}
          onEnd={(id, when) => done(endBill(s, id, changeUntil(current.start, s, when)))} />
      )}
    </>
  );
}

function MoneySheet({ title, label, initial, busy, err, onClose, onPick }: {
  title: string; label: string; initial: number; busy: boolean; err: string; onClose(): void; onPick(amount: number, when: When): void;
}) {
  const [text, setText] = useState(moneyInput(initial));
  const amount = parseMoney(text);
  return (
    <Sheet title={title} onClose={onClose}>
      <label class="ce-field">
        <span>{label} (R$)</span>
        <input inputMode="decimal" autocomplete="off" value={text} onInput={(e) => setText(e.currentTarget.value)} />
      </label>
      {amount === null && <p class="ce-err">Digite um valor, como 1.800,00.</p>}
      {err && <p class="ce-err" role="alert">{err}</p>}
      <ScopeAsk busy={busy} disabled={amount === null || amount === initial} onPick={(w) => amount !== null && onPick(amount, w)} />
    </Sheet>
  );
}

function SavingsSheet({ s, cycleStart, busy, err, onClose, onPick }: {
  s: Settings; cycleStart: string; busy: boolean; err: string; onClose(): void;
  onPick(savings: Settings['versions'][number]['savings'], when: When): void;
}) {
  const cur = versionAt(s, cycleStart).savings;
  const [type, setType] = useState(cur.type);
  const [text, setText] = useState(cur.type === 'abs' ? moneyInput(cur.value) : String(cur.value).replace('.', ','));
  const value = type === 'abs' ? parseMoney(text) : parsePercent(text);
  const same = value === cur.value && type === cur.type;
  const salary = versionAt(s, cycleStart).salary;
  return (
    <Sheet title="Guardar" onClose={onClose}>
      <div class="ce-seg" role="radiogroup" aria-label="Como guardar">
        {(['abs', 'pct'] as const).map((t) => (
          <button key={t} type="button" role="radio" aria-checked={type === t} class={type === t ? 'on' : ''}
            onClick={() => { setType(t); setText(''); }}>{t === 'abs' ? 'Valor (R$)' : '% do salário'}</button>
        ))}
      </div>
      <label class="ce-field">
        <span>{type === 'abs' ? 'Quanto guardar por ciclo (R$)' : 'Porcentagem do salário'}</span>
        <input inputMode="decimal" autocomplete="off" value={text} placeholder={type === 'abs' ? '360,00' : '20'} onInput={(e) => setText(e.currentTarget.value)} />
      </label>
      {value !== null && type === 'pct' && <p class="note">= {formatBRL(Math.round((salary * value) / 100))} do salário de {formatBRL(salary)}</p>}
      {value === null && text !== '' && <p class="ce-err">{type === 'abs' ? 'Digite um valor, como 360,00.' : 'Digite de 0 a 100.'}</p>}
      {err && <p class="ce-err" role="alert">{err}</p>}
      <ScopeAsk busy={busy} disabled={value === null || same} onPick={(w) => value !== null && onPick({ type, value }, w)} />
    </Sheet>
  );
}

type BillDraft = Pick<FixedBill, 'name' | 'amount' | 'dueDay' | 'payKind' | 'variable'>;
const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

function BillSheet({ bill, busy, err, onClose, onAdd, onEdit, onEnd }: {
  bill?: FixedBill; busy: boolean; err: string; onClose(): void;
  onAdd(b: BillDraft, when: When): Promise<void>;
  onEdit(id: string, patch: Partial<Pick<FixedBill, 'name' | 'dueDay' | 'payKind' | 'variable'>>, amount: number | undefined, when?: When): Promise<void>;
  onEnd(id: string, when: When): Promise<void>;
}) {
  const agg = !!bill?.aggregate;
  const [name, setName] = useState(bill && !agg ? bill.name : '');
  const [text, setText] = useState(bill ? moneyInput(bill.amount) : '');
  const [dueDay, setDue] = useState(bill?.dueDay ?? 10);
  const [payKind, setPay] = useState<FixedBill['payKind']>(bill?.payKind ?? 'pixOut');
  const [variable, setVariable] = useState(bill?.variable ?? false);
  const [ending, setEnding] = useState(false);
  const amount = parseMoney(text);
  const valid = amount !== null && (agg || name.trim() !== '');

  if (bill && ending) {
    return (
      <Sheet title={`Encerrar ${billName(bill)}`} onClose={onClose}>
        <p class="ce-p">A conta deixa de entrar nas fixas. Os ciclos passados continuam como estavam.</p>
        {err && <p class="ce-err" role="alert">{err}</p>}
        <ScopeAsk busy={busy} question="Encerrar a partir deste ciclo ou só do próximo?" onPick={(w) => onEnd(bill.id, w)} />
        <button type="button" class="btn-quiet" disabled={busy} onClick={() => setEnding(false)}>Voltar</button>
      </Sheet>
    );
  }

  const patch = agg ? {} : { name: name.trim(), dueDay, payKind, variable };
  const amountChanged = !!bill && amount !== null && amount !== bill.amount;
  return (
    <Sheet title={bill ? billName(bill) : 'Nova conta fixa'} onClose={onClose}>
      {!agg && (
        <label class="ce-field">
          <span>Nome</span>
          <input value={name} autocomplete="off" placeholder="Ex.: Aluguel" onInput={(e) => setName(e.currentTarget.value)} />
        </label>
      )}
      {agg && <p class="ce-p">Soma das contas fixas que você ainda não cadastrou uma a uma. Cada conta adicionada sai daqui.</p>}
      <div class="ce-row">
        <label class="ce-field">
          <span>{variable ? 'Valor previsto (R$)' : 'Valor (R$)'}</span>
          <input inputMode="decimal" autocomplete="off" value={text} placeholder="0,00" onInput={(e) => setText(e.currentTarget.value)} />
        </label>
        {!agg && (
          <label class="ce-field aj-due">
            <span>Vence no dia</span>
            <select value={String(dueDay)} onChange={(e) => setDue(Number(e.currentTarget.value))}>
              {DAYS.map((d) => <option key={d} value={String(d)}>{d}</option>)}
            </select>
          </label>
        )}
      </div>
      {!agg && (
        <>
          <div class="ce-lbl">Como paga</div>
          <div class="ce-chips" role="radiogroup" aria-label="Como paga">
            {(Object.keys(PAY_LABEL) as FixedBill['payKind'][]).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={payKind === k} class={payKind === k ? 'on' : ''} onClick={() => setPay(k)}>{PAY_LABEL[k]}</button>
            ))}
          </div>
          <label class="aj-check">
            <input type="checkbox" checked={variable} onChange={(e) => setVariable(e.currentTarget.checked)} />
            <span>O valor muda todo mês (luz, água): usar a média dos últimos 3 pagamentos</span>
          </label>
        </>
      )}
      {text !== '' && amount === null && <p class="ce-err">Digite um valor, como 49,90.</p>}
      {err && <p class="ce-err" role="alert">{err}</p>}
      {!bill || amountChanged ? (
        <ScopeAsk busy={busy} disabled={!valid}
          onPick={(w) => {
            if (amount === null) return;
            if (!bill) void onAdd({ name: name.trim(), amount, dueDay, payKind, variable }, w);
            else void onEdit(bill.id, patch, amount, w);
          }} />
      ) : (
        <div class="ce-ft">
          <button type="button" class="btn-primary" disabled={busy || !valid} onClick={() => onEdit(bill.id, patch, undefined)}>{busy ? 'Salvando…' : 'Salvar'}</button>
        </div>
      )}
      {bill && !agg && <button type="button" class="btn-quiet aj-end" disabled={busy} onClick={() => setEnding(true)}>Encerrar conta</button>}
    </Sheet>
  );
}
