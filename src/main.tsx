// Entrada: fontes e tema servidos pelo próprio app; o App cuida do bloqueio, da sessão e das telas.
// O aviso de versão nova (service worker) fica fora do App: aparece travado ou não e não vê nenhum dado.
import '@fontsource-variable/sora';
import '@fontsource-variable/geist';
import './ui/theme.css';
import { render } from 'preact';
import { App } from './ui/App';
import { UpdatePrompt } from './ui/UpdatePrompt';
import { installViewport } from './ui/viewport';

// app instalado no iPhone: camadas presas embaixo no fim real da tela; realinha depois do teclado. Só ajuste de layout:
// uma falha aqui nunca impede a tela do PIN.
try {
  installViewport();
} catch {
  /* segue sem o ajuste */
}

render(
  <>
    <App />
    <UpdatePrompt />
  </>,
  document.getElementById('app')!,
);
