// Folha simples de baixo (título, fechar com X, Esc ou toque fora) no tema Noite v4: usada em Ajustes e na Hoje.
import { useEffect } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import './ConfirmEntry.css';

export function Sheet({ title, onClose, children }: { title: string; onClose(): void; children: ComponentChildren }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div class="ce-back" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class="ce-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div class="ce-hd">
          <h2>{title}</h2>
          <button type="button" class="ce-x" aria-label="Fechar" onClick={onClose}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div class="ce-body">{children}</div>
      </div>
    </div>
  );
}
