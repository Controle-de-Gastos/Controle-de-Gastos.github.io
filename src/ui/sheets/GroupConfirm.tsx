// Confirmação em grupo, uma pergunta por vez: "Estes 6 PIX de cerca de R$ 450 todo dia 16 são uma conta fixa?" /
// "Uber Eats (14 compras) é Delivery?". Cada resposta vira regra; "Agora não" pula sem regra; fechar para de perguntar.
import { useEffect, useState } from 'preact/hooks';
import type { Answer, GroupQuestion } from '../../core/importFlow';
import { CATEGORIES } from '../../core/merchant';
import { questionText } from '../importView';
import './ConfirmEntry.css';

interface Props {
  question: GroupQuestion;
  index: number;
  total: number;
  /** Grava a resposta; rejeita se não deu. */
  onAnswer(a: Answer): Promise<void>;
  onClose(): void;
}

type BillChoice = 'fixed' | 'variable' | 'savings' | 'ignore';
const BILL_CHOICES: [BillChoice, string][] = [['fixed', 'Conta fixa'], ['variable', 'Variável'], ['savings', 'Guardar'], ['ignore', 'Fora do orçamento']];

export function GroupConfirm({ question: q, index, total, onAnswer, onClose }: Props) {
  const [category, setCategory] = useState(q.type === 'groupCategory' ? q.category : '');
  const [choice, setChoice] = useState<BillChoice>('fixed');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onClose]);

  const send = async (a: Answer) => {
    setBusy(true);
    setErr('');
    try {
      await onAnswer(a);
    } catch {
      setErr('Não deu para salvar a resposta. Tente de novo.');
      setBusy(false);
    }
  };
  const confirm = () => {
    if (q.type === 'groupCategory') return send({ type: 'category', category });
    return send(choice === 'fixed' ? { type: 'fixedBill', name } : { type: 'class', budgetClass: choice });
  };
  const canConfirm = !busy && (q.type === 'groupCategory' ? !!category : choice !== 'fixed' || !!name.trim());

  return (
    <div class="ce-back">
      <div class="ce-sheet" role="dialog" aria-modal="true" aria-labelledby="gc-title">
        <div class="ce-hd">
          <h2 id="gc-title">{total > 1 ? `Confirmar em grupo · ${index + 1} de ${total}` : 'Confirmar em grupo'}</h2>
          <button type="button" class="ce-x" aria-label="Parar de perguntar" onClick={onClose}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div class="ce-body">
          <p class="ce-p gc-q">{questionText(q, category)}</p>
          {q.type === 'groupCategory' ? (
            <div class="ce-chips" role="radiogroup" aria-label="Categoria">
              {CATEGORIES.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={category === c} class={category === c ? 'on' : ''} onClick={() => setCategory(c)}>{c}</button>
              ))}
            </div>
          ) : (
            <>
              <div class="ce-chips" role="radiogroup" aria-label="O que é">
                {BILL_CHOICES.map(([c, label]) => (
                  <button key={c} type="button" role="radio" aria-checked={choice === c} class={choice === c ? 'on' : ''} onClick={() => setChoice(c)}>{label}</button>
                ))}
              </div>
              {choice === 'fixed' && (
                <label class="ce-field">
                  <span>Nome:</span>
                  <input value={name} autocomplete="off" placeholder="Ex.: Aluguel" onInput={(e) => setName(e.currentTarget.value)} />
                </label>
              )}
            </>
          )}
          <p class="note">Vale também para as próximas parecidas.</p>
          {err && <p class="ce-err" role="alert">{err}</p>}
          <div class="ce-ft two">
            <button type="button" class="btn-quiet glass" disabled={busy} onClick={() => send({ type: 'later' })}>Agora não</button>
            <button type="button" class="btn-primary" disabled={!canConfirm} onClick={confirm}>{busy ? 'Salvando…' : 'Confirmar'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
