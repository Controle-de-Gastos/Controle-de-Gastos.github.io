// Estatísticas (maquete noite-v4c.html): seletor Dia/Semana/Ciclo com setas entre períodos, número grande, pílula
// "Fechou R$ X abaixo/acima", curva acumulada × ritmo ideal com brilho, categorias como bolhas (área ∝ gasto),
// média por dia, maior dia, taxas e onde mais gastou. Tudo vem de statsView.
// Update 5: a curva se explora (tocar/arrastar põe um cursor num dia; setas e teclado também), as bolhas e os
// estabelecimentos abrem a lista do que compõe o valor. A seleção é só de tela: troca de período ou modo a zera.
// Update 6: modo Personalizado (De/Até, atalhos, setas que andam o tamanho do intervalo); também só de tela.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Txn } from '../../core/model';
import type { Settings } from '../../core/settings';
import { addDays, daysBetween } from '../../core/dates';
import {
  checkRange, customBounds, customPeriod, dragIntent, isTap, nearestDay, periods, shiftRange, shortcutRange, SHORTCUTS, statsView,
  type Detail, type Mode, type Period,
} from '../statsView';
import { dayFace } from '../fmt';
import { useReducedMotion } from '../motion';
import '../sheets/ConfirmEntry.css';
import './Stats.css';

export interface StatsAt { mode: Mode; from: string }
type Range = { from: string; to: string };

interface Props {
  txns: Txn[];
  settings: Settings;
  today: string;
  /** Período para abrir (ex.: um ciclo tocado no Histórico); sem ele, o ciclo atual. */
  initial?: StatsAt;
}

const MODES: [Mode, string][] = [['day', 'Dia'], ['week', 'Semana'], ['cycle', 'Ciclo'], ['custom', 'Personalizado']];
const W = 300, H = 160;
const PLOT_W = 270, PLOT_H = 116;
/** Quantas linhas uma lista aberta mostra antes do "Ver mais". */
const FIRST = 8;
const pct = (v: number, of: number) => `${((v / of) * 100).toFixed(2)}%`;

/** O período da lista que contém o dia (ou o último). */
function indexFor(ps: Period[], day: string): number {
  const i = ps.findIndex((p) => p.from <= day && day <= p.to);
  return i >= 0 ? i : ps.length - 1;
}

/**
 * Seleção da tela (cursor, bolha e estabelecimento abertos, e se a lista de cada um está expandida, cada uma por
 * si); `k` = o período em que foi feita.
 */
interface Sel { k: string; cursor?: number; bubble?: string; merchant?: string; moreB?: boolean; moreM?: boolean }

const Chev = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d={d} /></svg>
);

function DetailList({ detail, open, onMore }: { detail: Detail; open: boolean; onMore: () => void }) {
  const shown = open ? detail.items : detail.items.slice(0, FIRST);
  return (
    <>
      <ul class="list st-items">
        {shown.map((it) => (
          <li key={it.id}>
            <span class="st-it"><span>{it.what}</span><small>{it.when}{it.note && ` · ${it.note}`}</small></span>
            <b class={`tab-num${it.minor < 0 ? ' neg' : ''}`}>{it.value}</b>
          </li>
        ))}
      </ul>
      {!open && detail.items.length > FIRST && (
        <button type="button" class="st-more" onClick={onMore}>Ver mais {detail.items.length - FIRST}</button>
      )}
    </>
  );
}

export function Stats({ txns, settings, today, initial }: Props) {
  const [at, setAt] = useState<StatsAt>(initial ?? { mode: 'cycle', from: today });
  const custom = at.mode === 'custom';
  const bounds = useMemo(() => customBounds(txns, today), [txns, today]);
  // Personalizado: o intervalo valendo, o que está nos campos (se ainda não vale) e o erro. Só de tela, nada é gravado.
  const [range, setRange] = useState<Range | null>(null);
  const [fields, setFields] = useState<Range | null>(null);
  const [rangeErr, setRangeErr] = useState<{ text: string; field: 'from' | 'to' | 'both' } | null>(null); // o erro e o campo errado
  const list = useMemo(() => (custom ? [] : periods(at.mode, today, txns, settings)), [custom, at.mode, today, txns, settings]);
  const idx = indexFor(list, at.from);
  const cp = useMemo(() => {
    if (!custom || !range) return null;
    const k = daysBetween(range.from, range.to) + 1;
    return {
      p: customPeriod(range.from, range.to, today, txns, settings),
      prev: customPeriod(addDays(range.from, -k), addDays(range.from, -1), today, txns, settings),
    };
  }, [custom, range, today, txns, settings]);
  const p = cp ? cp.p : list[idx];
  const prev = cp ? cp.prev : list[idx - 1];
  const v = useMemo(() => (p ? statsView(p, txns, settings, today, prev) : null), [p, prev, txns, settings, today]);
  const key = p ? `${at.mode}|${p.from}|${p.to}` : '';
  const [selRaw, setSel] = useState<Sel>({ k: key });
  const sel: Sel = selRaw.k === key ? selRaw : { k: key };
  const patch = (o: Partial<Sel>) => setSel((u) => ({ ...(u.k === key ? u : { k: key }), ...o, k: key }));
  const chartRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  /** Arrasto em curso: onde começou, o tipo de ponteiro e a intenção decidida até agora. */
  const drag = useRef<{ x: number; y: number; type: string; state: 'pick' | 'wait' | 'scroll' } | null>(null);
  const reduced = useReducedMotion();

  const c = v?.chart ?? null;
  const cursor = c && sel.cursor !== undefined && sel.cursor < c.days.length ? sel.cursor : null;
  const day = c && cursor !== null ? c.days[cursor] : null;

  // com o cursor posto, um toque fora do gráfico o tira. Pelo `click` (fase de captura): o navegador não o manda depois
  // de uma rolagem, então rolar a página para ler não tira o cursor. Um botão de fora que põe o cursor ("Maior dia")
  // roda depois deste e ganha: as duas mudanças são funcionais e aplicadas na ordem. O Safari do iPhone não manda
  // `click` num lugar sem nada clicável: também pelo `pointerup`, se o dedo não andou (`isTap`) nem a página rolou.
  useEffect(() => {
    if (cursor === null) return;
    const outside = (t: EventTarget | null) => !!chartRef.current && t instanceof Node && !chartRef.current.contains(t);
    const clear = () => setSel((u) => ({ ...u, cursor: undefined }));
    const away = (e: MouseEvent) => { if (outside(e.target)) clear(); };
    let down: { x: number; y: number; scrolled: boolean } | null = null;
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY, scrolled: false }; };
    const onScroll = () => { if (down) down.scrolled = true; };
    const onUp = (e: PointerEvent) => {
      const d = down;
      down = null;
      if (d && !d.scrolled && isTap(d, { x: e.clientX, y: e.clientY }) && outside(e.target)) clear();
    };
    document.addEventListener('click', away, true);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    const onCancel = () => { down = null; };
    document.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener('click', away, true);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onCancel, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [cursor !== null]);

  if (!p || !v) return <div class="screen with-tabs"><h1>Estatísticas</h1><p>Sem dados ainda.</p></div>;

  /**
   * Trocar Dia/Semana/Ciclo mantém o lugar: o período novo contém o fim do atual (ou hoje). Personalizado abre, na
   * primeira vez, no ciclo atual (do início dele até hoje); depois, no último intervalo escolhido.
   */
  const pickMode = (mode: Mode) => {
    if (mode === 'custom' && !range) {
      const cur = periods('cycle', today, txns, settings).at(-1);
      const from = cur && cur.from > bounds.min ? cur.from : bounds.min;
      setRange({ from: from < today ? from : today, to: today });
    }
    setFields(null);
    setRangeErr(null);
    setAt({ mode, from: p.to < today ? p.to : today });
  };
  const shifted = (d: -1 | 1) => (range ? shiftRange(range, d, bounds.min, bounds.max) : null);
  const go = (d: -1 | 1) => {
    if (custom) { const r = shifted(d); if (r) { setRange(r); setFields(null); setRangeErr(null); } return; }
    const q = list[idx + d]; if (q) setAt({ mode: at.mode, from: q.from });
  };
  const canGo = (d: -1 | 1) => (custom ? shifted(d) !== null : d < 0 ? idx > 0 : idx < list.length - 1);
  /** Um campo de data mudou: vale se o intervalo fecha; senão, o erro aparece e o período mostrado fica o de antes. */
  const editRange = (patchR: Partial<Range>) => {
    const next = { ...(fields ?? range ?? { from: today, to: today }), ...patchR };
    const r = checkRange(next.from, next.to, bounds.min, bounds.max);
    if ('range' in r) { setRange(r.range); setFields(null); setRangeErr(null); } else { setFields(next); setRangeErr({ text: r.error, field: r.field ?? ('from' in patchR ? 'from' : 'to') }); }
  };
  const applyShortcut = (r: Range | null) => { if (r) { setRange(r); setFields(null); setRangeErr(null); } };
  const shown = fields ?? range;

  const setCursor = (i: number | undefined) => patch({ cursor: i });
  const pickAt = (clientX: number) => {
    const el = plotRef.current;
    if (!el || !c) return;
    const r = el.getBoundingClientRect();
    const i = nearestDay(c.days, ((clientX - r.left) / Math.max(1, r.width)) * PLOT_W);
    if (i >= 0 && i !== cursor) setCursor(i);
  };
  const step = (d: number) => {
    if (!c || !c.days.length) return;
    const last = c.days.length - 1;
    setCursor(cursor === null ? last : Math.max(0, Math.min(last, cursor + d)));
  };
  const onKey = (e: KeyboardEvent) => {
    if (!c || !c.days.length) return;
    const last = c.days.length - 1;
    const to: Record<string, number | undefined> = {
      ArrowLeft: cursor === null ? last : cursor - 1, ArrowDown: cursor === null ? last : cursor - 1,
      ArrowRight: cursor === null ? last : cursor + 1, ArrowUp: cursor === null ? last : cursor + 1,
      Home: 0, End: last,
    };
    if (e.key === 'Escape' && cursor !== null) { e.preventDefault(); setCursor(undefined); return; }
    if (!(e.key in to)) return;
    e.preventDefault();
    setCursor(Math.max(0, Math.min(last, to[e.key]!)));
  };
  const toPeak = () => {
    if (!c || c.peakIndex === null) return;
    setCursor(c.peakIndex);
    chartRef.current?.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
  };

  const openBubble = v.bubbles.find((b) => b.label === sel.bubble);

  return (
    <div class="screen with-tabs st">
      <div class="st-seg glass" role="tablist" aria-label="Período">
        {MODES.map(([m, label]) => (
          <button key={m} type="button" role="tab" aria-selected={m === at.mode} class={m === at.mode ? 'on' : ''} onClick={() => pickMode(m)}>{label}</button>
        ))}
      </div>

      {custom && shown && (
        <div class="st-range card">
          <div class="st-range-row">
            {/* o seletor nativo fica por cima, invisível; a face mostra a data em português (como "Quando" no registro) */}
            <label class="ce-field">
              <span>De</span>
              <span class="ce-pick">
                <span class="ce-face" aria-hidden="true">{dayFace(shown.from) || 'Escolher'}</span>
                <input type="date" aria-label="De" min={bounds.min} max={bounds.max} value={shown.from} aria-invalid={rangeErr?.field === 'from' || rangeErr?.field === 'both'}
                  onChange={(e) => editRange({ from: e.currentTarget.value })} />
              </span>
            </label>
            <label class="ce-field">
              <span>Até</span>
              <span class="ce-pick">
                <span class="ce-face" aria-hidden="true">{dayFace(shown.to) || 'Escolher'}</span>
                <input type="date" aria-label="Até" min={bounds.min} max={bounds.max} value={shown.to} aria-invalid={rangeErr?.field === 'to' || rangeErr?.field === 'both'}
                  onChange={(e) => editRange({ to: e.currentTarget.value })} />
              </span>
            </label>
          </div>
          {rangeErr && <p class="st-range-err" role="alert">{rangeErr.text}</p>}
          <div class="st-short" role="group" aria-label="Atalhos">
            {SHORTCUTS.map((x) => {
              const r = shortcutRange(x.key, today, bounds.min);
              const on = !!r && !!range && !fields && r.from === range.from && r.to === range.to;
              return <button key={x.key} type="button" class={on ? 'on' : ''} aria-pressed={on} disabled={!r} onClick={() => applyShortcut(r)}>{x.label}</button>;
            })}
          </div>
        </div>
      )}

      <section class="st-hero" aria-live="polite">
        <div class="st-k">
          <button type="button" class="st-arrow" aria-label="Período anterior" disabled={!canGo(-1)} onClick={() => go(-1)}>
            <Chev d="M14.5 6 8.5 12l6 6" />
          </button>
          <span>{v.label}</span>
          <button type="button" class="st-arrow" aria-label="Próximo período" disabled={!canGo(1)} onClick={() => go(1)}>
            <Chev d="m9.5 6 6 6-6 6" />
          </button>
        </div>
        <div class="st-money"><span class="c">R$</span><span class="i">{v.money.int}</span><span class="f">{v.money.frac}</span></div>
        <div class="st-s">{v.budgetLine}</div>
        {v.unclassified && <div class="st-s st-unc tab-num">{v.unclassified}</div>}
        {v.compare && <div class="st-s st-cmp">{v.compare}</div>}
        <div class={`st-pill ${v.pill.tone}`}><i />{v.pill.text}</div>
      </section>

      {c && (
        <div class="st-chart glass" ref={chartRef}>
          <div class="st-read">
            <button type="button" class="st-step" aria-label="Dia anterior" disabled={cursor === 0} onClick={() => step(-1)}>
              <Chev d="M14.5 6 8.5 12l6 6" />
            </button>
            {day ? (
              <div class="st-read-txt">
                <div class="tab-num"><b>{day.title}</b> · {day.spent}</div>
                <div class="tab-num">{day.acc} · {day.ideal}</div>
                <div class={`st-diff ${day.tone} tab-num`}>{day.diff}</div>
              </div>
            ) : <div class="st-read-txt hint">Toque ou arraste na curva para ver cada dia</div>}
            <button type="button" class="st-step" aria-label="Próximo dia" disabled={cursor === c.days.length - 1} onClick={() => step(1)}>
              <Chev d="m9.5 6 6 6-6 6" />
            </button>
          </div>
          <div
            class="st-plot" ref={plotRef} tabIndex={0} role="slider"
            aria-label="Dia no gráfico do gasto acumulado contra o ritmo ideal"
            aria-valuemin={1} aria-valuemax={c.days.length}
            aria-valuenow={cursor === null ? undefined : cursor + 1}
            aria-valuetext={day ? day.text : 'nenhum dia escolhido; use as setas'}
            onKeyDown={onKey}
            onPointerDown={(e) => {
              if (e.pointerType === 'mouse' && e.button !== 0) return;
              try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ponteiro já solto */ }
              const state = dragIntent(e.pointerType, 0, 0);
              drag.current = { x: e.clientX, y: e.clientY, type: e.pointerType, state };
              if (state === 'pick') pickAt(e.clientX);
            }}
            onPointerMove={(e) => {
              const g = drag.current;
              if (!g) return;
              if (g.state === 'wait') g.state = dragIntent(g.type, e.clientX - g.x, e.clientY - g.y);
              if (g.state === 'pick') pickAt(e.clientX);
            }}
            onPointerUp={(e) => {
              // dedo que tocou e soltou sem rolar: escolhe o dia ali
              if (drag.current?.state === 'wait') pickAt(e.clientX);
              drag.current = null;
            }}
            onPointerCancel={() => { drag.current = null; }}
          >
            <svg key={key} class="st-draw" viewBox="0 0 270 116" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id="st-area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#36C8F7" stop-opacity=".42" /><stop offset="1" stop-color="#36C8F7" stop-opacity="0" /></linearGradient>
                <linearGradient id="st-ln" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#A99BFF" /><stop offset="1" stop-color="#36C8F7" /></linearGradient>
                <filter id="st-gl" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="3" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
              </defs>
              <g stroke="rgba(255,255,255,.06)"><line x1="0" y1="30" x2="270" y2="30" /><line x1="0" y1="62" x2="270" y2="62" /><line x1="0" y1="94" x2="270" y2="94" /></g>
              <line x1={c.ideal.x1} y1={c.ideal.y1} x2={c.ideal.x2} y2={c.ideal.y2} stroke="#7F86AE" stroke-width="1.4" stroke-dasharray="3 5" vector-effect="non-scaling-stroke" />
              <path d={c.area} fill="url(#st-area)" />
              <path d={c.line} filter="url(#st-gl)" fill="none" stroke="url(#st-ln)" stroke-width="2.6" stroke-linecap="round" vector-effect="non-scaling-stroke" />
            </svg>
            {/* pontos fora do SVG esticado, para continuarem redondos */}
            {c.peak && <i key={`p${key}`} class="st-dot peak" style={{ left: pct(c.peak.x, PLOT_W), top: pct(c.peak.y, PLOT_H) }} />}
            <i key={`e${key}`} class="st-dot end" style={{ left: pct(c.end.x, PLOT_W), top: pct(c.end.y, PLOT_H) }} />
            {day && <i class="st-vline" style={{ left: pct(day.x, PLOT_W) }} />}
            {day && <i class="st-dot cur" style={{ left: pct(day.x, PLOT_W), top: pct(day.y, PLOT_H) }} />}
          </div>
          <div class="st-axis tab-num"><span>{c.axis[0]}</span><span>{c.axis[1]}</span><span>{c.axis[2]}</span></div>
          <div class="st-under">
            {day ? (
              <>
                <button type="button" class="st-chip" onClick={() => setAt({ mode: 'day', from: day.day })}>Ver esse dia</button>
                <button type="button" class="st-chip" onClick={() => setCursor(undefined)}>Limpar</button>
              </>
            ) : (
              <div class="st-legend"><span><i class="ln" />gasto acumulado</span><span><i class="dash" />ritmo ideal</span></div>
            )}
          </div>
        </div>
      )}

      {at.mode === 'day' && (
        <div class="card st-day">
          {v.spends.length ? (
            <ul class="list">{v.spends.map((s) => <li key={s.id}><span>{s.what}</span><b class="tab-num">{s.value}</b></li>)}</ul>
          ) : <div class="note">Nenhum gasto neste dia.</div>}
        </div>
      )}

      {v.bubbles.length > 0 ? (
        <>
          <div class={`st-cats glass${openBubble ? ' has-sel' : ''}`} role="group" aria-label="Por categoria">
            {v.bubbles.map((b, i) => (
              <button
                key={`${key}|${b.label}`} type="button"
                class={`st-cat ${b.tone}${b.r < 26 ? ' sm' : ''}${openBubble === b ? ' on' : ''}`}
                aria-expanded={openBubble === b} aria-controls={openBubble === b ? 'st-cat-panel' : undefined}
                aria-label={`${b.label}, ${b.detail.total}`}
                style={{ left: pct(b.x - b.r, W), top: pct(b.y - b.r, H), width: pct(2 * b.r, W), '--i': i }}
                onClick={() => patch({ bubble: openBubble === b ? undefined : b.label, moreB: false })}
              >
                <b class="tab-num">{b.value}</b><span>{b.label}</span>
              </button>
            ))}
          </div>
          {openBubble && (
            <section key={openBubble.label} id="st-cat-panel" class="st-panel card" aria-label={`O que compõe ${openBubble.label}`}>
              <div class="st-panel-h">
                <div class="st-panel-t"><b>{openBubble.detail.title}</b><span class="tab-num">{openBubble.detail.total}</span></div>
                <button type="button" class="st-chip" onClick={() => patch({ bubble: undefined, moreB: false })}>Fechar</button>
              </div>
              <div class="st-s tab-num">{openBubble.detail.sub}</div>
              <DetailList detail={openBubble.detail} open={!!sel.moreB} onMore={() => patch({ moreB: true })} />
            </section>
          )}
        </>
      ) : at.mode !== 'day' && <div class="card note st-empty">Nenhum gasto neste período.</div>}

      <div class="st-facts">
        {v.facts.map((f) => (f.k === 'Maior dia' && c && c.peakIndex !== null ? (
          <button key={f.k} type="button" class={`st-fact btn${cursor === c.peakIndex ? ' on' : ''}`} onClick={toPeak} aria-label={`${f.k}: ${f.v}. Mostrar no gráfico`}>
            <span>{f.k}</span><b class="tab-num">{f.v}</b>
          </button>
        ) : (
          <div key={f.k} class="st-fact"><span>{f.k}</span><b class="tab-num">{f.v}</b></div>
        )))}
      </div>

      {v.merchants.length > 0 && at.mode !== 'day' && (
        <>
          <h2>Onde mais gastou</h2>
          <ul class="list card st-top">
            {v.merchants.map((m, i) => {
              const open = sel.merchant === m.name;
              const id = `st-top-${i}`;
              return (
                <li key={m.name} class={open ? 'open' : ''}>
                  <button type="button" class="st-top-row" aria-expanded={open} aria-controls={open ? id : undefined}
                    onClick={() => patch({ merchant: open ? undefined : m.name, moreM: false })}>
                    <span>{m.name}{m.count > 1 && <small> · {m.count} compras</small>}</span>
                    <b class="tab-num">{m.value}</b>
                    <i class="st-caret" aria-hidden="true"><Chev d="m6 9.5 6 6 6-6" /></i>
                  </button>
                  {open && (
                    <div class="st-top-detail" id={id} role="region" aria-label={`Compras em ${m.name}`}>
                      <div class="st-s tab-num">{m.detail.sub}</div>
                      <DetailList detail={m.detail} open={!!sel.moreM} onMore={() => patch({ moreM: true })} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
