// Ícone da origem de um lançamento (extrato, falado, comprovante), com o nome para leitores de tela.
import type { JSX } from 'preact';
import type { Source } from '../core/model';

export const SOURCE: Record<Source, string> = { statement: 'Extrato', voice: 'Falado', receipt: 'Comprovante' };
const ICON: Record<Source, JSX.Element> = {
  statement: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M5 4h14v16H5z" /><path d="M8 9h8M8 13h8M8 17h5" /></svg>,
  voice: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>,
  receipt: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h8l4.5 4.5v12.5H6z" /><path d="M14 3.5V8h4.5M9 12.5h6M9 16h4" /></svg>,
};

export function SourceIcon({ source }: { source: Source }) {
  return <span class="src" role="img" aria-label={SOURCE[source]} title={SOURCE[source]}>{ICON[source]}</span>;
}
