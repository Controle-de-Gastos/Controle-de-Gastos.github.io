// Uma saída sem classe e a escolha dela: Variável (com categoria), Conta fixa (qual), Guardar ou Fora do orçamento.
// "Aplicar a todas iguais" só aparece com nome do destinatário e outras do mesmo tipo; "Lembrar para {nome}" só com nome.
// Controlado: quem usa guarda o rascunho (Importar, na revisão; Hoje, na folha de classificar).
import type { Txn } from '../core/model';
import { CATEGORIES } from '../core/merchant';
import { counterpartyOf, type OutflowClass, type OutflowDraft } from '../core/outflows';
import { txnLine } from './importView';
import './OutflowPicker.css';

export interface BillOption { id: string; name: string }

interface Props {
  txn: Txn;
  /** Contas fixas que valem no ciclo da saída. */
  bills: BillOption[];
  /** Quantas saídas sem classe iguais (mesmo nome e tipo) existem, contando esta. */
  same: number;
  draft: OutflowDraft;
  onDraft(d: OutflowDraft): void;
  disabled?: boolean;
}

const CLASSES: [OutflowClass, string][] = [['variable', 'Variável'], ['fixed', 'Conta fixa'], ['savings', 'Guardar'], ['ignore', 'Fora do orçamento']];

export function OutflowPicker({ txn, bills, same, draft, onDraft, disabled }: Props) {
  const name = counterpartyOf(txn);
  const set = (patch: Partial<OutflowDraft>) => onDraft({ ...draft, ...patch });
  return (
    <div class="of">
      <div class="of-line tab-num">{txnLine(txn)}</div>
      <div class="ce-chips" role="radiogroup" aria-label="O que é">
        {CLASSES.map(([c, label]) => (
          <button key={c} type="button" role="radio" aria-checked={draft.cls === c} class={draft.cls === c ? 'on' : ''} disabled={disabled}
            onClick={() => set({ cls: c })}>{label}</button>
        ))}
      </div>
      {draft.cls === 'variable' && (
        <div class="ce-chips of-sub" role="radiogroup" aria-label="Categoria">
          {CATEGORIES.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={draft.category === c} class={draft.category === c ? 'on' : ''} disabled={disabled}
              onClick={() => set({ category: c })}>{c}</button>
          ))}
        </div>
      )}
      {draft.cls === 'fixed' && (bills.length ? (
        <label class="ce-field of-sub">
          <span>Qual conta</span>
          <select value={draft.billId ?? ''} disabled={disabled} onChange={(e) => set({ billId: e.currentTarget.value || undefined })}>
            <option value="">Escolha</option>
            {bills.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      ) : <p class="note of-sub">Nenhuma conta fixa neste ciclo. Cadastre em Ajustes › Salário e contas.</p>)}
      {name && (same > 1 || draft.cls) && (
        <div class="ce-chips of-opts">
          {same > 1 && (
            <button type="button" aria-pressed={!!draft.all} class={draft.all ? 'on' : ''} disabled={disabled} onClick={() => set({ all: !draft.all })}>
              Aplicar a todas iguais ({same})
            </button>
          )}
          <button type="button" aria-pressed={!!draft.remember} class={draft.remember ? 'on' : ''} disabled={disabled} onClick={() => set({ remember: !draft.remember })}>
            Lembrar para {name}
          </button>
        </div>
      )}
    </div>
  );
}
