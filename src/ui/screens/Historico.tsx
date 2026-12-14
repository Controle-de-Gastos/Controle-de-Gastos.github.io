// Histórico: os ciclos do mais novo para o mais antigo, com selo ✅/⚠️/🔴 (ou "Provisório" enquanto o extrato não
// cobre o ciclo inteiro), total, receitas e rendimento. Tocar num ciclo abre as estatísticas dele.
import { useMemo } from 'preact/hooks';
import type { Coverage, Txn } from '../../core/model';
import type { Settings } from '../../core/settings';
import { historicoView } from '../historicoView';
import './Historico.css';

interface Props {
  txns: Txn[];
  settings: Settings;
  coverage: Coverage[];
  today: string;
  onOpen(cycleStart: string): void;
}

export function Historico({ txns, settings, coverage, today, onOpen }: Props) {
  const rows = useMemo(() => historicoView(today, txns, settings, coverage), [today, txns, settings, coverage]);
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
    </div>
  );
}
