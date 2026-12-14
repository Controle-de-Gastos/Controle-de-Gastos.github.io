// Folha "Saídas sem classe" (aberta pela linha da Hoje): cada saída BRL sem classe com a escolha dela; "Salvar" grava
// aquela linha (e as iguais, se marcado) e ela sai da lista. Fecha sozinha quando não sobra nenhuma.
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Txn } from '../../core/model';
import type { Settings } from '../../core/settings';
import { cycleStartOf } from '../../core/budget';
import { draftChoice, pendingOutflows, sameCounterparty, type OutflowChoice, type OutflowDraft } from '../../core/outflows';
import { OutflowPicker } from '../OutflowPicker';
import { billOptions } from '../outflowView';
import './ConfirmEntry.css';

interface Props {
  txns: Txn[];
  settings: Settings;
  /** Grava a escolha nas linhas `ids`; rejeita se não deu. */
  onSave(ids: string[], choice: OutflowChoice, remember: boolean): Promise<void>;
  onClose(): void;
}

export function ClassifyOutflows({ txns, settings, onSave, onClose }: Props) {
  const pending = useMemo(() => pendingOutflows(txns), [txns]);
  const startOf = useMemo(() => cycleStartOf(txns, settings), [txns, settings]);
  const [drafts, setDrafts] = useState<Record<string, OutflowDraft>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onClose]);
  useEffect(() => { if (!pending.length && !busy) onClose(); }, [pending.length, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (t: Txn) => {
    const d = drafts[t.id] ?? {};
    const choice = draftChoice(d);
    if (!choice || busy) return;
    setBusy(t.id);
    setErr('');
    try {
      await onSave(d.all ? sameCounterparty(txns, t) : [t.id], choice, !!d.remember);
    } catch {
      setErr('Não deu para salvar. Tente de novo.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div class="ce-back" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div class="ce-sheet" role="dialog" aria-modal="true" aria-labelledby="of-title">
        <div class="ce-hd">
          <h2 id="of-title">Saídas sem classe</h2>
          <button type="button" class="ce-x" aria-label="Fechar" onClick={onClose}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div class="ce-body">
          <p class="ce-p">Elas ainda não contam no orçamento. Diga o que cada uma foi.</p>
          {err && <p class="ce-err" role="alert">{err}</p>}
          <ul class="list">
            {pending.map((t) => (
              <li key={t.id}>
                <OutflowPicker
                  txn={t}
                  bills={billOptions(t, settings, txns, startOf)}
                  same={sameCounterparty(txns, t).length}
                  draft={drafts[t.id] ?? {}}
                  onDraft={(d) => setDrafts((all) => ({ ...all, [t.id]: d }))}
                  disabled={busy !== null}
                />
                <div class="of-ft">
                  <button type="button" class="btn-quiet glass" disabled={busy !== null || !draftChoice(drafts[t.id] ?? {})} onClick={() => save(t)}>
                    {busy === t.id ? 'Salvando…' : 'Salvar'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
