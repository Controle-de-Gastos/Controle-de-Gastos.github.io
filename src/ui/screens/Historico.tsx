// Histórico: os ciclos do mais novo para o mais antigo, com selo ✅/⚠️/🔴 (ou "Provisório" enquanto o extrato não
// cobre o ciclo inteiro), total, receitas e rendimento; tocar num ciclo abre as estatísticas dele. Embaixo, todos os
// lançamentos do ciclo atual (extrato, falado, comprovante, sem classe…): o "Ver todos" da Hoje abre direto ali.
import { useLayoutEffect, useMemo, useRef } from 'preact/hooks';
import type { Coverage, Txn } from '../../core/model';
import type { Settings } from '../../core/settings';
import { cycleEntries, historicoView } from '../historicoView';
import { SourceIcon } from '../SourceIcon';
import './Historico.css';

interface Props {
  txns: Txn[];
  settings: Settings;
  coverage: Coverage[];
  today: string;
  onOpen(cycleStart: string): void;
  /** Abre já na lista de lançamentos do ciclo (o "Ver todos" da Hoje). */
  focus?: 'entries';
}

export function Historico({ txns, settings, coverage, today, onOpen, focus }: Props) {
  const rows = useMemo(() => historicoView(today, txns, settings, coverage), [today, txns, settings, coverage]);
  const entries = useMemo(() => cycleEntries(today, txns, settings), [today, txns, settings]);
  const list = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (focus === 'entries') list.current?.scrollIntoView({ block: 'start' });
  }, [focus]);
  return (
    <div class="screen with-tabs hi">
      <h1>Histórico</h1>
      <ul class="hi-list">
        {rows.map((r, i) => (
          <li key={r.start}>
            {(i === 0 || rows[i - 1].year !== r.year) && <h2>{r.year}</h2>}
            <button type="button" class={`hi-row card${r.current ? ' now' : ''}`} onClick={() => onOpen(r.start)}
              aria-label={`Ciclo de ${r.label}: ${r.total} ${r.budget}${r.unclassified ? ` ${r.unclassified}` : ''}, ${r.badgeLabel}. Abrir estatísticas`}>
              <div class="hi-top">
                <span class="hi-label">{r.label}{r.current && <small> · atual</small>}</span>
                <span class={`hi-badge ${r.badge}`} title={r.badgeLabel}>{r.badgeText}</span>
              </div>
              <div class="hi-total tab-num"><b>{r.total}</b> <span>{r.budget}</span></div>
              {r.unclassified && <div class="hi-unc tab-num">{r.unclassified}</div>}
              <div class="hi-inc tab-num">Receitas {r.income} · Rendimento {r.yieldText}</div>
            </button>
          </li>
        ))}
      </ul>
      <p class="note hi-hint">✅ dentro do orçamento · ⚠️ até 10% acima · 🔴 mais de 10% acima. Provisório: o extrato ainda não cobre o ciclo inteiro.</p>

      <section class="hi-entries" ref={list} aria-labelledby="hi-entries-h">
        <h2 id="hi-entries-h">Lançamentos deste ciclo{entries.length > 0 && <small> · {entries.length}</small>}</h2>
        {entries.length ? (
          <ul class="list card">
            {entries.map((e) => (
              <li key={e.id} class={`hi-entry${e.returned ? ' ret' : ''}`}>
                <SourceIcon source={e.source} />
                <span class="what"><b>{e.what}</b><small class={e.tag === 'Sem classe' ? 'unc' : ''}>{e.when} · {e.tag}</small></span>
                <span class={`val tab-num${e.inflow ? ' in' : ''}`}>{e.value}{e.detail && <small>{e.detail}</small>}</span>
              </li>
            ))}
          </ul>
        ) : <p class="note card">Nenhum lançamento neste ciclo ainda.</p>}
      </section>
    </div>
  );
}
