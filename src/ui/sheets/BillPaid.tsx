// Folha da conta fixa (tocar no lembrete da Hoje): "Ligar a um pagamento" já registrado (com "Reconhecer os próximos
// pagamentos para…" e "Esse pagamento costuma ser maior que a conta") ou "Marcar como paga" (sem lançamento).
// Grava pelo mesmo caminho de Ajustes/Importar (onSave com o estado novo); fecha depois de gravar. Pagamento de antes da
// conta existir não muda: só marca o vencimento como pago, e a folha diz isso antes de fechar.
import { useMemo, useState } from 'preact/hooks';
import type { Txn } from '../../core/model';
import type { Settings } from '../../core/settings';
import { billSheetTitle, linkPayment, markPaid, payCandidates, type BillDue } from '../billPayView';
import { Sheet } from './Sheet';
import './ConfirmEntry.css';
import './BillPaid.css';

interface Props {
  txns: Txn[];
  settings: Settings;
  due: BillDue;
  today: string;
  /** Grava o estado novo (lançamentos e ajustes); rejeita se não deu. */
  onSave(next: { txns: Txn[]; settings: Settings }): Promise<void>;
  onClose(): void;
}

const SAVE_ERROR = 'Não deu para salvar. Tente de novo.';
export const OUTSIDE_DONE = 'Esse pagamento é de antes da conta existir: marquei como paga, sem mudar o pagamento.';

export function BillPaid({ txns, settings, due, today, onSave, onClose }: Props) {
  const bill = settings.bills.find((b) => b.id === due.billId);
  const list = useMemo(() => (bill ? payCandidates(txns, settings, bill, due.due, today) : []), [txns, settings, bill, due.due, today]);
  const [picked, setPicked] = useState<string | null>(null);
  const [remember, setRemember] = useState(true);
  // "costuma ser maior" só aparece junto com o nome lembrado (sem nome, nunca liga); vem marcado
  const [flexible, setFlexible] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [doneMsg, setDoneMsg] = useState('');
  if (!bill) return null;
  const chosen = list.find((c) => c.id === picked);
  const withName = !!chosen?.name && remember;
  const flex = withName && (flexible ?? true);

  const save = async (next: { txns: Txn[]; settings: Settings; outside?: true }) => {
    setBusy(true);
    setErr('');
    try {
      await onSave({ txns: next.txns, settings: next.settings });
      if (next.outside) setDoneMsg(OUTSIDE_DONE); else onClose();
    } catch {
      setErr(SAVE_ERROR);
    } finally {
      setBusy(false);
    }
  };
  const link = () => chosen && save(linkPayment({ txns, settings }, bill.id, chosen.id, due.due, {
    remember: remember && !!chosen.name, flexible: flex && chosen.over,
  }));

  if (doneMsg) {
    return (
      <Sheet title={billSheetTitle(bill, due.due, due.overdue)} onClose={onClose}>
        <p class="ce-p" role="status">{doneMsg}</p>
        <div class="ce-ft"><button type="button" class="btn-primary" onClick={onClose}>Fechar</button></div>
      </Sheet>
    );
  }

  return (
    <Sheet title={billSheetTitle(bill, due.due, due.overdue)} onClose={() => { if (!busy) onClose(); }}>
      <div class="ce-lbl">Ligar a um pagamento</div>
      {list.length === 0 ? (
        <p class="note">Nenhuma saída registrada desde 20 dias antes do vencimento que ainda não seja de uma conta.</p>
      ) : (
        <ul class="list bp-list" role="radiogroup" aria-label="Pagamentos">
          {list.map((c) => (
            <li key={c.id}>
              <button type="button" role="radio" aria-checked={picked === c.id} class={`bp-item${picked === c.id ? ' on' : ''}`}
                disabled={busy} onClick={() => { setPicked(c.id); setFlexible(null); }}>
                <span><b>{c.what}</b><small>{c.when}{c.beforeBill ? ' · antes da conta existir' : ''}</small></span><em class="tab-num">{c.value}</em>
              </button>
            </li>
          ))}
        </ul>
      )}
      {chosen?.name && (
        <label class="aj-check">
          <input type="checkbox" checked={remember} disabled={busy} onChange={(e) => setRemember(e.currentTarget.checked)} />
          <span>Reconhecer os próximos pagamentos para {chosen.name}</span>
        </label>
      )}
      {chosen?.over && withName && (
        <label class="aj-check">
          <input type="checkbox" checked={flex} disabled={busy} onChange={(e) => setFlexible(e.currentTarget.checked)} />
          <span>Esse pagamento costuma ser maior que a conta (o resto já está em outras contas)</span>
        </label>
      )}
      {chosen?.beforeBill && <p class="note">Esse pagamento é de antes da conta existir: ele não muda, a conta só fica marcada como paga.</p>}
      {err && <p class="ce-err" role="alert">{err}</p>}
      <div class="ce-ft">
        <button type="button" class="btn-primary" disabled={busy || !chosen} onClick={link}>{busy && chosen ? 'Salvando…' : 'Ligar a este pagamento'}</button>
      </div>
      <div class="bp-or">
        <p class="note">Pagou fora do app ou antes de registrar a conta?</p>
        <button type="button" class="btn-quiet glass" disabled={busy} onClick={() => save({ txns, settings: markPaid(settings, bill.id, due.due) })}>Marcar como paga</button>
      </div>
    </Sheet>
  );
}
