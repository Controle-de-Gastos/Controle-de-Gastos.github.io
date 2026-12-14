// Ajustes: Salário e contas, como o ciclo abre (pelo salário ou sempre no mesmo dia), categorias, regras aprendidas, backup, privacidade e "Apagar tudo".
// Cada item abre uma subtela com "‹ Ajustes" para voltar. Toda gravação passa por `onCommit` (uma transação, só o que
// mudou); a troca de categoria de um estabelecimento marca as linhas como 'manual' e vira regra.
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { DatabaseBusy, type Db } from '../../data/db';
import type { ImportState } from '../../core/importFlow';
import { CATEGORIES } from '../../core/merchant';
import { recategorizeMerchant } from '../../core/rules';
import { applyChange, settingsForCycle, versionAt } from '../../core/settings';
import { changeFrom, cycleOf, cycleRuleAt, cycles, ruleMonthOf, type CycleRule } from '../../core/budget';
import { formatBRL } from '../../core/money';
import {
  canWipe, CYCLE_DAY_MAX, CYCLE_DAY_MIN, cycleDayOptions, cycleSummary, FIXED_DAY_MAX, fixedDayOptions, merchantGroups, ruleChoice, ruleLine, scheduledRule, WIPE_WORD,
} from '../ajustesView';
import { nowInSaoPaulo } from '../today';
import { Privacidade } from './Privacidade';
import { AjustesContas, ScopeAsk, type When } from './AjustesContas';
import { AjustesBackup } from './AjustesBackup';
import { brDate } from '../fmt';
import { PERSIST_TEXT, usePersistStatus } from '../storagePersist';
import { diagLine, onViewportChange, probe, versionOf, viewportGap } from '../viewport';
import './Ajustes.css';
import '../sheets/ConfirmEntry.css';

export type AjustesSub = 'contas' | 'categorias' | 'regras' | 'backup' | 'privacidade' | 'apagar';

interface Props {
  db: Db;
  state: ImportState;
  today: string;
  lastBackup?: string;
  sub: AjustesSub | null;
  onSub(s: AjustesSub | null): void;
  onCommit(before: ImportState, after: ImportState): Promise<void>;
  dismissed: readonly string[];
  onDismiss(key: string): void;
  lockToken(): number;
  onRekeyed(key: CryptoKey, token: number): void | Promise<void>;
  onBackupSaved(day: string): void;
  onRestored(): Promise<void>;
  /** Apaga o banco inteiro e volta para a criação do PIN. */
  onWipe(): Promise<void>;
}

const TITLES: Record<AjustesSub, string> = {
  contas: 'Salário e contas', categorias: 'Categorias', regras: 'Regras aprendidas', backup: 'Backup', privacidade: 'Privacidade', apagar: 'Apagar tudo',
};
const MODES: [CycleRule['mode'], string][] = [['salary', 'Pelo PIX do salário'], ['fixed', 'Sempre no mesmo dia']];
const Chevron = () => <svg class="aj-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9.5 6 6 6-6 6" /></svg>;

function Back({ onBack }: { onBack(): void }) {
  return (
    <button type="button" class="aj-back" onClick={onBack}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 6 8.5 12l6 6" /></svg>
      Ajustes
    </button>
  );
}

function Item({ title, detail, danger, onClick }: { title: string; detail?: string; danger?: boolean; onClick(): void }) {
  return (
    <li>
      <button type="button" class={`aj-item${danger ? ' danger' : ''}`} onClick={onClick}>
        <span><b>{title}</b>{detail && <small>{detail}</small>}</span>
        <Chevron />
      </button>
    </li>
  );
}

export function Ajustes(p: Props) {
  const { state, today, sub, onSub } = p;
  const s = state.settings;
  const [dayErr, setDayErr] = useState('');
  const [draft, setDraft] = useState<CycleRule | null>(null); // regra escolhida, esperando "deste ciclo ou do próximo?"
  const [dayBusy, setDayBusy] = useState(false);
  const persisted = usePersistStatus(); // armazenamento protegido (perto do Backup)

  if (sub === 'privacidade') {
    return (
      <div class="with-tabs">
        <div class="screen aj-only-back"><Back onBack={() => onSub(null)} /></div>
        <Privacidade db={p.db} lockToken={p.lockToken} onRekeyed={p.onRekeyed} />
      </div>
    );
  }
  if (sub) {
    let body: ComponentChildren;
    if (sub === 'contas') body = <AjustesContas state={state} today={today} onCommit={p.onCommit} dismissed={p.dismissed} onDismiss={p.onDismiss} />;
    else if (sub === 'categorias') body = <Categorias state={state} onCommit={p.onCommit} />;
    else if (sub === 'regras') body = <Regras state={state} onCommit={p.onCommit} />;
    else if (sub === 'backup') body = <AjustesBackup db={p.db} lastBackup={p.lastBackup} onSaved={p.onBackupSaved} onRestored={p.onRestored} />;
    else body = <Apagar onWipe={p.onWipe} />;
    return (
      <div class="screen with-tabs aj">
        <Back onBack={() => onSub(null)} />
        <h1>{TITLES[sub]}</h1>
        {body}
      </div>
    );
  }

  const cs = cycles(state.txns, s, today);
  const current = cycleOf(today, cs) ?? cs[cs.length - 1];
  const variable = settingsForCycle(s, current.start, state.txns).variable;
  const ym = ruleMonthOf(s, current.start); // o mês cuja regra abriu o ciclo atual
  const rule = cycleRuleAt(s, ym);
  const kept = versionAt(s, `${ym}-28`); // os dois dias ficam guardados: voltar a um modo traz o dia dele
  const shown = draft ?? rule;
  const scheduled = scheduledRule(s, current.start, state.txns); // troca já marcada (à vista também com uma escolha aberta)
  /** Escolha do modo ou do dia: igual ao que vale, nada a perguntar. */
  const pick = (r: CycleRule) => setDraft(r.mode === rule.mode && r.day === rule.day ? null : r);
  const pickMode = (mode: CycleRule['mode']) => pick(mode === 'fixed'
    ? { mode, day: kept.fixedDay ?? Math.min(FIXED_DAY_MAX, Number(current.start.slice(8, 10))) }
    : { mode, day: kept.cycleDay ?? s.defaultCycleDay });
  /**
   * Dia padrão do salário (o modo não muda): como antes, pode mudar o início do ciclo atual se o salário não veio. Grava só
   * o dia padrão (applyChange): uma troca para o dia fixo já marcada continua.
   */
  const onlyFallback = draft !== null && draft.mode === 'salary' && rule.mode === 'salary';
  // (sem useMemo: este trecho vem depois do retorno das subtelas; só calcula com uma escolha pendente)
  const choices = draft && !onlyFallback
    ? { this: ruleChoice(state.txns, s, today, current, draft, 'this'), next: ruleChoice(state.txns, s, today, current, draft, 'next') }
    : null;
  /** Setas no grupo de rádios: o outro modo fica marcado e com o foco. */
  const onModeKey = (e: KeyboardEvent) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const m = shown.mode === 'salary' ? 'fixed' : 'salary';
    pickMode(m);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-mode="${m}"]`)?.focus();
  };
  /** Uma versão a partir deste ciclo ou do próximo; os ciclos passados nunca mudam. */
  const saveRule = async (when: When) => {
    if (!draft) return;
    setDayErr('');
    setDayBusy(true);
    try {
      const settings = onlyFallback ? applyChange(s, { cycleDay: draft.day }, changeFrom(current.start, s, when, draft.day)) : choices![when].settings;
      await p.onCommit(state, { ...state, settings });
      setDraft(null);
    } catch {
      setDayErr('Não deu para salvar. Tente de novo.');
    } finally {
      setDayBusy(false);
    }
  };

  return (
    <div class="screen with-tabs aj">
      <h1>Ajustes</h1>
      <ul class="aj-menu card">
        <Item title="Salário e contas" detail={`Variável do ciclo: ${formatBRL(variable)}`} onClick={() => onSub('contas')} />
        <li class="aj-item static aj-cycle">
          <div class="aj-col">
            <span id="aj-cycle-t"><b>Como o ciclo abre</b><small class="tab-num">{cycleSummary(current)}</small>
              {scheduled && <small>{scheduled}</small>}
            </span>
            {/* rádio de verdade: só o marcado entra no Tab; as setas trocam (e levam o foco) */}
            <div class="aj-modes" role="radiogroup" aria-labelledby="aj-cycle-t" onKeyDown={onModeKey}>
              {MODES.map(([m, label]) => (
                <button key={m} type="button" role="radio" data-mode={m} aria-checked={shown.mode === m} tabIndex={shown.mode === m ? 0 : -1}
                  class={shown.mode === m ? 'on' : ''} disabled={dayBusy} onClick={() => pickMode(m)}>{label}</button>
              ))}
            </div>
            {shown.mode === 'salary' ? (
              <div class="aj-day-row">
                <label for="aj-day">Se o salário não chegar entre os dias 4 e 12, abre no dia</label>
                <select id="aj-day" class="aj-select" disabled={dayBusy} value={String(shown.day)} onChange={(e) => pick({ mode: 'salary', day: Number(e.currentTarget.value) })}>
                  {cycleDayOptions(shown.day).map((d) => <option key={d} value={String(d)} disabled={d < CYCLE_DAY_MIN || d > CYCLE_DAY_MAX}>{d}</option>)}
                </select>
              </div>
            ) : (
              <div class="aj-day-row">
                <label for="aj-fixed">Abre todo mês no dia (o PIX do salário não muda o ciclo)</label>
                <select id="aj-fixed" class="aj-select" disabled={dayBusy} value={String(shown.day)} onChange={(e) => pick({ mode: 'fixed', day: Number(e.currentTarget.value) })}>
                  {fixedDayOptions().map((d) => <option key={d} value={String(d)}>{d}</option>)}
                </select>
              </div>
            )}
          </div>
        </li>
        {draft !== null && (
          <li class="aj-item static aj-day-ask">
            <div class="aj-col">
              {onlyFallback ? <ScopeAsk busy={dayBusy} onPick={saveRule} /> : choices && (
                <>
                  <p class="ce-p aj-ask">A partir de quando? Os ciclos que já passaram não mudam.</p>
                  <button type="button" class="aj-opt" disabled={dayBusy} onClick={() => saveRule('this')}>
                    <b>{dayBusy ? 'Salvando…' : 'A partir deste ciclo'}</b><small>{choices.this.text}</small>
                  </button>
                  <button type="button" class="aj-opt" disabled={dayBusy} onClick={() => saveRule('next')}>
                    <b>Só do próximo</b><small>{choices.next.text}</small>
                  </button>
                </>
              )}
              <button type="button" class="btn-quiet" disabled={dayBusy} onClick={() => setDraft(null)}>Cancelar</button>
            </div>
          </li>
        )}
        <Item title="Categorias" detail="Mudar a categoria de um estabelecimento" onClick={() => onSub('categorias')} />
        <Item title="Regras aprendidas" detail={state.rules.length === 1 ? '1 regra' : `${state.rules.length} regras`} onClick={() => onSub('regras')} />
      </ul>
      {dayErr && <p class="alert" role="alert">{dayErr}</p>}
      <ul class="aj-menu card">
        <Item title="Backup" detail={p.lastBackup ? `Último: ${brDate(p.lastBackup)}` : 'Nenhum backup ainda'} onClick={() => onSub('backup')} />
        {persisted !== null && (
          <li class="aj-item static aj-persist" role="status">
            <span><small class={persisted ? 'ok' : 'warn'}>{persisted ? PERSIST_TEXT.yes : PERSIST_TEXT.no}</small></span>
          </li>
        )}
        <Item title="Privacidade" detail="Rede, Face ID e PIN" onClick={() => onSub('privacidade')} />
      </ul>
      <ul class="aj-menu card">
        <Item title="Apagar tudo" danger onClick={() => onSub('apagar')} />
      </ul>
      <Diag />
    </div>
  );
}

/** Linha de diagnóstico (versão e medidas da tela, nenhum dado): para mandar se o layout ainda estiver errado. */
function Diag() {
  const line = () => diagLine(versionOf(typeof __BUILD_DATE__ === 'string' ? __BUILD_DATE__ : ''), probe(), viewportGap());
  const [text, setText] = useState(line);
  useEffect(() => {
    const on = () => setText(line());
    addEventListener('resize', on);
    const off = onViewportChange(on);
    return () => { removeEventListener('resize', on); off(); };
  }, []);
  return <p class="aj-diag tab-num">{text}</p>;
}

function Categorias({ state, onCommit }: { state: ImportState; onCommit: Props['onCommit'] }) {
  const groups = useMemo(() => merchantGroups(state.txns), [state.txns]);
  const [pick, setPick] = useState<{ name: string; category: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    if (!pick) return;
    setBusy(true);
    setErr('');
    try {
      const { txns, rules } = recategorizeMerchant(state.txns, state.rules, pick.name, pick.category, nowInSaoPaulo(new Date()));
      await onCommit(state, { ...state, txns, rules });
      setPick(null);
    } catch {
      setErr('Não deu para salvar. Tente de novo.');
    } finally {
      setBusy(false);
    }
  };
  if (!groups.length) return <p>Os estabelecimentos aparecem aqui depois do primeiro gasto.</p>;
  return (
    <>
      <p class="note">Toque num estabelecimento para mudar a categoria dele. Vale para as compras de lá, passadas e futuras.</p>
      {groups.map((g) => (
        <section key={g.category}>
          <h2>{g.category}</h2>
          <ul class="list card">
            {g.merchants.map((m) => (
              <li key={m.name}>
                <button type="button" class="aj-merchant" onClick={() => setPick({ name: m.name, category: g.category })}>
                  <span>{m.name}</span><small>{m.count === 1 ? '1 compra' : `${m.count} compras`}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {pick && (
        <div class="ce-back" onClick={(e) => { if (e.target === e.currentTarget) setPick(null); }}>
          <div class="ce-sheet" role="dialog" aria-modal="true" aria-label={`Categoria de ${pick.name}`}>
            <div class="ce-hd"><h2>{pick.name}</h2></div>
            <div class="ce-body">
              <div class="ce-chips" role="radiogroup" aria-label="Categoria">
                {CATEGORIES.map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={pick.category === c} class={pick.category === c ? 'on' : ''} onClick={() => setPick({ ...pick, category: c })}>{c}</button>
                ))}
              </div>
              <p class="note">Vale também para as próximas compras de lá.</p>
              {err && <p class="ce-err" role="alert">{err}</p>}
              <div class="ce-ft two">
                <button type="button" class="btn-quiet glass" disabled={busy} onClick={() => setPick(null)}>Cancelar</button>
                <button type="button" class="btn-primary" disabled={busy || !(CATEGORIES as readonly string[]).includes(pick.category)} onClick={save}>{busy ? 'Salvando…' : 'Salvar'}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function Regras({ state, onCommit }: { state: ImportState; onCommit: Props['onCommit'] }) {
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const rules = [...state.rules].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  const undo = async (id: string) => {
    setBusy(true);
    setErr('');
    try {
      await onCommit(state, { ...state, rules: state.rules.filter((r) => r.id !== id) });
    } catch {
      setErr('Não deu para desfazer. Tente de novo.');
    } finally {
      setBusy(false);
    }
  };
  if (!rules.length) return <p>Nenhuma regra ainda. Quando você confirma uma categoria ou uma conta fixa, o app aprende uma regra para as próximas.</p>;
  return (
    <>
      <p class="note">Desfazer apaga a regra: ela para de valer para os próximos lançamentos. Os que ela já mudou ficam como estão.</p>
      {err && <p class="alert" role="alert">{err}</p>}
      <ul class="list card aj-rules">
        {rules.map((r) => (
          <li key={r.id}>
            <span>{ruleLine(r, state.settings.bills)}</span>
            <button type="button" class="btn-quiet glass" disabled={busy} onClick={() => undo(r.id)}>Desfazer</button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Apagar({ onWipe }: { onWipe(): Promise<void> }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    if (!canWipe(typed)) return;
    setBusy(true);
    setErr('');
    try {
      await onWipe();
    } catch (e) {
      setErr(e instanceof DatabaseBusy
        ? 'Não deu para apagar: o app está aberto em outra aba. Feche-a e tente de novo. Nada foi apagado.'
        : 'Não deu para apagar. Nada foi apagado. Tente de novo.');
      setBusy(false);
    }
  };
  return (
    <div class="card aj-col aj-danger">
      <p><b>Isto apaga tudo deste aparelho e não dá para desfazer:</b> lançamentos, regras, ajustes, o PIN e o Face ID do app. Depois, o app volta para a criação do PIN, como na primeira vez.</p>
      <p class="note">Se quiser guardar os dados, faça um backup antes.</p>
      <label class="ce-field">
        <span>Para confirmar, digite {WIPE_WORD}</span>
        <input value={typed} autocomplete="off" autocapitalize="characters" spellcheck={false} onInput={(e) => setTyped(e.currentTarget.value)} />
      </label>
      {err && <p class="alert" role="alert">{err}</p>}
      <button type="button" class="btn-primary aj-wipe" disabled={busy || !canWipe(typed)} onClick={go}>{busy ? 'Apagando…' : 'Apagar tudo'}</button>
    </div>
  );
}
