// Estatísticas (maquete noite-v4c.html): seletor Dia/Semana/Ciclo com setas entre períodos, número grande, pílula
// "Fechou R$ X abaixo/acima", curva acumulada × ritmo ideal com brilho, categorias como bolhas (área ∝ gasto),
// média por dia, maior dia, taxas e onde mais gastou. Tudo vem de statsView (sem movimento ambiente).
import { useMemo, useState } from 'preact/hooks';
import type { Txn } from '../../core/model';
import type { Settings } from '../../core/settings';
import { periods, statsView, type Mode, type Period } from '../statsView';
import './Stats.css';

export interface StatsAt { mode: Mode; from: string }

interface Props {
  txns: Txn[];
  settings: Settings;
  today: string;
  /** Período para abrir (ex.: um ciclo tocado no Histórico); sem ele, o ciclo atual. */
  initial?: StatsAt;
}

const MODES: [Mode, string][] = [['day', 'Dia'], ['week', 'Semana'], ['cycle', 'Ciclo']];
const W = 300, H = 160;
const pct = (v: number, of: number) => `${((v / of) * 100).toFixed(2)}%`;

/** O período da lista que contém o dia (ou o último). */
function indexFor(ps: Period[], day: string): number {
  const i = ps.findIndex((p) => p.from <= day && day <= p.to);
  return i >= 0 ? i : ps.length - 1;
}

export function Stats({ txns, settings, today, initial }: Props) {
  const [at, setAt] = useState<StatsAt>(initial ?? { mode: 'cycle', from: today });
  const list = useMemo(() => periods(at.mode, today, txns, settings), [at.mode, today, txns, settings]);
  const idx = indexFor(list, at.from);
  const p = list[idx];
  const prev = list[idx - 1];
  const v = useMemo(() => (p ? statsView(p, txns, settings, today, prev) : null), [p, prev, txns, settings, today]);
  if (!p || !v) return <div class="screen with-tabs"><h1>Estatísticas</h1><p>Sem dados ainda.</p></div>;

  /** Trocar Dia/Semana/Ciclo mantém o lugar: o período novo contém o fim do atual (ou hoje). */
  const pickMode = (mode: Mode) => setAt({ mode, from: p.to < today ? p.to : today });
  const go = (d: number) => { const q = list[idx + d]; if (q) setAt({ mode: at.mode, from: q.from }); };
  const c = v.chart;

  return (
    <div class="screen with-tabs st">
      <div class="st-seg glass" role="tablist" aria-label="Período">
        {MODES.map(([m, label]) => (
          <button key={m} type="button" role="tab" aria-selected={m === at.mode} class={m === at.mode ? 'on' : ''} onClick={() => pickMode(m)}>{label}</button>
        ))}
      </div>

      <section class="st-hero" aria-live="polite">
        <div class="st-k">
          <button type="button" class="st-arrow" aria-label="Período anterior" disabled={idx === 0} onClick={() => go(-1)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 6 8.5 12l6 6" /></svg>
          </button>
          <span>{v.label}</span>
          <button type="button" class="st-arrow" aria-label="Próximo período" disabled={idx === list.length - 1} onClick={() => go(1)}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9.5 6 6 6-6 6" /></svg>
          </button>
        </div>
        <div class="st-money"><span class="c">R$</span><span class="i">{v.money.int}</span><span class="f">{v.money.frac}</span></div>
        <div class="st-s">{v.budgetLine}</div>
        {v.unclassified && <div class="st-s st-unc tab-num">{v.unclassified}</div>}
        {v.compare && <div class="st-s st-cmp">{v.compare}</div>}
        <div class={`st-pill ${v.pill.tone}`}><i />{v.pill.text}</div>
      </section>

      {c && (
        <div class="st-chart glass">
          <div class="st-plot">
          <svg viewBox="0 0 270 116" preserveAspectRatio="none" role="img" aria-label="Gasto acumulado contra o ritmo ideal">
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
          {c.peak && <i class="st-dot peak" style={{ left: pct(c.peak.x, 270), top: pct(c.peak.y, 116) }} />}
          <i class="st-dot end" style={{ left: pct(c.end.x, 270), top: pct(c.end.y, 116) }} />
          </div>
          <div class="st-axis tab-num"><span>{c.axis[0]}</span><span>{c.axis[1]}</span><span>{c.axis[2]}</span></div>
          <div class="st-legend"><span><i class="ln" />gasto acumulado</span><span><i class="dash" />ritmo ideal</span></div>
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
        <div class="st-cats glass" role="list" aria-label="Por categoria">
          {v.bubbles.map((b) => (
            <div key={b.label} role="listitem" class={`st-cat ${b.tone}${b.r < 26 ? ' sm' : ''}`}
              style={{ left: pct(b.x - b.r, W), top: pct(b.y - b.r, H), width: pct(2 * b.r, W) }}>
              <b class="tab-num">{b.value}</b><span>{b.label}</span>
            </div>
          ))}
        </div>
      ) : at.mode !== 'day' && <div class="card note st-empty">Nenhum gasto neste período.</div>}

      <div class="st-facts">
        {v.facts.map((f) => (
          <div key={f.k} class="st-fact"><span>{f.k}</span><b class="tab-num">{f.v}</b></div>
        ))}
      </div>

      {v.merchants.length > 0 && at.mode !== 'day' && (
        <>
          <h2>Onde mais gastou</h2>
          <ul class="list card st-top">
            {v.merchants.map((m) => (
              <li key={m.name}><span>{m.name}{m.count > 1 && <small> · {m.count} compras</small>}</span><b class="tab-num">{m.value}</b></li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
