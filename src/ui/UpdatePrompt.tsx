// Versão nova do app (service worker novo em espera, registerType 'prompt'): um aviso no topo, por cima de tudo,
// inclusive do bloqueio — só o texto fixo, nenhum dado. Tocar ativa a versão nova e recarrega (o app volta travado).
// Fica escondido enquanto o app está ocupado (registro aberto, importação, troca de PIN, restauração: busy.ts) e
// volta quando o app fica livre, para o recarregamento nunca cortar nada no meio.
// Ao voltar para o app (o iPhone mantém o PWA aberto em segundo plano), confere se há versão nova no próprio site.
// Se uma versão nova entrou sozinha (o service worker em espera assumiu quando o app foi aberto de novo), "App
// atualizado." aparece uma vez, sem pedir nada: nenhuma atualização passa em silêncio.
import { useEffect, useState } from 'preact/hooks';
import { useRegisterSW } from 'virtual:pwa-register/preact';
import { localStore, updatedSince } from './updateNotice';
import { updateShown, useIsBusy } from './busy';
import { dropOldOcrCaches, dropTesseractCopy } from '../ocr/ocrCache';

function onRegistered(_url: string, r: ServiceWorkerRegistration | undefined) {
  if (!r) return;
  // com uma versão em espera, o cache de OCR novo é dela: a arrumação fica para depois de atualizar
  if (!r.waiting) void dropOldOcrCaches(__OCR_CACHE__).catch(() => undefined);
  void dropTesseractCopy().catch(() => undefined);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && navigator.onLine !== false) r.update().catch(() => undefined);
  });
}

const UPDATED_MS = 6000;
const currentBuild = () => (typeof __BUILD_DATE__ === 'string' ? __BUILD_DATE__ : '');

interface Props {
  /** Onde guardar o build da última abertura (testes injetam); padrão localStorage. */
  storage?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
  build?: string;
}

export function UpdatePrompt({ storage, build }: Props = {}) {
  const { needRefresh: [need], updateServiceWorker } = useRegisterSW({ onRegisteredSW: onRegistered });
  const busy = useIsBusy();
  const [updated, setUpdated] = useState(() => updatedSince(storage ?? localStore(), build ?? currentBuild()));
  useEffect(() => {
    if (!updated) return;
    const t = setTimeout(() => setUpdated(false), UPDATED_MS);
    return () => clearTimeout(t);
  }, [updated]);
  const prompt = updateShown(need, busy);
  return (
    <div class="update-prompt" role="status" aria-live="polite">
      {!prompt && updated && (
        <button type="button" class="glass" onClick={() => setUpdated(false)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>App atualizado.</span>
        </button>
      )}
      {prompt && (
        <button type="button" class="glass" onClick={() => void updateServiceWorker(true)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span>Nova versão disponível. Toque para atualizar.</span>
        </button>
      )}
    </div>
  );
}
