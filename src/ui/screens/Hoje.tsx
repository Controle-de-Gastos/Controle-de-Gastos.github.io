// Tela Hoje (maquete noite-v4c.html): ciclo, chip de ritmo, a bolha com "Pode gastar hoje", linha de ritmo,
// "Falar gasto"/"Comprovante", a semana em bolhinhas e os lembretes de contas fixas.
// Durante a transição do bloqueio (reveal), entra em sequência e a bolha assume o lugar da esfera.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Orb } from '../Orb';
import { useReducedMotion } from '../motion';
import { moneyParts, type BillDue, type HojeError, type HojeView, type RecentSpend } from '../hojeView';
import type { OrbRect, Reveal } from '../reveal';
import { orbRectFromBox } from '../stageFit';
import { SourceIcon } from '../SourceIcon';
import { lineDry, splitRest } from '../orbText';
import './Hoje.css';

const COUNT_MS = 800;

interface Props {
  view: HojeView | HojeError;
  reveal: Reveal;
  /** "Falar gasto": abre a folha com o campo de texto (ditado do teclado). */
  onFalar(): void;
  /** "Comprovante": abre o seletor de imagens/PDF (ou o aviso do download do leitor, na primeira vez). */
  onComprovante(): void;
  /** Muda a cada gasto salvo: a bolha balança (e acerta o nível pelo novo restante). */
  splash?: number;
  /** Onde a bolha fica na tela (caixa de layout, sem transformações), para a gota do bloqueio cair sobre ela. */
  onOrbLayout?(r: OrbRect): void;
  /** "N saídas sem classe": abre a folha para classificar. */
  onClassify?(): void;
  /** Lembrete de backup (backupReminder) e o atalho para Ajustes › Backup. */
  backup?: string | null;
  onBackup?(): void;
  /** "Ver todos" dos últimos gastos: abre o Histórico na lista do ciclo. */
  onAllEntries?(): void;
  /** Toque no lembrete de uma conta: abre a folha dela (ligar a um pagamento / marcar como paga). */
  onBill?(b: BillDue): void;
}

/** Caixa de layout do elemento na tela pela cadeia offsetLeft/offsetTop: ignora as transformações da entrada. */
function layoutRect(el: HTMLElement): OrbRect {
  let x = 0, y = 0;
  for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) {
    x += e.offsetLeft;
    y += e.offsetTop;
  }
  return orbRectFromBox(x - scrollX, y - scrollY, el.offsetWidth);
}

function Recent({ items, onAll }: { items: RecentSpend[]; onAll?(): void }) {
  if (!items.length) return null;
  return (
    <section class="hj-recent" aria-label="Últimos gastos">
      <div class="hj-recent-h">
        <span>Últimos gastos</span>
        {onAll && <button type="button" class="hj-all" onClick={onAll}>Ver todos</button>}
      </div>
      <ul>
        {items.map((r) => (
          <li key={r.id}>
            <SourceIcon source={r.source} />
            <span class="what">{r.what}{r.tag && <small class={r.tag === 'sem classe' ? 'unc' : ''}>{r.tag}</small>}</span>
            <span class="val tab-num">{r.detail && <small>{r.detail} · </small>}{r.value}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Actions({ onFalar, onComprovante, cls }: { onFalar(): void; onComprovante(): void; cls: string }) {
  return (
    <div class={`hj-ac ${cls}`}>
      <button type="button" class="hj-btn primary" onClick={onFalar}>
        <span class="ic">
          <svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3" fill="rgba(255,255,255,.25)" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>
        </span>
        Falar gasto
      </button>
      <button type="button" class="hj-btn secondary glass" onClick={onComprovante}>
        <svg viewBox="0 0 24 24" fill="none" stroke="#C9CDE6" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h8l4.5 4.5v12.5H6z" fill="rgba(255,255,255,.06)" /><path d="M14 3.5V8h4.5" /><path d="M9 12.5h6M9 16h4" /></svg>
        Comprovante
      </button>
    </div>
  );
}

/** "Pode gastar hoje": conta de 0 até o valor em 800 ms quando a bolha aparece na transição. */
function useCountUp(target: number, step: Reveal['step'], reduce: boolean): number {
  const [shown, setShown] = useState<number | null>(step === 'hidden' || step === 'open' ? 0 : null);
  const targetRef = useRef(target);
  targetRef.current = target;
  useEffect(() => {
    if (step === 'hidden' || step === 'open') { setShown(0); return; }
    if (step !== 'orb' || reduce) { setShown(null); return; }
    let raf = 0;
    const t0 = performance.now();
    const frame = (now: number) => {
      const k = Math.min(1, (now - t0) / COUNT_MS);
      if (k >= 1) { setShown(null); return; }
      setShown(Math.round(targetRef.current * (1 - Math.pow(1 - k, 3))));
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [step, reduce]);
  return shown ?? target;
}

/** O valor grande da bolha. Componente próprio: a contagem re-renderiza só ele a cada quadro, não a tela toda. */
function Money({ target, step, reduce, dry }: { target: number; step: Reveal['step']; reduce: boolean; dry: boolean }) {
  const value = moneyParts(useCountUp(target, step, reduce));
  const long = moneyParts(target).int.length > 3; // pelo valor final: a altura não muda no meio da contagem
  return (
    <span class={`money${long ? ' long' : ''}${dry ? ' dry' : ''}`}><span class="c">R$</span><span class="i">{value.int}</span><span class="f">{value.frac}</span></span>
  );
}

export function Hoje({ view: result, reveal, onFalar, onComprovante, onOrbLayout, splash, onClassify, backup, onBackup, onAllEntries, onBill }: Props) {
  const reduce = useReducedMotion();
  const orbBox = useRef<HTMLDivElement | null>(null);
  const error = 'error' in result ? result.error : null;
  const allowance = 'error' in result ? 0 : result.allowance;
  const longMoney = moneyParts(allowance).int.length > 3;
  const layoutRef = useRef(onOrbLayout);
  layoutRef.current = onOrbLayout;

  // Informa onde a bolha fica (ao montar, ao redimensionar e quando as fontes carregam e mudam a altura do cabeçalho).
  useLayoutEffect(() => {
    const report = () => {
      const orb = orbBox.current?.firstElementChild as HTMLElement | null;
      if (orb && orb.offsetWidth > 0) layoutRef.current?.(layoutRect(orb));
    };
    report();
    addEventListener('resize', report);
    void document.fonts?.ready.then(report);
    return () => removeEventListener('resize', report);
  }, [error]);

  // A bolha nasce onde a esfera do bloqueio estava e desliza para o lugar dela (FLIP).
  useLayoutEffect(() => {
    const box = orbBox.current, from = reveal.from;
    if (reveal.step !== 'orb' || !box || !from || reduce) return;
    const svg = box.querySelector('svg');
    const r = svg?.getBoundingClientRect();
    if (!r || r.width === 0) return;
    const rPx = (r.width * 100) / 220;
    const dx = from.cx - (r.left + r.width / 2), dy = from.cy - (r.top + r.height / 2), s = from.r / rPx;
    box.style.transition = 'opacity .35s'; // só a posição salta; o esmaecer da classe continua
    box.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${s.toFixed(3)})`;
    void box.getBoundingClientRect();
    box.style.transition = 'transform .6s cubic-bezier(.3,1.3,.5,1), opacity .35s';
    box.style.transform = '';
  }, [reveal.step]); // eslint-disable-line react-hooks/exhaustive-deps

  // Texto sobre a bolha: cada linha que não fica inteira dentro do líquido usa o texto claro (nunca escuro no escuro).
  const txt = useRef<HTMLDivElement | null>(null);
  const fraction = 'error' in result ? 0 : result.fraction;
  const restLine = 'error' in result ? '' : result.restLine;
  const [dry, setDry] = useState<string>('kms'); // linhas secas: k (título), m (valor), s (restante)
  useLayoutEffect(() => {
    const measure = () => {
      const box = txt.current, orb = box?.parentElement;
      if (!box || !orb || orb.offsetWidth === 0) return;
      const size = orb.offsetWidth;
      const [k, m, s] = Array.from(box.children) as HTMLElement[];
      const flags = ([['k', k], ['m', m], ['s', s]] as const)
        .filter(([, el]) => el && lineDry(box.offsetTop + el.offsetTop, fraction, size))
        .map(([n]) => n).join('');
      setDry((d) => (d === flags ? d : flags));
    };
    measure();
    void document.fonts?.ready.then(measure);
    addEventListener('resize', measure);
    return () => removeEventListener('resize', measure);
  }, [fraction, restLine, longMoney, error]);

  if (error !== null || 'error' in result) {
    return (
      <div class="hj">
        <div class="hj-scr">
          <div class="hj-error card rv-1" role="alert">{error}</div>
          <Actions onFalar={onFalar} onComprovante={onComprovante} cls="rv-3" />
        </div>
      </div>
    );
  }
  const view = result;
  const orbOn = reveal.step === 'orb' || reveal.step === 'shown';
  const pct = Math.round(view.fraction * 100);
  return (
    <div class="hj">
      <div class="hj-floor" />
      <div class="hj-scr">
        <header class="hj-hd rv-1">
          <div>
            <div class="t">{view.dayLabel}</div>
            <div class="d">{view.cycleLabel}</div>
          </div>
          <div class="chip glass"><i />{view.chip}</div>
        </header>

        <div class="hj-orbwrap">
          <div class="hj-halo" />
          <div class="hj-orb" ref={orbBox}>
            <Orb fraction={view.fraction} active={orbOn} enter={reveal.step === 'orb'} splash={splash} label={`Bolha de orçamento: restam ${pct}%`}>
              <div class="orb-txt" ref={txt}>
                <span class={`k${dry.includes('k') ? ' dry' : ''}`}>Pode gastar hoje</span>
                <Money target={allowance} step={reveal.step} reduce={reduce} dry={dry.includes('m')} />
                <span class={`s${dry.includes('s') ? ' dry' : ''}`}>{splitRest(view.restLine).map((part, i) => <span key={i}>{i > 0 && ' '}<span class="nw">{part}</span></span>)}</span>
              </div>
            </Orb>
          </div>
        </div>

        <div class="hj-rh rv-2"><b>{view.rhythmLine.strong}</b>{view.rhythmLine.rest}</div>

        <Actions onFalar={onFalar} onComprovante={onComprovante} cls="rv-3" />

        <div class="hj-more rv-4">
          <section class="hj-wk" aria-label="Esta semana">
            <div class="week-h"><span>Esta semana</span><b class={view.week.over ? 'over' : 'ok'}>{view.week.text}</b></div>
            <div class="days">
              {view.week.days.map((d) => (
                <div key={d.day} class={`day${d.now ? ' now' : ''}`}>
                  <span class="v tab-num">{d.value}</span>
                  <span class={`b ${d.kind}`} style={d.kind === 'ok' || d.kind === 'over' ? { width: `${d.size}px`, height: `${d.size}px` } : undefined} />
                  {d.label}
                </div>
              ))}
            </div>
          </section>
          {view.reminders.map((r, i) => {
            const bill = view.reminderBills[i];
            return bill && onBill ? (
              <button key={r.strong} type="button" class="remind hj-remind-b" aria-haspopup="dialog" onClick={() => onBill(bill)}>
                <i /><span><b>{r.strong}</b>{r.rest}</span><em aria-hidden="true">›</em>
              </button>
            ) : (
              <div key={r.strong} class="remind"><i /><span><b>{r.strong}</b>{r.rest}</span></div>
            );
          })}
          {view.unclassified && (
            <div class="remind hj-unc"><i /><span>{view.unclassified}</span>
              <button type="button" class="hj-link" onClick={onClassify}>Classificar</button>
            </div>
          )}
          {backup && (
            <div class="remind hj-backup"><i /><span>{backup}</span>
              <button type="button" class="hj-link" onClick={onBackup}>Fazer backup</button>
            </div>
          )}
          <Recent items={view.recent} onAll={onAllEntries} />
          {view.invite && <div class="hj-invite">{view.invite}</div>}
        </div>
      </div>
    </div>
  );
}
