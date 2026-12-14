// Importar extratos (.xlsx do AstroPay, vários de uma vez): os arquivos são lidos só na memória, conferidos e
// conciliados; nada é gravado até o toque em "Importar", que grava tudo de uma vez. Depois vêm as confirmações em
// grupo, uma por vez. Travar o app desmonta a tela e descarta tudo o que não foi gravado.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Txn } from '../../core/model';
import type { KnownRate } from '../../core/fx';
import {
  answerSuggestion, applyOutflowChoices, groupQuestions, importSuggestions, newPendingOutflows, pendingLists, resolveNotInStatement, runImport,
  type Answer, type GroupQuestion, type ImportResult, type ImportState,
} from '../../core/importFlow';
import { GroupConfirm } from '../sheets/GroupConfirm';
import { cycleStartOf } from '../../core/budget';
import { sameCounterparty, type OutflowDraft } from '../../core/outflows';
import { OutflowPicker } from '../OutflowPicker';
import { billOptions } from '../outflowView';
import { useBusy } from '../busy';
import { summaryLine, txnLine } from '../importView';
import { nowInSaoPaulo } from '../today';
import './Importar.css';

interface Props {
  state: ImportState;
  rates: KnownRate[];
  /** Grava `after` sobre `before` numa transação; rejeita se não deu (ou se o app travou). */
  onCommit(before: ImportState, after: ImportState): Promise<void>;
}

type Choice = 'keep' | 'delete';
type Phase =
  | { k: 'pick'; error?: string }
  | { k: 'reading' }
  | { k: 'review'; base: ImportState; result: ImportResult; choices: Record<string, Choice>; outflows: Record<string, OutflowDraft>; saving?: boolean; error?: string }
  | { k: 'ask'; state: ImportState; queue: GroupQuestion[]; asked: string[]; added: number; answered: number }
  | { k: 'done'; added: number; answered: number };

const XLSX_TYPES = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const keyOf = (q: GroupQuestion) => (q.type === 'groupCategory' ? `cat|${q.merchant}` : `bill|${q.kind}|${q.dueDay}|${q.amount}`);
const period = (from?: string, to?: string) => (from && to ? `${from.split('-').reverse().join('/')} – ${to.split('-').reverse().join('/')}` : '');

export function Importar({ state, rates, onCommit }: Props) {
  const [phase, setPhase] = useState<Phase>({ k: 'pick' });
  useBusy(phase.k === 'reading' || phase.k === 'review' || phase.k === 'ask'); // aviso de versão nova espera
  const input = useRef<HTMLInputElement | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const onFiles = async (e: Event) => {
    const el = e.currentTarget as HTMLInputElement;
    const list = [...(el.files ?? [])];
    el.value = ''; // o navegador não guarda referência aos arquivos
    if (!list.length) return;
    setPhase({ k: 'reading' });
    try {
      const files = await Promise.all(list.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
      await new Promise((r) => setTimeout(r, 0)); // deixa o "Lendo…" aparecer antes da conferência
      if (!alive.current) return;
      const base = state;
      setPhase({ k: 'review', base, result: runImport(files, base, rates), choices: {}, outflows: {} });
    } catch {
      if (alive.current) setPhase({ k: 'pick', error: 'Não deu para ler os arquivos. Tente de novo.' });
    }
  };

  /** Próximas perguntas: recalculadas sobre o estado novo (uma resposta pode resolver outras), sem repetir as feitas. */
  const nextQuestions = (st: ImportState, asked: string[]) =>
    groupQuestions(importSuggestions(st)).filter((q) => !asked.includes(keyOf(q)));

  const commitImport = async () => {
    if (phase.k !== 'review') return;
    const { base, result, choices, outflows } = phase;
    let final = result.state;
    for (const [id, c] of Object.entries(choices)) final = resolveNotInStatement(final, id, c);
    final = applyOutflowChoices(final, outflows, nowInSaoPaulo(new Date())); // a escolha de cada saída sem classe
    setPhase({ ...phase, saving: true, error: undefined });
    try {
      await onCommit(base, final);
    } catch {
      if (alive.current) setPhase({ ...phase, saving: false, error: 'Não deu para gravar. Nada foi importado; tente de novo.' });
      return;
    }
    if (!alive.current) return;
    const added = result.reports.reduce((a, r) => a + (r.summary?.added ?? 0), 0);
    const queue = nextQuestions(final, []);
    setPhase(queue.length ? { k: 'ask', state: final, queue, asked: [], added, answered: 0 } : { k: 'done', added, answered: 0 });
  };

  const answer = async (a: Answer) => {
    if (phase.k !== 'ask') return;
    const q = phase.queue[0];
    const asked = [...phase.asked, keyOf(q)];
    let st = phase.state;
    if (a.type !== 'later') {
      const next = answerSuggestion(st, q, a, nowInSaoPaulo(new Date()));
      await onCommit(st, next); // rejeita → a folha mostra o erro e a pergunta continua
      st = next;
    }
    if (!alive.current) return;
    const queue = nextQuestions(st, asked);
    const answered = phase.answered + (a.type === 'later' ? 0 : 1);
    setPhase(queue.length ? { k: 'ask', state: st, queue, asked, added: phase.added, answered } : { k: 'done', added: phase.added, answered });
  };

  const picker = (label: string, primary = true) => (
    <button type="button" class={primary ? 'btn-primary' : 'btn-quiet glass'} onClick={() => input.current?.click()}>{label}</button>
  );

  const review = phase.k === 'review' ? phase : null;
  const unclassified = useMemo(
    () => (review ? newPendingOutflows(review.base.txns, review.result.state) : []),
    [review?.base, review?.result], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const startOf = useMemo(
    () => (review ? cycleStartOf(review.result.state.txns, review.result.state.settings) : null),
    [review?.result], // eslint-disable-line react-hooks/exhaustive-deps
  );

  let body;
  if (phase.k === 'pick' || phase.k === 'reading') {
    body = (
      <>
        <div class="card im-intro">
          <p>Escolha um ou vários extratos <b>.xlsx</b> do AstroPay. Cada arquivo é conferido pelos totais; se algo não bater, ele não entra.</p>
          <p class="note">Os arquivos são lidos neste aparelho e não são guardados.</p>
          {phase.k === 'pick' && phase.error && <p class="alert" role="alert">{phase.error}</p>}
        </div>
        <div class="im-ft">{phase.k === 'reading' ? <p class="note" role="status">Lendo e conferindo…</p> : picker('Escolher extratos')}</div>
      </>
    );
  } else if (phase.k === 'review') {
    const { result, choices } = phase;
    const anyOk = result.reports.some((r) => r.ok);
    const lists = pendingLists(result.state, result.reports);
    const choose = (id: string, c: Choice) => setPhase({ ...phase, choices: { ...choices, [id]: c } });
    body = (
      <>
        <h2>Arquivos</h2>
        <ul class="list card im-files">
          {result.reports.map((r, i) => (
            <li key={i}>
              <div class="im-file"><b>{r.file}</b>{r.ok && <span>{period(r.from, r.to)}</span>}</div>
              {r.ok ? <p class="im-sum tab-num">{summaryLine(r, rates)}</p> : <p class="alert" role="alert">{r.error}</p>}
            </li>
          ))}
        </ul>

        {lists.notInStatement.length > 0 && (
          <>
            <h2>Falado mas não está no extrato</h2>
            <ul class="list card">
              {lists.notInStatement.map((t: Txn) => (
                <li key={t.id} class="im-row">
                  <span class="tab-num">{txnLine(t)}</span>
                  <div class="ce-seg im-seg" role="radiogroup" aria-label="Manter ou apagar">
                    <button type="button" role="radio" aria-checked={choices[t.id] === 'keep'} class={choices[t.id] === 'keep' ? 'on' : ''} onClick={() => choose(t.id, 'keep')}>Manter</button>
                    <button type="button" role="radio" aria-checked={choices[t.id] === 'delete'} class={choices[t.id] === 'delete' ? 'on' : ''} onClick={() => choose(t.id, 'delete')}>Apagar</button>
                  </div>
                </li>
              ))}
            </ul>
            <p class="note im-hint">Manter: foi em dinheiro ou outro meio. Sem escolha, fica marcado para decidir depois.</p>
          </>
        )}

        {unclassified.length > 0 && startOf && (
          <>
            <h2>Saídas sem classe ({unclassified.length})</h2>
            <ul class="list card im-out">
              {unclassified.map((t) => (
                <li key={t.id}>
                  <OutflowPicker
                    txn={t}
                    bills={billOptions(t, result.state.settings, result.state.txns, startOf)}
                    same={sameCounterparty(result.state.txns, t).length}
                    draft={phase.outflows[t.id] ?? {}}
                    onDraft={(d) => setPhase({ ...phase, outflows: { ...phase.outflows, [t.id]: d } })}
                    disabled={phase.saving}
                  />
                </li>
              ))}
            </ul>
            <p class="note im-hint">Ainda não contam no orçamento. O que ficar sem escolha aparece depois na Hoje, para decidir.</p>
          </>
        )}

        {lists.notRegistered.length > 0 && (
          <details class="card im-details">
            <summary>Não registrado durante o mês ({lists.notRegistered.length})</summary>
            <ul class="list">{lists.notRegistered.map((t) => <li key={t.id} class="tab-num">{txnLine(t)}</li>)}</ul>
          </details>
        )}

        {phase.error && <p class="alert" role="alert">{phase.error}</p>}
        <div class="im-ft two">
          <button type="button" class="btn-quiet glass" disabled={phase.saving} onClick={() => setPhase({ k: 'pick' })}>Cancelar</button>
          {anyOk
            ? <button type="button" class="btn-primary" disabled={phase.saving} onClick={commitImport}>{phase.saving ? 'Gravando…' : 'Importar'}</button>
            : picker('Escolher outros')}
        </div>
        {anyOk && <p class="note im-hint">Nada é gravado antes de você tocar em Importar.</p>}
      </>
    );
  } else {
    const added = phase.added;
    body = (
      <>
        <div class="card im-intro">
          <p><b>Importado.</b> {added === 1 ? '1 lançamento novo.' : `${added} lançamentos novos.`}</p>
          {phase.k === 'done' && phase.answered > 0 && <p class="note">{phase.answered === 1 ? '1 regra nova aprendida.' : `${phase.answered} regras novas aprendidas.`}</p>}
        </div>
        <div class="im-ft">{picker('Importar outros', false)}</div>
        {phase.k === 'ask' && (
          <GroupConfirm
            key={keyOf(phase.queue[0])}
            question={phase.queue[0]}
            index={phase.asked.length}
            total={phase.asked.length + phase.queue.length}
            onAnswer={answer}
            onClose={() => setPhase({ k: 'done', added, answered: phase.answered })}
          />
        )}
      </>
    );
  }

  return (
    <div class="screen with-tabs im">
      <h1>Importar</h1>
      {body}
      <input ref={input} type="file" accept={XLSX_TYPES} multiple hidden onChange={onFiles} />
    </div>
  );
}
