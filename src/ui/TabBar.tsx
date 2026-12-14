// Barra de abas flutuante em cápsula de vidro (maquete noite-v4c.html).
import type { JSX } from 'preact';
export type Tab = 'hoje' | 'stats' | 'historico' | 'importar' | 'ajustes';

const ICONS: Record<Tab, (on: boolean) => JSX.Element> = {
  hoje: (on) => on ? (
    <svg viewBox="0 0 24 24" fill="none">
      <defs><linearGradient id="tab-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#A99BFF" /><stop offset="1" stop-color="#36C8F7" /></linearGradient></defs>
      <circle cx="12" cy="12" r="8.5" stroke="url(#tab-g)" stroke-width="1.8" />
      <path d="M3.8 13.2c2.6-1.6 5.2 1.6 8.2 0s5.6-1.6 8.2 0V14a8.5 8.5 0 0 1-16.4 0z" fill="url(#tab-g)" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="8.5" /><path d="M3.8 13.2c2.6-1.6 5.2 1.6 8.2 0s5.6-1.6 8.2 0" /></svg>
  ),
  stats: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4v16h16" /><path d="M7 15c2.5-.5 3.5-6 6.5-6s3 3.5 6 2" /><circle cx="13.5" cy="9" r="1.3" fill="currentColor" /></svg>
  ),
  historico: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="8.5" cy="8.5" r="4.5" /><circle cx="16.5" cy="15.5" r="5" /><circle cx="17" cy="5.5" r="2" /></svg>
  ),
  importar: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 14.5V3.5M7.5 8 12 3.5 16.5 8" /><path d="M4.5 13.5v4a3 3 0 0 0 3 3h9a3 3 0 0 0 3-3v-4" /></svg>
  ),
  ajustes: () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></svg>
  ),
};

const TABS: { id: Tab; label: string }[] = [
  { id: 'hoje', label: 'Hoje' },
  { id: 'stats', label: 'Estatísticas' },
  { id: 'historico', label: 'Histórico' },
  { id: 'importar', label: 'Importar' },
  { id: 'ajustes', label: 'Ajustes' },
];

export function TabBar({ tab, onTab, class: cls = '' }: { tab: Tab | null; onTab(t: Tab): void; class?: string }) {
  return (
    <nav class={`tabbar glass ${cls}`} aria-label="Abas">
      {TABS.map(({ id, label }) => {
        const on = tab === id;
        return (
          <button key={id} type="button" class={`tab${on ? ' on' : ''}`} aria-current={on ? 'page' : undefined} onClick={() => onTab(id)}>
            {on ? <span class="pb">{ICONS[id](true)}</span> : ICONS[id](false)}
            {label}
          </button>
        );
      })}
    </nav>
  );
}
